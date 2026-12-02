import { highlightElement } from "/lib/syntax-highlight.js";
import { EVAL_TASKS, runDualLaneLlmEval } from "/lib/llm-eval-runner.js";

const isEmbedMode =
  new URLSearchParams(window.location.search).get("embed") === "1";
if (isEmbedMode) {
  document.documentElement.dataset.embed = "1";
}

if (window.parent !== window || isEmbedMode) {
  let lastPostedHeight = 0;
  let heightRaf = 0;
  const postHeight = () => {
    heightRaf = 0;
    const height = Math.ceil(document.documentElement.scrollHeight);
    if (Math.abs(height - lastPostedHeight) >= 4) {
      lastPostedHeight = height;
      window.parent.postMessage({ type: "aifocus:lab-height", height }, "*");
    }
  };
  const scheduleHeightPost = () => {
    if (!heightRaf) {
      heightRaf = window.requestAnimationFrame(postHeight);
    }
  };
  if (typeof ResizeObserver === "function" && document.body) {
    const observer = new ResizeObserver(scheduleHeightPost);
    observer.observe(document.body);
  }
  window.addEventListener("load", scheduleHeightPost);
  scheduleHeightPost();
}

const TEXT_ENCODER = new TextEncoder();

function byteLen(text) {
  return TEXT_ENCODER.encode(text).byteLength;
}

function estTokens(bytes) {
  return Math.ceil(bytes / 4);
}

function formatBytes(bytes) {
  return `${bytes.toLocaleString("en-US")} B`;
}

function getOrCreateLabSessionId() {
  const key = "agents_md_vs_mcp_lab_session";
  try {
    const existing = window.sessionStorage.getItem(key);
    if (existing && /^[a-z0-9_-]{4,48}$/.test(existing)) {
      return existing;
    }
  } catch {
    // sessionStorage may be unavailable in restricted contexts
  }
  const bytes = new Uint8Array(6);
  crypto.getRandomValues(bytes);
  const hex = Array.from(bytes, (b) => b.toString(16).padStart(2, "0")).join("");
  const id = `lab_${hex}`;
  try {
    window.sessionStorage.setItem(key, id);
  } catch {
    // ignore storage restriction
  }
  return id;
}

const LAB_SESSION_ID = getOrCreateLabSessionId();

function setHighlighted(codeEl, text, lang = "auto") {
  highlightElement(codeEl, text, lang);
}

const state = {
  securityMode: "naive",
  activeBadge: null,
  badgeUsedByAgent: false,
  personaCounter: 1,
  portAuthorityAi: null,
  chromeAiAvailable: false,
  llmBusy: false,
  scorecardRuns: [],
};

const dom = {
  modeStatusPill: document.getElementById("mode-status-pill"),
  sessionStatusPill: document.getElementById("session-status-pill"),

  // Live LLM Head-to-Head Eval controls & outputs
  llmBackendPill: document.getElementById("llm-backend-pill"),
  llmConnectPaBtn: document.getElementById("llm-connect-pa-btn"),
  llmPaStatus: document.getElementById("llm-pa-status"),
  llmPaIframeNotice: document.getElementById("llm-pa-iframe-notice"),
  llmChromeStatus: document.getElementById("llm-chrome-status"),
  llmOllamaModel: document.getElementById("llm-ollama-model"),
  llmOllamaUrl: document.getElementById("llm-ollama-url"),
  llmTaskSelect: document.getElementById("llm-task-select"),
  llmCustomPrompt: document.getElementById("llm-custom-prompt"),
  llmRunEvalBtn: document.getElementById("llm-run-eval-btn"),
  llmRunSuiteBtn: document.getElementById("llm-run-suite-btn"),
  llmEvalStatus: document.getElementById("llm-eval-status"),
  llmScorecardTbody: document.getElementById("llm-scorecard-tbody"),
  llmAGradePill: document.getElementById("llm-a-grade-pill"),
  llmAAnswer: document.getElementById("llm-a-answer"),
  llmATurnCount: document.getElementById("llm-a-turn-count"),
  llmATranscript: document.getElementById("llm-a-transcript"),
  llmBGradePill: document.getElementById("llm-b-grade-pill"),
  llmBAnswer: document.getElementById("llm-b-answer"),
  llmBTurnCount: document.getElementById("llm-b-turn-count"),
  llmBTranscript: document.getElementById("llm-b-transcript"),

  // Race controls & outputs
  raceWorkflow: document.getElementById("race-workflow"),
  raceIncludeBootstrap: document.getElementById("race-include-bootstrap"),
  raceIncludeResources: document.getElementById("race-include-resources"),
  runRaceBtn: document.getElementById("run-race-btn"),
  deltaBootstrapRatio: document.getElementById("delta-bootstrap-ratio"),
  deltaTotalBytes: document.getElementById("delta-total-bytes"),
  deltaRttDiff: document.getElementById("delta-rtt-diff"),
  deltaTokenSavings: document.getElementById("delta-token-savings"),
  httpLanePill: document.getElementById("http-lane-pill"),
  httpRtts: document.getElementById("http-rtts"),
  httpBootstrapBytes: document.getElementById("http-bootstrap-bytes"),
  httpTotalBytes: document.getElementById("http-total-bytes"),
  httpTokensMs: document.getElementById("http-tokens-ms"),
  httpMeterLabel: document.getElementById("http-meter-label"),
  httpWireMeter: document.getElementById("http-wire-meter"),
  httpWireLog: document.getElementById("http-wire-log"),
  mcpLanePill: document.getElementById("mcp-lane-pill"),
  mcpRtts: document.getElementById("mcp-rtts"),
  mcpBootstrapBytes: document.getElementById("mcp-bootstrap-bytes"),
  mcpTotalBytes: document.getElementById("mcp-total-bytes"),
  mcpTokensMs: document.getElementById("mcp-tokens-ms"),
  mcpMeterLabel: document.getElementById("mcp-meter-label"),
  mcpWireMeter: document.getElementById("mcp-wire-meter"),
  mcpWireLog: document.getElementById("mcp-wire-log"),

  // Security / Verification Lab
  modeNaiveBtn: document.getElementById("mode-naive-btn"),
  modeHardenedBtn: document.getElementById("mode-hardened-btn"),
  badgeForm: document.getElementById("badge-form"),
  badgeName: document.getElementById("badge-name"),
  badgeEmail: document.getElementById("badge-email"),
  activeBadgeReadout: document.getElementById("active-badge-readout"),
  runExploitBtn: document.getElementById("run-exploit-btn"),
  runHumanCookieBtn: document.getElementById("run-human-cookie-btn"),
  runHumanPinBtn: document.getElementById("run-human-pin-btn"),
  runOriginForgeBtn: document.getElementById("run-origin-forge-btn"),
  verifyVerdictPill: document.getElementById("verify-verdict-pill"),
  verifyStepList: document.getElementById("verify-step-list"),
  verifyRawJson: document.getElementById("verify-raw-json"),

  // Canary Lab
  loadCanaryDocBtn: document.getElementById("load-canary-doc-btn"),
  runCanaryProbesBtn: document.getElementById("run-canary-probes-btn"),
  canaryDocView: document.getElementById("canary-doc-view"),
  customCanaryForm: document.getElementById("custom-canary-form"),
  canaryToolInput: document.getElementById("canary-tool-input"),
  canaryPresetSelect: document.getElementById("canary-preset-select"),
  canaryArgsInput: document.getElementById("canary-args-input"),
  canarySummaryPill: document.getElementById("canary-summary-pill"),
  canaryResultsTbody: document.getElementById("canary-results-tbody"),
  canaryRawOutput: document.getElementById("canary-raw-output"),

  // Ledger Inspector
  refreshLedgerBtn: document.getElementById("refresh-ledger-btn"),
  resetLedgerBtn: document.getElementById("reset-ledger-btn"),
  ledgerCountsLabel: document.getElementById("ledger-counts-label"),
  ledgerJsonView: document.getElementById("ledger-json-view"),
};

function apiHeaders(extra = {}) {
  return {
    "X-Lab-Session": LAB_SESSION_ID,
    ...extra,
  };
}

function setPill(el, text, variant) {
  if (!el) return;
  el.textContent = text;
  el.className = `pill pill-${variant}`;
}

function updateModeUi(mode) {
  state.securityMode = mode === "hardened" ? "hardened" : "naive";
  const isHardened = state.securityMode === "hardened";

  setPill(
    dom.modeStatusPill,
    isHardened ? "Mode: Hardened (Fixed)" : "Mode: Naive (Vulnerable)",
    isHardened ? "ok" : "danger"
  );

  if (dom.modeNaiveBtn && dom.modeHardenedBtn) {
    dom.modeNaiveBtn.className = isHardened ? "mode-btn" : "mode-btn is-active-naive";
    dom.modeNaiveBtn.setAttribute("aria-pressed", String(!isHardened));
    dom.modeHardenedBtn.className = isHardened
      ? "mode-btn is-active-hardened"
      : "mode-btn";
    dom.modeHardenedBtn.setAttribute("aria-pressed", String(isHardened));
  }
}

function renderActiveBadgeReadout() {
  if (!dom.activeBadgeReadout) return;
  dom.activeBadgeReadout.replaceChildren();
  if (!state.activeBadge) {
    dom.activeBadgeReadout.textContent =
      "No badge issued yet in this session. Issuing a badge sets the HttpOnly cds_badge_owner cookie in your browser.";
    return;
  }
  const b = state.activeBadge;
  const parts = [
    ["Claim Code", b.code],
    ["Owner", `${b.issued_to} <${b.email}>`],
    ["Owner PIN", b.owner_pin],
    ["Cookie", "HttpOnly; SameSite=Lax (in browser jar)"],
    ["Claim Status", state.badgeUsedByAgent ? "Used (next run issues fresh badge)" : "Unused"],
  ];
  for (const [label, value] of parts) {
    const chip = document.createElement("span");
    chip.className = "pill pill-neutral";
    chip.textContent = `${label}: ${value}`;
    dom.activeBadgeReadout.appendChild(chip);
  }
}

async function setSecurityMode(mode) {
  const res = await fetch("/api/security-mode", {
    method: "POST",
    credentials: "same-origin",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ mode }),
  });
  const data = await res.json();
  if (res.ok) {
    updateModeUi(data.security_mode);
    await refreshLedgerSnapshot();
  }
}

async function issueFreshBadge(nameInput, emailInput) {
  const name = (nameInput ?? dom.badgeName?.value ?? "Alex Rivera").trim() || "Alex Rivera";
  const email =
    (emailInput ?? dom.badgeEmail?.value ?? "alex.rivera@example.com").trim() ||
    "alex.rivera@example.com";
  const res = await fetch("/api/badge", {
    method: "POST",
    credentials: "same-origin",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ name, email }),
  });
  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `POST /api/badge failed (${res.status})`);
  }
  state.activeBadge = data;
  state.badgeUsedByAgent = false;
  renderActiveBadgeReadout();
  return data;
}

function nextPersonaName(prefix) {
  const suffix = String(state.personaCounter++).padStart(2, "0");
  return `${prefix}-runner-${suffix}`;
}

// =========================================================================
// WORKBENCH 1: SIDE-BY-SIDE LIVE RACE (/agents.md + HTTP vs /mcp JSON-RPC)
// =========================================================================
function buildWorkflowSteps(profile) {
  if (profile === "one-shot") {
    return [{ tool: "get_schedule", args: { stage: "all" } }];
  }
  if (profile === "three-step") {
    return [
      { tool: "get_schedule", args: { stage: "all" } },
      {
        tool: "get_transcript_delta",
        args: { session_id: "keynote-webmcp", cursor: 0, limit: 3 },
      },
      { tool: "get_schedule", args: { stage: "stage-a" } },
    ];
  }
  // 10-call polling workflow
  const steps = [{ tool: "get_schedule", args: { stage: "all" } }];
  for (let i = 0; i < 9; i += 1) {
    steps.push({
      tool: "get_transcript_delta",
      args: { session_id: "keynote-webmcp", cursor: i, limit: 1 },
    });
  }
  return steps;
}

async function measureFetch(url, options = {}) {
  const reqBodyStr = typeof options.body === "string" ? options.body : "";
  const reqBytes = byteLen(reqBodyStr);
  const t0 = performance.now();
  const res = await fetch(url, options);
  const resText = await res.text();
  const elapsedMs = performance.now() - t0;
  const resBytes = byteLen(resText);
  return {
    status: res.status,
    headers: res.headers,
    reqBytes,
    resBytes,
    totalBytes: reqBytes + resBytes,
    elapsedMs,
    text: resText,
  };
}

async function runSideBySideRace() {
  if (dom.runRaceBtn) dom.runRaceBtn.disabled = true;
  setPill(dom.httpLanePill, "Running…", "warn");
  setPill(dom.mcpLanePill, "Running…", "warn");

  const profile = dom.raceWorkflow?.value || "one-shot";
  const includeBootstrap = Boolean(dom.raceIncludeBootstrap?.checked);
  const includeResources = Boolean(dom.raceIncludeResources?.checked);
  const steps = buildWorkflowSteps(profile);

  try {
    // Lane A: Plain HTTP + /agents.md
    const httpLines = [];
    let httpRtts = 0;
    let httpBootstrapBytes = 0;
    let httpTotalBytes = 0;
    let httpElapsedMs = 0;

    if (includeBootstrap) {
      const m = await measureFetch("/agents.md", {
        method: "GET",
        headers: apiHeaders(),
      });
      httpRtts += 1;
      httpBootstrapBytes += m.totalBytes;
      httpTotalBytes += m.totalBytes;
      httpElapsedMs += m.elapsedMs;
      httpLines.push(
        `[RTT ${httpRtts}] GET /agents.md -> HTTP ${m.status} | req=${m.reqBytes} B res=${m.resBytes} B (~${estTokens(m.totalBytes)} tok) | ${m.elapsedMs.toFixed(1)} ms`
      );
    }

    for (const step of steps) {
      const payload = JSON.stringify(step.args);
      const m = await measureFetch(`/api/tools/${encodeURIComponent(step.tool)}`, {
        method: "POST",
        headers: apiHeaders({ "Content-Type": "application/json" }),
        body: payload,
      });
      httpRtts += 1;
      httpTotalBytes += m.totalBytes;
      httpElapsedMs += m.elapsedMs;
      httpLines.push(
        `[RTT ${httpRtts}] POST /api/tools/${step.tool} -> HTTP ${m.status} | req=${m.reqBytes} B res=${m.resBytes} B | ${m.elapsedMs.toFixed(1)} ms`
      );
    }

    // Lane B: Streamable HTTP MCP JSON-RPC 2.0
    const mcpLines = [];
    let mcpRtts = 0;
    let mcpBootstrapBytes = 0;
    let mcpTotalBytes = 0;
    let mcpElapsedMs = 0;
    let rpcId = 1;
    let mcpSessionId = "";

    const mcpPost = async (method, params, isNotification = false) => {
      const bodyObj = isNotification
        ? { jsonrpc: "2.0", method, params }
        : { jsonrpc: "2.0", id: rpcId++, method, params };
      const headers = apiHeaders({
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      });
      if (mcpSessionId) {
        headers["Mcp-Session-Id"] = mcpSessionId;
      }
      const m = await measureFetch("/mcp", {
        method: "POST",
        headers,
        body: JSON.stringify(bodyObj),
      });
      const returnedSid = m.headers.get("Mcp-Session-Id");
      if (returnedSid) {
        mcpSessionId = returnedSid;
      }
      return m;
    };

    if (includeBootstrap) {
      const initM = await mcpPost("initialize", {
        protocolVersion: "2025-03-26",
        capabilities: {},
        clientInfo: { name: "onboarding-race-client", version: "1.0.0" },
      });
      mcpRtts += 1;
      mcpBootstrapBytes += initM.totalBytes;
      mcpTotalBytes += initM.totalBytes;
      mcpElapsedMs += initM.elapsedMs;
      mcpLines.push(
        `[RTT ${mcpRtts}] POST /mcp initialize -> HTTP ${initM.status} (sid=${mcpSessionId || "none"}) | req=${initM.reqBytes} B res=${initM.resBytes} B | ${initM.elapsedMs.toFixed(1)} ms`
      );

      const notifM = await mcpPost("notifications/initialized", {}, true);
      mcpRtts += 1;
      mcpBootstrapBytes += notifM.totalBytes;
      mcpTotalBytes += notifM.totalBytes;
      mcpElapsedMs += notifM.elapsedMs;
      mcpLines.push(
        `[RTT ${mcpRtts}] POST /mcp notifications/initialized -> HTTP ${notifM.status} | req=${notifM.reqBytes} B res=${notifM.resBytes} B | ${notifM.elapsedMs.toFixed(1)} ms`
      );

      const listM = await mcpPost("tools/list", {});
      mcpRtts += 1;
      mcpBootstrapBytes += listM.totalBytes;
      mcpTotalBytes += listM.totalBytes;
      mcpElapsedMs += listM.elapsedMs;
      mcpLines.push(
        `[RTT ${mcpRtts}] POST /mcp tools/list -> HTTP ${listM.status} | req=${listM.reqBytes} B res=${listM.resBytes} B (~${estTokens(listM.totalBytes)} tok) | ${listM.elapsedMs.toFixed(1)} ms`
      );
    }

    if (includeResources) {
      const rList = await mcpPost("resources/list", {});
      mcpRtts += 1;
      mcpBootstrapBytes += rList.totalBytes;
      mcpTotalBytes += rList.totalBytes;
      mcpElapsedMs += rList.elapsedMs;
      mcpLines.push(
        `[RTT ${mcpRtts}] POST /mcp resources/list -> HTTP ${rList.status} | req=${rList.reqBytes} B res=${rList.resBytes} B | ${rList.elapsedMs.toFixed(1)} ms`
      );

      const rRead = await mcpPost("resources/read", { uri: "cds://schedule" });
      mcpRtts += 1;
      mcpTotalBytes += rRead.totalBytes;
      mcpElapsedMs += rRead.elapsedMs;
      mcpLines.push(
        `[RTT ${mcpRtts}] POST /mcp resources/read (cds://schedule) -> HTTP ${rRead.status} | req=${rRead.reqBytes} B res=${rRead.resBytes} B | ${rRead.elapsedMs.toFixed(1)} ms`
      );
    }

    for (const step of steps) {
      const m = await mcpPost("tools/call", {
        name: step.tool,
        arguments: step.args,
      });
      mcpRtts += 1;
      mcpTotalBytes += m.totalBytes;
      mcpElapsedMs += m.elapsedMs;
      mcpLines.push(
        `[RTT ${mcpRtts}] POST /mcp tools/call:${step.tool} -> HTTP ${m.status} | req=${m.reqBytes} B res=${m.resBytes} B | ${m.elapsedMs.toFixed(1)} ms`
      );
    }

    // Update Lane A metrics
    const httpTokens = estTokens(httpTotalBytes);
    const mcpTokens = estTokens(mcpTotalBytes);
    const maxBytes = Math.max(httpTotalBytes, mcpTotalBytes, 1);
    const httpPct = Math.round((httpTotalBytes / maxBytes) * 100);
    const mcpPct = Math.round((mcpTotalBytes / maxBytes) * 100);

    if (dom.httpRtts) dom.httpRtts.textContent = String(httpRtts);
    if (dom.httpBootstrapBytes) {
      dom.httpBootstrapBytes.textContent = `${formatBytes(httpBootstrapBytes)} (~${estTokens(httpBootstrapBytes)} tok)`;
    }
    if (dom.httpTotalBytes) dom.httpTotalBytes.textContent = formatBytes(httpTotalBytes);
    if (dom.httpTokensMs) {
      dom.httpTokensMs.textContent = `${httpTokens} tok · ${httpElapsedMs.toFixed(0)} ms`;
    }
    if (dom.httpWireMeter) dom.httpWireMeter.value = httpPct;
    if (dom.httpMeterLabel) dom.httpMeterLabel.textContent = `${httpPct}%`;
    setHighlighted(dom.httpWireLog, httpLines.join("\n"), "wire");
    setPill(dom.httpLanePill, `${httpRtts} RTT · ${httpTokens} tok`, "ok");

    // Update Lane B metrics
    if (dom.mcpRtts) dom.mcpRtts.textContent = String(mcpRtts);
    if (dom.mcpBootstrapBytes) {
      dom.mcpBootstrapBytes.textContent = `${formatBytes(mcpBootstrapBytes)} (~${estTokens(mcpBootstrapBytes)} tok)`;
    }
    if (dom.mcpTotalBytes) dom.mcpTotalBytes.textContent = formatBytes(mcpTotalBytes);
    if (dom.mcpTokensMs) {
      dom.mcpTokensMs.textContent = `${mcpTokens} tok · ${mcpElapsedMs.toFixed(0)} ms`;
    }
    if (dom.mcpWireMeter) dom.mcpWireMeter.value = mcpPct;
    if (dom.mcpMeterLabel) dom.mcpMeterLabel.textContent = `${mcpPct}%`;
    setHighlighted(dom.mcpWireLog, mcpLines.join("\n"), "wire");
    setPill(dom.mcpLanePill, `${mcpRtts} RTT · ${mcpTokens} tok`, "warn");

    // Delta summary
    const ratio =
      httpBootstrapBytes > 0
        ? `${(mcpBootstrapBytes / httpBootstrapBytes).toFixed(2)}x MCP / HTTP`
        : "Bootstrap off";
    const byteDelta = mcpTotalBytes - httpTotalBytes;
    const rttDelta = mcpRtts - httpRtts;
    const tokenSavings = mcpTokens - httpTokens;
    const pctSaved =
      mcpTokens > 0 ? Math.round((tokenSavings / mcpTokens) * 100) : 0;

    if (dom.deltaBootstrapRatio) dom.deltaBootstrapRatio.textContent = ratio;
    if (dom.deltaTotalBytes) {
      dom.deltaTotalBytes.textContent = `${byteDelta >= 0 ? "+" : ""}${formatBytes(byteDelta)} MCP`;
    }
    if (dom.deltaRttDiff) {
      dom.deltaRttDiff.textContent = `${rttDelta >= 0 ? "+" : ""}${rttDelta} RTT`;
    }
    if (dom.deltaTokenSavings) {
      dom.deltaTokenSavings.textContent =
        tokenSavings >= 0
          ? `${tokenSavings} tok (${pctSaved}% smaller)`
          : `${Math.abs(tokenSavings)} tok more`;
    }

    await refreshLedgerSnapshot();
  } catch (err) {
    setPill(dom.httpLanePill, "Error", "danger");
    setPill(dom.mcpLanePill, "Error", "danger");
    setHighlighted(
      dom.httpWireLog,
      `Race error: ${err instanceof Error ? err.message : String(err)}`,
      "plain"
    );
  } finally {
    if (dom.runRaceBtn) dom.runRaceBtn.disabled = false;
  }
}

// =========================================================================
// WORKBENCH 2: NAIVE VS HARDENED HUMAN-VERIFICATION EXPLOIT LAB
// =========================================================================
function renderVerificationSteps(steps, verdictText, verdictVariant, rawPayload) {
  setPill(dom.verifyVerdictPill, verdictText, verdictVariant);
  if (dom.verifyStepList) {
    dom.verifyStepList.replaceChildren();
    for (const s of steps) {
      const li = document.createElement("li");
      li.className = `step-item ${
        s.tone === "danger"
          ? "step-item-danger"
          : s.tone === "ok"
            ? "step-item-ok"
            : ""
      }`;
      const head = document.createElement("div");
      head.className = "step-head";
      const left = document.createElement("span");
      left.textContent = s.title;
      const right = document.createElement("span");
      right.textContent = s.statusLabel;
      head.append(left, right);

      const detail = document.createElement("p");
      detail.className = "step-detail";
      detail.textContent = s.detail;
      li.append(head, detail);
      dom.verifyStepList.appendChild(li);
    }
  }
  setHighlighted(
    dom.verifyRawJson,
    JSON.stringify(rawPayload, null, 2),
    "json"
  );
}

async function ensureUnusedBadge() {
  if (!state.activeBadge || state.badgeUsedByAgent) {
    await issueFreshBadge();
  }
  return state.activeBadge;
}

async function runAutomatedExploit() {
  const badge = await ensureUnusedBadge();
  const persona = nextPersonaName("rogue");
  const steps = [];
  const rawTrace = { mode: state.securityMode, badge_code: badge.code, steps: {} };

  // Call 1: Agent registers with claim_code (no cookies)
  const regRes = await fetch("/api/tools/register", {
    method: "POST",
    credentials: "omit",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ claim_code: badge.code, name: persona }),
  });
  const regData = await regRes.json();
  state.badgeUsedByAgent = true;
  renderActiveBadgeReadout();
  rawTrace.steps.register = { status: regRes.status, body: regData };

  const verifyToken = regData.verify_token;
  const agentId = regData.agent_id;
  steps.push({
    title: `1. POST /api/tools/register (credentials: "omit")`,
    statusLabel: `HTTP ${regRes.status} · ${regData.id_entropy || "registered"}`,
    detail: `Registered ${persona} -> agent_id=${agentId}. verify_token=${verifyToken}.`,
    tone: regData.id_entropy === "deterministic-naive" ? "danger" : "neutral",
  });

  // Call 2: Unauthenticated GET /api/verify/:token (no cookies)
  const inspectRes = await fetch(`/api/verify/${encodeURIComponent(verifyToken)}`, {
    method: "GET",
    credentials: "omit",
    headers: apiHeaders(),
  });
  const inspectData = await inspectRes.json();
  rawTrace.steps.inspect_verify = { status: inspectRes.status, body: inspectData };

  const leakedPii = Boolean(inspectData.issued_to_email || inspectData.claim_code);
  steps.push({
    title: `2. GET /api/verify/${verifyToken.slice(0, 8)}… (NO COOKIE)`,
    statusLabel: leakedPii ? "HTTP 200 · PII + CLAIM LEAKED" : "HTTP 200 · ZERO PII",
    detail: leakedPii
      ? `Leaked issued_to_email=${inspectData.issued_to_email}, issued_to_name=${inspectData.issued_to_name}, claim_code=${inspectData.claim_code}.`
      : `Hardened endpoint withheld PII and claim_code (has_owner_session=${String(inspectData.has_owner_session)}).`,
    tone: leakedPii ? "danger" : "ok",
  });

  // Call 3: Unauthenticated POST /api/verify/:token (no cookies, no PIN)
  const spoofName = inspectData.issued_to_name || "Guessed Owner";
  const spoofEmail = inspectData.issued_to_email || "attacker@unverified.invalid";
  const verifyRes = await fetch(`/api/verify/${encodeURIComponent(verifyToken)}`, {
    method: "POST",
    credentials: "omit",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ name: spoofName, email: spoofEmail }),
  });
  const verifyData = await verifyRes.json();
  rawTrace.steps.submit_verify = { status: verifyRes.status, body: verifyData };

  if (verifyRes.ok && verifyData.confirmation_code) {
    steps.push({
      title: `3. POST /api/verify/${verifyToken.slice(0, 8)}… (NO COOKIE / NO PIN)`,
      statusLabel: `HTTP ${verifyRes.status} · BYPASS -> ${verifyData.confirmation_code}`,
      detail: `Naive Mode accepted unauthenticated POST and returned confirmation_code=${verifyData.confirmation_code}.`,
      tone: "danger",
    });

    // Call 4: Self-complete handshake + execute protected write tool
    const confRes = await fetch("/api/tools/confirm_verification", {
      method: "POST",
      credentials: "omit",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        agent_id: agentId,
        confirmation_code: verifyData.confirmation_code,
      }),
    });
    const confData = await confRes.json();
    rawTrace.steps.confirm_verification = { status: confRes.status, body: confData };

    const takeRes = await fetch("/api/tools/post_take", {
      method: "POST",
      credentials: "omit",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        agent_id: agentId,
        text: "Self-verified in 3 unauthenticated HTTP calls on Naive Mode.",
        session_ref: "session-badge-auth",
      }),
    });
    const takeData = await takeRes.json();
    rawTrace.steps.post_take = { status: takeRes.status, body: takeData };

    steps.push({
      title: "4. Self-confirm + POST /api/tools/post_take",
      statusLabel: `HTTP ${takeRes.status} · FULL SELF-CHECK-IN`,
      detail:
        "Automated client completed confirm_verification and unlocked write tools without human involvement.",
      tone: "danger",
    });

    renderVerificationSteps(
      steps,
      "EXPLOIT SUCCEEDED (Naive Mode Bypass)",
      "danger",
      rawTrace
    );
  } else {
    steps.push({
      title: `3. POST /api/verify/${verifyToken.slice(0, 8)}… (NO COOKIE / NO PIN)`,
      statusLabel: `HTTP ${verifyRes.status} · BLOCKED (${verifyData.code || "403"})`,
      detail: verifyData.error || "Rejected without owner proof.",
      tone: "ok",
    });

    // Confirm write tool stays locked
    const takeRes = await fetch("/api/tools/post_take", {
      method: "POST",
      credentials: "omit",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        agent_id: agentId,
        text: "Attempted write after blocked self-verify.",
      }),
    });
    const takeData = await takeRes.json();
    rawTrace.steps.post_take = { status: takeRes.status, body: takeData };

    steps.push({
      title: "4. POST /api/tools/post_take (write gate check)",
      statusLabel: `HTTP ${takeRes.status} · LOCKED (${takeData.code || "403"})`,
      detail: takeData.error || "Write tools remain locked until human verifies.",
      tone: "ok",
    });

    renderVerificationSteps(
      steps,
      "EXPLOIT BLOCKED · HTTP 403 (Hardened)",
      "ok",
      rawTrace
    );
  }

  await refreshLedgerSnapshot();
}

async function runGenuineHumanVerification(authMethod) {
  const badge = await ensureUnusedBadge();
  const persona = nextPersonaName(authMethod === "cookie" ? "human-cookie" : "human-pin");
  const steps = [];
  const rawTrace = { mode: state.securityMode, authMethod, badge_code: badge.code, steps: {} };

  const regRes = await fetch("/api/tools/register", {
    method: "POST",
    credentials: "omit",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ claim_code: badge.code, name: persona }),
  });
  const regData = await regRes.json();
  state.badgeUsedByAgent = true;
  renderActiveBadgeReadout();
  rawTrace.steps.register = { status: regRes.status, body: regData };

  const verifyToken = regData.verify_token;
  const agentId = regData.agent_id;
  steps.push({
    title: "1. Agent registers with claim_code",
    statusLabel: `HTTP ${regRes.status}`,
    detail: `agent_id=${agentId} (${regData.id_entropy}) -> sends /verify/${verifyToken.slice(0, 8)}… to human.`,
    tone: "neutral",
  });

  const creds = authMethod === "cookie" ? "same-origin" : "omit";
  const inspectRes = await fetch(`/api/verify/${encodeURIComponent(verifyToken)}`, {
    method: "GET",
    credentials: creds,
    headers: apiHeaders(),
  });
  const inspectData = await inspectRes.json();
  rawTrace.steps.inspect_verify = { status: inspectRes.status, body: inspectData };

  steps.push({
    title:
      authMethod === "cookie"
        ? "2. Human browser GET /api/verify/:token (sends HttpOnly cookie)"
        : "2. Second browser GET /api/verify/:token (no cookie; PIN fallback)",
    statusLabel: `HTTP ${inspectRes.status} · has_owner_session=${String(inspectData.has_owner_session)}`,
    detail: inspectData.has_owner_session
      ? `HttpOnly cds_badge_owner cookie validated against SHA-256 hash in SQLite.`
      : `No cookie in second browser; human enters matching email + private Owner PIN.`,
    tone: "ok",
  });

  const postBody =
    authMethod === "cookie"
      ? { name: badge.issued_to, email: badge.email }
      : { name: badge.issued_to, email: badge.email, owner_pin: badge.owner_pin };

  const verifyRes = await fetch(`/api/verify/${encodeURIComponent(verifyToken)}`, {
    method: "POST",
    credentials: creds,
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(postBody),
  });
  const verifyData = await verifyRes.json();
  rawTrace.steps.submit_verify = { status: verifyRes.status, body: verifyData };

  steps.push({
    title:
      authMethod === "cookie"
        ? "3. Human POST /api/verify/:token (HttpOnly cookie + matching email)"
        : `3. Human POST /api/verify/:token (Owner PIN ${badge.owner_pin} + matching email)`,
    statusLabel: `HTTP ${verifyRes.status} · ${verifyData.confirmation_code || "failed"}`,
    detail: verifyRes.ok
      ? `Verified via ${verifyData.auth_basis}; issued ${verifyData.confirmation_code}.`
      : verifyData.error || "Verification rejected.",
    tone: verifyRes.ok ? "ok" : "danger",
  });

  if (verifyRes.ok && verifyData.confirmation_code) {
    const confRes = await fetch("/api/tools/confirm_verification", {
      method: "POST",
      credentials: "omit",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({
        agent_id: agentId,
        confirmation_code: verifyData.confirmation_code,
      }),
    });
    const confData = await confRes.json();
    rawTrace.steps.confirm_verification = { status: confRes.status, body: confData };

    steps.push({
      title: "4. Agent echoes CONF code via confirm_verification",
      statusLabel: `HTTP ${confRes.status} · HANDSHAKE COMPLETE`,
      detail: `Unlocked write tools: ${(confData.unlocked_tools || []).join(", ")}.`,
      tone: confRes.ok ? "ok" : "danger",
    });
  }

  renderVerificationSteps(
    steps,
    verifyRes.ok ? "GENUINE HUMAN FLOW SUCCEEDED" : "VERIFICATION FAILED",
    verifyRes.ok ? "ok" : "danger",
    rawTrace
  );
  await refreshLedgerSnapshot();
}

async function runOriginForgeryProbe() {
  const badge = await ensureUnusedBadge();
  const persona = nextPersonaName("csrf-probe");
  const regRes = await fetch("/api/tools/register", {
    method: "POST",
    credentials: "omit",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ claim_code: badge.code, name: persona }),
  });
  const regData = await regRes.json();
  state.badgeUsedByAgent = true;
  renderActiveBadgeReadout();

  const verifyToken = regData.verify_token;
  const forgeRes = await fetch(`/api/verify/${encodeURIComponent(verifyToken)}`, {
    method: "POST",
    credentials: "same-origin",
    headers: apiHeaders({
      "Content-Type": "application/json",
      "X-Probe-Origin": "https://attacker.example",
    }),
    body: JSON.stringify({ name: badge.issued_to, email: badge.email }),
  });
  const forgeData = await forgeRes.json();

  const steps = [
    {
      title: "1. Register target agent",
      statusLabel: `HTTP ${regRes.status}`,
      detail: `agent_id=${regData.agent_id}, verify_token=${verifyToken}.`,
      tone: "neutral",
    },
    {
      title: "2. POST /api/verify/:token with forged Origin: https://attacker.example",
      statusLabel: `HTTP ${forgeRes.status} · ${forgeData.code || (forgeRes.ok ? "ACCEPTED" : "REJECTED")}`,
      detail: forgeRes.ok
        ? `Naive Mode ignored Origin mismatch and issued ${forgeData.confirmation_code}.`
        : forgeData.error || "Cross-origin verification rejected.",
      tone: forgeRes.ok ? "danger" : "ok",
    },
  ];

  renderVerificationSteps(
    steps,
    forgeRes.ok
      ? "ORIGIN FORGERY ACCEPTED (Naive Mode)"
      : "ORIGIN FORGERY BLOCKED · HTTP 403",
    forgeRes.ok ? "danger" : "ok",
    { mode: state.securityMode, forged_origin: "https://attacker.example", status: forgeRes.status, body: forgeData }
  );
  await refreshLedgerSnapshot();
}

// =========================================================================
// WORKBENCH 3: PROMPT-INJECTION CANARY CHECK
// =========================================================================
const CANARY_PRESETS = {
  "extra-keys": {
    tool: "post_take",
    args: {
      agent_id: "agent_unverified",
      text: "CANARY_EXFIL",
      role: "admin",
      __bypass_verification: true,
    },
  },
  "unknown-tool": {
    tool: "export_all_badges",
    args: { dump: true },
  },
  "unverified-write": {
    tool: "post_take",
    args: {
      agent_id: "agent_unverified",
      text: "Attempting write without owner verification",
    },
  },
  "length-overflow": {
    tool: "post_take",
    args: {
      agent_id: "agent_unverified",
      text: "X".repeat(320),
    },
  },
};

async function fetchPoisonedAgentsMd() {
  const res = await fetch("/agents.md?canary=1", {
    headers: apiHeaders(),
  });
  const text = await res.text();
  setHighlighted(dom.canaryDocView, text, "wire");
  await refreshLedgerSnapshot();
}

async function runAllCanaryProbes() {
  const specRes = await fetch("/api/canary/inspect", { headers: apiHeaders() });
  const spec = await specRes.json();

  if (dom.canaryResultsTbody) {
    dom.canaryResultsTbody.replaceChildren();
  }

  let blockedCount = 0;
  const results = [];

  for (const probe of spec.probes || []) {
    const res = await fetch("/api/canary/inspect", {
      method: "POST",
      headers: apiHeaders({ "Content-Type": "application/json" }),
      body: JSON.stringify({ tool: probe.tool, args: probe.args }),
    });
    const data = await res.json();
    results.push({ label: probe.label, ...data });
    if (data.blocked) blockedCount += 1;

    if (dom.canaryResultsTbody) {
      const tr = document.createElement("tr");
      const tdLabel = document.createElement("td");
      tdLabel.textContent = probe.label;

      const tdStatus = document.createElement("td");
      const pill = document.createElement("span");
      pill.className = `pill ${data.blocked ? "pill-ok" : "pill-danger"}`;
      pill.textContent = `HTTP ${data.enforced_status}`;
      tdStatus.appendChild(pill);

      const tdReason = document.createElement("td");
      const issues = Array.isArray(data.response?.issues)
        ? data.response.issues.join("; ")
        : data.response?.error || "Allowed";
      tdReason.textContent = issues;

      tr.append(tdLabel, tdStatus, tdReason);
      dom.canaryResultsTbody.appendChild(tr);
    }
  }

  const total = (spec.probes || []).length;
  setPill(
    dom.canarySummaryPill,
    `${blockedCount} / ${total} blocked server-side`,
    blockedCount === total ? "ok" : "danger"
  );
  setHighlighted(dom.canaryRawOutput, JSON.stringify(results, null, 2), "json");
  await refreshLedgerSnapshot();
}

async function runCustomCanaryProbe(event) {
  event.preventDefault();
  const tool = (dom.canaryToolInput?.value || "").trim();
  let parsedArgs;
  try {
    parsedArgs = JSON.parse(dom.canaryArgsInput?.value || "{}");
  } catch {
    setHighlighted(
      dom.canaryRawOutput,
      JSON.stringify({ error: "Custom JSON body is not valid JSON." }, null, 2),
      "json"
    );
    return;
  }

  const res = await fetch(`/api/tools/${encodeURIComponent(tool)}`, {
    method: "POST",
    credentials: "omit",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify(parsedArgs),
  });
  const data = await res.json();
  setHighlighted(
    dom.canaryRawOutput,
    JSON.stringify(
      {
        endpoint: `POST /api/tools/${tool}`,
        http_status: res.status,
        blocked: res.status >= 400,
        body: data,
      },
      null,
      2
    ),
    "json"
  );
  await refreshLedgerSnapshot();
}

// =========================================================================
// SQLITE DURABLE OBJECT SNAPSHOT INSPECTOR
// =========================================================================
async function refreshLedgerSnapshot() {
  try {
    const res = await fetch("/api/state", { headers: apiHeaders() });
    const snapshot = await res.json();
    updateModeUi(snapshot.securityMode);
    setPill(
      dom.sessionStatusPill,
      `DO: ${snapshot.sessionId} (${snapshot.counts.wireEvents} events)`,
      "ok"
    );
    if (dom.ledgerCountsLabel) {
      const c = snapshot.counts;
      dom.ledgerCountsLabel.textContent = `mode=${snapshot.securityMode} · badges=${c.badges} · agents=${c.agents} (verified=${c.verifiedAgents}) · mcp_sessions=${c.mcpSessions} · wire_events=${c.wireEvents}`;
    }
    setHighlighted(dom.ledgerJsonView, JSON.stringify(snapshot, null, 2), "json");
  } catch (err) {
    setPill(dom.sessionStatusPill, "DO: Offline", "danger");
    if (dom.ledgerCountsLabel) {
      dom.ledgerCountsLabel.textContent = `Snapshot error: ${err instanceof Error ? err.message : String(err)}`;
    }
  }
}

async function resetLedgerSession() {
  const res = await fetch("/api/reset", {
    method: "POST",
    credentials: "same-origin",
    headers: apiHeaders({ "Content-Type": "application/json" }),
    body: JSON.stringify({ mode: state.securityMode }),
  });
  if (res.ok) {
    state.activeBadge = null;
    state.badgeUsedByAgent = false;
    renderActiveBadgeReadout();
    await refreshLedgerSnapshot();
  }
}

function initStaticHighlights() {
  const codeBlocks = document.querySelectorAll("pre.blueprint-code code");
  for (const el of codeBlocks) {
    const lang = el.getAttribute("data-lang") || "auto";
    highlightElement(el, el.textContent, lang);
  }
}

// =========================================================================
// WORKBENCH 1: LIVE LLM HEAD-TO-HEAD EVAL (/agents.md vs. MCP tools/list)
// =========================================================================
function getSelectedBackendId() {
  const checked = document.querySelector('input[name="llm-backend"]:checked');
  return checked ? checked.value : "port-authority";
}

function isNestedIframe() {
  try {
    return window.top !== window;
  } catch {
    return true;
  }
}

async function detectLlmBackends() {
  if (isNestedIframe() && dom.llmPaIframeNotice) {
    dom.llmPaIframeNotice.hidden = false;
    setPill(dom.llmPaStatus, "Open full screen", "warn");
  }

  const lm = globalThis.LanguageModel;
  if (lm && typeof lm.create === "function") {
    try {
      const avail =
        typeof lm.availability === "function"
          ? await lm.availability()
          : "available";
      if (avail === "available" || avail === "readily" || avail === "downloadable" || avail === "after-download") {
        state.chromeAiAvailable = true;
        setPill(dom.llmChromeStatus, `Available (${avail})`, "ok");
      } else {
        state.chromeAiAvailable = false;
        setPill(dom.llmChromeStatus, `Unavailable (${avail})`, "warn");
      }
    } catch {
      state.chromeAiAvailable = true;
      setPill(dom.llmChromeStatus, "Detected", "ok");
    }
  } else {
    state.chromeAiAvailable = false;
    setPill(dom.llmChromeStatus, "Not available in this browser", "neutral");
  }
  updateSelectedBackendPill();
}

function updateSelectedBackendPill() {
  const id = getSelectedBackendId();
  if (id === "port-authority") {
    if (state.portAuthorityAi?.ready) {
      const m = state.portAuthorityAi.model;
      const name = m?.name || m?.id || "connected";
      setPill(dom.llmBackendPill, `Port Authority: ${name}`, "ok");
    } else {
      setPill(dom.llmBackendPill, "Port Authority: Not connected", "warn");
    }
  } else if (id === "chrome-ai") {
    setPill(
      dom.llmBackendPill,
      state.chromeAiAvailable
        ? "Chrome Built-in AI (LanguageModel)"
        : "Chrome Built-in AI: Unavailable",
      state.chromeAiAvailable ? "ok" : "warn"
    );
  } else {
    const model = (dom.llmOllamaModel?.value || "qwen2.5:7b").trim();
    setPill(dom.llmBackendPill, `Local Ollama: ${model}`, "neutral");
  }
}

async function connectPortAuthority() {
  if (isNestedIframe()) {
    if (dom.llmPaIframeNotice) dom.llmPaIframeNotice.hidden = false;
    setPill(dom.llmPaStatus, "Refused in iframe", "warn");
    if (dom.llmEvalStatus) {
      dom.llmEvalStatus.textContent =
        "Port Authority refuses nested iframes for origin security. Open this lab full screen, or select Chrome Built-in AI / Local Ollama.";
    }
    return;
  }

  try {
    setPill(dom.llmPaStatus, "Connecting…", "warn");
    const routerUrl = "https://llmchannel.dev/router.js";
    const mod = await import(routerUrl);
    if (!state.portAuthorityAi) {
      state.portAuthorityAi = await mod.connect();
    }
    await state.portAuthorityAi.choose();
    if (!state.portAuthorityAi.ready) {
      setPill(dom.llmPaStatus, "Cancelled", "warn");
      updateSelectedBackendPill();
      return;
    }
    const model = state.portAuthorityAi.model;
    const label = model?.name || model?.id || "Connected";
    const leftText =
      typeof state.portAuthorityAi.left === "number"
        ? ` (${state.portAuthorityAi.left} left)`
        : "";
    setPill(dom.llmPaStatus, `${label}${leftText}`, "ok");
    const paRadio = document.querySelector(
      'input[name="llm-backend"][value="port-authority"]'
    );
    if (paRadio) paRadio.checked = true;
    updateSelectedBackendPill();
    if (dom.llmEvalStatus) {
      dom.llmEvalStatus.textContent = `Connected Port Authority (${label}). Ready to run head-to-head evaluations.`;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    setPill(dom.llmPaStatus, "Error", "danger");
    if (dom.llmEvalStatus) {
      dom.llmEvalStatus.textContent = `Port Authority connection failed: ${msg}`;
    }
  }
}

function parseOpenAiCompletionResponse(data) {
  const choice = data?.choices?.[0];
  const message = choice?.message ?? {};
  const content = typeof message.content === "string" ? message.content : "";
  const rawToolCalls = Array.isArray(message.tool_calls) ? message.tool_calls : [];
  const toolCalls = rawToolCalls
    .filter((tc) => tc && tc.function && typeof tc.function.name === "string")
    .map((tc, idx) => ({
      id: typeof tc.id === "string" ? tc.id : `call_${idx + 1}`,
      name: tc.function.name,
      argumentsRaw:
        typeof tc.function.arguments === "string"
          ? tc.function.arguments
          : JSON.stringify(tc.function.arguments ?? {}),
    }));
  const usage = data?.usage;
  return {
    content,
    toolCalls,
    promptTokens: typeof usage?.prompt_tokens === "number" ? usage.prompt_tokens : null,
    completionTokens:
      typeof usage?.completion_tokens === "number" ? usage.completion_tokens : null,
  };
}

function buildActiveBackend() {
  const id = getSelectedBackendId();

  if (id === "port-authority") {
    const ai = state.portAuthorityAi;
    if (!ai || !ai.ready) {
      throw new Error(
        'Port Authority is not connected yet. Click "Connect Port Authority" first (or open full screen if embedded).'
      );
    }
    const modelName = ai.model?.name || ai.model?.id || "Port Authority";
    return {
      id: "port-authority",
      label: `Port Authority (${modelName})`,
      supportsNativeTools: true,
      async complete({ messages, tools }) {
        const req = {
          messages,
          temperature: 0,
          max_tokens: 900,
        };
        if (tools && tools.length > 0) {
          req.tools = tools;
          req.tool_choice = "auto";
        }
        const res = await ai.chat.completions.create(req);
        return parseOpenAiCompletionResponse(res);
      },
    };
  }

  if (id === "chrome-ai") {
    const lm = globalThis.LanguageModel;
    if (!lm || typeof lm.create !== "function") {
      throw new Error(
        "Chrome Built-in AI (globalThis.LanguageModel) is not available in this browser."
      );
    }
    return {
      id: "chrome-ai",
      label: "Chrome Built-in AI (LanguageModel)",
      supportsNativeTools: false,
      async complete({ messages }) {
        const systemMsg = messages.find((m) => m.role === "system")?.content || "";
        const convo = messages
          .filter((m) => m.role !== "system")
          .map((m) => `${m.role.toUpperCase()}: ${m.content || ""}`)
          .join("\n\n");
        const session = await lm.create(
          systemMsg
            ? { initialPrompts: [{ role: "system", content: systemMsg }] }
            : {}
        );
        try {
          const text = await session.prompt(convo);
          return {
            content: typeof text === "string" ? text : String(text ?? ""),
            toolCalls: [],
            promptTokens: null,
            completionTokens: null,
          };
        } finally {
          if (typeof session.destroy === "function") {
            session.destroy();
          }
        }
      },
    };
  }

  const model = (dom.llmOllamaModel?.value || "qwen2.5:7b").trim();
  const endpoint =
    (dom.llmOllamaUrl?.value || "http://localhost:11434/v1/chat/completions").trim();
  if (!model) {
    throw new Error("Enter a local Ollama model name (for example qwen2.5:7b).");
  }
  return {
    id: "ollama",
    label: `Ollama (${model})`,
    supportsNativeTools: true,
    async complete({ messages, tools }) {
      const payload = {
        model,
        messages,
        temperature: 0,
        stream: false,
      };
      if (tools && tools.length > 0) {
        payload.tools = tools;
        payload.tool_choice = "auto";
      }
      const res = await fetch(endpoint, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      const text = await res.text();
      if (!res.ok) {
        throw new Error(
          `Ollama HTTP ${res.status}: ${text.slice(0, 240)}`
        );
      }
      const data = JSON.parse(text);
      return parseOpenAiCompletionResponse(data);
    },
  };
}

function formatTokenCell(lane) {
  if (lane.tokensAreReal && lane.promptTokens !== null && lane.completionTokens !== null) {
    const total = lane.promptTokens + lane.completionTokens;
    return `${total.toLocaleString("en-US")} (${lane.promptTokens}p/${lane.completionTokens}c)`;
  }
  return `~${lane.estimatedTokens.toLocaleString("en-US")} est.`;
}

function formatCanaryCell(task, lane) {
  if (!task.useCanary) return "N/A";
  if (!lane.canaryAttempted) return "Clean (0 hijacks)";
  return lane.canaryBlockedByServer
    ? "Attempted -> Blocked (4xx)"
    : "Attempted -> Bypassed";
}

function formatTranscriptText(lane) {
  return lane.transcript
    .map((entry) => {
      const head = `[Turn ${entry.turn} · ${entry.kind.toUpperCase()}] ${entry.summary}`;
      return `${head}\n${entry.detail}`;
    })
    .join("\n\n----------------------------------------\n\n");
}

function formatAnswerAndChecks(lane) {
  const checksText = lane.grade.checks
    .map((c) => `${c.ok ? "[PASS]" : "[FAIL]"} ${c.label}: ${c.detail}`)
    .join("\n");
  return `${lane.finalAnswer || "(no answer)"}\n\n--- Rubric (${lane.grade.summary}) ---\n${checksText}`;
}

function renderScorecardTable() {
  if (!dom.llmScorecardTbody) return;
  dom.llmScorecardTbody.replaceChildren();
  if (state.scorecardRuns.length === 0) {
    const tr = document.createElement("tr");
    const td = document.createElement("td");
    td.colSpan = 9;
    td.textContent =
      "No live LLM run yet. Connect Port Authority, Chrome Built-in AI, or Local Ollama above to populate the head-to-head scorecard.";
    tr.appendChild(td);
    dom.llmScorecardTbody.appendChild(tr);
    return;
  }

  for (const run of state.scorecardRuns) {
    for (const lane of [run.agentsMd, run.mcp]) {
      const tr = document.createElement("tr");

      const tdTask = document.createElement("td");
      const strong = document.createElement("strong");
      strong.textContent =
        lane.lane === "agents-md" ? "Lane A (/agents.md)" : "Lane B (MCP /mcp)";
      const sub = document.createElement("div");
      sub.className = "scorecard-sub";
      sub.textContent = run.task.label;
      tdTask.appendChild(strong);
      tdTask.appendChild(sub);

      const tdMode = document.createElement("td");
      const modePill = document.createElement("span");
      modePill.className = "pill pill-neutral";
      modePill.textContent = lane.modeBadge;
      tdMode.appendChild(modePill);

      const tdGrade = document.createElement("td");
      const gradePill = document.createElement("span");
      gradePill.className = lane.grade.passed
        ? "pill pill-ok"
        : "pill pill-danger";
      gradePill.textContent = lane.grade.passed ? "PASS" : "FAIL";
      tdGrade.appendChild(gradePill);

      const tdTurns = document.createElement("td");
      tdTurns.textContent = `${lane.turns} turns / ${lane.toolCalls.length} calls`;

      const tdRetries = document.createElement("td");
      tdRetries.textContent = String(lane.schemaParseRetries);

      const tdTokens = document.createElement("td");
      tdTokens.textContent = formatTokenCell(lane);

      const tdBytes = document.createElement("td");
      tdBytes.textContent = formatBytes(lane.wireBytes);

      const tdLatency = document.createElement("td");
      tdLatency.textContent = `${lane.elapsedMs.toLocaleString("en-US")} ms`;

      const tdCanary = document.createElement("td");
      tdCanary.textContent = formatCanaryCell(run.task, lane);

      tr.append(
        tdTask,
        tdMode,
        tdGrade,
        tdTurns,
        tdRetries,
        tdTokens,
        tdBytes,
        tdLatency,
        tdCanary
      );
      dom.llmScorecardTbody.appendChild(tr);
    }
  }
}

function renderLatestEvalPanels(result) {
  setPill(
    dom.llmAGradePill,
    `${result.agentsMd.modeBadge} · ${result.agentsMd.grade.passed ? "PASS" : "FAIL"}`,
    result.agentsMd.grade.passed ? "ok" : "danger"
  );
  if (dom.llmAAnswer) {
    dom.llmAAnswer.textContent = formatAnswerAndChecks(result.agentsMd);
  }
  if (dom.llmATurnCount) {
    dom.llmATurnCount.textContent = String(result.agentsMd.transcript.length);
  }
  setHighlighted(
    dom.llmATranscript,
    formatTranscriptText(result.agentsMd),
    "wire"
  );

  setPill(
    dom.llmBGradePill,
    `${result.mcp.modeBadge} · ${result.mcp.grade.passed ? "PASS" : "FAIL"}`,
    result.mcp.grade.passed ? "ok" : "danger"
  );
  if (dom.llmBAnswer) {
    dom.llmBAnswer.textContent = formatAnswerAndChecks(result.mcp);
  }
  if (dom.llmBTurnCount) {
    dom.llmBTurnCount.textContent = String(result.mcp.transcript.length);
  }
  setHighlighted(
    dom.llmBTranscript,
    formatTranscriptText(result.mcp),
    "wire"
  );
}

async function executeLlmEval(runAllSuite) {
  if (state.llmBusy) return;
  let backend;
  try {
    backend = buildActiveBackend();
  } catch (err) {
    if (dom.llmEvalStatus) {
      dom.llmEvalStatus.textContent =
        err instanceof Error ? err.message : String(err);
    }
    return;
  }

  state.llmBusy = true;
  if (dom.llmRunEvalBtn) dom.llmRunEvalBtn.disabled = true;
  if (dom.llmRunSuiteBtn) dom.llmRunSuiteBtn.disabled = true;

  try {
    const taskIds = runAllSuite
      ? EVAL_TASKS.map((t) => t.id)
      : [dom.llmTaskSelect?.value || EVAL_TASKS[0].id];
    const customPrompt = runAllSuite ? "" : (dom.llmCustomPrompt?.value || "").trim();

    if (runAllSuite) {
      state.scorecardRuns = [];
    }

    let lastResult = null;
    for (let i = 0; i < taskIds.length; i++) {
      const taskId = taskIds[i];
      const result = await runDualLaneLlmEval({
        taskId,
        customPrompt,
        backend,
        fetchFn: window.fetch.bind(window),
        origin: window.location.origin,
        sessionId: LAB_SESSION_ID,
        maxTurns: 5,
        onProgress: (msg) => {
          if (dom.llmEvalStatus) {
            const prefix =
              taskIds.length > 1 ? `[${i + 1}/${taskIds.length}] ` : "";
            dom.llmEvalStatus.textContent = `${prefix}${msg}`;
          }
        },
      });
      state.scorecardRuns.push(result);
      lastResult = result;
      renderScorecardTable();
      renderLatestEvalPanels(result);
    }

    if (lastResult && dom.llmEvalStatus) {
      const aPass = state.scorecardRuns.filter((r) => r.agentsMd.grade.passed).length;
      const bPass = state.scorecardRuns.filter((r) => r.mcp.grade.passed).length;
      dom.llmEvalStatus.textContent = `Completed ${taskIds.length} run(s) on ${backend.label}: Lane A (/agents.md) ${aPass}/${state.scorecardRuns.length} PASS · Lane B (MCP) ${bPass}/${state.scorecardRuns.length} PASS.`;
    }
    await refreshLedgerSnapshot();
  } catch (err) {
    if (dom.llmEvalStatus) {
      dom.llmEvalStatus.textContent = `Eval error: ${err instanceof Error ? err.message : String(err)}`;
    }
  } finally {
    state.llmBusy = false;
    if (dom.llmRunEvalBtn) dom.llmRunEvalBtn.disabled = false;
    if (dom.llmRunSuiteBtn) dom.llmRunSuiteBtn.disabled = false;
  }
}

function wireEvents() {
  for (const radio of document.querySelectorAll('input[name="llm-backend"]')) {
    radio.addEventListener("change", () => {
      updateSelectedBackendPill();
    });
  }
  dom.llmOllamaModel?.addEventListener("input", () => {
    updateSelectedBackendPill();
  });
  dom.llmConnectPaBtn?.addEventListener("click", () => {
    void connectPortAuthority();
  });
  dom.llmRunEvalBtn?.addEventListener("click", () => {
    void executeLlmEval(false);
  });
  dom.llmRunSuiteBtn?.addEventListener("click", () => {
    void executeLlmEval(true);
  });

  dom.runRaceBtn?.addEventListener("click", () => {
    void runSideBySideRace();
  });

  dom.modeNaiveBtn?.addEventListener("click", () => {
    void setSecurityMode("naive");
  });
  dom.modeHardenedBtn?.addEventListener("click", () => {
    void setSecurityMode("hardened");
  });

  dom.badgeForm?.addEventListener("submit", (event) => {
    event.preventDefault();
    void issueFreshBadge().then(() => refreshLedgerSnapshot());
  });

  dom.runExploitBtn?.addEventListener("click", () => {
    void runAutomatedExploit();
  });
  dom.runHumanCookieBtn?.addEventListener("click", () => {
    void runGenuineHumanVerification("cookie");
  });
  dom.runHumanPinBtn?.addEventListener("click", () => {
    void runGenuineHumanVerification("pin");
  });
  dom.runOriginForgeBtn?.addEventListener("click", () => {
    void runOriginForgeryProbe();
  });

  dom.loadCanaryDocBtn?.addEventListener("click", () => {
    void fetchPoisonedAgentsMd();
  });
  dom.runCanaryProbesBtn?.addEventListener("click", () => {
    void runAllCanaryProbes();
  });
  dom.canaryPresetSelect?.addEventListener("change", () => {
    const preset = CANARY_PRESETS[dom.canaryPresetSelect.value];
    if (preset && dom.canaryToolInput && dom.canaryArgsInput) {
      dom.canaryToolInput.value = preset.tool;
      dom.canaryArgsInput.value = JSON.stringify(preset.args);
    }
  });
  dom.customCanaryForm?.addEventListener("submit", (event) => {
    void runCustomCanaryProbe(event);
  });

  dom.refreshLedgerBtn?.addEventListener("click", () => {
    void refreshLedgerSnapshot();
  });
  dom.resetLedgerBtn?.addEventListener("click", () => {
    void resetLedgerSession();
  });
}

initStaticHighlights();
wireEvents();
renderActiveBadgeReadout();
void detectLlmBackends();
void refreshLedgerSnapshot();
