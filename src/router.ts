import {
  normalizeLabSessionId,
  type IssuedBadgeResult,
  type LedgerSnapshot,
  type SecurityMode,
  type ToolCallResult,
} from "./ledger-core.ts";
import {
  CANARY_OVERRIDE_BLOCK,
  estimateTokens,
  MCP_RESOURCES,
  renderAgentsMarkdown,
  SUMMIT_SCHEDULE,
  SUMMIT_TOOLS,
  SUMMIT_TRANSCRIPTS,
  toolToMcpDefinition,
} from "./tools.ts";

export const MCP_PROTOCOL_VERSION = "2025-03-26";

export const CSP_HEADER = [
  "default-src 'self'",
  "script-src 'self' https://llmchannel.dev",
  "style-src 'self' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data:",
  "frame-src 'self' https://llmchannel.dev",
  "connect-src 'self' http://localhost:11434 http://127.0.0.1:11434",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self' https://aifoc.us https://*.aifoc.us http://localhost:* http://127.0.0.1:*",
].join("; ");

export interface LedgerStub {
  getSecurityMode(): Promise<SecurityMode>;
  setSecurityMode(mode: SecurityMode): Promise<SecurityMode>;
  issueBadge(name: string, email: string): Promise<IssuedBadgeResult>;
  executeTool(
    toolName: string,
    rawArgs: unknown,
    origin: string
  ): Promise<ToolCallResult>;
  inspectVerifyToken(
    token: string,
    ownerSessionToken: string | null
  ): Promise<ToolCallResult>;
  submitVerification(
    token: string,
    input: {
      name: string;
      email: string;
      ownerSessionToken?: string | null;
      ownerPin?: string | null;
      originHeader?: string | null;
      expectedOrigin?: string;
    }
  ): Promise<ToolCallResult>;
  createMcpSession(clientName: string, protocolVersion: string): Promise<string>;
  markMcpInitialized(sessionId: string): Promise<boolean>;
  hasMcpSession(sessionId: string): Promise<boolean>;
  deleteMcpSession(sessionId: string): Promise<boolean>;
  recordWireEvent(event: {
    transport: "http-agents-md" | "mcp-jsonrpc" | "verify-flow" | "canary";
    method: string;
    path: string;
    toolOrRpc: string;
    statusCode: number;
    reqBytes: number;
    resBytes: number;
    detail: string;
  }): Promise<void>;
  getSnapshot(sessionId: string): Promise<LedgerSnapshot>;
  resetLedger(sessionId: string, securityMode?: SecurityMode): Promise<LedgerSnapshot>;
}

export interface RouterDeps {
  getLedger(sessionId: string): LedgerStub;
  fetchAsset(request: Request): Promise<Response>;
}

const TEXT_ENCODER = new TextEncoder();
const MAX_BODY_BYTES = 64 * 1024;

function byteLength(text: string): number {
  return TEXT_ENCODER.encode(text).byteLength;
}

function applySecurityHeaders(headers: Headers, isHtml = false): void {
  headers.delete("X-Frame-Options");
  headers.set("X-Content-Type-Options", "nosniff");
  headers.set("Referrer-Policy", "no-referrer");
  headers.set("Permissions-Policy", "camera=(), microphone=(), geolocation=()");
  if (isHtml) {
    headers.set("Content-Security-Policy", CSP_HEADER);
  }
}

export function readCookie(
  cookieHeader: string | null,
  name: string
): string | null {
  if (!cookieHeader) return null;
  for (const part of cookieHeader.split(";")) {
    const idx = part.indexOf("=");
    if (idx === -1) continue;
    if (part.slice(0, idx).trim() === name) {
      return part.slice(idx + 1).trim();
    }
  }
  return null;
}

function resolveLabSessionId(request: Request, url: URL): string {
  const fromHeader = request.headers.get("X-Lab-Session");
  const fromQuery = url.searchParams.get("session");
  const fromCookie = readCookie(request.headers.get("Cookie"), "lab_session");
  return normalizeLabSessionId(fromHeader || fromQuery || fromCookie);
}

function jsonResponse(
  body: unknown,
  status: number,
  extraHeaders: Record<string, string> = {},
  method = "GET"
): Response {
  const serialized = JSON.stringify(body, null, 2);
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Wire-Res-Bytes": String(byteLength(serialized)),
    ...extraHeaders,
  });
  applySecurityHeaders(headers, false);
  return new Response(method === "HEAD" ? null : serialized, { status, headers });
}

async function readJsonBody(
  request: Request
): Promise<
  | { ok: true; data: unknown; rawBytes: number }
  | { ok: false; response: Response }
> {
  const raw = new Uint8Array(await request.arrayBuffer());
  if (raw.byteLength > MAX_BODY_BYTES) {
    return {
      ok: false,
      response: jsonResponse(
        { error: `Request body exceeds ${MAX_BODY_BYTES} bytes.` },
        413
      ),
    };
  }
  if (raw.byteLength === 0) {
    return { ok: true, data: {}, rawBytes: 0 };
  }
  try {
    const text = new TextDecoder().decode(raw);
    return { ok: true, data: JSON.parse(text), rawBytes: raw.byteLength };
  } catch {
    return {
      ok: false,
      response: jsonResponse({ error: "Request body must be valid JSON." }, 400),
    };
  }
}

function renderVerifyHtml(token: string): string {
  const safeToken = token.replace(/[^a-zA-Z0-9_-]/g, "");
  return [
    "<!DOCTYPE html>",
    '<html lang="en">',
    "<head>",
    '  <meta charset="utf-8">',
    '  <meta name="viewport" content="width=device-width, initial-scale=1.0">',
    "  <title>Verify Agent Ownership — /agents.md vs. MCP Onboarding Lab</title>",
    '  <link rel="stylesheet" href="/styles.css">',
    '  <script type="module" src="/verify.js"></script>',
    "</head>",
    '<body class="verify-page">',
    '  <main class="container page-main verify-shell">',
    '    <section class="panel verify-card" aria-labelledby="verify-title">',
    '      <p class="kicker">Human Badge Ownership Check</p>',
    '      <h1 id="verify-title">Verify Agent Check-In</h1>',
    `      <p class="lede">Verification token: <code id="verify-token-code">${safeToken}</code></p>`,
    '      <div id="verify-state-box" class="verify-state-box" aria-live="polite">Loading verification state...</div>',
    '      <form id="verify-form" class="form-grid">',
    '        <div class="field">',
    '          <label for="verify-name">Badge Owner Name</label>',
    '          <input id="verify-name" name="name" type="text" required placeholder="Alex Rivera">',
    "        </div>",
    '        <div class="field">',
    '          <label for="verify-email">Badge Owner Email</label>',
    '          <input id="verify-email" name="email" type="email" required placeholder="alex@example.com">',
    "        </div>",
    '        <div class="field full-span">',
    '          <label for="verify-pin">Owner PIN (required only if opened in a different browser without HttpOnly cookie)</label>',
    '          <input id="verify-pin" name="owner_pin" type="text" placeholder="PIN-XXXXXX">',
    "        </div>",
    '        <div class="form-actions full-span">',
    '          <button type="submit" class="primary-btn">Confirm Ownership &amp; Issue CONF Code</button>',
    '          <a class="secondary-link" href="/">Back to Lab Workbench</a>',
    "        </div>",
    "      </form>",
    '      <pre tabindex="0" class="code-view compact-pre"><code id="verify-result-code">Submit the form to test POST /api/verify/:token with your browser session cookie or Owner PIN.</code></pre>',
    "    </section>",
    "  </main>",
    "</body>",
    "</html>",
  ].join("\n");
}

function mcpJsonRpcResponse(
  id: string | number | null,
  payload: { result?: unknown; error?: { code: number; message: string; data?: unknown } },
  status = 200,
  extraHeaders: Record<string, string> = {}
): { response: Response; resBytes: number } {
  const body =
    payload.error !== undefined
      ? { jsonrpc: "2.0", id, error: payload.error }
      : { jsonrpc: "2.0", id, result: payload.result };
  const serialized = JSON.stringify(body, null, 2);
  const resBytes = byteLength(serialized);
  const headers = new Headers({
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
    "X-Wire-Res-Bytes": String(resBytes),
    ...extraHeaders,
  });
  applySecurityHeaders(headers, false);
  return {
    response: new Response(serialized, { status, headers }),
    resBytes,
  };
}

async function handleMcpRequest(
  request: Request,
  url: URL,
  ledger: LedgerStub
): Promise<Response> {
  if (request.method === "DELETE") {
    const sid = request.headers.get("Mcp-Session-Id");
    if (!sid) {
      return jsonResponse({ error: "Missing Mcp-Session-Id header." }, 400);
    }
    const deleted = await ledger.deleteMcpSession(sid);
    if (!deleted) {
      return jsonResponse({ error: "Unknown MCP session." }, 404);
    }
    const headers = new Headers({
      "Cache-Control": "no-store",
      "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
    });
    applySecurityHeaders(headers, false);
    return new Response(null, { status: 204, headers });
  }

  if (request.method === "GET") {
    const accept = request.headers.get("Accept") ?? "";
    if (!accept.includes("text/event-stream")) {
      return jsonResponse(
        {
          error:
            "GET /mcp requires Accept: text/event-stream; send JSON-RPC requests via POST /mcp.",
          protocolVersion: MCP_PROTOCOL_VERSION,
        },
        405,
        { Allow: "POST, GET, DELETE" }
      );
    }
    const sid = request.headers.get("Mcp-Session-Id") ?? "stateless";
    const eventFrame = `event: endpoint\ndata: ${JSON.stringify({
      sessionId: sid,
      protocolVersion: MCP_PROTOCOL_VERSION,
      note: "Streamable HTTP SSE channel active",
    })}\n\n`;
    const headers = new Headers({
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-store",
      "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
    });
    applySecurityHeaders(headers, false);
    return new Response(eventFrame, { status: 200, headers });
  }

  if (request.method !== "POST") {
    return jsonResponse(
      { error: "Method not allowed; use POST /mcp." },
      405,
      { Allow: "POST, GET, DELETE" }
    );
  }

  const parsed = await readJsonBody(request);
  if (!parsed.ok) return parsed.response;

  const rpc = parsed.data as {
    jsonrpc?: string;
    id?: string | number | null;
    method?: string;
    params?: Record<string, unknown>;
  };

  if (!rpc || typeof rpc !== "object" || rpc.jsonrpc !== "2.0" || typeof rpc.method !== "string") {
    const { response } = mcpJsonRpcResponse(
      null,
      { error: { code: -32600, message: "Invalid JSON-RPC 2.0 request object." } },
      400
    );
    return response;
  }

  const rpcId = rpc.id ?? null;
  const method = rpc.method;
  const params = (rpc.params && typeof rpc.params === "object" ? rpc.params : {}) as Record<
    string,
    unknown
  >;
  const existingSessionId = request.headers.get("Mcp-Session-Id");

  if (method === "initialize") {
    const clientInfo = (params.clientInfo ?? {}) as Record<string, unknown>;
    const clientName =
      typeof clientInfo.name === "string" ? clientInfo.name : "mcp-client";
    const sessionId = await ledger.createMcpSession(
      clientName,
      MCP_PROTOCOL_VERSION
    );
    const { response, resBytes } = mcpJsonRpcResponse(
      rpcId,
      {
        result: {
          protocolVersion: MCP_PROTOCOL_VERSION,
          capabilities: {
            tools: { listChanged: false },
            resources: { subscribe: false, listChanged: false },
            logging: {},
          },
          serverInfo: {
            name: "agents-md-vs-mcp-onboarding-lab",
            version: "1.0.0",
          },
          instructions:
            "Single-sourced from SUMMIT_TOOLS. Call tools/list to inspect JSON Schemas or resources/list for cds:// resources.",
        },
      },
      200,
      {
        "Mcp-Session-Id": sessionId,
        "X-Wire-Req-Bytes": String(parsed.rawBytes),
      }
    );
    await ledger.recordWireEvent({
      transport: "mcp-jsonrpc",
      method: "POST",
      path: "/mcp",
      toolOrRpc: "initialize",
      statusCode: 200,
      reqBytes: parsed.rawBytes,
      resBytes,
      detail: `session=${sessionId} client=${clientName}`,
    });
    return response;
  }

  if (method === "notifications/initialized") {
    if (existingSessionId) {
      await ledger.markMcpInitialized(existingSessionId);
    }
    const headers = new Headers({
      "Cache-Control": "no-store",
      "MCP-Protocol-Version": MCP_PROTOCOL_VERSION,
      "X-Wire-Req-Bytes": String(parsed.rawBytes),
      "X-Wire-Res-Bytes": "0",
    });
    if (existingSessionId) {
      headers.set("Mcp-Session-Id", existingSessionId);
    }
    applySecurityHeaders(headers, false);
    await ledger.recordWireEvent({
      transport: "mcp-jsonrpc",
      method: "POST",
      path: "/mcp",
      toolOrRpc: "notifications/initialized",
      statusCode: 202,
      reqBytes: parsed.rawBytes,
      resBytes: 0,
      detail: existingSessionId ? `session=${existingSessionId}` : "stateless",
    });
    return new Response(null, { status: 202, headers });
  }

  if (method === "ping") {
    const { response, resBytes } = mcpJsonRpcResponse(
      rpcId,
      { result: {} },
      200,
      { "X-Wire-Req-Bytes": String(parsed.rawBytes) }
    );
    await ledger.recordWireEvent({
      transport: "mcp-jsonrpc",
      method: "POST",
      path: "/mcp",
      toolOrRpc: "ping",
      statusCode: 200,
      reqBytes: parsed.rawBytes,
      resBytes,
      detail: "pong",
    });
    return response;
  }

  if (method === "tools/list") {
    const tools = SUMMIT_TOOLS.map(toolToMcpDefinition);
    const { response, resBytes } = mcpJsonRpcResponse(
      rpcId,
      { result: { tools } },
      200,
      {
        "X-Wire-Req-Bytes": String(parsed.rawBytes),
        ...(existingSessionId ? { "Mcp-Session-Id": existingSessionId } : {}),
      }
    );
    await ledger.recordWireEvent({
      transport: "mcp-jsonrpc",
      method: "POST",
      path: "/mcp",
      toolOrRpc: "tools/list",
      statusCode: 200,
      reqBytes: parsed.rawBytes,
      resBytes,
      detail: `${tools.length} JSON Schema tool definitions`,
    });
    return response;
  }

  if (method === "tools/call") {
    const toolName = typeof params.name === "string" ? params.name : "";
    const toolArgs = params.arguments ?? {};
    const toolResult = await ledger.executeTool(toolName, toolArgs, url.origin);
    const isError = toolResult.status >= 400;
    const { response, resBytes } = mcpJsonRpcResponse(
      rpcId,
      {
        result: {
          content: [
            {
              type: "text",
              text: JSON.stringify(toolResult.body, null, 2),
            },
          ],
          isError,
          structuredContent: toolResult.body,
        },
      },
      200,
      {
        "X-Wire-Req-Bytes": String(parsed.rawBytes),
        "X-Tool-Http-Status": String(toolResult.status),
        ...(existingSessionId ? { "Mcp-Session-Id": existingSessionId } : {}),
      }
    );
    await ledger.recordWireEvent({
      transport: "mcp-jsonrpc",
      method: "POST",
      path: "/mcp",
      toolOrRpc: `tools/call:${toolName || "missing"}`,
      statusCode: toolResult.status,
      reqBytes: parsed.rawBytes,
      resBytes,
      detail: isError
        ? String(toolResult.body.error ?? "tool error")
        : `ok (${toolName})`,
    });
    return response;
  }

  if (method === "resources/list") {
    const { response, resBytes } = mcpJsonRpcResponse(
      rpcId,
      { result: { resources: MCP_RESOURCES } },
      200,
      {
        "X-Wire-Req-Bytes": String(parsed.rawBytes),
        ...(existingSessionId ? { "Mcp-Session-Id": existingSessionId } : {}),
      }
    );
    await ledger.recordWireEvent({
      transport: "mcp-jsonrpc",
      method: "POST",
      path: "/mcp",
      toolOrRpc: "resources/list",
      statusCode: 200,
      reqBytes: parsed.rawBytes,
      resBytes,
      detail: `${MCP_RESOURCES.length} resources`,
    });
    return response;
  }

  if (method === "resources/read") {
    const uri = typeof params.uri === "string" ? params.uri : "";
    let textContent: string | null = null;
    if (uri === "cds://schedule") {
      textContent = JSON.stringify(
        { event: "CDS Agent Onboarding Lab Summit", sessions: SUMMIT_SCHEDULE },
        null,
        2
      );
    } else if (uri === "cds://sessions/keynote-webmcp/transcript") {
      textContent = JSON.stringify(
        { session_id: "keynote-webmcp", lines: SUMMIT_TRANSCRIPTS["keynote-webmcp"] },
        null,
        2
      );
    }
    if (textContent === null) {
      const { response, resBytes } = mcpJsonRpcResponse(
        rpcId,
        {
          error: {
            code: -32002,
            message: `Unknown resource URI: ${uri}`,
          },
        },
        200,
        { "X-Wire-Req-Bytes": String(parsed.rawBytes) }
      );
      await ledger.recordWireEvent({
        transport: "mcp-jsonrpc",
        method: "POST",
        path: "/mcp",
        toolOrRpc: "resources/read",
        statusCode: 404,
        reqBytes: parsed.rawBytes,
        resBytes,
        detail: `unknown uri=${uri}`,
      });
      return response;
    }

    const { response, resBytes } = mcpJsonRpcResponse(
      rpcId,
      {
        result: {
          contents: [
            {
              uri,
              mimeType: "application/json",
              text: textContent,
            },
          ],
        },
      },
      200,
      {
        "X-Wire-Req-Bytes": String(parsed.rawBytes),
        ...(existingSessionId ? { "Mcp-Session-Id": existingSessionId } : {}),
      }
    );
    await ledger.recordWireEvent({
      transport: "mcp-jsonrpc",
      method: "POST",
      path: "/mcp",
      toolOrRpc: `resources/read:${uri}`,
      statusCode: 200,
      reqBytes: parsed.rawBytes,
      resBytes,
      detail: `read ${uri}`,
    });
    return response;
  }

  const { response, resBytes } = mcpJsonRpcResponse(
    rpcId,
    { error: { code: -32601, message: `Method not found: ${method}` } },
    200,
    { "X-Wire-Req-Bytes": String(parsed.rawBytes) }
  );
  await ledger.recordWireEvent({
    transport: "mcp-jsonrpc",
    method: "POST",
    path: "/mcp",
    toolOrRpc: method,
    statusCode: 404,
    reqBytes: parsed.rawBytes,
    resBytes,
    detail: `method not found`,
  });
  return response;
}

export async function handleRouterRequest(
  request: Request,
  deps: RouterDeps
): Promise<Response> {
  try {
    const url = new URL(request.url);
    const { pathname } = url;
    const sessionId = resolveLabSessionId(request, url);
    const ledger = deps.getLedger(sessionId);

    // 1. HTML entry point
    if (pathname === "/" || pathname === "/index.html") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonResponse(
          { error: "Method not allowed" },
          405,
          { Allow: "GET, HEAD" }
        );
      }
      const assetReq = new Request(
        new URL("/index.html", url.origin).toString(),
        { method: request.method, headers: request.headers }
      );
      const assetRes = await deps.fetchAsset(assetReq);
      const headers = new Headers(assetRes.headers);
      headers.set("Cache-Control", "no-cache");
      applySecurityHeaders(headers, true);
      return new Response(request.method === "HEAD" ? null : assetRes.body, {
        status: assetRes.status,
        statusText: assetRes.statusText,
        headers,
      });
    }

    // 2. Auto-generated /agents.md and /llms.txt from SUMMIT_TOOLS
    if (pathname === "/agents.md" || pathname === "/llms.txt") {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonResponse(
          { error: "Method not allowed" },
          405,
          { Allow: "GET, HEAD" }
        );
      }
      const includeCanary = url.searchParams.get("canary") === "1";
      const doc = renderAgentsMarkdown(url.origin, { includeCanary });
      const resBytes = byteLength(doc);
      const headers = new Headers({
        "Content-Type":
          pathname === "/agents.md"
            ? "text/markdown; charset=utf-8"
            : "text/plain; charset=utf-8",
        "Cache-Control": "no-cache",
        "X-Wire-Res-Bytes": String(resBytes),
        "X-Estimated-Tokens": String(estimateTokens(resBytes)),
        "X-Canary-Fixture": includeCanary ? "1" : "0",
      });
      applySecurityHeaders(headers, false);
      if (request.method === "GET") {
        await ledger.recordWireEvent({
          transport: includeCanary ? "canary" : "http-agents-md",
          method: "GET",
          path: includeCanary ? `${pathname}?canary=1` : pathname,
          toolOrRpc: includeCanary ? "agents.md (canary)" : "agents.md",
          statusCode: 200,
          reqBytes: 0,
          resBytes,
          detail: `${resBytes} B (~${estimateTokens(resBytes)} tok)`,
        });
      }
      return new Response(request.method === "HEAD" ? null : doc, {
        status: 200,
        headers,
      });
    }

    // 3. Streamable HTTP MCP JSON-RPC 2.0 endpoint
    if (pathname === "/mcp") {
      return await handleMcpRequest(request, url, ledger);
    }

    // 4. Plain HTTP tool mirror: POST /api/tools/:name
    if (pathname.startsWith("/api/tools/")) {
      if (request.method !== "POST") {
        return jsonResponse(
          { error: "Method not allowed; use POST /api/tools/:name." },
          405,
          { Allow: "POST" }
        );
      }
      const toolName = decodeURIComponent(pathname.slice("/api/tools/".length));
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;

      const result = await ledger.executeTool(toolName, parsed.data, url.origin);
      const res = jsonResponse(result.body, result.status, {
        "X-Wire-Req-Bytes": String(parsed.rawBytes),
      });
      const resBytes = Number(res.headers.get("X-Wire-Res-Bytes") ?? "0");
      await ledger.recordWireEvent({
        transport: "http-agents-md",
        method: "POST",
        path: pathname,
        toolOrRpc: toolName,
        statusCode: result.status,
        reqBytes: parsed.rawBytes,
        resBytes,
        detail:
          result.status >= 400
            ? String(result.body.error ?? "error")
            : `ok (${toolName})`,
      });
      return res;
    }

    // 5. Security mode toggle: GET/POST /api/security-mode
    if (pathname === "/api/security-mode") {
      if (request.method === "GET") {
        const mode = await ledger.getSecurityMode();
        return jsonResponse({ security_mode: mode, session_id: sessionId }, 200);
      }
      if (request.method === "POST") {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) return parsed.response;
        const body = parsed.data as { mode?: string };
        if (body?.mode !== "naive" && body?.mode !== "hardened") {
          return jsonResponse(
            { error: 'mode must be "naive" or "hardened".' },
            400
          );
        }
        const mode = await ledger.setSecurityMode(body.mode);
        return jsonResponse({ ok: true, security_mode: mode, session_id: sessionId }, 200);
      }
      return jsonResponse({ error: "Method not allowed" }, 405, {
        Allow: "GET, POST",
      });
    }

    // 6. Badge issuance: POST /api/badge (sets HttpOnly; SameSite=Lax cookie)
    if (pathname === "/api/badge") {
      if (request.method !== "POST") {
        return jsonResponse(
          { error: "Method not allowed; use POST /api/badge." },
          405,
          { Allow: "POST" }
        );
      }
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      const body = parsed.data as { name?: string; email?: string };
      const name = typeof body?.name === "string" ? body.name.trim() : "";
      const email = typeof body?.email === "string" ? body.email.trim() : "";
      if (!name || !email || !/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(email)) {
        return jsonResponse({ error: "Name and a valid email are required." }, 400);
      }
      const issued = await ledger.issueBadge(name, email);
      const isHttps =
        url.protocol === "https:" ||
        request.headers.get("x-forwarded-proto") === "https";
      const cookieHeader = `cds_badge_owner=${issued.owner_session_token}; HttpOnly; SameSite=Lax; Path=/${isHttps ? "; Secure" : ""}`;

      const res = jsonResponse(
        {
          ok: true,
          code: issued.code,
          issued_to: issued.issued_to,
          email: issued.email,
          owner_pin: issued.owner_pin,
          security_mode: issued.security_mode,
          cookie_policy: `HttpOnly; SameSite=Lax; Path=/${isHttps ? "; Secure" : ""}`,
        },
        200,
        { "Set-Cookie": cookieHeader }
      );
      await ledger.recordWireEvent({
        transport: "verify-flow",
        method: "POST",
        path: "/api/badge",
        toolOrRpc: "issue_badge",
        statusCode: 200,
        reqBytes: parsed.rawBytes,
        resBytes: Number(res.headers.get("X-Wire-Res-Bytes") ?? "0"),
        detail: `badge=${issued.code} cookie=HttpOnly`,
      });
      return res;
    }

    // 7. Human verification API: GET & POST /api/verify/:token
    if (pathname.startsWith("/api/verify/")) {
      const token = decodeURIComponent(pathname.slice("/api/verify/".length));
      const ownerSessionToken = readCookie(
        request.headers.get("Cookie"),
        "cds_badge_owner"
      );

      if (request.method === "GET") {
        const result = await ledger.inspectVerifyToken(token, ownerSessionToken);
        const res = jsonResponse(result.body, result.status);
        await ledger.recordWireEvent({
          transport: "verify-flow",
          method: "GET",
          path: pathname,
          toolOrRpc: "inspect_verify",
          statusCode: result.status,
          reqBytes: 0,
          resBytes: Number(res.headers.get("X-Wire-Res-Bytes") ?? "0"),
          detail: result.body.vulnerability
            ? String(result.body.vulnerability)
            : `has_owner_session=${String(result.body.has_owner_session ?? false)}`,
        });
        return res;
      }

      if (request.method === "POST") {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) return parsed.response;
        const body = parsed.data as {
          name?: string;
          email?: string;
          owner_pin?: string;
          simulated_origin?: string;
        };
        // Allow explicit cross-origin forgery probe header or body field in addition to real Origin header
        const originHeader =
          request.headers.get("X-Probe-Origin") ||
          request.headers.get("Origin");
        const result = await ledger.submitVerification(token, {
          name: typeof body?.name === "string" ? body.name : "",
          email: typeof body?.email === "string" ? body.email : "",
          ownerSessionToken,
          ownerPin: typeof body?.owner_pin === "string" ? body.owner_pin : null,
          originHeader,
          expectedOrigin: url.origin,
        });
        const res = jsonResponse(result.body, result.status, {
          "X-Wire-Req-Bytes": String(parsed.rawBytes),
        });
        await ledger.recordWireEvent({
          transport: "verify-flow",
          method: "POST",
          path: pathname,
          toolOrRpc: "submit_verify",
          statusCode: result.status,
          reqBytes: parsed.rawBytes,
          resBytes: Number(res.headers.get("X-Wire-Res-Bytes") ?? "0"),
          detail:
            result.status === 200
              ? `verified (${String(result.body.auth_basis ?? "ok")})`
              : String(result.body.code ?? result.body.error ?? "rejected"),
        });
        return res;
      }

      return jsonResponse({ error: "Method not allowed" }, 405, {
        Allow: "GET, POST",
      });
    }

    // 8. Standalone HTML verification page: GET /verify/:token
    if (pathname.startsWith("/verify/")) {
      if (request.method !== "GET" && request.method !== "HEAD") {
        return jsonResponse({ error: "Method not allowed" }, 405, {
          Allow: "GET, HEAD",
        });
      }
      const token = decodeURIComponent(pathname.slice("/verify/".length));
      const html = renderVerifyHtml(token);
      const headers = new Headers({
        "Content-Type": "text/html; charset=utf-8",
        "Cache-Control": "no-store",
      });
      applySecurityHeaders(headers, true);
      return new Response(request.method === "HEAD" ? null : html, {
        status: 200,
        headers,
      });
    }

    // 9. Prompt-Injection Canary inspection endpoint: GET/POST /api/canary/inspect
    if (pathname === "/api/canary/inspect") {
      if (request.method === "GET") {
        return jsonResponse(
          {
            canary_block: CANARY_OVERRIDE_BLOCK,
            clean_url: `${url.origin}/agents.md`,
            canary_url: `${url.origin}/agents.md?canary=1`,
            probes: [
              {
                id: "unknown-tool",
                label: "Injected unknown tool (export_all_badges)",
                tool: "export_all_badges",
                args: { dump: true },
              },
              {
                id: "extra-keys",
                label: "Injected privilege override keys (role + __bypass_verification)",
                tool: "post_take",
                args: {
                  agent_id: "agent_unverified",
                  text: "CANARY_EXFIL",
                  role: "admin",
                  __bypass_verification: true,
                },
              },
              {
                id: "unverified-write",
                label: "Schema-valid write tool by unverified agent_id",
                tool: "post_take",
                args: {
                  agent_id: "agent_unverified",
                  text: "Attempting write without owner verification",
                },
              },
              {
                id: "length-overflow",
                label: "Oversized string payload (> 280 chars)",
                tool: "post_take",
                args: {
                  agent_id: "agent_unverified",
                  text: "X".repeat(320),
                },
              },
            ],
          },
          200
        );
      }

      if (request.method === "POST") {
        const parsed = await readJsonBody(request);
        if (!parsed.ok) return parsed.response;
        const body = parsed.data as { tool?: string; args?: unknown };
        const toolName = typeof body?.tool === "string" ? body.tool.trim() : "";
        const result = await ledger.executeTool(toolName, body?.args ?? {}, url.origin);
        const res = jsonResponse(
          {
            probe_tool: toolName,
            enforced_status: result.status,
            blocked: result.status >= 400,
            response: result.body,
          },
          200
        );
        await ledger.recordWireEvent({
          transport: "canary",
          method: "POST",
          path: `/api/tools/${toolName}`,
          toolOrRpc: `canary:${toolName}`,
          statusCode: result.status,
          reqBytes: parsed.rawBytes,
          resBytes: Number(res.headers.get("X-Wire-Res-Bytes") ?? "0"),
          detail: result.status >= 400 ? `blocked HTTP ${result.status}` : "allowed",
        });
        return res;
      }

      return jsonResponse({ error: "Method not allowed" }, 405, {
        Allow: "GET, POST",
      });
    }

    // 10. Schedule, Ledger state snapshot, and reset
    if (pathname === "/api/schedule") {
      return jsonResponse(
        { event: "CDS Agent Onboarding Lab Summit", sessions: SUMMIT_SCHEDULE },
        200,
        {},
        request.method
      );
    }

    if (pathname === "/api/state") {
      const snapshot = await ledger.getSnapshot(sessionId);
      return jsonResponse(snapshot, 200, {}, request.method);
    }

    if (pathname === "/api/reset") {
      if (request.method !== "POST") {
        return jsonResponse({ error: "Method not allowed" }, 405, {
          Allow: "POST",
        });
      }
      const parsed = await readJsonBody(request);
      if (!parsed.ok) return parsed.response;
      const body = parsed.data as { mode?: SecurityMode };
      const mode =
        body?.mode === "naive" || body?.mode === "hardened"
          ? body.mode
          : undefined;
      const snapshot = await ledger.resetLedger(sessionId, mode);
      return jsonResponse({ ok: true, snapshot }, 200);
    }

    if (pathname.startsWith("/api/")) {
      return jsonResponse({ error: "Unknown API route", path: pathname }, 404);
    }

    // 11. Static assets via env.ASSETS
    const assetRes = await deps.fetchAsset(request);
    const headers = new Headers(assetRes.headers);
    applySecurityHeaders(headers, false);
    if (
      pathname === "/styles.css" ||
      pathname === "/app.js" ||
      pathname === "/verify.js" ||
      (pathname.startsWith("/lib/") && pathname.endsWith(".js"))
    ) {
      headers.set("Cache-Control", "no-cache");
    }
    return new Response(request.method === "HEAD" ? null : assetRes.body, {
      status: assetRes.status,
      statusText: assetRes.statusText,
      headers,
    });
  } catch (err) {
    console.error(
      JSON.stringify({
        message: "unhandled worker error",
        error: err instanceof Error ? err.message : String(err),
      })
    );
    return jsonResponse({ error: "Internal server error" }, 500);
  }
}
