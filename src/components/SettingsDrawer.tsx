import { Check, ChevronDown, Copy, Download, Eye, EyeOff, Globe, KeyRound, Lock, Trash2, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { browser } from "wxt/browser";
import type { Strings } from "@lib/i18n";
import { isAcceptedApiBaseUrl } from "@lib/llm";
import {
  LIVE_LOG_STORAGE_KEY,
  formatLiveLogExport,
  parseStoredLiveLog,
  type LiveLogEntry,
} from "@lib/liveLog";
import {
  DEFAULT_MODEL,
  MODEL_OPTIONS,
  VoiceLanguageSchema,
  type Language,
  type Settings,
  type SiteAccess,
} from "@lib/schema";
import { SiteAccessPill } from "./ErrorBanner";

interface SettingsDrawerProps {
  open: boolean;
  settings: Settings;
  siteAccess: SiteAccess;
  t: Strings;
  onClose: () => void;
  onChange: (patch: Partial<Settings>) => void;
  canGrant: boolean;
  onGrant: () => void;
  /** Asks the background to clear the in-memory + session plan cache. Resolves true on success. */
  onClearCache: () => Promise<boolean>;
}

const CUSTOM_VALUE = "__custom__";
/** `chrome.storage.session` key holding the plan-cache snapshot (see background.ts). */
const PLAN_CACHE_KEY = "chromedive_plan_cache" as const;
const COPIED_RESET_MS = 1800;

type CopyState = "idle" | "copied" | "failed";
type ClearCacheState = "idle" | "cleared" | "failed";

/** Reads the persisted plan-cache entry count; null when storage is unavailable. */
async function readCacheEntryCount(): Promise<number | null> {
  try {
    const stored = await browser.storage.session.get(PLAN_CACHE_KEY);
    return countCacheEntries(stored?.[PLAN_CACHE_KEY]);
  } catch {
    return null;
  }
}

/** Reads the extension version; tolerates a missing runtime (e.g. tests). */
function getExtensionVersion(): string | null {
  try {
    const version = browser.runtime.getManifest().version;
    return typeof version === "string" && version ? version : null;
  } catch {
    return null;
  }
}

/**
 * Counts entries in the persisted plan-cache snapshot. The snapshot is stored
 * as a JSON string (`{ version: 1, entries: {...} }`) but an already-parsed
 * object is accepted too. Returns 0 when the key is absent, null when the
 * value cannot be understood.
 */
function countCacheEntries(raw: unknown): number | null {
  if (raw === undefined || raw === null) return 0;
  let candidate: unknown = raw;
  if (typeof raw === "string") {
    try {
      candidate = JSON.parse(raw);
    } catch {
      return null;
    }
  }
  if (typeof candidate !== "object" || candidate === null) return null;
  const entries = (candidate as { entries?: unknown }).entries;
  if (typeof entries !== "object" || entries === null || Array.isArray(entries)) return null;
  return Object.keys(entries).length;
}

/** Clipboard API with a legacy textarea fallback (mirrors JsonTrace). */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* fall through to the legacy path */
  }
  try {
    const area = document.createElement("textarea");
    area.value = text;
    area.setAttribute("readonly", "");
    area.style.position = "fixed";
    area.style.opacity = "0";
    document.body.appendChild(area);
    area.select();
    const ok = document.execCommand("copy");
    area.remove();
    return ok;
  } catch {
    return false;
  }
}

export function SettingsDrawer({
  open,
  settings,
  siteAccess,
  t,
  onClose,
  onChange,
  canGrant,
  onGrant,
  onClearCache,
}: SettingsDrawerProps) {
  const [showKey, setShowKey] = useState(false);
  const [modelChoice, setModelChoice] = useState<string>(() =>
    MODEL_OPTIONS.some((option) => option.id === settings.model) ? settings.model : CUSTOM_VALUE,
  );
  const [diagOpen, setDiagOpen] = useState(false);
  const [cacheEntries, setCacheEntries] = useState<number | null>(null);
  const [diagCopyState, setDiagCopyState] = useState<CopyState>("idle");
  const [clearCacheState, setClearCacheState] = useState<ClearCacheState>("idle");
  const [liveLogEntries, setLiveLogEntries] = useState<LiveLogEntry[] | null>(null);
  const [liveLogCopyState, setLiveLogCopyState] = useState<CopyState>("idle");
  const [liveLogCleared, setLiveLogCleared] = useState(false);
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);
  const diagCopyTimerRef = useRef<number | null>(null);
  const clearCacheTimerRef = useRef<number | null>(null);
  const liveLogCopyTimerRef = useRef<number | null>(null);
  const liveLogClearTimerRef = useRef<number | null>(null);

  useEffect(() => {
    setModelChoice(
      MODEL_OPTIONS.some((option) => option.id === settings.model) ? settings.model : CUSTOM_VALUE,
    );
  }, [settings.model]);

  // Read the plan-cache entry count from session storage when the diagnostics
  // section is expanded; any storage failure degrades to "unavailable".
  useEffect(() => {
    if (!open || !diagOpen) return;
    let cancelled = false;
    void readCacheEntryCount().then((count) => {
      if (!cancelled) setCacheEntries(count);
    });
    return () => {
      cancelled = true;
    };
  }, [open, diagOpen]);

  // Live issue log: read from local storage while Diagnostics is open and
  // refresh when the background appends a new entry.
  useEffect(() => {
    if (!open || !diagOpen) return;
    let cancelled = false;
    const refresh = (): void => {
      void browser.storage.local
        .get(LIVE_LOG_STORAGE_KEY)
        .then((stored) => {
          if (!cancelled) setLiveLogEntries(parseStoredLiveLog(stored?.[LIVE_LOG_STORAGE_KEY]));
        })
        .catch(() => {
          if (!cancelled) setLiveLogEntries([]);
        });
    };
    refresh();
    const onChanged = (changes: Record<string, unknown>, area: string): void => {
      if (area === "local" && LIVE_LOG_STORAGE_KEY in changes) refresh();
    };
    try {
      browser.storage.onChanged.addListener(onChanged);
    } catch {
      /* storage events unavailable — the initial read still works */
    }
    return () => {
      cancelled = true;
      try {
        browser.storage.onChanged.removeListener(onChanged);
      } catch {
        /* ignore */
      }
    };
  }, [open, diagOpen]);

  useEffect(
    () => () => {
      if (diagCopyTimerRef.current !== null) window.clearTimeout(diagCopyTimerRef.current);
      if (clearCacheTimerRef.current !== null) window.clearTimeout(clearCacheTimerRef.current);
      if (liveLogCopyTimerRef.current !== null) window.clearTimeout(liveLogCopyTimerRef.current);
      if (liveLogClearTimerRef.current !== null) window.clearTimeout(liveLogClearTimerRef.current);
    },
    [],
  );

  // Reset the transient "Cleared" / "Copied" feedback whenever the drawer closes.
  useEffect(() => {
    if (open) return;
    setClearCacheState("idle");
    setDiagCopyState("idle");
    setLiveLogCopyState("idle");
    setLiveLogCleared(false);
    if (clearCacheTimerRef.current !== null) {
      window.clearTimeout(clearCacheTimerRef.current);
      clearCacheTimerRef.current = null;
    }
    if (diagCopyTimerRef.current !== null) {
      window.clearTimeout(diagCopyTimerRef.current);
      diagCopyTimerRef.current = null;
    }
    if (liveLogCopyTimerRef.current !== null) {
      window.clearTimeout(liveLogCopyTimerRef.current);
      liveLogCopyTimerRef.current = null;
    }
    if (liveLogClearTimerRef.current !== null) {
      window.clearTimeout(liveLogClearTimerRef.current);
      liveLogClearTimerRef.current = null;
    }
  }, [open]);

  // Move focus into the dialog when it opens so keyboard users land inside it,
  // and trap Tab/Shift+Tab so focus cycles within the panel while it is open.
  useEffect(() => {
    if (!open) return;
    closeButtonRef.current?.focus();
    const panel = panelRef.current;
    const onKeyDown = (event: KeyboardEvent): void => {
      if (event.key !== "Tab" || !panel) return;
      const focusables = Array.from(
        panel.querySelectorAll<HTMLElement>(
          'a[href], button:not([disabled]), input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
        ),
      ).filter(
        (element) =>
          !element.hasAttribute("hidden") &&
          element.getAttribute("aria-hidden") !== "true" &&
          !element.closest("[inert]"),
      );
      const first = focusables[0];
      const last = focusables[focusables.length - 1];
      if (!first || !last) {
        event.preventDefault();
        return;
      }
      const active = document.activeElement;
      const inside = active instanceof Node && panel.contains(active);
      if (event.shiftKey) {
        if (!inside || active === first) {
          event.preventDefault();
          last.focus();
        }
      } else if (!inside || active === last) {
        event.preventDefault();
        first.focus();
      }
    };
    document.addEventListener("keydown", onKeyDown, true);
    return () => document.removeEventListener("keydown", onKeyDown, true);
  }, [open]);

  if (!open) return null;

  const onModelSelect = (value: string): void => {
    setModelChoice(value);
    if (value !== CUSTOM_VALUE) onChange({ model: value });
  };

  const onVoiceLanguageSelect = (value: string): void => {
    const parsed = VoiceLanguageSchema.safeParse(value);
    if (parsed.success) onChange({ voiceLanguage: parsed.data });
  };

  const extensionVersion = getExtensionVersion();

  const onCopyDiagnostics = async (): Promise<void> => {
    // Explicit allow-list of fields — the API key is never included.
    const payload = {
      version: extensionVersion,
      model: settings.model,
      demoMode: settings.demoMode,
      language: settings.language,
      voiceLanguage: settings.voiceLanguage,
      onDeviceOnly: settings.onDeviceOnly,
      siteAccess,
      cacheEntries,
      liveLogCount: liveLogEntries?.length ?? null,
      userAgent: typeof navigator !== "undefined" ? navigator.userAgent : null,
    };
    const ok = await copyText(JSON.stringify(payload, null, 2));
    setDiagCopyState(ok ? "copied" : "failed");
    if (diagCopyTimerRef.current !== null) window.clearTimeout(diagCopyTimerRef.current);
    diagCopyTimerRef.current = window.setTimeout(() => {
      diagCopyTimerRef.current = null;
      setDiagCopyState("idle");
    }, COPIED_RESET_MS);
  };

  const onClearCacheClick = async (): Promise<void> => {
    const ok = await onClearCache();
    // Background already removed the session key; re-read so the displayed
    // count reflects storage (and any entry persisted by a concurrent run).
    const count = await readCacheEntryCount();
    setCacheEntries(count);
    setClearCacheState(ok ? "cleared" : "failed");
    if (clearCacheTimerRef.current !== null) window.clearTimeout(clearCacheTimerRef.current);
    clearCacheTimerRef.current = window.setTimeout(() => {
      clearCacheTimerRef.current = null;
      setClearCacheState("idle");
    }, COPIED_RESET_MS);
  };

  const onCopyLiveLog = async (): Promise<void> => {
    const ok = await copyText(formatLiveLogExport(liveLogEntries ?? []));
    setLiveLogCopyState(ok ? "copied" : "failed");
    if (liveLogCopyTimerRef.current !== null) window.clearTimeout(liveLogCopyTimerRef.current);
    liveLogCopyTimerRef.current = window.setTimeout(() => {
      liveLogCopyTimerRef.current = null;
      setLiveLogCopyState("idle");
    }, COPIED_RESET_MS);
  };

  const onDownloadLiveLog = (): void => {
    try {
      const blob = new Blob([formatLiveLogExport(liveLogEntries ?? [])], { type: "application/json" });
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = `chromedive-live-log-${new Date().toISOString().slice(0, 19).replace(/[:T]/g, "-")}.json`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 1000);
    } catch {
      /* download unavailable — copy still works */
    }
  };

  const onClearLiveLog = async (): Promise<void> => {
    try {
      await browser.storage.local.remove(LIVE_LOG_STORAGE_KEY);
    } catch {
      /* ignore */
    }
    setLiveLogEntries([]);
    setLiveLogCleared(true);
    if (liveLogClearTimerRef.current !== null) window.clearTimeout(liveLogClearTimerRef.current);
    liveLogClearTimerRef.current = window.setTimeout(() => {
      liveLogClearTimerRef.current = null;
      setLiveLogCleared(false);
    }, COPIED_RESET_MS);
  };

  const liveLogCount = liveLogEntries?.length ?? 0;
  const liveLogByCategory = {
    error: (liveLogEntries ?? []).filter((entry) => entry.category === "error").length,
    long: (liveLogEntries ?? []).filter((entry) => entry.category === "long").length,
    wrong_act: (liveLogEntries ?? []).filter((entry) => entry.category === "wrong_act").length,
  };
  const liveLogRecent = (liveLogEntries ?? []).slice(-5).reverse();

  const cacheLabel = cacheEntries === null ? t.diagUnavailable : String(cacheEntries);
  const siteAccessLabel =
    siteAccess === "granted"
      ? t.diagSiteGranted
      : siteAccess === "restricted"
        ? t.diagSiteRestricted
        : t.diagSiteNeedsPermission;
  // Non-empty override that `resolveFireworksEndpoint` would ignore (falls back
  // to the real Fireworks endpoint): surface a small inline hint.
  const apiBaseUrlInvalid =
    settings.apiBaseUrl.trim().length > 0 && !isAcceptedApiBaseUrl(settings.apiBaseUrl);

  const languageButton = (lang: Language, label: string) => (
    <button
      type="button"
      lang={lang}
      onClick={() => onChange({ language: lang })}
      aria-pressed={settings.language === lang}
      className={`flex-1 rounded-lg border px-3 py-1.5 text-[12px] font-bold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60 ${
        settings.language === lang
          ? "border-cyan-400/70 bg-cyan-500/15 text-cyan-100"
          : "border-white/10 bg-white/5 text-slate-300 hover:bg-white/10"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="fixed inset-0 z-50 flex" role="dialog" aria-modal="true" aria-labelledby="cd-settings-title">
      <button
        type="button"
        aria-label={t.close}
        onClick={onClose}
        className="absolute inset-0 bg-slate-950/70 backdrop-blur-[2px]"
      />
      <aside
        ref={panelRef}
        className="cd-fade-up relative ms-auto flex h-full w-[330px] max-w-[92%] flex-col border-s border-white/10 bg-[#0b1220] shadow-2xl"
      >
        <div className="flex items-center gap-2 border-b border-white/10 px-4 py-3">
          <KeyRound size={15} aria-hidden="true" className="text-cyan-300" />
          <h2 id="cd-settings-title" className="flex-1 text-[13px] font-bold text-slate-100">
            {t.settings}
          </h2>
          <button
            type="button"
            ref={closeButtonRef}
            onClick={onClose}
            aria-label={t.close}
            className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-slate-300 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
          >
            <X size={14} aria-hidden="true" />
          </button>
        </div>

        <div className="flex-1 space-y-4 overflow-y-auto px-4 py-4">
          {/* API key */}
          <div className="space-y-1.5">
            <label htmlFor="cd-apikey" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {t.apiKey}
            </label>
            <div className="flex items-center gap-1.5 rounded-xl border border-white/10 bg-slate-950/70 px-2 focus-within:border-cyan-400/50 focus-within:ring-1 focus-within:ring-cyan-400/25">
              <input
                id="cd-apikey"
                type={showKey ? "text" : "password"}
                value={settings.apiKey}
                onChange={(event) => onChange({ apiKey: event.target.value })}
                placeholder={t.apiKeyPlaceholder}
                autoComplete="off"
                spellCheck={false}
                dir="ltr"
                className="min-w-0 flex-1 bg-transparent py-2 font-mono text-[12px] text-slate-100 placeholder:text-slate-600 focus:outline-none"
              />
              <button
                type="button"
                onClick={() => setShowKey((value) => !value)}
                aria-label={showKey ? t.hideKey : t.showKey}
                title={showKey ? t.hideKey : t.showKey}
                className="rounded-md p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
              >
                {showKey ? <EyeOff size={14} aria-hidden="true" /> : <Eye size={14} aria-hidden="true" />}
              </button>
            </div>
            <p className="flex items-start gap-1.5 text-[10px] leading-snug text-slate-500">
              <Lock size={11} aria-hidden="true" className="mt-0.5 shrink-0" />
              {t.apiKeyNote}
            </p>
          </div>

          {/* API base URL (optional override for a local mock server / proxy) */}
          <div className="space-y-1.5">
            <label htmlFor="cd-apibaseurl" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {t.apiBaseUrl}
            </label>
            <input
              id="cd-apibaseurl"
              type="text"
              value={settings.apiBaseUrl}
              onChange={(event) => onChange({ apiBaseUrl: event.target.value })}
              placeholder={t.apiBaseUrlPlaceholder}
              maxLength={300}
              autoComplete="off"
              spellCheck={false}
              dir="ltr"
              className="w-full rounded-xl border border-white/10 bg-slate-950/70 px-2.5 py-2 font-mono text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/50 focus:outline-none focus:ring-1 focus:ring-cyan-400/25"
            />
            <p className="flex items-start gap-1.5 text-[10px] leading-snug text-slate-500">
              <Globe size={11} aria-hidden="true" className="mt-0.5 shrink-0" />
              {t.apiBaseUrlNote}
            </p>
            {apiBaseUrlInvalid ? (
              <p role="status" className="text-[10px] leading-snug text-amber-300/90">
                {t.apiBaseUrlInvalid}
              </p>
            ) : null}
          </div>

          {/* Model */}
          <div className="space-y-1.5">
            <label htmlFor="cd-model" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {t.model}
            </label>
            <select
              id="cd-model"
              value={modelChoice}
              onChange={(event) => onModelSelect(event.target.value)}
              className="w-full rounded-xl border border-white/10 bg-slate-950/70 px-2.5 py-2 text-[12px] text-slate-100 focus:border-cyan-400/50 focus:outline-none focus:ring-1 focus:ring-cyan-400/25"
            >
              {MODEL_OPTIONS.map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
              <option value={CUSTOM_VALUE}>{t.customModel}</option>
            </select>
            {modelChoice === CUSTOM_VALUE ? (
              <input
                type="text"
                value={settings.model === DEFAULT_MODEL ? "" : settings.model}
                onChange={(event) => onChange({ model: event.target.value || DEFAULT_MODEL })}
                placeholder={t.customModel}
                spellCheck={false}
                dir="ltr"
                className="w-full rounded-xl border border-white/10 bg-slate-950/70 px-2.5 py-2 font-mono text-[11px] text-slate-100 placeholder:text-slate-600 focus:border-cyan-400/50 focus:outline-none focus:ring-1 focus:ring-cyan-400/25"
              />
            ) : null}
          </div>

          {/* Toggles */}
          <ToggleRow
            label={t.demoMode}
            note={t.demoModeNote}
            checked={settings.demoMode}
            onChange={(checked) => onChange({ demoMode: checked })}
            accent="fuchsia"
          />
          <ToggleRow
            label={t.visionFallback}
            note={t.visionFallbackNote}
            checked={settings.visionFallback}
            onChange={(checked) => onChange({ visionFallback: checked })}
            accent="cyan"
          />
          <ToggleRow
            label={t.onDeviceOnly}
            note={t.onDeviceOnlyNote}
            checked={settings.onDeviceOnly}
            onChange={(checked) => onChange({ onDeviceOnly: checked })}
            accent="cyan"
          />
          <ToggleRow
            label={t.voiceAutoRun}
            note={t.voiceAutoRunNote}
            checked={settings.voiceAutoRun}
            onChange={(checked) => onChange({ voiceAutoRun: checked })}
            accent="cyan"
          />
          <ToggleRow
            label={t.voicePauseAct}
            note={t.voicePauseActNote}
            checked={settings.voicePauseAct}
            onChange={(checked) => onChange({ voicePauseAct: checked })}
            accent="cyan"
          />

          {/* Language */}
          <div className="space-y-1.5">
            <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {t.language}
            </p>
            <div className="flex gap-2">
              {languageButton("ar", "العربية · AR")}
              {languageButton("en", "English · EN")}
            </div>
          </div>

          {/* Voice language */}
          <div className="space-y-1.5">
            <label htmlFor="cd-voice-lang" className="block text-[11px] font-semibold uppercase tracking-wider text-slate-400">
              {t.voiceLanguage}
            </label>
            <select
              id="cd-voice-lang"
              value={settings.voiceLanguage}
              onChange={(event) => onVoiceLanguageSelect(event.target.value)}
              className="w-full rounded-xl border border-white/10 bg-slate-950/70 px-2.5 py-2 text-[12px] text-slate-100 focus:border-cyan-400/50 focus:outline-none focus:ring-1 focus:ring-cyan-400/25"
            >
              <option value="auto">{t.voiceLanguageAuto}</option>
              <option value="en-US" lang="en" dir="ltr">
                English (US)
              </option>
              <option value="ar-SA" lang="ar" dir="ltr">
                العربية (SA)
              </option>
            </select>
            <p className="text-[10px] leading-snug text-slate-500">{t.voiceLanguageNote}</p>
          </div>

          {/* Site access */}
          <div className="space-y-2 rounded-xl border border-white/10 bg-white/[0.03] p-3">
            <div className="flex items-center justify-between gap-2">
              <p className="text-[11px] font-semibold uppercase tracking-wider text-slate-400">
                {t.siteAccess}
              </p>
              <SiteAccessPill siteAccess={siteAccess} t={t} />
            </div>
            {siteAccess === "needs_permission" ? (
              canGrant ? (
                <button
                  type="button"
                  onClick={onGrant}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-cyan-300/50 bg-cyan-400/15 px-3 py-2 text-[12px] font-bold text-cyan-100 transition hover:bg-cyan-400/25 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
                >
                  <Globe size={14} aria-hidden="true" />
                  {t.grantAccess}
                </button>
              ) : (
                <p className="text-[11px] leading-snug text-amber-200/90" dir={settings.language === "ar" ? "rtl" : "ltr"}>
                  {t.grantHint}
                </p>
              )
            ) : null}
          </div>

          {/* Diagnostics (collapsed by default) */}
          <section className="rounded-xl border border-white/10 bg-white/[0.03]">
            <button
              type="button"
              onClick={() => setDiagOpen((value) => !value)}
              aria-expanded={diagOpen}
              aria-controls="cd-diagnostics-panel"
              className="flex w-full items-center gap-2 rounded-xl px-3 py-2.5 text-start text-[11px] font-semibold uppercase tracking-wider text-slate-300 transition hover:bg-white/5 hover:text-slate-100 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
            >
              <ChevronDown
                size={13}
                aria-hidden="true"
                className={`shrink-0 text-cyan-300 transition-transform ${diagOpen ? "rotate-180" : ""}`}
              />
              <span className="flex-1">{t.diagnostics}</span>
            </button>
            {diagOpen ? (
              <div id="cd-diagnostics-panel" className="space-y-2 border-t border-white/10 px-3 pb-3 pt-2">
                <dl className="grid grid-cols-[auto_minmax(0,1fr)] gap-x-2 gap-y-1 text-[10px] leading-snug">
                  <dt className="text-slate-500">{t.diagVersion}</dt>
                  <dd className="truncate text-end font-mono text-slate-200" dir="ltr">
                    {extensionVersion ?? "—"}
                  </dd>
                  <dt className="text-slate-500">{t.model}</dt>
                  <dd className="truncate text-end font-mono text-slate-200" dir="ltr" title={settings.model}>
                    {settings.model || "—"}
                  </dd>
                  <dt className="text-slate-500">{t.diagDemoMode}</dt>
                  <dd className="text-end text-slate-200">{settings.demoMode ? t.diagOn : t.diagOff}</dd>
                  <dt className="text-slate-500">{t.diagCacheEntries}</dt>
                  <dd
                    className="text-end font-mono text-slate-200"
                    dir={cacheEntries === null ? "auto" : "ltr"}
                  >
                    {cacheLabel}
                  </dd>
                  <dt className="text-slate-500">{t.siteAccess}</dt>
                  <dd className="truncate text-end text-slate-200" dir="auto">
                    {siteAccessLabel}
                  </dd>
                </dl>
                <button
                  type="button"
                  onClick={() => void onClearCacheClick()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
                >
                  {clearCacheState === "cleared" ? (
                    <Check size={12} aria-hidden="true" className="text-emerald-300" />
                  ) : (
                    <Trash2 size={12} aria-hidden="true" />
                  )}
                  <span aria-live="polite">
                    {clearCacheState === "cleared"
                      ? t.diagCacheCleared
                      : clearCacheState === "failed"
                        ? t.diagCacheClearFailed
                        : t.diagClearCache}
                  </span>
                </button>
                <button
                  type="button"
                  onClick={() => void onCopyDiagnostics()}
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-white/10 bg-white/5 px-2.5 py-1.5 text-[11px] font-semibold text-slate-200 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
                >
                  {diagCopyState === "copied" ? (
                    <Check size={12} aria-hidden="true" className="text-emerald-300" />
                  ) : (
                    <Copy size={12} aria-hidden="true" />
                  )}
                  <span aria-live="polite">
                    {diagCopyState === "copied"
                      ? t.diagCopied
                      : diagCopyState === "failed"
                        ? t.diagCopyFailed
                        : t.diagCopy}
                  </span>
                </button>
                <p className="text-[10px] leading-snug text-slate-500">{t.diagHint}</p>

                {/* Live issue log: errors, slow responses, wrong/unproductive actions */}
                <div className="space-y-1.5 rounded-lg border border-white/10 bg-black/20 p-2">
                  <p className="text-[10px] font-semibold uppercase tracking-wider text-slate-300">
                    {t.diagLiveLog}
                  </p>
                  <p className="text-[10px] text-slate-400" dir="ltr">
                    {liveLogEntries === null
                      ? t.diagUnavailable
                      : `${liveLogCount} — ${liveLogByCategory.error} ${t.diagLogErrors} · ${liveLogByCategory.long} ${t.diagLogLong} · ${liveLogByCategory.wrong_act} ${t.diagLogWrongAct}`}
                  </p>
                  {liveLogRecent.length === 0 ? (
                    <p className="text-[10px] text-slate-500">{t.diagLogEmpty}</p>
                  ) : (
                    <ul className="space-y-1">
                      {liveLogRecent.map((entry) => (
                        <li
                          key={entry.id}
                          className="rounded border border-white/5 bg-white/[0.03] px-1.5 py-1 text-[10px] leading-snug"
                        >
                          <div className="flex items-center gap-1.5">
                            <span
                              className={
                                entry.category === "error"
                                  ? "rounded bg-rose-500/15 px-1 font-semibold text-rose-300"
                                  : entry.category === "long"
                                    ? "rounded bg-amber-500/15 px-1 font-semibold text-amber-300"
                                    : "rounded bg-orange-500/15 px-1 font-semibold text-orange-300"
                              }
                            >
                              {entry.category}
                            </span>
                            <span className="truncate font-mono text-slate-300" dir="ltr">
                              {entry.kind}
                            </span>
                            <span className="ms-auto shrink-0 font-mono text-[9px] text-slate-500" dir="ltr">
                              {entry.at.slice(11, 19)}
                            </span>
                          </div>
                          <p className="truncate text-slate-300" dir="auto" title={entry.message}>
                            {entry.message}
                          </p>
                          {entry.step ? (
                            <p className="truncate font-mono text-slate-500" dir="ltr">
                              {entry.step}
                              {entry.targetLabel ? ` — ${entry.targetLabel}` : ""}
                            </p>
                          ) : null}
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="grid grid-cols-3 gap-1">
                    <button
                      type="button"
                      onClick={() => void onCopyLiveLog()}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-white/10 bg-white/5 px-1.5 py-1.5 text-[10px] font-semibold text-slate-200 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
                    >
                      {liveLogCopyState === "copied" ? (
                        <Check size={11} aria-hidden="true" className="text-emerald-300" />
                      ) : (
                        <Copy size={11} aria-hidden="true" />
                      )}
                      <span aria-live="polite">
                        {liveLogCopyState === "copied"
                          ? t.diagCopied
                          : liveLogCopyState === "failed"
                            ? t.diagCopyFailed
                            : t.diagCopyLog}
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => onDownloadLiveLog()}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-white/10 bg-white/5 px-1.5 py-1.5 text-[10px] font-semibold text-slate-200 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
                    >
                      <Download size={11} aria-hidden="true" />
                      <span>{t.diagDownloadLog}</span>
                    </button>
                    <button
                      type="button"
                      onClick={() => void onClearLiveLog()}
                      className="inline-flex items-center justify-center gap-1 rounded-lg border border-white/10 bg-white/5 px-1.5 py-1.5 text-[10px] font-semibold text-slate-200 transition hover:bg-white/10 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-cyan-400/60"
                    >
                      {liveLogCleared ? (
                        <Check size={11} aria-hidden="true" className="text-emerald-300" />
                      ) : (
                        <Trash2 size={11} aria-hidden="true" />
                      )}
                      <span aria-live="polite">
                        {liveLogCleared ? t.diagLogCleared : t.diagClearLog}
                      </span>
                    </button>
                  </div>
                  <p className="text-[10px] leading-snug text-slate-500">{t.diagLiveLogHint}</p>
                </div>
              </div>
            ) : null}
          </section>

          <p className="pt-1 text-center text-[10px] leading-snug text-slate-500">{t.privacyNote}</p>
        </div>
      </aside>
    </div>
  );
}

interface ToggleRowProps {
  label: string;
  note: string;
  checked: boolean;
  onChange: (checked: boolean) => void;
  accent: "cyan" | "fuchsia";
}

function ToggleRow({ label, note, checked, onChange, accent }: ToggleRowProps) {
  const onColor = accent === "fuchsia" ? "bg-fuchsia-500" : "bg-cyan-500";
  return (
    <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-white/10 bg-white/[0.03] p-3">
      <span className="min-w-0 flex-1">
        <span className="block text-[12px] font-semibold text-slate-100">{label}</span>
        <span className="mt-0.5 block text-[10px] leading-snug text-slate-400">{note}</span>
      </span>
      <span className="relative mt-0.5 inline-flex shrink-0">
        <input
          type="checkbox"
          checked={checked}
          onChange={(event) => onChange(event.target.checked)}
          className="peer sr-only"
        />
        <span
          className={`block h-5 w-9 rounded-full transition peer-focus-visible:ring-2 peer-focus-visible:ring-cyan-400/70 peer-focus-visible:ring-offset-2 peer-focus-visible:ring-offset-[#0b1220] ${
            checked ? onColor : "bg-slate-700"
          }`}
        />
        <span
          className={`pointer-events-none absolute top-0.5 h-4 w-4 rounded-full bg-white shadow transition-all ${
            checked ? "start-[18px]" : "start-0.5"
          }`}
        />
      </span>
    </label>
  );
}
