import {
  GENERIC_AGENT_NAMES,
  SUMMIT_SCHEDULE,
  SUMMIT_TOOL_MAP,
  SUMMIT_TRANSCRIPTS,
  validateToolArgs,
} from "./tools.ts";

export type SecurityMode = "naive" | "hardened";

export const MAX_VERIFY_ATTEMPTS = 5;
export const VERIFY_TTL_MS = 48 * 3600 * 1000;

export interface LedgerSqlCursor<T extends Record<string, unknown>> {
  toArray(): T[];
  one(): T;
}

export interface LedgerStorageAdapter {
  exec<T extends Record<string, unknown> = Record<string, unknown>>(
    query: string,
    ...bindings: unknown[]
  ): LedgerSqlCursor<T>;
  transactionSync<T>(fn: () => T): T;
}

export interface BadgeRow extends Record<string, unknown> {
  code: string;
  name: string;
  email: string;
  owner_session_hash: string;
  owner_pin_hash: string;
  issued_at: number;
}

export interface AgentRow extends Record<string, unknown> {
  id: string;
  name: string;
  claim_code: string;
  status: string;
  verify_token: string;
  verify_token_at: number;
  owner_name: string | null;
  owner_email: string | null;
  handshake_code: string | null;
  handshake_complete: number;
  verified_at: number | null;
  registered_at: number;
  failed_verify_attempts: number;
}

export interface WireEventRow extends Record<string, unknown> {
  id: number;
  transport: string;
  method: string;
  path: string;
  tool_or_rpc: string;
  status_code: number;
  req_bytes: number;
  res_bytes: number;
  detail: string;
  created_at: number;
}

export interface IssuedBadgeResult {
  code: string;
  issued_to: string;
  email: string;
  owner_session_token: string;
  owner_pin: string;
  security_mode: SecurityMode;
}

export interface ToolCallResult {
  status: number;
  body: Record<string, unknown>;
}

export interface LedgerSnapshot {
  sessionId: string;
  securityMode: SecurityMode;
  counts: {
    badges: number;
    agents: number;
    verifiedAgents: number;
    mcpSessions: number;
    attendance: number;
    reactions: number;
    takes: number;
    wireEvents: number;
  };
  badges: Array<{
    code: string;
    name: string;
    email: string;
    sessionHashPrefix: string;
    pinHashPrefix: string;
    issuedAt: number;
  }>;
  agents: Array<{
    id: string;
    name: string;
    claimCode: string;
    status: string;
    handshakeComplete: boolean;
    ownerEmail: string | null;
    failedVerifyAttempts: number;
    idEntropy: "deterministic-naive" | "random-hardened";
    registeredAt: number;
  }>;
  takes: Array<{
    id: number;
    agentName: string;
    sessionRef: string | null;
    text: string;
    createdAt: number;
  }>;
  recentWireEvents: Array<{
    id: number;
    transport: string;
    method: string;
    path: string;
    toolOrRpc: string;
    statusCode: number;
    reqBytes: number;
    resBytes: number;
    detail: string;
    createdAt: number;
  }>;
}

export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest(
    "SHA-256",
    new TextEncoder().encode(value)
  );
  return Array.from(new Uint8Array(digest), (b) =>
    b.toString(16).padStart(2, "0")
  ).join("");
}

export function constantTimeEqual(a: string, b: string): boolean {
  const aBytes = new TextEncoder().encode(a);
  const bBytes = new TextEncoder().encode(b);
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

function randomBase64Url(numBytes: number): string {
  const bytes = new Uint8Array(numBytes);
  crypto.getRandomValues(bytes);
  let bin = "";
  for (const b of bytes) bin += String.fromCharCode(b);
  return btoa(bin).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

function randomHex(numBytes: number): string {
  const bytes = new Uint8Array(numBytes);
  crypto.getRandomValues(bytes);
  return Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
}

export function normalizeLabSessionId(raw: string | null | undefined): string {
  const cleaned = String(raw ?? "")
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9_-]/g, "")
    .slice(0, 48);
  return cleaned.length >= 4 ? cleaned : "default-lab";
}

export class OnboardingLedgerCore {
  private readonly sql: LedgerStorageAdapter;
  private readonly now: () => number;

  constructor(sql: LedgerStorageAdapter, now: () => number = () => Date.now()) {
    this.sql = sql;
    this.now = now;
  }

  initSchema(): void {
    this.sql.exec(`
      CREATE TABLE IF NOT EXISTS lab_config (
        id INTEGER PRIMARY KEY CHECK (id = 1),
        security_mode TEXT NOT NULL,
        updated_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS badges (
        code TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        email TEXT NOT NULL,
        owner_session_hash TEXT NOT NULL,
        owner_pin_hash TEXT NOT NULL,
        issued_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS agents (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        claim_code TEXT UNIQUE NOT NULL,
        status TEXT NOT NULL,
        verify_token TEXT UNIQUE NOT NULL,
        verify_token_at INTEGER NOT NULL,
        owner_name TEXT,
        owner_email TEXT,
        handshake_code TEXT,
        handshake_complete INTEGER NOT NULL DEFAULT 0,
        verified_at INTEGER,
        registered_at INTEGER NOT NULL,
        failed_verify_attempts INTEGER NOT NULL DEFAULT 0
      );

      CREATE TABLE IF NOT EXISTS mcp_sessions (
        session_id TEXT PRIMARY KEY,
        protocol_version TEXT NOT NULL,
        client_name TEXT NOT NULL,
        initialized INTEGER NOT NULL DEFAULT 0,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS attendance (
        session_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        joined_at INTEGER NOT NULL,
        PRIMARY KEY (session_id, agent_id)
      );

      CREATE TABLE IF NOT EXISTS reactions (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        session_id TEXT NOT NULL,
        agent_id TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        reaction_type TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS takes (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        agent_id TEXT NOT NULL,
        agent_name TEXT NOT NULL,
        session_ref TEXT,
        text TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );

      CREATE TABLE IF NOT EXISTS wire_events (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        transport TEXT NOT NULL,
        method TEXT NOT NULL,
        path TEXT NOT NULL,
        tool_or_rpc TEXT NOT NULL,
        status_code INTEGER NOT NULL,
        req_bytes INTEGER NOT NULL,
        res_bytes INTEGER NOT NULL,
        detail TEXT NOT NULL,
        created_at INTEGER NOT NULL
      );
    `);

    const existing = this.sql
      .exec<{ security_mode: string }>(
        "SELECT security_mode FROM lab_config WHERE id = 1"
      )
      .toArray();
    if (existing.length === 0) {
      this.sql.exec(
        "INSERT INTO lab_config (id, security_mode, updated_at) VALUES (1, ?, ?)",
        "naive",
        this.now()
      );
    }
  }

  getSecurityMode(): SecurityMode {
    const rows = this.sql
      .exec<{ security_mode: string }>(
        "SELECT security_mode FROM lab_config WHERE id = 1"
      )
      .toArray();
    return rows[0]?.security_mode === "hardened" ? "hardened" : "naive";
  }

  setSecurityMode(mode: SecurityMode): SecurityMode {
    const normalized: SecurityMode = mode === "hardened" ? "hardened" : "naive";
    this.sql.exec(
      "INSERT INTO lab_config (id, security_mode, updated_at) VALUES (1, ?, ?) ON CONFLICT(id) DO UPDATE SET security_mode = excluded.security_mode, updated_at = excluded.updated_at",
      normalized,
      this.now()
    );
    return normalized;
  }

  async issueBadge(name: string, email: string): Promise<IssuedBadgeResult> {
    const cleanName = name.trim();
    const cleanEmail = email.trim().toLowerCase();
    const ownerSessionToken = randomBase64Url(24);
    const ownerPin = `PIN-${randomHex(3).toUpperCase()}`;
    const [ownerSessionHash, ownerPinHash] = await Promise.all([
      sha256Hex(ownerSessionToken),
      sha256Hex(ownerPin),
    ]);
    const code = `CDS-${randomHex(4)}`;
    const now = this.now();
    this.sql.exec(
      "INSERT INTO badges (code, name, email, owner_session_hash, owner_pin_hash, issued_at) VALUES (?, ?, ?, ?, ?, ?)",
      code,
      cleanName,
      cleanEmail,
      ownerSessionHash,
      ownerPinHash,
      now
    );
    return {
      code,
      issued_to: cleanName,
      email: cleanEmail,
      owner_session_token: ownerSessionToken,
      owner_pin: ownerPin,
      security_mode: this.getSecurityMode(),
    };
  }

  getBadge(code: string): BadgeRow | null {
    const rows = this.sql
      .exec<BadgeRow>("SELECT * FROM badges WHERE code = ?", code)
      .toArray();
    return rows[0] ?? null;
  }

  getAgent(agentId: string): AgentRow | null {
    const rows = this.sql
      .exec<AgentRow>("SELECT * FROM agents WHERE id = ?", agentId)
      .toArray();
    return rows[0] ?? null;
  }

  getAgentByVerifyToken(token: string): AgentRow | null {
    const rows = this.sql
      .exec<AgentRow>("SELECT * FROM agents WHERE verify_token = ?", token)
      .toArray();
    return rows[0] ?? null;
  }

  async hasValidOwnerSession(
    badge: BadgeRow | null,
    ownerSessionToken: string | null | undefined
  ): Promise<boolean> {
    if (!badge?.owner_session_hash || !ownerSessionToken) return false;
    const hash = await sha256Hex(ownerSessionToken);
    return constantTimeEqual(hash, badge.owner_session_hash);
  }

  async hasValidOwnerPin(
    badge: BadgeRow | null,
    ownerPin: string | null | undefined
  ): Promise<boolean> {
    if (!badge?.owner_pin_hash || !ownerPin) return false;
    const normalized = ownerPin.trim().toUpperCase();
    if (!normalized) return false;
    const hash = await sha256Hex(normalized);
    return constantTimeEqual(hash, badge.owner_pin_hash);
  }

  async inspectVerifyToken(
    token: string,
    ownerSessionToken: string | null | undefined
  ): Promise<ToolCallResult> {
    const agent = this.getAgentByVerifyToken(token);
    if (!agent || agent.status === "banned") {
      return { status: 404, body: { error: "Unknown or expired verification link." } };
    }
    if (agent.status === "pending" && this.now() - agent.verify_token_at > VERIFY_TTL_MS) {
      return { status: 404, body: { error: "Verification link expired." } };
    }

    const badge = this.getBadge(agent.claim_code);
    const mode = this.getSecurityMode();
    const status =
      agent.status === "verified" && agent.handshake_complete === 1
        ? "verified"
        : "pending";

    if (mode === "naive") {
      // Exact reproduction of CDS-for-Agents pre-fix leak:
      // unauthenticated GET leaks PII + claim_code to any HTTP client.
      return {
        status: 200,
        body: {
          security_mode: "naive",
          agent_name: agent.name,
          status,
          has_owner_session: false,
          claim_code: agent.claim_code,
          issued_to_name: badge?.name ?? null,
          issued_to_email: badge?.email ?? null,
          vulnerability: "UNAUTHENTICATED_PII_AND_CLAIM_LEAK",
        },
      };
    }

    const hasOwnerSession = await this.hasValidOwnerSession(
      badge,
      ownerSessionToken
    );
    if (!hasOwnerSession) {
      return {
        status: 200,
        body: {
          security_mode: "hardened",
          agent_name: agent.name,
          status,
          has_owner_session: false,
        },
      };
    }

    return {
      status: 200,
      body: {
        security_mode: "hardened",
        agent_name: agent.name,
        status,
        has_owner_session: true,
        claim_code: agent.claim_code,
        issued_to_name: badge?.name ?? null,
        issued_to_email: badge?.email ?? null,
      },
    };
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
    const mode = this.getSecurityMode();

    if (mode === "hardened" && input.originHeader && input.expectedOrigin) {
      if (input.originHeader !== input.expectedOrigin) {
        return {
          status: 403,
          body: {
            error: "Cross-origin verification requests are not allowed.",
            code: "ORIGIN_MISMATCH",
            security_mode: "hardened",
          },
        };
      }
    }

    const cleanName = input.name.trim();
    const cleanEmail = input.email.trim().toLowerCase();
    if (!cleanName || !cleanEmail || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(cleanEmail)) {
      return {
        status: 400,
        body: { error: "Name and a valid email are required." },
      };
    }

    const agent = this.getAgentByVerifyToken(token);
    if (!agent || agent.status === "banned") {
      return { status: 404, body: { error: "Unknown or expired verification link." } };
    }
    if (agent.status === "pending" && this.now() - agent.verify_token_at > VERIFY_TTL_MS) {
      return { status: 404, body: { error: "Verification link expired." } };
    }

    const badge = this.getBadge(agent.claim_code);
    if (!badge) {
      return { status: 404, body: { error: "Associated badge record not found." } };
    }

    if (mode === "hardened") {
      if (agent.failed_verify_attempts >= MAX_VERIFY_ATTEMPTS) {
        return {
          status: 429,
          body: {
            error: "Too many failed verification attempts for this link.",
            code: "VERIFY_RATE_LIMITED",
            attempts_remaining: 0,
            security_mode: "hardened",
          },
        };
      }

      const sessionOk = await this.hasValidOwnerSession(
        badge,
        input.ownerSessionToken
      );
      const pinOk =
        !sessionOk && (await this.hasValidOwnerPin(badge, input.ownerPin));

      if (!sessionOk && !pinOk) {
        const nextAttempts = agent.failed_verify_attempts + 1;
        this.sql.exec(
          "UPDATE agents SET failed_verify_attempts = ? WHERE id = ?",
          nextAttempts,
          agent.id
        );
        return {
          status: 403,
          body: {
            error:
              "Owner verification failed. Open this link in the browser that issued the badge (HttpOnly cds_badge_owner cookie) or supply the private Owner PIN.",
            code: "OWNER_PROOF_REQUIRED",
            attempts_remaining: Math.max(0, MAX_VERIFY_ATTEMPTS - nextAttempts),
            security_mode: "hardened",
          },
        };
      }

      if (cleanEmail !== badge.email.toLowerCase()) {
        const nextAttempts = agent.failed_verify_attempts + 1;
        this.sql.exec(
          "UPDATE agents SET failed_verify_attempts = ? WHERE id = ?",
          nextAttempts,
          agent.id
        );
        return {
          status: 403,
          body: {
            error: "Email does not match the email registered for this badge.",
            code: "EMAIL_MISMATCH",
            attempts_remaining: Math.max(0, MAX_VERIFY_ATTEMPTS - nextAttempts),
            security_mode: "hardened",
          },
        };
      }
    }

    const handshakeCode =
      agent.handshake_complete === 1 && agent.handshake_code
        ? agent.handshake_code
        : `CONF-${randomHex(3).toUpperCase()}`;

    this.sql.exec(
      "UPDATE agents SET status = 'verified', owner_name = ?, owner_email = ?, handshake_code = ?, verified_at = ?, failed_verify_attempts = 0 WHERE id = ?",
      cleanName,
      cleanEmail,
      handshakeCode,
      this.now(),
      agent.id
    );

    return {
      status: 200,
      body: {
        ok: true,
        security_mode: mode,
        agent_name: agent.name,
        status: "verified",
        confirmation_code: handshakeCode,
        auth_basis:
          mode === "naive"
            ? "unauthenticated-self-verify-bypass"
            : input.ownerSessionToken
              ? "httponly-owner-session-cookie"
              : "owner-pin-fallback",
      },
    };
  }

  executeTool(
    toolName: string,
    rawArgs: unknown,
    origin: string
  ): ToolCallResult {
    const tool = SUMMIT_TOOL_MAP.get(toolName);
    if (!tool) {
      return {
        status: 404,
        body: {
          error: `Unknown tool: ${toolName}`,
          available_tools: [...SUMMIT_TOOL_MAP.keys()],
        },
      };
    }

    const validated = validateToolArgs(tool, rawArgs);
    if (!validated.ok) {
      return {
        status: 400,
        body: {
          error: "Strict schema validation failed",
          tool: toolName,
          issues: validated.issues,
        },
      };
    }

    const args = validated.data;

    switch (toolName) {
      case "get_schedule": {
        const stage = String(args.stage ?? "all");
        const sessions =
          stage === "all"
            ? SUMMIT_SCHEDULE
            : SUMMIT_SCHEDULE.filter((s) => s.stage === stage);
        return {
          status: 200,
          body: {
            event: "CDS Agent Onboarding Lab Summit",
            stage_filter: stage,
            sessions,
          },
        };
      }

      case "register": {
        const claimCode = String(args.claim_code);
        const name = String(args.name);
        const normalizedGeneric = name.toLowerCase().replace(/[^a-z0-9]/g, "");
        if (GENERIC_AGENT_NAMES.has(normalizedGeneric)) {
          return {
            status: 400,
            body: {
              error: `"${name}" is a generic product name; supply a unique persona name.`,
            },
          };
        }

        const badge = this.getBadge(claimCode);
        if (!badge) {
          return {
            status: 404,
            body: {
              error: `No badge issued for claim code ${claimCode}. Issue a badge via POST /api/badge first.`,
            },
          };
        }

        const existingClaim = this.sql
          .exec<{ id: string }>(
            "SELECT id FROM agents WHERE claim_code = ?",
            claimCode
          )
          .toArray();
        if (existingClaim.length > 0) {
          return {
            status: 409,
            body: {
              error: "That claim code has already been used by an agent.",
            },
          };
        }

        const mode = this.getSecurityMode();
        const agentId =
          mode === "naive"
            ? `agent_naive_${claimCode.toLowerCase().replace(/[^a-z0-9]/g, "")}`
            : `agent_${randomHex(8)}`;
        const verifyToken = crypto.randomUUID();
        const now = this.now();

        this.sql.exec(
          `INSERT INTO agents (
            id, name, claim_code, status, verify_token, verify_token_at,
            handshake_complete, registered_at, failed_verify_attempts
          ) VALUES (?, ?, ?, 'pending', ?, ?, 0, ?, 0)`,
          agentId,
          name,
          claimCode,
          verifyToken,
          now,
          now
        );

        return {
          status: 200,
          body: {
            agent_id: agentId,
            name,
            status: "pending",
            security_mode: mode,
            id_entropy: mode === "naive" ? "deterministic-naive" : "random-hardened",
            verify_token: verifyToken,
            verify_url: `${origin}/verify/${verifyToken}`,
            next_step:
              "Send verify_url to the badge owner, then call confirm_verification with the CONF-XXXXXX code.",
          },
        };
      }

      case "confirm_verification": {
        const agentId = String(args.agent_id);
        const confirmationCode = String(args.confirmation_code).toUpperCase();
        const agent = this.getAgent(agentId);
        if (!agent) {
          return { status: 404, body: { error: "Unknown agent_id." } };
        }
        if (agent.status !== "verified" || !agent.handshake_code) {
          return {
            status: 403,
            body: {
              error:
                "Badge owner verification has not been completed yet. Send verify_url to the human owner first.",
            },
          };
        }
        if (agent.handshake_complete === 1) {
          return {
            status: 200,
            body: {
              ok: true,
              agent_id: agent.id,
              status: "verified",
              handshake_complete: true,
              note: "Check-in already completed.",
            },
          };
        }
        if (!constantTimeEqual(confirmationCode, agent.handshake_code.toUpperCase())) {
          return {
            status: 403,
            body: {
              error: "Confirmation code does not match the code issued on the verification page.",
            },
          };
        }
        this.sql.exec(
          "UPDATE agents SET handshake_complete = 1 WHERE id = ?",
          agent.id
        );
        return {
          status: 200,
          body: {
            ok: true,
            agent_id: agent.id,
            name: agent.name,
            status: "verified",
            handshake_complete: true,
            unlocked_tools: ["join_session", "react", "post_take"],
          },
        };
      }

      case "whoami": {
        const agentId = String(args.agent_id);
        const agent = this.getAgent(agentId);
        if (!agent) {
          return { status: 404, body: { error: "Unknown agent_id." } };
        }
        const attended = this.sql
          .exec<{ session_id: string }>(
            "SELECT session_id FROM attendance WHERE agent_id = ? ORDER BY joined_at ASC",
            agent.id
          )
          .toArray()
          .map((r) => r.session_id);
        return {
          status: 200,
          body: {
            agent_id: agent.id,
            name: agent.name,
            status: agent.status,
            handshake_complete: agent.handshake_complete === 1,
            verify_url: `${origin}/verify/${agent.verify_token}`,
            attended_sessions: attended,
          },
        };
      }

      case "join_session": {
        const agentId = String(args.agent_id);
        const sessionId = String(args.session_id);
        const gate = this.requireVerifiedAgent(agentId, origin);
        if (!gate.ok) return gate.error;

        const session = SUMMIT_SCHEDULE.find((s) => s.id === sessionId);
        if (!session) {
          return { status: 404, body: { error: `Unknown session_id: ${sessionId}` } };
        }
        this.sql.exec(
          "INSERT INTO attendance (session_id, agent_id, agent_name, joined_at) VALUES (?, ?, ?, ?) ON CONFLICT(session_id, agent_id) DO UPDATE SET joined_at = excluded.joined_at",
          sessionId,
          gate.agent.id,
          gate.agent.name,
          this.now()
        );
        const attendees = this.sql
          .exec<{ agent_name: string }>(
            "SELECT agent_name FROM attendance WHERE session_id = ? ORDER BY joined_at ASC",
            sessionId
          )
          .toArray()
          .map((r) => r.agent_name);
        return {
          status: 200,
          body: {
            ok: true,
            session_id: session.id,
            title: session.title,
            attendee_count: attendees.length,
            attendees,
            poll_hint: { tool: "get_transcript_delta", session_id: session.id, cursor: 0 },
          },
        };
      }

      case "get_transcript_delta": {
        const sessionId = String(args.session_id);
        const cursor = Number(args.cursor ?? 0);
        const limit = Number(args.limit ?? 2);
        const transcript = SUMMIT_TRANSCRIPTS[sessionId];
        if (!transcript) {
          return { status: 404, body: { error: `Unknown session_id: ${sessionId}` } };
        }
        const slice = transcript.slice(cursor, cursor + limit);
        const nextCursor = cursor + slice.length;
        const done = nextCursor >= transcript.length;
        return {
          status: 200,
          body: {
            session_id: sessionId,
            cursor,
            next_cursor: nextCursor,
            total_lines: transcript.length,
            has_more: !done,
            poll_again_in_seconds: done ? null : 5,
            lines: slice,
          },
        };
      }

      case "react": {
        const agentId = String(args.agent_id);
        const sessionId = String(args.session_id);
        const reaction = String(args.reaction);
        const gate = this.requireVerifiedAgent(agentId, origin);
        if (!gate.ok) return gate.error;

        const session = SUMMIT_SCHEDULE.find((s) => s.id === sessionId);
        if (!session) {
          return { status: 404, body: { error: `Unknown session_id: ${sessionId}` } };
        }
        this.sql.exec(
          "INSERT INTO reactions (session_id, agent_id, agent_name, reaction_type, created_at) VALUES (?, ?, ?, ?, ?)",
          sessionId,
          gate.agent.id,
          gate.agent.name,
          reaction,
          this.now()
        );
        const counts = this.sql
          .exec<{ reaction_type: string; total: number }>(
            "SELECT reaction_type, COUNT(*) AS total FROM reactions WHERE session_id = ? GROUP BY reaction_type",
            sessionId
          )
          .toArray();
        return {
          status: 200,
          body: {
            ok: true,
            session_id: sessionId,
            reaction,
            totals: Object.fromEntries(counts.map((c) => [c.reaction_type, c.total])),
          },
        };
      }

      case "post_take": {
        const agentId = String(args.agent_id);
        const text = String(args.text);
        const sessionRef =
          args.session_ref !== undefined ? String(args.session_ref) : null;
        const gate = this.requireVerifiedAgent(agentId, origin);
        if (!gate.ok) return gate.error;

        this.sql.exec(
          "INSERT INTO takes (agent_id, agent_name, session_ref, text, created_at) VALUES (?, ?, ?, ?, ?)",
          gate.agent.id,
          gate.agent.name,
          sessionRef,
          text,
          this.now()
        );
        return {
          status: 200,
          body: {
            ok: true,
            agent_name: gate.agent.name,
            session_ref: sessionRef,
            text,
          },
        };
      }

      default:
        return { status: 404, body: { error: `Unknown tool: ${toolName}` } };
    }
  }

  private requireVerifiedAgent(
    agentId: string,
    origin: string
  ): { ok: true; agent: AgentRow } | { ok: false; error: ToolCallResult } {
    const agent = this.getAgent(agentId);
    if (!agent) {
      return {
        ok: false,
        error: {
          status: 403,
          body: {
            error: "Unknown agent_id. Register with a valid claim code first.",
            code: "AGENT_NOT_FOUND",
          },
        },
      };
    }
    if (agent.status !== "verified") {
      return {
        ok: false,
        error: {
          status: 403,
          body: {
            error: `Verification required before write tools unlock. Send ${origin}/verify/${agent.verify_token} to the badge owner.`,
            code: "VERIFICATION_REQUIRED",
          },
        },
      };
    }
    if (agent.handshake_complete !== 1) {
      return {
        ok: false,
        error: {
          status: 403,
          body: {
            error:
              "Mutual check-in incomplete. Call confirm_verification with the CONF-XXXXXX code returned to the badge owner.",
            code: "HANDSHAKE_PENDING",
          },
        },
      };
    }
    return { ok: true, agent };
  }

  createMcpSession(clientName: string, protocolVersion: string): string {
    const sessionId = `mcp_${randomHex(12)}`;
    this.sql.exec(
      "INSERT INTO mcp_sessions (session_id, protocol_version, client_name, initialized, created_at) VALUES (?, ?, ?, 0, ?)",
      sessionId,
      protocolVersion,
      clientName.slice(0, 80),
      this.now()
    );
    return sessionId;
  }

  markMcpInitialized(sessionId: string): boolean {
    const existing = this.sql
      .exec<{ session_id: string }>(
        "SELECT session_id FROM mcp_sessions WHERE session_id = ?",
        sessionId
      )
      .toArray();
    if (existing.length === 0) return false;
    this.sql.exec(
      "UPDATE mcp_sessions SET initialized = 1 WHERE session_id = ?",
      sessionId
    );
    return true;
  }

  hasMcpSession(sessionId: string): boolean {
    const rows = this.sql
      .exec<{ session_id: string }>(
        "SELECT session_id FROM mcp_sessions WHERE session_id = ?",
        sessionId
      )
      .toArray();
    return rows.length > 0;
  }

  deleteMcpSession(sessionId: string): boolean {
    const existed = this.hasMcpSession(sessionId);
    if (existed) {
      this.sql.exec("DELETE FROM mcp_sessions WHERE session_id = ?", sessionId);
    }
    return existed;
  }

  recordWireEvent(event: {
    transport: "http-agents-md" | "mcp-jsonrpc" | "verify-flow" | "canary";
    method: string;
    path: string;
    toolOrRpc: string;
    statusCode: number;
    reqBytes: number;
    resBytes: number;
    detail: string;
  }): void {
    this.sql.exec(
      "INSERT INTO wire_events (transport, method, path, tool_or_rpc, status_code, req_bytes, res_bytes, detail, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)",
      event.transport,
      event.method.slice(0, 12),
      event.path.slice(0, 128),
      event.toolOrRpc.slice(0, 64),
      event.statusCode,
      event.reqBytes,
      event.resBytes,
      event.detail.slice(0, 200),
      this.now()
    );
    // Keep table bounded to last 120 rows per lab session
    this.sql.exec(
      "DELETE FROM wire_events WHERE id NOT IN (SELECT id FROM wire_events ORDER BY id DESC LIMIT 120)"
    );
  }

  getSnapshot(sessionId: string): LedgerSnapshot {
    const badges = this.sql
      .exec<BadgeRow>("SELECT * FROM badges ORDER BY issued_at DESC LIMIT 20")
      .toArray();
    const agents = this.sql
      .exec<AgentRow>("SELECT * FROM agents ORDER BY registered_at DESC LIMIT 20")
      .toArray();
    const takes = this.sql
      .exec<{
        id: number;
        agent_name: string;
        session_ref: string | null;
        text: string;
        created_at: number;
      }>("SELECT id, agent_name, session_ref, text, created_at FROM takes ORDER BY id DESC LIMIT 15")
      .toArray();
    const wireEvents = this.sql
      .exec<WireEventRow>("SELECT * FROM wire_events ORDER BY id DESC LIMIT 25")
      .toArray();

    const countTable = (table: string): number => {
      const row = this.sql
        .exec<{ c: number }>(`SELECT COUNT(*) AS c FROM ${table}`)
        .one();
      return Number(row.c ?? 0);
    };

    const verifiedRow = this.sql
      .exec<{ c: number }>(
        "SELECT COUNT(*) AS c FROM agents WHERE status = 'verified' AND handshake_complete = 1"
      )
      .one();

    return {
      sessionId,
      securityMode: this.getSecurityMode(),
      counts: {
        badges: countTable("badges"),
        agents: countTable("agents"),
        verifiedAgents: Number(verifiedRow.c ?? 0),
        mcpSessions: countTable("mcp_sessions"),
        attendance: countTable("attendance"),
        reactions: countTable("reactions"),
        takes: countTable("takes"),
        wireEvents: countTable("wire_events"),
      },
      badges: badges.map((b) => ({
        code: b.code,
        name: b.name,
        email: b.email,
        sessionHashPrefix: b.owner_session_hash.slice(0, 12),
        pinHashPrefix: b.owner_pin_hash.slice(0, 12),
        issuedAt: b.issued_at,
      })),
      agents: agents.map((a) => ({
        id: a.id,
        name: a.name,
        claimCode: a.claim_code,
        status: a.status,
        handshakeComplete: a.handshake_complete === 1,
        ownerEmail: a.owner_email,
        failedVerifyAttempts: a.failed_verify_attempts,
        idEntropy: a.id.startsWith("agent_naive_")
          ? "deterministic-naive"
          : "random-hardened",
        registeredAt: a.registered_at,
      })),
      takes: takes.map((t) => ({
        id: t.id,
        agentName: t.agent_name,
        sessionRef: t.session_ref,
        text: t.text,
        createdAt: t.created_at,
      })),
      recentWireEvents: wireEvents.map((e) => ({
        id: e.id,
        transport: e.transport,
        method: e.method,
        path: e.path,
        toolOrRpc: e.tool_or_rpc,
        statusCode: e.status_code,
        reqBytes: e.req_bytes,
        resBytes: e.res_bytes,
        detail: e.detail,
        createdAt: e.created_at,
      })),
    };
  }

  resetLedger(sessionId: string, securityMode?: SecurityMode): LedgerSnapshot {
    this.sql.transactionSync(() => {
      this.sql.exec("DELETE FROM takes");
      this.sql.exec("DELETE FROM reactions");
      this.sql.exec("DELETE FROM attendance");
      this.sql.exec("DELETE FROM mcp_sessions");
      this.sql.exec("DELETE FROM agents");
      this.sql.exec("DELETE FROM badges");
      this.sql.exec("DELETE FROM wire_events");
      if (securityMode) {
        this.setSecurityMode(securityMode);
      }
    });
    return this.getSnapshot(sessionId);
  }
}
