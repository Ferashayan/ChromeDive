import type { ActionStep, AgentMode, OverlayTone } from "./schema";
import { isSensitiveField } from "./safetyGate";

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

export interface ExecuteResult {
  ok: boolean;
  error: string | null;
}

const CLICK_SETTLE_MS = 320;
/**
 * Upper bound for a single click/type mutation. A page `alert()`/`confirm()`
 * opened by the click handler blocks the renderer and never returns; rather
 * than hang the plan in EXECUTING we report PAGE_DIALOG_BLOCKED. Dialogs are
 * NEVER auto-accepted (no `window.alert`/`confirm` overrides, no dialog
 * listener that dismisses them) — the user dismisses the dialog themselves.
 */
export const ACTION_TIMEOUT_MS = 2000;
export const PAGE_DIALOG_BLOCKED = "PAGE_DIALOG_BLOCKED";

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

/* -------------------------------------------------------------------------- */
/*  Pure guards (exported for unit tests)                                     */
/* -------------------------------------------------------------------------- */

/** Hard-lock guide mode: click / type are refused before any DOM work. */
export function guardMode(step: ActionStep, mode: AgentMode): string | null {
  if (mode === "guide" && (step.type === "click" || step.type === "type")) {
    return "GUIDE_MODE_LOCK";
  }
  return null;
}

/** Password / payment fields are never typed into — defense in depth. */
export function guardSensitiveTyping(el: HTMLElement): string | null {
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
export function executeScroll(el: HTMLElement | null): ExecuteResult {
  if (!el) return { ok: false, error: "TARGET_MISSING" };
  el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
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
 * Programmatic click. Carries `event.isTrusted === false` (see module note).
 * The Safety Gate has already approved this step before it reaches here.
 * Refuses when another element covers the target's center (ELEMENT_COVERED).
 */
export async function executeClick(el: HTMLElement | null): Promise<ExecuteResult> {
  if (!el) return { ok: false, error: "TARGET_MISSING" };
  try {
    el.scrollIntoView({ behavior: "smooth", block: "center", inline: "nearest" });
    await delay(CLICK_SETTLE_MS);
    if (!el.isConnected) return { ok: false, error: "TARGET_DETACHED" };
    const rect = el.getBoundingClientRect();
    if (rect.width > 0 && rect.height > 0) {
      const hit = hitTestAt(rect.left + rect.width / 2, rect.top + rect.height / 2);
      const reachable = hit === el || (hit !== null && (el.contains(hit) || hit.contains(el)));
      if (!reachable) return { ok: false, error: "ELEMENT_COVERED" };
    }
    el.click();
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
function parseDesiredChecked(value: string): boolean | undefined {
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
  const blocked = guardSensitiveTyping(el);
  if (blocked) return { ok: false, error: blocked };
  try {
    el.focus({ preventScroll: true });
    if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
      // "Typing" into a checkbox/radio sets its state: click only when a change is needed.
      const desired = parseDesiredChecked(value);
      if (el.type === "radio") {
        if (!el.checked) el.click();
        return { ok: true, error: null };
      }
      if (desired === undefined || el.checked !== desired) el.click();
      return { ok: true, error: null };
    }
    if (el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement) {
      if (!setNativeValue(el, value)) return { ok: false, error: "UNSUPPORTED_FIELD" };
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
      return executeScroll(el);
    case "click":
      return withActionTimeout(() => executeClick(el));
    case "type":
      return withActionTimeout(() => executeType(el, step.text ?? ""));
    case "ask_confirm":
    case "done":
      return { ok: true, error: null };
  }
}
