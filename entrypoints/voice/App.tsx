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
import { mergeTranscript, pickSpeechVoice } from "@lib/voice";
import type {
  SpeechRecognitionAvailability,
  SpeechRecognitionCtor,
  SpeechRecognitionLike,
} from "../../src/types/speech";

/**
 * Compact floating voice bar (opened as a small popup window by the background
 * on toolbar-icon click or on the on-page widget's orb). It owns speech
 * recognition + TTS for the Skydive-style flow:
 *   speak → pause ~1 s → the plan runs → it speaks the steps → listens again.
 * The on-page widget mirrors the status; the full Side Panel is optional.
 */

const MAX_RESTARTS = 3;
const RESTART_BACKOFF_MS = 250;
const PAUSE_ACT_MS = 1000;
const MAX_LENGTH = 1000;

type VoiceState = "idle" | "listening" | "denied" | "error" | "unsupported" | "localUnavailable" | "exhausted";

function resolveLangTag(settings: Settings): string {
  if (settings.voiceLanguage === "en-US" || settings.voiceLanguage === "ar-SA") {
    return settings.voiceLanguage;
  }
  return settings.language === "ar" ? "ar-SA" : "en-US";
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
  const liveCandidateRef = useRef("");
  const liveSubmittedRef = useRef("");
  const pauseTimerRef = useRef<number | null>(null);
  const restartTimerRef = useRef<number | null>(null);
  const restartsRef = useRef(0);
  const liveLoopRef = useRef(true);
  const speakRunRef = useRef(false);
  const spokenKeyRef = useRef("");
  const prevBusyRef = useRef(false);
  const langRef = useRef("en-US");
  const promptRef = useRef("");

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

  const send = useCallback((msg: unknown) => {
    void browser.runtime.sendMessage(msg).catch(() => {});
  }, []);

  const reportVoice = useCallback(
    (listening: boolean, transcript: string) => {
      send({ type: "CD_VOICE_STATE", listening, transcript: transcript.slice(0, 400) });
    },
    [send],
  );

  const speak = useCallback((text: string) => {
    if (!settingsRef.current.voiceSpeakBack || !text.trim()) return;
    try {
      if (typeof window.speechSynthesis === "undefined") return;
      // Select an actual installed voice for the language; if none exists stay
      // silent instead of letting Chrome fall back to a wrong-language voice.
      const voice = pickSpeechVoice(langRef.current, window.speechSynthesis.getVoices());
      if (!voice) return;
      const u = new SpeechSynthesisUtterance(text.slice(0, 300));
      u.voice = voice;
      u.lang = voice.lang;
      u.rate = 1.05;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(u);
    } catch {
      /* ignore */
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    try {
      if (typeof window.speechSynthesis !== "undefined") window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }, []);

  const clearPause = useCallback(() => {
    if (pauseTimerRef.current !== null) {
      window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
  }, []);

  const clearRestart = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const hardStop = useCallback(() => {
    wantListeningRef.current = false;
    clearPause();
    clearRestart();
    const rec = recognitionRef.current;
    recognitionRef.current = null;
    try {
      rec?.abort();
    } catch {
      /* already ended */
    }
    setInterim("");
  }, [clearPause, clearRestart]);

  const submit = useCallback(
    (text: string, fromVoice: boolean) => {
      const trimmed = text.trim();
      if (!trimmed || busyRef.current) return;
      hardStop();
      setPrompt(trimmed);
      reportVoice(false, "");
      speakRunRef.current = fromVoice;
      spokenKeyRef.current = "";
      send({ type: "RUN_PROMPT", prompt: trimmed, mode: modeRef.current });
    },
    [hardStop, reportVoice, send],
  );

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
      });
      setInterim(merged.interim);
      setPrompt(merged.prompt);
      liveCandidateRef.current = merged.prompt;
      reportVoice(true, merged.prompt);
      // Live voice: act on a ~1 s pause while speaking (no tap needed).
      if (settingsRef.current.voicePauseAct && wantListeningRef.current && (finals || interimText)) {
        clearPause();
        pauseTimerRef.current = window.setTimeout(() => {
          pauseTimerRef.current = null;
          if (!wantListeningRef.current || busyRef.current) return;
          const text = liveCandidateRef.current.trim();
          const words = text.split(/\s+/).filter(Boolean).length;
          if (words >= 2 && text !== liveSubmittedRef.current) {
            liveSubmittedRef.current = text;
            submit(text, true);
          }
        }, PAUSE_ACT_MS);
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
      });
      committedRef.current = merged.speech;
      setInterim("");
      if (hadSpeech) setPrompt(merged.prompt);
      if (!wantListeningRef.current) {
        setVoiceState((prev) => (prev === "listening" ? "idle" : prev));
        reportVoice(false, "");
        return;
      }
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
        try {
          const availability: SpeechRecognitionAvailability = await availFn({
            langs: [langRef.current],
            processLocally: true,
          });
          if (availability !== "available") {
            wantListeningRef.current = false;
            setVoiceState("localUnavailable");
            return;
          }
          recognition.processLocally = true;
        } catch {
          wantListeningRef.current = false;
          setVoiceState("localUnavailable");
          return;
        }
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
  }, [clearPause, clearRestart, reportVoice, submit]);

  const startListening = useCallback(() => {
    if (wantListeningRef.current) return;
    committedRef.current = "";
    liveCandidateRef.current = "";
    liveSubmittedRef.current = "";
    restartsRef.current = 0;
    wantListeningRef.current = true;
    setInterim("");
    setVoiceState("listening");
    reportVoice(true, promptRef.current);
    startRecognition();
  }, [reportVoice, startRecognition]);

  const stopListening = useCallback(
    (closeEngine = false) => {
      wantListeningRef.current = false;
      clearPause();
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
    [clearPause, clearRestart, reportVoice],
  );

  /* ------------------------------ lifecycle ------------------------------ */

  useEffect(() => {
    void (async () => {
      try {
        const stored = await browser.storage.local.get(SETTINGS_STORAGE_KEY);
        setSettings(parseSettings(stored[SETTINGS_STORAGE_KEY]));
      } catch {
        /* defaults */
      }
      send({ type: "GET_STATE" });
      window.setTimeout(() => startListening(), 250);
    })();
    return () => {
      wantListeningRef.current = false;
      clearPause();
      clearRestart();
      try {
        recognitionRef.current?.abort();
      } catch {
        /* ignore */
      }
      recognitionRef.current = null;
      stopSpeaking();
      reportVoice(false, "");
    };
  }, [clearPause, clearRestart, reportVoice, send, startListening, stopSpeaking]);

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
          liveSubmittedRef.current = "";
          setPrompt("");
          startListening();
        }
      }, 700);
      return () => window.clearTimeout(timer);
    }
  }, [busy, startListening]);

  // Speak-back for voice-started runs.
  useEffect(() => {
    if (!speakRunRef.current || !settings.voiceSpeakBack || !snapshot) return;
    // Speak the language of the TTS voice (Arabic instructions for an Arabic voice).
    const speakArabic = langRef.current.toLowerCase().startsWith("ar");
    const state = snapshot.state;
    if (state === "AWAITING_CONFIRM" && snapshot.pendingConfirm) {
      const key = `confirm:${snapshot.pendingConfirm.stepIndex}`;
      if (spokenKeyRef.current !== key) {
        spokenKeyRef.current = key;
        speak(
          speakArabic
            ? `يتطلب تأكيدك: ${snapshot.pendingConfirm.step.instructionAr}`
            : `Needs your approval: ${snapshot.pendingConfirm.step.instructionEn}`,
        );
      }
      return;
    }
    if (state === "DONE") {
      if (spokenKeyRef.current !== "done") {
        spokenKeyRef.current = "done";
        speak(speakArabic ? "تم." : "Done.");
      }
      return;
    }
    if (state === "ERROR" && snapshot.error) {
      const key = `error:${snapshot.error.code}`;
      if (spokenKeyRef.current !== key) {
        spokenKeyRef.current = key;
        speak(speakArabic ? snapshot.error.messageAr : snapshot.error.messageEn);
      }
      return;
    }
    const idx = snapshot.currentStepIndex;
    if (snapshot.plan && idx !== null && snapshot.plan.steps[idx]) {
      const key = `step:${idx}:${snapshot.plan.steps[idx].type}`;
      if (spokenKeyRef.current !== key) {
        spokenKeyRef.current = key;
        const step = snapshot.plan.steps[idx];
        if (idx === 0) {
          speak(speakArabic ? `${snapshot.plan.summary}. ${step.instructionAr}` : `${snapshot.plan.summary}. ${step.instructionEn}`);
        } else {
          speak(speakArabic ? step.instructionAr : step.instructionEn);
        }
      }
    }
  }, [snapshot, settings.voiceSpeakBack, speak]);

  const listening = voiceState === "listening";
  const pending = snapshot?.state === "AWAITING_CONFIRM" && snapshot.pendingConfirm !== null;
  const statusLine = listening && (interim || prompt) ? prompt + (interim ? ` ${interim}` : "") : sentenceFor(snapshot, arabic);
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
                ? "توقّف نحو ثانية للتنفيذ تلقائياً · اضغط للإيقاف"
                : "Pause ~1 s to run · click to stop"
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
