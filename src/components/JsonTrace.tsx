import { Check, ChevronDown, ChevronRight, Copy, Download, Terminal } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Strings, UiKey } from "@lib/i18n";
import type { Trace } from "@lib/schema";

interface JsonTraceProps {
  trace: Trace | null;
  t: Strings;
}

function prettyJson(raw: string | null): string {
  if (!raw) return "";
  try {
    return JSON.stringify(JSON.parse(raw), null, 2);
  } catch {
    return raw;
  }
}

/**
 * Full trace payload for export: metadata plus the parsed plan (falls back to
 * the raw string when it is not valid JSON). Rendered as text only.
 */
function buildExportJson(trace: Trace): string {
  let rawPlan: unknown = trace.rawPlanJson;
  if (trace.rawPlanJson) {
    try {
      rawPlan = JSON.parse(trace.rawPlanJson);
    } catch {
      rawPlan = trace.rawPlanJson;
    }
  }
  return JSON.stringify({ ...trace, rawPlanJson: rawPlan }, null, 2);
}

function traceFilename(): string {
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  return `chromedive-trace-${stamp}.json`;
}

/** Clipboard API with a legacy textarea fallback for unfocused/older contexts. */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

type CopyState = "idle" | "copied" | "failed";

export function JsonTrace({ trace, t }: JsonTraceProps) {
  const [open, setOpen] = useState(false);
  const [copyState, setCopyState] = useState<CopyState>("idle");
  const resetTimerRef = useRef<number | null>(null);

  useEffect(
    () => () => {
      if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    },
    [],
  );

  if (!trace) return null;
  const latencyLabel = trace.latencyMs === null ? "—" : `${trace.latencyMs} ms`;
  // Plan phase = the existing latencyMs; the other phases come from the trace.
  const phaseEntries: ReadonlyArray<{ key: UiKey; value: number | null }> = [
    { key: "tracePhasePerceive", value: trace.perceiveMs },
    { key: "tracePhasePlan", value: trace.latencyMs },
    { key: "tracePhaseExecute", value: trace.executeMs },
    { key: "tracePhaseVerify", value: trace.verifyMs },
  ];
  const hasPhaseTiming = phaseEntries.some((entry) => entry.value !== null);

  const onCopy = async (): Promise<void> => {
    const ok = await copyText(buildExportJson(trace));
    setCopyState(ok ? "copied" : "failed");
    if (resetTimerRef.current !== null) window.clearTimeout(resetTimerRef.current);
    resetTimerRef.current = window.setTimeout(() => {
      resetTimerRef.current = null;
      setCopyState("idle");
    }, 1800);
  };

  const onDownload = (): void => {
    let url: string | null = null;
    try {
      const blob = new Blob([buildExportJson(trace)], { type: "application/json" });
      url = URL.createObjectURL(blob);
      const link = document.createElement("a");
      link.href = url;
      link.download = traceFilename();
      link.rel = "noopener";
      document.body.appendChild(link);
      link.click();
      link.remove();
    } catch {
      /* download unavailable in this context */
    } finally {
      if (url !== null) {
        const objectUrl = url;
        window.setTimeout(() => URL.revokeObjectURL(objectUrl), 0);
      }
    }
  };

  const copyLabel =
    copyState === "copied" ? t.traceCopied : copyState === "failed" ? t.traceCopyFailed : t.traceCopy;

  return (
    <section className="rounded-xl border border-white/10 bg-slate-900/50">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls="cd-trace-panel"
        className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-start focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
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
        <Terminal size={13} aria-hidden="true" className="shrink-0 text-cyan-300" />
        <span className="min-w-0 truncate text-[12px] font-semibold text-slate-200">{t.traceTitle}</span>
        {trace.demo ? (
          <span className="shrink-0 rounded-full border border-fuchsia-400/50 bg-fuchsia-500/15 px-1.5 py-px text-[9px] font-bold tracking-wider text-fuchsia-200">
            {t.traceDemoBadge}
          </span>
        ) : null}
        {trace.cacheHit ? (
          <span
            className="shrink-0 rounded-full border border-emerald-400/50 bg-emerald-500/15 px-1.5 py-px text-[9px] font-bold tracking-wider text-emerald-200"
            title={t.traceCacheHint}
          >
            {t.traceCacheHit}
          </span>
        ) : null}
        {trace.repaired ? (
          <span
            className="shrink-0 rounded-full border border-amber-400/50 bg-amber-500/15 px-1.5 py-px text-[9px] font-bold tracking-wider text-amber-200"
            title={t.traceRepairedHint}
          >
            {t.traceRepaired}
          </span>
        ) : null}
        <span
          className="ms-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[10px] text-slate-500"
          title={`${t.traceLatency}: ${latencyLabel} · ${t.traceElements}: ${trace.elementCount}`}
        >
          <span className="font-mono text-slate-400" dir="ltr">
            {latencyLabel}
          </span>
          <span aria-hidden="true">·</span>
          <span className="font-mono text-slate-400" dir="ltr">
            {trace.elementCount}
          </span>
          <span>{t.traceElementsShort}</span>
        </span>
      </button>

      {open ? (
        <div id="cd-trace-panel" className="space-y-2.5 border-t border-white/10 px-3 py-2.5">
          {hasPhaseTiming ? (
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 rounded-lg border border-white/10 bg-white/[0.03] px-2 py-1.5 text-[10px] leading-none">
              {phaseEntries.map((entry, index) => (
                <span key={entry.key} className="inline-flex items-center gap-1 whitespace-nowrap">
                  {index > 0 ? (
                    <span aria-hidden="true" className="text-slate-600">
                      ·
                    </span>
                  ) : null}
                  <span className="text-slate-500">{t[entry.key]}</span>
                  <span className="font-mono text-slate-200" dir="ltr">
                    {entry.value === null ? "—" : `${entry.value} ms`}
                  </span>
                </span>
              ))}
            </div>
          ) : null}
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">{t.traceElements}</dt>
              <dd className="font-mono text-slate-200" dir="ltr">
                {trace.elementCount}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">{t.traceLatency}</dt>
              <dd className="font-mono text-slate-200" dir="ltr">
                {trace.latencyMs === null ? "—" : `${trace.latencyMs} ms`}
              </dd>
            </div>
            <div className="col-span-2 flex justify-between gap-2">
              <dt className="text-slate-500">{t.traceModel}</dt>
              <dd className="truncate font-mono text-slate-200" dir="ltr">
                {trace.model ?? "—"}
              </dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">{t.traceVision}</dt>
              <dd className="font-mono text-slate-200">{trace.usedVisionFallback ? t.yes : t.no}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">{t.traceDemo}</dt>
              <dd className="font-mono text-slate-200">{trace.demo ? t.yes : t.no}</dd>
            </div>
          </dl>
          <div>
            <div className="mb-1 flex items-center justify-between gap-2">
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                {t.traceRaw}
              </p>
              <div className="flex shrink-0 items-center gap-1.5">
                <button
                  type="button"
                  onClick={() => void onCopy()}
                  className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-semibold text-slate-200 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
                >
                  {copyState === "copied" ? (
                    <Check size={11} aria-hidden="true" className="text-emerald-300" />
                  ) : (
                    <Copy size={11} aria-hidden="true" />
                  )}
                  <span aria-live="polite">{copyLabel}</span>
                </button>
                <button
                  type="button"
                  onClick={onDownload}
                  className="inline-flex items-center gap-1 rounded-md border border-white/10 bg-white/5 px-2 py-1 text-[10px] font-semibold text-slate-200 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
                >
                  <Download size={11} aria-hidden="true" />
                  {t.traceDownload}
                </button>
              </div>
            </div>
            <pre
              dir="ltr"
              className="max-h-56 overflow-auto rounded-lg border border-white/10 bg-slate-950/80 p-2.5 font-mono text-[10px] leading-relaxed text-cyan-100"
            >
              {prettyJson(trace.rawPlanJson)}
            </pre>
          </div>
        </div>
      ) : null}
    </section>
  );
}
