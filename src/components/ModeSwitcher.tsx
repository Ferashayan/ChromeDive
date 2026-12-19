import { Hand, MousePointerClick } from "lucide-react";
import type { Strings } from "@lib/i18n";
import type { AgentMode } from "@lib/schema";

interface ModeSwitcherProps {
  mode: AgentMode;
  onChange: (mode: AgentMode) => void;
  disabled: boolean;
  t: Strings;
}

export function ModeSwitcher({ mode, onChange, disabled, t }: ModeSwitcherProps) {
  const base =
    "flex flex-1 items-start gap-2 rounded-xl border px-3 py-2.5 text-start transition disabled:cursor-not-allowed disabled:opacity-60";
  return (
    <div className="space-y-1.5">
      <div className="grid grid-cols-2 gap-2">
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange("guide")}
          aria-pressed={mode === "guide"}
          className={`${base} ${
            mode === "guide"
              ? "border-cyan-400/70 bg-cyan-500/10 text-cyan-100 shadow-[0_0_0_1px_rgba(34,211,238,0.25)]"
              : "border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.06]"
          }`}
        >
          <Hand
            size={16}
            aria-hidden="true"
            className={mode === "guide" ? "mt-0.5 text-cyan-300" : "mt-0.5 text-slate-400"}
          />
          <span className="min-w-0">
            <span className="block text-[13px] font-semibold leading-tight">{t.modeGuide}</span>
            <span className="mt-0.5 block text-[10px] leading-snug text-slate-400">{t.modeGuideSub}</span>
          </span>
        </button>
        <button
          type="button"
          disabled={disabled}
          onClick={() => onChange("act")}
          aria-pressed={mode === "act"}
          className={`${base} ${
            mode === "act"
              ? "border-emerald-400/70 bg-emerald-500/10 text-emerald-100 shadow-[0_0_0_1px_rgba(52,211,153,0.25)]"
              : "border-white/10 bg-white/[0.03] text-slate-300 hover:bg-white/[0.06]"
          }`}
        >
          <MousePointerClick
            size={16}
            aria-hidden="true"
            className={mode === "act" ? "mt-0.5 text-emerald-300" : "mt-0.5 text-slate-400"}
          />
          <span className="min-w-0">
            <span className="block text-[13px] font-semibold leading-tight">{t.modeAct}</span>
            <span className="mt-0.5 block text-[10px] leading-snug text-slate-400">{t.modeActSub}</span>
          </span>
        </button>
      </div>
    </div>
  );
}
