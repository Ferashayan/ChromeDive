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
