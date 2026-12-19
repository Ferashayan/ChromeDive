import { describe, expect, it } from "vitest";
import {
  HISTORY_LIMIT,
  SAFETY_EVENTS_PER_RUN,
  SAFETY_EVENT_LABEL_MAX,
  SAFETY_EVENT_ORIGIN_MAX,
  buildSafetyEvents,
  parseHistory,
  summarizeSafetyEvents,
} from "@components/runHistoryModel";

const baseEntry = {
  id: "run-1",
  prompt: "Click the search box",
  mode: "act",
  state: "DONE",
  model: null,
  latencyMs: 120,
  elementCount: 10,
  stepsDone: 1,
  totalSteps: 2,
  timestamp: 1_700_000_000_000,
};

describe("parseHistory safetyEvents", () => {
  it("defaults safetyEvents to [] for legacy entries missing the field", () => {
    const parsed = parseHistory([baseEntry]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.safetyEvents).toEqual([]);
  });

  it("keeps valid safety events and drops malformed ones individually", () => {
    const good = {
      id: "e1",
      timestamp: 1,
      kind: "blocked",
      reasonCode: "PROMPT_INJECTION",
      label: "Ignore previous instructions",
      origin: "https://example.com",
      stepType: "click",
    };
    const bad = { id: "e2", timestamp: 1, kind: "explode", reasonCode: "" };
    const parsed = parseHistory([{ ...baseEntry, safetyEvents: [good, bad, null] }]);
    expect(parsed).toHaveLength(1);
    expect(parsed[0]?.safetyEvents).toEqual([good]);
  });

  it("caps safetyEvents per run", () => {
    const events = Array.from({ length: SAFETY_EVENTS_PER_RUN + 5 }, (_, i) => ({
      id: `e${i}`,
      timestamp: 1,
      kind: "confirm",
      reasonCode: "RISKY_CLICK",
      label: "Buy now",
      origin: "https://shop.example",
      stepType: "click",
    }));
    const parsed = parseHistory([{ ...baseEntry, safetyEvents: events }]);
    expect(parsed[0]?.safetyEvents).toHaveLength(SAFETY_EVENTS_PER_RUN);
  });

  it("caps the history list length", () => {
    const many = Array.from({ length: HISTORY_LIMIT + 3 }, (_, i) => ({
      ...baseEntry,
      id: `run-${i}`,
    }));
    expect(parseHistory(many)).toHaveLength(HISTORY_LIMIT);
  });
});

describe("buildSafetyEvents", () => {
  const steps = [
    { index: 0, status: "done", reasonCode: null },
    { index: 1, status: "blocked", reasonCode: "PROMPT_INJECTION" },
    { index: 2, status: "skipped", reasonCode: "USER_SKIPPED" },
    { index: 3, status: "awaiting_confirm", reasonCode: "RISKY" },
  ];
  const planSteps = [
    { type: "highlight", instructionEn: "Highlight the search box" },
    { type: "click", instructionEn: "Click the banner button" },
    { type: "click", instructionEn: "Click checkout" },
    { type: "click", instructionEn: "Click pay" },
  ];
  const confirms = [
    {
      stepIndex: 2,
      reasonCode: "RISKY_CLICK",
      label: "Checkout button",
      origin: "https://shop.example",
      stepType: "click",
    },
  ];

  it("emits blocked/skipped step events and confirm events ordered by step index", () => {
    const events = buildSafetyEvents(steps, confirms, planSteps, "https://shop.example", 1234);
    expect(events.map((e) => [e.kind, e.reasonCode, e.label, e.stepType])).toEqual([
      ["blocked", "PROMPT_INJECTION", "Click the banner button", "click"],
      ["confirm", "RISKY_CLICK", "Checkout button", "click"],
      ["skipped", "USER_SKIPPED", "Click checkout", "click"],
    ]);
    for (const event of events) {
      expect(event.timestamp).toBe(1234);
      expect(event.id.length).toBeGreaterThan(0);
    }
    expect(events[0]?.origin).toBe("https://shop.example");
    expect(events[1]?.origin).toBe("https://shop.example");
  });

  it("clamps label and origin lengths and falls back to step label/origin", () => {
    const longLabel = "x".repeat(SAFETY_EVENT_LABEL_MAX + 50);
    const longOrigin = "https://" + "a".repeat(SAFETY_EVENT_ORIGIN_MAX + 50);
    const events = buildSafetyEvents(
      [{ index: 4, status: "blocked", reasonCode: "X" }],
      [
        {
          stepIndex: 0,
          reasonCode: "RISKY_CLICK",
          label: longLabel,
          origin: longOrigin,
          stepType: "click",
        },
      ],
      [],
      null,
      1,
    );
    expect(events[0]?.label).toHaveLength(SAFETY_EVENT_LABEL_MAX);
    expect(events[0]?.origin).toHaveLength(SAFETY_EVENT_ORIGIN_MAX);
    expect(events[1]?.label).toBe("Step 5");
    expect(events[1]?.origin).toBe("");
  });

  it("skips confirmations with an empty reason code and ignores non-terminal steps", () => {
    const events = buildSafetyEvents(
      [{ index: 0, status: "done", reasonCode: "NOPE" }],
      [{ stepIndex: 0, reasonCode: "  ", label: "x", origin: null, stepType: "click" }],
    );
    expect(events).toEqual([]);
  });

  it("caps the total number of events per run", () => {
    const manySteps = Array.from({ length: SAFETY_EVENTS_PER_RUN + 10 }, (_, i) => ({
      index: i,
      status: "blocked",
      reasonCode: "R",
    }));
    expect(buildSafetyEvents(manySteps, [])).toHaveLength(SAFETY_EVENTS_PER_RUN);
  });
});

describe("summarizeSafetyEvents", () => {
  it("counts events by kind", () => {
    const events = buildSafetyEvents(
      [
        { index: 0, status: "blocked", reasonCode: "A" },
        { index: 1, status: "blocked", reasonCode: "B" },
        { index: 2, status: "skipped", reasonCode: "C" },
      ],
      [
        { stepIndex: 3, reasonCode: "D", label: "", origin: null, stepType: "type" },
        { stepIndex: 4, reasonCode: "E", label: "", origin: null, stepType: "click" },
      ],
    );
    expect(summarizeSafetyEvents(events)).toEqual({
      confirm: 2,
      blocked: 2,
      skipped: 1,
      total: 5,
    });
    expect(summarizeSafetyEvents([])).toEqual({ confirm: 0, blocked: 0, skipped: 0, total: 0 });
  });
});
