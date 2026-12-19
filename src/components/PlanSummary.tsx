import { Cpu, Gauge, ListChecks, Zap } from "lucide-react";
import type { Strings } from "@lib/i18n";
import type { AgentPlan, Language, Trace } from "@lib/schema";

interface PlanSummaryProps {
  plan: AgentPlan;
  trace: Trace | null;
  language: Language;
  t: Strings;
}

/**
 * Short display name for a model id: drops any provider/path prefix
 * ("accounts/fireworks/models/deepseek-v4p1-flash" → "deepseek-v4p1-flash").
 */
export function shortModelName(model: string | null): string {
  if (!model) return "—";
  const parts = model.split("/").filter(Boolean);
  return parts[parts.length - 1] ?? model;
}

/**
 * Compact card shown above the steps timeline whenever a plan exists:
 * summary, mode pill, model, plan latency, step count and cache-hit chip.
 */
export function PlanSummary({ plan, trace, language, t }: PlanSummaryProps) {
  const modeLabel = plan.mode === "act" ? t.modeAct : t.modeGuide;
  const modeStyle =
    plan.mode === "act"
      ? "border-amber-400/50 bg-amber-500/15 text-amber-200"
      : "border-sky-400/50 bg-sky-500/15 text-sky-200";
  const modelFull = trace?.model ?? null;
  const modelShort = shortModelName(modelFull);
  const latencyLabel =
    trace?.latencyMs === null || trace?.latencyMs === undefined ? "—" : `${trace.latencyMs} ms`;
  const cacheHit = trace?.cacheHit === true;
  const dir = language === "ar" ? "rtl" : "ltr";

  return (
    <section
      aria-label={t.planSummaryLabel}
      className="cd-fade-up rounded-xl border border-white/10 bg-slate-900/70 px-3 py-2"
    >
      <div className="flex flex-wrap items-center gap-1.5">
        <h2 className="text-[10px] font-semibold uppercase tracking-wider text-slate-400">
          {t.planSummaryLabel}
        </h2>
        <span
          className={`rounded-full border px-1.5 py-px text-[9px] font-bold tracking-wide ${modeStyle}`}
        >
          {modeLabel}
        </span>
        {cacheHit ? (
          <span
            className="inline-flex items-center gap-0.5 rounded-full border border-emerald-400/50 bg-emerald-500/15 px-1.5 py-px text-[9px] font-bold tracking-wider text-emerald-200"
            title={t.planSummaryCacheHint}
          >
            <Zap size={9} aria-hidden="true" />
            {t.planSummaryCacheHit}
          </span>
        ) : null}
        <span className="ms-auto inline-flex shrink-0 items-center gap-1 whitespace-nowrap text-[10px] text-slate-400">
          <ListChecks size={11} aria-hidden="true" className="text-slate-500" />
          <span className="font-mono text-slate-300" dir="ltr">
            {plan.steps.length}
          </span>
          <span>{t.planSummarySteps}</span>
        </span>
      </div>

      <p className="mt-1 text-[12px] font-medium leading-snug text-slate-100" dir={dir}>
        {plan.summary}
      </p>

      <div className="mt-1.5 flex flex-wrap items-center gap-x-2 gap-y-1 text-[10px] text-slate-400">
        <span
          className="inline-flex min-w-0 max-w-full items-center gap-1"
          title={`${t.planSummaryModel}: ${modelFull ?? "—"}`}
        >
          <Cpu size={11} aria-hidden="true" className="shrink-0 text-cyan-300" />
          <span className="text-slate-500">{t.planSummaryModel}</span>
          <span className="truncate font-mono text-slate-200" dir="ltr">
            {modelShort}
          </span>
        </span>
        <span aria-hidden="true" className="text-slate-600">
          ·
        </span>
        <span
          className="inline-flex shrink-0 items-center gap-1 whitespace-nowrap"
          title={t.planSummaryLatency}
        >
          <Gauge size={11} aria-hidden="true" className="shrink-0 text-cyan-300" />
          <span className="text-slate-500">{t.planSummaryLatency}</span>
          <span className="font-mono text-slate-200" dir="ltr">
            {latencyLabel}
          </span>
        </span>
      </div>
    </section>
  );
}
