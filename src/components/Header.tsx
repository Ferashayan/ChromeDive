import { Settings, Waves } from "lucide-react";
import type { Strings } from "@lib/i18n";
import type { AgentState } from "@lib/schema";

const STATE_STYLE: Record<AgentState, { pill: string; dot: string; pulse: boolean }> = {
  IDLE: { pill: "bg-slate-800/80 text-slate-300 border-slate-600/50", dot: "bg-slate-400", pulse: false },
  PERCEIVING: { pill: "bg-cyan-500/15 text-cyan-200 border-cyan-400/40", dot: "bg-cyan-400", pulse: true },
  PLANNING: { pill: "bg-sky-500/15 text-sky-200 border-sky-400/40", dot: "bg-sky-400", pulse: true },
  AWAITING_CONFIRM: {
    pill: "bg-amber-500/15 text-amber-200 border-amber-400/50",
    dot: "bg-amber-400",
    pulse: true,
  },
  EXECUTING: {
    pill: "bg-emerald-500/15 text-emerald-200 border-emerald-400/40",
    dot: "bg-emerald-400",
    pulse: true,
  },
  VERIFYING: {
    pill: "bg-violet-500/15 text-violet-200 border-violet-400/40",
    dot: "bg-violet-400",
    pulse: true,
  },
  DONE: {
    pill: "bg-emerald-500/15 text-emerald-200 border-emerald-400/40",
    dot: "bg-emerald-400",
    pulse: false,
  },
  ERROR: { pill: "bg-red-500/15 text-red-200 border-red-400/50", dot: "bg-red-400", pulse: false },
};

const STATE_LABEL_KEY: Record<AgentState, keyof Strings> = {
  IDLE: "stateIdle",
  PERCEIVING: "statePerceiving",
  PLANNING: "statePlanning",
  AWAITING_CONFIRM: "stateAwaitingConfirm",
  EXECUTING: "stateExecuting",
  VERIFYING: "stateVerifying",
  DONE: "stateDone",
  ERROR: "stateError",
};

interface HeaderProps {
  state: AgentState;
  t: Strings;
  demoMode: boolean;
  onOpenSettings: () => void;
}

export function Header({ state, t, demoMode, onOpenSettings }: HeaderProps) {
  const style = STATE_STYLE[state];
  return (
    <header className="flex items-center gap-2.5">
      <div className="flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br from-cyan-400 via-sky-500 to-indigo-600 shadow-lg shadow-cyan-500/25">
        <Waves size={19} strokeWidth={2.4} aria-hidden="true" className="text-slate-950" />
      </div>
      <div className="min-w-0 flex-1">
        <div className="flex items-center gap-2">
          <h1 className="text-[15px] font-bold tracking-tight text-slate-50">ChromeDive</h1>
          {demoMode ? (
            <span className="rounded-full border border-fuchsia-400/50 bg-fuchsia-500/15 px-1.5 py-0.5 text-[9px] font-bold tracking-wider text-fuchsia-200">
              {t.demoBadge}
            </span>
          ) : null}
        </div>
        <p className="truncate text-[11px] text-slate-400">{t.tagline}</p>
      </div>
      <span
        className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold tracking-wide ${style.pill}`}
      >
        <span
          aria-hidden="true"
          className={`h-1.5 w-1.5 rounded-full ${style.dot} ${style.pulse ? "animate-pulse" : ""}`}
        />
        {t[STATE_LABEL_KEY[state]]}
      </span>
      <button
        type="button"
        onClick={onOpenSettings}
        aria-label={t.settings}
        title={t.settings}
        className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg border border-white/10 bg-white/5 text-slate-300 transition hover:bg-white/10 hover:text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
      >
        <Settings size={16} aria-hidden="true" />
      </button>
    </header>
  );
}
