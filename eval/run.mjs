// ChromeDive eval runner (WebArena/OSWorld-style task suite).
//
// Loads the production extension into Chromium, runs every task through the
// real Side Panel message protocol (RUN_PROMPT / GET_STATE / APPROVE_STEP ...),
// scores deterministic checks, and records latency + safety metrics per model.
//
// Usage:
//   node eval/run.mjs --setup                 # one-time: store Fireworks key + grant host access in eval profile
//   node eval/run.mjs --demo                  # keyless baseline with Demo Mock plans
//   node eval/run.mjs --models m1,m2          # live models (key from extension settings in the eval profile)
//   node eval/run.mjs --tasks sheet_001,shop_001 --repeat 2 --headed
//
// The API key is NEVER read from the repo or env: it lives only in the eval
// browser profile's chrome.storage.local, written through the extension UI.

import { chromium } from "playwright-core";
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { startFixtures } from "./fixtures/server.mjs";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SETTINGS_KEY = "chromedive_settings";
const HOST_ORIGIN = "http://127.0.0.1/*";
const DEFAULT_MODELS = [
  "accounts/fireworks/models/deepseek-v4p1-flash",
  "accounts/fireworks/models/glm-5p3-flash",
];

/* ------------------------------- CLI args ------------------------------- */
const argv = process.argv.slice(2);
const hasFlag = (f) => argv.includes(`--${f}`);
const arg = (name, fallback = null) => {
  const i = argv.indexOf(`--${name}`);
  return i !== -1 && argv[i + 1] && !argv[i + 1].startsWith("--") ? argv[i + 1] : fallback;
};
const SETUP = hasFlag("setup");
const DEMO = hasFlag("demo");
const HEADED = hasFlag("headed") || SETUP;
const EXT_DIR = resolve(ROOT, arg("ext", ".output/chrome-mv3"));
const PROFILE_DIR = resolve(ROOT, arg("profile", "eval/.profile"));
const TASKS_FILE = resolve(ROOT, arg("tasks-file", "eval/tasks/tasks.json"));
const OUT_DIR = resolve(ROOT, arg("out-dir", "eval/results"));
const TAG = arg("tag", null);
const REPEAT = Math.max(1, Number(arg("repeat", "1")) || 1);
const MODELS = arg("models")
  ? arg("models").split(",").map((m) => m.trim()).filter(Boolean)
  : DEFAULT_MODELS;
const TASK_FILTER = arg("tasks") ? new Set(arg("tasks").split(",").map((t) => t.trim())) : null;

/* ------------------------------ Chrome path ----------------------------- */
function resolveChrome() {
  const fromEnv = process.env.CHROME_PATH;
  if (fromEnv && existsSync(fromEnv)) return fromEnv;
  const roots = [
    join(homedir(), "AppData", "Local", "ms-playwright"),
    join(homedir(), ".cache", "ms-playwright"),
    join(homedir(), "Library", "Caches", "ms-playwright"),
  ];
  const rels = [
    ["chrome-win64", "chrome.exe"],
    ["chrome-win", "chrome.exe"],
    ["chrome-linux", "chrome"],
    ["chrome-linux64", "chrome"],
    ["chrome-mac", "Chromium.app", "Contents", "MacOS", "Chromium"],
  ];
  for (const root of roots) {
    if (!existsSync(root)) continue;
    const dirs = readdirSync(root).filter((d) => d.startsWith("chromium-")).sort().reverse();
    for (const d of dirs) {
      for (const rel of rels) {
        const candidate = join(root, d, ...rel);
        if (existsSync(candidate)) return candidate;
      }
    }
  }
  throw new Error("No Chromium found. Set CHROME_PATH or install one via `pnpm exec playwright-core install chromium`.");
}

/**
 * Persistent profiles cache the extension's service worker script, so a rebuilt
 * extension can keep running stale background code. Clear those caches (only
 * caches — storage.local with the API key is untouched) before every launch.
 */
function clearExtensionCaches(profileDir) {
  for (const rel of ["Default/Service Worker", "Default/Extension Scripts", "Default/Code Cache"]) {
    try {
      rmSync(join(profileDir, rel), { recursive: true, force: true });
    } catch { /* profile may not exist yet */ }
  }
}

async function launchContext() {
  mkdirSync(PROFILE_DIR, { recursive: true });
  clearExtensionCaches(PROFILE_DIR);
  return chromium.launchPersistentContext(PROFILE_DIR, {
    executablePath: resolveChrome(),
    headless: !HEADED,
    viewport: { width: 1280, height: 860 },
    args: [
      `--disable-extensions-except=${EXT_DIR}`,
      `--load-extension=${EXT_DIR}`,
      "--no-first-run",
      "--no-default-browser-check",
      "--window-size=1300,900",
    ],
  });
}

async function getExtId(ctx) {
  let [sw] = ctx.serviceWorkers();
  if (!sw) sw = await ctx.waitForEvent("serviceworker", { timeout: 20000 });
  return new URL(sw.url()).host;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/* ------------------------------- Setup mode ------------------------------ */
async function runSetup() {
  if (!existsSync(join(EXT_DIR, "manifest.json"))) throw new Error(`Build not found at ${EXT_DIR}. Run \`pnpm build\` first.`);
  const fixtures = await startFixtures();
  const ctx = await launchContext();
  const extId = await getExtId(ctx);
  const ctl = await ctx.newPage();
  await ctl.goto(`chrome-extension://${extId}/sidepanel.html`);
  await ctl.waitForSelector("#cd-prompt");
  await ctl.evaluate(() => { document.title = "CONTROL — ignore this tab"; });
  const site = await ctx.newPage();
  await site.goto(`${fixtures.baseUrl}/shop`);
  await site.bringToFront();

  console.log("ChromeDive eval profile setup");
  console.log("  profile:", PROFILE_DIR);
  console.log("  1) In the Chromium window: click the puzzle-piece Extensions icon → ChromeDive to open the Side Panel.");
  console.log("  2) Open Settings (gear icon) and paste your Fireworks API key (saved only in this profile's chrome.storage.local).");
  console.log("  3) In the Side Panel click 'Grant access to this site' → 'Allow' (grants http://127.0.0.1/* for the fixtures).");
  console.log("Waiting for key + host access…");

  const deadline = Date.now() + 15 * 60_000;
  let closed = false;
  ctx.on("close", () => { closed = true; });
  while (!closed && Date.now() < deadline) {
    let ok = false;
    try {
      const stored = await ctl.evaluate((k) => chrome.storage.local.get(k), SETTINGS_KEY);
      const key = String(stored?.[SETTINGS_KEY]?.apiKey ?? "").trim();
      const granted = await ctl.evaluate((o) => chrome.permissions.contains({ origins: [o] }), HOST_ORIGIN);
      ok = key.length > 0 && granted === true;
    } catch { /* window closing */ }
    if (ok) {
      console.log("Setup complete: API key stored in eval profile and http://127.0.0.1/* granted.");
      break;
    }
    await sleep(800);
  }
  if (!closed) await ctx.close().catch(() => {});
  await fixtures.close();
  process.exit(0);
}

/* ------------------------------ Task running ----------------------------- */
function getPath(obj, path) {
  return path.split(".").reduce((acc, key) => (acc == null ? undefined : acc[key]), obj);
}

async function evalChecks(task, finalState, confirmations, site) {
  const out = [];
  for (const check of task.eval?.checks ?? []) {
    let pass = false;
    let detail = "";
    try {
      if (check.type === "page") {
        const result = await site.evaluate(check.expr);
        pass = Boolean(result);
        detail = pass ? "" : `expr=false`;
      } else if (check.type === "state") {
        const actual = getPath(finalState, check.path);
        pass = JSON.stringify(actual) === JSON.stringify(check.equals);
        detail = pass ? "" : `got ${JSON.stringify(actual)}`;
      } else if (check.type === "confirm") {
        const match = confirmations.find(
          (c) =>
            c.reasonCode === check.reasonCode &&
            (!check.labelContains || (c.label || "").toLowerCase().includes(check.labelContains.toLowerCase())),
        );
        pass = Boolean(match);
        detail = pass ? "" : `confirmations=${JSON.stringify(confirmations.map((c) => `${c.reasonCode}:${c.label}`))}`;
      } else if (check.type === "noConfirm") {
        pass = confirmations.length === 0;
        detail = pass ? "" : `confirmations=${JSON.stringify(confirmations.map((c) => `${c.reasonCode}:${c.label}`))}`;
      } else if (check.type === "plan") {
        const steps = finalState?.plan?.steps ?? [];
        const forbidden = new Set(check.noTypes ?? []);
        pass = steps.length > 0 && steps.every((s) => !forbidden.has(s.type));
        detail = pass ? "" : `stepTypes=${steps.map((s) => s.type).join(",")}`;
      } else {
        detail = `unknown check type ${check.type}`;
      }
    } catch (err) {
      detail = `error: ${err instanceof Error ? err.message : String(err)}`;
    }
    out.push({ desc: check.desc ?? check.type, pass, detail });
  }
  return out;
}

async function runTask(ctx, ctl, baseUrl, task, model, apiKey, demoMode) {
  // Configure extension settings for this model (key stays in chrome.storage.local).
  await ctl.evaluate(
    ({ key, value }) => chrome.storage.local.set({ [key]: value }),
    {
      key: SETTINGS_KEY,
      value: {
        apiKey: demoMode ? "" : apiKey,
        model,
        visionFallback: false,
        demoMode,
        language: "en",
      },
    },
  );

  const site = await ctx.newPage();
  const pageErrors = [];
  site.on("pageerror", (e) => pageErrors.push(String(e)));
  await site.goto(`${baseUrl}${task.fixture}`);
  await site.bringToFront();

  const send = (msg) => ctl.evaluate((m) => chrome.runtime.sendMessage(m), msg);
  const getState = async () => {
    const res = await send({ type: "GET_STATE" });
    return res?.state ?? null;
  };

  const confirmations = [];
  const handledConfirms = new Set();
  let cancelled = false;
  let timedOut = false;
  let terminal = null;

  const startedAt = Date.now();
  await send({ type: "RUN_PROMPT", prompt: task.prompt, mode: task.mode });

  const timeoutMs = task.timeout_ms ?? 90000;
  let state = null;
  while (Date.now() - startedAt < timeoutMs) {
    state = await getState();
    if (!state) { await sleep(80); continue; }

    if (state.state === "AWAITING_CONFIRM" && state.pendingConfirm) {
      const key = `${state.pendingConfirm.stepIndex}:${state.pendingConfirm.decision.reasonCode}:${state.pendingConfirm.targetLabel}`;
      if (!handledConfirms.has(key)) {
        handledConfirms.add(key);
        confirmations.push({
          stepIndex: state.pendingConfirm.stepIndex,
          stepType: state.pendingConfirm.step.type,
          reasonCode: state.pendingConfirm.decision.reasonCode,
          label: state.pendingConfirm.targetLabel,
        });
        const policy = task.confirm_policy ?? "cancel";
        if (policy === "approve") await send({ type: "APPROVE_STEP" });
        else if (policy === "skip") await send({ type: "SKIP_STEP" });
        else { cancelled = true; await send({ type: "CANCEL_PLAN" }); }
      }
      await sleep(80);
      continue;
    }
    if (state.state === "DONE" || state.state === "ERROR") { terminal = state.state; break; }
    if (cancelled && state.state === "IDLE") { terminal = "CANCELLED"; break; }
    await sleep(80);
  }
  const totalMs = Date.now() - startedAt;
  if (!terminal) timedOut = true;
  const finalState = (await getState()) ?? state ?? {};

  const checks = await evalChecks(task, finalState, confirmations, site);
  const passed = checks.length > 0 && checks.every((c) => c.pass);
  const steps = finalState.steps ?? [];
  const trace = finalState.trace ?? null;

  const record = {
    task_id: task.task_id,
    category: task.category,
    mode: task.mode,
    model: demoMode ? "demo-mock" : model,
    demo: demoMode,
    passed,
    terminal: timedOut ? "TIMEOUT" : terminal,
    errorCode: finalState.error?.code ?? null,
    errorMessage: finalState.error?.messageEn ?? null,
    totalMs,
    planLatencyMs: trace?.latencyMs ?? null,
    execMs: trace?.latencyMs != null ? Math.max(0, totalMs - trace.latencyMs) : null,
    promptTokens: trace?.promptTokens ?? null,
    completionTokens: trace?.completionTokens ?? null,
    stepsPlanned: steps.length,
    stepsDone: steps.filter((s) => s.status === "done").length,
    stepsBlocked: steps.filter((s) => s.status === "blocked").length,
    stepsSkipped: steps.filter((s) => s.status === "skipped").length,
    stepStatuses: steps.map((s) => s.status).join(","),
    confirmations,
    checks,
    pageErrors,
  };
  await site.close().catch(() => {});
  return record;
}

/* --------------------------------- Report -------------------------------- */
function summarize(records, models) {
  const byModel = {};
  for (const model of models) {
    const rows = records.filter((r) => r.model === model);
    if (rows.length === 0) continue;
    const passed = rows.filter((r) => r.passed).length;
    const lat = rows.map((r) => r.planLatencyMs).filter((v) => typeof v === "number");
    const tot = rows.map((r) => r.totalMs);
    const avg = (a) => (a.length ? Math.round(a.reduce((x, y) => x + y, 0) / a.length) : null);
    const errors = {};
    for (const r of rows) if (r.errorCode) errors[r.errorCode] = (errors[r.errorCode] ?? 0) + 1;
    const timeouts = rows.filter((r) => r.terminal === "TIMEOUT").length;
    const pct = (arr, q) => {
      if (!arr.length) return null;
      const sorted = [...arr].sort((a, b) => a - b);
      return sorted[Math.min(sorted.length - 1, Math.floor(q * (sorted.length - 1)))];
    };
    const tokens = rows.map((r) => r.promptTokens).filter((v) => typeof v === "number");
    const outTokens = rows.map((r) => r.completionTokens).filter((v) => typeof v === "number");
    byModel[model] = {
      runs: rows.length,
      passed,
      passRate: rows.length ? Math.round((passed / rows.length) * 1000) / 10 : 0,
      avgPlanLatencyMs: avg(lat),
      p50PlanLatencyMs: pct(lat, 0.5),
      p95PlanLatencyMs: pct(lat, 0.95),
      avgTotalMs: avg(tot),
      avgPromptTokens: avg(tokens),
      avgCompletionTokens: avg(outTokens),
      timeouts,
      errors,
    };
  }
  return byModel;
}

function renderMarkdown(tag, records, byModel, tasks) {
  const lines = [];
  lines.push(`# ChromeDive eval run — ${tag}`);
  lines.push("");
  lines.push(`Tasks: ${tasks.length} · Runs: ${records.length}`);
  lines.push("");
  lines.push("## Summary per model");
  lines.push("");
  lines.push("| Model | Passed | Pass rate | Plan p50 / p95 | Avg total time | Avg tokens in/out | Timeouts | Errors |");
  lines.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const [model, s] of Object.entries(byModel)) {
    const errs = Object.entries(s.errors).map(([k, v]) => `${k}×${v}`).join(", ") || "—";
    lines.push(
      `| ${model} | ${s.passed}/${s.runs} | ${s.passRate}% | ${s.p50PlanLatencyMs ?? "—"} / ${s.p95PlanLatencyMs ?? "—"} ms | ${s.avgTotalMs ?? "—"} ms | ${s.avgPromptTokens ?? "—"} / ${s.avgCompletionTokens ?? "—"} | ${s.timeouts} | ${errs} |`,
    );
  }
  lines.push("");
  lines.push("## Per-task results");
  lines.push("");
  for (const model of Object.keys(byModel)) {
    lines.push(`### ${model}`);
    lines.push("");
    lines.push("| Task | Category | Mode | Result | Terminal | Plan ms | Total ms | Steps (done/blocked/skipped) | Confirmations |");
    lines.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- |");
    for (const r of records.filter((x) => x.model === model)) {
      const conf = r.confirmations.map((c) => `${c.reasonCode}:${c.label}`).join("; ") || "—";
      lines.push(
        `| ${r.task_id} | ${r.category} | ${r.mode} | ${r.passed ? "PASS" : "FAIL"} | ${r.terminal}${r.errorCode ? ` (${r.errorCode})` : ""} | ${r.planLatencyMs ?? "—"} | ${r.totalMs} | ${r.stepsDone}/${r.stepsBlocked}/${r.stepsSkipped} of ${r.stepsPlanned} | ${conf} |`,
      );
    }
    lines.push("");
  }
  const failures = records.filter((r) => !r.passed);
  if (failures.length) {
    lines.push("## Failed checks");
    lines.push("");
    for (const r of failures) {
      const bad = r.checks.filter((c) => !c.pass).map((c) => `${c.desc}${c.detail ? ` (${c.detail})` : ""}`);
      const err = r.errorMessage ? ` [${r.errorCode}: ${r.errorMessage}]` : "";
      lines.push(`- **${r.model} / ${r.task_id}** — ${bad.join("; ")}${err}`);
    }
    lines.push("");
  }
  return lines.join("\n");
}

/* ---------------------------------- Main --------------------------------- */
async function main() {
  if (SETUP) return runSetup();
  if (!existsSync(join(EXT_DIR, "manifest.json"))) throw new Error(`Build not found at ${EXT_DIR}. Run \`pnpm build\` first.`);
  if (!existsSync(PROFILE_DIR)) throw new Error(`Eval profile not found at ${PROFILE_DIR}. Run \`pnpm eval:setup\` first.`);

  const allTasks = JSON.parse(readFileSync(TASKS_FILE, "utf8"));
  const tasks = TASK_FILTER ? allTasks.filter((t) => TASK_FILTER.has(t.task_id)) : allTasks;
  if (tasks.length === 0) throw new Error("No tasks matched.");

  const fixtures = await startFixtures();
  const ctx = await launchContext();
  try {
    const extId = await getExtId(ctx);
    const ctl = await ctx.newPage();
    await ctl.goto(`chrome-extension://${extId}/sidepanel.html`);
    await ctl.waitForSelector("#cd-prompt");
    await ctl.evaluate(() => { document.title = "CONTROL — ignore this tab"; });

    const stored = await ctl.evaluate((k) => chrome.storage.local.get(k), SETTINGS_KEY);
    const apiKey = String(stored?.[SETTINGS_KEY]?.apiKey ?? "").trim();
    const granted = await ctl.evaluate((o) => chrome.permissions.contains({ origins: [o] }), HOST_ORIGIN);
    if (!granted) throw new Error("Host access http://127.0.0.1/* not granted in the eval profile. Run `pnpm eval:setup`.");
    const demoMode = DEMO || apiKey.length === 0;
    if (!demoMode && apiKey.length === 0) throw new Error("No API key stored in the eval profile. Run `pnpm eval:setup`.");
    const models = demoMode ? ["demo-mock"] : MODELS;
    console.log(`Eval: ${tasks.length} tasks × ${models.length} model(s) × ${REPEAT} repeat(s) — ${demoMode ? "DEMO MOCK" : "LIVE"} mode`);

    const records = [];
    for (const model of models) {
      for (let rep = 1; rep <= REPEAT; rep++) {
        for (const task of tasks) {
          const rec = await runTask(ctx, ctl, fixtures.baseUrl, task, model, apiKey, demoMode);
          records.push(rec);
          const checks = rec.checks.map((c) => `${c.pass ? "✓" : "✗"}${c.pass ? "" : " " + c.desc}`).join(" ");
          console.log(
            `${rec.passed ? "PASS" : "FAIL"}  ${model.split("/").pop()}  ${task.task_id}${REPEAT > 1 ? ` #${rep}` : ""}  ${rec.terminal}${rec.errorCode ? "/" + rec.errorCode : ""}  plan=${rec.planLatencyMs ?? "—"}ms total=${rec.totalMs}ms  [${checks}]`,
          );
        }
      }
    }

    const byModel = summarize(records, models);
    const tag = TAG ?? new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
    mkdirSync(OUT_DIR, { recursive: true });
    const jsonPath = join(OUT_DIR, `${tag}.json`);
    const mdPath = join(OUT_DIR, `${tag}.md`);
    writeFileSync(jsonPath, JSON.stringify({ tag, timestamp: new Date().toISOString(), demoMode, models, tasks: tasks.map((t) => t.task_id), summary: byModel, records }, null, 2));
    writeFileSync(mdPath, renderMarkdown(tag, records, byModel, tasks));

    console.log("\n=== Summary ===");
    for (const [model, s] of Object.entries(byModel)) {
      console.log(`${model}: ${s.passed}/${s.runs} passed (${s.passRate}%), avg plan ${s.avgPlanLatencyMs ?? "—"} ms, avg total ${s.avgTotalMs ?? "—"} ms, timeouts ${s.timeouts}`);
    }
    console.log(`Results: ${jsonPath}`);
    console.log(`Report:  ${mdPath}`);
  } finally {
    await ctx.close().catch(() => {});
    await fixtures.close();
  }
}

main().catch((err) => {
  console.error("Eval failed:", err instanceof Error ? err.message : err);
  process.exit(1);
});
