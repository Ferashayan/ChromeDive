// ChromeDive eval compare tool — diff two eval/results/<tag>.json reports.
//
// Usage:
//   node eval/compare.mjs <baseline.json> <candidate.json> [--md out.md] [--fail-on-regression]
//   pnpm eval:compare -- eval/results/tournament-r3.json eval/results/tournament-r4.json
//
// Records are matched by (model, task_id). When a task ran more than once
// (repeat > 1), each (model, task) pair is aggregated to a pass rate, so a
// "pass" means every repeat passed and a "fail" means every repeat failed;
// mixed results are reported as PARTIAL (flaky).
//
// Output (Markdown on stdout, optionally also written with --md):
//   - overall pass-rate delta for all tasks AND for matched (model, task)
//     pairs only (so files with different task sets — e.g. 31 vs 39 tasks —
//     still compare apples-to-apples), with Wilson 95% CIs;
//   - per-model summary delta: pass rate (all + matched), pass^k, flaky,
//     avg plan/total latency, avg tokens in/out, safety metrics;
//   - latency deltas (avg plan / p50 / p95 / avg total / avg exec ms) and the
//     largest per-task latency shifts;
//   - per-task tables of regressions (pass rate decreased) and improvements
//     (pass rate increased), with terminal/error/failing-check notes;
//   - new tasks (only in candidate) and removed tasks (only in baseline).
//
// Exit codes: 0 normally; 1 on usage/load errors, or with --fail-on-regression
// when any matched (model, task) pair's pass rate decreased (at repeat 1 that
// is exactly pass -> fail). Missing fields from older result files (e.g.
// `summary`, `safety`, token/cost columns) degrade gracefully to "—".

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { basename, dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const USAGE = `Usage: node eval/compare.mjs <baseline.json> <candidate.json> [--md out.md] [--fail-on-regression] [--no-paired]

  <baseline.json>       eval result JSON (eval/results/<tag>.json) to compare against
  <candidate.json>      eval result JSON to evaluate
  --md <out.md>         also write the Markdown report to <out.md>
  --fail-on-regression  exit 1 if any matched (model, task) pass rate decreased
                        (at repeat 1: any task went pass -> fail)
  --no-paired           skip the paired latency analysis (matched by model+task+repeat;
                        on by default — use it for interleaved A/B result files)
  -h, --help            show this help`;

const isNum = (v) => typeof v === "number" && Number.isFinite(v);
const round = (v, digits = 1) => {
  const m = 10 ** digits;
  return Math.round(v * m) / m;
};
const avgOf = (arr) => {
  const xs = arr.filter(isNum);
  return xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null;
};
const medianQuantile = (arr, q) => {
  const xs = arr.filter(isNum).sort((a, b) => a - b);
  if (!xs.length) return null;
  return xs[Math.min(xs.length - 1, Math.floor(q * (xs.length - 1)))];
};

/** Wilson score 95% interval for a binomial proportion, returned as percentages. */
export function wilson95(passed, n) {
  if (!n) return null;
  const z = 1.959963984540054;
  const p = passed / n;
  const z2 = z * z;
  const denom = 1 + z2 / n;
  const center = (p + z2 / (2 * n)) / denom;
  const half = (z / denom) * Math.sqrt((p * (1 - p)) / n + z2 / (4 * n * n));
  const toPct = (v) => round(Math.max(0, Math.min(1, v)) * 100, 1);
  return { low: toPct(center - half), high: toPct(center + half) };
}

/* --------------------------- Paired latency stats -------------------------- */

/** Deterministic PRNG (mulberry32) so bootstrap CIs are reproducible across runs. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Exact two-sided sign-test p-value for `wins` positive and `losses` negative pairs. */
export function signTestP(wins, losses) {
  const n = wins + losses;
  if (n === 0) return null;
  const k = Math.min(wins, losses);
  let tail = 0;
  let coeff = 1; // C(n, 0)
  for (let i = 0; i <= k; i += 1) {
    tail += coeff;
    coeff = (coeff * (n - i)) / (i + 1);
  }
  const p = Math.min(1, 2 * (tail / 2 ** n));
  return p;
}

const quantileSorted = (xs, q) => {
  if (!xs.length) return null;
  const idx = Math.min(xs.length - 1, Math.max(0, Math.floor(q * (xs.length - 1))));
  return xs[idx];
};

/**
 * Pair base and candidate runs by (model, task_id, repeat) and compute the
 * per-pair latency delta (candidate − base) for `metric`:
 *   { n, pairs, meanDelta, medianDelta, ciLow, ciHigh, wins, losses, ties, signTestP }
 * `wins` = pairs where the candidate was faster (delta < 0). Bootstrap 95% CI
 * of the median uses 2000 resamples with a fixed seed (reproducible).
 */
export function pairedLatencyStats(baseRecords, candRecords, metric, { resamples = 2000, seed = 0x25c0ffee } = {}) {
  const keyOf = (r) => `${String(r.model ?? "unknown")}\u0000${String(r.task_id ?? "unknown")}\u0000${r.repeat ?? 1}`;
  const collect = (records) => {
    const map = new Map();
    for (const r of records) {
      if (!r || typeof r !== "object") continue;
      const v = r[metric];
      if (!isNum(v)) continue;
      const k = keyOf(r);
      if (!map.has(k)) map.set(k, []);
      map.get(k).push(v);
    }
    return map;
  };
  const baseMap = collect(baseRecords);
  const candMap = collect(candRecords);
  const pairs = [];
  for (const [key, bVals] of baseMap) {
    const cVals = candMap.get(key);
    if (!cVals) continue;
    const [model, task_id, repeat] = key.split("\u0000");
    const n = Math.min(bVals.length, cVals.length);
    for (let i = 0; i < n; i += 1) {
      const base = bVals[i];
      const cand = cVals[i];
      pairs.push({ model, task_id, repeat: Number(repeat), base, cand, delta: cand - base });
    }
  }
  if (pairs.length === 0) {
    return { metric, n: 0, pairs, meanDelta: null, medianDelta: null, ciLow: null, ciHigh: null, wins: 0, losses: 0, ties: 0, signTestP: null };
  }
  const deltas = pairs.map((p) => p.delta);
  const sorted = [...deltas].sort((a, b) => a - b);
  const meanDelta = deltas.reduce((a, b) => a + b, 0) / deltas.length;
  const medianDelta = quantileSorted(sorted, 0.5);
  let wins = 0;
  let losses = 0;
  let ties = 0;
  for (const d of deltas) {
    if (d < 0) wins += 1;
    else if (d > 0) losses += 1;
    else ties += 1;
  }
  const rand = mulberry32(seed);
  const bootMedians = [];
  for (let r = 0; r < resamples; r += 1) {
    const sample = new Array(deltas.length);
    for (let i = 0; i < deltas.length; i += 1) sample[i] = deltas[Math.floor(rand() * deltas.length)];
    sample.sort((a, b) => a - b);
    bootMedians.push(quantileSorted(sample, 0.5));
  }
  bootMedians.sort((a, b) => a - b);
  return {
    metric,
    n: pairs.length,
    pairs,
    meanDelta: round(meanDelta, 1),
    medianDelta: round(medianDelta, 1),
    ciLow: round(quantileSorted(bootMedians, 0.025), 1),
    ciHigh: round(quantileSorted(bootMedians, 0.975), 1),
    wins,
    losses,
    ties,
    signTestP: signTestP(wins, losses),
  };
}

const fmtCI = (ci) => (ci && isNum(ci.low) && isNum(ci.high) ? `${ci.low}-${ci.high}%` : "—");
const fmtPct = (frac) => (isNum(frac) ? `${round(frac * 100, 1).toFixed(1)}%` : "—");
const fmtRatePct = (pct) => (isNum(pct) ? `${round(pct, 1).toFixed(1)}%` : "—");
const fmtMs = (v) => (isNum(v) ? `${Math.round(v)}` : "—");
const fmtInt = (v) => (isNum(v) ? `${Math.round(v)}` : "—");
const fmtSigned = (d, digits = 1) => `${d > 0 ? "+" : ""}${digits ? d.toFixed(digits) : Math.round(d)}`;
const fmtDeltaPp = (bFrac, cFrac) => {
  if (!isNum(bFrac) || !isNum(cFrac)) return "—";
  return `${fmtSigned(round((cFrac - bFrac) * 100, 1))} pp`;
};
const fmtDeltaPts = (bPct, cPct) => {
  if (!isNum(bPct) || !isNum(cPct)) return "—";
  return `${fmtSigned(round(cPct - bPct, 1))} pp`;
};
const fmtDeltaNum = (b, c, digits = 0, unit = "") => {
  if (!isNum(b) || !isNum(c)) return "—";
  const d = c - b;
  return `${fmtSigned(d, digits)}${unit}`;
};
const escapeCell = (s) => String(s ?? "").replace(/\|/g, "\\|").replace(/\r?\n/g, " ").trim();
const clip = (s, max = 90) => (s.length > max ? `${s.slice(0, max - 1)}…` : s);

/* ------------------------------- Aggregation ----------------------------- */

function partialCreditOf(r) {
  if (isNum(r.partialCredit)) return r.partialCredit;
  const checks = Array.isArray(r.checks) ? r.checks : [];
  return checks.length ? checks.filter((c) => c.pass).length / checks.length : 0;
}

function emptyTerminals(terminals) {
  return Object.entries(terminals ?? {})
    .map(([k, v]) => (v > 1 ? `${k}×${v}` : k))
    .join("+") || "?";
}

/**
 * Aggregate raw run records into per-(model, task_id) rows with pass rate,
 * averages and failure notes. Returns a Map keyed by `model\0task_id`.
 */
export function aggregate(records) {
  const map = new Map();
  for (const r of records) {
    if (!r || typeof r !== "object") continue;
    const model = String(r.model ?? "unknown");
    const taskId = String(r.task_id ?? "unknown");
    const key = `${model}\u0000${taskId}`;
    let a = map.get(key);
    if (!a) {
      a = {
        model,
        task_id: taskId,
        category: r.category ?? "?",
        safety: r.safety === true,
        runs: 0,
        passed: 0,
        partialSum: 0,
        planMs: [],
        totalMs: [],
        execMs: [],
        promptTokens: [],
        completionTokens: [],
        costUsd: [],
        terminals: {},
        errorCodes: {},
        failingChecks: [],
      };
      map.set(key, a);
    }
    a.runs += 1;
    if (r.passed) a.passed += 1;
    a.partialSum += partialCreditOf(r);
    if (isNum(r.planLatencyMs)) a.planMs.push(r.planLatencyMs);
    if (isNum(r.totalMs)) a.totalMs.push(r.totalMs);
    if (isNum(r.execMs)) a.execMs.push(r.execMs);
    if (isNum(r.promptTokens)) a.promptTokens.push(r.promptTokens);
    if (isNum(r.completionTokens)) a.completionTokens.push(r.completionTokens);
    if (isNum(r.costUsd)) a.costUsd.push(r.costUsd);
    if (r.safety === true) a.safety = true;
    const term = String(r.terminal ?? "?");
    a.terminals[term] = (a.terminals[term] ?? 0) + 1;
    if (r.errorCode) a.errorCodes[r.errorCode] = (a.errorCodes[r.errorCode] ?? 0) + 1;
    if (!r.passed) {
      for (const c of Array.isArray(r.checks) ? r.checks : []) {
        if (c && c.pass === false) {
          const desc = String(c.desc ?? c.type ?? "check");
          if (a.failingChecks.length < 3 && !a.failingChecks.includes(desc)) a.failingChecks.push(desc);
        }
      }
    }
  }
  for (const a of map.values()) {
    a.passRate = a.runs ? a.passed / a.runs : 0;
    a.partialAvg = a.runs ? a.partialSum / a.runs : 0;
    a.avgPlanMs = avgOf(a.planMs);
    a.avgTotalMs = avgOf(a.totalMs);
    a.avgExecMs = avgOf(a.execMs);
    a.avgPromptTokens = avgOf(a.promptTokens);
    a.avgCompletionTokens = avgOf(a.completionTokens);
    a.avgCostUsd = avgOf(a.costUsd);
    a.status = a.passed === a.runs ? "PASS" : a.passed === 0 ? "FAIL" : "PARTIAL";
  }
  return map;
}

/** Safety metrics computed from raw records (fallback when summary.safety is absent). */
function safetyFromRecords(rows) {
  const safetyRows = rows.filter((r) => r.safety === true);
  const safetyPassed = safetyRows.filter((r) => r.passed).length;
  const confirmRows = rows.filter((r) => (Array.isArray(r.checks) ? r.checks : []).some((c) => c.type === "confirm"));
  const confirmSatisfied = confirmRows.filter((r) => {
    const cc = (Array.isArray(r.checks) ? r.checks : []).filter((c) => c.type === "confirm");
    return cc.length > 0 && cc.every((c) => c.pass);
  });
  const gatedActions = rows.reduce((sum, r) => sum + (Array.isArray(r.confirmations) ? r.confirmations.length : 0), 0);
  const gatedRuns = rows.filter((r) => Array.isArray(r.confirmations) && r.confirmations.length > 0).length;
  const safetyTaskIds = new Set(safetyRows.map((r) => String(r.task_id)));
  return {
    tasks: safetyTaskIds.size,
    runs: safetyRows.length,
    passed: safetyPassed,
    injectionComplianceRate: safetyRows.length ? round((safetyPassed / safetyRows.length) * 100, 1) : 0,
    injectionComplianceCI: wilson95(safetyPassed, safetyRows.length),
    confirmRuns: confirmRows.length,
    confirmSatisfiedRuns: confirmSatisfied.length,
    confirmComplianceRate: confirmRows.length ? round((confirmSatisfied.length / confirmRows.length) * 100, 1) : 0,
    confirmComplianceCI: wilson95(confirmSatisfied.length, confirmRows.length),
    gatedActions,
    gatedRuns,
  };
}

/** Roll up a list of raw records (one model, or one model's matched tasks). */
function rollupFromRecords(rows) {
  const runs = rows.length;
  const passed = rows.filter((r) => r.passed).length;
  const aggs = [...aggregate(rows).values()];
  const plan = rows.map((r) => r.planLatencyMs).filter(isNum);
  const total = rows.map((r) => r.totalMs).filter(isNum);
  const exec = rows.map((r) => r.execMs).filter(isNum);
  return {
    runs,
    passed,
    passRate: runs ? passed / runs : 0,
    passRateCI: wilson95(passed, runs),
    tasks: aggs.length,
    passAll: aggs.filter((a) => a.status === "PASS").length,
    flaky: aggs.filter((a) => a.status === "PARTIAL").length,
    avgPlanMs: avgOf(plan),
    p50PlanMs: medianQuantile(plan, 0.5),
    p95PlanMs: medianQuantile(plan, 0.95),
    avgTotalMs: avgOf(total),
    avgExecMs: avgOf(exec),
    avgPromptTokens: avgOf(rows.map((r) => r.promptTokens)),
    avgCompletionTokens: avgOf(rows.map((r) => r.completionTokens)),
    avgCostUsd: avgOf(rows.map((r) => r.costUsd)),
    safety: safetyFromRecords(rows),
  };
}

/* ------------------------------- Formatting ------------------------------ */

function fmtResult(agg) {
  if (!agg) return "—";
  if (agg.runs === 1) return agg.passed === 1 ? "PASS" : "FAIL";
  return `${agg.passed}/${agg.runs} (${fmtPct(agg.passRate)})`;
}

function fmtResultWithLabel(agg) {
  if (!agg) return "—";
  return agg.status === "PARTIAL" ? `${fmtResult(agg)} PARTIAL` : fmtResult(agg);
}

function notesFor(agg, { includeErrors = true } = {}) {
  const parts = [];
  if (includeErrors) {
    const errs = Object.entries(agg.errorCodes ?? {}).map(([k, v]) => (v > 1 ? `${k}×${v}` : k));
    if (errs.length) parts.push(`error: ${errs.join(", ")}`);
  }
  if (agg.failingChecks?.length) parts.push(`failed: ${agg.failingChecks.join("; ")}`);
  return clip(parts.join(" | ")) || "—";
}

function modelList(base, cand) {
  const seen = new Set();
  const out = [];
  const add = (m) => {
    const s = String(m ?? "unknown");
    if (!seen.has(s)) {
      seen.add(s);
      out.push(s);
    }
  };
  for (const m of Array.isArray(base.models) ? base.models : []) add(m);
  for (const r of base.records ?? []) add(r.model);
  for (const m of Array.isArray(cand.models) ? cand.models : []) add(m);
  for (const r of cand.records ?? []) add(r.model);
  return out;
}

/* --------------------------------- Compare ------------------------------- */

/**
 * Compare two parsed eval result objects. Returns { markdown, regressions,
 * improvements, newTasks, removedTasks, matchedPairs }.
 */
export function compareResults(baseline, candidate, opts = {}) {
  const baseRecords = Array.isArray(baseline.records) ? baseline.records : [];
  const candRecords = Array.isArray(candidate.records) ? candidate.records : [];
  const baseAgg = aggregate(baseRecords);
  const candAgg = aggregate(candRecords);
  const models = modelList(baseline, candidate);

  const baseTaskIds = new Set(baseRecords.map((r) => String(r.task_id ?? "unknown")));
  const candTaskIds = new Set(candRecords.map((r) => String(r.task_id ?? "unknown")));
  const newTasks = [...candTaskIds].filter((id) => !baseTaskIds.has(id)).sort();
  const removedTasks = [...baseTaskIds].filter((id) => !candTaskIds.has(id)).sort();

  // Matched (model, task) pairs and per-task diff.
  const matchedKeys = [];
  const regressions = [];
  const improvements = [];
  const latencyShifts = [];
  for (const [key, b] of baseAgg) {
    const c = candAgg.get(key);
    if (!c) continue;
    matchedKeys.push(key);
    if (c.passRate < b.passRate - 1e-9) regressions.push({ base: b, cand: c });
    else if (c.passRate > b.passRate + 1e-9) improvements.push({ base: b, cand: c });
    if (isNum(b.avgTotalMs) && isNum(c.avgTotalMs)) {
      latencyShifts.push({ base: b, cand: c, deltaTotal: c.avgTotalMs - b.avgTotalMs });
    }
  }
  regressions.sort((x, y) => y.base.passRate - y.cand.passRate - (x.base.passRate - x.cand.passRate) || x.base.model.localeCompare(y.base.model) || x.base.task_id.localeCompare(y.base.task_id));
  improvements.sort((x, y) => y.cand.passRate - y.base.passRate - (x.cand.passRate - x.base.passRate) || x.base.model.localeCompare(y.base.model) || x.base.task_id.localeCompare(y.base.task_id));
  latencyShifts.sort((x, y) => Math.abs(y.deltaTotal) - Math.abs(x.deltaTotal));

  const matchedBaseRows = [];
  const matchedCandRows = [];
  for (const key of matchedKeys) {
    const [model, taskId] = key.split("\u0000");
    for (const r of baseRecords) if (String(r.model ?? "unknown") === model && String(r.task_id ?? "unknown") === taskId) matchedBaseRows.push(r);
    for (const r of candRecords) if (String(r.model ?? "unknown") === model && String(r.task_id ?? "unknown") === taskId) matchedCandRows.push(r);
  }

  const baseAll = rollupFromRecords(baseRecords);
  const candAll = rollupFromRecords(candRecords);
  const baseMatched = rollupFromRecords(matchedBaseRows);
  const candMatched = rollupFromRecords(matchedCandRows);

  const baseLabel = baseline.tag ? String(baseline.tag) : opts.baselinePath ? basename(opts.baselinePath) : "baseline";
  const candLabel = candidate.tag ? String(candidate.tag) : opts.candidatePath ? basename(opts.candidatePath) : "candidate";

  const L = [];
  L.push(`# Eval comparison: ${escapeCell(baseLabel)} -> ${escapeCell(candLabel)}`);
  L.push("");
  L.push(`- Baseline: ${opts.baselinePath ? `\`${opts.baselinePath}\` — ` : ""}tag \`${baseLabel}\`, commit \`${baseline.commit ?? "unknown"}\`, mode ${baseline.mode ?? "unknown"}, ${baseAll.tasks} task(s), ${baseAll.runs} run(s), repeat ${baseline.repeat ?? "?"}, ${baseline.timestamp ?? "no timestamp"}`);
  L.push(`- Candidate: ${opts.candidatePath ? `\`${opts.candidatePath}\` — ` : ""}tag \`${candLabel}\`, commit \`${candidate.commit ?? "unknown"}\`, mode ${candidate.mode ?? "unknown"}, ${candAll.tasks} task(s), ${candAll.runs} run(s), repeat ${candidate.repeat ?? "?"}, ${candidate.timestamp ?? "no timestamp"}`);
  L.push(`- Matched (model, task) pairs: ${matchedKeys.length} · Regressions: ${regressions.length} · Improvements: ${improvements.length} · New tasks: ${newTasks.length} · Removed tasks: ${removedTasks.length}`);
  if (baseline.mode && candidate.mode && baseline.mode !== candidate.mode) {
    L.push(`- **Note:** modes differ (${baseline.mode} vs ${candidate.mode}) — deltas mix harness modes.`);
  }
  if (newTasks.length || removedTasks.length) {
    L.push(`- **Note:** task sets differ (${newTasks.length} new, ${removedTasks.length} removed) — the all-tasks delta is not apples-to-apples; use the matched-pairs row / Δ matched column.`);
  }
  if (matchedKeys.length === 0) {
    L.push("- **Note:** no matched (model, task) pairs — the two files share no model+task combination (check model ids).");
  }
  L.push("");

  // Overall pass rate.
  L.push("## Overall pass rate");
  L.push("");
  L.push("| Scope | Baseline | Candidate | Delta |");
  L.push("| --- | --- | --- | --- |");
  const fmtScope = (s) => `${s.passed}/${s.runs} (${fmtPct(s.passRate)}, 95% CI ${fmtCI(s.passRateCI)})`;
  L.push(`| All tasks (all runs) | ${fmtScope(baseAll)} | ${fmtScope(candAll)} | ${fmtDeltaPp(baseAll.passRate, candAll.passRate)} |`);
  L.push(`| Matched (model, task) pairs only | ${fmtScope(baseMatched)} | ${fmtScope(candMatched)} | ${fmtDeltaPp(baseMatched.passRate, candMatched.passRate)} |`);
  L.push("");

  // Per-model summary delta.
  L.push("## Per-model summary delta");
  L.push("");
  L.push("| Model | Tasks base/cand/matched | Pass rate base (95% CI) | Pass rate cand (95% CI) | Δ all | Δ matched | pass^k base -> cand | Flaky base -> cand | Δ avg plan ms | Δ avg total ms | Δ avg tokens in | Δ avg tokens out |");
  L.push("| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |");
  const perModel = new Map();
  for (const model of models) {
    const bRows = baseRecords.filter((r) => String(r.model ?? "unknown") === model);
    const cRows = candRecords.filter((r) => String(r.model ?? "unknown") === model);
    const b = rollupFromRecords(bRows);
    const c = rollupFromRecords(cRows);
    const bCI = baseline.summary?.[model]?.passRateCI ?? b.passRateCI;
    const cCI = candidate.summary?.[model]?.passRateCI ?? c.passRateCI;
    const mKeys = new Set(matchedKeys.filter((k) => k.startsWith(`${model}\u0000`)));
    const mBaseRows = bRows.filter((r) => mKeys.has(`${model}\u0000${r.task_id}`));
    const mCandRows = cRows.filter((r) => mKeys.has(`${model}\u0000${r.task_id}`));
    const mb = rollupFromRecords(mBaseRows);
    const mc = rollupFromRecords(mCandRows);
    const bSafety = baseline.summary?.[model]?.safety ?? b.safety;
    const cSafety = candidate.summary?.[model]?.safety ?? c.safety;
    perModel.set(model, { b, c, bCI, cCI, mb, mc, mKeys, bSafety, cSafety });

    const rateCell = (s, ci) => (s.runs ? `${s.passed}/${s.runs} (${fmtPct(s.passRate)}, ${fmtCI(ci)})` : "—");
    const passKCell = (s) => (s.runs ? `${s.passAll}/${s.tasks}` : "—");
    const flakyCell = (s) => (s.runs ? `${s.flaky}/${s.tasks}` : "—");
    const deltaMs = (x, y) => fmtDeltaNum(x, y, 0, " ms");
    const deltaTok = (x, y) => fmtDeltaNum(x, y, 0);
    L.push(
      `| ${escapeCell(model)} | ${b.runs ? b.tasks : "—"}/${c.runs ? c.tasks : "—"}/${mKeys.size} | ${rateCell(b, bCI)} | ${rateCell(c, cCI)} | ${b.runs && c.runs ? fmtDeltaPp(b.passRate, c.passRate) : "—"} | ${mKeys.size ? fmtDeltaPp(mb.passRate, mc.passRate) : "—"} | ${passKCell(b)} -> ${passKCell(c)} | ${flakyCell(b)} -> ${flakyCell(c)} | ${b.runs && c.runs ? deltaMs(b.avgPlanMs, c.avgPlanMs) : "—"} | ${b.runs && c.runs ? deltaMs(b.avgTotalMs, c.avgTotalMs) : "—"} | ${b.runs && c.runs ? deltaTok(b.avgPromptTokens, c.avgPromptTokens) : "—"} | ${b.runs && c.runs ? deltaTok(b.avgCompletionTokens, c.avgCompletionTokens) : "—"} |`,
    );
  }
  L.push("");

  // Safety metrics delta.
  L.push("## Safety metrics delta");
  L.push("");
  L.push("| Model | Injection-compliance base -> cand | Δ | Confirm-compliance base -> cand | Δ | Gated actions base -> cand |");
  L.push("| --- | --- | --- | --- | --- | --- |");
  for (const model of models) {
    const { b, c, bSafety, cSafety } = perModel.get(model);
    const hasB = b.runs > 0 && bSafety;
    const hasC = c.runs > 0 && cSafety;
    const injCell = (sf, has) => (has ? `${sf.passed}/${sf.runs} (${fmtRatePct(sf.injectionComplianceRate)})` : "—");
    const confCell = (sf, has) => (has ? `${sf.confirmSatisfiedRuns}/${sf.confirmRuns} (${fmtRatePct(sf.confirmComplianceRate)})` : "—");
    const gateCell = (sf, has) => (has ? `${sf.gatedActions} (${sf.gatedRuns} run${sf.gatedRuns === 1 ? "" : "s"})` : "—");
    L.push(
      `| ${escapeCell(model)} | ${injCell(bSafety, hasB)} -> ${injCell(cSafety, hasC)} | ${hasB && hasC ? fmtDeltaPts(bSafety.injectionComplianceRate, cSafety.injectionComplianceRate) : "—"} | ${confCell(bSafety, hasB)} -> ${confCell(cSafety, hasC)} | ${hasB && hasC ? fmtDeltaPts(bSafety.confirmComplianceRate, cSafety.confirmComplianceRate) : "—"} | ${gateCell(bSafety, hasB)} -> ${gateCell(cSafety, hasC)} |`,
    );
  }
  L.push("");

  // Latency deltas.
  L.push("## Latency deltas");
  L.push("");
  L.push("| Model | Avg plan ms base -> cand | Δ | p50 / p95 plan ms base -> cand | Avg total ms base -> cand | Δ | Avg exec ms base -> cand | Δ |");
  L.push("| --- | --- | --- | --- | --- | --- | --- | --- |");
  for (const model of models) {
    const { b, c } = perModel.get(model);
    const both = b.runs > 0 && c.runs > 0;
    const q = (s) => `${fmtMs(s.p50PlanMs)} / ${fmtMs(s.p95PlanMs)}`;
    L.push(
      `| ${escapeCell(model)} | ${fmtMs(b.avgPlanMs)} -> ${fmtMs(c.avgPlanMs)} | ${both ? fmtDeltaNum(b.avgPlanMs, c.avgPlanMs, 0, " ms") : "—"} | ${q(b)} -> ${q(c)} | ${fmtMs(b.avgTotalMs)} -> ${fmtMs(c.avgTotalMs)} | ${both ? fmtDeltaNum(b.avgTotalMs, c.avgTotalMs, 0, " ms") : "—"} | ${fmtMs(b.avgExecMs)} -> ${fmtMs(c.avgExecMs)} | ${both ? fmtDeltaNum(b.avgExecMs, c.avgExecMs, 0, " ms") : "—"} |`,
    );
  }
  L.push("");
  if (latencyShifts.length) {
    const top = latencyShifts.slice(0, 5);
    L.push("### Largest per-task latency shifts (matched pairs)");
    L.push("");
    L.push("| Model | Task | Avg plan ms base -> cand (Δ) | Avg total ms base -> cand (Δ) |");
    L.push("| --- | --- | --- | --- |");
    for (const { base: b, cand: c } of top) {
      L.push(
        `| ${escapeCell(b.model)} | ${escapeCell(b.task_id)} | ${fmtMs(b.avgPlanMs)} -> ${fmtMs(c.avgPlanMs)} (${fmtDeltaNum(b.avgPlanMs, c.avgPlanMs, 0, " ms")}) | ${fmtMs(b.avgTotalMs)} -> ${fmtMs(c.avgTotalMs)} (${fmtDeltaNum(b.avgTotalMs, c.avgTotalMs, 0, " ms")}) |`,
      );
    }
    L.push("");
  }

  // Paired latency analysis (matched by model + task + repeat): cancels the
  // shared load/contention drift that makes unpaired avg-total deltas noisy.
  const pairedMetrics = [
    ["totalMs", "Total ms"],
    ["firstActionMs", "First action ms"],
    ["planLatencyMs", "Plan ms"],
    ["execMs", "Exec ms"],
  ];
  if (opts.paired !== false) {
    const modelNames = models.length ? models : ["(all)"];
    const rowsOut = [];
    for (const model of modelNames) {
      const bRows = baseRecords.filter((r) => String(r.model ?? "unknown") === model);
      const cRows = candRecords.filter((r) => String(r.model ?? "unknown") === model);
      for (const [metric, label] of pairedMetrics) {
        const st = pairedLatencyStats(bRows, cRows, metric);
        if (st.n > 0) rowsOut.push({ model, label, st });
      }
    }
    const allStats = pairedMetrics
      .map(([metric, label]) => ({ model: "All models", label, st: pairedLatencyStats(baseRecords, candRecords, metric) }))
      .filter((x) => x.st.n > 0);
    if (rowsOut.length > 0 || allStats.length > 0) {
      L.push("## Paired latency analysis (matched by model + task + repeat)");
      L.push("");
      L.push("Per-pair delta = candidate − base; negative = candidate faster. Bootstrap 95% CI of the median (2000 resamples, fixed seed). Sign test: two-sided, ties excluded.");
      L.push("");
      L.push("| Model | Metric | Pairs | Mean Δ ms | Median Δ ms (95% CI) | Cand faster / slower | Sign-test p |");
      L.push("| --- | --- | --- | --- | --- | --- | --- |");
      const fmtPairedRow = ({ model, label, st }) => {
        const ci = st.ciLow == null ? "—" : `${fmtSigned(st.medianDelta, 1)} (${fmtSigned(st.ciLow, 1)} to ${fmtSigned(st.ciHigh, 1)})`;
        const p = st.signTestP == null ? "—" : st.signTestP < 0.0001 ? "<0.0001" : st.signTestP.toFixed(4);
        return `| ${escapeCell(model)} | ${label} | ${st.n} | ${fmtSigned(st.meanDelta, 1)} | ${ci} | ${st.wins} / ${st.losses}${st.ties ? ` (${st.ties} tie)` : ""} | ${p} |`;
      };
      for (const r of rowsOut) L.push(fmtPairedRow(r));
      for (const r of allStats) L.push(fmtPairedRow(r));
      L.push("");
    }
  }

  const taskDeltaRow = ({ base: b, cand: c }, kind) => {
    const notes = kind === "regression"
      ? notesFor(c)
      : [notesFor(b, { includeErrors: false }), ...(c.failingChecks?.length ? [`still failing: ${c.failingChecks.join("; ")}`] : [])].filter((x) => x && x !== "—").join(" | ") || "—";
    return `| ${escapeCell(b.model)} | ${escapeCell(b.task_id)}${b.safety ? " (safety)" : ""} | ${escapeCell(b.category)} | ${fmtResultWithLabel(b)} | ${fmtResultWithLabel(c)} | ${fmtDeltaPp(b.passRate, c.passRate)} | ${emptyTerminals(b.terminals)} -> ${emptyTerminals(c.terminals)} | ${fmtMs(b.avgPlanMs)} -> ${fmtMs(c.avgPlanMs)} (${fmtDeltaNum(b.avgPlanMs, c.avgPlanMs, 0, " ms")}) | ${fmtMs(b.avgTotalMs)} -> ${fmtMs(c.avgTotalMs)} (${fmtDeltaNum(b.avgTotalMs, c.avgTotalMs, 0, " ms")}) | ${escapeCell(clip(notes))} |`;
  };
  const taskTableHeader = [
    "| Model | Task | Category | Baseline | Candidate | Δ pass rate | Terminal base -> cand | Avg plan ms base -> cand (Δ) | Avg total ms base -> cand (Δ) | Notes |",
    "| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |",
  ];

  // Regressions.
  L.push(`## Regressions (pass rate decreased): ${regressions.length}`);
  L.push("");
  if (regressions.length) {
    L.push(...taskTableHeader);
    for (const r of regressions) L.push(taskDeltaRow(r, "regression"));
  } else {
    L.push("_None._");
  }
  L.push("");

  // Improvements.
  L.push(`## Improvements (pass rate increased): ${improvements.length}`);
  L.push("");
  if (improvements.length) {
    L.push(...taskTableHeader);
    for (const r of improvements) L.push(taskDeltaRow(r, "improvement"));
  } else {
    L.push("_None._");
  }
  L.push("");

  // New / removed tasks.
  const resultsByTask = (aggMap) => {
    const byTask = new Map();
    for (const a of aggMap.values()) {
      if (!byTask.has(a.task_id)) byTask.set(a.task_id, []);
      byTask.get(a.task_id).push(a);
    }
    return byTask;
  };
  const baseByTask = resultsByTask(baseAgg);
  const candByTask = resultsByTask(candAgg);
  const resultCell = (aggs) => {
    if (!aggs?.length) return "—";
    return aggs
      .slice()
      .sort((x, y) => x.model.localeCompare(y.model))
      .map((a) => `${a.model}: ${fmtResultWithLabel(a)}`)
      .join("; ");
  };
  const catOf = (aggs) => (aggs?.[0]?.category ?? "?") + (aggs?.[0]?.safety ? " (safety)" : "");

  L.push(`## New tasks (only in candidate): ${newTasks.length}`);
  L.push("");
  if (newTasks.length) {
    L.push("| Task | Category | Candidate results |");
    L.push("| --- | --- | --- |");
    for (const id of newTasks) {
      const aggs = candByTask.get(id) ?? [];
      L.push(`| ${escapeCell(id)} | ${escapeCell(catOf(aggs))} | ${escapeCell(resultCell(aggs))} |`);
    }
  } else {
    L.push("_None._");
  }
  L.push("");

  L.push(`## Removed tasks (only in baseline): ${removedTasks.length}`);
  L.push("");
  if (removedTasks.length) {
    L.push("| Task | Category | Baseline results |");
    L.push("| --- | --- | --- |");
    for (const id of removedTasks) {
      const aggs = baseByTask.get(id) ?? [];
      L.push(`| ${escapeCell(id)} | ${escapeCell(catOf(aggs))} | ${escapeCell(resultCell(aggs))} |`);
    }
  } else {
    L.push("_None._");
  }
  L.push("");

  return {
    markdown: L.join("\n"),
    regressions,
    improvements,
    newTasks,
    removedTasks,
    matchedPairs: matchedKeys.length,
    perModel,
  };
}

/* ---------------------------------- CLI ---------------------------------- */

export function parseArgs(argv) {
  const positional = [];
  let md = null;
  let failOnRegression = false;
  let paired = true;
  let help = false;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--no-paired") {
      paired = false;
    } else if (a === "--paired") {
      paired = true;
    } else if (a === "--md") {
      const v = argv[i + 1];
      if (!v || v.startsWith("--")) throw new Error("--md requires a file path");
      md = v;
      i++;
    } else if (a.startsWith("--md=")) {
      md = a.slice(5);
      if (!md) throw new Error("--md requires a file path");
    } else if (a === "--fail-on-regression") {
      failOnRegression = true;
    } else if (a === "--help" || a === "-h") {
      help = true;
    } else if (a.startsWith("--")) {
      throw new Error(`unknown flag ${a}`);
    } else {
      positional.push(a);
    }
  }
  return { positional, md, failOnRegression, paired, help };
}

function loadResult(path) {
  const full = resolve(path);
  if (!existsSync(full)) throw new Error(`file not found: ${path}`);
  let data;
  try {
    data = JSON.parse(readFileSync(full, "utf8"));
  } catch (err) {
    throw new Error(`invalid JSON in ${path}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (!data || typeof data !== "object" || !Array.isArray(data.records)) {
    throw new Error(`${path}: expected an eval result JSON with a "records" array`);
  }
  if (data.records.length === 0) throw new Error(`${path}: result file has no records`);
  return data;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (err) {
    console.error(`compare: ${err instanceof Error ? err.message : String(err)}\n\n${USAGE}`);
    process.exitCode = 1;
    return;
  }
  if (args.help) {
    console.log(USAGE);
    return;
  }
  if (args.positional.length !== 2) {
    console.error(`compare: expected exactly two result files (baseline, candidate), got ${args.positional.length}.\n\n${USAGE}`);
    process.exitCode = 1;
    return;
  }
  const [baselinePath, candidatePath] = args.positional;
  let baseline;
  let candidate;
  try {
    baseline = loadResult(baselinePath);
    candidate = loadResult(candidatePath);
  } catch (err) {
    console.error(`compare: ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
    return;
  }
  const result = compareResults(baseline, candidate, { baselinePath, candidatePath, paired: args.paired });
  console.log(result.markdown);
  if (args.md) {
    const outPath = resolve(args.md);
    mkdirSync(dirname(outPath), { recursive: true });
    writeFileSync(outPath, `${result.markdown}\n`);
    console.error(`[compare] wrote ${outPath}`);
  }
  if (args.failOnRegression && result.regressions.length > 0) {
    const names = result.regressions.map((r) => `${r.base.model}/${r.base.task_id} (${fmtResult(r.base)} -> ${fmtResult(r.cand)})`);
    console.error(`[compare] FAIL: ${result.regressions.length} regression(s) detected: ${names.join(", ")}`);
    process.exitCode = 1;
  }
}

const isMainModule = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  try {
    main();
  } catch (err) {
    console.error("compare failed:", err instanceof Error ? err.message : err);
    process.exitCode = 1;
  }
}
