import { Eye, EyeOff, Globe, KeyRound, Lock, X } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import type { Strings } from "@lib/i18n";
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
}

const CUSTOM_VALUE = "__custom__";

export function SettingsDrawer({
  open,
  settings,
  siteAccess,
  t,
  onClose,
  onChange,
  canGrant,
  onGrant,
}: SettingsDrawerProps) {
  const [showKey, setShowKey] = useState(false);
  const [modelChoice, setModelChoice] = useState<string>(() =>
    MODEL_OPTIONS.some((option) => option.id === settings.model) ? settings.model : CUSTOM_VALUE,
  );
  const closeButtonRef = useRef<HTMLButtonElement>(null);
  const panelRef = useRef<HTMLElement>(null);

  useEffect(() => {
    setModelChoice(
      MODEL_OPTIONS.some((option) => option.id === settings.model) ? settings.model : CUSTOM_VALUE,
    );
  }, [settings.model]);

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

  const languageButton = (lang: Language, label: string) => (
    <button
      type="button"
      onClick={() => onChange({ language: lang })}
      aria-pressed={settings.language === lang}
      className={`flex-1 rounded-lg border px-3 py-1.5 text-[12px] font-bold transition ${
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
          <KeyRound size={15} className="text-cyan-300" />
          <h2 id="cd-settings-title" className="flex-1 text-[13px] font-bold text-slate-100">
            {t.settings}
          </h2>
          <button
            type="button"
            ref={closeButtonRef}
            onClick={onClose}
            aria-label={t.close}
            className="rounded-lg border border-white/10 bg-white/5 p-1.5 text-slate-300 transition hover:bg-white/10"
          >
            <X size={14} />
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
                className="rounded-md p-1.5 text-slate-400 transition hover:bg-white/10 hover:text-slate-100"
              >
                {showKey ? <EyeOff size={14} /> : <Eye size={14} />}
              </button>
            </div>
            <p className="flex items-start gap-1.5 text-[10px] leading-snug text-slate-500">
              <Lock size={11} className="mt-0.5 shrink-0" />
              {t.apiKeyNote}
            </p>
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
              <option value="en-US" dir="ltr">
                English (US)
              </option>
              <option value="ar-SA" dir="ltr">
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
                  className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-cyan-300/50 bg-cyan-400/15 px-3 py-2 text-[12px] font-bold text-cyan-100 transition hover:bg-cyan-400/25"
                >
                  <Globe size={14} />
                  {t.grantAccess}
                </button>
              ) : (
                <p className="text-[11px] leading-snug text-amber-200/90" dir={settings.language === "ar" ? "rtl" : "ltr"}>
                  {t.grantHint}
                </p>
              )
            ) : null}
          </div>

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
