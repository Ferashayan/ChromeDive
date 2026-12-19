import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { browser } from "wxt/browser";
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  parseBgToSidepanel,
  parseSettings,
  type AgentMode,
  type AgentState,
  type BgStateSnapshot,
  type Settings,
} from "@lib/schema";
import {
  LIVE_LOOP_RESTART_MS,
  OnDeviceAvailabilityCache,
  mergeTranscript,
  resolveVoiceLangTag,
  voiceReportChanged,
  widgetStatusLine,
  type VoiceReport,
} from "@lib/voice";
import { PauseActController } from "@lib/voicePauseAct";
import type {
  SpeechRecognitionAvailability,
  SpeechRecognitionCtor,
  SpeechRecognitionLike,
} from "../../src/types/speech";

/**
 * Compact floating voice bar (opened as a small popup window by the background
 * on toolbar-icon click or on the on-page widget's orb). It owns speech
 * recognition + TTS for the Skydive-style flow:
 *   speak → pause ~0.5 s → the plan runs → listens again for the next command.
 * The on-page widget mirrors the status; the full Side Panel is optional.
 */

const MAX_RESTARTS = 3;
const RESTART_BACKOFF_MS = 250;
const MAX_LENGTH = 1000;

type VoiceState = "idle" | "listening" | "denied" | "error" | "unsupported" | "localUnavailable" | "exhausted";

function resolveLangTag(settings: Settings): string {
  return resolveVoiceLangTag(settings.voiceLanguage, settings.language);
}

function sentenceFor(snapshot: BgStateSnapshot | null, arabic: boolean): string {
  if (!snapshot) return arabic ? "جاهز — قل هدفك." : "Ready — say a goal.";
  const step =
    snapshot.plan && snapshot.currentStepIndex !== null
      ? snapshot.plan.steps[snapshot.currentStepIndex]
      : undefined;
  switch (snapshot.state) {
    case "PERCEIVING":
      return arabic ? "جارٍ قراءة الصفحة…" : "Reading the page…";
    case "PLANNING":
      return arabic ? "جارٍ تخطيط الخطوات…" : "Planning the steps…";
    case "AWAITING_CONFIRM":
      return arabic
        ? `يتطلب تأكيدك: ${snapshot.pendingConfirm?.targetLabel ?? ""}`
        : `Needs your approval: ${snapshot.pendingConfirm?.targetLabel ?? ""}`;
    case "EXECUTING":
      return step ? (arabic ? step.instructionAr : step.instructionEn) : arabic ? "جارٍ التنفيذ…" : "Working…";
    case "VERIFYING":
      return arabic ? "جارٍ التحقق من النتيجة…" : "Checking the result…";
    case "DONE":
      return arabic ? "تم." : "Done.";
    case "ERROR":
      return arabic
        ? snapshot.error?.messageAr ?? "حدث خطأ ما."
        : snapshot.error?.messageEn ?? "Something went wrong.";
    default:
      return arabic ? "جاهز — قل هدفك." : "Ready — say a goal.";
  }
}

export default function VoiceApp() {
  const [settings, setSettings] = useState<Settings>({ ...DEFAULT_SETTINGS });
  const [snapshot, setSnapshot] = useState<BgStateSnapshot | null>(null);
  const [mode, setMode] = useState<AgentMode>("act");
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [prompt, setPrompt] = useState("");
  const [interim, setInterim] = useState("");

  const settingsRef = useRef(settings);
  const modeRef = useRef(mode);
  const snapshotRef = useRef<BgStateSnapshot | null>(null);
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const wantListeningRef = useRef(false);
  const committedRef = useRef("");
  const restartTimerRef = useRef<number | null>(null);
  const restartsRef = useRef(0);
  const liveLoopRef = useRef(true);
  const prevBusyRef = useRef(false);
  const langRef = useRef("en-US");
  const promptRef = useRef("");
  /** On-device availability per language tag (probe once, not per session). */
  const localAvailRef = useRef<OnDeviceAvailabilityCache | null>(null);

  const language = settings.language;
  const arabic = language === "ar";
  const langTag = resolveLangTag(settings);
  langRef.current = langTag;
  settingsRef.current = settings;
  modeRef.current = mode;
  promptRef.current = prompt;

  const busy = snapshot
    ? ["PERCEIVING", "PLANNING", "AWAITING_CONFIRM", "EXECUTING", "VERIFYING"].includes(snapshot.state)
    : false;
  const busyRef = useRef(busy);
  busyRef.current = busy;
  const submitRef = useRef<(text: string) => void>(() => {});

  /** Live voice: pause-act scheduler (pure logic shared with the Side Panel). */
  const pauseAct = useMemo(
    () =>
      new PauseActController({
        isActive: () => wantListeningRef.current,
        isBusy: () => busyRef.current,
        onSubmit: (text) => submitRef.current(text),
      }),
    [],
  );

  const send = useCallback((msg: unknown) => {
    void browser.runtime.sendMessage(msg).catch(() => {});
  }, []);

  /** Last (listening, transcript) forwarded to the on-page widget. */
  const lastReportRef = useRef<VoiceReport | null>(null);
  const reportVoice = useCallback(
    (listening: boolean, transcript: string) => {
      const next: VoiceReport = { listening, transcript: transcript.slice(0, 400) };
      // Skip identical reports: each one costs a runtime message, a
      // background→content hop and a widget re-render.
      if (!voiceReportChanged(lastReportRef.current, next)) return;
      lastReportRef.current = next;
      send({ type: "CD_VOICE_STATE", ...next });
    },
    [send],
  );

  const clearRestart = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const hardStop = useCallback(() => {
    wantListeningRef.current = false;
    pauseAct.cancel();
    clearRestart();
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    try {
      rec?.abort();
    } catch {
      /* already ended */
    }
    setInterim("");
    // The mic is closed while the run executes; don't leave the button and
    // status line claiming "listening" (the live loop restarts it after DONE).
    setVoiceState((prev) => (prev === "listening" ? "idle" : prev));
  }, [clearRestart, pauseAct]);

  const submit = useCallback(
    (text: string) => {
      const trimmed = text.trim();
      if (!trimmed || busyRef.current) return;
      hardStop();
      setPrompt(trimmed);
      reportVoice(false, "");
      send({ type: "RUN_PROMPT", prompt: trimmed, mode: modeRef.current });
    },
    [hardStop, reportVoice, send],
  );
  submitRef.current = submit;

  const startRecognition = useCallback(() => {
    const Ctor: SpeechRecognitionCtor | undefined =
      window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor) {
      setVoiceState("unsupported");
      return;
    }
    const recognition = new Ctor();
    recognition.lang = langRef.current;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    let sessionFinal = "";
    let sessionInterim = "";

    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      let finals = "";
      let interimText = "";
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result) continue;
        const text = result[0]?.transcript ?? "";
        if (result.isFinal) finals += text;
        else interimText += text;
      }
      sessionFinal = finals;
      sessionInterim = interimText;
      if (finals || interimText) restartsRef.current = 0;
      const merged = mergeTranscript("", committedRef.current, interimText, finals, {
        maxLength: MAX_LENGTH,
        rawCommitted: true,
      });
      // The FULL visible transcript (finalized + interim), normalized exactly
      // as a session end would commit it. `merged.prompt` alone excludes
      // interim words: using it for pause-act meant interim-only speech could
      // never be acted on, and the widget showed nothing while speaking.
      const live = mergeTranscript("", committedRef.current, interimText, finals, {
        finalize: true,
        maxLength: MAX_LENGTH,
        rawCommitted: true,
      });
      setInterim(merged.interim);
      setPrompt(merged.prompt);
      reportVoice(true, live.prompt);
      // Live voice: act on a short pause while speaking (no tap needed). The
      // pure PauseActController owns the debounce (shorter on engine-final
      // results and session end, longer for mid-phrase/number tails).
      if (settingsRef.current.voicePauseAct && wantListeningRef.current && (finals || interimText)) {
        pauseAct.onResult(live.prompt, Boolean(finals));
      }
    };

    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return;
      if (event.error === "no-speech") return;
      if (event.error === "aborted") return;
      wantListeningRef.current = false;
      clearRestart();
      reportVoice(false, "");
      if (
        event.error === "not-allowed" ||
        event.error === "service-not-allowed" ||
        event.error === "audio-capture"
      ) {
        setVoiceState("denied");
      } else {
        setVoiceState("error");
      }
    };

    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      const hadSpeech = Boolean(sessionFinal || sessionInterim);
      const merged = mergeTranscript("", committedRef.current, sessionInterim, sessionFinal, {
        finalize: true,
        maxLength: MAX_LENGTH,
        rawCommitted: true,
      });
      // Keep the raw dictated text across sessions so phrases split by a
      // continuous=false session boundary still normalize as one utterance.
      committedRef.current = merged.rawSpeech;
      setInterim("");
      if (hadSpeech) setPrompt(merged.prompt);
      if (!wantListeningRef.current) {
        setVoiceState((prev) => (prev === "listening" ? "idle" : prev));
        reportVoice(false, "");
        return;
      }
      // The recognizer ended the session (continuous=false = end of utterance)
      // while the user still wants to listen: let a pending pause-act fire
      // after the short end-of-speech delay instead of waiting out the full one.
      if (hadSpeech && settingsRef.current.voicePauseAct) pauseAct.onSessionEnd(merged.prompt);
      if (restartsRef.current >= MAX_RESTARTS) {
        wantListeningRef.current = false;
        setVoiceState("exhausted");
        reportVoice(false, "");
        return;
      }
      restartsRef.current += 1;
      restartTimerRef.current = window.setTimeout(() => {
        restartTimerRef.current = null;
        if (wantListeningRef.current && recognitionRef.current === null) startRecognition();
      }, RESTART_BACKOFF_MS * restartsRef.current);
    };

    recognitionRef.current = recognition;

    const begin = async (): Promise<void> => {
      if (settingsRef.current.onDeviceOnly) {
        const availFn =
          typeof Ctor.available === "function" ? Ctor.available.bind(Ctor) : null;
        if (!availFn || !("processLocally" in recognition)) {
          wantListeningRef.current = false;
          setVoiceState("localUnavailable");
          return;
        }
        // Probe once per language tag: without the cache this async round trip
        // to the speech service ran before every session start / restart.
        if (localAvailRef.current === null) {
          localAvailRef.current = new OnDeviceAvailabilityCache(async (lang) => {
            const availability: SpeechRecognitionAvailability = await availFn({
              langs: [lang],
              processLocally: true,
            });
            return availability === "available";
          });
        }
        const available = await localAvailRef.current.isAvailable(langRef.current);
        if (!available) {
          wantListeningRef.current = false;
          setVoiceState("localUnavailable");
          return;
        }
        recognition.processLocally = true;
      }
      if (!wantListeningRef.current || recognitionRef.current !== recognition) return;
      try {
        recognition.start();
      } catch {
        recognitionRef.current = null;
        wantListeningRef.current = false;
        setVoiceState("idle");
      }
    };
    void begin();
  }, [clearRestart, pauseAct, reportVoice]);

  const startListening = useCallback(() => {
    if (wantListeningRef.current) return;
    committedRef.current = "";
    pauseAct.reset();
    restartsRef.current = 0;
    wantListeningRef.current = true;
    setInterim("");
    setVoiceState("listening");
    reportVoice(true, promptRef.current);
    startRecognition();
  }, [pauseAct, reportVoice, startRecognition]);

  const stopListening = useCallback(
    (closeEngine = false) => {
      wantListeningRef.current = false;
      pauseAct.cancel();
      clearRestart();
      const rec = recognitionRef.current;
      if (rec) {
        try {
          rec.stop();
        } catch {
          if (recognitionRef.current === rec) recognitionRef.current = null;
          setInterim("");
        }
      }
      setVoiceState((prev) => (prev === "listening" ? "idle" : prev));
      reportVoice(false, "");
      // The voice engine lives in a pinned background tab; close it when the
      // user ends voice so no stray tab stays around (the orb recreates it).
      if (closeEngine) window.setTimeout(() => window.close(), 250);
    },
    [clearRestart, pauseAct, reportVoice],
  );

  /* ------------------------------ lifecycle ------------------------------ */

  useEffect(() => {
    void (async () => {
      let loaded: Settings = { ...DEFAULT_SETTINGS };
      try {
        const stored = await browser.storage.local.get(SETTINGS_STORAGE_KEY);
        loaded = parseSettings(stored[SETTINGS_STORAGE_KEY]);
      } catch {
        /* defaults */
      }
      // Apply the stored settings to the refs the recognition path reads BEFORE
      // starting, so the mic opens immediately after the storage read (no
      // fixed 250 ms boot delay and no wait for a React re-render).
      settingsRef.current = loaded;
      langRef.current = resolveLangTag(loaded);
      setSettings(loaded);
      send({ type: "GET_STATE" });
      startListening();
    })();
    return () => {
      wantListeningRef.current = false;
      pauseAct.cancel();
      clearRestart();
      try {
        recognitionRef.current?.abort();
      } catch {
        /* ignore */
      }
      recognitionRef.current = null;
      reportVoice(false, "");
    };
  }, [clearRestart, pauseAct, reportVoice, send, startListening]);

  useEffect(() => {
    const onMessage = (raw: unknown) => {
      const parsed = parseBgToSidepanel(raw);
      if (parsed) {
        setSnapshot(parsed.state);
        snapshotRef.current = parsed.state;
        return;
      }
      if (raw && typeof raw === "object" && (raw as { type?: unknown }).type === "CD_VOICE_TOGGLE") {
        if (wantListeningRef.current) stopListening(true);
        else startListening();
      }
    };
    browser.runtime.onMessage.addListener(onMessage);
    return () => browser.runtime.onMessage.removeListener(onMessage);
  }, [startListening, stopListening]);

  // Live loop: after a voice-started run ends, listen again for the next command.
  useEffect(() => {
    const wasBusy = prevBusyRef.current;
    prevBusyRef.current = busy;
    if (wasBusy && !busy && liveLoopRef.current && !wantListeningRef.current) {
      const timer = window.setTimeout(() => {
        if (liveLoopRef.current && !busyRef.current && !wantListeningRef.current) {
          committedRef.current = "";
          pauseAct.reset();
          setPrompt("");
          startListening();
        }
      }, LIVE_LOOP_RESTART_MS);
      return () => window.clearTimeout(timer);
    }
  }, [busy, pauseAct, startListening]);

  const listening = voiceState === "listening";
  const pending = snapshot?.state === "AWAITING_CONFIRM" && snapshot.pendingConfirm !== null;
  const statusLine = widgetStatusLine({
    listening,
    transcript: `${prompt}${interim ? ` ${interim}` : ""}`,
    sentence: sentenceFor(snapshot, arabic),
    listeningLabel: arabic ? "أستمع…" : "Listening…",
  });
  const statePill = useMemo(() => snapshot?.state ?? "IDLE", [snapshot]);

  return (
    <div dir={arabic ? "rtl" : "ltr"} className="flex h-screen flex-col gap-2 bg-[#070b14] px-3 py-2.5 text-slate-100">
      <div className="flex items-center gap-2">
        <button
          type="button"
          onClick={() => (listening ? stopListening(true) : startListening())}
          aria-pressed={listening}
          aria-label={listening ? (arabic ? "إيقاف الاستماع" : "Stop listening") : arabic ? "ابدأ التحدث" : "Start talking"}
          className={`inline-flex h-9 w-9 shrink-0 items-center justify-center rounded-full text-slate-950 transition ${
            listening
              ? "bg-gradient-to-br from-cyan-300 to-fuchsia-400 shadow-[0_0_0_4px_rgba(34,211,238,0.25)]"
              : "bg-gradient-to-br from-cyan-400 to-sky-500 hover:brightness-110"
          }`}
        >
          <svg width="18" height="18" viewBox="0 0 24 24" fill="none" aria-hidden="true">
            <rect x="9" y="3" width="6" height="11" rx="3" fill="currentColor" />
            <path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3" stroke="currentColor" strokeWidth="2" strokeLinecap="round" />
          </svg>
        </button>
        <div className="min-w-0 flex-1">
          <p className="truncate text-[12px] font-semibold text-slate-100" role="status" aria-live="polite" dir="auto">
            {statusLine}
          </p>
          <p className="text-[10px] text-slate-400">
            {listening
              ? arabic
                ? "توقّف لحظة للتنفيذ تلقائياً · اضغط للإيقاف"
                : "Pause briefly to run · click to stop"
              : voiceState === "denied"
                ? arabic
                  ? "الميكروفون محظور — افتح صفحة الإعداد"
                  : "Microphone blocked — open setup"
                : voiceState === "error" || voiceState === "localUnavailable" || voiceState === "unsupported"
                  ? arabic
                    ? "التعرّف على الكلام غير متاح"
                    : "Speech recognition unavailable"
                  : `${statePill}`}
          </p>
        </div>
        {voiceState === "denied" ? (
          <button
            type="button"
            onClick={() => void browser.tabs.create({ url: browser.runtime.getURL("/permission.html") })}
            className="rounded-lg border border-amber-300/50 bg-amber-400/15 px-2 py-1 text-[10px] font-bold text-amber-100 hover:bg-amber-400/25"
          >
            {arabic ? "إعداد الميكروفون" : "Mic setup"}
          </button>
        ) : null}
        <button
          type="button"
          onClick={() => setMode(mode === "act" ? "guide" : "act")}
          className="rounded-lg border border-white/15 bg-white/5 px-2 py-1 text-[10px] font-bold text-slate-200 hover:bg-white/10"
        >
          {mode === "act" ? (arabic ? "نفّذ" : "Act") : arabic ? "أرشدني" : "Guide"}
        </button>
        <button
          type="button"
          onClick={() => window.close()}
          aria-label={arabic ? "إغلاق" : "Close"}
          className="rounded-lg px-2 py-1 text-[12px] text-slate-400 hover:bg-white/10 hover:text-slate-100"
        >
          ✕
        </button>
      </div>

      {pending && snapshot?.pendingConfirm ? (
        <div className="flex items-center gap-1.5 rounded-lg border border-amber-400/40 bg-amber-500/10 px-2 py-1.5">
          <span className="min-w-0 flex-1 truncate text-[11px] font-semibold text-amber-100">
            {snapshot.pendingConfirm.targetLabel}
          </span>
          <button
            type="button"
            onClick={() => send({ type: "APPROVE_STEP" })}
            className="rounded-md border border-emerald-300/50 bg-emerald-400/15 px-2 py-1 text-[10px] font-bold text-emerald-100"
          >
            {arabic ? "موافقة" : "Approve"}
          </button>
          <button
            type="button"
            onClick={() => send({ type: "SKIP_STEP" })}
            className="rounded-md border border-white/15 bg-white/5 px-2 py-1 text-[10px] font-bold text-slate-200"
          >
            {arabic ? "تخطي" : "Skip"}
          </button>
          <button
            type="button"
            onClick={() => send({ type: "CANCEL_PLAN" })}
            className="rounded-md border border-red-300/50 bg-red-400/15 px-2 py-1 text-[10px] font-bold text-red-100"
          >
            {arabic ? "إلغاء" : "Cancel"}
          </button>
        </div>
      ) : null}
    </div>
  );
}
