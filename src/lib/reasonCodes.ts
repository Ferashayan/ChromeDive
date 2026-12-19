import type { Strings, UiKey } from "./i18n";

/**
 * Maps deterministic step reason codes (Safety Gate, executor, state machine)
 * to short human-readable i18n keys. Unknown codes fall back to the raw code.
 */
export const REASON_CODE_KEYS: Readonly<Record<string, UiKey>> = {
  OK: "reasonOk",
  ALLOWED: "reasonAllowed",
  READ_ONLY_STEP: "reasonReadOnlyStep",
  ASK_CONFIRM_STEP: "reasonAskConfirmStep",
  PLAN_COMPLETE: "reasonPlanComplete",
  GUIDE_MODE_LOCK: "reasonGuideModeLock",
  SENSITIVE_FIELD_BLOCKED: "reasonSensitiveFieldBlocked",
  HIGH_RISK_STEP: "reasonHighRiskStep",
  SENSITIVE_KEYWORD: "reasonSensitiveKeyword",
  SPOOFED_LABEL_ATTR: "reasonSpoofedLabelAttr",
  SENSITIVE_FIELD_FOCUS: "reasonSensitiveFieldFocus",
  SENSITIVE_VALUE: "reasonSensitiveValue",
  TARGET_DISABLED: "reasonTargetDisabled",
  TARGET_HIDDEN: "reasonTargetHidden",
  TARGET_REQUIRED: "reasonTargetRequired",
  TARGET_MISSING_OR_DETACHED: "reasonTargetMissingOrDetached",
  USER_SKIPPED: "reasonUserSkipped",
  TARGET_CHANGED: "reasonTargetChanged",
  NO_VISIBLE_CHANGE: "reasonNoVisibleChange",
  ORIGIN_CHANGED: "reasonOriginChanged",
  PAGE_DIALOG_BLOCKED: "reasonPageDialogBlocked",
  TARGET_MISSING: "reasonTargetMissing",
  TARGET_DETACHED: "reasonTargetDetached",
  FIELD_READONLY: "reasonFieldReadonly",
  ELEMENT_COVERED: "reasonElementCovered",
  OPTION_NOT_FOUND: "reasonOptionNotFound",
  INVALID_VALUE: "reasonInvalidValue",
  CLICK_FAILED: "reasonClickFailed",
  TYPE_FAILED: "reasonTypeFailed",
  UNSUPPORTED_FIELD: "reasonUnsupportedField",
  EXECUTION_FAILED: "reasonExecutionFailed",
};

/** Returns the i18n key for a known reason code, or null for unknown codes. */
export function getReasonCodeKey(code: string): UiKey | null {
  if (!Object.prototype.hasOwnProperty.call(REASON_CODE_KEYS, code)) return null;
  return REASON_CODE_KEYS[code] ?? null;
}

/**
 * Human-readable label for a reason code in the active language.
 * Unknown codes fall back to the raw code itself; empty input returns null.
 */
export function reasonCodeLabel(
  code: string | null | undefined,
  t: Strings,
): string | null {
  if (typeof code !== "string" || code.length === 0) return null;
  const key = getReasonCodeKey(code);
  return key ? t[key] : code;
}
