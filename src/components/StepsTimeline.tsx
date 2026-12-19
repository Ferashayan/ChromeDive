import {
  Check,
  CircleDot,
  Eye,
  Keyboard,
  MousePointerClick,
  ScrollText,
  ShieldAlert,
  SkipForward,
  Sparkles,
  X,
} from "lucide-react";
import type { Strings, UiKey } from "@lib/i18n";
import { reasonCodeLabel } from "@lib/reasonCodes";
import type {
  ActionStep,
  ActionStepType,
  AgentPlan,
  AgentState,
  Language,
  RiskLevel,
  StepRuntime,
  StepStatus,
} from "@lib/schema";

const TYPE_ICON: Record<ActionStepType, typeof Eye> = {
  highlight: Eye,
  click: MousePointerClick,
  type: Keyboard,
  scroll: ScrollText,
  ask_confirm: ShieldAlert,
  done: Check,
};

const TYPE_LABEL: Record<ActionStepType, UiKey> = {
  highlight: "typeHighlight",
  click: "typeClick",
  type: "typeType",
  scroll: "typeScroll",
  ask_confirm: "typeAskConfirm",
  done: "typeDone",
};

const STATUS_LABEL: Record<StepStatus, UiKey> = {
  pending: "statusPending",
  running: "statusRunning",
  awaiting_confirm: "statusAwaitingConfirm",
  done: "statusDone",
  skipped: "statusSkipped",
  blocked: "statusBlocked",
  error: "statusError",
};

const STATUS_STYLE: Record<StepStatus, string> = {
  pending: "border-slate-600/50 bg-slate-800/60 text-slate-400",
  running: "border-sky-400/50 bg-sky-500/15 text-sky-200",
  awaiting_confirm: "border-amber-400/60 bg-amber-500/15 text-amber-200",
  done: "border-emerald-400/50 bg-emerald-500/15 text-emerald-200",
  skipped: "border-slate-600/50 bg-slate-800/60 text-slate-400",
  blocked: "border-orange-400/50 bg-orange-500/15 text-orange-200",
  error: "border-red-400/60 bg-red-500/15 text-red-200",
};

const RISK_STYLE: Record<RiskLevel, string> = {
  low: "border-slate-600/50 bg-slate-800/60 text-slate-400",
  medium: "border-amber-400/40 bg-amber-500/10 text-amber-200",
  high: "border-red-400/50 bg-red-500/15 text-red-200",
};

const RISK_LABEL: Record<RiskLevel, UiKey> = {
  low: "riskLow",
  medium: "riskMedium",
  high: "riskHigh",
};

interface StepsTimelineProps {
  plan: AgentPlan | null;
  steps: StepRuntime[];
  currentStepIndex: number | null;
  state: AgentState;
  language: Language;
  t: Strings;
  onHighlight: (index: number) => void;
}

const BUSY_STATES: ReadonlySet<AgentState> = new Set([
  "PERCEIVING",
  "PLANNING",
  "EXECUTING",
  "VERIFYING",
]);

function StatusIcon({ status }: { status: StepStatus }) {
  if (status === "done") return <Check size={12} aria-hidden="true" />;
  if (status === "skipped") return <SkipForward size={12} aria-hidden="true" />;
  if (status === "blocked" || status === "error") return <X size={12} aria-hidden="true" />;
  if (status === "awaiting_confirm") return <ShieldAlert size={12} aria-hidden="true" />;
  return <CircleDot size={12} aria-hidden="true" />;
}

export function StepsTimeline({
  plan,
  steps,
  currentStepIndex,
  state,
  language,
  t,
  onHighlight,
}: StepsTimelineProps) {
  if (!plan) {
    return (
      <section className="rounded-xl border border-dashed border-white/10 bg-white/[0.02] px-4 py-5 text-center">
        <Sparkles size={18} aria-hidden="true" className="mx-auto mb-1.5 text-slate-500" />
        <p className="text-[12px] text-slate-400">{t.noPlan}</p>
      </section>
    );
  }

  const canHighlight = !BUSY_STATES.has(state) && state !== "AWAITING_CONFIRM";

  return (
    <section
      className="space-y-2"
      aria-busy={BUSY_STATES.has(state)}
      aria-labelledby="cd-steps-title"
    >
      <div className="flex items-center justify-between">
        <h2 id="cd-steps-title" className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
          {t.stepsTitle}
        </h2>
        <span className="font-mono text-[10px] text-slate-500" dir="ltr">
          {steps.filter((s) => s.status === "done").length}/{plan.steps.length}
        </span>
      </div>

      <div className="rounded-xl border border-white/10 bg-slate-900/60 px-3 py-2">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">{t.summary}</p>
        <p
          className="mt-0.5 text-[12px] text-slate-200"
          dir={language === "ar" ? "rtl" : "ltr"}
        >
          {plan.summary}
        </p>
      </div>

      <ol role="list" className="space-y-1.5">
        {plan.steps.map((step: ActionStep, index: number) => {
          const runtime = steps.find((s) => s.index === index);
          const status: StepStatus = runtime?.status ?? "pending";
          const Icon = TYPE_ICON[step.type];
          const active = currentStepIndex === index;
          const primary = language === "ar" ? step.instructionAr : step.instructionEn;
          const secondary = language === "ar" ? step.instructionEn : step.instructionAr;
          const reasonCode = runtime?.reasonCode ?? null;
          const reasonLabel = reasonCodeLabel(reasonCode, t);
          return (
            <li key={index} role="listitem" aria-current={active ? "step" : undefined}>
              <button
                type="button"
                onClick={() => onHighlight(index)}
                disabled={!canHighlight}
                title={t.typeHighlight}
                className={`cd-fade-up group flex w-full items-start gap-2.5 rounded-xl border px-2.5 py-2 text-start transition disabled:cursor-default ${
                  active
                    ? "border-cyan-400/60 bg-cyan-500/[0.08]"
                    : "border-white/10 bg-white/[0.03] hover:border-white/20 hover:bg-white/[0.06]"
                }`}
              >
                <span
                  dir="ltr"
                  className={`mt-0.5 flex h-6 w-6 shrink-0 items-center justify-center rounded-lg border text-[11px] font-bold ${
                    active
                      ? "border-cyan-400/60 bg-cyan-500/20 text-cyan-100"
                      : "border-white/10 bg-slate-800/80 text-slate-300"
                  }`}
                >
                  {index + 1}
                </span>
                <span className="min-w-0 flex-1">
                  <span className="flex flex-wrap items-center gap-1.5">
                    <span className="inline-flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-slate-400">
                      <Icon size={11} aria-hidden="true" />
                      {t[TYPE_LABEL[step.type]]}
                    </span>
                    <span
                      className={`rounded-full border px-1.5 py-px text-[9px] font-bold tracking-wide ${RISK_STYLE[step.riskLevel]}`}
                    >
                      {t[RISK_LABEL[step.riskLevel]]}
                    </span>
                    <span
                      className={`ms-auto inline-flex items-center gap-1 rounded-full border px-1.5 py-px text-[9px] font-semibold ${STATUS_STYLE[status]}`}
                    >
                      <StatusIcon status={status} />
                      {t[STATUS_LABEL[status]]}
                    </span>
                  </span>
                  <span
                    className="mt-1 block text-[12px] font-medium leading-snug text-slate-100"
                    dir={language === "ar" ? "rtl" : "ltr"}
                  >
                    {primary}
                  </span>
                  <span
                    className="mt-0.5 block text-[10px] leading-snug text-slate-500"
                    dir={language === "ar" ? "ltr" : "rtl"}
                  >
                    {secondary}
                  </span>
                  {step.type === "type" && step.text ? (
                    <span
                      className="mt-1 inline-block max-w-full truncate rounded-md border border-white/10 bg-slate-950/70 px-1.5 py-0.5 font-mono text-[10px] text-cyan-200"
                      dir="auto"
                    >
                      “{step.text}”
                    </span>
                  ) : null}
                  {reasonCode && reasonLabel ? (
                    <span
                      className="mt-1 flex flex-wrap items-center gap-1.5 text-[10px] leading-snug"
                      dir={language === "ar" ? "rtl" : "ltr"}
                      data-reason-code={reasonCode}
                    >
                      {reasonLabel !== reasonCode ? (
                        <span className="font-medium text-slate-300" title={reasonCode}>
                          {reasonLabel}
                        </span>
                      ) : null}
                      <code
                        dir="ltr"
                        title={reasonCode}
                        className="rounded border border-white/10 bg-slate-950/70 px-1 py-px font-mono text-[9px] tracking-tight text-slate-400"
                      >
                        {reasonCode}
                      </code>
                    </span>
                  ) : null}
                </span>
              </button>
            </li>
          );
        })}
      </ol>
    </section>
  );
}
