import { ExternalLink, Loader2, Mic, MicOff, RotateCcw, Send, Square } from "lucide-react";
import { useRef, type PointerEvent as ReactPointerEvent } from "react";
import type { Strings } from "@lib/i18n";
import type { Language } from "@lib/schema";

export type VoiceState =
  | "idle"
  | "listening"
  | "unsupported"
  | "denied"
  | "error"
  | "exhausted"
  | "localUnavailable";

/** Presses shorter than this count as a click (toggle); longer ones are push-to-talk. */
const PTT_HOLD_MS = 300;

interface PromptComposerProps {
  t: Strings;
  language: Language;
  prompt: string;
  onPromptChange: (value: string) => void;
  onSubmit: () => void;
  onCancel: () => void;
  busy: boolean;
  canCancel: boolean;
  /** Shows a small "Retry" action that re-submits the last prompt+mode. */
  showRetry?: boolean;
  onRetry?: () => void;
  voiceState: VoiceState;
  /** Unfinalized words from the speech engine (shown muted/italic). */
  interimText?: string;
  onStartVoice: () => void;
  onStopVoice: () => void;
  onOpenMicPage: () => void;
  /**
   * Speculative prep hook: called when the user focuses the prompt box, types
   * or dictates into it, or starts the mic — lets the background attach the
   * content script before submit. Purely an optimization; never required.
   */
  onPrewarm?: (force?: boolean) => void;
}

interface PressState {
  pointerId: number;
  startedAt: number;
  /** True when this press is what started listening (idle -> listening). */
  startedListening: boolean;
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
  showRetry = false,
  onRetry,
  voiceState,
  interimText = "",
  onStartVoice,
  onStopVoice,
  onOpenMicPage,
  onPrewarm,
}: PromptComposerProps) {
  const listening = voiceState === "listening";
  const micDisabled = busy || voiceState === "unsupported";
  const pressRef = useRef<PressState | null>(null);
  /** True while a pointer gesture owns the mic so the trailing synthetic click is ignored. */
  const suppressClickRef = useRef(false);

  const releaseClickSuppressionSoon = (): void => {
    window.setTimeout(() => {
      suppressClickRef.current = false;
    }, 0);
  };

  const onMicPointerDown = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    if (micDisabled || event.button !== 0 || pressRef.current !== null) return;
    // The click that follows this pointer gesture must not also toggle.
    suppressClickRef.current = true;
    const wasListening = voiceState === "listening";
    pressRef.current = {
      pointerId: event.pointerId,
      startedAt: Date.now(),
      startedListening: !wasListening,
    };
    if (!wasListening) {
      onPrewarm?.(true);
      onStartVoice();
    }
  };

  const onMicPointerUp = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) return;
    pressRef.current = null;
    const heldMs = Date.now() - press.startedAt;
    if (press.startedListening && heldMs < PTT_HOLD_MS) {
      // Quick tap from idle behaves like a plain click: keep listening (toggle ON).
      return;
    }
    // Hold-and-release (push-to-talk), or a click while already listening: stop.
    onStopVoice();
  };

  const onMicPointerAbort = (event: ReactPointerEvent<HTMLButtonElement>): void => {
    const press = pressRef.current;
    if (!press || press.pointerId !== event.pointerId) return;
    pressRef.current = null;
    // Leaving/cancelling mid-press releases push-to-talk; no click will follow.
    onStopVoice();
    releaseClickSuppressionSoon();
  };

  const onMicClick = (): void => {
    if (suppressClickRef.current) {
      // Pointer gesture already handled this activation (pointerup/leave).
      suppressClickRef.current = false;
      return;
    }
    // Keyboard activation (Space/Enter) or assistive-tech click: toggle.
    if (voiceState === "listening") onStopVoice();
    else {
      onPrewarm?.(true);
      onStartVoice();
    }
  };

  return (
    <section className="space-y-2" aria-busy={busy}>
      <label htmlFor="cd-prompt" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
        {t.promptLabel}
      </label>
      <div className="rounded-xl border border-white/10 bg-slate-900/70 p-2 focus-within:border-cyan-400/50 focus-within:ring-1 focus-within:ring-cyan-400/25">
        <textarea
          id="cd-prompt"
          value={prompt}
          onFocus={() => onPrewarm?.(true)}
          onChange={(event) => {
            onPrewarm?.();
            onPromptChange(event.target.value);
          }}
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
            onClick={onMicClick}
            onPointerDown={onMicPointerDown}
            onPointerUp={onMicPointerUp}
            onPointerCancel={onMicPointerAbort}
            onPointerLeave={onMicPointerAbort}
            onContextMenu={(event) => {
              if (pressRef.current) event.preventDefault();
            }}
            disabled={micDisabled}
            aria-pressed={listening}
            title={listening ? t.listening : `${t.voice} — ${t.micPttHint}`}
            aria-label={listening ? t.listening : t.voice}
            style={{ touchAction: "none" }}
            className={`inline-flex select-none items-center gap-1.5 rounded-lg border px-2.5 py-1.5 text-[12px] font-medium transition disabled:cursor-not-allowed disabled:opacity-50 ${
              listening
                ? "border-red-400/60 bg-red-500/15 text-red-200"
                : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10"
            }`}
          >
            {listening ? <MicOff size={14} aria-hidden="true" /> : <Mic size={14} aria-hidden="true" />}
            {listening ? t.listening : t.voice}
          </button>
          <span className="ms-auto text-[10px] text-slate-500" dir="ltr" aria-hidden="true">
            {t.shortcutPlanKey}
          </span>
          {canCancel ? (
            <button
              type="button"
              onClick={onCancel}
              className="inline-flex items-center gap-1.5 rounded-lg border border-red-400/40 bg-red-500/10 px-3 py-1.5 text-[12px] font-semibold text-red-200 transition hover:bg-red-500/20"
            >
              <Square size={12} aria-hidden="true" />
              {t.stop}
            </button>
          ) : null}
          {showRetry && onRetry ? (
            <button
              type="button"
              onClick={onRetry}
              aria-label={t.retryAria}
              title={t.retryAria}
              className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/50 bg-amber-400/15 px-2.5 py-1.5 text-[12px] font-semibold text-amber-50 transition hover:bg-amber-400/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
            >
              <RotateCcw size={12} />
              {t.retry}
            </button>
          ) : null}
          <button
            type="button"
            onClick={onSubmit}
            disabled={busy || prompt.trim().length === 0}
            className="inline-flex items-center gap-1.5 rounded-lg bg-gradient-to-r from-cyan-400 to-sky-500 px-3 py-1.5 text-[12px] font-bold text-slate-950 shadow-md shadow-cyan-500/20 transition hover:brightness-110 disabled:cursor-not-allowed disabled:opacity-40"
          >
            {busy ? (
              <Loader2 size={14} aria-hidden="true" className="cd-spin" />
            ) : (
              <Send size={14} aria-hidden="true" />
            )}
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
                dir="auto"
                title={t.micListeningHint}
              >
                {interimText}
              </span>
            ) : (
              <span className="text-slate-500">{t.micListeningHint}</span>
            )}
            <span className="text-slate-500">· {t.micLiveHint}</span>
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

      {voiceState === "localUnavailable" ? (
        <p role="status" className="rounded-lg border border-amber-400/30 bg-amber-500/10 px-3 py-2 text-[11px] text-amber-200">
          {t.micOnDeviceUnavailable}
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
            <ExternalLink size={12} aria-hidden="true" />
            {t.openMicPage}
          </button>
        </div>
      ) : null}
    </section>
  );
}
