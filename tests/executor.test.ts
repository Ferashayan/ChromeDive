import { describe, expect, it } from "vitest";
import {
  EXECUTION_ERROR_CODES,
  PAGE_DIALOG_BLOCKED,
  POINTER_SEQUENCE,
  buildPointerSequence,
  guardInteractionState,
  guardMode,
  isRectStable,
  parseDesiredChecked,
  scrollBehaviorFor,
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
