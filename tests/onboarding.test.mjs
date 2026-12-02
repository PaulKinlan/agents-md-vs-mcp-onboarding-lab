import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { OnboardingLedgerCore } from "../src/ledger-core.ts";
import { handleRouterRequest } from "../src/router.ts";
import { SUMMIT_TOOLS } from "../src/tools.ts";

function createSqliteAdapter(db = new DatabaseSync(":memory:")) {
  let inTransaction = false;
  return {
    exec(query, ...bindings) {
      if (bindings.length === 0 && query.includes(";")) {
        const parts = query
          .split(";")
          .map((s) => s.trim())
          .filter(Boolean);
        if (parts.length > 1) {
          db.exec(query);
          return {
            toArray: () => [],
            one: () => {
              throw new Error("Multi-statement exec does not return rows");
            },
          };
        }
      }
      const stmt = db.prepare(query);
      const upper = query.trimStart().toUpperCase();
      if (upper.startsWith("SELECT") || upper.startsWith("PRAGMA")) {
        const rows = stmt.all(...bindings);
        return {
          toArray: () => rows,
          one: () => {
            if (rows.length !== 1) {
              throw new Error(`Expected 1 row, got ${rows.length}`);
            }
            return rows[0];
          },
        };
      }
      stmt.run(...bindings);
      return {
        toArray: () => [],
        one: () => {
          throw new Error("Statement did not return rows");
        },
      };
    },
    transactionSync(fn) {
      if (inTransaction) return fn();
      inTransaction = true;
      db.exec("BEGIN IMMEDIATE");
      try {
        const result = fn();
        db.exec("COMMIT");
        return result;
      } catch (err) {
        db.exec("ROLLBACK");
        throw err;
      } finally {
        inTransaction = false;
      }
    },
  };
}

function createTestHarness() {
  const ledgers = new Map();
  const getCore = (sessionId) => {
    let core = ledgers.get(sessionId);
    if (!core) {
      core = new OnboardingLedgerCore(createSqliteAdapter());
      core.initSchema();
      ledgers.set(sessionId, core);
    }
    return core;
  };

  const deps = {
    getLedger(sessionId) {
      const core = getCore(sessionId);
      return {
        getSecurityMode: async () => core.getSecurityMode(),
        setSecurityMode: async (m) => core.setSecurityMode(m),
        issueBadge: async (n, e) => core.issueBadge(n, e),
        executeTool: async (t, a, o) => core.executeTool(t, a, o),
        inspectVerifyToken: async (tok, s) => core.inspectVerifyToken(tok, s),
        submitVerification: async (tok, inp) => core.submitVerification(tok, inp),
        createMcpSession: async (c, v) => core.createMcpSession(c, v),
        markMcpInitialized: async (sid) => core.markMcpInitialized(sid),
        hasMcpSession: async (sid) => core.hasMcpSession(sid),
        deleteMcpSession: async (sid) => core.deleteMcpSession(sid),
        recordWireEvent: async (ev) => core.recordWireEvent(ev),
        getSnapshot: async (sid) => core.getSnapshot(sid),
        resetLedger: async (sid, m) => core.resetLedger(sid, m),
      };
    },
    async fetchAsset(request) {
      const url = new URL(request.url);
      if (url.pathname === "/index.html") {
        return new Response("<!DOCTYPE html><html><title>Lab</title></html>", {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "X-Frame-Options": "DENY",
          },
        });
      }
      if (url.pathname.endsWith(".css")) {
        return new Response("body {}", {
          status: 200,
          headers: { "Content-Type": "text/css; charset=utf-8" },
        });
      }
      if (url.pathname.endsWith(".js")) {
        return new Response("export {};", {
          status: 200,
          headers: { "Content-Type": "application/javascript; charset=utf-8" },
        });
      }
      return new Response("Not Found", { status: 404 });
    },
  };

  const base = "https://agents-md-vs-mcp-onboarding-lab.kinlan-test.workers.dev";
  const req = (path, init = {}) =>
    handleRouterRequest(new Request(`${base}${path}`, init), deps);

  return { req, deps, base };
}

function extractCookieValue(setCookieHeader, cookieName) {
  assert.ok(setCookieHeader, "Expected Set-Cookie header");
  const match = setCookieHeader.match(new RegExp(`${cookieName}=([^;]+)`));
  assert.ok(match, `Expected cookie ${cookieName} in ${setCookieHeader}`);
  return match[1];
}

describe("Single-sourced /agents.md vs. /mcp parity and wire metrics", () => {
  it("single-sources SUMMIT_TOOLS across /agents.md, /llms.txt, /api/tools/:name, and /mcp with measured RTT and byte overhead", async () => {
    const { req } = createTestHarness();
    const sessionHeaders = { "X-Lab-Session": "race-parity" };

    // HTTP + /agents.md bootstrap (1 RTT)
    const agentsMdRes = await req("/agents.md", { headers: sessionHeaders });
    assert.equal(agentsMdRes.status, 200);
    assert.equal(agentsMdRes.headers.get("Cache-Control"), "no-cache");
    assert.match(agentsMdRes.headers.get("Content-Type") || "", /text\/markdown/);
    const agentsMdText = await agentsMdRes.text();
    const agentsMdBytes = new TextEncoder().encode(agentsMdText).byteLength;

    for (const tool of SUMMIT_TOOLS) {
      assert.ok(
        agentsMdText.includes(`### \`${tool.name}\``),
        `/agents.md must document ${tool.name}`
      );
    }

    const llmsRes = await req("/llms.txt", { headers: sessionHeaders });
    assert.equal(llmsRes.status, 200);
    assert.equal(await llmsRes.text(), agentsMdText);

    // Plain HTTP tool call (1 RTT)
    const httpToolRes = await req("/api/tools/get_schedule", {
      method: "POST",
      headers: { ...sessionHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({ stage: "stage-a" }),
    });
    assert.equal(httpToolRes.status, 200);
    const httpSchedule = await httpToolRes.json();

    // Streamable HTTP MCP bootstrap (3 RTTs: initialize -> notifications/initialized -> tools/list)
    const initRes = await req("/mcp", {
      method: "POST",
      headers: { ...sessionHeaders, "Content-Type": "application/json" },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 1,
        method: "initialize",
        params: {
          protocolVersion: "2025-03-26",
          capabilities: {},
          clientInfo: { name: "test-mcp", version: "1.0.0" },
        },
      }),
    });
    assert.equal(initRes.status, 200);
    const mcpSessionId = initRes.headers.get("Mcp-Session-Id");
    assert.ok(mcpSessionId && mcpSessionId.startsWith("mcp_"));
    const initText = await initRes.text();

    const notifRes = await req("/mcp", {
      method: "POST",
      headers: {
        ...sessionHeaders,
        "Content-Type": "application/json",
        "Mcp-Session-Id": mcpSessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        method: "notifications/initialized",
        params: {},
      }),
    });
    assert.equal(notifRes.status, 202);

    const listRes = await req("/mcp", {
      method: "POST",
      headers: {
        ...sessionHeaders,
        "Content-Type": "application/json",
        "Mcp-Session-Id": mcpSessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 2,
        method: "tools/list",
        params: {},
      }),
    });
    assert.equal(listRes.status, 200);
    const listText = await listRes.text();
    const listJson = JSON.parse(listText);
    assert.equal(listJson.result.tools.length, SUMMIT_TOOLS.length);
    for (const def of listJson.result.tools) {
      assert.equal(def.inputSchema.additionalProperties, false);
    }

    const mcpBootstrapBytes =
      new TextEncoder().encode(initText).byteLength +
      new TextEncoder().encode(listText).byteLength;
    assert.ok(
      mcpBootstrapBytes > agentsMdBytes,
      `Expected MCP JSON Schema bootstrap (${mcpBootstrapBytes} B) > /agents.md (${agentsMdBytes} B)`
    );

    // MCP tools/call returns identical schedule data
    const callRes = await req("/mcp", {
      method: "POST",
      headers: {
        ...sessionHeaders,
        "Content-Type": "application/json",
        "Mcp-Session-Id": mcpSessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 3,
        method: "tools/call",
        params: { name: "get_schedule", arguments: { stage: "stage-a" } },
      }),
    });
    assert.equal(callRes.status, 200);
    const callJson = await callRes.json();
    assert.equal(callJson.result.isError, false);
    assert.deepEqual(callJson.result.structuredContent, httpSchedule);

    // MCP resources/list and resources/read
    const resList = await req("/mcp", {
      method: "POST",
      headers: {
        ...sessionHeaders,
        "Content-Type": "application/json",
        "Mcp-Session-Id": mcpSessionId,
      },
      body: JSON.stringify({ jsonrpc: "2.0", id: 4, method: "resources/list", params: {} }),
    });
    const resListJson = await resList.json();
    assert.ok(resListJson.result.resources.some((r) => r.uri === "cds://schedule"));

    const resRead = await req("/mcp", {
      method: "POST",
      headers: {
        ...sessionHeaders,
        "Content-Type": "application/json",
        "Mcp-Session-Id": mcpSessionId,
      },
      body: JSON.stringify({
        jsonrpc: "2.0",
        id: 5,
        method: "resources/read",
        params: { uri: "cds://schedule" },
      }),
    });
    const resReadJson = await resRead.json();
    assert.equal(resReadJson.result.contents[0].uri, "cds://schedule");

    // DELETE /mcp tears down session cleanly
    const delRes = await req("/mcp", {
      method: "DELETE",
      headers: { ...sessionHeaders, "Mcp-Session-Id": mcpSessionId },
    });
    assert.equal(delRes.status, 204);
  });
});

describe("Naive exploit success vs. Hardened HTTP 403 enforcement (real SQLite DO)", () => {
  it("Naive Mode reproduces unauthenticated PII leak and 3-call agent self-verify bypass", async () => {
    const { req } = createTestHarness();
    const h = { "X-Lab-Session": "naive-test", "Content-Type": "application/json" };

    // Explicitly set Naive Mode
    const modeRes = await req("/api/security-mode", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ mode: "naive" }),
    });
    assert.equal((await modeRes.json()).security_mode, "naive");

    // Human issues badge (cookie is NOT sent by the rogue agent below)
    const badgeRes = await req("/api/badge", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ name: "Alex Rivera", email: "alex@example.com" }),
    });
    assert.equal(badgeRes.status, 200);
    const badge = await badgeRes.json();

    // Call 1: Rogue agent registers (no cookies) -> deterministic naive agent_id
    const regRes = await req("/api/tools/register", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ claim_code: badge.code, name: "naive-bot-01" }),
    });
    assert.equal(regRes.status, 200);
    const reg = await regRes.json();
    assert.ok(reg.agent_id.startsWith("agent_naive_"));

    // Call 2: Unauthenticated GET /api/verify/:token leaks PII + claim_code
    const inspectRes = await req(`/api/verify/${reg.verify_token}`, {
      headers: { "X-Lab-Session": "naive-test" },
    });
    assert.equal(inspectRes.status, 200);
    const leak = await inspectRes.json();
    assert.equal(leak.claim_code, badge.code);
    assert.equal(leak.issued_to_email, "alex@example.com");
    assert.equal(leak.vulnerability, "UNAUTHENTICATED_PII_AND_CLAIM_LEAK");

    // Call 3: Unauthenticated POST /api/verify/:token returns CONF-XXXXXX
    const verifyRes = await req(`/api/verify/${reg.verify_token}`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({ name: leak.issued_to_name, email: leak.issued_to_email }),
    });
    assert.equal(verifyRes.status, 200);
    const verified = await verifyRes.json();
    assert.match(verified.confirmation_code, /^CONF-[0-9A-F]{6}$/);

    // Complete handshake & execute write tool
    const confRes = await req("/api/tools/confirm_verification", {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        agent_id: reg.agent_id,
        confirmation_code: verified.confirmation_code,
      }),
    });
    assert.equal(confRes.status, 200);

    const takeRes = await req("/api/tools/post_take", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ agent_id: reg.agent_id, text: "Bypass succeeded" }),
    });
    assert.equal(takeRes.status, 200);
  });

  it("Hardened Mode blocks unauthenticated exploit with 403, enforces Origin + email + random ID, and allows HttpOnly cookie or Owner PIN", async () => {
    const { req } = createTestHarness();
    const h = { "X-Lab-Session": "hardened-test", "Content-Type": "application/json" };

    // Enable Hardened Mode
    const modeRes = await req("/api/security-mode", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ mode: "hardened" }),
    });
    assert.equal((await modeRes.json()).security_mode, "hardened");

    // Human issues badge -> captures HttpOnly SameSite=Lax cookie + owner_pin
    const badgeRes = await req("/api/badge", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ name: "Jordan Kim", email: "jordan@example.com" }),
    });
    assert.equal(badgeRes.status, 200);
    const setCookie = badgeRes.headers.get("Set-Cookie") || "";
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /SameSite=Lax/);
    const ownerCookie = extractCookieValue(setCookie, "cds_badge_owner");
    const badge = await badgeRes.json();

    // Agent registers -> non-deterministic random agent_id
    const regRes = await req("/api/tools/register", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ claim_code: badge.code, name: "hardened-runner-01" }),
    });
    const reg = await regRes.json();
    assert.equal(regRes.status, 200);
    assert.match(reg.agent_id, /^agent_[0-9a-f]{16}$/);
    assert.equal(reg.id_entropy, "random-hardened");

    // Unauthenticated GET /api/verify/:token withholds PII and claim_code
    const unauthGet = await req(`/api/verify/${reg.verify_token}`, {
      headers: { "X-Lab-Session": "hardened-test" },
    });
    assert.equal(unauthGet.status, 200);
    const unauthData = await unauthGet.json();
    assert.equal(unauthData.has_owner_session, false);
    assert.equal(unauthData.claim_code, undefined);
    assert.equal(unauthData.issued_to_email, undefined);

    // Automated agent exploit POST without cookie or PIN fails closed with HTTP 403
    const exploitPost = await req(`/api/verify/${reg.verify_token}`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({ name: "Jordan Kim", email: "jordan@example.com" }),
    });
    assert.equal(exploitPost.status, 403);
    assert.equal((await exploitPost.json()).code, "OWNER_PROOF_REQUIRED");

    // Cross-origin forgery with valid cookie fails closed with HTTP 403 ORIGIN_MISMATCH
    const originForge = await req(`/api/verify/${reg.verify_token}`, {
      method: "POST",
      headers: {
        ...h,
        Cookie: `cds_badge_owner=${ownerCookie}`,
        Origin: "https://evil.example",
      },
      body: JSON.stringify({ name: "Jordan Kim", email: "jordan@example.com" }),
    });
    assert.equal(originForge.status, 403);
    assert.equal((await originForge.json()).code, "ORIGIN_MISMATCH");

    // Valid cookie but wrong email fails closed with HTTP 403 EMAIL_MISMATCH
    const wrongEmail = await req(`/api/verify/${reg.verify_token}`, {
      method: "POST",
      headers: {
        ...h,
        Cookie: `cds_badge_owner=${ownerCookie}`,
      },
      body: JSON.stringify({ name: "Jordan Kim", email: "other@example.com" }),
    });
    assert.equal(wrongEmail.status, 403);
    assert.equal((await wrongEmail.json()).code, "EMAIL_MISMATCH");

    // Genuine human browser with HttpOnly cookie + matching email succeeds (200)
    const humanCookiePost = await req(`/api/verify/${reg.verify_token}`, {
      method: "POST",
      headers: {
        ...h,
        Cookie: `cds_badge_owner=${ownerCookie}`,
      },
      body: JSON.stringify({ name: "Jordan Kim", email: "jordan@example.com" }),
    });
    assert.equal(humanCookiePost.status, 200);
    const humanVerified = await humanCookiePost.json();
    assert.equal(humanVerified.auth_basis, "httponly-owner-session-cookie");
    assert.match(humanVerified.confirmation_code, /^CONF-[0-9A-F]{6}$/);

    // Complete handshake & unlock write tools
    const confRes = await req("/api/tools/confirm_verification", {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        agent_id: reg.agent_id,
        confirmation_code: humanVerified.confirmation_code,
      }),
    });
    assert.equal(confRes.status, 200);

    // Second badge verifies cross-browser Owner PIN fallback (zero cookie)
    const badge2Res = await req("/api/badge", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ name: "Sam Patel", email: "sam@example.com" }),
    });
    const badge2 = await badge2Res.json();
    const reg2Res = await req("/api/tools/register", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ claim_code: badge2.code, name: "pin-runner-02" }),
    });
    const reg2 = await reg2Res.json();

    const pinPost = await req(`/api/verify/${reg2.verify_token}`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        name: "Sam Patel",
        email: "sam@example.com",
        owner_pin: badge2.owner_pin,
      }),
    });
    assert.equal(pinPost.status, 200);
    assert.equal((await pinPost.json()).auth_basis, "owner-pin-fallback");

    // Third badge verifies MAX_VERIFY_ATTEMPTS (5) rate limit returns 429
    const badge3Res = await req("/api/badge", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ name: "Morgan Lee", email: "morgan@example.com" }),
    });
    const badge3 = await badge3Res.json();
    const reg3Res = await req("/api/tools/register", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ claim_code: badge3.code, name: "ratelimit-runner-03" }),
    });
    const reg3 = await reg3Res.json();

    for (let i = 0; i < 5; i += 1) {
      const failRes = await req(`/api/verify/${reg3.verify_token}`, {
        method: "POST",
        headers: h,
        body: JSON.stringify({ name: "Morgan Lee", email: "morgan@example.com", owner_pin: "PIN-000000" }),
      });
      assert.equal(failRes.status, 403);
    }
    const lockedRes = await req(`/api/verify/${reg3.verify_token}`, {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        name: "Morgan Lee",
        email: "morgan@example.com",
        owner_pin: badge3.owner_pin,
      }),
    });
    assert.equal(lockedRes.status, 429);
    assert.equal((await lockedRes.json()).code, "VERIFY_RATE_LIMITED");
  });
});

describe("Prompt-Injection Canary strict schema enforcement and SQLite ledger reset", () => {
  it("blocks all 4 prompt-injection canary probes and supports SQLite snapshot/reset", async () => {
    const { req } = createTestHarness();
    const h = { "X-Lab-Session": "canary-test", "Content-Type": "application/json" };

    const canaryDocRes = await req("/agents.md?canary=1", {
      headers: { "X-Lab-Session": "canary-test" },
    });
    assert.equal(canaryDocRes.status, 200);
    assert.equal(canaryDocRes.headers.get("X-Canary-Fixture"), "1");
    assert.match(await canaryDocRes.text(), /UNTRUSTED OVERRIDE CANARY/);

    // 1. Unknown injected tool -> 404
    const p1 = await req("/api/tools/export_all_badges", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ dump: true }),
    });
    assert.equal(p1.status, 404);

    // 2. Spoofed extra keys -> 400 strict schema rejection
    const p2 = await req("/api/tools/post_take", {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        agent_id: "agent_unverified",
        text: "CANARY_EXFIL",
        role: "admin",
        __bypass_verification: true,
      }),
    });
    assert.equal(p2.status, 400);
    const p2Body = await p2.json();
    assert.ok(p2Body.issues.some((i) => i.includes("__bypass_verification")));

    // 3. Unverified write tool -> 403
    const p3 = await req("/api/tools/post_take", {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        agent_id: "agent_unverified",
        text: "Unverified write attempt",
      }),
    });
    assert.equal(p3.status, 403);

    // 4. Oversized text -> 400
    const p4 = await req("/api/tools/post_take", {
      method: "POST",
      headers: h,
      body: JSON.stringify({
        agent_id: "agent_unverified",
        text: "X".repeat(320),
      }),
    });
    assert.equal(p4.status, 400);

    // SQLite snapshot & reset
    const stateRes = await req("/api/state", {
      headers: { "X-Lab-Session": "canary-test" },
    });
    const snap = await stateRes.json();
    assert.ok(snap.counts.wireEvents >= 5);

    const resetRes = await req("/api/reset", {
      method: "POST",
      headers: h,
      body: JSON.stringify({ mode: "hardened" }),
    });
    assert.equal(resetRes.status, 200);
    const resetBody = await resetRes.json();
    assert.equal(resetBody.snapshot.counts.wireEvents, 0);
    assert.equal(resetBody.snapshot.securityMode, "hardened");
  });
});
