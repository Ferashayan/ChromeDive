import type { AgentPlan, StepRuntime } from "./schema";

/**
 * Live issue log — a small, persistent ring buffer of things that went wrong
 * or slow during real (live) use, so the user can copy/export them from
 * Settings → Diagnostics after a session.
 *
 * Three categories:
 *  - `error`     — a run failed (planning error, permission/URL error, origin
 *                  change, step execution error, blocking dialog).
 *  - `long`      — a slow response: plan latency, time-to-first-action, or the
 *                  whole run exceeded the thresholds below.
 *  - `wrong_act` — an action that did not do what it should: executed step
 *                  produced no visible change, target missing/detached/changed.
 *
 * Stored ONLY in `chrome.storage.local` (never sent anywhere), capped at
 * `LIVE_LOG_MAX_ENTRIES` entries, each bounded in size (raw plan JSON is
 * truncated). The storage backend is injected so the store is unit-testable.
 */

export const LIVE_LOG_STORAGE_KEY = "chromedive_live_log_v1" as const;
export const LIVE_LOG_MAX_ENTRIES = 100;
/** Plan (model response) latency at or above this is logged as a long response. */
export const LONG_PLAN_MS = 5000;
/** Time from plan request to first action at or above this is logged as long. */
export const LONG_FIRST_ACTION_MS = 4000;
/** Whole-run wall time at or above this is logged as a long response. */
export const LONG_RUN_MS = 8000;
export const RAW_PLAN_MAX_CHARS = 6000;
export const PAGE_MAX_CHARS = 240;
export const PROMPT_MAX_CHARS = 1000;
export const DETAIL_MAX_CHARS = 600;

export type LiveLogCategory = "error" | "long" | "wrong_act";

export interface LiveLogEntry {
  id: string;
  /** ISO timestamp when the issue was recorded. */
  at: string;
  category: LiveLogCategory;
  /** Machine-readable subtype, e.g. "run_error", "step_error", "slow_plan", "no_visible_change". */
  kind: string;
  code: string;
  message: string;
  prompt: string;
  mode: string;
  model: string | null;
  /** Origin + pathname only (query/hash stripped), bounded. */
  page: string | null;
  stepIndex: number | null;
  /** Compact step description, e.g. `click #3 text="Delete"`. */
  step: string | null;
  targetLabel: string | null;
  planLatencyMs: number | null;
  firstActionMs: number | null;
  totalMs: number | null;
  detail: string | null;
  /** e.g. `0:click#3 done(OK) | 1:done done(PLAN_COMPLETE)` */
  stepsSummary: string | null;
  /** Raw model plan JSON, truncated to RAW_PLAN_MAX_CHARS. */
  rawPlanJson: string | null;
}

export type LiveLogEntryInput = Partial<Omit<LiveLogEntry, "id" | "at" | "category" | "kind">> & {
  category: LiveLogCategory;
  kind: string;
};

/** Minimal storage surface (`chrome.storage.local`-compatible). */
export interface LiveLogStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

export function truncateText(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, Math.max(0, max - 1))}…`;
}

/** Origin + pathname only — query strings and hashes are never logged. */
export function sanitizePageForLog(rawUrl: string | null | undefined): string | null {
  if (!rawUrl) return null;
  const trimmed = rawUrl.trim();
  if (!trimmed) return null;
  try {
    const parsed = new URL(trimmed);
    // Non-standard schemes (chrome://, about:, data:) have origin "null".
    if (!parsed.origin || parsed.origin === "null") {
      return truncateText(trimmed.split(/[?#]/)[0] ?? trimmed, PAGE_MAX_CHARS);
    }
    const path = parsed.pathname === "/" ? "" : parsed.pathname;
    return truncateText(`${parsed.origin}${path}`, PAGE_MAX_CHARS);
  } catch {
    return truncateText(trimmed.split(/[?#]/)[0] ?? trimmed, PAGE_MAX_CHARS);
  }
}

/** Compact, human-readable step description for the log. */
export function describeStepForLog(
  step: { type: string; targetId: number | null; text?: string | null } | null | undefined,
): string | null {
  if (!step) return null;
  const target = step.targetId !== null && step.targetId !== undefined ? ` #${step.targetId}` : "";
  const text =
    typeof step.text === "string" && step.text.length > 0
      ? ` text=${JSON.stringify(truncateText(step.text, 60))}`
      : "";
  return `${step.type}${target}${text}`;
}

/** One-line summary of the plan's step runtime statuses for the log. */
export function summarizeStepsForLog(
  steps: readonly StepRuntime[],
  plan: AgentPlan | null,
): string | null {
  if (steps.length === 0) return null;
  const parts = steps.map((runtime) => {
    const step = plan?.steps[runtime.index];
    const what = step ? `${step.type}${step.targetId !== null ? `#${step.targetId}` : ""}` : "?";
    const reason = runtime.reasonCode ? `(${runtime.reasonCode})` : "";
    return `${runtime.index}:${what} ${runtime.status}${reason}`;
  });
  return truncateText(parts.join(" | "), 800);
}

export function isSlowPlan(latencyMs: number | null | undefined): boolean {
  return typeof latencyMs === "number" && Number.isFinite(latencyMs) && latencyMs >= LONG_PLAN_MS;
}

export function isSlowFirstAction(firstActionMs: number | null | undefined): boolean {
  return (
    typeof firstActionMs === "number" &&
    Number.isFinite(firstActionMs) &&
    firstActionMs >= LONG_FIRST_ACTION_MS
  );
}

export function isSlowRun(totalMs: number | null | undefined): boolean {
  return typeof totalMs === "number" && Number.isFinite(totalMs) && totalMs >= LONG_RUN_MS;
}

/** Keep only the newest `LIVE_LOG_MAX_ENTRIES` entries (pure). */
export function capLiveLogEntries<T>(entries: readonly T[]): T[] {
  if (entries.length <= LIVE_LOG_MAX_ENTRIES) return [...entries];
  return entries.slice(entries.length - LIVE_LOG_MAX_ENTRIES);
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function str(value: unknown, fallback = ""): string {
  return typeof value === "string" ? value : fallback;
}

function numOrNull(value: unknown): number | null {
  return typeof value === "number" && Number.isFinite(value) ? value : null;
}

/** Tolerant parser for stored entries (ignores corrupt rows). */
export function parseStoredLiveLog(raw: unknown): LiveLogEntry[] {
  let candidate: unknown = raw;
  if (typeof raw === "string") {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  const list = isRecord(candidate) && Array.isArray(candidate.entries) ? candidate.entries : candidate;
  if (!Array.isArray(list)) return [];
  const out: LiveLogEntry[] = [];
  for (const item of list) {
    if (!isRecord(item)) continue;
    const category = item.category;
    if (category !== "error" && category !== "long" && category !== "wrong_act") continue;
    out.push({
      id: str(item.id, "unknown"),
      at: str(item.at),
      category,
      kind: str(item.kind, "unknown"),
      code: str(item.code),
      message: str(item.message),
      prompt: str(item.prompt),
      mode: str(item.mode),
      model: typeof item.model === "string" ? item.model : null,
      page: typeof item.page === "string" ? item.page : null,
      stepIndex: numOrNull(item.stepIndex),
      step: typeof item.step === "string" ? item.step : null,
      targetLabel: typeof item.targetLabel === "string" ? item.targetLabel : null,
      planLatencyMs: numOrNull(item.planLatencyMs),
      firstActionMs: numOrNull(item.firstActionMs),
      totalMs: numOrNull(item.totalMs),
      detail: typeof item.detail === "string" ? item.detail : null,
      stepsSummary: typeof item.stepsSummary === "string" ? item.stepsSummary : null,
      rawPlanJson: typeof item.rawPlanJson === "string" ? item.rawPlanJson : null,
    });
  }
  return capLiveLogEntries(out);
}

function newEntryId(): string {
  try {
    if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") {
      return crypto.randomUUID();
    }
  } catch {
    /* fall through */
  }
  return `ll-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 8)}`;
}

/** Build a bounded, fully populated log entry from a partial input (pure). */
export function makeLiveLogEntry(
  input: LiveLogEntryInput,
  now: Date = new Date(),
): LiveLogEntry {
  const rawPlan = input.rawPlanJson ?? null;
  return {
    id: newEntryId(),
    at: now.toISOString(),
    category: input.category,
    kind: input.kind,
    code: truncateText(input.code ?? "", 80),
    message: truncateText(input.message ?? "", 300),
    prompt: truncateText(input.prompt ?? "", PROMPT_MAX_CHARS),
    mode: input.mode ?? "",
    model: input.model ?? null,
    page: input.page ?? null,
    stepIndex: input.stepIndex ?? null,
    step: input.step ?? null,
    targetLabel: input.targetLabel ? truncateText(input.targetLabel, 160) : null,
    planLatencyMs: input.planLatencyMs ?? null,
    firstActionMs: input.firstActionMs ?? null,
    totalMs: input.totalMs ?? null,
    detail: input.detail ? truncateText(input.detail, DETAIL_MAX_CHARS) : null,
    stepsSummary: input.stepsSummary ?? null,
    rawPlanJson: rawPlan ? truncateText(rawPlan, RAW_PLAN_MAX_CHARS) : null,
  };
}

/** Pretty JSON export of the log for copy/download. */
export function formatLiveLogExport(entries: readonly LiveLogEntry[]): string {
  return JSON.stringify({ exportedAt: new Date().toISOString(), count: entries.length, entries }, null, 2);
}

/**
 * Serialized, race-safe store over `chrome.storage.local`. Reads and writes are
 * chained so concurrent appends cannot overwrite each other.
 */
export class LiveLogStore {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(
    private readonly storage: LiveLogStorage,
    private readonly now: () => Date = () => new Date(),
    private readonly warn: (entry: LiveLogEntry) => void = defaultWarn,
  ) {}

  async read(): Promise<LiveLogEntry[]> {
    try {
      const stored = await this.storage.get(LIVE_LOG_STORAGE_KEY);
      return parseStoredLiveLog(stored?.[LIVE_LOG_STORAGE_KEY]);
    } catch {
      return [];
    }
  }

  append(input: LiveLogEntryInput): Promise<LiveLogEntry | null> {
    const entry = makeLiveLogEntry(input, this.now());
    const task = this.chain.then(async () => {
      try {
        const existing = await this.read();
        const next = capLiveLogEntries([...existing, entry]);
        await this.storage.set({ [LIVE_LOG_STORAGE_KEY]: { version: 1, entries: next } });
        return entry;
      } catch {
        return null;
      }
    });
    this.chain = task.catch(() => undefined);
    // Devtools visibility: every recorded issue is also mirrored to the console.
    try {
      this.warn(entry);
    } catch {
      /* ignore */
    }
    return task;
  }

  clear(): Promise<void> {
    const task = this.chain.then(async () => {
      try {
        await this.storage.remove(LIVE_LOG_STORAGE_KEY);
      } catch {
        /* ignore */
      }
    });
    this.chain = task.catch(() => undefined);
    return task;
  }
}

function defaultWarn(entry: LiveLogEntry): void {
  // eslint-disable-next-line no-console
  console.warn(`[ChromeDive live-log] ${entry.category}/${entry.kind} ${entry.code}`, entry.message);
}
