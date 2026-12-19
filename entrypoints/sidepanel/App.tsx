import { Globe, Lock } from "lucide-react";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { browser } from "wxt/browser";
import { ConfirmCard } from "@components/ConfirmCard";
import { ErrorBanner, NoticeBanner } from "@components/ErrorBanner";
import { Header } from "@components/Header";
import { JsonTrace } from "@components/JsonTrace";
import { ModeSwitcher } from "@components/ModeSwitcher";
import { PromptComposer, type VoiceState } from "@components/PromptComposer";
import { SettingsDrawer } from "@components/SettingsDrawer";
import { StepsTimeline } from "@components/StepsTimeline";
import { getStrings, type UiKey } from "@lib/i18n";
import {
  BgStateSnapshotSchema,
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  parseBgToSidepanel,
  parseSettings,
  type AgentMode,
  type AgentState,
  type BgStateSnapshot,
  type Settings,
  type SidepanelToBgMessage,
} from "@lib/schema";
import type { SpeechRecognitionLike } from "../../src/types/speech";

const BUSY_STATES: ReadonlySet<AgentState> = new Set([
  "PERCEIVING",
  "PLANNING",
  "EXECUTING",
  "VERIFYING",
]);

/** States that get a polite screen-reader announcement on transition. */
const ANNOUNCE_KEY: Partial<Record<AgentState, UiKey>> = {
  PLANNING: "announcePlanning",
  AWAITING_CONFIRM: "announceAwaitingConfirm",
  DONE: "announceDone",
  ERROR: "announceError",
};

async function sendToBg(message: SidepanelToBgMessage): Promise<Record<string, unknown> | null> {
  try {
    const response = (await browser.runtime.sendMessage(message)) as Record<string, unknown> | undefined;
    return response ?? null;
  } catch {
    return null;
  }
}

export default function App() {
  const [settings, setSettings] = useState<Settings>({ ...DEFAULT_SETTINGS });
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [snapshot, setSnapshot] = useState<BgStateSnapshot | null>(null);
  const [mode, setMode] = useState<AgentMode>("guide");
  const [prompt, setPrompt] = useState("");
  const [voiceState, setVoiceState] = useState<VoiceState>("idle");
  const [dismissedError, setDismissedError] = useState<string | null>(null);
  const [dismissedNotice, setDismissedNotice] = useState<string | null>(null);
  const [announcement, setAnnouncement] = useState("");
  const recognitionRef = useRef<SpeechRecognitionLike | null>(null);
  const basePromptRef = useRef("");
  const prevStateRef = useRef<AgentState | null>(null);
  const settingsTriggerRef = useRef<HTMLElement | null>(null);

  const language = settings.language;
  const t = useMemo(() => getStrings(language), [language]);
  const dir = language === "ar" ? "rtl" : "ltr";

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
  const stopVoice = useCallback(() => {
    recognitionRef.current?.abort();
    recognitionRef.current = null;
    setVoiceState((previous) => (previous === "listening" ? "idle" : previous));
  }, []);

  useEffect(() => () => recognitionRef.current?.abort(), []);

  const toggleVoice = useCallback(() => {
    if (voiceState === "listening") {
      recognitionRef.current?.stop();
      return;
    }
    const Ctor = window.SpeechRecognition ?? window.webkitSpeechRecognition;
    if (!Ctor) {
      setVoiceState("unsupported");
      return;
    }
    const recognition = new Ctor();
    recognition.lang = language === "ar" ? "ar-SA" : "en-US";
    recognition.continuous = false;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    basePromptRef.current = prompt.trim() ? `${prompt.trimEnd()} ` : "";

    recognition.onresult = (event) => {
      let transcript = "";
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        if (result) transcript += result[0]?.transcript ?? "";
      }
      setPrompt((basePromptRef.current + transcript).slice(0, 1000));
    };
    recognition.onerror = (event) => {
      if (
        event.error === "not-allowed" ||
        event.error === "service-not-allowed" ||
        event.error === "audio-capture"
      ) {
        setVoiceState("denied");
      } else if (event.error === "no-speech" || event.error === "aborted") {
        setVoiceState("idle");
      } else {
        // network / language-not-supported / other engine failures
        setVoiceState("error");
      }
    };
    recognition.onend = () => {
      recognitionRef.current = null;
      setVoiceState((previous) => (previous === "listening" ? "idle" : previous));
    };

    recognitionRef.current = recognition;
    try {
      recognition.start();
      setVoiceState("listening");
    } catch {
      recognitionRef.current = null;
      setVoiceState("idle");
    }
  }, [language, prompt, voiceState]);

  const openMicPage = useCallback(() => {
    void browser.tabs.create({ url: browser.runtime.getURL("/permission.html") });
  }, []);

  /* ------------------------------- actions ------------------------------- */
  const runPlan = useCallback(() => {
    const trimmed = prompt.trim();
    if (!trimmed || busy) return;
    stopVoice();
    setDismissedError(null);
    setDismissedNotice(null);
    void sendToBg({ type: "RUN_PROMPT", prompt: trimmed, mode });
  }, [busy, mode, prompt, stopVoice]);

  const cancelPlan = useCallback(() => {
    void sendToBg({ type: "CANCEL_PLAN" });
  }, []);

  const openSettings = useCallback(() => {
    settingsTriggerRef.current =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    setSettingsOpen(true);
  }, []);

  const closeSettings = useCallback(() => {
    setSettingsOpen(false);
    settingsTriggerRef.current?.focus();
  }, []);

  /* ---------------------- screen-reader announcements -------------------- */
  useEffect(() => {
    if (prevStateRef.current === agentState) return;
    prevStateRef.current = agentState;
    const key = ANNOUNCE_KEY[agentState];
    if (key) setAnnouncement(t[key]);
  }, [agentState, t]);

  /* ------------------------------- keyboard ------------------------------ */
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      if (settingsOpen) {
        event.preventDefault();
        closeSettings();
        return;
      }
      if (busy || agentState === "AWAITING_CONFIRM") {
        event.preventDefault();
        cancelPlan();
      }
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [agentState, busy, cancelPlan, closeSettings, settingsOpen]);

  const approveStep = useCallback(() => {
    void sendToBg({ type: "APPROVE_STEP" });
  }, []);

  const skipStep = useCallback(() => {
    void sendToBg({ type: "SKIP_STEP" });
  }, []);

  const highlightStep = useCallback((stepIndex: number) => {
    void sendToBg({ type: "HIGHLIGHT_STEP", stepIndex });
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

  const pendingConfirm = snapshot?.pendingConfirm ?? null;
  const plan = snapshot?.plan ?? null;
  const steps = snapshot?.steps ?? [];
  /** Chrome only exposes the active tab's URL while activeTab / host access is live. */
  const canGrant = Boolean(snapshot?.targetOrigin);

  return (
    <div dir={dir} className="min-h-screen bg-[#070b14] text-slate-100 selection:bg-cyan-400/30">
      <div role="status" aria-live="polite" aria-atomic="true" className="sr-only">
        {announcement}
      </div>
      <div className="mx-auto flex min-h-screen w-full max-w-[420px] flex-col gap-3 px-3.5 pb-5 pt-3.5">
        <Header
          state={agentState}
          t={t}
          demoMode={settings.demoMode}
          onOpenSettings={openSettings}
        />

        {settings.demoMode ? (
          <div className="flex items-center gap-2 rounded-xl border border-fuchsia-400/35 bg-fuchsia-500/[0.08] px-3 py-2">
            <span className="h-1.5 w-1.5 shrink-0 animate-pulse rounded-full bg-fuchsia-400" />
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
          voiceState={voiceState}
          onToggleVoice={toggleVoice}
          onOpenMicPage={openMicPage}
        />

        {siteAccess === "needs_permission" && !visibleError && agentState !== "AWAITING_CONFIRM" ? (
          <div className="flex flex-wrap items-center gap-2 rounded-xl border border-amber-400/30 bg-amber-500/[0.06] px-3 py-2">
            <Globe size={13} className="shrink-0 text-amber-300" />
            <p className="min-w-0 flex-1 text-[11px] leading-snug text-amber-100/85">
              {canGrant ? t.accessNeeds : t.grantHint}
            </p>
            {canGrant ? (
              <button
                type="button"
                onClick={() => void grantAccess()}
                className="inline-flex items-center gap-1.5 rounded-lg border border-amber-300/50 bg-amber-400/15 px-2.5 py-1.5 text-[11px] font-bold text-amber-50 transition hover:bg-amber-400/25"
              >
                <Globe size={12} />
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
          <ConfirmCard
            pending={pendingConfirm}
            language={language}
            t={t}
            onApprove={approveStep}
            onSkip={skipStep}
            onCancel={cancelPlan}
          />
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

        <JsonTrace trace={snapshot?.trace ?? null} t={t} />

        <footer className="mt-auto flex items-center justify-center gap-1.5 pt-1 text-[10px] text-slate-500">
          <Lock size={10} />
          {t.privacyNote}
        </footer>
      </div>

      <SettingsDrawer
        open={settingsOpen}
        settings={settings}
        siteAccess={siteAccess}
        t={t}
        onClose={closeSettings}
        onChange={updateSettings}
        canGrant={canGrant}
        onGrant={() => void grantAccess()}
      />
    </div>
  );
}
