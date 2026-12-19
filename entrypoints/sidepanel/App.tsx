import { Globe, Keyboard, Lock, X } from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { browser } from "wxt/browser";
import { ErrorBanner, NoticeBanner } from "@components/ErrorBanner";
import { Header } from "@components/Header";
import { JsonTrace } from "@components/JsonTrace";
import { ModeSwitcher } from "@components/ModeSwitcher";
import { PlanSummary } from "@components/PlanSummary";
import { PromptComposer, type VoiceState } from "@components/PromptComposer";
import {
  HISTORY_LIMIT,
  HISTORY_PROMPT_MAX,
  HISTORY_STORAGE_KEY,
  buildSafetyEvents,
  makeHistoryId,
  parseHistory,
  type RunHistoryEntry,
  type SafetyConfirmInput,
} from "@components/runHistoryModel";
import { StepsTimeline } from "@components/StepsTimeline";
import { getStrings, type UiKey } from "@lib/i18n";
import { mergeTranscript, pickSpeechVoice } from "@lib/voice";
import {
  BgStateSnapshotSchema,
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  parseBgToSidepanel,
  parseSettings,
  type AgentMode,
  type AgentState,
  type BgStateSnapshot,
  type Language,
  type Settings,
  type SidepanelToBgMessage,
  type VoiceLanguage,
} from "@lib/schema";
import type {
  SpeechRecognitionAvailability,
  SpeechRecognitionCtor,
  SpeechRecognitionLike,
} from "../../src/types/speech";

const BUSY_STATES: ReadonlySet<AgentState> = new Set([
  "PERCEIVING",
  "PLANNING",
  "EXECUTING",
  "VERIFYING",
]);

/** A run is in flight while the engine is busy or waiting for confirmation. */
function isRunActive(state: AgentState): boolean {
  return BUSY_STATES.has(state) || state === "AWAITING_CONFIRM";
}

/** States that get a polite screen-reader announcement on transition. */
const ANNOUNCE_KEY: Partial<Record<AgentState, UiKey>> = {
  PLANNING: "announcePlanning",
  AWAITING_CONFIRM: "announceAwaitingConfirm",
  DONE: "announceDone",
  ERROR: "announceError",
};
/** Consecutive unexpected engine ends (with no speech) before giving up. */
const MAX_VOICE_RESTARTS = 3;
/** Base backoff between auto-restarts; grows linearly with the attempt count. */
const VOICE_RESTART_BACKOFF_MS = 250;
const PROMPT_MAX_LENGTH = 1000;

/**
 * Resolves the speech-recognition language tag used for `recognition.lang`
 * and the on-device availability probe. "auto" follows the UI language.
 */
function resolveVoiceLangTag(voiceLanguage: VoiceLanguage, uiLanguage: Language): string {
  if (voiceLanguage !== "auto") return voiceLanguage;
  return uiLanguage === "ar" ? "ar-SA" : "en-US";
}

async function sendToBg(message: SidepanelToBgMessage): Promise<Record<string, unknown> | null> {
  try {
    const response = (await browser.runtime.sendMessage(message)) as Record<string, unknown> | undefined;
    return response ?? null;
  } catch {
    return null;
  }
}

/* --------------------------- lazy-loaded panels --------------------------- */
// Heavy, non-critical UI (settings drawer, run-history list, confirm card) is
// split out of the initial side-panel chunk. The JSON trace stays eager so the
// "Inspect JSON trace" disclosure opens synchronously with its <pre> content.
const loadSettingsDrawer = () => import("@components/SettingsDrawer");
const loadRunHistory = () => import("@components/RunHistory");
const loadConfirmCard = () => import("@components/ConfirmCard");

const SettingsDrawer = lazy(() =>
  loadSettingsDrawer().then((module) => ({ default: module.SettingsDrawer })),
);
const RunHistory = lazy(() =>
  loadRunHistory().then((module) => ({ default: module.RunHistory })),
);
const ConfirmCard = lazy(() =>
  loadConfirmCard().then((module) => ({ default: module.ConfirmCard })),
);

/** Collapsed-history placeholder that matches the section's height (no layout shift). */
function HistoryFallback() {
  return (
    <section
      aria-hidden="true"
      className="flex items-center gap-2 rounded-xl border border-white/10 bg-slate-900/50 px-3 py-2.5"
    >
      <span className="h-3.5 w-3.5 shrink-0 animate-pulse rounded bg-white/10" />
      <span className="h-[14px] w-20 animate-pulse rounded bg-white/10" />
    </section>
  );
}

/** Card-shaped placeholder while the confirmation dialog chunk loads. */
function ConfirmFallback() {
  return (
    <section
      aria-hidden="true"
      className="space-y-2 rounded-2xl border border-amber-400/40 bg-amber-500/[0.06] p-3.5"
    >
      <span className="block h-3.5 w-32 animate-pulse rounded bg-amber-200/15" />
      <span className="block h-3 w-full animate-pulse rounded bg-white/10" />
    </section>
  );
}

/** Warms the on-demand chunks when the browser is idle so first open is instant. */
function prefetchLazyPanels(): () => void {
  let cancelled = false;
  const warm = (): void => {
    if (cancelled) return;
    void loadSettingsDrawer().catch(() => {});
    void loadConfirmCard().catch(() => {});
    void loadRunHistory().catch(() => {});
  };
  const idleWindow = window as Window & {
    requestIdleCallback?: (callback: () => void, options?: { timeout: number }) => number;
    cancelIdleCallback?: (handle: number) => void;
  };
  if (typeof idleWindow.requestIdleCallback === "function") {
    const handle = idleWindow.requestIdleCallback(warm, { timeout: 2000 });
    return () => {
      cancelled = true;
      idleWindow.cancelIdleCallback?.(handle);
    };
  }
  const timer = window.setTimeout(warm, 1200);
  return () => {
    cancelled = true;
    window.clearTimeout(timer);
  };
}

export default function App() {
  const [settings, setSettings] = useState<Settings>({ ...DEFAULT_SETTINGS });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<BgStateSnapshot | null>(null);
  const [mode, setMode] = useState<AgentMode>("guide");
  const [prompt, setPrompt] = useState("");
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [interimText, setInterimText] = useState("");
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [dismissedNotice, setDismissedNotice] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const [history, setHistory] = useState<RunHistoryEntry[]>([]);
  /** Mirror of `history` so async transition handlers always append to the latest list. */
  const historyRef = useRef<RunHistoryEntry[]>([]);
  /** Last agent state observed from a snapshot (null before the first one). */
  const historyPrevStateRef = useRef<AgentState | null>(null);
  /** Prompt submitted from this panel for the run that is about to start. */
  const pendingPromptRef = useRef("");
  /** Last prompt + mode submitted from this panel, for the Retry affordance. */
  const lastRunRef = useRef<{ prompt: string; mode: AgentMode } | null>(null);
  /** Prompt of the run currently in flight, captured when it starts. */
  const activePromptRef = useRef("");
  /** Safety Gate confirmations shown during the in-flight run (for the audit log). */
  const confirmsRef = useRef<SafetyConfirmInput[]>([]);
  /** Dedup keys (`stepIndex:reasonCode`) of confirmations already captured. */
  const seenConfirmKeysRef = useRef<Set<string>>(new Set());
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const basePromptRef = useRef("");
  const prevStateRef = useRef<AgentState | null>(null);
  const settingsTriggerRef = useRef<HTMLElement | null>(null);
  const wasSettingsOpenRef = useRef(false);
  const shortcutsTriggerRef = useRef<HTMLButtonElement | null>(null);
  /** Finalized dictated speech committed by previous recognition sessions (excludes user-typed base). */
  const committedRef = useRef("");
  /** Latest unfinalized words, shown muted/italic and committed on session end. */
  const interimRef = useRef("");
  /** True while the user wants dictation active (drives auto-restart on end). */
  const wantListeningRef = useRef(false);
  /** Consecutive auto-restart attempts since the last recognized speech. */
  const restartsRef = useRef(0);
  const restartTimerRef = useRef<number | null>(null);
  /** null = not probed yet; false = use default engine; true = on-device available. */
  const preferLocalRef = useRef<boolean | null>(null);
  const onDeviceOnlyRef = useRef(settings.onDeviceOnly);
  const voiceAutoRunRef = useRef(settings.voiceAutoRun);
  const voicePauseActRef = useRef(settings.voicePauseAct);
  const voiceSpeakBackRef = useRef(settings.voiceSpeakBack);
  /** True only when the user ended dictation themselves (tap mic / release PTT). */
  const autoRunOnEndRef = useRef(false);
  const busyRef = useRef(false);
  const submitPromptRef = useRef<(text: string, fromVoice?: boolean) => void>(() => {});
  /** Live voice: pause-act timer + latest candidate text while speaking. */
  const pauseTimerRef = useRef<number | null>(null);
  const liveCandidateRef = useRef("");
  const liveSubmittedRef = useRef("");
  /** True while the user wants live voice to resume listening after each run. */
  const liveLoopRef = useRef(false);
  const startFreshListeningRef = useRef<() => void>(() => {});
  /** Speak-back (TTS) state. */
  const speakRunRef = useRef(false);
  const spokenKeyRef = useRef("");
  const prevBusyRef = useRef(false);

  const language = settings.language;
  const voiceLangTag = resolveVoiceLangTag(settings.voiceLanguage, language);
  const voiceLangRef = useRef(voiceLangTag);
  const t = useMemo(() => getStrings(language), [language]);
  const dir = language === "ar" ? "rtl" : "ltr";

  // Keep the document root's lang/dir in sync with the UI language so the
  // page-level direction (scrollbars, selection, AT) matches the panel.
  useEffect(() => {
    const root = document.documentElement;
    root.lang = language;
    root.dir = dir;
  }, [language, dir]);

  useEffect(() => {
    voiceLangRef.current = voiceLangTag;
    // On-device availability is probed per language; re-probe after a change.
    preferLocalRef.current = null;
  }, [voiceLangTag]);

  useEffect(() => {
    onDeviceOnlyRef.current = settings.onDeviceOnly;
  }, [settings.onDeviceOnly]);

  useEffect(() => {
    voiceAutoRunRef.current = settings.voiceAutoRun;
  }, [settings.voiceAutoRun]);

  useEffect(() => {
    voicePauseActRef.current = settings.voicePauseAct;
  }, [settings.voicePauseAct]);

  useEffect(() => {
    voiceSpeakBackRef.current = settings.voiceSpeakBack;
  }, [settings.voiceSpeakBack]);

  // Load the lazy panel chunks once the browser is idle (first open is instant).
  useEffect(() => prefetchLazyPanels(), []);

  /* ------------------------------ settings ------------------------------ */
  useEffect(() => {
    void (async () => {
      try {
        const stored = await browser.storage.local.get(SETTINGS_STORAGE_KEY);
        setSettings(parseSettings(stored[SETTINGS_STORAGE_KEY]));
      } catch {
        /* keep defaults */
      }
    })();
  }, []);

  const updateSettings = useCallback((patch: Partial<Settings>) => {
    setSettings((previous) => {
      const next = { ...previous, ...patch };
      void browser.storage.local.set({ [SETTINGS_STORAGE_KEY]: next }).catch(() => {});
      return next;
    });
  }, []);

  /* ------------------------------- history ------------------------------- */
  useEffect(() => {
    void (async () => {
      try {
        const stored = await browser.storage.local.get(HISTORY_STORAGE_KEY);
        const loaded = parseHistory(stored[HISTORY_STORAGE_KEY]);
        historyRef.current = loaded;
        setHistory(loaded);
      } catch {
        /* keep empty history */
      }
    })();
  }, []);

  const persistHistory = useCallback((next: RunHistoryEntry[]) => {
    const capped = next.slice(0, HISTORY_LIMIT);
    historyRef.current = capped;
    setHistory(capped);
    void browser.storage.local.set({ [HISTORY_STORAGE_KEY]: capped }).catch(() => {});
  }, []);

  const clearHistory = useCallback(() => {
    persistHistory([]);
  }, [persistHistory]);

  /* --------------------------- background state -------------------------- */
  useEffect(() => {
    const listener = (raw: unknown): boolean => {
      const message = parseBgToSidepanel(raw);
      if (message?.type === "STATE_SNAPSHOT") setSnapshot(message.state);
      return false;
    };
    browser.runtime.onMessage.addListener(listener);
    void sendToBg({ type: "GET_STATE" }).then((response) => {
      if (response?.ok && response.state) {
        const parsed = BgStateSnapshotSchema.safeParse(response.state);
        if (parsed.success) setSnapshot(parsed.data);
      }
    });
    return () => browser.runtime.onMessage.removeListener(listener);
  }, []);

  const agentState: AgentState = snapshot?.state ?? "IDLE";
  const busy = BUSY_STATES.has(agentState);
  const siteAccess = snapshot?.siteAccess ?? "needs_permission";

  /* -------------------------------- voice -------------------------------- */
  const clearRestartTimer = useCallback(() => {
    if (restartTimerRef.current !== null) {
      window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
    }
  }, []);

  const clearPauseTimer = useCallback(() => {
    if (pauseTimerRef.current !== null) {
      window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
    }
  }, []);

  /** Text-to-speech for voice-started runs (plan summary, steps, outcome). */
  const speak = useCallback((text: string) => {
    if (!voiceSpeakBackRef.current || !text.trim()) return;
    try {
      if (typeof window.speechSynthesis === "undefined") return;
      // Select an actual installed voice for the language; if none exists stay
      // silent instead of letting Chrome fall back to a wrong-language voice.
      const voice = pickSpeechVoice(voiceLangRef.current, window.speechSynthesis.getVoices());
      if (!voice) return;
      const utterance = new SpeechSynthesisUtterance(text.slice(0, 300));
      utterance.voice = voice;
      utterance.lang = voice.lang;
      utterance.rate = 1.05;
      window.speechSynthesis.cancel();
      window.speechSynthesis.speak(utterance);
    } catch {
      /* TTS unavailable — ignore */
    }
  }, []);

  const stopSpeaking = useCallback(() => {
    try {
      if (typeof window.speechSynthesis !== "undefined") window.speechSynthesis.cancel();
    } catch {
      /* ignore */
    }
  }, []);

  /** Hard stop: user submitted a plan, cancelled, or the panel unmounted. */
  const stopVoice = useCallback(() => {
    wantListeningRef.current = false;
    autoRunOnEndRef.current = false;
    clearPauseTimer();
    liveCandidateRef.current = "";
    clearRestartTimer();
    const recognition = recognitionRef.current;
    recognitionRef.current = null;
    try {
      recognition?.abort();
    } catch {
      /* already ended */
    }
    interimRef.current = "";
    setInterimText("");
    setVoiceState((previous) => (previous === "listening" ? "idle" : previous));
  }, [clearPauseTimer, clearRestartTimer]);

  useEffect(
    () => () => {
      wantListeningRef.current = false;
      liveLoopRef.current = false;
      if (restartTimerRef.current !== null) window.clearTimeout(restartTimerRef.current);
      restartTimerRef.current = null;
      if (pauseTimerRef.current !== null) window.clearTimeout(pauseTimerRef.current);
      pauseTimerRef.current = null;
      try {
        recognitionRef.current?.abort();
      } catch {
        /* already ended */
      }
      recognitionRef.current = null;
      try {
        if (typeof window.speechSynthesis !== "undefined") window.speechSynthesis.cancel();
      } catch {
        /* ignore */
      }
    },
    [],
  );

  /**
   * Creates and starts one recognition session. The engine ends after each
   * utterance/silence (continuous=false is the most reliable mode across
   * Chrome builds), so `onend` re-invokes this while the user still wants
   * listening — giving continuous dictation with a bounded retry cap.
   */
  const startRecognition = useCallback(() => {
    const Ctor: SpeechRecognitionCtor | undefined =
      window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor) {
      wantListeningRef.current = false;
      setVoiceState("unsupported");
      return;
    }
    const langTag = voiceLangRef.current;
    const recognition = new Ctor();
    recognition.lang = langTag;
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;

    let sessionFinal = "";
    let sessionInterim = "";

    recognition.onresult = (event) => {
      if (recognitionRef.current !== recognition) return;
      let finals = "";
      let interim = "";
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        if (!result) continue;
        const text = result[0]?.transcript ?? "";
        if (result.isFinal) finals += text;
        else interim += text;
      }
      sessionFinal = finals;
      sessionInterim = interim;
      if (finals || interim) restartsRef.current = 0;
      const merged = mergeTranscript(
        basePromptRef.current,
        committedRef.current,
        interim,
        finals,
        { maxLength: PROMPT_MAX_LENGTH },
      );
      interimRef.current = merged.interim;
      setInterimText(merged.interim);
      // The textarea shows finalized text only; interim words render muted and
      // italic in the live preview until the engine finalizes them.
      setPrompt(merged.prompt);
      // Live voice ("act while speaking"): after ~1 s without new words, run
      // the plan from the stabilized transcript — no need to stop the mic.
      // Interim text is never acted on while it is still changing.
      liveCandidateRef.current = merged.prompt;
      if (voicePauseActRef.current && wantListeningRef.current && (finals || interim)) {
        clearPauseTimer();
        pauseTimerRef.current = window.setTimeout(() => {
          pauseTimerRef.current = null;
          // Do NOT require the original `recognition` instance here: with
          // continuous=false Chrome ends the session right after finalizing
          // the utterance and `onend` restarts a new one, so the old instance
          // is gone by the time the pause fires. Listening state is tracked by
          // wantListeningRef instead.
          if (!wantListeningRef.current || busyRef.current) return;
          const text = liveCandidateRef.current.trim();
          const words = text.split(/\s+/).filter(Boolean).length;
          if (words >= 2 && text !== liveSubmittedRef.current) {
            liveSubmittedRef.current = text;
            submitPromptRef.current(text, true);
          }
        }, 1000);
      }
    };

    recognition.onerror = (event) => {
      if (recognitionRef.current !== recognition) return;
      if (event.error === "no-speech") {
        // Silence timeout: `onend` decides whether to auto-restart.
        return;
      }
      if (event.error === "aborted") {
        // Our own stop()/abort() keeps wantListeningRef false; an unexpected
        // abort while listening is handled by the auto-restart in `onend`.
        if (!wantListeningRef.current) {
          setVoiceState((previous) => (previous === "listening" ? "idle" : previous));
        }
        return;
      }
      // Fatal for this dictation: stop wanting to listen so `onend` won't loop.
      wantListeningRef.current = false;
      clearRestartTimer();
      if (
        event.error === "not-allowed" ||
        event.error === "service-not-allowed" ||
        event.error === "audio-capture"
      ) {
        setVoiceState("denied");
      } else {
        // network / language-not-supported / other engine failures
        setVoiceState("error");
      }
    };

    recognition.onend = () => {
      if (recognitionRef.current !== recognition) return;
      recognitionRef.current = null;
      // Carry this session's text into the next one instead of overwriting it.
      // The pure merge normalizes the dictated speech (never the user-typed
      // base) and commits trailing interim only when it is not already a
      // suffix of the finalized text (avoids duplicated tail words).
      const hadSpeech = Boolean(sessionFinal || sessionInterim);
      const merged = mergeTranscript(
        basePromptRef.current,
        committedRef.current,
        sessionInterim,
        sessionFinal,
        { finalize: true, maxLength: PROMPT_MAX_LENGTH },
      );
      committedRef.current = merged.speech;
      interimRef.current = "";
      setInterimText("");
      if (hadSpeech) setPrompt(merged.prompt);
      if (!wantListeningRef.current) {
        const shouldAutoRun =
          autoRunOnEndRef.current &&
          voiceAutoRunRef.current &&
          merged.prompt.trim().length > 0 &&
          !busyRef.current;
        autoRunOnEndRef.current = false;
        setVoiceState((previous) => (previous === "listening" ? "idle" : previous));
        if (shouldAutoRun) {
          // Hands-free: the user ended dictation themselves — run the plan from
          // the finalized transcript without requiring a click on "Plan it".
          submitPromptRef.current(merged.prompt);
        }
        return;
      }
      if (restartsRef.current >= MAX_VOICE_RESTARTS) {
        wantListeningRef.current = false;
        setVoiceState("exhausted");
        return;
      }
      restartsRef.current += 1;
      const delay = VOICE_RESTART_BACKOFF_MS * restartsRef.current;
      restartTimerRef.current = window.setTimeout(() => {
        restartTimerRef.current = null;
        if (wantListeningRef.current && recognitionRef.current === null) startRecognition();
      }, delay);
    };

    recognitionRef.current = recognition;

    const startEngine = (): boolean => {
      try {
        recognition.start();
        return true;
      } catch {
        return false;
      }
    };

    const begin = async (): Promise<void> => {
      // Experimental on-device speech (Chrome 138+): probe availability for
      // this language. When `onDeviceOnly` is enabled we require the on-device
      // engine and show an error instead of silently falling back to the
      // cloud-backed engine; otherwise opt in when it is already available.
      if (preferLocalRef.current === null) {
        preferLocalRef.current = false;
        const staticAvailable = Ctor.available;
        const instanceAvailable = recognition.available;
        const availableFn =
          typeof staticAvailable === "function"
            ? staticAvailable.bind(Ctor)
            : typeof instanceAvailable === "function"
              ? instanceAvailable.bind(recognition)
              : null;
        if (availableFn && "processLocally" in recognition) {
          try {
            const availability: SpeechRecognitionAvailability = await availableFn({
              langs: [langTag],
              processLocally: true,
            });
            preferLocalRef.current = availability === "available";
          } catch {
            preferLocalRef.current = false;
          }
        }
      }
      const requireLocal = onDeviceOnlyRef.current;
      const failLocal = (): void => {
        if (recognitionRef.current === recognition) recognitionRef.current = null;
        wantListeningRef.current = false;
        setVoiceState("localUnavailable");
      };
      if (!wantListeningRef.current) {
        if (recognitionRef.current === recognition) recognitionRef.current = null;
        return;
      }
      if (recognitionRef.current !== recognition) return;
      if (requireLocal && !preferLocalRef.current) {
        // On-device-only requested but unavailable for this language.
        failLocal();
        return;
      }
      if (preferLocalRef.current) {
        try {
          recognition.processLocally = true;
        } catch {
          preferLocalRef.current = false;
          if (requireLocal) {
            failLocal();
            return;
          }
        }
      }
      let started = startEngine();
      if (!started && preferLocalRef.current && !requireLocal) {
        // Local engine refused to start — retry once on the default engine.
        preferLocalRef.current = false;
        try {
          recognition.processLocally = false;
        } catch {
          /* ignore */
        }
        if (wantListeningRef.current && recognitionRef.current === recognition) {
          started = startEngine();
        }
      }
      if (!started) {
        if (recognitionRef.current === recognition) recognitionRef.current = null;
        wantListeningRef.current = false;
        setVoiceState(requireLocal ? "localUnavailable" : "idle");
      }
    };
    void begin();
  }, [clearPauseTimer, clearRestartTimer]);

  /** Stop dictation at the user's request (click / push-to-talk release). */
  const stopVoiceUser = useCallback(() => {
    wantListeningRef.current = false;
    autoRunOnEndRef.current = true;
    liveLoopRef.current = false;
    clearPauseTimer();
    clearRestartTimer();
    stopSpeaking();
    const recognition = recognitionRef.current;
    if (recognition) {
      try {
        recognition.stop();
      } catch {
        // Not started yet (still probing availability): drop it so `begin`
        // bails out and the next start begins fresh.
        if (recognitionRef.current === recognition) recognitionRef.current = null;
        interimRef.current = "";
        setInterimText("");
      }
    }
    setVoiceState((previous) => (previous === "listening" ? "idle" : previous));
  }, [clearPauseTimer, clearRestartTimer, stopSpeaking]);

  /** Start a fresh listening session with an empty prompt (live-loop next command). */
  const startFreshListening = useCallback(() => {
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor) {
      setVoiceState("unsupported");
      return;
    }
    if (wantListeningRef.current) return;
    basePromptRef.current = "";
    committedRef.current = "";
    restartsRef.current = 0;
    preferLocalRef.current = null;
    wantListeningRef.current = true;
    autoRunOnEndRef.current = false;
    liveCandidateRef.current = "";
    liveSubmittedRef.current = "";
    setInterimText("");
    setVoiceState("listening");
    startRecognition();
  }, [startRecognition]);

  useEffect(() => {
    startFreshListeningRef.current = startFreshListening;
  }, [startFreshListening]);

  /** Start dictation at the user's request (click / push-to-talk press). */
  const startVoiceUser = useCallback(() => {
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor) {
      setVoiceState("unsupported");
      return;
    }
    if (wantListeningRef.current) return;
    // User-typed text is kept verbatim as the base prefix; only dictated
    // speech is normalized later.
    basePromptRef.current = prompt.trim() ? prompt : "";
    committedRef.current = "";
    restartsRef.current = 0;
    preferLocalRef.current = null;
    wantListeningRef.current = true;
    autoRunOnEndRef.current = false;
    liveCandidateRef.current = "";
    liveSubmittedRef.current = "";
    // Live voice keeps listening after each run when pause-act is enabled.
    liveLoopRef.current = voicePauseActRef.current;
    setInterimText("");
    setVoiceState("listening");
    startRecognition();
  }, [prompt, startRecognition]);

  const openMicPage = useCallback(() => {
    void browser.tabs.create({ url: browser.runtime.getURL("/permission.html") });
  }, []);

  /* ------------------------------- actions ------------------------------- */
  /** Submit a specific prompt text with the current mode (used by Plan it, Retry, voice auto-run). */
  const submitPrompt = useCallback(
    (text: string, fromVoice = false) => {
      const trimmed = text.trim();
      if (!trimmed || busy) return;
      stopVoice();
      setDismissedError(null);
      setDismissedNotice(null);
      lastRunRef.current = { prompt: trimmed, mode };
      pendingPromptRef.current = trimmed;
      speakRunRef.current = fromVoice;
      spokenKeyRef.current = "";
      void sendToBg({ type: "RUN_PROMPT", prompt: trimmed, mode });
    },
    [busy, mode, stopVoice],
  );

  useEffect(() => {
    busyRef.current = busy;
    submitPromptRef.current = submitPrompt;
  }, [busy, submitPrompt]);

  // Live voice loop: when a voice-started run finishes, resume listening for
  // the next command (until the user taps the mic to stop or cancels).
  useEffect(() => {
    const wasBusy = prevBusyRef.current;
    prevBusyRef.current = busy;
    if (wasBusy && !busy && liveLoopRef.current) {
      const timer = window.setTimeout(() => {
        if (!liveLoopRef.current || busyRef.current) return;
        startFreshListeningRef.current();
      }, 700);
      return () => window.clearTimeout(timer);
    }
  }, [busy]);

  // Speak-back: read the plan summary, each step, the confirmation prompt, and
  // the outcome aloud for voice-started runs.
  useEffect(() => {
    if (!speakRunRef.current || !voiceSpeakBackRef.current) return;
    const plan = snapshot?.plan;
    // Speak the language of the TTS voice (Arabic instructions for an Arabic voice).
    const arabic = voiceLangRef.current.toLowerCase().startsWith("ar");
    if (agentState === "AWAITING_CONFIRM" && snapshot?.pendingConfirm) {
      const key = `confirm:${snapshot.pendingConfirm.stepIndex}`;
      if (spokenKeyRef.current !== key) {
        spokenKeyRef.current = key;
        speak(
          arabic
            ? `يتطلب تأكيدك: ${snapshot.pendingConfirm.step.instructionAr}`
            : `Needs your approval: ${snapshot.pendingConfirm.step.instructionEn}`,
        );
      }
      return;
    }
    if (agentState === "DONE") {
      if (spokenKeyRef.current !== "done") {
        spokenKeyRef.current = "done";
        speak(arabic ? "تم." : "Done.");
      }
      return;
    }
    if (agentState === "ERROR" && snapshot?.error) {
      const key = `error:${snapshot.error.code}`;
      if (spokenKeyRef.current !== key) {
        spokenKeyRef.current = key;
        speak(arabic ? snapshot.error.messageAr : snapshot.error.messageEn);
      }
      return;
    }
    const index = snapshot?.currentStepIndex;
    if (plan && index !== null && index !== undefined && plan.steps[index]) {
      const key = `step:${index}:${plan.steps[index].type}`;
      if (spokenKeyRef.current !== key) {
        spokenKeyRef.current = key;
        const step = plan.steps[index];
        if (index === 0) {
          speak(arabic ? `${plan.summary}. ${step.instructionAr}` : `${plan.summary}. ${step.instructionEn}`);
        } else {
          speak(arabic ? step.instructionAr : step.instructionEn);
        }
      }
    }
  }, [agentState, snapshot, language, speak]);

  const runPlan = useCallback(() => {
    submitPrompt(prompt, false);
  }, [prompt, submitPrompt]);

  /** Re-submits the last prompt + mode even if the textarea was edited since. */
  const retryLast = useCallback(() => {
    const last = lastRunRef.current;
    if (!last || busy) return;
    stopVoice();
    setDismissedError(null);
    setDismissedNotice(null);
    setPrompt(last.prompt);
    setMode(last.mode);
    pendingPromptRef.current = last.prompt;
    void sendToBg({ type: "RUN_PROMPT", prompt: last.prompt, mode: last.mode });
  }, [busy, stopVoice]);

  const cancelPlan = useCallback(() => {
    liveLoopRef.current = false;
    clearPauseTimer();
    stopSpeaking();
    void sendToBg({ type: "CANCEL_PLAN" });
  }, [clearPauseTimer, stopSpeaking]);

  const openSettings = useCallback(() => {
    settingsTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSettingsOpen(true);
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
  }, []);

  // Restore focus to the settings trigger after the drawer unmounts and the
  // background content is no longer inert (focusing during the same tick as
  // setSettingsOpen(false) would target an inert element and be ignored).
  useEffect(() => {
    if (wasSettingsOpenRef.current && !settingsOpen) {
      settingsTriggerRef.current?.focus();
    }
    wasSettingsOpenRef.current = settingsOpen;
  }, [settingsOpen]);

  /* ---------------------- screen-reader announcements -------------------- */
  useEffect(() => {
    if (prevStateRef.current === agentState) return;
    prevStateRef.current = agentState;
    const key = ANNOUNCE_KEY[agentState];
    if (key) setAnnouncement(t[key]);
  }, [agentState, t]);

  /* --------------------------- run history capture ----------------------- */
  // Watches snapshot.state transitions: capture the prompt when a run starts,
  // then append one history entry when it reaches DONE / ERROR / CANCELLED
  // (CANCELLED = returning to IDLE from an active or awaiting state).
  useEffect(() => {
    if (!snapshot) return;
    const state = snapshot.state;
    const prev = historyPrevStateRef.current;

    // Capture every confirmation the user is shown during the run (deduped by
    // step + reason) so the finished run carries a safety audit trail.
    const pending = snapshot.pendingConfirm;
    if (pending) {
      const key = `${pending.stepIndex}:${pending.decision.reasonCode}`;
      if (!seenConfirmKeysRef.current.has(key)) {
        seenConfirmKeysRef.current.add(key);
        confirmsRef.current.push({
          stepIndex: pending.stepIndex,
          reasonCode: pending.decision.reasonCode,
          label: pending.targetLabel,
          origin: pending.targetOrigin,
          stepType: pending.step.type,
        });
      }
    }

    if (prev === state) return;
    historyPrevStateRef.current = state;

    if (prev === null) {
      // First snapshot: the panel may have opened mid-run or on a finished
      // run — never record that stale state as a new history entry.
      if (isRunActive(state)) {
        activePromptRef.current = pendingPromptRef.current;
        pendingPromptRef.current = "";
      }
      return;
    }

    if (isRunActive(state)) {
      if (!isRunActive(prev)) {
        activePromptRef.current = pendingPromptRef.current;
        pendingPromptRef.current = "";
        confirmsRef.current = [];
        seenConfirmKeysRef.current = new Set();
      }
      return;
    }

    const outcome: RunHistoryEntry["state"] | null =
      state === "DONE" || state === "ERROR"
        ? state
        : state === "IDLE" && isRunActive(prev)
          ? "CANCELLED"
          : null;
    if (!outcome) return;

    const safetyEvents = buildSafetyEvents(
      snapshot.steps,
      confirmsRef.current,
      snapshot.plan?.steps ?? [],
      snapshot.targetOrigin ?? null,
    );
    confirmsRef.current = [];
    seenConfirmKeysRef.current = new Set();

    const entry: RunHistoryEntry = {
      id: makeHistoryId(),
      // Only the user's own prompt is persisted (capped), never page content.
      prompt: activePromptRef.current.slice(0, HISTORY_PROMPT_MAX),
      mode: snapshot.mode,
      state: outcome,
      model: snapshot.trace?.model ?? null,
      latencyMs: snapshot.trace?.latencyMs ?? null,
      elementCount: snapshot.trace?.elementCount ?? 0,
      stepsDone: snapshot.steps.filter((step) => step.status === "done").length,
      totalSteps: snapshot.plan?.steps.length ?? snapshot.steps.length,
      timestamp: Date.now(),
      safetyEvents,
    };
    activePromptRef.current = "";
    pendingPromptRef.current = "";
    persistHistory([entry, ...historyRef.current]);
  }, [snapshot, persistHistory]);

  const pickHistory = useCallback(
    (entry: RunHistoryEntry) => {
      if (busy || !entry.prompt) return;
      stopVoice();
      setDismissedError(null);
      setDismissedNotice(null);
      setPrompt(entry.prompt.slice(0, PROMPT_MAX_LENGTH));
      const field = document.getElementById("cd-prompt");
      if (field instanceof HTMLTextAreaElement) field.focus();
    },
    [busy, stopVoice],
  );

  /* ------------------------------- keyboard ------------------------------ */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (settingsOpen) {
        event.preventDefault();
        closeSettings();
        return;
      }
      if (shortcutsOpen) {
        event.preventDefault();
        setShortcutsOpen(false);
        shortcutsTriggerRef.current?.focus();
        return;
      }
      if (busy || agentState === "AWAITING_CONFIRM") {
        event.preventDefault();
        cancelPlan();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [agentState, busy, cancelPlan, closeSettings, settingsOpen, shortcutsOpen]);

  const approveStep = useCallback(() => {
    void sendToBg({ type: "APPROVE_STEP" });
  }, []);

  const skipStep = useCallback(() => {
    void sendToBg({ type: "SKIP_STEP" });
  }, []);

  const highlightStep = useCallback((stepIndex: number) => {
    void sendToBg({ type: "HIGHLIGHT_STEP", stepIndex });
  }, []);

  const clearPlanCache = useCallback(async (): Promise<boolean> => {
    const response = await sendToBg({ type: "CLEAR_PLAN_CACHE" });
    return response?.ok === true;
  }, []);

  const grantAccess = useCallback(async () => {
    try {
      // Prefer the origin the background recorded for the failed run; only fall
      // back to the active tab when no run has targeted an http(s) origin yet.
      let origin: string | null = snapshot?.targetOrigin ?? null;
      if (!origin) {
        const tabs = await browser.tabs.query({ active: true, currentWindow: true });
        const url = tabs[0]?.url;
        if (!url) return;
        const parsed = new URL(url);
        if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return;
        // No port: Chrome match patterns reject ports and match all ports anyway.
        origin = `${parsed.protocol}//${parsed.hostname}`;
      }
      const granted = await browser.permissions.request({ origins: [`${origin}/*`] });
      if (granted) await sendToBg({ type: "CHECK_SITE_ACCESS" });
    } catch {
      /* user dismissed the permission prompt or URL unavailable */
    }
  }, [snapshot?.targetOrigin]);

  /* ------------------------------- derived ------------------------------- */
  const error = snapshot?.error ?? null;
  const errorKey = error ? `${error.code}:${error.messageEn}` : null;
  const visibleError = errorKey && errorKey !== dismissedError ? error : null;

  const notice = snapshot?.notice ?? null;
  const noticeKey = notice ? `${notice.code}:${notice.messageEn}` : null;
  const visibleNotice = noticeKey && noticeKey !== dismissedNotice ? notice : null;

  const lastRun = lastRunRef.current;
  const showRetry =
    !busy &&
    lastRun !== null &&
    (agentState === "ERROR" || (agentState === "IDLE" && lastRun.prompt !== prompt.trim()));

  const pendingConfirm = snapshot?.pendingConfirm ?? null;
  const plan = snapshot?.plan ?? null;
  const steps = snapshot?.steps ?? [];
  /** Chrome only exposes the active tab's URL while activeTab / host access is live. */
  const canGrant = Boolean(snapshot?.targetOrigin);

  return (
    <div
      lang={language}
      dir={dir}
      className="min-h-screen bg-[#070b14] text-slate-100 selection:bg-cyan-400/30"
    >
      <div
        role="status"
        aria-live="polite"
        aria-atomic="true"
        aria-hidden={settingsOpen || undefined}
        className="sr-only"
      >
        {announcement}
      </div>
      <div
        className="mx-auto flex min-h-screen w-full max-w-[420px] flex-col gap-3 px-3.5 pb-5 pt-3.5"
        inert={settingsOpen}
        aria-hidden={settingsOpen || undefined}
      >
        <Header
          state={agentState}
          t={t}
          demoMode={settings.demoMode}
          onOpenSettings={openSettings}
        />

        {settings.demoMode ? (
          <div className="flex items-center gap-2 rounded-xl border border-fuchsia-400/35 bg-fuchsia-500/[0.08] px-3 py-2">
            <span
              aria-hidden="true"
              className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-fuchsia-400"
            />
            <p className="text-[11px] font-medium leading-snug text-fuchsia-100/90">{t.demoBanner}</p>
          </div>
        ) : null}

        <ModeSwitcher mode={mode} onChange={setMode} disabled={busy} t={t} />

        <PromptComposer
          t={t}
          language={language}
          prompt={prompt}
          onPromptChange={setPrompt}
          onSubmit={runPlan}
          onCancel={cancelPlan}
          busy={busy}
          canCancel={busy}
          showRetry={showRetry}
          onRetry={retryLast}
          voiceState={voiceState}
          interimText={interimText}
          onStartVoice={startVoiceUser}
          onStopVoice={stopVoiceUser}
          onOpenMicPage={openMicPage}
        />

        {siteAccess === "needs_permission" && !visibleError && agentState !== "AWAITING_CONFIRM" ? (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-400/30 bg-amber-500/[0.06] px-3 py-2">
            <Globe size={13} aria-hidden="true" className="shrink-0 text-amber-300" />
            <p className="min-w-0 flex-1 text-[11px] leading-snug text-amber-100/85">
              {canGrant ? t.accessNeeds : t.grantHint}
            </p>
            {canGrant ? (
              <button
                type="button"
                onClick={() => void grantAccess()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/50 bg-amber-400/15 px-2.5 py-1.5 text-[11px] font-bold text-amber-50 transition hover:bg-amber-400/25"
              >
                <Globe size={12} aria-hidden="true" />
                {t.grantAccess}
              </button>
            ) : null}
          </div>
        ) : null}

        {visibleError ? (
          <ErrorBanner
            error={visibleError}
            siteAccess={siteAccess}
            language={language}
            t={t}
            canGrant={canGrant}
            onGrant={() => void grantAccess()}
            onDismiss={() => setDismissedError(errorKey)}
          />
        ) : null}

        {visibleNotice ? (
          <NoticeBanner
            notice={visibleNotice}
            language={language}
            t={t}
            onDismiss={() => setDismissedNotice(noticeKey)}
          />
        ) : null}

        {pendingConfirm && agentState === "AWAITING_CONFIRM" ? (
          <Suspense fallback={<ConfirmFallback />}>
            <ConfirmCard
              pending={pendingConfirm}
              language={language}
              t={t}
              onApprove={approveStep}
              onSkip={skipStep}
              onCancel={cancelPlan}
            />
          </Suspense>
        ) : null}

        {plan ? (
          <PlanSummary plan={plan} trace={snapshot?.trace ?? null} language={language} t={t} />
        ) : null}

        <StepsTimeline
          plan={plan}
          steps={steps}
          currentStepIndex={snapshot?.currentStepIndex ?? null}
          state={agentState}
          language={language}
          t={t}
          onHighlight={highlightStep}
        />

        <Suspense fallback={<HistoryFallback />}>
          <RunHistory
            entries={history}
            language={language}
            t={t}
            busy={busy}
            onPick={pickHistory}
            onClear={clearHistory}
          />
        </Suspense>

        <JsonTrace trace={snapshot?.trace ?? null} t={t} />

        {shortcutsOpen ? (
          <section
            id="cd-shortcuts-panel"
            role="region"
            aria-label={t.shortcutsTitle}
            className="rounded-xl border border-white/10 bg-slate-900/70 px-3 py-2.5"
          >
            <div className="mb-1.5 flex items-center justify-between gap-2">
              <h2 className="inline-flex items-center gap-1.5 text-[11px] font-semibold text-slate-200">
                <Keyboard size={12} aria-hidden="true" className="text-cyan-300" />
                {t.shortcutsTitle}
              </h2>
              <button
                type="button"
                onClick={() => {
                  setShortcutsOpen(false);
                  shortcutsTriggerRef.current?.focus();
                }}
                aria-label={t.shortcutsClose}
                className="rounded-md p-0.5 text-slate-400 transition hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
              >
                <X size={12} aria-hidden="true" />
              </button>
            </div>
            <ul className="space-y-1 text-[11px] text-slate-300">
              <li className="flex items-center justify-between gap-2">
                <kbd
                  dir="ltr"
                  className="shrink-0 rounded border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-cyan-100"
                >
                  {t.shortcutPlanKey}
                </kbd>
                <span>{t.shortcutPlan}</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <kbd
                  dir="ltr"
                  className="shrink-0 rounded border border-white/15 bg-white/5 px-1.5 py-0.5 font-mono text-[10px] text-cyan-100"
                >
                  {t.shortcutEscKey}
                </kbd>
                <span>{t.shortcutEsc}</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <span className="shrink-0 text-slate-400">{t.shortcutMicHold}</span>
                <span>{t.shortcutMicHoldDesc}</span>
              </li>
              <li className="flex items-center justify-between gap-2">
                <span className="shrink-0 text-slate-400">{t.shortcutMicClick}</span>
                <span>{t.shortcutMicClickDesc}</span>
              </li>
            </ul>
          </section>
        ) : null}

        <footer className="mt-auto flex items-center justify-center gap-2 pt-1 text-[10px] text-slate-500">
          <span className="inline-flex items-center gap-1.5">
            <Lock size={10} aria-hidden="true" />
            {t.privacyNote}
          </span>
          <button
            ref={shortcutsTriggerRef}
            type="button"
            onClick={() => setShortcutsOpen((value) => !value)}
            aria-expanded={shortcutsOpen}
            aria-controls="cd-shortcuts-panel"
            className="inline-flex shrink-0 items-center gap-1 rounded-md border border-white/10 bg-white/5 px-1.5 py-0.5 text-[10px] font-medium text-slate-300 transition hover:bg-white/10 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
          >
            <Keyboard size={10} aria-hidden="true" />
            {t.shortcuts}
          </button>
        </footer>
      </div>

      {settingsOpen ? (
        <Suspense fallback={null}>
          <SettingsDrawer
            open={settingsOpen}
            settings={settings}
            siteAccess={siteAccess}
            t={t}
            onClose={closeSettings}
            onChange={updateSettings}
            canGrant={canGrant}
            onGrant={() => void grantAccess()}
            onClearCache={clearPlanCache}
          />
        </Suspense>
      ) : null}
    </div>
  );
}
