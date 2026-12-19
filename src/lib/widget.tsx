import { useSyncExternalStore } from "react";
import { browser } from "wxt/browser";
import { widgetStatusLine } from "@lib/voice";

/**
 * Floating on-page widget (Skydive-style): a small orb + a one-sentence status
 * pill rendered inside the same Shadow DOM root as the step overlay.
 *
 * It is HIDDEN until the background sends SHOW_WIDGET (toolbar-icon click), so
 * eval runs and background plan execution are never affected by it.
 * Actions are forwarded to the background as WIDGET_ACTION messages; the orb
 * toggles the compact voice-bar window (speech + TTS live in an extension page).
 */

export interface WidgetState {
  visible: boolean;
  state: string;
  mode: "guide" | "act";
  language: "en" | "ar";
  sentenceEn: string;
  sentenceAr: string;
  pending: boolean;
  listening: boolean;
  transcript: string;
}

const INITIAL: WidgetState = {
  visible: false,
  state: "IDLE",
  mode: "guide",
  language: "en",
  sentenceEn: "Ready.",
  sentenceAr: "جاهز.",
  pending: false,
  listening: false,
  transcript: "",
};

let current: WidgetState = INITIAL;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

function getSnapshot(): WidgetState {
  return current;
}

export const widgetController = {
  show(): void {
    current = { ...current, visible: true };
    emit();
  },
  hide(): void {
    current = { ...current, visible: false, pending: false };
    emit();
  },
  setStateUpdate(update: {
    state: string;
    mode: "guide" | "act";
    language: "en" | "ar";
    sentenceEn: string;
    sentenceAr: string;
    pending: boolean;
  }): void {
    current = { ...current, ...update };
    emit();
  },
  setVoice(update: { listening: boolean; transcript: string }): void {
    current = { ...current, listening: update.listening, transcript: update.transcript };
    emit();
  },
  reset(): void {
    current = INITIAL;
    emit();
  },
};

function act(action: "toggle_voice" | "approve" | "skip" | "cancel" | "open_panel" | "hide"): void {
  void browser.runtime.sendMessage({ type: "WIDGET_ACTION", action }).catch(() => {
    /* background asleep or tab closing — ignore */
  });
}

export function WidgetRoot() {
  const s = useSyncExternalStore(subscribe, getSnapshot);
  if (!s.visible) return null;

  const arabic = s.language === "ar";
  const busy = ["PERCEIVING", "PLANNING", "EXECUTING", "VERIFYING"].includes(s.state);
  const confirm = s.pending && s.state === "AWAITING_CONFIRM";
  const sentence = widgetStatusLine({
    listening: s.listening,
    transcript: s.transcript,
    sentence: arabic ? s.sentenceAr : s.sentenceEn,
    listeningLabel: arabic ? "أستمع…" : "Listening…",
  });
  const orbClass = [
    "cd-orb",
    s.listening ? "cd-orb--listening" : "",
    busy ? "cd-orb--busy" : "",
    confirm ? "cd-orb--confirm" : "",
  ]
    .filter(Boolean)
    .join(" ");

  return (
    <div className="cd-widget" dir={arabic ? "rtl" : "ltr"}>
      <button
        type="button"
        className={orbClass}
        onClick={() => act("toggle_voice")}
        aria-label={arabic ? "الميكروفون — اضغط للتحدث" : "Microphone — click to speak"}
        title={arabic ? "تحدّث مع ChromeDive" : "Talk to ChromeDive"}
      >
        <svg width="22" height="22" viewBox="0 0 24 24" fill="none" aria-hidden="true">
          <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
          <path
            d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"
            stroke="currentColor"
            strokeWidth="2"
            strokeLinecap="round"
          />
        </svg>
      </button>
      <div className="cd-widget-panel">
        <p className="cd-widget-sentence" role="status" aria-live="polite">
          {sentence}
        </p>
        {confirm ? (
          <div className="cd-widget-actions">
            <button type="button" className="cd-widget-btn cd-widget-btn--ok" onClick={() => act("approve")}>
              {arabic ? "موافقة" : "Approve"}
            </button>
            <button type="button" className="cd-widget-btn" onClick={() => act("skip")}>
              {arabic ? "تخطي" : "Skip"}
            </button>
            <button type="button" className="cd-widget-btn cd-widget-btn--danger" onClick={() => act("cancel")}>
              {arabic ? "إلغاء" : "Cancel"}
            </button>
          </div>
        ) : null}
        <div className="cd-widget-meta">
          <span className="cd-widget-mode">
            {s.mode === "guide" ? (arabic ? "أرشدني" : "Guide") : arabic ? "نفّذ عني" : "Act"}
          </span>
          <button type="button" className="cd-widget-link" onClick={() => act("open_panel")}>
            {arabic ? "اللوحة" : "Panel"}
          </button>
          <button
            type="button"
            className="cd-widget-close"
            onClick={() => act("hide")}
            aria-label={arabic ? "إخفاء" : "Hide"}
          >
            ✕
          </button>
        </div>
      </div>
    </div>
  );
}
