import { z } from "zod";

/**
 * Data model + persistence helpers for the Side Panel run history.
 *
 * Kept separate from `RunHistory.tsx` (the lazy-loaded UI) so the App shell can
 * read/write history without statically pulling the list rendering into the
 * initial side-panel chunk.
 */

/** storage.local key holding the most recent completed runs (panel-local). */
export const HISTORY_STORAGE_KEY = "chromedive_history" as const;
/** Maximum number of completed runs kept. */
export const HISTORY_LIMIT = 8;
/** Prompt characters persisted per run (only the user's own prompt, never page content). */
export const HISTORY_PROMPT_MAX = 300;

const HistoryEntrySchema = z.object({
  id: z.string().min(1).max(64),
  prompt: z.string().max(HISTORY_PROMPT_MAX),
  mode: z.enum(["guide", "act"]),
  state: z.enum(["DONE", "ERROR", "CANCELLED"]),
  model: z.string().max(160).nullable(),
  latencyMs: z.number().int().nonnegative().nullable(),
  elementCount: z.number().int().nonnegative(),
  stepsDone: z.number().int().nonnegative(),
  totalSteps: z.number().int().nonnegative(),
  timestamp: z.number().int().nonnegative(),
});

export type RunHistoryEntry = z.infer<typeof HistoryEntrySchema>;
export type RunHistoryOutcome = RunHistoryEntry["state"];

/** Tolerant loader: drops malformed entries and caps the list length. */
export function parseHistory(raw: unknown): RunHistoryEntry[] {
  if (!Array.isArray(raw)) return [];
  const entries: RunHistoryEntry[] = [];
  for (const item of raw) {
    const parsed = HistoryEntrySchema.safeParse(item);
    if (parsed.success) entries.push(parsed.data);
    if (entries.length >= HISTORY_LIMIT) break;
  }
  return entries;
}

/** Generates a collision-resistant id without depending on a secure context. */
export function makeHistoryId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through */
  }
  return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`;
}
