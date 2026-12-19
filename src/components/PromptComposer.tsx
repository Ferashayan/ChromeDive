import { ExternalLink, Loader2, Mic, MicOff, Send, Square } from "lucide-react";
import type { Strings } from "@lib/i18n";
import type { Language } from "@lib/schema";

export type VoiceState = "idle" | "listening" | "unsupported" | "denied" | "error" | "exhausted";

interface PromptComposerProps {
  t: Strings;
  language: Language;
  prompt: string;
  onPromptChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  busy: boolean;
  canCancel: boolean;
  voiceState: VoiceState;
  /** Unfinalized words from the speech engine (shown muted/italic). */
  interimText?: string;
  onToggleVoice: () => void;
  onOpenMicPage: () => void;
}

export function PromptComposer({
  t,
  language,
  prompt,
  onPromptChange,
  onSubmit,
  onCancel,
  busy,
  canCancel,
  voiceState,
  interimText = "",
  onToggleVoice,
  onOpenMicPage,
}: PromptComposerProps) {
  const listening = voiceState === "listening";
  return (
    <section className="space-y-2" aria-busy={busy}>
      <label htmlFor="cd-prompt" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        {t.promptLabel}
      </label>
      <div className="rounded-xl border border-white/10 bg-slate-900/70 p-2 focus-within:border-cyan-400/50 focus-within:ring-1 focus-within:ring-cyan-400/25">
        <textarea
          id="cd-prompt"
          value={prompt}
          onChange={(event) => onPromptChange(event.target.value)}
          onKeyDown={(event) => {
            if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && !busy && prompt.trim()) {
              event.preventDefault();
              onSubmit();
            }
          }}
          rows={3}
          maxLength={1000}
          dir="auto"
          placeholder={t.promptPlaceholder}
          disabled={busy}
          className="w-full resize-none bg-transparent px-1.5 py-1 text-[13px] text-slate-100 placeholder:text-slate-500 focus:outline-none disabled:opacity-60"
        />
        <div className="mt-1 flex items-center gap-2">
          <button
            type="button"
            onClick={onToggleVoice}
            disabled={busy || voiceState === "unsupported"}
            aria-pressed={listening}
            title={listening ? t.listening : t.voice}
            aria-label={listening ? t.listening : t.voice}
            className={`inline-flex items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
              listening
                ? "border-red-400/60 bg-red-500/15 text-red-200"
                : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10"
            }`}
          >
            {listening ? <MicOff size={14} /> : <Mic size={14} />}
            {listening ? t.listening : t.voice}
          </button>
          <span className="ms-auto text-[10px] text-slate-500" dir="ltr" aria-hidden="true">
            Ctrl/⌘ + Enter
          </span>
          {canCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-400/40 bg-red-500/10 px-3 py-1.5 text-[12px] font-semibold text-red-200 transition hover:bg-red-500/20"
            >
              <Square size={12} />
              {t.stop}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onSubmit}
            disabled={busy || prompt.trim().length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-cyan-400 to-sky-500 px-3 py-1.5 text-[12px] font-bold text-slate-950 shadow-md shadow-cyan-500/20 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? <Loader2 size={14} className="cd-spin" /> : <Send size={14} />}
            {busy ? t.working : t.planIt}
          </button>
        </div>
      </div>

      {/* Polite live region: announces listening state + interim (unfinalized)
          words to assistive tech, and shows them muted/italic visually. */}
      <div aria-live="polite" aria-atomic="true">
        {listening ? (
          <p className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 rounded-lg border border-cyan-400/25 bg-cyan-500/[0.06] px-3 py-1.5 text-[11px] leading-snug">
            <span className="inline-flex shrink-0 items-center gap-1 font-semibold text-cyan-200">
              <span className="h-1.5 w-1.5 animate-pulse rounded-full bg-cyan-300" aria-hidden="true" />
              {t.listening}
            </span>
            {interimText ? (
              <span
                className="italic text-slate-400"
                title={t.micListeningHint}
              >
                {interimText}
              </span>
            ) : (
              <span className="text-slate-500">{t.micListeningHint}</span>
            )}
          </p>
        ) : null}
      </div>

      {voiceState === "unsupported" ? (
        <p role="status" className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
          {t.micUnsupported}
        </p>
      ) : null}

      {voiceState === "error" ? (
        <p role="status" className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
          {t.micError}
        </p>
      ) : null}

      {voiceState === "exhausted" ? (
        <p role="status" className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
          {t.micRetriesExhausted}
        </p>
      ) : null}

      {voiceState === "denied" ? (
        <div role="status" className="space-y-2 rounded-lg border border-amber-400/40 bg-amber-500/10 px-3 py-2.5 text-[11px] text-amber-100">
          <p>{t.micDenied}</p>
          <button
            type="button"
            onClick={onOpenMicPage}
            className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/50 bg-amber-400/15 px-2.5 py-1.5 text-[11px] font-semibold text-amber-50 transition hover:bg-amber-400/25"
          >
            <ExternalLink size={12} />
            {t.openMicPage}
          </button>
        </div>
      ) : null}
    </section>
  );
}
