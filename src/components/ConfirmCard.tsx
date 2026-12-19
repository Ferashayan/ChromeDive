import { Check, ShieldAlert, SkipForward, X } from "lucide-react";
import { useEffect, useRef } from "react";
import type { Strings } from "@lib/i18n";
import type { Language, PendingConfirm } from "@lib/schema";

interface ConfirmCardProps {
  pending: PendingConfirm;
  language: Language;
  t: Strings;
  onApprove: () => void;
  onSkip: () => void;
  onCancel: () => void;
}

export function ConfirmCard({ pending, language, t, onApprove, onSkip, onCancel }: ConfirmCardProps) {
  const { step, decision, targetLabel, targetOrigin, typedValue } = pending;
  const reasonPrimary = language === "ar" ? decision.reasonAr : decision.reasonEn;
  const reasonSecondary = language === "ar" ? decision.reasonEn : decision.reasonAr;
  const instructionPrimary = language === "ar" ? step.instructionAr : step.instructionEn;
  const instructionSecondary = language === "ar" ? step.instructionEn : step.instructionAr;
  const hasTypedValue = step.type === "type" && typedValue !== null;
  const approveRef = useRef<HTMLButtonElement>(null);

  // Land keyboard focus on the primary (Approve) action when the alertdialog
  // appears, unless another modal (e.g. the settings drawer) is open on top.
  useEffect(() => {
    const active = document.activeElement;
    if (active instanceof Element && active.closest('[aria-modal="true"]')) return;
    approveRef.current?.focus({ preventScroll: true });
  }, []);

  return (
    <section
      className="cd-confirm-glow cd-fade-up space-y-3 rounded-2xl border border-amber-400/60 bg-gradient-to-b from-amber-500/[0.14] via-orange-500/[0.06] to-transparent p-3.5"
      role="alertdialog"
      aria-labelledby="cd-confirm-title"
      aria-describedby={
        hasTypedValue
          ? "cd-confirm-reason cd-confirm-target cd-confirm-value"
          : "cd-confirm-reason cd-confirm-target"
      }
    >
      <div className="flex items-start gap-2.5">
        <span className="mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-xl border border-amber-400/60 bg-amber-500/20 text-amber-200">
          <ShieldAlert size={17} aria-hidden="true" />
        </span>
        <div className="min-w-0 flex-1">
          <h2 id="cd-confirm-title" className="text-[13px] font-bold text-amber-100">
            {t.confirmTitle}
          </h2>
          <p className="mt-0.5 text-[11px] leading-snug text-amber-200/80">{t.confirmSubtitle}</p>
        </div>
        <span
          dir="ltr"
          className="rounded-full border border-red-400/60 bg-red-500/15 px-2 py-0.5 font-mono text-[10px] font-bold tracking-wide text-red-200"
        >
          {decision.reasonCode}
        </span>
      </div>

      <div className="space-y-2 rounded-xl border border-white/10 bg-slate-950/60 p-2.5">
        <div>
          <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            {t.reason}
          </p>
          <p
            id="cd-confirm-reason"
            className="mt-0.5 text-[12px] font-semibold leading-snug text-amber-100"
            dir={language === "ar" ? "rtl" : "ltr"}
          >
            {reasonPrimary}
          </p>
          <p
            className="mt-0.5 text-[10px] leading-snug text-slate-400"
            dir={language === "ar" ? "ltr" : "rtl"}
          >
            {reasonSecondary}
          </p>
        </div>

        <div className="h-px bg-white/5" />

        <div>
          <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            {t.siteOrigin}
          </p>
          <p
            className="mt-0.5 break-all font-mono text-[12px] font-semibold text-sky-200"
            dir="ltr"
          >
            {targetOrigin ?? t.unknownOrigin}
          </p>
        </div>

        <div className="h-px bg-white/5" />

        <div>
          <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
            {t.target}
          </p>
          <p
            id="cd-confirm-target"
            className="mt-0.5 break-words text-[12px] font-medium text-slate-100"
            dir="auto"
          >
            {targetLabel}
          </p>
          <p
            className="mt-0.5 text-[11px] leading-snug text-slate-300"
            dir={language === "ar" ? "rtl" : "ltr"}
          >
            {instructionPrimary}
          </p>
          <p
            className="mt-0.5 text-[10px] leading-snug text-slate-500"
            dir={language === "ar" ? "ltr" : "rtl"}
          >
            {instructionSecondary}
          </p>
        </div>

        {hasTypedValue ? (
          <>
            <div className="h-px bg-white/5" />
            <div>
              <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-500">
                {t.valueToType}
              </p>
              <p
                id="cd-confirm-value"
                className="mt-0.5 whitespace-pre-wrap break-words rounded-md border border-amber-400/30 bg-amber-500/10 px-2 py-1 font-mono text-[12px] font-semibold text-amber-50"
                dir="auto"
              >
                {typedValue.length > 0 ? typedValue : t.valueToTypeEmpty}
              </p>
            </div>
          </>
        ) : null}
      </div>

      <div className="grid grid-cols-3 gap-2">
        <button
          ref={approveRef}
          type="button"
          onClick={onApprove}
          aria-describedby="cd-confirm-target"
          className="inline-flex items-center justify-center gap-1.5 rounded-lg bg-emerald-500 px-2 py-2 text-[12px] font-bold text-emerald-950 shadow-md shadow-emerald-500/20 transition hover:bg-emerald-400"
        >
          <Check size={14} strokeWidth={3} aria-hidden="true" />
          {t.approve}
        </button>
        <button
          type="button"
          onClick={onSkip}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-white/15 bg-white/5 px-2 py-2 text-[12px] font-semibold text-slate-200 transition hover:bg-white/10"
        >
          <SkipForward size={14} aria-hidden="true" />
          {t.skip}
        </button>
        <button
          type="button"
          onClick={onCancel}
          className="inline-flex items-center justify-center gap-1.5 rounded-lg border border-red-400/40 bg-red-500/10 px-2 py-2 text-[12px] font-semibold text-red-200 transition hover:bg-red-500/20"
        >
          <X size={14} aria-hidden="true" />
          {t.cancelPlan}
        </button>
      </div>
    </section>
  );
}
