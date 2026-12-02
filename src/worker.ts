import { DurableObject } from "cloudflare:workers";
import {
  OnboardingLedgerCore,
  type IssuedBadgeResult,
  type LedgerSnapshot,
  type LedgerStorageAdapter,
  type SecurityMode,
  type ToolCallResult,
} from "./ledger-core.ts";
import { handleRouterRequest } from "./router.ts";

export type { IssuedBadgeResult, LedgerSnapshot, SecurityMode, ToolCallResult };

export class OnboardingLedger extends DurableObject<Env> {
  private readonly core: OnboardingLedgerCore;

  constructor(ctx: DurableObjectState, env: Env) {
    super(ctx, env);
    const storageAdapter: LedgerStorageAdapter = {
      exec: <T extends Record<string, unknown> = Record<string, unknown>>(
        query: string,
        ...bindings: unknown[]
      ) =>
        this.ctx.storage.sql.exec<T & Record<string, SqlStorageValue>>(
          query,
          ...bindings
        ),
      transactionSync: <T>(fn: () => T) => this.ctx.storage.transactionSync(fn),
    };
    this.core = new OnboardingLedgerCore(storageAdapter);
    ctx.blockConcurrencyWhile(async () => {
      this.core.initSchema();
    });
  }

  async getSecurityMode(): Promise<SecurityMode> {
    return this.core.getSecurityMode();
  }

  async setSecurityMode(mode: SecurityMode): Promise<SecurityMode> {
    return this.core.setSecurityMode(mode);
  }

  async issueBadge(name: string, email: string): Promise<IssuedBadgeResult> {
    return this.core.issueBadge(name, email);
  }

  async executeTool(
    toolName: string,
    rawArgs: unknown,
    origin: string
  ): Promise<ToolCallResult> {
    return this.core.executeTool(toolName, rawArgs, origin);
  }

  async inspectVerifyToken(
    token: string,
    ownerSessionToken: string | null
  ): Promise<ToolCallResult> {
    return this.core.inspectVerifyToken(token, ownerSessionToken);
  }

  async submitVerification(
    token: string,
    input: {
      name: string;
      email: string;
      ownerSessionToken?: string | null;
      ownerPin?: string | null;
      originHeader?: string | null;
      expectedOrigin?: string;
    }
  ): Promise<ToolCallResult> {
    return this.core.submitVerification(token, input);
  }

  async createMcpSession(
    clientName: string,
    protocolVersion: string
  ): Promise<string> {
    return this.core.createMcpSession(clientName, protocolVersion);
  }

  async markMcpInitialized(sessionId: string): Promise<boolean> {
    return this.core.markMcpInitialized(sessionId);
  }

  async hasMcpSession(sessionId: string): Promise<boolean> {
    return this.core.hasMcpSession(sessionId);
  }

  async deleteMcpSession(sessionId: string): Promise<boolean> {
    return this.core.deleteMcpSession(sessionId);
  }

  async recordWireEvent(event: {
    transport: "http-agents-md" | "mcp-jsonrpc" | "verify-flow" | "canary";
    method: string;
    path: string;
    toolOrRpc: string;
    statusCode: number;
    reqBytes: number;
    resBytes: number;
    detail: string;
  }): Promise<void> {
    this.core.recordWireEvent(event);
  }

  async getSnapshot(sessionId: string): Promise<LedgerSnapshot> {
    return this.core.getSnapshot(sessionId);
  }

  async resetLedger(
    sessionId: string,
    securityMode?: SecurityMode
  ): Promise<LedgerSnapshot> {
    return this.core.resetLedger(sessionId, securityMode);
  }
}

export default {
  async fetch(request: Request, env: Env): Promise<Response> {
    return handleRouterRequest(request, {
      getLedger(sessionId: string) {
        const id = env.ONBOARDING_LEDGER.idFromName(sessionId);
        return env.ONBOARDING_LEDGER.get(id);
      },
      fetchAsset(req: Request) {
        return env.ASSETS.fetch(req);
      },
    });
  },
} satisfies ExportedHandler<Env>;
