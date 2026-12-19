import { ChevronDown, ChevronRight, History as HistoryIcon, Trash2 } from "lucide-react";
import { useState } from "react";
import { z } from "zod";
import type { Strings } from "@lib/i18n";
import type { Language } from "@lib/schema";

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

const OUTCOME_STYLE: Record<RunHistoryOutcome, string> = {
  DONE: "border-emerald-400/50 bg-emerald-500/15 text-emerald-200",
  ERROR: "border-red-400/60 bg-red-500/15 text-red-200",
  CANCELLED: "border-slate-600/50 bg-slate-800/60 text-slate-400",
};

function outcomeLabel(outcome: RunHistoryOutcome, t: Strings): string {
  if (outcome === "DONE") return t.statusDone;
  if (outcome === "ERROR") return t.statusError;
  return t.historyCancelled;
}

function formatTime(timestamp: number, language: Language): string {
  const date = new Date(timestamp);
  if (Number.isNaN(date.getTime())) return "—";
  try {
    return new Intl.DateTimeFormat(language === "ar" ? "ar" : "en", {
      month: "short",
      day: "numeric",
      hour: "2-digit",
      minute: "2-digit",
    }).format(date);
  } catch {
    return date.toLocaleString();
  }
}

function shortModel(model: string | null): string {
  if (!model) return "—";
  const tail = model.split("/").pop();
  return tail && tail.length > 0 ? tail : model;
}

interface RunHistoryProps {
  entries: RunHistoryEntry[];
  language: Language;
  t: Strings;
  /** True while a run is in flight — picking a prompt is disabled. */
  busy: boolean;
  onPick: (entry: RunHistoryEntry) => void;
  onClear: () => void;
}

export function RunHistory({ entries, language, t, busy, onPick, onClear }: RunHistoryProps) {
  const [open, setOpen] = useState(false);

  return (
    <section
      className="rounded-xl border border-white/10 bg-slate-900/50"
      aria-label={t.historyTitle}
    >
      <div className="flex items-center">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          aria-expanded={open}
          aria-controls="cd-history-panel"
          className="flex min-w-0 flex-1 items-center gap-2 px-3 py-2.5 text-start"
        >
          {open ? (
            <ChevronDown size={14} className="shrink-0 text-slate-400" />
          ) : (
            <ChevronRight size={14} className="shrink-0 text-slate-400" />
          )}
          <HistoryIcon size={13} className="shrink-0 text-sky-300" />
          <span className="min-w-0 truncate text-[12px] font-semibold text-slate-200">
            {t.historyTitle}
          </span>
          <span
            className="rounded-full border border-white/10 bg-white/5 px-1.5 py-px font-mono text-[9px] text-slate-400"
            dir="ltr"
          >
            {entries.length}
          </span>
        </button>
        {entries.length > 0 ? (
          <button
            type="button"
            onClick={onClear}
            title={t.historyClear}
            className="me-2 inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-semibold text-slate-300 transition hover:bg-white/10 hover:text-white"
          >
            <Trash2 size={11} />
            {t.historyClear}
          </button>
        ) : null}
      </div>

      {open ? (
        <div id="cd-history-panel" className="border-t border-white/10 px-2.5 py-2.5">
          {entries.length === 0 ? (
            <p className="px-0.5 py-1 text-[11px] text-slate-500">{t.historyEmpty}</p>
          ) : (
            <ol className="space-y-1.5">
              {entries.map((entry) => {
                const canPick = !busy && entry.prompt.length > 0;
                const modeLabel = entry.mode === "act" ? t.historyAct : t.historyGuide;
                const latency = entry.latencyMs === null ? "—" : `${entry.latencyMs} ms`;
                return (
                  <li key={entry.id}>
                    <button
                      type="button"
                      onClick={() => onPick(entry)}
                      disabled={!canPick}
                      title={entry.prompt ? `${t.historyPickHint}: ${entry.prompt}` : t.historyPromptMissing}
                      className="w-full rounded-lg border border-white/10 bg-white/[0.03] px-2.5 py-2 text-start transition hover:border-white/20 hover:bg-white/[0.06] disabled:cursor-default disabled:opacity-70 disabled:hover:border-white/10 disabled:hover:bg-white/[0.03]"
                    >
                      <span className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[10px] text-slate-500" dir="ltr">
                          {formatTime(entry.timestamp, language)}
                        </span>
                        <span
                          className={`rounded-full border px-1.5 py-px text-[9px] font-semibold ${
                            entry.mode === "act"
                              ? "border-sky-400/40 bg-sky-500/10 text-sky-200"
                              : "border-cyan-400/40 bg-cyan-500/10 text-cyan-200"
                          }`}
                        >
                          {modeLabel}
                        </span>
                        <span
                          className={`ms-auto rounded-full border px-1.5 py-px text-[9px] font-semibold ${OUTCOME_STYLE[entry.state]}`}
                        >
                          {outcomeLabel(entry.state, t)}
                        </span>
                      </span>
                      <span
                        className={`mt-1 block truncate text-[11px] leading-snug ${
                          entry.prompt ? "text-slate-100" : "italic text-slate-500"
                        }`}
                        dir="auto"
                      >
                        {entry.prompt || t.historyPromptMissing}
                      </span>
                      <span className="mt-1 flex items-center gap-1.5 text-[10px] text-slate-500">
                        <span className="min-w-0 truncate font-mono" dir="ltr">
                          {shortModel(entry.model)}
                        </span>
                        <span aria-hidden="true">·</span>
                        <span className="shrink-0 font-mono" dir="ltr">
                          {entry.stepsDone}/{entry.totalSteps}
                        </span>
                        <span className="shrink-0">{t.historySteps}</span>
                        <span className="ms-auto shrink-0 font-mono text-slate-400" dir="ltr">
                          {latency}
                        </span>
                      </span>
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
        </div>
      ) : null}
    </section>
  );
}
