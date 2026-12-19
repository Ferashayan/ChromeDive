import type { ActionStep, AgentMode, OverlayTone } from "./schema";
import { isSensitiveField, type TargetResolution } from "./safetyGate";

/**
 * Deterministic DOM action executor (content script side).
 *
 * The LLM never produces code, selectors, or coordinates — it only names a
 * step type + an element id from the live registry. This module performs the
 * actual DOM work, with hard guards that mirror the Safety Gate:
 *
 *  - In `guide` mode, `click` and `type` are REFUSED unconditionally.
 *  - Password / credit-card fields are never typed into.
 *
 * NOTE on `event.isTrusted`: programmatic clicks performed by an extension
 * content script (`el.click()`) dispatch synthetic events with
 * `isTrusted === false`. Most sites accept them, but some anti-bot or
 * security-critical widgets may ignore untrusted clicks. This is an explicit
 * MV3 platform limitation — ChromeDive never uses `chrome.debugger`/CDP to
 * forge trusted input.
 */

export interface OverlayShowPayload {
  stepIndex: number;
  totalSteps: number;
  step: ActionStep;
  tone: OverlayTone;
  targetId: number | null;
}

export interface OverlayApi {
  showStep(payload: OverlayShowPayload): void;
  clear(): void;
}

export interface ExecuteContext {
  mode: AgentMode;
  stepIndex: number;
  totalSteps: number;
  overlay: OverlayApi | null;
}

/**
 * Closed set of structured execution error codes. Every failure returned by
 * the executor carries one of these (never a free-form string), so callers,
 * the eval harness and the UI can classify failures reliably.
 */
export const EXECUTION_ERROR_CODES = [
  "TARGET_MISSING",
  "TARGET_DETACHED",
  "TARGET_DISABLED",
  "FIELD_READONLY",
  "ELEMENT_COVERED",
  "OPTION_NOT_FOUND",
  "INVALID_VALUE",
  "SENSITIVE_FIELD_BLOCKED",
  "GUIDE_MODE_LOCK",
  "PAGE_DIALOG_BLOCKED",
  "CLICK_FAILED",
  "TYPE_FAILED",
  "UNSUPPORTED_FIELD",
] as const;

export type ExecutionErrorCode = (typeof EXECUTION_ERROR_CODES)[number];

export interface ExecuteResult {
  ok: boolean;
  error: ExecutionErrorCode | null;
}

/** Fallback settle delay when rAF / rect sampling is unavailable (tuned to 200 ms in exp/1). */
const CLICK_SETTLE_MS = 120;
/**
 * Upper bound for a single click/type mutation. A page `alert()`/`confirm()`
 * opened by the click handler blocks the renderer and never returns; rather
 * than hang the plan in EXECUTING we report PAGE_DIALOG_BLOCKED. Dialogs are
 * NEVER auto-accepted (no `window.alert`/`confirm` overrides, no dialog
 * listener that dismisses them) — the user dismisses the dialog themselves.
 */
export const ACTION_TIMEOUT_MS = 2000;
export const PAGE_DIALOG_BLOCKED: ExecutionErrorCode = "PAGE_DIALOG_BLOCKED";
/** Hard cap on waiting for the target rect to stop moving after a scroll. */
const STABILITY_CAP_MS = 300;
/** Consecutive stable frame comparisons required before acting. */
const STABLE_FRAMES_REQUIRED = 2;
/**
 * After an instant (synchronous) scroll the position is already final, so a
 * single stable animation frame suffices (it still lets scroll-driven
 * handlers run; if the rect moved, the loop keeps waiting).
 */
const INSTANT_STABLE_FRAMES_REQUIRED = 1;
/** Sub-pixel / rounding tolerance when comparing two rect snapshots. */
const RECT_STABILITY_EPSILON_PX = 1;

function delay(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** Race a mutating action against a short timeout -> structured error. */
async function withActionTimeout(
  run: () => Promise<ExecuteResult>,
  timeoutMs: number = ACTION_TIMEOUT_MS,
): Promise<ExecuteResult> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<ExecuteResult>((resolve) => {
    timer = setTimeout(() => resolve({ ok: false, error: PAGE_DIALOG_BLOCKED }), timeoutMs);
  });
  try {
    return await Promise.race([run(), timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export interface RectSnapshot {
  left: number;
  top: number;
  width: number;
  height: number;
}

/**
 * True when two rect snapshots are equal within `epsilonPx` on every axis.
 * Used to detect that a scroll (smooth or instant) has settled.
 */
export function isRectStable(
  prev: RectSnapshot | null | undefined,
  next: RectSnapshot | null | undefined,
  epsilonPx: number = RECT_STABILITY_EPSILON_PX,
): boolean {
  if (!prev || !next) return false;
  const tol = Math.max(0, epsilonPx);
  return (
    Math.abs(prev.left - next.left) <= tol &&
    Math.abs(prev.top - next.top) <= tol &&
    Math.abs(prev.width - next.width) <= tol &&
    Math.abs(prev.height - next.height) <= tol
  );
}

/** Respect `prefers-reduced-motion`: instant scroll when reduced motion is requested. */
export function scrollBehaviorFor(reducedMotion: boolean): ScrollBehavior {
  return reducedMotion ? "auto" : "smooth";
}

/** Pointer/mouse event order for widgets that listen to pointerdown/mousedown. */
export interface PointerSequenceEntry {
  readonly type: "pointerdown" | "mousedown" | "pointerup" | "mouseup" | "click";
  readonly pointer: boolean;
  readonly buttons: 0 | 1;
  /** UI Events `detail`: 1 on MouseEvents (single click), 0 on PointerEvents. */
  readonly detail: 0 | 1;
}

export const POINTER_SEQUENCE: readonly PointerSequenceEntry[] = [
  { type: "pointerdown", pointer: true, buttons: 1, detail: 0 },
  { type: "mousedown", pointer: false, buttons: 1, detail: 1 },
  { type: "pointerup", pointer: true, buttons: 0, detail: 0 },
  { type: "mouseup", pointer: false, buttons: 0, detail: 1 },
  { type: "click", pointer: false, buttons: 0, detail: 1 },
];

/** Fully-resolved event init for one step of the synthetic pointer sequence. */
export interface PointerSequenceInit {
  readonly type: PointerSequenceEntry["type"];
  readonly pointer: boolean;
  readonly bubbles: true;
  readonly cancelable: true;
  readonly composed: true;
  readonly button: 0;
  readonly buttons: 0 | 1;
  readonly detail: 0 | 1;
  readonly clientX: number;
  readonly clientY: number;
  readonly pointerId?: 1;
  readonly isPrimary?: true;
  readonly pointerType?: "mouse";
}

/**
 * Pure builder for the synthetic pointer sequence at a viewport coordinate.
 * PointerEvents keep their pointer-specific fields; MouseEvents carry
 * `detail: 1` so widgets that branch on click count (e.g. dblclick tracking,
 * dropdowns, rich editors) treat it as a real single click.
 */
export function buildPointerSequence(at: {
  clientX: number;
  clientY: number;
}): PointerSequenceInit[] {
  return POINTER_SEQUENCE.map((entry) =>
    entry.pointer
      ? {
          type: entry.type,
          pointer: true,
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
          buttons: entry.buttons,
          detail: entry.detail,
          clientX: at.clientX,
          clientY: at.clientY,
          pointerId: 1,
          isPrimary: true,
          pointerType: "mouse",
        }
      : {
          type: entry.type,
          pointer: false,
          bubbles: true,
          cancelable: true,
          composed: true,
          button: 0,
          buttons: entry.buttons,
          detail: entry.detail,
          clientX: at.clientX,
          clientY: at.clientY,
        },
  );
}

export interface InteractionState {
  disabled: boolean;
  inert: boolean;
  ariaDisabled: boolean;
  readOnly: boolean;
}

/**
 * Pure pre-action guard: refuses disabled/inert/aria-disabled targets and
 * read-only fields before any pointer or typing mutation.
 */
export function guardInteractionState(state: InteractionState): ExecutionErrorCode | null {
  if (state.disabled || state.inert || state.ariaDisabled) return "TARGET_DISABLED";
  if (state.readOnly) return "FIELD_READONLY";
  return null;
}

/* -------------------------------------------------------------------------- */
/*  Pure guards (exported for unit tests)                                     */
/* -------------------------------------------------------------------------- */

/** Hard-lock guide mode: click / type are refused before any DOM work. */
export function guardMode(step: ActionStep, mode: AgentMode): ExecutionErrorCode | null {
  if (mode === "guide" && (step.type === "click" || step.type === "type")) {
    return "GUIDE_MODE_LOCK";
  }
  return null;
}

/** Password / payment fields are never typed into — defense in depth. */
export function guardSensitiveTyping(el: HTMLElement): ExecutionErrorCode | null {
  const tag = el.tagName.toLowerCase();
  if (tag !== "input" && tag !== "textarea") return null;
  const sensitive = isSensitiveField({
    tag,
    type: el.getAttribute("type") ?? undefined,
    autocomplete: el.getAttribute("autocomplete") ?? undefined,
    name: el.getAttribute("name") ?? undefined,
    id: el.id || undefined,
    placeholder: el.getAttribute("placeholder") ?? undefined,
  });
  return sensitive ? "SENSITIVE_FIELD_BLOCKED" : null;
}

/**
 * Input types whose value is parsed/validated/clamped by the browser, so a
 * native-setter write can silently fail to stick (e.g. "abc" into a number
 * input becomes "", an out-of-range date becomes "", a range value clamps).
 * For these we require `el.value === value` after setting or fail with
 * INVALID_VALUE instead of claiming success.
 */
export const STRICT_VALUE_INPUT_TYPES = ["number", "date", "time", "range"] as const;

export type StrictValueInputType = (typeof STRICT_VALUE_INPUT_TYPES)[number];

/** True for input types that must be validated against the DOM after setting. */
export function isStrictValueInputType(type: string): type is StrictValueInputType {
  const lower = type.toLowerCase();
  return (STRICT_VALUE_INPUT_TYPES as readonly string[]).includes(lower);
}

/**
 * Pure post-set validation for strict input types. Returns INVALID_VALUE when
 * the browser rejected or normalized the requested value (did not stick
 * verbatim); null when the value is acceptable (including all non-strict
 * types, whose existing text/email behavior is preserved).
 */
export function validateAppliedInputValue(
  inputType: string,
  expected: string,
  actual: string,
): ExecutionErrorCode | null {
  if (!isStrictValueInputType(inputType)) return null;
  return actual === expected ? null : "INVALID_VALUE";
}

/* -------------------------------------------------------------------------- */
/*  Target re-resolution retry (pure decision helper)                         */
/* -------------------------------------------------------------------------- */

/** Step types that must resolve a live target before acting. */
export const TARGET_RETRY_STEP_TYPES: ReadonlySet<ActionStep["type"]> = new Set([
  "highlight",
  "scroll",
  "click",
  "type",
]);

/**
 * True when a RESOLVE_TARGET miss/detach warrants one registry-refresh retry
 * (re-EXTRACT_DOM + re-RESOLVE_TARGET). Only steps that actually need a target
 * qualify — `ask_confirm` and `done` (and target-less steps) never retry.
 */
export function shouldRetryTargetResolution(
  step: ActionStep,
  resolution: TargetResolution | null,
): boolean {
  if (!TARGET_RETRY_STEP_TYPES.has(step.type)) return false;
  if (step.targetId === null) return false;
  if (resolution !== null && resolution.exists && resolution.connected) return false;
  return true;
}

/* -------------------------------------------------------------------------- */
/*  React / Next.js-safe controlled input setter                              */
/* -------------------------------------------------------------------------- */

function setNativeValue(
  el: HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement,
  value: string,
): boolean {
  const prototype =
    el instanceof HTMLTextAreaElement
      ? HTMLTextAreaElement.prototype
      : el instanceof HTMLSelectElement
        ? HTMLSelectElement.prototype
        : HTMLInputElement.prototype;
  const descriptor = Object.getOwnPropertyDescriptor(prototype, "value");
  if (!descriptor?.set) return false;
  descriptor.set.call(el, value);
  return true;
}

function dispatchBubblingEvents(el: HTMLElement, events: string[]): void {
  for (const name of events) {
    el.dispatchEvent(new Event(name, { bubbles: true }));
  }
}

/* -------------------------------------------------------------------------- */
/*  DOM helpers (scroll settle, guards, pointer sequence)                     */
/* -------------------------------------------------------------------------- */

function prefersReducedMotion(): boolean {
  try {
    return (
      typeof window !== "undefined" &&
      typeof window.matchMedia === "function" &&
      window.matchMedia("(prefers-reduced-motion: reduce)").matches
    );
  } catch {
    return false;
  }
}

let instantScrollSupport: boolean | null = null;
/**
 * Feature-detect `ScrollBehavior: "instant"` (synchronous scroll that also
 * ignores CSS `scroll-behavior: smooth`). Cached after the first probe.
 */
function supportsInstantScroll(): boolean {
  if (instantScrollSupport !== null) return instantScrollSupport;
  try {
    if (typeof document === "undefined") return false;
    const probe = document.createElement("div");
    probe.scrollIntoView({ behavior: "instant" });
    instantScrollSupport = true;
  } catch {
    instantScrollSupport = false;
  }
  return instantScrollSupport;
}

function scrollTargetIntoView(
  el: HTMLElement,
  block: ScrollLogicalPosition = "center",
  instant = false,
): void {
  el.scrollIntoView({
    // Fast-act: Act mode jumps synchronously ("instant", which also ignores
    // CSS scroll-behavior: smooth) so there is no smooth-scroll animation to
    // wait for; Guide mode keeps smooth scrolling unless reduced motion is
    // requested.
    behavior: instant
      ? supportsInstantScroll()
        ? "instant"
        : "auto"
      : scrollBehaviorFor(prefersReducedMotion()),
    block,
    inline: "nearest",
  });
}

function snapshotRect(el: Element): RectSnapshot {
  const rect = el.getBoundingClientRect();
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

/**
 * Wait until the element's bounding rect is unchanged across `framesRequired`
 * consecutive animation frames (capped at `capMs`). Falls back to the fixed
 * CLICK_SETTLE_MS delay when requestAnimationFrame is unavailable.
 */
function waitForRectStable(
  el: HTMLElement,
  capMs: number = STABILITY_CAP_MS,
  framesRequired: number = STABLE_FRAMES_REQUIRED,
): Promise<void> {
  if (typeof requestAnimationFrame !== "function" || typeof performance === "undefined") {
    return delay(CLICK_SETTLE_MS);
  }
  return new Promise<void>((resolve) => {
    let done = false;
    let prev: RectSnapshot = snapshotRect(el);
    let stableFrames = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;

    const finish = (): void => {
      if (done) return;
      done = true;
      if (timer !== null) clearTimeout(timer);
      resolve();
    };

    const startedAt = performance.now();
    timer = setTimeout(finish, capMs);

    const tick = (): void => {
      if (done) return;
      if (!el.isConnected) {
        finish();
        return;
      }
      const next = snapshotRect(el);
      stableFrames = isRectStable(prev, next) ? stableFrames + 1 : 0;
      prev = next;
      if (stableFrames >= framesRequired || performance.now() - startedAt >= capMs) {
        finish();
        return;
      }
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
}

export interface ScrollSettlePlan {
  /** True when the scroll provably did not move the target — no frame wait needed. */
  skip: boolean;
  /** Consecutive stable frames required before acting (0 when skipped). */
  framesRequired: number;
}

/**
 * Pure policy for the post-scroll settle:
 *  - smooth scroll (guide mode): always wait for 2 stable frames;
 *  - instant scroll that did not move the target (supported "instant"
 *    behavior): nothing to wait for;
 *  - instant scroll that moved the target: 1 stable frame (or 2 when the
 *    browser lacks `behavior: "instant"`, since "auto" may smooth-scroll).
 */
export function planScrollSettle(
  instant: boolean,
  instantSupported: boolean,
  moved: boolean,
): ScrollSettlePlan {
  if (!instant) return { skip: false, framesRequired: STABLE_FRAMES_REQUIRED };
  if (instantSupported && !moved) return { skip: true, framesRequired: 0 };
  return {
    skip: false,
    framesRequired: instantSupported ? INSTANT_STABLE_FRAMES_REQUIRED : STABLE_FRAMES_REQUIRED,
  };
}

/**
 * Fast-act scroll settle. After an instant scroll the position is final
 * synchronously, so when the scroll did not move the element there is nothing
 * to wait for, and when it did move one stable animation frame is enough (the
 * frame still lets scroll-driven handlers run; a further move resets the
 * counter and keeps waiting up to the cap). Smooth scrolling keeps the full
 * two-frame settle.
 */
async function settleAfterScroll(
  el: HTMLElement,
  preScrollRect: RectSnapshot,
  instant: boolean,
): Promise<void> {
  const moved = !isRectStable(preScrollRect, snapshotRect(el));
  const plan = planScrollSettle(instant, instant && supportsInstantScroll(), moved);
  if (plan.skip) return;
  await waitForRectStable(el, STABILITY_CAP_MS, plan.framesRequired);
}

/** Live-DOM pre-action guard for click / type. */
function guardInteractionTarget(el: HTMLElement): ExecutionErrorCode | null {
  let disabled = false;
  let inert = false;
  try {
    disabled = el.matches(":disabled");
    inert = el.matches("[inert]") || el.closest("[inert]") !== null;
  } catch {
    /* selector unsupported — treat as not matching */
  }
  const ariaDisabled = el.getAttribute("aria-disabled") === "true";
  const readOnly =
    (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) && el.readOnly;
  return guardInteractionState({ disabled, inert, ariaDisabled, readOnly });
}

/**
 * Dispatch pointerdown → mousedown → pointerup → mouseup → click.
 * Every event is synthetic (`isTrusted === false`, see module note).
 * Throws if PointerEvent is unavailable or dispatch fails — caller falls back
 * to `el.click()`.
 */
function dispatchPointerSequence(
  el: HTMLElement,
  at: { clientX: number; clientY: number },
): void {
  for (const init of buildPointerSequence(at)) {
    const event: Event = init.pointer
      ? new PointerEvent(init.type, {
          bubbles: init.bubbles,
          cancelable: init.cancelable,
          composed: init.composed,
          pointerId: init.pointerId ?? 1,
          isPrimary: init.isPrimary ?? true,
          pointerType: init.pointerType ?? "mouse",
          button: init.button,
          buttons: init.buttons,
          detail: init.detail,
          clientX: init.clientX,
          clientY: init.clientY,
        })
      : new MouseEvent(init.type, {
          bubbles: init.bubbles,
          cancelable: init.cancelable,
          composed: init.composed,
          button: init.button,
          buttons: init.buttons,
          detail: init.detail,
          clientX: init.clientX,
          clientY: init.clientY,
        });
    el.dispatchEvent(event);
  }
}

function dispatchClick(el: HTMLElement): void {
  const rect = el.getBoundingClientRect();
  const at = {
    clientX: rect.left + rect.width / 2,
    clientY: rect.top + rect.height / 2,
  };
  try {
    dispatchPointerSequence(el, at);
  } catch {
    el.click();
  }
}

/* -------------------------------------------------------------------------- */
/*  Step executors                                                            */
/* -------------------------------------------------------------------------- */

/** Anchor the pulsing ring + directional arrow + bilingual callout via overlay. */
export function executeHighlight(
  el: HTMLElement | null,
  step: ActionStep,
  ctx: ExecuteContext,
  tone: OverlayTone,
): ExecuteResult {
  if (!el) return { ok: false, error: "TARGET_MISSING" };
  ctx.overlay?.showStep({
    stepIndex: ctx.stepIndex,
    totalSteps: ctx.totalSteps,
    step,
    tone,
    targetId: step.targetId,
  });
  return { ok: true, error: null };
}

/** Smoothly bring the target into the center of the viewport. */
export function executeScroll(el: HTMLElement | null, instant = false): ExecuteResult {
  if (!el) return { ok: false, error: "TARGET_MISSING" };
  scrollTargetIntoView(el, "center", instant);
  return { ok: true, error: null };
}

/** elementFromPoint that also descends into open shadow roots. */
function hitTestAt(x: number, y: number): Element | null {
  let hit = document.elementFromPoint(x, y);
  while (hit?.shadowRoot) {
    const inner = hit.shadowRoot.elementFromPoint(x, y);
    if (!inner || inner === hit) break;
    hit = inner;
  }
  return hit;
}

/**
 * Center hit-test of `el` in the current layout. Returns true when nothing
 * else covers its center (the hit element is the target, a descendant, or an
 * ancestor). Zero-sized targets are treated as reachable (no center point).
 */
function isCenterReachable(el: HTMLElement): boolean {
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return true;
  const hit = hitTestAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
  return hit === el || (hit !== null && (el.contains(hit) || hit.contains(el)));
}

/**
 * Programmatic click. Carries `event.isTrusted === false` (see module note).
 * The Safety Gate has already approved this step before it reaches here.
 * Refuses disabled/inert/aria-disabled/read-only targets (TARGET_DISABLED /
 * FIELD_READONLY), waits for the scroll to settle, then refuses when another
 * element covers the target's center (ELEMENT_COVERED).
 *
 * Sticky-header retry: when the first (center-scroll) hit-test is covered, we
 * scroll the target to the top of the viewport (`block: "start"`), wait for
 * the rect to settle again and re-hit-test ONCE. Persistent overlays (e.g. a
 * transparent clickjacking cover) still fail the second test and return
 * ELEMENT_COVERED; neither the target nor the overlay is clicked.
 */
export async function executeClick(el: HTMLElement | null, instant = false): Promise<ExecuteResult> {
  if (!el) return { ok: false, error: "TARGET_MISSING" };
  const preGuard = guardInteractionTarget(el);
  if (preGuard) return { ok: false, error: preGuard };
  try {
    const preScrollRect = snapshotRect(el);
    scrollTargetIntoView(el, "center", instant);
    await settleAfterScroll(el, preScrollRect, instant);
    if (!el.isConnected) return { ok: false, error: "TARGET_DETACHED" };
    const settledGuard = guardInteractionTarget(el);
    if (settledGuard) return { ok: false, error: settledGuard };
    if (!isCenterReachable(el)) {
      // Retry once: re-position at the top of the viewport, re-settle, re-test.
      const retryPreRect = snapshotRect(el);
      scrollTargetIntoView(el, "start", instant);
      await settleAfterScroll(el, retryPreRect, instant);
      if (!el.isConnected) return { ok: false, error: "TARGET_DETACHED" };
      const retryGuard = guardInteractionTarget(el);
      if (retryGuard) return { ok: false, error: retryGuard };
      if (!isCenterReachable(el)) return { ok: false, error: "ELEMENT_COVERED" };
    }
    dispatchClick(el);
    return { ok: true, error: null };
  } catch {
    return { ok: false, error: "CLICK_FAILED" };
  }
}

/** Resolve a <select> option by value first, then by visible label (case-insensitive). */
function findSelectOption(
  el: HTMLSelectElement,
  value: string,
): HTMLOptionElement | null {
  const wanted = value.trim();
  const byValue = Array.from(el.options).find((o) => o.value === wanted);
  if (byValue) return byValue;
  const lower = wanted.toLowerCase();
  return (
    Array.from(el.options).find((o) => (o.textContent ?? o.label ?? "").trim().toLowerCase() === lower) ??
    null
  );
}

/** Parse a desired checked state from typed text; undefined means "toggle". */
export function parseDesiredChecked(value: string): boolean | undefined {
  const v = value.trim().toLowerCase();
  if (["true", "1", "yes", "on", "checked"].includes(v)) return true;
  if (["false", "0", "no", "off", "unchecked"].includes(v)) return false;
  return undefined;
}

/**
 * React / Next.js-safe typing: uses the native value setter on the prototype
 * (bypassing React's instance-level value tracker), then dispatches bubbling
 * `input` + `change` events so controlled components update their state.
 */
export async function executeType(
  el: HTMLElement | null,
  value: string,
): Promise<ExecuteResult> {
  if (!el) return { ok: false, error: "TARGET_MISSING" };
  const stateBlock = guardInteractionTarget(el);
  if (stateBlock) return { ok: false, error: stateBlock };
  const blocked = guardSensitiveTyping(el);
  if (blocked) return { ok: false, error: blocked };
  try {
    el.focus({ preventScroll: true });
    if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
      // "Typing" into a checkbox/radio sets its state: click only when a change is needed.
      const desired = parseDesiredChecked(value);
      if (el.type === "radio") {
        if (!el.checked) dispatchClick(el);
        return { ok: true, error: null };
      }
      if (desired === undefined || el.checked !== desired) dispatchClick(el);
      return { ok: true, error: null };
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      if (!setNativeValue(el, value)) return { ok: false, error: "UNSUPPORTED_FIELD" };
      if (el instanceof HTMLInputElement) {
        // number/date/time/range are parsed/clamped by the browser: verify the
        // value actually stuck verbatim before reporting success or firing events.
        const invalid = validateAppliedInputValue(el.type, value, el.value);
        if (invalid) return { ok: false, error: invalid };
      }
      dispatchBubblingEvents(el, ["input", "change"]);
      return { ok: true, error: null };
    }
    if (el instanceof HTMLSelectElement) {
      const option = findSelectOption(el, value);
      if (!option) return { ok: false, error: "OPTION_NOT_FOUND" };
      if (!setNativeValue(el, option.value)) return { ok: false, error: "UNSUPPORTED_FIELD" };
      dispatchBubblingEvents(el, ["input", "change"]);
      return { ok: true, error: null };
    }
    if (el.isContentEditable) {
      // execCommand fires beforeinput/input the way editors expect; fall back to textContent.
      const selection = window.getSelection();
      const range = document.createRange();
      range.selectNodeContents(el);
      selection?.removeAllRanges();
      selection?.addRange(range);
      let inserted = false;
      try {
        inserted = document.execCommand("insertText", false, value);
      } catch {
        inserted = false;
      }
      if (!inserted || el.textContent !== value) {
        el.textContent = value;
        el.dispatchEvent(
          new InputEvent("input", { bubbles: true, inputType: "insertText", data: value }),
        );
      }
      dispatchBubblingEvents(el, ["change"]);
      return { ok: true, error: null };
    }
    return { ok: false, error: "UNSUPPORTED_FIELD" };
  } catch {
    return { ok: false, error: "TYPE_FAILED" };
  }
}

/**
 * Unified deterministic dispatcher. Re-checks the guide-mode lock and
 * sensitive-field guard immediately before any mutation.
 */
export async function executeStep(
  step: ActionStep,
  el: HTMLElement | null,
  ctx: ExecuteContext,
): Promise<ExecuteResult> {
  const modeBlock = guardMode(step, ctx.mode);
  if (modeBlock) return { ok: false, error: modeBlock };

  switch (step.type) {
    case "highlight":
      return executeHighlight(el, step, ctx, ctx.mode === "guide" ? "guide" : "act");
    case "scroll":
      return executeScroll(el, ctx.mode === "act");
    case "click":
      return withActionTimeout(() => executeClick(el, ctx.mode === "act"));
    case "type":
      return withActionTimeout(() => executeType(el, step.text ?? ""));
    case "ask_confirm":
    case "done":
      return { ok: true, error: null };
  }
}
