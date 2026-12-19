import { describe, expect, it } from "vitest";
import {
  EXECUTION_ERROR_CODES,
  PAGE_DIALOG_BLOCKED,
  POINTER_SEQUENCE,
  STRICT_VALUE_INPUT_TYPES,
  buildPointerSequence,
  guardInteractionState,
  guardMode,
  isRectStable,
  isStrictValueInputType,
  parseDesiredChecked,
  planScrollSettle,
  scrollBehaviorFor,
  shouldRetryTargetResolution,
  validateAppliedInputValue,
  type ExecutionErrorCode,
  type RectSnapshot,
} from "@lib/executor";
import type { ActionStep } from "@lib/schema";

function step(overrides: Partial<ActionStep> = {}): ActionStep {
  return {
    type: "click",
    targetId: 5,
    text: null,
    instructionAr: "خطوة",
    instructionEn: "Step",
    riskLevel: "low",
    ...overrides,
  };
}

function rect(overrides: Partial<RectSnapshot> = {}): RectSnapshot {
  return { left: 10, top: 20, width: 100, height: 40, ...overrides };
}

describe("guardMode", () => {
  it("locks click and type in guide mode", () => {
    expect(guardMode(step({ type: "click" }), "guide")).toBe("GUIDE_MODE_LOCK");
    expect(guardMode(step({ type: "type" }), "guide")).toBe("GUIDE_MODE_LOCK");
  });

  it("allows highlight, scroll, ask_confirm, done in guide mode", () => {
    expect(guardMode(step({ type: "highlight" }), "guide")).toBeNull();
    expect(guardMode(step({ type: "scroll" }), "guide")).toBeNull();
    expect(guardMode(step({ type: "ask_confirm" }), "guide")).toBeNull();
    expect(guardMode(step({ type: "done" }), "guide")).toBeNull();
  });

  it("never blocks in act mode", () => {
    expect(guardMode(step({ type: "click" }), "act")).toBeNull();
    expect(guardMode(step({ type: "type" }), "act")).toBeNull();
  });
});

describe("parseDesiredChecked", () => {
  it("parses truthy tokens", () => {
    for (const token of ["true", "1", "yes", "on", "checked", " TRUE ", "Yes"]) {
      expect(parseDesiredChecked(token)).toBe(true);
    }
  });

  it("parses falsy tokens", () => {
    for (const token of ["false", "0", "no", "off", "unchecked", " OFF "]) {
      expect(parseDesiredChecked(token)).toBe(false);
    }
  });

  it("returns undefined for anything else (toggle)", () => {
    expect(parseDesiredChecked("")).toBeUndefined();
    expect(parseDesiredChecked("maybe")).toBeUndefined();
    expect(parseDesiredChecked("2")).toBeUndefined();
  });
});

describe("isRectStable", () => {
  it("true for identical rects", () => {
    expect(isRectStable(rect(), rect())).toBe(true);
  });

  it("true within default 1px epsilon", () => {
    expect(isRectStable(rect(), rect({ left: 10.5, top: 19.2, width: 100.9, height: 39.1 }))).toBe(
      true,
    );
  });

  it("false when any axis moves beyond epsilon", () => {
    expect(isRectStable(rect(), rect({ left: 12 }))).toBe(false);
    expect(isRectStable(rect(), rect({ top: 18 }))).toBe(false);
    expect(isRectStable(rect(), rect({ width: 102 }))).toBe(false);
    expect(isRectStable(rect(), rect({ height: 38 }))).toBe(false);
  });

  it("honours a custom epsilon", () => {
    expect(isRectStable(rect(), rect({ top: 23 }), 3)).toBe(true);
    expect(isRectStable(rect(), rect({ top: 23 }), 2)).toBe(false);
  });

  it("false when either snapshot is missing", () => {
    expect(isRectStable(null, rect())).toBe(false);
    expect(isRectStable(rect(), null)).toBe(false);
    expect(isRectStable(undefined, undefined)).toBe(false);
  });
});

describe("scrollBehaviorFor", () => {
  it("uses auto when reduced motion is requested", () => {
    expect(scrollBehaviorFor(true)).toBe("auto");
  });

  it("uses smooth otherwise", () => {
    expect(scrollBehaviorFor(false)).toBe("smooth");
  });
});

describe("guardInteractionState", () => {
  const base = { disabled: false, inert: false, ariaDisabled: false, readOnly: false };

  it("allows a normal interactive target", () => {
    expect(guardInteractionState(base)).toBeNull();
  });

  it("refuses disabled, inert and aria-disabled targets with TARGET_DISABLED", () => {
    expect(guardInteractionState({ ...base, disabled: true })).toBe("TARGET_DISABLED");
    expect(guardInteractionState({ ...base, inert: true })).toBe("TARGET_DISABLED");
    expect(guardInteractionState({ ...base, ariaDisabled: true })).toBe("TARGET_DISABLED");
  });

  it("refuses read-only fields with FIELD_READONLY", () => {
    expect(guardInteractionState({ ...base, readOnly: true })).toBe("FIELD_READONLY");
  });

  it("prefers TARGET_DISABLED over FIELD_READONLY", () => {
    expect(guardInteractionState({ ...base, disabled: true, readOnly: true })).toBe(
      "TARGET_DISABLED",
    );
  });
});

describe("POINTER_SEQUENCE", () => {
  it("dispatches pointerdown, mousedown, pointerup, mouseup, click in order", () => {
    expect(POINTER_SEQUENCE.map((e) => e.type)).toEqual([
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
    ]);
  });

  it("marks down events with buttons=1 and up/click with buttons=0", () => {
    expect(POINTER_SEQUENCE.filter((e) => e.buttons === 1).map((e) => e.type)).toEqual([
      "pointerdown",
      "mousedown",
    ]);
    expect(POINTER_SEQUENCE.filter((e) => e.buttons === 0).map((e) => e.type)).toEqual([
      "pointerup",
      "mouseup",
      "click",
    ]);
  });

  it("uses PointerEvent for pointerdown/pointerup only", () => {
    expect(POINTER_SEQUENCE.filter((e) => e.pointer).map((e) => e.type)).toEqual([
      "pointerdown",
      "pointerup",
    ]);
  });
});

describe("buildPointerSequence", () => {
  const at = { clientX: 120, clientY: 45 };

  it("builds the five events in order at the given coordinates", () => {
    const seq = buildPointerSequence(at);
    expect(seq.map((e) => e.type)).toEqual([
      "pointerdown",
      "mousedown",
      "pointerup",
      "mouseup",
      "click",
    ]);
    for (const e of seq) {
      expect(e.clientX).toBe(120);
      expect(e.clientY).toBe(45);
      expect(e.bubbles).toBe(true);
      expect(e.cancelable).toBe(true);
      expect(e.composed).toBe(true);
      expect(e.button).toBe(0);
    }
  });

  it("sets detail: 1 on mousedown, mouseup and click MouseEvents", () => {
    const seq = buildPointerSequence(at);
    const mouse = seq.filter((e) => !e.pointer);
    expect(mouse.map((e) => e.type)).toEqual(["mousedown", "mouseup", "click"]);
    for (const e of mouse) expect(e.detail).toBe(1);
  });

  it("keeps pointer events as PointerEvents with detail 0 and pointer fields", () => {
    const seq = buildPointerSequence(at);
    const pointer = seq.filter((e) => e.pointer);
    expect(pointer.map((e) => e.type)).toEqual(["pointerdown", "pointerup"]);
    for (const e of pointer) {
      expect(e.detail).toBe(0);
      expect(e.pointerId).toBe(1);
      expect(e.isPrimary).toBe(true);
      expect(e.pointerType).toBe("mouse");
    }
    for (const e of seq.filter((s) => !s.pointer)) {
      expect(e.pointerId).toBeUndefined();
      expect(e.pointerType).toBeUndefined();
    }
  });

  it("keeps buttons=1 on down events and 0 on up/click", () => {
    const seq = buildPointerSequence(at);
    expect(seq.filter((e) => e.buttons === 1).map((e) => e.type)).toEqual([
      "pointerdown",
      "mousedown",
    ]);
    expect(seq.filter((e) => e.buttons === 0).map((e) => e.type)).toEqual([
      "pointerup",
      "mouseup",
      "click",
    ]);
  });
});

describe("EXECUTION_ERROR_CODES", () => {
  it("is the exact closed union of structured error codes", () => {
    expect([...EXECUTION_ERROR_CODES]).toEqual([
      "TARGET_MISSING",
      "TARGET_DETACHED",
      "TARGET_DISABLED",
      "FIELD_READONLY",
      "ELEMENT_COVERED",
      "OPTION_NOT_FOUND",
      "INVALID_VALUE",
      "SENSITIVE_FIELD_BLOCKED",
      "GUIDE_MODE_LOCK",
      "PAGE_DIALOG_BLOCKED",
      "CLICK_FAILED",
      "TYPE_FAILED",
      "UNSUPPORTED_FIELD",
    ]);
  });

  it("has no duplicates and contains PAGE_DIALOG_BLOCKED", () => {
    expect(new Set(EXECUTION_ERROR_CODES).size).toBe(EXECUTION_ERROR_CODES.length);
    expect(EXECUTION_ERROR_CODES).toContain(PAGE_DIALOG_BLOCKED);
  });

  it("is type-compatible with guard return values", () => {
    const code: ExecutionErrorCode | null = guardMode(step({ type: "click" }), "guide");
    expect(code).toBe("GUIDE_MODE_LOCK");
  });
});

describe("strict input value validation", () => {
  it("covers number, date, time and range input types", () => {
    expect([...STRICT_VALUE_INPUT_TYPES]).toEqual(["number", "date", "time", "range"]);
    for (const t of ["number", "date", "time", "range", "NUMBER", "Date"]) {
      expect(isStrictValueInputType(t)).toBe(true);
    }
    for (const t of ["text", "email", "password", "checkbox", "radio", "search", ""]) {
      expect(isStrictValueInputType(t)).toBe(false);
    }
  });

  it("returns null when a strict value sticks verbatim", () => {
    expect(validateAppliedInputValue("number", "42", "42")).toBeNull();
    expect(validateAppliedInputValue("date", "2026-12-19", "2026-12-19")).toBeNull();
    expect(validateAppliedInputValue("time", "14:30", "14:30")).toBeNull();
    expect(validateAppliedInputValue("range", "50", "50")).toBeNull();
  });

  it("returns INVALID_VALUE when the browser rejects or clamps a strict value", () => {
    // number input rejects non-numeric text (value becomes "")
    expect(validateAppliedInputValue("number", "abc", "")).toBe("INVALID_VALUE");
    // date/time inputs reject malformed or out-of-range values
    expect(validateAppliedInputValue("date", "19/12/2026", "")).toBe("INVALID_VALUE");
    expect(validateAppliedInputValue("date", "2026-02-31", "")).toBe("INVALID_VALUE");
    expect(validateAppliedInputValue("time", "25:99", "")).toBe("INVALID_VALUE");
    // range clamps to min/max/step
    expect(validateAppliedInputValue("range", "500", "100")).toBe("INVALID_VALUE");
  });

  it("preserves text/email behavior (no stick check)", () => {
    expect(validateAppliedInputValue("text", "  padded  ", "  padded  ")).toBeNull();
    expect(validateAppliedInputValue("email", "a@b.co", "a@b.co")).toBeNull();
    // Non-strict types never fail the stick check, even if the browser normalized.
    expect(validateAppliedInputValue("email", "A@B.CO", "a@b.co")).toBeNull();
  });

  it("INVALID_VALUE is part of the closed error-code union", () => {
    expect(EXECUTION_ERROR_CODES).toContain("INVALID_VALUE");
  });
});

describe("planScrollSettle", () => {
  it("smooth scroll (guide mode) always waits for two stable frames", () => {
    expect(planScrollSettle(false, true, false)).toEqual({ skip: false, framesRequired: 2 });
    expect(planScrollSettle(false, true, true)).toEqual({ skip: false, framesRequired: 2 });
    expect(planScrollSettle(false, false, true)).toEqual({ skip: false, framesRequired: 2 });
  });

  it("instant scroll that did not move the target skips the frame wait", () => {
    expect(planScrollSettle(true, true, false)).toEqual({ skip: true, framesRequired: 0 });
  });

  it("instant scroll that moved the target needs one stable frame", () => {
    expect(planScrollSettle(true, true, true)).toEqual({ skip: false, framesRequired: 1 });
  });

  it("falls back to two frames when behavior: instant is unsupported", () => {
    expect(planScrollSettle(true, false, false)).toEqual({ skip: false, framesRequired: 2 });
    expect(planScrollSettle(true, false, true)).toEqual({ skip: false, framesRequired: 2 });
  });
});

describe("shouldRetryTargetResolution", () => {
  it("retries once when a target-requiring step misses or detaches", () => {
    for (const type of ["highlight", "scroll", "click", "type"] as const) {
      expect(shouldRetryTargetResolution(step({ type }), null)).toBe(true);
      expect(shouldRetryTargetResolution(step({ type }), { exists: false, connected: false })).toBe(
        true,
      );
      expect(shouldRetryTargetResolution(step({ type }), { exists: true, connected: false })).toBe(
        true,
      );
    }
  });

  it("does not retry when the target resolves live", () => {
    expect(
      shouldRetryTargetResolution(step({ type: "click" }), { exists: true, connected: true }),
    ).toBe(false);
    expect(
      shouldRetryTargetResolution(step({ type: "type" }), { exists: true, connected: true }),
    ).toBe(false);
  });

  it("never retries ask_confirm or done", () => {
    expect(shouldRetryTargetResolution(step({ type: "ask_confirm", targetId: 5 }), null)).toBe(
      false,
    );
    expect(
      shouldRetryTargetResolution(step({ type: "done", targetId: 5 }), {
        exists: false,
        connected: false,
      }),
    ).toBe(false);
  });

  it("does not retry steps without a targetId", () => {
    expect(shouldRetryTargetResolution(step({ type: "click", targetId: null }), null)).toBe(false);
    expect(
      shouldRetryTargetResolution(step({ type: "highlight", targetId: null }), {
        exists: false,
        connected: false,
      }),
    ).toBe(false);
  });
});
