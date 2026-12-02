import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { OnboardingLedgerCore } from "../src/ledger-core.ts";
import { handleRouterRequest } from "../src/router.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");

function createMinimalDeps() {
  const db = new DatabaseSync(":memory:");
  const core = new OnboardingLedgerCore({
    exec(query, ...bindings) {
      if (bindings.length === 0 && query.includes(";")) {
        const parts = query.split(";").map((s) => s.trim()).filter(Boolean);
        if (parts.length > 1) {
          db.exec(query);
          return { toArray: () => [], one: () => { throw new Error("no rows"); } };
        }
      }
      const stmt = db.prepare(query);
      const upper = query.trimStart().toUpperCase();
      if (upper.startsWith("SELECT") || upper.startsWith("PRAGMA")) {
        const rows = stmt.all(...bindings);
        return { toArray: () => rows, one: () => rows[0] };
      }
      stmt.run(...bindings);
      return { toArray: () => [], one: () => { throw new Error("no rows"); } };
    },
    transactionSync: (fn) => fn(),
  });
  core.initSchema();
  const stub = {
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
  return {
    getLedger: () => stub,
    async fetchAsset(request) {
      const url = new URL(request.url);
      if (url.pathname === "/index.html") {
        return new Response("<!DOCTYPE html><html><title>Lab</title></html>", {
          status: 200,
          headers: {
            "Content-Type": "text/html; charset=utf-8",
            "X-Frame-Options": "SAMEORIGIN",
          },
        });
      }
      return new Response("ok", {
        status: 200,
        headers: { "Content-Type": "text/plain; charset=utf-8" },
      });
    },
  };
}

describe("CSP, Wrangler config, CSS/SVG, DOM safety, and tone hygiene", () => {
  it("serves strict CSP with frame-ancestors, no X-Frame-Options, no-cache, and nosniff", async () => {
    const deps = createMinimalDeps();
    const base = "https://agents-md-vs-mcp-onboarding-lab.kinlan-test.workers.dev";
    const res = await handleRouterRequest(new Request(`${base}/`), deps);
    assert.equal(res.status, 200);
    const csp = res.headers.get("Content-Security-Policy") || "";
    assert.match(
      csp,
      /frame-ancestors 'self' https:\/\/aifoc\.us https:\/\/\*\.aifoc\.us http:\/\/localhost:\* http:\/\/127\.0\.0\.1:\*/
    );
    assert.equal(res.headers.get("X-Frame-Options"), null);
    assert.equal(res.headers.get("Cache-Control"), "no-cache");
    assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");

    for (const p of ["/styles.css", "/app.js", "/verify.js", "/lib/syntax-highlight.js", "/agents.md", "/llms.txt"]) {
      const assetRes = await handleRouterRequest(new Request(`${base}${p}`), deps);
      assert.equal(assetRes.status, 200, `Expected 200 for ${p}`);
      assert.equal(assetRes.headers.get("Cache-Control"), "no-cache", `Expected no-cache for ${p}`);
      assert.equal(assetRes.headers.get("X-Frame-Options"), null);
      assert.equal(assetRes.headers.get("X-Content-Type-Options"), "nosniff");
    }

    const verifyPage = await handleRouterRequest(new Request(`${base}/verify/test-token`), deps);
    assert.equal(verifyPage.status, 200);
    assert.equal(verifyPage.headers.get("X-Frame-Options"), null);
    assert.match(verifyPage.headers.get("Content-Security-Policy") || "", /script-src 'self'/);
  });

  it("configures wrangler.jsonc with required run_worker_first routes and SQLite OnboardingLedger DO", () => {
    const cfg = JSON.parse(fs.readFileSync(path.join(root, "wrangler.jsonc"), "utf8"));
    assert.equal(cfg.name, "agents-md-vs-mcp-onboarding-lab");
    const workerFirst = cfg.assets?.run_worker_first || [];
    for (const route of [
      "/",
      "/index.html",
      "/styles.css",
      "/app.js",
      "/verify.js",
      "/lib/*",
      "/agents.md",
      "/llms.txt",
      "/mcp",
      "/api/*",
      "/verify/*",
    ]) {
      assert.ok(workerFirst.includes(route), `Missing run_worker_first route: ${route}`);
    }
    assert.deepEqual(cfg.migrations?.[0]?.new_sqlite_classes, ["OnboardingLedger"]);
    assert.equal(cfg.durable_objects?.bindings?.[0]?.class_name, "OnboardingLedger");
  });

  it("enforces zero airlock-proxy in package-lock.json", () => {
    const lock = fs.readFileSync(path.join(root, "package-lock.json"), "utf8");
    assert.equal(lock.includes("airlock-proxy"), false, "package-lock.json must not reference airlock-proxy");
  });

  it("uses responsive @container arch-diagram with zero <text> in <svg>, dark mode #1c1a17, embed height postMessage, and rel=noopener noreferrer", () => {
    const html = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
    const css = fs.readFileSync(path.join(root, "public/styles.css"), "utf8");
    const appJs = fs.readFileSync(path.join(root, "public/app.js"), "utf8");

    assert.match(css, /--paper:\s*#1c1a17/);
    assert.match(css, /container:\s*arch-diagram\s*\/\s*inline-size/);
    assert.match(css, /@container\s+arch-diagram\s*\(min-width:\s*960px\)/);
    assert.match(css, /\[data-embed="1"\]/);

    assert.equal(/<text\b/i.test(html), false, "HTML must not contain <text> inside <svg>");
    assert.equal(/\sstyle=/i.test(html), false, "HTML must not contain inline style attributes");

    // Check every target="_blank" link has rel="noopener noreferrer"
    const blankLinks = html.match(/<a\b[^>]*target="_blank"[^>]*>/g) || [];
    assert.ok(blankLinks.length > 0, "Expected external links with target=_blank");
    for (const tag of blankLinks) {
      assert.match(tag, /rel="noopener noreferrer"/, `External link missing rel="noopener noreferrer": ${tag}`);
    }

    // Check embed + ResizeObserver height postMessage
    assert.match(appJs, /aifocus:lab-height/);
    assert.match(appJs, /ResizeObserver/);
    assert.match(appJs, /requestAnimationFrame/);
  });

  it("forbids unsafe DOM sinks, eval, inline scripts, on*= attributes, and setInterval across public/", () => {
    const files = [
      "public/index.html",
      "public/app.js",
      "public/verify.js",
      "public/lib/syntax-highlight.js",
      "public/lib/llm-eval-runner.js",
    ];
    const forbidden = [
      /\binnerHTML\b/,
      /\bouterHTML\b/,
      /\binsertAdjacentHTML\b/,
      /\bsetHTMLUnsafe\b/,
      /\bdocument\.write\b/,
      /\beval\s*\(/,
      /\bnew\s+Function\b/,
      /\bsetInterval\s*\(/,
    ];
    for (const relPath of files) {
      const content = fs.readFileSync(path.join(root, relPath), "utf8");
      for (const rx of forbidden) {
        assert.equal(rx.test(content), false, `Forbidden pattern ${rx} found in ${relPath}`);
      }
    }

    const html = fs.readFileSync(path.join(root, "public/index.html"), "utf8");
    // No inline <script> without src=
    const scripts = html.match(/<script\b[^>]*>/gi) || [];
    for (const s of scripts) {
      assert.match(s, /\ssrc="/i, `Inline script tag forbidden: ${s}`);
    }
    assert.equal(/\son[a-z]+\s*=/i.test(html), false, "Inline on*= event attributes are forbidden");
  });

  it("enforces plain, direct technical prose with zero anthropomorphism across public/ and src/", () => {
    const files = [
      "public/index.html",
      "public/app.js",
      "public/verify.js",
      "public/lib/llm-eval-runner.js",
      "src/tools.ts",
      "src/ledger-core.ts",
      "src/router.ts",
      "src/worker.ts",
      "README.md",
    ];
    const bannedWords = /\b(thinks|believes|knows|understands|wants|learns|remembers|brain)\b/i;
    for (const relPath of files) {
      const content = fs.readFileSync(path.join(root, relPath), "utf8");
      const match = content.match(bannedWords);
      assert.equal(
        match,
        null,
        `Anthropomorphic term "${match?.[0]}" found in ${relPath}`
      );
    }
  });
});
