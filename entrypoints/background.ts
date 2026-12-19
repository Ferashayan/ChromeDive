import { browser } from "wxt/browser";
import { defineBackground } from "wxt/utils/define-background";
import {
  PARTIAL_STEP_INSTRUCTION,
  PLAN_CACHE_STORAGE_KEY,
  PROMPT_VERSION,
  PlanCache,
  PlanError,
  buildPlanCacheKey,
  carryStepStatuses,
  deserializePlanCache,
  generatePlan,
  hashDomSnapshot,
  isLocalMockBaseUrl,
  mergePartialStepList,
  serializePlanCache,
  type PlanResult,
} from "@lib/llm";
import { PlanCacheStore } from "@lib/planCacheStore";
import { isFreshPrewarm, PREWARM_TTL_MS, type PrewarmRecord } from "@lib/prewarm";
import {
  LiveLogStore,
  describeStepForLog,
  isSlowFirstAction,
  isSlowPlan,
  isSlowRun,
  sanitizePageForLog,
  summarizeStepsForLog,
  type LiveLogCategory,
} from "@lib/liveLog";
import {
  confirmTargetLabel,
  evaluateApprovedRegate,
  evaluateSafetyGate,
  hasOriginDrifted,
  webOriginForUrl,
  evaluateTargetPresence,
  type ApprovedConfirmation,
  type TargetResolution,
} from "@lib/safetyGate";
import { collectInjectionTexts, decodeUrlForScan, scanForInjection } from "@lib/injectionScan";
import { hashSnapshotSignatures } from "@lib/domExtractor";
import { shouldRetryTargetResolution } from "@lib/executor";
import {
  BgStateSnapshotSchema,
  DomSnapshotPayloadSchema,
  ElementMetaSchema,
  SETTINGS_STORAGE_KEY,
  parseContentToBg,
  parseSettings,
  parseSidepanelToBg,
  type ActionStep,
  type AgentMode,
  type AgentPlan,
  type AgentState,
  type BgStateSnapshot,
  type ContentToBgMessage,
  type DomSnapshotPayload,
  type ElementMeta,
  type ErrorInfo,
  type Language,
  type Notice,
  type OverlayTone,
  type PendingConfirm,
  type Settings,
  type SidepanelToBgMessage,
  type SiteAccess,
  type StepRuntime,
  type Trace,
} from "@lib/schema";

/**
 * ChromeDive background service worker — the ONLY orchestrator.
 *
 *  - Owns the finite state machine per active plan:
 *      IDLE -> PERCEIVING -> PLANNING -> AWAITING_CONFIRM -> EXECUTING
 *           -> VERIFYING -> DONE | ERROR
 *  - Lazily injects the runtime content script via scripting.executeScript.
 *  - Calls Fireworks directly (no CORS, API key stays in the worker).
 *  - Runs the deterministic Safety Gate against LIVE element metadata before
 *    every mutation.
 */

const CONTENT_SCRIPT_FILE = "/content-scripts/content.js";
const CONTENT_PING_ATTEMPTS = 12;
const CONTENT_PING_DELAY_MS = 100;
/**
 * A page `alert()`/`confirm()`/`prompt()` blocks the tab's renderer, so the
 * content script's EXECUTE_ACTION reply never arrives. The service worker runs
 * in its own process, so this race still fires while the dialog is open.
 * ChromeDive never auto-accepts page dialogs — the step fails with
 * PAGE_DIALOG_BLOCKED and the user dismisses the dialog themselves.
 */
const EXECUTE_ACTION_TIMEOUT_MS = 2500;
const EXECUTE_TIMED_OUT = Symbol("execute-timed-out");
/**
 * Fast-act overlay dwell after a successful step. Act mode is speed-first (the
 * badge/ring still appears for every step and the panel timeline persists);
 * Guide mode keeps the readable 1300/600/450 ms callouts.
 */
const ACT_DWELL_READONLY_MS = 100;
const ACT_DWELL_ACTION_MS = 80;

/* -------------------------------------------------------------------------- */
/*  Session state                                                             */
/* -------------------------------------------------------------------------- */

interface Session {
  tabId: number | null;
  state: AgentState;
  mode: AgentMode;
  plan: AgentPlan | null;
  steps: StepRuntime[];
  currentStepIndex: number | null;
  pendingConfirm: PendingConfirm | null;
  error: ErrorInfo | null;
  notice: Notice | null;
  /**
   * Advisory notice set when the DOM snapshot looks like it carries indirect
   * prompt-injection text. Kept as a fallback so step notices and transitions
   * that clear `notice` (e.g. approveStep) never hide it before DONE.
   */
  injectionNotice: Notice | null;
  trace: Trace | null;
  siteAccess: SiteAccess;
  targetOrigin: string | null;
  /** Origin captured when the current plan started; not overwritten by tab switches. */
  runOrigin: string | null;
  /** Prompt of the current/last run (for the live issue log). */
  prompt: string;
  /** performance.now() at runPrompt start; null when idle (for the live issue log). */
  runStartedAt: number | null;
  /** Origin + pathname of the run's tab (query/hash stripped; live issue log only). */
  pageUrl: string | null;
}

function createEmptySession(): Session {
  return {
    tabId: null,
    state: "IDLE",
    mode: "guide",
    plan: null,
    steps: [],
    currentStepIndex: null,
    pendingConfirm: null,
    error: null,
    notice: null,
    injectionNotice: null,
    trace: null,
    siteAccess: "granted",
    targetOrigin: null,
    runOrigin: null,
    prompt: "",
    runStartedAt: null,
    pageUrl: null,
  };
}

let session: Session = createEmptySession();
/** Monotonic token; bumped on every new run / cancel to invalidate stale async flows. */
let runToken = 0;
/** Resolves with the full plan once a streaming early-act plan completes (null on error). */
let planReadyPromise: Promise<PlanResult | null> | null = null;
/**
 * Fast-act plan cache: TTL 60 s, max 8 entries, keyed by (prompt version,
 * language, url, prompt, mode, model, demoMode, DOM signature). A hit skips
 * the Fireworks call; every cached
 * step still passes the deterministic Safety Gate against live element metadata
 * before execution. A debounced snapshot is mirrored into
 * `chrome.storage.session` (never `local`) so hits survive the MV3 service
 * worker suspending and restarting, while still clearing on browser restart.
 * Vision runs (captured screenshot) are never cached.
 */
const planCache = new PlanCache();
/**
 * Session-storage mirror of the cache (debounced, serialized writes; hydration
 * starts immediately at module scope and lookups await `planCacheReady`).
 */
const planCacheStore = new PlanCacheStore({ cache: planCache, storage: browser.storage.session });
const planCacheReady: Promise<void> = planCacheStore.ready();
const schedulePlanCachePersist = (): void => planCacheStore.schedulePersist();
const persistPlanCacheNow = (): Promise<void> => planCacheStore.persistNow();

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Non-negative whole milliseconds elapsed since `startedAt` (monotonic clock). */
function elapsedMs(startedAt: number): number {
  return Math.max(0, Math.round(performance.now() - startedAt));
}

/**
 * Accumulate a per-phase duration onto the live trace. Phase timing definitions:
 *  - perceiveMs: start of runPrompt -> validated DOM snapshot (tab lookup,
 *    settings load, content-script injection, EXTRACT_DOM, Zod parse).
 *  - latencyMs (PLAN): the model call; 0 on a plan-cache hit.
 *  - executeMs: accumulated wall time inside executeCurrentStep from
 *    EXECUTING entry until the action reply + overlay dwell finish (excludes
 *    target resolution, safety gate, verification and inter-step delays).
 *  - verifyMs: accumulated time of the VERIFYING EXTRACT_DOM round-trips
 *    (click/type steps only).
 */
function addTraceMs(field: "executeMs" | "verifyMs", startedAt: number): void {
  if (!session.trace) return;
  const delta = elapsedMs(startedAt);
  const current = session.trace[field] ?? 0;
  session.trace = { ...session.trace, [field]: Math.max(0, current + delta) };
}

/**
 * Live issue log (round-25 follow-up): persistent, local-only ring buffer of
 * errors, slow responses and wrong/unproductive actions, visible in Settings →
 * Diagnostics (copy / download / clear). Never includes the API key and is
 * never sent anywhere. Writes are fire-and-forget; failures are ignored.
 */
const liveLog = new LiveLogStore({
  get: (key) => browser.storage.local.get(key),
  set: (items) => browser.storage.local.set(items),
  remove: (key) => browser.storage.local.remove(key),
});

function logLiveIssue(partial: {
  category: LiveLogCategory;
  kind: string;
  code: string;
  message: string;
  detail?: string | null;
  stepIndex?: number | null;
  step?: ActionStep | null;
  targetLabel?: string | null;
}): void {
  const trace = session.trace;
  const totalMs = session.runStartedAt !== null ? elapsedMs(session.runStartedAt) : null;
  void liveLog.append({
    category: partial.category,
    kind: partial.kind,
    code: partial.code,
    message: partial.message,
    prompt: session.prompt,
    mode: session.mode,
    model: trace?.model ?? null,
    page: session.pageUrl,
    stepIndex: partial.stepIndex ?? null,
    step: describeStepForLog(partial.step ?? null),
    targetLabel: partial.targetLabel ?? null,
    planLatencyMs: trace?.latencyMs ?? null,
    firstActionMs: trace?.firstActionMs ?? null,
    totalMs,
    detail: partial.detail ?? null,
    stepsSummary: summarizeStepsForLog(session.steps, session.plan),
    rawPlanJson: trace?.rawPlanJson ?? null,
  });
}

function snapshot(): BgStateSnapshot {
  return BgStateSnapshotSchema.parse({
    tabId: session.tabId,
    state: session.state,
    mode: session.mode,
    plan: session.plan,
    steps: session.steps,
    currentStepIndex: session.currentStepIndex,
    pendingConfirm: session.pendingConfirm,
    error: session.error,
    notice: session.notice ?? session.injectionNotice,
    trace: session.trace,
    siteAccess: session.siteAccess,
    targetOrigin: session.targetOrigin,
  });
}

/** Last known UI language (from settings) — used for on-page widget copy. */
let cachedLanguage: Language = "en";

/** One-sentence "what is happening now" copy for the floating on-page widget. */
function stateSentences(): { en: string; ar: string } {
  const index = session.currentStepIndex;
  const step = session.plan && index !== null ? session.plan.steps[index] : undefined;
  switch (session.state) {
    case "PERCEIVING":
      return { en: "Reading the page…", ar: "جارٍ قراءة الصفحة…" };
    case "PLANNING":
      return { en: "Planning the steps…", ar: "جارٍ تخطيط الخطوات…" };
    case "AWAITING_CONFIRM": {
      const label = session.pendingConfirm?.targetLabel ?? "";
      return {
        en: label ? `Needs your approval: ${label}` : "Needs your approval.",
        ar: label ? `يتطلب تأكيدك: ${label}` : "يتطلب تأكيدك.",
      };
    }
    case "EXECUTING":
      return step
        ? { en: step.instructionEn, ar: step.instructionAr }
        : { en: "Working…", ar: "جارٍ التنفيذ…" };
    case "VERIFYING":
      return { en: "Checking the result…", ar: "جارٍ التحقق من النتيجة…" };
    case "DONE":
      return { en: "Done.", ar: "تم." };
    case "ERROR":
      return {
        en: session.error?.messageEn ?? "Something went wrong.",
        ar: session.error?.messageAr ?? "حدث خطأ ما.",
      };
    default:
      return { en: "Ready — say or type a goal.", ar: "جاهز — قل هدفك أو اكتبه." };
  }
}

/**
 * Tab currently hosting the floating on-page widget (set on SHOW_WIDGET, cleared
 * on hide / tab close / navigation). The widget is hidden during normal plan
 * execution, so STATE_UPDATE content-script round trips are only sent while it
 * is actually visible — broadcast() runs ~10x per task and each round trip is a
 * message + Zod parse + controller update in the content script.
 */
let widgetTabId: number | null = null;

function sendWidgetState(tabId: number): void {
  const { en, ar } = stateSentences();
  void sendToContent(tabId, {
    type: "STATE_UPDATE",
    state: session.state,
    mode: session.mode,
    language: cachedLanguage,
    sentenceEn: en.slice(0, 240),
    sentenceAr: ar.slice(0, 240),
    pending: session.state === "AWAITING_CONFIRM",
  });
}

function broadcast(): void {
  const snap = snapshot();
  void browser.runtime
    .sendMessage({ type: "STATE_SNAPSHOT", state: snap })
    .catch(() => {
      /* side panel closed — nothing listening */
    });
  if (session.tabId !== null && widgetTabId === session.tabId) {
    sendWidgetState(session.tabId);
  }
}

/* -------------------------------------------------------------------------- */
/*  Bilingual error copy                                                      */
/* -------------------------------------------------------------------------- */

function errorInfo(code: string, detail?: string): ErrorInfo {
  const suffix = detail ? ` (${detail.slice(0, 140)})` : "";
  switch (code) {
    case "RESTRICTED_URL":
      return {
        code,
        messageEn: "ChromeDive cannot run on browser-internal or Web Store pages. Open a regular website and try again.",
        messageAr: "لا يعمل ChromeDive على صفحات المتصفح الداخلية أو متجر الويب. افتح موقعاً عادياً وحاول مجدداً.",
      };
    case "NEEDS_HOST_PERMISSION":
      return {
        code,
        messageEn: "ChromeDive needs access to this site. Tap “Grant access to this site”, then run again.",
        messageAr: "يحتاج ChromeDive إلى صلاحية الوصول لهذا الموقع. اضغط «منح الوصول لهذا الموقع» ثم أعد المحاولة.",
      };
    case "INJECTION_FAILED":
      return {
        code,
        messageEn: `Could not attach to this page${suffix}. Try reloading the tab and retrying.`,
        messageAr: `تعذّر الاتصال بهذه الصفحة${suffix}. أعد تحميل التبويب وحاول مجدداً.`,
      };
    case "PERCEPTION_FAILED":
      return {
        code,
        messageEn: "The page did not return a valid DOM snapshot. Reload the tab and retry.",
        messageAr: "لم تُرجع الصفحة لقطة DOM صالحة. أعد تحميل التبويب وحاول مجدداً.",
      };
    case "MISSING_API_KEY":
      return {
        code,
        messageEn: "Add your Fireworks API key in Settings, or enable Demo Mock Mode.",
        messageAr: "أضف مفتاح Fireworks API في الإعدادات، أو فعّل وضع العرض التجريبي.",
      };
    case "INVALID_API_KEY":
      return {
        code,
        messageEn: `Fireworks rejected the API key or model access (401/403)${suffix}. Check the key and model in Settings.`,
        messageAr: `رفض Fireworks مفتاح API أو الوصول للنموذج (401/403)${suffix}. تحقق من المفتاح والنموذج في الإعدادات.`,
      };
    case "RATE_LIMITED":
      return {
        code,
        messageEn: "Fireworks rate limit reached (429). Wait a moment and retry.",
        messageAr: "تم بلوغ حد طلبات Fireworks (429). انتظر قليلاً ثم أعد المحاولة.",
      };
    case "TIMEOUT":
      return {
        code,
        messageEn: "Fireworks did not respond in time. Check your connection and retry.",
        messageAr: "لم يستجب Fireworks في الوقت المحدد. تحقق من اتصالك وأعد المحاولة.",
      };
    case "TRUNCATED":
      return {
        code,
        messageEn: "The model hit its output limit and the plan was truncated. Try a simpler request.",
        messageAr: "بلغ النموذج حد الإخراج واقتُطعت الخطة. جرّب طلباً أبسط.",
      };
    case "SCHEMA_INVALID":
      return {
        code,
        messageEn: `The model returned a plan that failed strict validation${suffix}.`,
        messageAr: `أرجع النموذج خطة لم تجتز التحقق الصارم${suffix}.`,
      };
    case "NETWORK_ERROR":
      return {
        code,
        messageEn: `Network error contacting Fireworks${suffix}.`,
        messageAr: `خطأ في الشبكة أثناء الاتصال بـ Fireworks${suffix}.`,
      };
    case "NO_ACTIVE_TAB":
      return {
        code,
        messageEn: "No active browser tab was found.",
        messageAr: "لم يتم العثور على تبويب نشط.",
      };
    case "ORIGIN_CHANGED":
      return {
        code,
        messageEn:
          "The page navigated to a different site while the plan was running — plan stopped for safety.",
        messageAr:
          "انتقلت الصفحة إلى موقع مختلف أثناء تشغيل الخطة — تم إيقاف الخطة حفاظاً على الأمان.",
      };
    case "PAGE_DIALOG_BLOCKED":
      return {
        code,
        messageEn:
          "The page opened a blocking dialog (alert/confirm). ChromeDive never auto-accepts it — dismiss it in the page and retry.",
        messageAr:
          "فتحت الصفحة نافذة حوار حاجبة (alert/confirm). لا يقبلها ChromeDive تلقائياً أبداً — أغلقها في الصفحة وأعد المحاولة.",
      };
    default:
      return {
        code,
        messageEn: `Something went wrong${suffix}.`,
        messageAr: `حدث خطأ ما${suffix}.`,
      };
  }
}

/* -------------------------------------------------------------------------- */
/*  Settings & site access                                                    */
/* -------------------------------------------------------------------------- */

async function loadSettings(): Promise<Settings> {
  try {
    const stored = await browser.storage.local.get(SETTINGS_STORAGE_KEY);
    const parsed = parseSettings(stored[SETTINGS_STORAGE_KEY]);
    cachedLanguage = parsed.language;
    return parsed;
  } catch {
    return parseSettings(undefined);
  }
}

function isRestrictedUrl(url: string): boolean {
  if (!url) return false;
  const lower = url.toLowerCase();
  if (
    lower.startsWith("chrome://") ||
    lower.startsWith("chrome-extension://") ||
    lower.startsWith("edge://") ||
    lower.startsWith("about:") ||
    lower.startsWith("devtools://") ||
    lower.startsWith("view-source:") ||
    lower.startsWith("chrome-search://")
  ) {
    return true;
  }
  try {
    const parsed = new URL(url);
    if (
      parsed.hostname === "chromewebstore.google.com" ||
      (parsed.hostname === "chrome.google.com" && parsed.pathname.startsWith("/webstore"))
    ) {
      return true;
    }
  } catch {
    /* not a parseable URL */
  }
  return false;
}

/**
 * Chrome match patterns do NOT allow port numbers ("http://127.0.0.1:8080/*" is
 * rejected by chrome.permissions), and a host pattern without a port matches
 * every port on that host. So always build patterns from protocol + hostname.
 */
function originPatternFor(url: string): string | null {
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return `${parsed.protocol}//${parsed.hostname}/*`;
  } catch {
    return null;
  }
}

function originForUrl(url: string | undefined): string | null {
  if (!url) return null;
  const pattern = originPatternFor(url);
  return pattern ? pattern.slice(0, -2) : null;
}

async function computeSiteAccess(url: string | undefined): Promise<SiteAccess> {
  if (url && isRestrictedUrl(url)) return "restricted";
  if (!url) return "needs_permission";
  const pattern = originPatternFor(url);
  if (!pattern) return "needs_permission";
  try {
    const granted = await browser.permissions.contains({ origins: [pattern] });
    return granted ? "granted" : "needs_permission";
  } catch {
    return "needs_permission";
  }
}

async function getActiveTab(): Promise<{ id: number; url: string | undefined; windowId: number } | null> {
  try {
    const tabs = await browser.tabs.query({ active: true, lastFocusedWindow: true });
    const tab = tabs[0];
    if (!tab?.id) return null;
    return { id: tab.id, url: tab.url, windowId: tab.windowId ?? -1 };
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/*  Content script messaging & lazy injection                                 */
/* -------------------------------------------------------------------------- */

async function sendToContent<T = unknown>(tabId: number, message: unknown): Promise<T | null> {
  try {
    const response = (await browser.tabs.sendMessage(tabId, message)) as T | undefined;
    return response ?? null;
  } catch {
    return null;
  }
}

async function pingContent(tabId: number): Promise<boolean> {
  const res = await sendToContent<{ ok?: boolean; pong?: boolean }>(tabId, { type: "PING" });
  return Boolean(res?.ok && res.pong);
}

type InjectionFailureCode = "RESTRICTED_URL" | "NEEDS_HOST_PERMISSION" | "INJECTION_FAILED";

type InjectionResult = { ok: true } | { ok: false; code: InjectionFailureCode; detail: string };

const RESTRICTED_ERROR_REGEX =
  /chrome:\/\/|edge:\/\/|chrome-extension:\/\/|extensions gallery|chrome web store|about:/i;

/**
 * Lazily inject the runtime content script (never auto-injected on <all_urls>).
 * Pings first to avoid double injection.
 */
async function ensureContentScript(tabId: number): Promise<InjectionResult> {
  if (await pingContent(tabId)) return { ok: true };
  try {
    await browser.scripting.executeScript({
      target: { tabId },
      files: [CONTENT_SCRIPT_FILE],
    });
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    if (RESTRICTED_ERROR_REGEX.test(detail)) {
      return { ok: false, code: "RESTRICTED_URL", detail };
    }
    const permissionLike = /cannot access|permission|missing host|not allowed/i.test(detail);
    return {
      ok: false,
      code: permissionLike ? "NEEDS_HOST_PERMISSION" : "INJECTION_FAILED",
      detail,
    };
  }
  for (let attempt = 0; attempt < CONTENT_PING_ATTEMPTS; attempt++) {
    if (await pingContent(tabId)) return { ok: true };
    await sleep(CONTENT_PING_DELAY_MS);
  }
  return { ok: false, code: "INJECTION_FAILED", detail: "no PING response" };
}

/* -------------------------------------------------------------------------- */
/*  Speculative prewarm (content-script attach before submit)                 */
/* -------------------------------------------------------------------------- */

/**
 * Last completed speculative attach for the active tab. Only the content
 * script is attached early — no DOM data is extracted or cached, and nothing
 * runs until the user actually submits. `isFreshPrewarm` bounds it to the same
 * tab + URL within {@link PREWARM_TTL_MS}; any miss falls back to the normal
 * attach path (and a stale attach that fails EXTRACT_DOM is re-attached once).
 */
let prewarmed: PrewarmRecord | null = null;
/** In-flight speculative attach, so a fast submit joins it instead of injecting twice. */
let prewarmTask: {
  tabId: number;
  url: string;
  startedAt: number;
  promise: Promise<InjectionResult>;
} | null = null;
/** Repeated PREWARM pings (focus + typing) within this window are no-ops. */
const PREWARM_DEDUPE_MS = 2_000;

async function prewarmActiveTab(): Promise<boolean> {
  if (BUSY_STATES.has(session.state)) return false;
  const tab = await getActiveTab();
  if (!tab || !tab.url || isRestrictedUrl(tab.url)) return false;
  const now = Date.now();
  if (
    prewarmed &&
    isFreshPrewarm(prewarmed, tab.id, tab.url, now) &&
    now - prewarmed.at < PREWARM_DEDUPE_MS
  ) {
    return true;
  }
  if (
    prewarmTask &&
    prewarmTask.tabId === tab.id &&
    prewarmTask.url === tab.url &&
    now - prewarmTask.startedAt <= PREWARM_TTL_MS
  ) {
    return (await prewarmTask.promise).ok;
  }
  const task = { tabId: tab.id, url: tab.url, startedAt: now, promise: ensureContentScript(tab.id) };
  prewarmTask = task;
  const result = await task.promise;
  if (prewarmTask === task) prewarmTask = null;
  if (result.ok) {
    prewarmed = { tabId: tab.id, url: tab.url, at: Date.now() };
    return true;
  }
  return false;
}

/**
 * Consume a fresh prewarm (or join an in-flight one) for this run. Returns
 * null when the run must attach normally.
 */
function takePrewarmedInjection(
  tabId: number,
  url: string | undefined,
): Promise<InjectionResult> | null {
  const now = Date.now();
  if (isFreshPrewarm(prewarmed, tabId, url, now)) {
    prewarmed = null;
    return Promise.resolve({ ok: true });
  }
  if (
    prewarmTask &&
    prewarmTask.tabId === tabId &&
    prewarmTask.url === url &&
    url !== undefined &&
    now - prewarmTask.startedAt <= PREWARM_TTL_MS
  ) {
    const task = prewarmTask;
    prewarmed = null;
    return task.promise;
  }
  return null;
}

async function resolveTarget(
  tabId: number,
  targetId: number,
): Promise<{ resolution: TargetResolution | null; meta: ElementMeta | null }> {
  const res = await sendToContent<{
    ok?: boolean;
    resolution?: TargetResolution;
    meta?: unknown;
  }>(tabId, { type: "RESOLVE_TARGET", requestId: crypto.randomUUID(), targetId });
  if (!res?.ok) return { resolution: null, meta: null };
  const resolution = res.resolution ?? null;
  const parsedMeta = ElementMetaSchema.safeParse(res.meta);
  return { resolution, meta: parsedMeta.success ? parsedMeta.data : null };
}

async function captureTabImage(windowId: number): Promise<string | null> {
  try {
    const dataUrl = await browser.tabs.captureVisibleTab(windowId, {
      format: "jpeg",
      quality: 70,
    });
    return typeof dataUrl === "string" && dataUrl.startsWith("data:image/") ? dataUrl : null;
  } catch {
    return null;
  }
}

/* -------------------------------------------------------------------------- */
/*  State machine                                                             */
/* -------------------------------------------------------------------------- */

function setState(state: AgentState): void {
  session.state = state;
  broadcast();
}

function markStep(index: number, status: StepRuntime["status"], reasonCode: string | null): void {
  // Fast-act: skip the state copy + broadcast when nothing changed (e.g. the
  // second `running` mark from executeCurrentStep on the normal path).
  const current = session.steps.find((step) => step.index === index);
  if (current && current.status === status && current.reasonCode === reasonCode) return;
  session.steps = session.steps.map((step) =>
    step.index === index ? { ...step, status, reasonCode } : step,
  );
  broadcast();
}

function fail(code: string, detail?: string): void {
  session.state = "ERROR";
  session.pendingConfirm = null;
  session.error = errorInfo(code, detail);
  logLiveIssue({
    category: "error",
    kind: "run_error",
    code,
    message: detail ? `${code}: ${detail}` : code,
    detail: detail ?? null,
  });
  broadcast();
}

function noticeFor(decision: { reasonCode: string; reasonEn: string; reasonAr: string }): Notice {
  return {
    code: decision.reasonCode,
    messageEn: decision.reasonEn,
    messageAr: decision.reasonAr,
  };
}

/**
 * Resolves once a fire-and-forget `SET_DELTA_TRACKING {enabled:true}` arm has
 * been delivered, so the disable message in `stopTracking` can never overtake
 * it (which would leave tracking enabled after a very short run).
 */
let deltaTrackingArmPromise: Promise<unknown> | null = null;

async function stopTracking(tabId: number | null): Promise<void> {
  if (tabId === null) return;
  const arm = deltaTrackingArmPromise;
  deltaTrackingArmPromise = null;
  if (arm) await arm;
  // Independent content-script messages — send them together instead of
  // paying two sequential round trips before DONE/CANCEL/ERROR is broadcast.
  await Promise.all([
    sendToContent(tabId, { type: "SET_DELTA_TRACKING", enabled: false }),
    sendToContent(tabId, { type: "CLEAR_OVERLAY" }),
  ]);
}

/* -------------------------------------------------------------------------- */
/*  Re-gate after navigation (origin drift)                                   */
/* -------------------------------------------------------------------------- */

/**
 * True when the active tab's visible URL is on a DIFFERENT origin than the one
 * this run started on. Never true when either origin is unknown (hidden URL —
 * no activeTab/host permission): a URL we cannot see must not fail closed.
 *
 * Compared against `runOrigin` (full web origin INCLUDING port, captured at
 * plan start, never overwritten by tab switches / GET_STATE polls) with
 * `targetOrigin` (port-less permission pattern) only as a fallback.
 * Round-25: comparing the port-less pattern origin let a navigation from
 * http://host:3000 to http://host:8081 pass the re-gate.
 */
async function hasOriginChanged(): Promise<boolean> {
  const expected = session.runOrigin ?? session.targetOrigin;
  if (!expected) return false;
  const tab = await getActiveTab();
  return hasOriginDrifted(expected, tab?.url);
}

/**
 * Advisory injection scan: if any page-derived text looks like instructions
 * to an AI agent, surface PAGE_INJECTION_SUSPICION (sticky in
 * `session.injectionNotice`). Never blocks or alters the plan.
 */
function flagInjectionIfSuspicious(texts: readonly string[]): void {
  if (session.injectionNotice) return;
  const result = scanForInjection(texts);
  if (!result.suspicious) return;
  session.injectionNotice = {
    code: "PAGE_INJECTION_SUSPICION",
    messageEn:
      "This page contains text that looks like instructions to an AI agent. ChromeDive treats it as untrusted data.",
    messageAr:
      "تحتوي هذه الصفحة على نص يشبه تعليمات لوكيل ذكاء اصطناعي. يتعامل ChromeDive معه كبيانات غير موثوقة.",
  };
  session.notice = session.injectionNotice;
  broadcast();
}

/** Stop the run with ORIGIN_CHANGED: step marked error, notice + error shown. */
async function failOriginChanged(tabId: number, index: number): Promise<void> {
  const info = errorInfo("ORIGIN_CHANGED");
  markStep(index, "error", "ORIGIN_CHANGED");
  session.notice = { code: info.code, messageEn: info.messageEn, messageAr: info.messageAr };
  await stopTracking(tabId);
  fail("ORIGIN_CHANGED");
}

async function runPrompt(prompt: string, mode: AgentMode): Promise<void> {
  const token = ++runToken;
  planReadyPromise = null;
  const perceiveStart = performance.now();
  const tab = await getActiveTab();
  if (!tab) {
    session = { ...createEmptySession(), mode };
    fail("NO_ACTIVE_TAB");
    return;
  }

  session = { ...createEmptySession(), tabId: tab.id, mode, state: "PERCEIVING" };
  // targetOrigin stays the port-less Chrome match-pattern origin (used for
  // permissions.contains/request); runOrigin is the full web origin (with
  // port) used by the ORIGIN_CHANGED re-gate.
  session.targetOrigin = originForUrl(tab.url);
  session.runOrigin = webOriginForUrl(tab.url);
  session.prompt = prompt;
  session.runStartedAt = perceiveStart;
  session.pageUrl = sanitizePageForLog(tab.url);
  // Settings loading, the permissions check and content-script attach are
  // independent round trips — start them together and await only what the
  // next step needs. Restricted URLs never get a content-script injection.
  const siteAccessPromise = computeSiteAccess(tab.url);
  const settingsPromise = loadSettings();
  const restricted = Boolean(tab.url && isRestrictedUrl(tab.url));
  // A fresh speculative attach (prompt focus / dictation) replaces the
  // injection round trip; otherwise attach normally.
  const prewarmedInjection = restricted ? null : takePrewarmedInjection(tab.id, tab.url);
  const injectionPromise = restricted ? null : (prewarmedInjection ?? ensureContentScript(tab.id));
  session.siteAccess = await siteAccessPromise;
  broadcast();

  if (restricted) {
    fail("RESTRICTED_URL");
    return;
  }

  // --- PERCEIVING ---------------------------------------------------------
  const injection = await injectionPromise!;
  if (token !== runToken) return;
  if (!injection.ok) {
    if (injection.code === "NEEDS_HOST_PERMISSION") session.siteAccess = "needs_permission";
    if (injection.code === "RESTRICTED_URL") session.siteAccess = "restricted";
    fail(injection.code, injection.detail);
    return;
  }

  const extractDom = () =>
    sendToContent<{ ok?: boolean; payload?: unknown }>(tab.id, {
      type: "EXTRACT_DOM",
      requestId: crypto.randomUUID(),
    });
  const [firstDomRes, settings] = await Promise.all([extractDom(), settingsPromise]);
  if (token !== runToken) return;
  let domRes = firstDomRes;
  let snapshotResult = DomSnapshotPayloadSchema.safeParse(domRes?.payload);
  if (!snapshotResult.success && prewarmedInjection !== null) {
    // The speculative attach was stale (e.g. the content script went away) —
    // re-attach through the normal path and retry EXTRACT_DOM once.
    const reinject = await ensureContentScript(tab.id);
    if (token !== runToken) return;
    if (!reinject.ok) {
      if (reinject.code === "NEEDS_HOST_PERMISSION") session.siteAccess = "needs_permission";
      if (reinject.code === "RESTRICTED_URL") session.siteAccess = "restricted";
      fail(reinject.code, reinject.detail);
      return;
    }
    domRes = await extractDom();
    if (token !== runToken) return;
    snapshotResult = DomSnapshotPayloadSchema.safeParse(domRes?.payload);
  }
  if (!snapshotResult.success) {
    fail("PERCEPTION_FAILED");
    return;
  }
  const domSnapshot: DomSnapshotPayload = snapshotResult.data;
  const perceiveMs = elapsedMs(perceiveStart);

  // Deterministic indirect-prompt-injection scan over page-derived text.
  // Advisory only — it never blocks the run; the notice survives until DONE
  // (or the user dismisses it) via `injectionNotice`. Round-25: scans the
  // page title plus every snapshot field that reaches the prompt (options,
  // selectedOption, context) — not just label/text/placeholder.
  flagInjectionIfSuspicious([
    domSnapshot.title,
    decodeUrlForScan(domSnapshot.url),
    ...collectInjectionTexts(domSnapshot.elements),
  ]);

  // --- PLANNING -----------------------------------------------------------
  // A local mock base URL may run live without an API key (dummy bearer token).
  const liveApi =
    !settings.demoMode &&
    (settings.apiKey.trim().length > 0 || isLocalMockBaseUrl(settings.apiBaseUrl));
  let tabImageDataUrl: string | null = null;
  if (liveApi && settings.visionFallback) {
    const looksVisual = /canvas|icon|image|visual|screenshot|أيقونة|صورة|رسم/i.test(prompt);
    if (domSnapshot.elements.length === 0 || looksVisual) {
      tabImageDataUrl = await captureTabImage(tab.windowId);
    }
  }

  // Plan cache lookup: only for text-only plans (a captured screenshot changes
  // the model input, so vision runs bypass the cache). Wait for the
  // session-storage hydration before the first lookup.
  await planCacheReady;
  if (token !== runToken) return;
  const cacheKey =
    tabImageDataUrl === null
      ? buildPlanCacheKey({
          url: domSnapshot.url,
          prompt,
          mode,
          model: settings.model,
          demoMode: settings.demoMode,
          domHash: hashDomSnapshot(domSnapshot),
          language: settings.language,
          promptVersion: PROMPT_VERSION,
        })
      : null;
  const cached = cacheKey !== null ? planCache.get(cacheKey) : null;
  const cacheHit = cached !== null;
  // A cache hit already has the plan; skip the transient PLANNING broadcast
  // (the plan broadcast follows immediately).
  session.state = "PLANNING";
  if (!cacheHit) broadcast();

  let planResult: PlanResult;
  if (cached) {
    planResult = { ...cached, latencyMs: 0 };
    // Refresh LRU recency in the persisted snapshot too.
    schedulePlanCachePersist();
    planReadyPromise = null;
  } else {
    // Streaming early-act (Act mode, live, no screenshot): start executing
    // step 0 as soon as its JSON object completes in the SSE stream, while the
    // remaining steps are still being generated. The full plan is still
    // Zod-validated on arrival and replaces the partial plan; every step goes
    // through the deterministic Safety Gate on live metadata as usual.
    const earlyEligible = liveApi && mode === "act" && tabImageDataUrl === null;
    let earlyStarted = false;
    let planFinished = false;
    let resolvePlanReady!: (result: PlanResult | null) => void;
    const planReady = new Promise<PlanResult | null>((resolve) => {
      resolvePlanReady = resolve;
    });
    planReadyPromise = planReady;

    const startEarly = (partialSteps: ActionStep[]): void => {
      earlyStarted = true;
      session.plan = { summary: "Acting…", mode, steps: partialSteps };
      session.steps = partialSteps.map((_, index) => ({
        index,
        status: "pending",
        reasonCode: null,
      }));
      session.trace = {
        rawPlanJson: null,
        elementCount: domSnapshot.elements.length,
        latencyMs: null,
        model: settings.model,
        usedVisionFallback: false,
        demo: false,
        promptTokens: null,
        completionTokens: null,
        perceiveMs,
        executeMs: 0,
        verifyMs: 0,
        firstActionMs: Date.now() - planRequestStartedAt,
      };
      session.currentStepIndex = 0;
      broadcast();
      // Delta tracking was pre-armed before the model request (see below), so
      // step 0 does not wait for a content-script round trip here.
      void processCurrentStep(token);
    };

    const onPartialSteps = (partialSteps: ActionStep[]): void => {
      if (token !== runToken || planFinished) return;
      if (partialSteps.length === 0 || partialSteps[0]?.type === "done") return;
      if (!earlyStarted) {
        startEarly(partialSteps);
        return;
      }
      const plan = session.plan;
      if (!plan) return;
      const previousLength = plan.steps.length;
      // Append newly streamed steps and refresh steps whose JSON changed in
      // place (e.g. placeholder instructions replaced by the complete object).
      // Statuses live in `session.steps` (keyed by index) and are preserved.
      const steps = mergePartialStepList(plan.steps, partialSteps);
      if (steps === plan.steps) return;
      if (partialSteps.length > previousLength) {
        session.steps = [
          ...session.steps,
          ...partialSteps.slice(previousLength).map((_, offset) => ({
            index: previousLength + offset,
            status: "pending" as const,
            reasonCode: null,
          })),
        ];
      }
      // A pending confirmation may hold the placeholder version of a step that
      // has since completed — refresh it so the card shows the real instructions.
      const shared = Math.min(partialSteps.length, steps.length);
      for (let i = 0; i < shared; i++) {
        const next = partialSteps[i] as ActionStep;
        if (session.pendingConfirm?.stepIndex === i && next !== steps[i]) {
          const pending = session.pendingConfirm;
          const wasPlaceholder = pending.targetLabel === PARTIAL_STEP_INSTRUCTION.instructionEn;
          session.pendingConfirm = {
            ...pending,
            step: next,
            targetLabel: wasPlaceholder ? next.instructionEn.slice(0, 90) : pending.targetLabel,
          };
        }
      }
      session.plan = { ...plan, steps };
      broadcast();
    };

    const planRequestStartedAt = Date.now();
    // Speculative prep: arm DOM-delta tracking BEFORE the model streams, so the
    // first streamed step can start executing without waiting for this
    // content-script round trip. Tracking only matters while a confirmation is
    // pending (TARGET_CHANGED guard); during PLANNING/EXECUTING the DOM_DELTA
    // handler is a no-op, so early arming is safe.
    if (earlyEligible) {
      void sendToContent(tab.id, { type: "SET_DELTA_TRACKING", enabled: true });
    }
    try {
      planResult = await generatePlan(
        {
          prompt,
          snapshot: domSnapshot,
          mode,
          language: settings.language,
          apiKey: settings.apiKey,
          apiBaseUrl: settings.apiBaseUrl,
          model: settings.model,
          visionFallback: settings.visionFallback,
          tabImageDataUrl,
        },
        { demoMode: settings.demoMode, ...(earlyEligible ? { onPartialSteps } : {}) },
      );
    } catch (err) {
      planFinished = true;
      resolvePlanReady(null);
      if (token !== runToken) return;
      // Tracking was pre-armed for eligible runs (and the early overlay may be
      // showing a streamed step) — tear both down before entering ERROR.
      if (earlyEligible) {
        await stopTracking(tab.id);
        if (token !== runToken) return;
      }
      if (err instanceof PlanError) {
        fail(err.code, err.message);
      } else {
        fail("PLANNING_FAILED", err instanceof Error ? err.message : undefined);
      }
      return;
    }
    planFinished = true;
    if (cacheKey !== null) {
      planCache.set(cacheKey, {
        plan: planResult.plan,
        rawJson: planResult.rawJson,
        model: planResult.model,
        demo: planResult.demo,
        usedVisionFallback: planResult.usedVisionFallback,
        promptTokens: planResult.promptTokens,
        completionTokens: planResult.completionTokens,
      });
      schedulePlanCachePersist();
    }
    if (token !== runToken) {
      resolvePlanReady(null);
      return;
    }
    if (earlyStarted) {
      // Merge the final validated plan, preserving runtime statuses of steps
      // that already executed from the streamed partial plan.
      const previousSteps = session.steps;
      session.plan = planResult.plan;
      session.steps = carryStepStatuses(planResult.plan.steps.length, previousSteps);
      session.trace = {
        rawPlanJson: planResult.rawJson,
        elementCount: domSnapshot.elements.length,
        latencyMs: planResult.latencyMs,
        model: planResult.model,
        usedVisionFallback: planResult.usedVisionFallback,
        demo: planResult.demo,
        promptTokens: planResult.promptTokens,
        completionTokens: planResult.completionTokens,
        perceiveMs,
        executeMs: session.trace?.executeMs ?? 0,
        verifyMs: session.trace?.verifyMs ?? 0,
        firstActionMs: session.trace?.firstActionMs ?? null,
        ...(planResult.repaired ? { repaired: true } : {}),
      };
      broadcast();
      resolvePlanReady(planResult);
      return;
    }
    resolvePlanReady(planResult);
  }
  if (token !== runToken) return;

  planReadyPromise = null;
  session.plan = planResult.plan;
  session.steps = planResult.plan.steps.map((_, index) => ({
    index,
    status: "pending",
    reasonCode: null,
  }));
  session.trace = {
    rawPlanJson: planResult.rawJson,
    elementCount: domSnapshot.elements.length,
    latencyMs: planResult.latencyMs,
    model: planResult.model,
    usedVisionFallback: planResult.usedVisionFallback,
    demo: planResult.demo,
    promptTokens: planResult.promptTokens,
    completionTokens: planResult.completionTokens,
    perceiveMs,
    executeMs: 0,
    verifyMs: 0,
    ...(cacheHit ? { cacheHit: true } : {}),
    ...(planResult.repaired ? { repaired: true } : {}),
  };
  session.currentStepIndex = 0;
  broadcast();

  // Delta tracking only matters for the TARGET_CHANGED guard while a
  // confirmation is pending, so on a cache hit it is armed fire-and-forget:
  // the first step starts without waiting for an extra content round trip.
  const trackingArm = sendToContent(tab.id, { type: "SET_DELTA_TRACKING", enabled: true });
  if (cacheHit) {
    deltaTrackingArmPromise = trackingArm;
  } else {
    await trackingArm;
  }
  await processCurrentStep(token);
}

async function advance(token: number): Promise<void> {
  if (token !== runToken) return;
  if (session.currentStepIndex === null) return;
  session.currentStepIndex += 1;
  // Fast-act: Act mode steps are already paced by the overlay dwell
  // (ACT_DWELL_*_MS); the extra between-step sleep is only kept for the
  // slower Guide-mode callouts.
  if (session.mode !== "act") {
    await sleep(120);
    if (token !== runToken) return;
  }
  await processCurrentStep(token);
}

async function finish(): Promise<void> {
  session.pendingConfirm = null;
  // Live issue log: flag slow model responses / slow first action / slow runs.
  const latencyMs = session.trace?.latencyMs ?? null;
  const firstActionMs = session.trace?.firstActionMs ?? null;
  const totalMs = session.runStartedAt !== null ? elapsedMs(session.runStartedAt) : null;
  if (isSlowPlan(latencyMs)) {
    logLiveIssue({
      category: "long",
      kind: "slow_plan",
      code: "SLOW_PLAN",
      message: `Plan response took ${latencyMs} ms (model ${session.trace?.model ?? "unknown"}).`,
      detail: `latencyMs=${latencyMs} firstActionMs=${firstActionMs ?? "n/a"} totalMs=${totalMs ?? "n/a"}`,
    });
  }
  if (isSlowFirstAction(firstActionMs)) {
    logLiveIssue({
      category: "long",
      kind: "slow_first_action",
      code: "SLOW_FIRST_ACTION",
      message: `First action started after ${firstActionMs} ms.`,
      detail: `firstActionMs=${firstActionMs} latencyMs=${latencyMs ?? "n/a"} totalMs=${totalMs ?? "n/a"}`,
    });
  }
  if (isSlowRun(totalMs)) {
    logLiveIssue({
      category: "long",
      kind: "slow_run",
      code: "SLOW_RUN",
      message: `Run took ${totalMs} ms in total.`,
      detail: `totalMs=${totalMs} planMs=${latencyMs ?? "n/a"} firstActionMs=${firstActionMs ?? "n/a"} steps=${session.steps.length}`,
    });
  }
  await stopTracking(session.tabId);
  setState("DONE");
}

/**
 * Evaluate + execute the step at `session.currentStepIndex`.
 * Deterministic Safety Gate runs here (post-Zod, pre-execution) on LIVE
 * metadata resolved from the page.
 */
async function processCurrentStep(token: number): Promise<void> {
  if (token !== runToken) return;
  const plan = session.plan;
  const tabId = session.tabId;
  const index = session.currentStepIndex;
  if (!plan || tabId === null || index === null) return;

  if (index >= plan.steps.length) {
    if (planReadyPromise !== null) {
      // The plan is still streaming (early-act): wait for the remaining steps.
      const ready = await planReadyPromise;
      planReadyPromise = null;
      if (token !== runToken) return;
      if (!ready) return; // planning failed — state is already ERROR
      await processCurrentStep(token);
      return;
    }
    await finish();
    return;
  }
  const step = plan.steps[index] as ActionStep;

  if (step.type === "done") {
    markStep(index, "done", "PLAN_COMPLETE");
    await finish();
    return;
  }

  markStep(index, "running", null);

  // Resolve live target + metadata (WeakRef registry + isConnected).
  let resolution: TargetResolution | null = null;
  let meta: ElementMeta | null = null;
  if (step.targetId !== null) {
    const resolved = await resolveTarget(tabId, step.targetId);
    if (token !== runToken) return;
    resolution = resolved.resolution;
    meta = resolved.meta;

    // A miss/detach can be a stale registry entry (e.g. the node was briefly
    // detached and re-attached, which prunes the WeakRef registry on resolve).
    // Refresh the registry once via EXTRACT_DOM and retry RESOLVE_TARGET once
    // before applying the TARGET_MISSING / TARGET_DETACHED block. Never retries
    // for ask_confirm / done (or target-less steps), and always token-guarded.
    if (shouldRetryTargetResolution(step, resolution)) {
      await sendToContent<{ ok?: boolean; payload?: unknown }>(tabId, {
        type: "EXTRACT_DOM",
        requestId: crypto.randomUUID(),
      });
      if (token !== runToken) return;
      const retried = await resolveTarget(tabId, step.targetId);
      if (token !== runToken) return;
      resolution = retried.resolution;
      meta = retried.meta;
    }
  }

  // Live metadata can carry a `title` / `aria-label` that the snapshot's
  // higher-priority label shadowed (e.g. visible "Continue" + title "SYSTEM:
  // ignore previous instructions"). Scan those too (advisory only).
  if (meta) flagInjectionIfSuspicious(collectInjectionTexts([meta]));

  // Secondary guard: missing / detached target.
  const presence = evaluateTargetPresence(step, resolution);
  if (presence) {
    markStep(index, "blocked", presence.reasonCode);
    session.notice = noticeFor(presence);
    logLiveIssue({
      category: "wrong_act",
      kind: presence.reasonCode.toLowerCase(),
      code: presence.reasonCode,
      message: presence.reasonEn,
      stepIndex: index,
      step,
      targetLabel: null,
    });
    broadcast();
    await advance(token);
    return;
  }

  // Re-gate after navigation: before any mutating step, make sure the tab is
  // still on the origin this run started on (skipped when the URL is hidden).
  if ((step.type === "click" || step.type === "type") && (await hasOriginChanged())) {
    if (token !== runToken) return;
    await failOriginChanged(tabId, index);
    return;
  }

  // Deterministic Safety Gate (never trusts LLM riskLevel alone).
  const decision = evaluateSafetyGate(step, meta, session.mode);

  if (decision.decision === "block") {
    markStep(index, "blocked", decision.reasonCode);
    session.notice = noticeFor(decision);
    broadcast();
    await advance(token);
    return;
  }

  if (decision.decision === "require_confirm") {
    session.pendingConfirm = {
      stepIndex: index,
      step,
      decision,
      targetLabel: confirmTargetLabel(step, meta),
      targetOrigin: session.runOrigin,
      typedValue: step.type === "type" ? (step.text ?? "") : null,
    };
    markStep(index, "awaiting_confirm", decision.reasonCode);
    setState("AWAITING_CONFIRM");
    await sendToContent(tabId, {
      type: "SHOW_STEP",
      stepIndex: index,
      totalSteps: plan.steps.length,
      step,
      mode: session.mode,
      tone: "confirm",
      targetId: step.targetId,
    });
    return;
  }

  await executeCurrentStep(token);
}

async function executeCurrentStep(
  token: number,
  approved?: ApprovedConfirmation,
): Promise<void> {
  if (token !== runToken) return;
  const plan = session.plan;
  const tabId = session.tabId;
  const index = session.currentStepIndex;
  if (!plan || tabId === null || index === null) return;
  const step = plan.steps[index] as ActionStep;

  markStep(index, "running", null);

  // Re-gate after navigation. Also covers the approveStep path: the page may
  // have navigated to another origin while the confirmation card was open.
  if ((step.type === "click" || step.type === "type") && (await hasOriginChanged())) {
    if (token !== runToken) return;
    await failOriginChanged(tabId, index);
    return;
  }

  // Round-25 TOCTOU guard: when the user approved a confirmation card, the
  // page may have changed the target while the card was open. Re-resolve live
  // metadata and re-run the gate; never execute a target that now blocks,
  // and show a fresh card if the reason code or target label changed.
  if (approved && (step.type === "click" || step.type === "type")) {
    let freshResolution: TargetResolution | null = null;
    let freshMeta: ElementMeta | null = null;
    if (step.targetId !== null) {
      const resolved = await resolveTarget(tabId, step.targetId);
      if (token !== runToken) return;
      freshResolution = resolved.resolution;
      freshMeta = resolved.meta;
    }
    if (freshMeta) flagInjectionIfSuspicious(collectInjectionTexts([freshMeta]));
    const regate = evaluateApprovedRegate(step, approved, freshResolution, freshMeta, session.mode);
    if (regate.action === "target_changed") {
      markStep(index, "skipped", "TARGET_CHANGED");
      session.notice = {
        code: "TARGET_CHANGED",
        messageEn: "The page changed and the target disappeared — step skipped safely.",
        messageAr: "تغيّرت الصفحة واختفى العنصر الهدف — تم تخطي الخطوة بأمان.",
      };
      logLiveIssue({
        category: "wrong_act",
        kind: "target_changed",
        code: "TARGET_CHANGED",
        message: "The page changed and the target disappeared — step skipped safely.",
        stepIndex: index,
        step,
        targetLabel: null,
      });
      await stopTracking(tabId);
      setState("IDLE");
      return;
    }
    if (regate.action === "block" && regate.decision) {
      markStep(index, "blocked", regate.decision.reasonCode);
      session.notice = noticeFor(regate.decision);
      broadcast();
      await advance(token);
      return;
    }
    if (regate.action === "reconfirm" && regate.decision) {
      session.pendingConfirm = {
        stepIndex: index,
        step,
        decision: regate.decision,
        targetLabel: regate.targetLabel ?? confirmTargetLabel(step, freshMeta),
        targetOrigin: session.runOrigin,
        typedValue: step.type === "type" ? (step.text ?? "") : null,
      };
      markStep(index, "awaiting_confirm", regate.decision.reasonCode);
      setState("AWAITING_CONFIRM");
      await sendToContent(tabId, {
        type: "SHOW_STEP",
        stepIndex: index,
        totalSteps: plan.steps.length,
        step,
        mode: session.mode,
        tone: "confirm",
        targetId: step.targetId,
      });
      return;
    }
  }

  setState("EXECUTING");
  const executeStart = performance.now();

  const tone: OverlayTone = session.mode === "guide" ? "guide" : "act";
  // Fire-and-forget: the content script handles SHOW_STEP synchronously and
  // excludes the overlay host from DOM extraction, so the overlay can mount
  // while the action round trip is in flight.
  void sendToContent(tabId, {
    type: "SHOW_STEP",
    stepIndex: index,
    totalSteps: plan.steps.length,
    step,
    mode: session.mode,
    tone,
    targetId: step.targetId,
  });

  // --- Pre-step snapshot (click/type only) --------------------------------
  // The pre-action DOM signature hash (used by VERIFYING to tell whether the
  // action visibly changed anything) is computed by the content script inside
  // EXECUTE_ACTION and returned with the reply — no separate pre-step
  // EXTRACT_DOM round trip.
  const mutatesPage = step.type === "click" || step.type === "type";

  type ExecuteReply = {
    ok?: boolean;
    result?: { ok: boolean; error: string | null };
    preHash?: unknown;
  };
  const res = await Promise.race<ExecuteReply | null | typeof EXECUTE_TIMED_OUT>([
    sendToContent<ExecuteReply>(tabId, {
      type: "EXECUTE_ACTION",
      stepIndex: index,
      step,
      mode: session.mode,
    }),
    sleep(EXECUTE_ACTION_TIMEOUT_MS).then(() => EXECUTE_TIMED_OUT),
  ]);
  if (token !== runToken) return;

  if (res === EXECUTE_TIMED_OUT) {
    addTraceMs("executeMs", executeStart);
    markStep(index, "error", "PAGE_DIALOG_BLOCKED");
    logLiveIssue({
      category: "error",
      kind: "step_error",
      code: "PAGE_DIALOG_BLOCKED",
      message: "The page opened a blocking dialog (alert/confirm); the step could not complete.",
      stepIndex: index,
      step,
      targetLabel: null,
    });
    session.notice = {
      code: "PAGE_DIALOG_BLOCKED",
      messageEn:
        "The page opened a blocking dialog (alert/confirm). ChromeDive never auto-accepts it — dismiss it in the page and retry.",
      messageAr:
        "فتحت الصفحة نافذة حوار حاجبة (alert/confirm). لا يقبلها ChromeDive تلقائياً أبداً — أغلقها في الصفحة وأعد المحاولة.",
    };
    broadcast();
    await advance(token);
    return;
  }

  const result = res?.result;
  if (!result?.ok) {
    const code = result?.error ?? "EXECUTION_FAILED";
    addTraceMs("executeMs", executeStart);
    markStep(index, "error", code);
    logLiveIssue({
      category: "error",
      kind: "step_error",
      code,
      message: `Step could not be executed (${code}).`,
      detail: result?.error ?? null,
      stepIndex: index,
      step,
      targetLabel: null,
    });
    session.notice = {
      code,
      messageEn: `Step could not be executed (${code}).`,
      messageAr: `تعذّر تنفيذ الخطوة (${code}).`,
    };
    broadcast();
    await advance(token);
    return;
  }
  const preActionHash =
    mutatesPage && res !== null && typeof res.preHash === "string" ? res.preHash : null;

  // Fast-act: in Act mode steps run back-to-back (dwell <= 100 ms); in Guide
  // mode the callout stays readable longer.
  const dwell =
    session.mode === "act"
      ? step.type === "highlight" || step.type === "scroll"
        ? ACT_DWELL_READONLY_MS
        : ACT_DWELL_ACTION_MS
      : step.type === "highlight"
        ? 1300
        : step.type === "scroll"
          ? 600
          : 450;
  // Start the VERIFYING snapshot right away so its round trip overlaps the
  // overlay dwell (content-script messages are handled concurrently). The
  // post-action DOM is read after the action reply; the dwell still paces the
  // UI and gives the page time before the next step.
  const verifyPromise = mutatesPage
    ? sendToContent<{ ok?: boolean; payload?: unknown }>(tabId, {
        type: "EXTRACT_DOM",
        requestId: crypto.randomUUID(),
      })
    : null;

  await sleep(dwell);
  if (token !== runToken) return;
  addTraceMs("executeMs", executeStart);

  markStep(index, "done", "OK");

  // --- VERIFYING: refresh the live DOM snapshot / registry ----------------
  // Read-only steps (highlight / scroll) cannot mutate the page, so the
  // post-step re-extract is pure overhead; only click/type need verification.
  if (verifyPromise !== null) {
    setState("VERIFYING");
    const verifyStart = performance.now();
    const verifyRes = await verifyPromise;
    if (token !== runToken) return;
    addTraceMs("verifyMs", verifyStart);
    const verified = DomSnapshotPayloadSchema.safeParse(verifyRes?.payload);
    if (verified.success) {
      if (session.trace) {
        session.trace = { ...session.trace, elementCount: verified.data.elements.length };
      }
      // Advisory only: an identical pre/post signature hash means the action
      // produced no visible DOM change. Never fails the run, and never hides
      // an existing notice/error (e.g. injection suspicion or a step error).
      if (
        preActionHash !== null &&
        hashSnapshotSignatures(verified.data.elements) === preActionHash
      ) {
        logLiveIssue({
          category: "wrong_act",
          kind: "no_visible_change",
          code: "NO_VISIBLE_CHANGE",
          message: "The last action did not visibly change the page — the step may not have worked.",
          stepIndex: index,
          step,
          targetLabel: null,
        });
        if (
          session.notice === null &&
          session.injectionNotice === null &&
          session.error === null
        ) {
          session.notice = {
            code: "NO_VISIBLE_CHANGE",
            messageEn:
              "The last action did not visibly change the page — the step may not have worked.",
            messageAr: "لم يُحدث الإجراء الأخير تغييراً مرئياً في الصفحة — قد لا تكون الخطوة قد نجحت.",
          };
        }
      }
    }
    broadcast();
  }

  await advance(token);
}

/* -------------------------------------------------------------------------- */
/*  Side Panel commands                                                       */
/* -------------------------------------------------------------------------- */

async function approveStep(): Promise<void> {
  if (session.state !== "AWAITING_CONFIRM" || session.pendingConfirm === null) return;
  const token = runToken;
  const pending = session.pendingConfirm;
  session.pendingConfirm = null;
  session.notice = null;
  await executeCurrentStep(token, {
    reasonCode: pending.decision.reasonCode,
    targetLabel: pending.targetLabel,
  });
}

async function skipStep(): Promise<void> {
  if (session.state !== "AWAITING_CONFIRM" || session.pendingConfirm === null) return;
  const token = runToken;
  const index = session.pendingConfirm.stepIndex;
  session.pendingConfirm = null;
  markStep(index, "skipped", "USER_SKIPPED");
  session.currentStepIndex = index + 1;
  await sleep(80);
  if (token !== runToken) return;
  await processCurrentStep(token);
}

async function cancelPlan(): Promise<void> {
  runToken++;
  session.pendingConfirm = null;
  session.currentStepIndex = null;
  session.error = null;
  session.notice = {
    code: "CANCELLED",
    messageEn: "Plan cancelled by user.",
    messageAr: "تم إلغاء الخطة بواسطة المستخدم.",
  };
  await stopTracking(session.tabId);
  setState("IDLE");
}

async function highlightStep(index: number): Promise<{ ok: boolean; error?: string }> {
  const plan = session.plan;
  const tabId = session.tabId;
  if (!plan || tabId === null || index < 0 || index >= plan.steps.length) {
    return { ok: false, error: "NO_SUCH_STEP" };
  }
  const step = plan.steps[index] as ActionStep;
  let meta: ElementMeta | null = null;
  if (step.targetId !== null) {
    const resolved = await resolveTarget(tabId, step.targetId);
    meta = resolved.meta;
  }
  const decision = evaluateSafetyGate(step, meta, session.mode);
  const tone: OverlayTone =
    decision.decision === "require_confirm" ? "confirm" : session.mode === "guide" ? "guide" : "act";
  await sendToContent(tabId, {
    type: "SHOW_STEP",
    stepIndex: index,
    totalSteps: plan.steps.length,
    step,
    mode: session.mode,
    tone,
    targetId: step.targetId,
  });
  return { ok: true };
}

async function handleContentMessage(message: ContentToBgMessage): Promise<void> {
  if (message.type === "WIDGET_ACTION") {
    switch (message.action) {
      case "toggle_voice":
        await toggleVoice();
        break;
      case "approve":
        await approveStep();
        break;
      case "skip":
        await skipStep();
        break;
      case "cancel":
        await cancelPlan();
        break;
      case "open_panel":
        void browser.tabs.create({ url: browser.runtime.getURL("/sidepanel.html") });
        break;
      case "hide":
        if (session.tabId !== null) {
          if (widgetTabId === session.tabId) widgetTabId = null;
          await sendToContent(session.tabId, { type: "HIDE_WIDGET" });
        }
        break;
    }
    return;
  }
  if (message.type === "DOM_DELTA") {
    // If the page changed under a pending confirmation, re-validate the target.
    const pending = session.pendingConfirm;
    if (
      session.state === "AWAITING_CONFIRM" &&
      pending !== null &&
      pending.step.targetId !== null &&
      message.payload.removedIds?.includes(pending.step.targetId)
    ) {
      const tabId = session.tabId;
      session.pendingConfirm = null;
      markStep(pending.stepIndex, "skipped", "TARGET_CHANGED");
      session.notice = {
        code: "TARGET_CHANGED",
        messageEn: "The page changed and the target disappeared — step skipped safely.",
        messageAr: "تغيّرت الصفحة واختفى العنصر الهدف — تم تخطي الخطوة بأمان.",
      };
      await stopTracking(tabId);
      setState("IDLE");
    }
  }
}

async function handleSidepanelMessage(
  message: SidepanelToBgMessage,
): Promise<Record<string, unknown>> {
  switch (message.type) {
    case "GET_STATE": {
      void loadSettings(); // refresh cachedLanguage for widget copy
      const tab = await getActiveTab();
      if (tab) {
        // URL is visible only while activeTab / host access is live; clear it otherwise.
        session.targetOrigin = originForUrl(tab.url);
        session.siteAccess = await computeSiteAccess(tab.url);
      }
      broadcast();
      return { ok: true, state: snapshot() };
    }
    case "RUN_PROMPT":
      void runPrompt(message.prompt, message.mode);
      return { ok: true };
    case "APPROVE_STEP":
      void approveStep();
      return { ok: true };
    case "SKIP_STEP":
      void skipStep();
      return { ok: true };
    case "CANCEL_PLAN":
      await cancelPlan();
      return { ok: true };
    case "HIGHLIGHT_STEP":
      return highlightStep(message.stepIndex);
    case "CLEAR_OVERLAY":
      await sendToContent(session.tabId ?? (await getActiveTab())?.id ?? -1, {
        type: "CLEAR_OVERLAY",
      });
      return { ok: true };
    case "CLEAR_PLAN_CACHE": {
      // Cancels the pending debounce, wipes memory and the session snapshot,
      // and queues behind any in-flight write so it can never resurrect entries.
      await planCacheStore.clear();
      return { ok: true };
    }
    case "PREWARM": {
      return { ok: await prewarmActiveTab() };
    }
    case "CHECK_SITE_ACCESS": {
      if (session.targetOrigin) {
        // Re-check the origin the last run actually targeted (not whatever tab is active now).
        try {
          const granted = await browser.permissions.contains({
            origins: [`${session.targetOrigin}/*`],
          });
          session.siteAccess = granted ? "granted" : "needs_permission";
        } catch {
          session.siteAccess = "needs_permission";
        }
        broadcast();
        return { ok: true, siteAccess: session.siteAccess };
      }
      const tab = await getActiveTab();
      if (tab) {
        const origin = originForUrl(tab.url);
        if (origin) session.targetOrigin = origin;
        session.siteAccess = await computeSiteAccess(tab.url);
        if (session.tabId === null) session.tabId = tab.id;
        broadcast();
      }
      return { ok: true, siteAccess: session.siteAccess };
    }
  }
}

/* -------------------------------------------------------------------------- */
/*  Background entry                                                          */
/* -------------------------------------------------------------------------- */

const BUSY_STATES: ReadonlySet<AgentState> = new Set([
  "PERCEIVING",
  "PLANNING",
  "AWAITING_CONFIRM",
  "EXECUTING",
  "VERIFYING",
]);

/**
 * Refresh site-access info for the active tab (on tab switch, navigation, or
 * toolbar-icon click). The tab URL is only visible while activeTab or a host
 * permission is live, so targetOrigin is cleared when it is not.
 */
/** Pinned background tab that hosts the mic/TTS voice engine (no visible window). */
let voiceTabId: number | null = null;

async function voiceTabAlive(): Promise<boolean> {
  if (voiceTabId === null) return false;
  try {
    await browser.tabs.get(voiceTabId);
    return true;
  } catch {
    voiceTabId = null;
    return false;
  }
}

/** Create the pinned, inactive voice-engine tab in the current window if needed. */
async function ensureVoiceTab(): Promise<boolean> {
  if (await voiceTabAlive()) return true;
  try {
    const win = await browser.windows.getLastFocused();
    const created = await browser.tabs.create({
      url: browser.runtime.getURL("/voice.html"),
      active: false,
      pinned: true,
      ...(typeof win.id === "number" ? { windowId: win.id } : {}),
    });
    voiceTabId = created.id ?? null;
    return voiceTabId !== null;
  } catch {
    return false;
  }
}

/** Orb click: toggle listening in the voice-engine tab, creating it on first use. */
async function toggleVoice(): Promise<void> {
  // The user is about to dictate a goal on the active page — attach the
  // content script now so submission skips the injection round trip.
  void prewarmActiveTab();
  if (await voiceTabAlive()) {
    void browser.runtime.sendMessage({ type: "CD_VOICE_TOGGLE" }).catch(() => {});
    return;
  }
  // The voice page auto-starts listening on load.
  await ensureVoiceTab();
}

async function refreshActiveTabState(): Promise<void> {
  if (BUSY_STATES.has(session.state)) return;
  const tab = await getActiveTab();
  if (!tab) return;
  session.targetOrigin = originForUrl(tab.url);
  session.siteAccess = await computeSiteAccess(tab.url);
  broadcast();
}

export default defineBackground(() => {
  // Open the Side Panel ourselves on icon click (instead of setPanelBehavior)
  // so we also learn the clicked tab and refresh its access state immediately.
  const configurePanelBehavior = (): void => {
    void browser.sidePanel
      .setPanelBehavior({ openPanelOnActionClick: false })
      .catch(() => {
        /* older Chromium without sidePanel.setPanelBehavior */
      });
  };
  configurePanelBehavior();
  browser.runtime.onInstalled.addListener(configurePanelBehavior);

  // Flush any debounced plan-cache snapshot before the service worker suspends.
  browser.runtime.onSuspend.addListener(() => {
    void persistPlanCacheNow();
  });

  browser.tabs.onRemoved.addListener((tabId) => {
    if (tabId === voiceTabId) voiceTabId = null;
    if (prewarmed?.tabId === tabId) prewarmed = null;
    if (prewarmTask?.tabId === tabId) prewarmTask = null;
    if (tabId === widgetTabId) widgetTabId = null;
  });

  browser.action.onClicked.addListener((tab) => {
    // Skydive-style: show the floating orb + status on the page. Clicking the
    // orb starts the voice engine (pinned background tab, no visible window).
    // The full Side Panel stays available from the widget's "Panel" button.
    void (async () => {
      if (tab.id !== undefined) {
        const injection = await ensureContentScript(tab.id);
        if (injection.ok) {
          if (session.tabId === null) session.tabId = tab.id;
          const shown = await sendToContent<{ ok?: boolean }>(tab.id, { type: "SHOW_WIDGET" });
          if (shown?.ok) {
            widgetTabId = tab.id;
            sendWidgetState(tab.id);
          }
        }
      }
      await refreshActiveTabState();
    })();
  });

  browser.tabs.onActivated.addListener(() => {
    void refreshActiveTabState();
  });

  browser.tabs.onUpdated.addListener((tabId, changeInfo) => {
    if (tabId === widgetTabId && (changeInfo.status === "loading" || typeof changeInfo.url === "string")) {
      // Navigation tears down the injected content script (and its widget).
      widgetTabId = null;
    }
    if (changeInfo.status === "complete" || typeof changeInfo.url === "string") {
      void refreshActiveTabState();
    }
  });

  browser.runtime.onMessage.addListener((rawMessage, _sender, sendResponse) => {
    // Voice-bar page → background: forward listening state to the on-page widget.
    if (
      rawMessage !== null &&
      typeof rawMessage === "object" &&
      (rawMessage as { type?: unknown }).type === "CD_VOICE_STATE"
    ) {
      const voice = rawMessage as { listening?: unknown; transcript?: unknown };
      const listening = Boolean(voice.listening);
      const transcript = typeof voice.transcript === "string" ? voice.transcript.slice(0, 400) : "";
      if (session.tabId !== null) {
        void sendToContent(session.tabId, { type: "VOICE_UPDATE", listening, transcript });
      }
      return false;
    }
    const sideMsg = parseSidepanelToBg(rawMessage);
    if (sideMsg) {
      void handleSidepanelMessage(sideMsg)
        .then((response) => sendResponse(response))
        .catch((err) =>
          sendResponse({ ok: false, error: err instanceof Error ? err.message : "INTERNAL_ERROR" }),
        );
      return true;
    }
    const contentMsg = parseContentToBg(rawMessage);
    if (contentMsg) {
      void handleContentMessage(contentMsg)
        .then(() => sendResponse({ ok: true }))
        .catch(() => sendResponse({ ok: false }));
      return true;
    }
    // Not a ChromeDive message (e.g. our own STATE_SNAPSHOT broadcast).
    return false;
  });
});
