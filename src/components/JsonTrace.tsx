import { ChevronDown, ChevronRight, Terminal } from "lucide-react";
import { useState } from "react";
import type { Strings } from "@lib/i18n";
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

export function JsonTrace({ trace, t }: JsonTraceProps) {
  const [open, setOpen] = useState(false);
  if (!trace) return null;
  const latencyLabel = trace.latencyMs === null ? "—" : `${trace.latencyMs} ms`;

  return (
    <section className="rounded-xl border border-white/10 bg-slate-900/50">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-expanded={open}
        aria-controls="cd-trace-panel"
        className="flex w-full items-center gap-2 px-3 py-2.5 text-start"
      >
        {open ? (
          <ChevronDown size={14} className="shrink-0 text-slate-400" />
        ) : (
          <ChevronRight size={14} className="shrink-0 text-slate-400" />
        )}
        <Terminal size={13} className="shrink-0 text-cyan-300" />
        <span className="min-w-0 truncate text-[12px] font-semibold text-slate-200">{t.traceTitle}</span>
        {trace.demo ? (
          <span className="shrink-0 rounded-full border border-fuchsia-400/50 bg-fuchsia-500/15 px-1.5 py-px text-[9px] font-bold tracking-wider text-fuchsia-200">
            DEMO MOCK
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
          <dl className="grid grid-cols-2 gap-x-3 gap-y-1.5 text-[11px]">
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">{t.traceElements}</dt>
              <dd className="font-mono text-slate-200">{trace.elementCount}</dd>
            </div>
            <div className="flex justify-between gap-2">
              <dt className="text-slate-500">{t.traceLatency}</dt>
              <dd className="font-mono text-slate-200">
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
            <p className="mb-1 text-[10px] font-semibold uppercase tracking-wider text-slate-500">
              {t.traceRaw}
            </p>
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
