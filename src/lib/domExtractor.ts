import type {
  DomElementSnapshot,
  DomSnapshotPayload,
  ElementMeta,
  ElementRole,
  Rect,
} from "./schema";
import { isHiddenInput, isSensitiveField } from "./safetyGate";

/**
 * Deterministic DOM perception for the content script.
 *
 * Privacy invariants:
 *  - Element ids (`el_id`) live ONLY in an in-memory WeakRef registry. We never
 *    write data-* attributes or any PII into the page DOM.
 *  - Values of password / credit-card-like fields are NEVER read or emitted.
 *  - In fact no input values are emitted at all — only labels, visible text
 *    for buttons/links, and geometry.
 *  - Snapshot is capped at ~80 highest-signal elements near/in the viewport.
 */

export const MAX_ELEMENTS = 80;
export const OVERLAY_HOST_TAG = "chromedive-overlay";

const INTERACTIVE_SELECTOR = [
  "button",
  "a[href]",
  "input",
  "textarea",
  "select",
  "[role='button']",
  "[role='link']",
  "[role='tab']",
  "[role='menuitem']",
  "[role='checkbox']",
  "[role='radio']",
  "[contenteditable='true']",
  "[contenteditable='']",
].join(",");

/* -------------------------------------------------------------------------- */
/*  WeakRef registry — id <-> live element                                    */
/* -------------------------------------------------------------------------- */

const registry = new Map<number, WeakRef<HTMLElement>>();
const idByElement = new WeakMap<HTMLElement, number>();
let nextElementId = 1;
let lastSignatureById = new Map<number, string>();

function getOrAssignId(el: HTMLElement): number {
  let id = idByElement.get(el);
  if (id === undefined) {
    id = nextElementId++;
    idByElement.set(el, id);
  }
  registry.set(id, new WeakRef(el));
  return id;
}

/** Resolve an element id back to a live element, or null if dead/detached. */
export function resolveElement(id: number): HTMLElement | null {
  const ref = registry.get(id);
  if (!ref) return null;
  const el = ref.deref();
  if (!el || !el.isConnected) {
    registry.delete(id);
    return null;
  }
  return el;
}

/** Testing / teardown helper. */
export function resetDomRegistry(): void {
  registry.clear();
  lastSignatureById = new Map();
  nextElementId = 1;
}

/* -------------------------------------------------------------------------- */
/*  Pure-ish helpers                                                          */
/* -------------------------------------------------------------------------- */

export function truncate(value: string, max: number): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
}

export function isInsideOverlay(el: Element): boolean {
  return el.closest(OVERLAY_HOST_TAG) !== null;
}

export function isElementVisible(el: HTMLElement): boolean {
  if (!el.isConnected) return false;
  if (isInsideOverlay(el)) return false;
  if (el.hidden) return false;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const style = window.getComputedStyle(el);
  if (style.display === "none") return false;
  if (style.visibility === "hidden" || style.visibility === "collapse") return false;
  if (Number.parseFloat(style.opacity) === 0) return false;
  return true;
}

export function detectRole(el: HTMLElement): ElementRole {
  const tag = el.tagName.toLowerCase();
  const roleAttr = (el.getAttribute("role") ?? "").toLowerCase();
  const typeAttr = (el.getAttribute("type") ?? "").toLowerCase();

  if (tag === "input") {
    if (typeAttr === "checkbox") return "checkbox";
    if (typeAttr === "radio") return "radio";
    return "input";
  }
  if (tag === "textarea") return "textarea";
  if (tag === "select") return "select";
  if (tag === "button") return "button";
  if (tag === "a" && el.hasAttribute("href")) return "link";
  if (roleAttr === "button" || roleAttr === "tab" || roleAttr === "menuitem") return "button";
  if (roleAttr === "link") return "link";
  if (roleAttr === "checkbox") return "checkbox";
  if (roleAttr === "radio") return "radio";
  if (el.getAttribute("contenteditable") === "true" || el.getAttribute("contenteditable") === "") {
    return "input";
  }
  return "other";
}

function toRect(el: HTMLElement): Rect {
  const r = el.getBoundingClientRect();
  return {
    x: Math.round(r.left),
    y: Math.round(r.top),
    width: Math.round(r.width),
    height: Math.round(r.height),
  };
}

function visibleText(el: HTMLElement, role: ElementRole): string {
  // Never expose the value of form fields — only labels/visible text.
  if (role === "input" || role === "textarea" || role === "select") return "";
  const raw = el.innerText || el.textContent || "";
  return truncate(raw, 120);
}

function fieldDescriptorFromElement(el: HTMLElement) {
  const tag = el.tagName.toLowerCase();
  const type = tag === "input" ? (el.getAttribute("type") ?? "text").toLowerCase() : undefined;
  return {
    tag,
    type,
    autocomplete: el.getAttribute("autocomplete") ?? undefined,
    name: el.getAttribute("name") ?? undefined,
    id: el.id || undefined,
    placeholder: el.getAttribute("placeholder") ?? undefined,
  };
}

/** Live metadata for the deterministic safety gate (never includes values). */
export function extractElementMeta(el: HTMLElement): ElementMeta {
  const tag = el.tagName.toLowerCase();
  const role = detectRole(el);
  const descriptor = fieldDescriptorFromElement(el);
  const isFormField = tag === "input" || tag === "textarea" || tag === "select";
  const text = isFormField ? "" : visibleText(el, role);

  const ariaLabel = el.getAttribute("aria-label") ?? undefined;
  const title = el.getAttribute("title") ?? undefined;
  const placeholder = el.getAttribute("placeholder") ?? undefined;
  const name = el.getAttribute("name") ?? undefined;
  const idAttr = el.id || undefined;

  // Human-readable label priority: aria-label -> <label> -> visible text ->
  // title -> placeholder -> name -> id. (Visible button text beats an id.)
  let labelSource = ariaLabel ?? "";
  if (!labelSource && "labels" in el) {
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length > 0) labelSource = labels[0]?.innerText ?? "";
  }
  if (!labelSource) labelSource = text || title || placeholder || name || idAttr || "";

  const style = window.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const hidden =
    el.hidden ||
    isHiddenInput(descriptor) ||
    style.display === "none" ||
    style.visibility === "hidden" ||
    rect.width === 0 ||
    rect.height === 0;
  const disabled =
    ("disabled" in el && Boolean((el as { disabled?: boolean }).disabled)) ||
    el.getAttribute("aria-disabled") === "true";

  const meta: ElementMeta = {
    role,
    tag: tag.slice(0, 24),
    label: truncate(labelSource, 200),
    text: truncate(text, 200),
    disabled,
    hidden,
  };
  if (descriptor.type) meta.type = descriptor.type.slice(0, 32);
  if (name) meta.name = name.slice(0, 120);
  if (idAttr) meta.id = idAttr.slice(0, 120);
  if (placeholder) meta.placeholder = placeholder.slice(0, 200);
  if (ariaLabel) meta.ariaLabel = ariaLabel.slice(0, 200);
  if (title) meta.title = title.slice(0, 200);
  if (descriptor.autocomplete) meta.autocomplete = descriptor.autocomplete.slice(0, 64);
  return meta;
}

function toSnapshot(el: HTMLElement, id: number): DomElementSnapshot {
  const tag = el.tagName.toLowerCase();
  const role = detectRole(el);
  const descriptor = fieldDescriptorFromElement(el);
  const sensitive = isSensitiveField(descriptor);
  const isFormField = tag === "input" || tag === "textarea" || tag === "select";

  const ariaLabel = el.getAttribute("aria-label") ?? "";
  const title = el.getAttribute("title") ?? "";
  const placeholder = el.getAttribute("placeholder") ?? "";
  const name = el.getAttribute("name") ?? "";
  const text = visibleText(el, role);

  // Priority: aria-label → aria-labelledby → <label> → visible text → title → placeholder → name → id.
  let labelSource = ariaLabel;
  if (!labelSource) {
    const labelledBy = el.getAttribute("aria-labelledby") ?? "";
    if (labelledBy) {
      labelSource = labelledBy
        .split(/\s+/)
        .map((id) => document.getElementById(id)?.innerText ?? "")
        .join(" ")
        .trim();
    }
  }
  if (!labelSource && "labels" in el) {
    const labels = (el as HTMLInputElement).labels;
    if (labels && labels.length > 0) labelSource = labels[0]?.innerText ?? "";
  }
  if (!labelSource) labelSource = text || title || placeholder || name || (el.id || "");

  const disabled =
    ("disabled" in el && Boolean((el as { disabled?: boolean }).disabled)) ||
    el.getAttribute("aria-disabled") === "true";

  const snapshot: DomElementSnapshot = {
    id,
    role,
    tag: tag.slice(0, 24),
    label: truncate(labelSource, 120),
    text,
    // No raw values ever leave the content script. Sensitive fields are
    // flagged so the UI / prompt can show them as redacted.
    valueMasked: sensitive || isFormField,
    disabled,
    rect: toRect(el),
  };
  if (descriptor.type) snapshot.type = descriptor.type.slice(0, 32);
  if (placeholder) snapshot.placeholder = truncate(placeholder, 120);
  if (descriptor.autocomplete) snapshot.autocomplete = descriptor.autocomplete.slice(0, 64);
  if (el instanceof HTMLSelectElement) {
    snapshot.options = Array.from(el.options)
      .slice(0, 16)
      .map((option) => truncate(option.textContent ?? option.label ?? "", 60));
    const selected = el.selectedOptions[0];
    if (selected && selected.value !== "") {
      snapshot.selectedOption = truncate(selected.textContent ?? selected.label ?? "", 60);
    }
  }
  if (el instanceof HTMLInputElement && (el.type === "checkbox" || el.type === "radio")) {
    snapshot.checked = el.checked;
  } else {
    const ariaChecked = el.getAttribute("aria-checked");
    if (ariaChecked === "true" || ariaChecked === "false") snapshot.checked = ariaChecked === "true";
  }
  const context = nearbyContext(el);
  if (context) snapshot.context = context;
  const r = snapshot.rect;
  snapshot.inViewport = r.y + r.height > 0 && r.x + r.width > 0 && r.y < window.innerHeight && r.x < window.innerWidth;
  return snapshot;
}

/** Short disambiguating context: nearest enclosing section/form heading, legend, or aria-label. */
function nearbyContext(el: HTMLElement): string {
  const container = el.closest("form, section, fieldset, dialog, [role='dialog'], [role='group']");
  if (!container) return "";
  const heading = container.querySelector("h1, h2, h3, h4, legend, [aria-label]");
  const raw =
    heading && heading !== el
      ? heading.getAttribute("aria-label") || (heading as HTMLElement).innerText || ""
      : container.getAttribute("aria-label") ?? "";
  return truncate(raw, 60);
}

/** Signature used for delta detection — intentionally excludes geometry. */
function signatureOf(snapshot: DomElementSnapshot): string {
  return JSON.stringify([
    snapshot.role,
    snapshot.tag,
    snapshot.type ?? "",
    snapshot.label,
    snapshot.text,
    snapshot.placeholder ?? "",
    snapshot.disabled,
    snapshot.valueMasked,
    snapshot.autocomplete ?? "",
    snapshot.checked ?? "",
    snapshot.selectedOption ?? "",
    (snapshot.options ?? []).join("|"),
  ]);
}

function scoreElement(el: HTMLElement, viewportWidth: number, viewportHeight: number): number {
  const r = el.getBoundingClientRect();
  const intersects =
    r.bottom > 0 && r.right > 0 && r.top < viewportHeight && r.left < viewportWidth;
  const cx = r.left + r.width / 2;
  const cy = r.top + r.height / 2;
  const distance =
    Math.hypot(cx - viewportWidth / 2, cy - viewportHeight / 2) /
    Math.max(viewportWidth, viewportHeight, 1);
  return (intersects ? 0 : 1000) + distance;
}

/**
 * Nested interactive elements (e.g. an <a> inside [role=button], or a <button>
 * inside a <button>) are redundant for the LLM: the outer control covers the
 * same target and would otherwise burn snapshot slots and prompt tokens.
 * Form fields are never skipped — typing must still reach the real input.
 */
export function shouldSkipNestedInteractive(tag: string, hasInteractiveAncestor: boolean): boolean {
  if (!hasInteractiveAncestor) return false;
  const t = tag.toLowerCase();
  return t !== "input" && t !== "textarea" && t !== "select";
}

function hasInteractiveAncestor(el: HTMLElement): boolean {
  let parent = el.parentElement;
  while (parent) {
    if (parent.matches(INTERACTIVE_SELECTOR)) return true;
    parent = parent.parentElement;
  }
  return false;
}

function buildSnapshots(): {
  snapshots: DomElementSnapshot[];
  signatureById: Map<number, string>;
} {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const candidates: HTMLElement[] = [];
  for (const el of document.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR)) {
    if (!isElementVisible(el)) continue;
    if (shouldSkipNestedInteractive(el.tagName, hasInteractiveAncestor(el))) continue;
    candidates.push(el);
  }
  candidates.sort((a, b) => scoreElement(a, vw, vh) - scoreElement(b, vw, vh));
  const chosen = candidates.slice(0, MAX_ELEMENTS);

  const snapshots: DomElementSnapshot[] = [];
  const signatureById = new Map<number, string>();
  for (const el of chosen) {
    const id = getOrAssignId(el);
    const snapshot = toSnapshot(el, id);
    snapshots.push(snapshot);
    signatureById.set(id, signatureOf(snapshot));
  }
  return { snapshots, signatureById };
}

function basePayload(): Omit<DomSnapshotPayload, "elements" | "isDelta"> {
  return {
    url: location.href.slice(0, 2048),
    title: document.title.slice(0, 300),
    viewport: {
      width: window.innerWidth,
      height: window.innerHeight,
      scrollX: Math.round(window.scrollX),
      scrollY: Math.round(window.scrollY),
    },
  };
}

/** Full snapshot (isDelta: false). Resets delta baseline. */
export function extractFullSnapshot(): DomSnapshotPayload {
  const { snapshots, signatureById } = buildSnapshots();
  lastSignatureById = signatureById;
  return { ...basePayload(), elements: snapshots, isDelta: false };
}

/**
 * Lightweight DOM delta against the last snapshot: only added / changed
 * elements plus removed ids. Returns null when nothing meaningful changed.
 */
export function extractDeltaSnapshot(): DomSnapshotPayload | null {
  const { snapshots, signatureById } = buildSnapshots();
  const added: DomElementSnapshot[] = [];
  const changed: DomElementSnapshot[] = [];
  const removedIds: number[] = [];

  for (const snapshot of snapshots) {
    const previous = lastSignatureById.get(snapshot.id);
    if (previous === undefined) added.push(snapshot);
    else if (previous !== signatureById.get(snapshot.id)) changed.push(snapshot);
  }
  for (const id of lastSignatureById.keys()) {
    if (!signatureById.has(id)) {
      removedIds.push(id);
      registry.delete(id);
    }
  }

  lastSignatureById = signatureById;
  if (added.length === 0 && changed.length === 0 && removedIds.length === 0) return null;

  return {
    ...basePayload(),
    elements: [...added, ...changed].slice(0, 60),
    isDelta: true,
    removedIds,
  };
}

/* -------------------------------------------------------------------------- */
/*  Throttled MutationObserver -> DOM delta                                   */
/* -------------------------------------------------------------------------- */

const DELTA_DEBOUNCE_MS = 150;
let observer: MutationObserver | null = null;
let deltaTimer: ReturnType<typeof setTimeout> | null = null;
let deltaCallback: ((payload: DomSnapshotPayload) => void) | null = null;

function mutationTouchesOverlay(record: MutationRecord): boolean {
  const target = record.target;
  if (target.nodeType === Node.ELEMENT_NODE) {
    const el = target as Element;
    if (el.tagName.toLowerCase() === OVERLAY_HOST_TAG) return true;
    if (isInsideOverlay(el)) return true;
  } else if (target.parentElement && isInsideOverlay(target.parentElement)) {
    return true;
  }
  return false;
}

function scheduleDelta(): void {
  if (deltaTimer !== null) clearTimeout(deltaTimer);
  deltaTimer = setTimeout(() => {
    deltaTimer = null;
    if (!deltaCallback) return;
    const delta = extractDeltaSnapshot();
    if (delta) deltaCallback(delta);
  }, DELTA_DEBOUNCE_MS);
}

/**
 * Enable/disable throttled MutationObserver that emits lightweight DOM deltas
 * instead of re-sending the full DOM tree.
 */
export function setDeltaTracking(
  enabled: boolean,
  onDelta?: (payload: DomSnapshotPayload) => void,
): void {
  if (onDelta) deltaCallback = onDelta;
  if (!enabled) {
    observer?.disconnect();
    observer = null;
    if (deltaTimer !== null) {
      clearTimeout(deltaTimer);
      deltaTimer = null;
    }
    return;
  }
  if (observer) return;
  observer = new MutationObserver((records) => {
    const relevant = records.some((record) => !mutationTouchesOverlay(record));
    if (relevant) scheduleDelta();
  });
  observer.observe(document.documentElement, {
    subtree: true,
    childList: true,
    attributes: true,
    attributeFilter: [
      "class",
      "style",
      "hidden",
      "disabled",
      "aria-hidden",
      "aria-disabled",
      "aria-expanded",
      "aria-label",
      "open",
      "type",
    ],
    characterData: true,
  });
}
