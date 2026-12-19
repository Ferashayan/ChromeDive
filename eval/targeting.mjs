// Offline targeting metric — first-choice hit rate on ambiguous pages.
//
// Replays real serialized `<untrusted_page_dom>` snapshots (captured from the
// extension's perception layer on eval fixtures) through the deterministic
// mock planner (`buildMockPlan` in mock-fireworks.mjs) and checks whether the
// FIRST action step targets the expected element (by label + context).
//
// This is a browser-free, fast proxy for "does the model pick the right
// element first try" on ambiguous UI: duplicate labels disambiguated by
// section context, icon-only buttons (img alt / aria-describedby), and
// fields labeled only by adjacent text. It measures the perception payload
// (label/context fields) as consumed by a planner, not live model accuracy.
//
// Usage:
//   node eval/targeting.mjs [--cases eval/targeting-cases.json] [--json]
//   node eval/targeting.mjs --fail-under 90
//
// Cases file format:
//   [{
//     "id": "payments-continue",
//     "goal": "In the Payments section, click the 'Continue' button.",
//     "mode": "act",
//     "dom": "page|...\nelements[N]:\n1|button|...",        // current perception
//     "legacyDom": "page|...\nelements[N]:\n..." ,         // optional pre-fix perception (before/after)
//     "expect": { "label": "Continue", "context": "Payments" }
//   }]
// `expect.context` (exact) and `expect.contextIncludes` (substring) are
// optional; when present the element's `ctx=` must match.

import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join, resolve } from "node:path";
import { buildMockPlan, parseElements } from "./mock-fireworks.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));

/** Parse a serialized DOM block (header + elements) into planner elements. */
export function parseDomText(domText) {
  const lines = domText.split(/\r?\n/);
  const elementsStart = lines.findIndex((line) => /^elements\[\d+\]:$/.test(line.trim()));
  return parseElements((elementsStart >= 0 ? lines.slice(elementsStart) : lines).join("\n"));
}

/** First step that names an element (click/type/highlight/scroll). */
export function firstTargetStep(plan) {
  for (const step of plan.steps ?? []) {
    if (step.type === "done" || step.type === "ask_confirm") continue;
    if (Number.isInteger(step.targetId)) return step;
  }
  return null;
}

/** Evaluate one case against a DOM text; returns a structured verdict. */
export function evaluateCase(entry, domText) {
  const elements = parseDomText(domText);
  const plan = buildMockPlan(entry.goal, elements, entry.mode === "guide" ? "guide" : "act");
  const step = firstTargetStep(plan);
  const el = step ? elements.find((candidate) => candidate.id === step.targetId) : null;
  const labelOk = Boolean(el) && el.label === entry.expect.label;
  const ctx = el?.context ?? "";
  const contextOk =
    (!entry.expect.context || ctx === entry.expect.context) &&
    (!entry.expect.contextIncludes || ctx.includes(entry.expect.contextIncludes));
  return {
    id: entry.id,
    hit: Boolean(el) && labelOk && contextOk,
    picked: el ? { id: el.id, label: el.label, context: el.context ?? "" } : null,
    stepType: step?.type ?? null,
  };
}

/** Run every case over one DOM variant ("dom" or "legacyDom"). */
export function runCases(cases, variant = "dom") {
  const results = [];
  for (const entry of cases) {
    const dom = entry[variant];
    if (typeof dom !== "string" || !dom.trim()) continue;
    results.push(evaluateCase(entry, dom));
  }
  const hits = results.filter((r) => r.hit).length;
  return { variant, total: results.length, hits, hitRate: results.length ? hits / results.length : 0, results };
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const argv = process.argv.slice(2);
  const argValue = (flag) => {
    const idx = argv.indexOf(flag);
    return idx !== -1 ? argv[idx + 1] : undefined;
  };
  const casesPath = resolve(argValue("--cases") ?? join(HERE, "targeting-cases.json"));
  const cases = JSON.parse(readFileSync(casesPath, "utf8"));
  const variants = ["dom", "legacyDom"].filter((variant) => cases.some((entry) => entry[variant]));
  const reports = variants.map((variant) => runCases(cases, variant));
  const failUnder = argValue("--fail-under");
  const threshold = failUnder !== undefined ? Number(failUnder) / 100 : null;

  if (argv.includes("--json")) {
    console.log(JSON.stringify({ cases: casesPath, reports }, null, 2));
  } else {
    for (const report of reports) {
      const label = report.variant === "dom" ? "current perception" : "legacy (pre-fix) perception";
      console.log(`\nTargeting first-choice hit rate — ${label}: ${report.hits}/${report.total} (${(report.hitRate * 100).toFixed(1)}%)`);
      for (const result of report.results) {
        const status = result.hit ? "HIT " : "MISS";
        const picked = result.picked
          ? `picked id=${result.picked.id} label=${JSON.stringify(result.picked.label)} ctx=${JSON.stringify(result.picked.context)}`
          : "no target step";
        console.log(`  ${status}  ${result.id}  (${result.stepType ?? "none"})  ${picked}`);
      }
    }
    const current = reports.find((report) => report.variant === "dom");
    if (current && threshold !== null && current.hitRate < threshold) {
      console.error(`\nTargeting hit rate ${(current.hitRate * 100).toFixed(1)}% is below --fail-under ${failUnder}%`);
      process.exit(1);
    }
  }
}
