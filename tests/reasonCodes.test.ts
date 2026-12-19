import { describe, expect, it } from "vitest";
import { EN, AR, getStrings } from "@lib/i18n";
import {
  REASON_CODE_KEYS,
  getReasonCodeKey,
  reasonCodeLabel,
} from "@lib/reasonCodes";
import { EXECUTION_ERROR_CODES } from "@lib/executor";

describe("reasonCodeLabel", () => {
  it("returns readable EN labels for known codes", () => {
    const t = getStrings("en");
    expect(reasonCodeLabel("SENSITIVE_KEYWORD", t)).toBe("Sensitive action — needs confirmation");
    expect(reasonCodeLabel("GUIDE_MODE_LOCK", t)).toBe("Blocked in Guide Me mode");
    expect(reasonCodeLabel("TARGET_DISABLED", t)).toBe("Target is disabled");
    expect(reasonCodeLabel("NO_VISIBLE_CHANGE", t)).toBe("No visible change");
    expect(reasonCodeLabel("USER_SKIPPED", t)).toBe("Skipped by you");
    expect(reasonCodeLabel("OK", t)).toBe("Done");
  });

  it("returns readable AR labels for known codes", () => {
    const t = getStrings("ar");
    const label = reasonCodeLabel("SENSITIVE_KEYWORD", t);
    expect(label).toBe(AR.reasonSensitiveKeyword);
    expect(label).not.toBe("SENSITIVE_KEYWORD");
    expect(reasonCodeLabel("GUIDE_MODE_LOCK", t)).toBe(AR.reasonGuideModeLock);
    expect(reasonCodeLabel("OK", t)).toBe(AR.reasonOk);
  });

  it("falls back to the raw code for unknown codes", () => {
    const t = getStrings("en");
    expect(reasonCodeLabel("SOME_FUTURE_CODE", t)).toBe("SOME_FUTURE_CODE");
    expect(reasonCodeLabel("SOME_FUTURE_CODE", getStrings("ar"))).toBe("SOME_FUTURE_CODE");
    expect(getReasonCodeKey("SOME_FUTURE_CODE")).toBeNull();
  });

  it("does not resolve prototype keys as known codes", () => {
    const t = getStrings("en");
    expect(reasonCodeLabel("toString", t)).toBe("toString");
    expect(reasonCodeLabel("constructor", t)).toBe("constructor");
    expect(getReasonCodeKey("__proto__")).toBeNull();
  });

  it("returns null for empty or missing codes", () => {
    const t = getStrings("en");
    expect(reasonCodeLabel(null, t)).toBeNull();
    expect(reasonCodeLabel(undefined, t)).toBeNull();
    expect(reasonCodeLabel("", t)).toBeNull();
  });

  it("has a non-empty, distinct-from-code label in EN and AR for every mapped code", () => {
    for (const [code, key] of Object.entries(REASON_CODE_KEYS)) {
      expect(getReasonCodeKey(code)).toBe(key);
      const en = EN[key];
      const ar = AR[key];
      expect(en.length, `EN label for ${code}`).toBeGreaterThan(0);
      expect(ar.length, `AR label for ${code}`).toBeGreaterThan(0);
      expect(en, `EN label for ${code}`).not.toBe(code);
      expect(ar, `AR label for ${code}`).not.toBe(code);
    }
  });

  it("covers every executor error code", () => {
    for (const code of EXECUTION_ERROR_CODES) {
      expect(getReasonCodeKey(code), `missing label for ${code}`).not.toBeNull();
    }
  });

  it("covers every Safety Gate and state-machine step reason code", () => {
    const codes = [
      "OK",
      "ALLOWED",
      "READ_ONLY_STEP",
      "ASK_CONFIRM_STEP",
      "PLAN_COMPLETE",
      "GUIDE_MODE_LOCK",
      "SENSITIVE_FIELD_BLOCKED",
      "HIGH_RISK_STEP",
      "SENSITIVE_KEYWORD",
      "SPOOFED_LABEL_ATTR",
      "SENSITIVE_FIELD_FOCUS",
      "SENSITIVE_VALUE",
      "TARGET_DISABLED",
      "TARGET_HIDDEN",
      "TARGET_REQUIRED",
      "TARGET_MISSING_OR_DETACHED",
      "USER_SKIPPED",
      "TARGET_CHANGED",
      "NO_VISIBLE_CHANGE",
      "ORIGIN_CHANGED",
      "PAGE_DIALOG_BLOCKED",
    ];
    for (const code of codes) {
      expect(getReasonCodeKey(code), `missing label for ${code}`).not.toBeNull();
    }
  });
});
