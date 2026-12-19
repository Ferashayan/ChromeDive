import { ChevronDown, ChevronRight, History as HistoryIcon, ShieldCheck, Trash2 } from "lucide-react";
import { useState } from "react";
import type { Strings } from "@lib/i18n";
import type { Language } from "@lib/schema";
import {
  summarizeSafetyEvents,
  type RunHistoryEntry,
  type RunHistoryOutcome,
  type SafetyEvent,
  type SafetyEventKind,
} from "./runHistoryModel";

// Re-exported for callers that import the model alongside the component.
export {
  HISTORY_LIMIT,
  HISTORY_PROMPT_MAX,
  HISTORY_STORAGE_KEY,
  SAFETY_EVENTS_PER_RUN,
  SAFETY_EVENT_LABEL_MAX,
  SAFETY_EVENT_ORIGIN_MAX,
  buildSafetyEvents,
  makeHistoryId,
  parseHistory,
  summarizeSafetyEvents,
} from "./runHistoryModel";
export type {
  RunHistoryEntry,
  RunHistoryOutcome,
  SafetyCounts,
  SafetyEvent,
  SafetyEventKind,
} from "./runHistoryModel";

const OUTCOME_STYLE: Record<RunHistoryOutcome, string> = {
  DONE: "border-emerald-400/50 bg-emerald-500/15 text-emerald-200",
  ERROR: "border-red-400/60 bg-red-500/15 text-red-200",
  CANCELLED: "border-slate-600/50 bg-slate-800/60 text-slate-400",
};

const KIND_STYLE: Record<SafetyEventKind, string> = {
  confirm: "border-amber-400/50 bg-amber-500/10 text-amber-200",
  blocked: "border-red-400/50 bg-red-500/10 text-red-200",
  skipped: "border-slate-600/50 bg-slate-800/60 text-slate-300",
};

function outcomeLabel(outcome: RunHistoryOutcome, t: Strings): string {
  if (outcome === "DONE") return t.statusDone;
  if (outcome === "ERROR") return t.statusError;
  return t.historyCancelled;
}

function kindLabel(kind: SafetyEventKind, t: Strings): string {
  if (kind === "confirm") return t.historySafetyConfirmed;
  if (kind === "blocked") return t.historySafetyBlocked;
  return t.historySafetySkipped;
}

/** Compact summary such as "2 blocked · 1 confirmed · 1 skipped". */
function safetySummary(events: ReadonlyArray<SafetyEvent>, t: Strings): string {
  const counts = summarizeSafetyEvents(events);
  const parts: string[] = [];
  if (counts.blocked > 0) parts.push(`${counts.blocked} ${t.historySafetyBlocked}`);
  if (counts.skipped > 0) parts.push(`${counts.skipped} ${t.historySafetySkipped}`);
  if (counts.confirm > 0) parts.push(`${counts.confirm} ${t.historySafetyConfirmed}`);
  return parts.join(" · ");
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
  /** Per-entry expanded state for the safety audit details. */
  const [openSafety, setOpenSafety] = useState<Record<string, boolean>>({});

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
            <ChevronDown size={14} aria-hidden="true" className="shrink-0 text-slate-400" />
          ) : (
            <ChevronRight
              size={14}
              aria-hidden="true"
              className="shrink-0 text-slate-400 rtl:rotate-180"
            />
          )}
          <HistoryIcon size={13} aria-hidden="true" className="shrink-0 text-sky-300" />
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
            className="me-2 inline-flex shrink-0 items-center gap-1 rounded-lg border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-semibold text-slate-300 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
          >
            <Trash2 size={11} aria-hidden="true" />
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
                const events = entry.safetyEvents;
                const safetyOpen = Boolean(openSafety[entry.id]);
                const safetyId = `cd-safety-${entry.id}`;
                const summary = safetySummary(events, t);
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
                        <span className="font-mono text-[10px] text-slate-500" dir="auto">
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

                    <div className="mt-1 ps-1.5">
                      {events.length > 0 ? (
                        <>
                          <button
                            type="button"
                            onClick={() =>
                              setOpenSafety((previous) => ({
                                ...previous,
                                [entry.id]: !previous[entry.id],
                              }))
                            }
                            aria-expanded={safetyOpen}
                            aria-controls={safetyId}
                            title={safetyOpen ? t.historySafetyHide : t.historySafetyShow}
                            className="inline-flex items-center gap-1 rounded-md px-1 py-0.5 text-[10px] font-medium text-slate-400 transition hover:text-slate-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
                          >
                            <ShieldCheck size={11} aria-hidden="true" className="shrink-0 text-sky-300" />
                            <span dir="auto">{summary}</span>
                            {safetyOpen ? (
                              <ChevronDown size={11} aria-hidden="true" className="shrink-0" />
                            ) : (
                              <ChevronRight
                                size={11}
                                aria-hidden="true"
                                className="shrink-0 rtl:rotate-180"
                              />
                            )}
                          </button>
                          {safetyOpen ? (
                            <ul
                              id={safetyId}
                              aria-label={t.historySafetyLabel}
                              className="mt-1 space-y-1"
                            >
                              {events.map((event) => (
                                <li
                                  key={event.id}
                                  className="rounded-md border border-white/10 bg-slate-950/50 px-2 py-1 text-[10px] leading-snug"
                                >
                                  <span className="flex flex-wrap items-center gap-1">
                                    <span
                                      className={`rounded-full border px-1.5 py-px text-[9px] font-semibold ${KIND_STYLE[event.kind]}`}
                                    >
                                      {kindLabel(event.kind, t)}
                                    </span>
                                    <code
                                      dir="ltr"
                                      className="break-all font-mono text-[10px] text-slate-200"
                                    >
                                      {event.reasonCode}
                                    </code>
                                    {event.stepType ? (
                                      <span
                                        dir="ltr"
                                        className="font-mono text-[9px] text-slate-500"
                                      >
                                        {event.stepType}
                                      </span>
                                    ) : null}
                                  </span>
                                  {event.label ? (
                                    <span className="mt-0.5 block break-words text-slate-300" dir="auto">
                                      {event.label}
                                    </span>
                                  ) : null}
                                  <span
                                    className="mt-0.5 block break-all font-mono text-[9px] text-sky-200/80"
                                    dir={event.origin ? "ltr" : "auto"}
                                  >
                                    {event.origin || t.historySafetyOriginUnknown}
                                  </span>
                                </li>
                              ))}
                            </ul>
                          ) : null}
                        </>
                      ) : (
                        <span className="inline-flex items-center gap-1 px-1 py-0.5 text-[10px] text-slate-500">
                          <ShieldCheck size={11} aria-hidden="true" className="shrink-0 text-slate-600" />
                          {t.historySafetyNone}
                        </span>
                      )}
                    </div>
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
