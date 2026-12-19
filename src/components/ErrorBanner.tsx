import { AlertTriangle, Globe, Info, ShieldCheck, X } from "lucide-react";
import type { Strings } from "@lib/i18n";
import type { ErrorInfo, Language, Notice, SiteAccess } from "@lib/schema";

interface ErrorBannerProps {
  error: ErrorInfo | null;
  siteAccess: SiteAccess;
  language: Language;
  t: Strings;
  /** True when the background knows which http(s) origin to request (URL visible via activeTab/host access). */
  canGrant: boolean;
  onGrant: () => void;
  onDismiss: () => void;
}

export function ErrorBanner({ error, siteAccess, language, t, canGrant, onGrant, onDismiss }: ErrorBannerProps) {
  if (!error) return null;
  const primary = language === "ar" ? error.messageAr : error.messageEn;
  const secondary = language === "ar" ? error.messageEn : error.messageAr;
  const needsGrant = error.code === "NEEDS_HOST_PERMISSION" || siteAccess === "needs_permission";

  return (
    <section
      className="cd-fade-up space-y-2.5 rounded-xl border border-red-400/50 bg-red-500/10 px-3 py-2.5"
      role="alert"
    >
      <div className="flex items-start gap-2.5">
        <AlertTriangle size={16} aria-hidden="true" className="mt-0.5 shrink-0 text-red-300" />
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-bold text-red-100">
            {t.errorTitle}
            <span
              dir="ltr"
              className="ms-2 inline-block rounded-full border border-red-400/50 bg-red-500/15 px-1.5 py-px font-mono text-[9px] font-semibold text-red-200"
            >
              {error.code}
            </span>
          </p>
          <p
            className="mt-1 text-[12px] leading-snug text-red-50"
            dir={language === "ar" ? "rtl" : "ltr"}
          >
            {primary}
          </p>
          <p
            className="mt-0.5 text-[10px] leading-snug text-red-200/70"
            dir={language === "ar" ? "ltr" : "rtl"}
          >
            {secondary}
          </p>
        </div>
        <button
          type="button"
          onClick={onDismiss}
          aria-label={t.dismiss}
          className="rounded-md p-1 text-red-200/70 transition hover:bg-red-500/20 hover:text-red-100"
        >
          <X size={13} aria-hidden="true" />
        </button>
      </div>
      {needsGrant && siteAccess !== "restricted" ? (
        canGrant ? (
          <button
            type="button"
            onClick={onGrant}
            className="inline-flex w-full items-center justify-center gap-1.5 rounded-lg border border-cyan-300/50 bg-cyan-400/15 px-3 py-2 text-[12px] font-bold text-cyan-100 transition hover:bg-cyan-400/25"
          >
            <Globe size={14} aria-hidden="true" />
            {t.grantAccess}
          </button>
        ) : (
          <p
            className="rounded-lg border border-amber-300/40 bg-amber-400/10 px-3 py-2 text-[11px] leading-snug text-amber-100"
            dir={language === "ar" ? "rtl" : "ltr"}
          >
            {t.grantHint}
          </p>
        )
      ) : null}
    </section>
  );
}

interface NoticeBannerProps {
  notice: Notice | null;
  language: Language;
  t: Strings;
  onDismiss: () => void;
}

export function NoticeBanner({ notice, language, t, onDismiss }: NoticeBannerProps) {
  if (!notice) return null;
  const primary = language === "ar" ? notice.messageAr : notice.messageEn;
  return (
    <section
      className="cd-fade-up flex items-start gap-2.5 rounded-xl border border-sky-400/40 bg-sky-500/10 px-3 py-2.5"
      role="status"
    >
      <Info size={15} aria-hidden="true" className="mt-0.5 shrink-0 text-sky-300" />
      <div className="min-w-0 flex-1">
        <p className="text-[10px] font-semibold uppercase tracking-wider text-sky-300">
          {t.notice} · <span dir="ltr">{notice.code}</span>
        </p>
        <p
          className="mt-0.5 text-[12px] leading-snug text-sky-50"
          dir={language === "ar" ? "rtl" : "ltr"}
        >
          {primary}
        </p>
      </div>
      <button
        type="button"
        onClick={onDismiss}
        aria-label={t.dismiss}
        className="rounded-md p-1 text-sky-200/70 transition hover:bg-sky-500/20 hover:text-sky-100"
      >
        <X size={13} aria-hidden="true" />
      </button>
    </section>
  );
}

interface SiteAccessPillProps {
  siteAccess: SiteAccess;
  t: Strings;
}

export function SiteAccessPill({ siteAccess, t }: SiteAccessPillProps) {
  const styles: Record<SiteAccess, string> = {
    granted: "border-emerald-400/40 bg-emerald-500/10 text-emerald-200",
    needs_permission: "border-amber-400/40 bg-amber-500/10 text-amber-200",
    restricted: "border-red-400/40 bg-red-500/10 text-red-200",
  };
  const labels: Record<SiteAccess, string> = {
    granted: t.accessGranted,
    needs_permission: t.accessNeeds,
    restricted: t.accessRestricted,
  };
  return (
    <span
      className={`inline-flex items-center gap-1.5 rounded-full border px-2 py-0.5 text-[10px] font-semibold ${styles[siteAccess]}`}
    >
      {siteAccess === "granted" ? (
        <ShieldCheck size={11} aria-hidden="true" />
      ) : (
        <Globe size={11} aria-hidden="true" />
      )}
      {labels[siteAccess]}
    </span>
  );
}
