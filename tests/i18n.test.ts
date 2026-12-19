import { describe, expect, it } from "vitest";
import { AR, EN, getStrings } from "@lib/i18n";
import { REASON_CODE_KEYS } from "@lib/reasonCodes";

/**
 * Legitimate AR values that intentionally contain no Arabic characters:
 * - state*: technical state-machine identifiers rendered as compact status badges
 *   (kept in English so they match logs / trace output).
 * - placeholder / shortcut tokens: literal technical strings (keys, URLs, key combos).
 */
const AR_NON_ARABIC_ALLOWLIST: ReadonlySet<string> = new Set([
  "stateIdle",
  "statePerceiving",
  "statePlanning",
  "stateAwaitingConfirm",
  "stateExecuting",
  "stateVerifying",
  "stateDone",
  "stateError",
  "apiKeyPlaceholder",
  "apiBaseUrlPlaceholder",
  "shortcutPlanKey",
  "shortcutEscKey",
]);

const ARABIC_CHAR = /[؀-ۿ]/;

describe("i18n parity (EN ↔ AR)", () => {
  it("EN and AR dictionaries have exactly the same key set", () => {
    const enKeys = Object.keys(EN).sort();
    const arKeys = Object.keys(AR).sort();
    expect(arKeys).toEqual(enKeys);
  });

  it("has no empty or whitespace-only values in either dictionary", () => {
    const emptyEn = Object.entries(EN).filter(
      ([, value]) => typeof value !== "string" || value.trim().length === 0,
    );
    const emptyAr = Object.entries(AR).filter(
      ([, value]) => typeof value !== "string" || value.trim().length === 0,
    );
    expect(emptyEn).toEqual([]);
    expect(emptyAr).toEqual([]);
  });

  it("contains every key referenced by REASON_CODE_KEYS in both dictionaries", () => {
    const missingEn: string[] = [];
    const missingAr: string[] = [];
    for (const key of Object.values(REASON_CODE_KEYS)) {
      if (!Object.prototype.hasOwnProperty.call(EN, key)) missingEn.push(key);
      if (!Object.prototype.hasOwnProperty.call(AR, key)) missingAr.push(key);
    }
    expect(missingEn).toEqual([]);
    expect(missingAr).toEqual([]);
  });

  it("has at least one Arabic character in every AR value (except allow-listed technical tokens)", () => {
    const untranslated = Object.entries(AR)
      .filter(([key, value]) => {
        if (AR_NON_ARABIC_ALLOWLIST.has(key)) return false;
        return !ARABIC_CHAR.test(value);
      })
      .map(([key]) => key);
    expect(untranslated).toEqual([]);
  });

  it("allow-list entries actually exist in AR (stale allow-list guard)", () => {
    const stale = [...AR_NON_ARABIC_ALLOWLIST].filter(
      (key) => !Object.prototype.hasOwnProperty.call(AR, key),
    );
    expect(stale).toEqual([]);
  });

  it("getStrings('ar') returns the AR dictionary and getStrings('en') the EN dictionary", () => {
    const ar = getStrings("ar");
    const en = getStrings("en");
    expect(ar).toBe(AR);
    expect(en).toEqual(EN);
    expect(en).not.toBe(AR);
    // Returned EN copy is a fresh object (mutating it must not leak into EN).
    en.tagline = "mutated";
    expect(EN.tagline).not.toBe("mutated");
  });
});
