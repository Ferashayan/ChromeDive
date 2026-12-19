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
/** Maximum safety audit events kept per run. */
export const SAFETY_EVENTS_PER_RUN = 20;
/** Maximum characters kept for a safety event's human-readable label. */
export const SAFETY_EVENT_LABEL_MAX = 80;
/** Maximum characters kept for a safety event's origin. */
export const SAFETY_EVENT_ORIGIN_MAX = 120;
/** Maximum characters kept for a safety event's reason code. */
export const SAFETY_EVENT_CODE_MAX = 64;
/** Maximum characters kept for a safety event's step type. */
export const SAFETY_EVENT_STEP_TYPE_MAX = 32;

export const SafetyEventKindSchema = z.enum(["confirm", "blocked", "skipped"]);
export type SafetyEventKind = z.infer<typeof SafetyEventKindSchema>;

/**
 * One entry in the per-run safety audit trail: a Safety Gate confirmation the
 * user was shown, or a step the gate/executor blocked or skipped. Deliberately
 * carries only metadata (no typed values, no page content).
 */
export const SafetyEventSchema = z.object({
  id: z.string().min(1).max(64),
  timestamp: z.number().int().nonnegative(),
  kind: SafetyEventKindSchema,
  reasonCode: z.string().min(1).max(SAFETY_EVENT_CODE_MAX),
  label: z.string().max(SAFETY_EVENT_LABEL_MAX),
  origin: z.string().max(SAFETY_EVENT_ORIGIN_MAX),
  stepType: z.string().max(SAFETY_EVENT_STEP_TYPE_MAX),
});
export type SafetyEvent = z.infer<typeof SafetyEventSchema>;

export interface SafetyCounts {
  confirm: number;
  blocked: number;
  skipped: number;
  total: number;
}

/** Tolerant per-event sanitizer: drops malformed events and caps the list. */
const SafetyEventsSchema = z.preprocess(
  (raw) => {
    if (!Array.isArray(raw)) return [];
    const out: unknown[] = [];
    for (const item of raw) {
      if (SafetyEventSchema.safeParse(item).success) out.push(item);
      if (out.length >= SAFETY_EVENTS_PER_RUN) break;
    }
    return out;
  },
  z.array(SafetyEventSchema).max(SAFETY_EVENTS_PER_RUN),
);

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
  /** Safety audit trail captured for this run (may be empty for older entries). */
  safetyEvents: SafetyEventsSchema,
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

/* -------------------------------------------------------------------------- */
/*  Safety audit trail helpers (pure — unit-tested)                           */
/* -------------------------------------------------------------------------- */

function clampText(value: string, max: number): string {
  const trimmed = value.trim();
  return trimmed.length > max ? trimmed.slice(0, max) : trimmed;
}

/** Minimal step shape needed to derive blocked/skipped audit events. */
export interface SafetyStepInput {
  index: number;
  status: string;
  reasonCode: string | null;
}

/** Minimal pending-confirm shape captured while a run awaits the user. */
export interface SafetyConfirmInput {
  stepIndex: number;
  reasonCode: string;
  label: string;
  origin: string | null;
  stepType: string;
}

/** Minimal plan-step shape used for labels/step types of blocked steps. */
export interface SafetyPlanStepInput {
  type: string;
  instructionEn?: string;
}

/**
 * Builds the safety audit trail for a finished run from its step runtimes and
 * the confirmations the panel actually displayed. Deterministic apart from the
 * generated event ids and timestamp (both injectable via `now` for tests).
 */
export function buildSafetyEvents(
  steps: ReadonlyArray<SafetyStepInput>,
  confirms: ReadonlyArray<SafetyConfirmInput>,
  planSteps: ReadonlyArray<SafetyPlanStepInput> = [],
  fallbackOrigin: string | null = null,
  now: number = Date.now(),
): SafetyEvent[] {
  const origin = clampText(fallbackOrigin ?? "", SAFETY_EVENT_ORIGIN_MAX);
  const ordered: Array<{ order: number; event: SafetyEvent }> = [];

  // Confirmations first so they sort before a same-index terminal step event
  // (e.g. confirm then USER_SKIPPED) thanks to the stable sort below.
  for (const confirm of confirms) {
    const reasonCode = clampText(confirm.reasonCode, SAFETY_EVENT_CODE_MAX);
    if (!reasonCode) continue;
    ordered.push({
      order: confirm.stepIndex,
      event: {
        id: makeHistoryId(),
        timestamp: now,
        kind: "confirm",
        reasonCode,
        label: clampText(confirm.label, SAFETY_EVENT_LABEL_MAX),
        origin: clampText(confirm.origin ?? "", SAFETY_EVENT_ORIGIN_MAX),
        stepType: clampText(confirm.stepType, SAFETY_EVENT_STEP_TYPE_MAX),
      },
    });
  }

  for (const step of steps) {
    if (step.status !== "blocked" && step.status !== "skipped") continue;
    const planStep = planSteps[step.index];
    const instruction = planStep?.instructionEn ?? "";
    const label = instruction.trim().length > 0 ? instruction : `Step ${step.index + 1}`;
    ordered.push({
      order: step.index,
      event: {
        id: makeHistoryId(),
        timestamp: now,
        kind: step.status,
        reasonCode: clampText(step.reasonCode ?? "", SAFETY_EVENT_CODE_MAX) || "UNKNOWN",
        label: clampText(label, SAFETY_EVENT_LABEL_MAX),
        origin,
        stepType: clampText(planStep?.type ?? "", SAFETY_EVENT_STEP_TYPE_MAX),
      },
    });
  }

  ordered.sort((a, b) => a.order - b.order);
  return ordered.slice(0, SAFETY_EVENTS_PER_RUN).map((item) => item.event);
}

/** Counts audit events by kind for the compact RunHistory summary line. */
export function summarizeSafetyEvents(events: ReadonlyArray<SafetyEvent>): SafetyCounts {
  const counts: SafetyCounts = { confirm: 0, blocked: 0, skipped: 0, total: 0 };
  for (const event of events) {
    counts[event.kind] += 1;
    counts.total += 1;
  }
  return counts;
}
