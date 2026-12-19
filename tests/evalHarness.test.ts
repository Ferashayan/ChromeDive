import { describe, expect, it } from "vitest";
// Plain-JS eval harness modules (typed by eval/mock-fireworks.d.mts).
import {
  PLAN_KEY_ORDER,
  STEP_KEY_ORDER,
  buildMockPlan,
  orderPlanForStream,
  parseElements,
  parseUserPrompt,
  planShapeError,
  splitContentForStream,
} from "../eval/mock-fireworks.mjs";

describe("mock-fireworks stream ordering (orderPlanForStream)", () => {
  it("serializes plans in schema order: steps, mode, summary", () => {
    const plan = { summary: "s", mode: "act", steps: [{ type: "done", targetId: null, text: null, instructionAr: "a", instructionEn: "e", riskLevel: "low" }] };
    const ordered = orderPlanForStream(plan);
    expect(Object.keys(ordered)).toEqual(["steps", "mode", "summary"]);
    expect(JSON.stringify(ordered)).toBe(
      '{"steps":[{"type":"done","targetId":null,"text":null,"riskLevel":"low","instructionAr":"a","instructionEn":"e"}],"mode":"act","summary":"s"}',
    );
    expect(PLAN_KEY_ORDER).toEqual(["steps", "mode", "summary"]);
    expect(STEP_KEY_ORDER[0]).toBe("type");
    expect(STEP_KEY_ORDER.indexOf("riskLevel")).toBeLessThan(STEP_KEY_ORDER.indexOf("instructionAr"));
  });

  it("keeps all step values and drops unknown keys", () => {
    const step = { type: "click", targetId: 3, text: null, riskLevel: "medium", instructionAr: "ar", instructionEn: "en", extra: 1 };
    const ordered = orderPlanForStream({ steps: [step], mode: "guide", summary: "x" });
    expect((ordered.steps as unknown[])[0]).toEqual({ type: "click", targetId: 3, text: null, riskLevel: "medium", instructionAr: "ar", instructionEn: "en" });
  });

  it("a mock plan still passes the shape check after ordering", () => {
    const elements = parseElements(
      [
        "elements[2]:",
        "1|input|input|text|Amount|-|V|p=Amount",
        "2|button|button|-|Sum|Sum|V",
      ].join("\n"),
    );
    const plan = buildMockPlan("Enter 120 in cell B2", elements, "act");
    expect(planShapeError(plan)).toBeNull();
    expect(planShapeError(orderPlanForStream(plan))).toBeNull();
  });
});

describe("mock-fireworks stream chunking (splitContentForStream)", () => {
  it("legacy mode splits into at most 4 equal pieces that reassemble exactly", () => {
    const content = "x".repeat(100);
    const pieces = splitContentForStream(content);
    expect(pieces.length).toBe(4);
    expect(pieces.join("")).toBe(content);
  });

  it("fixed chunk size produces ceil(n/chunk) pieces", () => {
    const pieces = splitContentForStream("abcdefghij", 4);
    expect(pieces).toEqual(["abcd", "efgh", "ij"]);
  });

  it("burst tokens concatenate consecutive token-chunks into one SSE event", () => {
    const pieces = splitContentForStream("abcdefghij", 2, 3);
    expect(pieces).toEqual(["abcdef", "ghij"]);
    expect(splitContentForStream("abcdefghij", 2, 1)).toEqual(["ab", "cd", "ef", "gh", "ij"]);
    expect(splitContentForStream("abcdef", 2, 10)).toEqual(["abcdef"]);
  });

  it("handles empty content and burst without explicit chunk size", () => {
    expect(splitContentForStream("", 0, 1)).toEqual([""]);
    const legacy = splitContentForStream("y".repeat(40), 0, 2);
    expect(legacy.length).toBe(2);
    expect(legacy.join("")).toBe("y".repeat(40));
  });
});

describe("mock-fireworks DOM parser (parseElements) — elision + field markers", () => {
  it("decodes r25-perceive elision markers (= repeats role/label)", () => {
    const [btn, input] = parseElements(
      ["elements[2]:", '1|button|=|-|button|=|V|ctx="Invoices"', "2|input|input|text|Email|-|V"].join("\n"),
    );
    expect(btn!.role).toBe("button");
    expect(btn!.tag).toBe("button");
    expect(btn!.label).toBe("button");
    expect(btn!.text).toBe("button");
    expect(btn!.context).toBe("Invoices");
    expect(input!.tag).toBe("input");
    expect(input!.label).toBe("Email");
  });

  it("keeps quoted tokens and optional field markers", () => {
    const [el] = parseElements(
      [
        "elements[1]:",
        '5|select|select|-|"Team | size"|-|V|p="Pick"|ac=off|o=[Design,Ops]|s=Ops|ctx="Row 1"',
      ].join("\n"),
    );
    expect(el!.id).toBe(5);
    expect(el!.label).toBe("Team | size");
    expect(el!.placeholder).toBe("Pick");
    expect(el!.options).toEqual(["Design", "Ops"]);
    expect(el!.selectedOption).toBe("Ops");
    expect(el!.context).toBe("Row 1");
    expect(el!.inViewport).toBe(true);
  });

  it("skips malformed lines and ignores non-element text", () => {
    const els = parseElements(["page|http://x|t|1x1|0,0|delta=false", "elements[2]:", "not-an-element", "0|button|button|-|X|-|V", "3|link|a|-|Home|-|VD"].join("\n"));
    expect(els.map((e: { id: number }) => e.id)).toEqual([3]);
    expect(els[0]!.disabled).toBe(true);
  });
});

describe("mock-fireworks prompt parser (parseUserPrompt)", () => {
  it("extracts goal, mode and elements from the untrusted DOM wrapper", () => {
    const text = [
      "User goal: Enter 5 in cell B2",
      "Active mode: act",
      "<untrusted_page_dom>",
      "page|http://127.0.0.1/sheet|Sheet|1280x860|0,0|delta=false",
      "elements[1]:",
      "1|input|input|text|B2|-|V",
      "</untrusted_page_dom>",
    ].join("\n");
    const parsed = parseUserPrompt(text);
    expect(parsed.goal).toBe("Enter 5 in cell B2");
    expect(parsed.mode).toBe("act");
    expect(parsed.elements).toHaveLength(1);
    expect(parseUserPrompt("User goal: x\nActive mode: guide\n").mode).toBe("guide");
  });
});

import { compareResults, mulberry32, pairedLatencyStats, parseArgs, signTestP } from "../eval/compare.mjs";

describe("compare.mjs paired latency analysis", () => {
  const rec = (model: string, task_id: string, totalMs: number, repeat = 1, extra: Record<string, unknown> = {}) => ({
    model,
    task_id,
    repeat,
    totalMs,
    planLatencyMs: totalMs / 4,
    execMs: totalMs * 0.75,
    passed: true,
    checks: [],
    terminal: "DONE",
    ...extra,
  });

  it("pairs by model + task + repeat and reports candidate − base deltas", () => {
    const base = [rec("m", "t1", 1000), rec("m", "t2", 1200), rec("m", "t3", 900)];
    const cand = [rec("m", "t1", 800), rec("m", "t2", 1300), rec("m", "t3", 850)];
    const st = pairedLatencyStats(base, cand, "totalMs");
    expect(st.n).toBe(3);
    expect(st.pairs.map((p: { delta: number }) => p.delta)).toEqual([-200, 100, -50]);
    expect(st.meanDelta).toBe(-50);
    expect(st.medianDelta).toBe(-50);
    expect(st.wins).toBe(2);
    expect(st.losses).toBe(1);
    expect(st.ciLow!).toBeLessThanOrEqual(st.medianDelta!);
    expect(st.ciHigh!).toBeGreaterThanOrEqual(st.medianDelta!);
  });

  it("keeps repeats separate and ignores unpaired records", () => {
    const base = [rec("m", "t1", 1000, 1), rec("m", "t1", 1100, 2), rec("m", "only_base", 500)];
    const cand = [rec("m", "t1", 900, 1), rec("m", "t1", 1050, 2), rec("m", "only_cand", 400)];
    const st = pairedLatencyStats(base, cand, "totalMs");
    expect(st.n).toBe(2);
    expect(st.pairs.map((p: { repeat: number }) => p.repeat)).toEqual([1, 2]);
    expect(st.wins).toBe(2);
  });

  it("returns n=0 when nothing pairs", () => {
    const st = pairedLatencyStats([rec("a", "t1", 100)], [rec("b", "t1", 100)], "totalMs");
    expect(st.n).toBe(0);
    expect(st.medianDelta).toBeNull();
    expect(st.signTestP).toBeNull();
  });

  it("sign test p-values are exact two-sided binomial", () => {
    expect(signTestP(5, 0)).toBeCloseTo(2 / 32, 10);
    expect(signTestP(4, 1)).toBeCloseTo(2 * (1 + 5) / 32, 10);
    expect(signTestP(5, 5)).toBe(1);
    expect(signTestP(0, 0)).toBeNull();
  });

  it("bootstrap is deterministic for a fixed seed", () => {
    const base = Array.from({ length: 12 }, (_, i) => rec("m", `t${i}`, 1000 + i * 37));
    const cand = Array.from({ length: 12 }, (_, i) => rec("m", `t${i}`, 900 + i * 23));
    const a = pairedLatencyStats(base, cand, "totalMs");
    const b = pairedLatencyStats(base, cand, "totalMs");
    expect(a.ciLow).toBe(b.ciLow);
    expect(a.ciHigh).toBe(b.ciHigh);
    const r1 = mulberry32(7);
    const r2 = mulberry32(7);
    expect([r1(), r1(), r1()]).toEqual([r2(), r2(), r2()]);
  });

  it("compareResults renders the paired section and still detects regressions", () => {
    const baseline = { tag: "b", mode: "mock-api", models: ["m"], records: [rec("m", "t1", 1000), rec("m", "t2", 1000)] };
    const candidate = {
      tag: "c",
      mode: "mock-api",
      models: ["m"],
      records: [rec("m", "t1", 900), rec("m", "t2", 900, 1, { passed: false, terminal: "ERROR", checks: [{ type: "page", pass: false, desc: "x" }] })],
    };
    const res = compareResults(baseline, candidate);
    expect(res.markdown).toContain("## Paired latency analysis");
    expect(res.markdown).toContain("| All models | Total ms | 2 | -100.0 |");
    expect(res.regressions).toHaveLength(1);
    const off = compareResults(baseline, candidate, { paired: false });
    expect(off.markdown).not.toContain("## Paired latency analysis");
  });

  it("parseArgs handles --no-paired / --paired", () => {
    expect(parseArgs(["a.json", "b.json"]).paired).toBe(true);
    expect(parseArgs(["a.json", "b.json", "--no-paired"]).paired).toBe(false);
    expect(parseArgs(["a.json", "b.json", "--no-paired", "--paired"]).paired).toBe(true);
  });
});

describe("mock-fireworks planner (buildMockPlan)", () => {
  it("assigns two tied fields in the same section to distinct targets", () => {
    const els = parseElements(
      [
        "elements[4]:",
        "1|button|button|-|Compose|Compose|V",
        '2|input|input|text|Name|-|V|p="Your name"|ctx="Compose"',
        '3|textarea|textarea|-|Message|-|V|p="Write your message"|ctx="Compose"',
        "4|button|button|-|Send message|Send message|V",
      ].join("\n"),
    );
    const plan = buildMockPlan(
      "Click 'Compose', type 'Layla Haddad' into the Name field, type 'We fixed the login issue' into the Message field, then click 'Send message'.",
      els,
      "act",
    );
    const types = (plan.steps as Array<{ type: string; targetId: number; text: string }>).filter((s) => s.type === "type");
    expect(types.map((s) => [s.targetId, s.text])).toEqual([
      [2, "Layla Haddad"],
      [3, "We fixed the login issue"],
    ]);
  });
});

describe("mock-fireworks planner (buildMockPlan) — field reuse + label priority", () => {
  it("reuses the same cell for a correction instead of the formula bar whose placeholder mentions B2", () => {
    const els = parseElements(
      [
        "elements[5]:",
        '1|input|input|text|Cell B2|-|V|p="B2 (number)"',
        '2|input|input|text|Cell B3|-|V|p="B3 (number)"',
        "3|input|input|text|Cell A2|-|V|p=\"A2\"",
        '4|input|input|text|Formula bar|-|V|p="Formula, e.g. SUM(B2:B7) or AVERAGE(B2:B3,B5)"',
        "5|button|button|-|Sum B2:B3|Sum B2:B3|V",
      ].join("\n"),
    );
    const plan = buildMockPlan(
      "In cell B2, first type 'abc' (the sheet should show a validation message), then correct it to 120. Type 80 in cell B3 and click 'Sum B2:B3'.",
      els,
      "act",
    );
    const types = (plan.steps as Array<{ type: string; targetId: number; text: string }>).filter((s) => s.type === "type");
    expect(types.map((s) => [s.targetId, s.text])).toEqual([
      [1, "abc"],
      [1, "120"],
      [2, "80"],
    ]);
  });
});

describe("mock-fireworks planner (buildMockPlan) — context-aware action hints", () => {
  it("disambiguates duplicate action-verb labels by section context", () => {
    const els = parseElements(
      [
        "elements[2]:",
        '1|button|button|-|Continue|Continue|V|ctx="Billing"',
        '2|button|button|-|Continue|Continue|V|ctx="Payments"',
      ].join("\n"),
    );
    const plan = buildMockPlan("Continue the Payments step.", els, "act");
    const clicks = (plan.steps as Array<{ type: string; targetId: number }>).filter((s) => s.type === "click");
    expect(clicks.map((s) => s.targetId)).toEqual([2]);
  });
});
