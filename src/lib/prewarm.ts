/**
 * Speculative prewarm bookkeeping (R25 cache lane).
 *
 * `PREWARM` attaches the content script to the active tab when the user
 * focuses the prompt box or starts dictating, so the (measured ~100 ms)
 * `scripting.executeScript` injection no longer sits on the submit critical
 * path. A prewarm record is only trusted for the same tab + URL and for a
 * short TTL; anything else falls back to the normal attach path. Prewarming
 * never extracts the DOM, never caches page data and never acts — the DOM
 * snapshot, Safety Gate and plan cache are all unchanged.
 */
export const PREWARM_TTL_MS = 15_000;

export interface PrewarmRecord {
  tabId: number;
  url: string;
  /** Wall-clock ms when the content script attach completed. */
  at: number;
}

/**
 * True when a completed prewarm may be used for a run on (tabId, url) at
 * `now`: same tab, identical URL (so SPA/hash navigation invalidates), and
 * not older than the TTL.
 */
export function isFreshPrewarm(
  record: PrewarmRecord | null,
  tabId: number,
  url: string | undefined,
  now: number,
  ttlMs: number = PREWARM_TTL_MS,
): boolean {
  if (record === null) return false;
  if (!url) return false;
  if (record.tabId !== tabId) return false;
  if (record.url !== url) return false;
  const age = now - record.at;
  return age >= 0 && age <= ttlMs;
}
