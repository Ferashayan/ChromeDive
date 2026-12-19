/**
 * R25 cache lane — speculative prewarm freshness rules.
 * A prewarm only skips the content-script attach for the exact same tab and
 * URL within a short TTL; everything else falls back to the normal attach.
 */
import { describe, expect, it } from "vitest";
import { PREWARM_TTL_MS, isFreshPrewarm, type PrewarmRecord } from "@lib/prewarm";

const record: PrewarmRecord = { tabId: 7, url: "https://shop.example.com/cart", at: 10_000 };

describe("isFreshPrewarm", () => {
  it("accepts the same tab + URL within the TTL (inclusive boundary)", () => {
    expect(isFreshPrewarm(record, 7, record.url, 10_000)).toBe(true);
    expect(isFreshPrewarm(record, 7, record.url, 10_000 + PREWARM_TTL_MS)).toBe(true);
  });

  it("rejects once the TTL has elapsed", () => {
    expect(isFreshPrewarm(record, 7, record.url, 10_000 + PREWARM_TTL_MS + 1)).toBe(false);
  });

  it("rejects a different tab id", () => {
    expect(isFreshPrewarm(record, 8, record.url, 10_001)).toBe(false);
  });

  it("rejects a different URL (navigation, SPA route or hash change)", () => {
    expect(isFreshPrewarm(record, 7, "https://shop.example.com/checkout", 10_001)).toBe(false);
    expect(isFreshPrewarm(record, 7, `${record.url}#top`, 10_001)).toBe(false);
    expect(isFreshPrewarm(record, 7, "https://evil.example.com/cart", 10_001)).toBe(false);
  });

  it("rejects a hidden/unknown URL and a missing record", () => {
    expect(isFreshPrewarm(record, 7, undefined, 10_001)).toBe(false);
    expect(isFreshPrewarm(record, 7, "", 10_001)).toBe(false);
    expect(isFreshPrewarm(null, 7, record.url, 10_001)).toBe(false);
  });

  it("rejects a record from the future (clock skew / corrupt timestamp)", () => {
    expect(isFreshPrewarm(record, 7, record.url, 9_999)).toBe(false);
  });

  it("honours a custom TTL", () => {
    expect(isFreshPrewarm(record, 7, record.url, 11_000, 500)).toBe(false);
    expect(isFreshPrewarm(record, 7, record.url, 10_500, 500)).toBe(true);
  });
});
