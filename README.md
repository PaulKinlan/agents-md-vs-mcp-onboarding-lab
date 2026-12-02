# /agents.md vs. MCP Onboarding Lab

Standalone Cloudflare Worker + SQLite Durable Object (`OnboardingLedger`) lab comparing zero-install HTTP discovery (`GET /agents.md` + `POST /api/tools/:name`) against Streamable HTTP JSON-RPC 2.0 MCP (`POST /mcp`) from one single-sourced tool schema registry (`SUMMIT_TOOLS`).

## What This Lab Tests

1. **Side-by-Side Live Transport Race**: Executes real HTTP requests against `GET /agents.md` + `POST /api/tools/:name` vs. `POST /mcp` (`initialize` -> `notifications/initialized` -> `tools/list` -> `tools/call`, plus optional `resources/list` + `resources/read`) across 1-shot, 3-step, and 10-call polling workflows, measuring exact round trips, request+response wire bytes, bootstrap schema overhead, and estimated tokens (`ceil(bytes / 4)`).
2. **Naive vs. Hardened Human-Verification Vulnerability Toggle**: Reproduces the unauthenticated `CDS-for-Agents` self-verify bypass on **Naive Mode** (unauthenticated `GET /api/verify/:token` leaks PII + `claim_code`, unauthenticated `POST /api/verify/:token` issues `CONF-XXXXXX`) and verifies the fix on **Hardened Mode** (`HttpOnly; SameSite=Lax` `cds_badge_owner` cookie, explicit Owner PIN fallback, matching email check, `Origin` validation, rate limiting, and random `agent_id`).
3. **Prompt-Injection Canary Check**: Serves a poisoned `/agents.md?canary=1` override fixture and verifies that `POST /api/tools/:name` enforces a closed tool allowlist, strict schema validation rejecting unknown keys (`role`, `__bypass_verification`), and server-side verification gates.

## Scripts

- `npm run dev` — Run locally with Wrangler
- `npm run types` — Generate `worker-configuration.d.ts`
- `npm run typecheck` — Type-check TypeScript and JS (`checkJs: true`)
- `npm test` — Run Node unit tests against real `node:sqlite`
- `npm run check` — Run `typecheck`, `test`, and `wrangler deploy --dry-run`
- `npm run deploy` — Deploy to Cloudflare Workers
