import type {
  DomElementSnapshot,
  DomSnapshotPayload,
  ElementMeta,
  ElementRole,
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
let snapshotGeneration = 0;

/** Monotonic counter bumped whenever a new snapshot state is produced. */
export function getSnapshotGeneration(): number {
  return snapshotGeneration;
}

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
  snapshotGeneration = 0;
}

/* -------------------------------------------------------------------------- */
/*  Pure-ish helpers                                                          */
/* -------------------------------------------------------------------------- */

export function truncate(value: string, max: number): string {
  const collapsed = value.replace(/\s+/g, " ").trim();
  return collapsed.length > max ? `${collapsed.slice(0, max - 1)}…` : collapsed;
}

/** Parent in the composed tree: crosses open shadow-root boundaries via the host. */
export function composedParentElement(el: Element): Element | null {
  if (el.parentElement) return el.parentElement;
  const root = el.getRootNode();
  if (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot) return root.host;
  return null;
}

/** `closest()` that also walks up through open shadow-root hosts. */
export function composedClosest(el: Element, selector: string): Element | null {
  let current: Element | null = el;
  while (current) {
    if (current.matches(selector)) return current;
    current = composedParentElement(current);
  }
  return null;
}

export function isInsideOverlay(el: Element): boolean {
  if (el.tagName.toLowerCase() === OVERLAY_HOST_TAG) return true;
  return composedClosest(el, OVERLAY_HOST_TAG) !== null;
}

/* -------------------------------------------------------------------------- */
/*  Dialog / modal context helpers                                            */
/* -------------------------------------------------------------------------- */

/** Matches an open native <dialog> or an ARIA dialog/modal container. */
export const DIALOG_SELECTOR =
  "dialog[open], [role='dialog'], [role='alertdialog'], [aria-modal='true']";
export const MAX_DIALOG_CONTEXT_LENGTH = 60;

/** Live: nearest open dialog/modal ancestor of `el` (shadow-aware), or null. */
export function closestDialog(el: Element): Element | null {
  return composedClosest(el, DIALOG_SELECTOR);
}

/**
 * Live: accessible name of a dialog element, in priority order:
 * aria-label → aria-labelledby → first heading → title. Collapsed, ≤60 chars.
 */
export function dialogNameFor(dialog: Element): string {
  const ariaLabel = (dialog.getAttribute("aria-label") ?? "").replace(/\s+/g, " ").trim();
  if (ariaLabel) return truncate(ariaLabel, MAX_DIALOG_CONTEXT_LENGTH);
  const labelledBy = (dialog.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
  if (labelledBy.length > 0) {
    const text = labelledBy
      .map((id) => {
        const target = getElementByIdInScope(dialog, id);
        return target ? target.innerText || target.textContent || "" : "";
      })
      .join(" ");
    const cleaned = text.replace(/\s+/g, " ").trim();
    if (cleaned) return truncate(cleaned, MAX_DIALOG_CONTEXT_LENGTH);
  }
  const heading = dialog.querySelector("h1, h2, h3, h4, h5, h6, [role='heading']");
  if (heading) {
    const text = (heading as HTMLElement).innerText || heading.textContent || "";
    const cleaned = text.replace(/\s+/g, " ").trim();
    if (cleaned) return truncate(cleaned, MAX_DIALOG_CONTEXT_LENGTH);
  }
  const title = (dialog.getAttribute("title") ?? "").replace(/\s+/g, " ").trim();
  return title ? truncate(title, MAX_DIALOG_CONTEXT_LENGTH) : "";
}

/**
 * Pure: enrich an element's context with `"Dialog: <name>"` (≤60 chars).
 *
 * - No dialog name → existing context unchanged.
 * - No existing context → `"Dialog: <name>"`.
 * - Existing context is just the dialog name → `"Dialog: <name>"`.
 * - Existing context already starts with `"Dialog:"` → unchanged.
 * - Existing context is a composite (`" · "`, e.g. table cell) or already
 *   mentions the dialog name → prefixed with `"Dialog: "` when it fits, else
 *   the more specific existing context wins.
 * - Otherwise → `"Dialog: <name> · <existing>"` when it fits in 60 chars,
 *   else the more specific existing context wins.
 */
export function buildDialogContext(name: string, existing = ""): string {
  const dialogName = name.replace(/\s+/g, " ").trim();
  const prior = existing.replace(/\s+/g, " ").trim();
  if (!dialogName) return truncate(prior, MAX_DIALOG_CONTEXT_LENGTH);
  if (!prior) return truncate(`Dialog: ${dialogName}`, MAX_DIALOG_CONTEXT_LENGTH);
  if (/^dialog:/i.test(prior)) return truncate(prior, MAX_DIALOG_CONTEXT_LENGTH);
  const lowerPrior = prior.toLowerCase();
  const lowerName = dialogName.toLowerCase();
  if (lowerPrior === lowerName) {
    return truncate(`Dialog: ${prior}`, MAX_DIALOG_CONTEXT_LENGTH);
  }
  if (lowerPrior.includes(lowerName)) {
    const prefixed = `Dialog: ${prior}`;
    return prefixed.length <= MAX_DIALOG_CONTEXT_LENGTH
      ? prefixed
      : truncate(prior, MAX_DIALOG_CONTEXT_LENGTH);
  }
  if (prior.includes(" · ")) return truncate(prior, MAX_DIALOG_CONTEXT_LENGTH);
  const combined = `Dialog: ${dialogName} · ${prior}`;
  return combined.length <= MAX_DIALOG_CONTEXT_LENGTH
    ? combined
    : truncate(prior, MAX_DIALOG_CONTEXT_LENGTH);
}

/**
 * Pure: combine an element's section/table context with an `aria-describedby`
 * hint (≤60 chars). The hint is appended when it adds information, so two
 * icon-only controls that share an alt label inside the SAME section stay
 * distinguishable (`Invoices · Download invoice 204` vs `… 118`). Empty
 * parts pass through; a hint that repeats the context is not duplicated.
 */
export function mergeContextWithHint(context: string, hint: string): string {
  const base = context.replace(/\s+/g, " ").trim();
  const extra = hint.replace(/\s+/g, " ").trim();
  if (!extra) return truncate(base, MAX_DIALOG_CONTEXT_LENGTH);
  if (!base) return truncate(extra, MAX_DIALOG_CONTEXT_LENGTH);
  const lowerBase = base.toLowerCase();
  const lowerExtra = extra.toLowerCase();
  if (lowerBase === lowerExtra || lowerBase.includes(lowerExtra)) {
    return truncate(base, MAX_DIALOG_CONTEXT_LENGTH);
  }
  if (lowerExtra.includes(lowerBase)) return truncate(extra, MAX_DIALOG_CONTEXT_LENGTH);
  return truncate(`${base} · ${extra}`, MAX_DIALOG_CONTEXT_LENGTH);
}

/** Pure: dialog context for an element given its dialog's name and existing context. */
export function dialogContextFor(dialogName: string, existing = ""): string {
  return dialogName ? buildDialogContext(dialogName, existing) : existing;
}

/* -------------------------------------------------------------------------- */
/*  Pure label / table-context helpers                                        */
/* -------------------------------------------------------------------------- */

export const MAX_TABLE_CONTEXT_LENGTH = 60;
export const MAX_DESCRIBED_BY_LENGTH = 120;

/** Pure: 1-based column index → spreadsheet-style column letter (1 → A, 27 → AA). */
export function columnLetter(columnIndex: number): string {
  if (!Number.isFinite(columnIndex) || columnIndex < 1) return "";
  let n = Math.floor(columnIndex);
  let out = "";
  while (n > 0) {
    const rem = (n - 1) % 26;
    out = String.fromCharCode(65 + rem) + out;
    n = Math.floor((n - 1) / 26);
  }
  return out;
}

/**
 * Pure: join table-context parts into `"Caption · Row 2 · B — Total ($)"`.
 * `header` is the table caption/name, `rowLabel` the row header (already
 * formatted, e.g. "Row 2"), `cellLabel` the column header or cell fallback.
 * Empty parts and case-insensitive duplicates are dropped; result is ≤60 chars.
 */
export function buildTableContext(header: string, rowLabel: string, cellLabel: string): string {
  const parts: string[] = [];
  const seen = new Set<string>();
  for (const raw of [header, rowLabel, cellLabel]) {
    const part = raw.replace(/\s+/g, " ").trim();
    if (!part) continue;
    const key = part.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    parts.push(part);
  }
  return truncate(parts.join(" · "), MAX_TABLE_CONTEXT_LENGTH);
}

/** Plain-object description of a table cell for {@link tableContextForCell}. */
export interface TableCellDescriptor {
  /** Table caption or accessible name (e.g. "SheetDive"). */
  caption?: string;
  /** Row header text from the row's <th> (e.g. "2" or "Q1"). */
  rowLabel?: string;
  /** Column header text from the header row cell at the cell's column index. */
  columnHeader?: string;
  /** Fallback label for the cell control (e.g. aria-label "Cell B2"). */
  cellLabel?: string;
  /** 1-based row and column indices, used for generic fallbacks. */
  rowIndex?: number;
  columnIndex?: number;
}

/**
 * Pure: disambiguating table/grid context for a cell from plain descriptors.
 * Numeric row headers become "Row N"; a missing column header falls back to
 * the cell's own label, then to "Column <letter>". Always ≤60 chars.
 */
export function tableContextForCell(cell: TableCellDescriptor): string {
  const caption = (cell.caption ?? "").replace(/\s+/g, " ").trim();
  const rawRow = (cell.rowLabel ?? "").replace(/\s+/g, " ").trim();
  const rowPart = rawRow
    ? /^\d+$/.test(rawRow)
      ? `Row ${rawRow}`
      : rawRow
    : cell.rowIndex !== undefined && cell.rowIndex > 0
      ? `Row ${cell.rowIndex}`
      : "";
  const rawColumn = (cell.columnHeader ?? "").replace(/\s+/g, " ").trim();
  const fallbackLabel = (cell.cellLabel ?? "").replace(/\s+/g, " ").trim();
  const fallbackLetter =
    cell.columnIndex !== undefined && cell.columnIndex > 0 ? columnLetter(cell.columnIndex) : "";
  const columnPart =
    rawColumn || fallbackLabel || (fallbackLetter ? `Column ${fallbackLetter}` : "");
  return buildTableContext(caption, rowPart, columnPart);
}

/** Pure: join aria-describedby target texts, collapsed and capped at 120 chars. */
export function describedByLabel(texts: readonly (string | null | undefined)[]): string {
  const joined = texts
    .map((text) => (text ?? "").replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" ");
  return truncate(joined, MAX_DESCRIBED_BY_LENGTH);
}

/** Plain-object description of an element's label sources for {@link pickLabelSource}. */
export interface LabelSourceDescriptor {
  /** `aria-label` attribute value. */
  ariaLabel?: string | null | undefined;
  /** Text of the ids referenced by `aria-labelledby`. */
  labelledBy?: string | null | undefined;
  /** Associated `<label>` text. */
  labelText?: string | null | undefined;
  /** Visible element text (empty for form fields; icon alt text for icon-only controls). */
  text?: string | null | undefined;
  /** `title` attribute value. */
  title?: string | null | undefined;
  /** `placeholder` attribute value. */
  placeholder?: string | null | undefined;
  /**
   * Visible text immediately next to an unlabeled form field (the parent's
   * leading text node, or the nearest preceding non-control sibling), e.g.
   * `<div>Invoice number <input></div>`. Empty for elements with a real label.
   */
  implicitLabel?: string | null | undefined;
  /** Joined text of the ids referenced by `aria-describedby`. */
  describedBy?: string | null | undefined;
  /** `name` attribute value. */
  name?: string | null | undefined;
  /** Element `id` attribute value. */
  id?: string | null | undefined;
  /** Optional cap applied to the chosen label (via {@link truncate}). */
  maxLength?: number | undefined;
}

/**
 * Pure: shared label priority for both snapshot labels (`toSnapshot`) and live
 * Safety Gate metadata (`extractElementMeta`):
 * aria-label → aria-labelledby → `<label>` → visible text → title → placeholder
 * → implicit adjacent text → name → aria-describedby → id.
 * Empty / whitespace-only sources are skipped. The first non-empty source is
 * whitespace-collapsed and optionally truncated to `maxLength`.
 */
export function pickLabelSource(sources: LabelSourceDescriptor): string {
  const candidates = [
    sources.ariaLabel,
    sources.labelledBy,
    sources.labelText,
    sources.text,
    sources.title,
    sources.placeholder,
    sources.implicitLabel,
    sources.name,
    sources.describedBy,
    sources.id,
  ];
  for (const candidate of candidates) {
    if (typeof candidate !== "string") continue;
    const collapsed = candidate.replace(/\s+/g, " ").trim();
    if (!collapsed) continue;
    return sources.maxLength !== undefined ? truncate(collapsed, sources.maxLength) : collapsed;
  }
  return "";
}

/**
 * Pure: pick the visible text of an icon-only control from its icon
 * alternatives (`img[alt]`, `<svg><title>`, `input[type=image][alt]`).
 * Whitespace-collapsed; the first non-empty alternative wins, else "".
 */
export function iconTextFromAlts(alts: readonly (string | null | undefined)[]): string {
  for (const alt of alts) {
    if (typeof alt !== "string") continue;
    const cleaned = alt.replace(/\s+/g, " ").trim();
    if (cleaned) return truncate(cleaned, 120);
  }
  return "";
}

/**
 * Pure: pick a label for an unlabeled form field from adjacent visible text.
 * `parentLeadingText` is the text directly inside the field's parent before
 * the field (e.g. `<div>Notes <input></div>`); `precedingTexts` are the texts
 * of preceding non-control siblings, nearest first. Capped at 60 chars.
 */
export function pickImplicitFieldLabel(
  precedingTexts: readonly (string | null | undefined)[],
  parentLeadingText?: string | null | undefined,
): string {
  const candidates = [parentLeadingText, ...precedingTexts];
  for (const text of candidates) {
    if (typeof text !== "string") continue;
    const cleaned = text.replace(/\s+/g, " ").trim();
    if (cleaned) return truncate(cleaned, 60);
  }
  return "";
}

/** Plain-object description of the context sources around an element. */
export interface NearbyContextDescriptor {
  /** Texts of `h1..h4` / `legend` descendants of the nearest container, in document order. */
  headingTexts?: readonly (string | null | undefined)[];
  /** The container's own `aria-label`. */
  containerAriaLabel?: string | null | undefined;
  /** `aria-label` values of other descendants (excluding the element itself). */
  otherAriaLabels?: readonly (string | null | undefined)[];
}

/**
 * Pure: disambiguating context for an element from its nearest container.
 * Priority: first real heading/legend → container's own aria-label → first
 * other descendant aria-label. (A control's own aria-label early in the
 * section must never shadow the section heading.)
 */
export function pickNearbyContext(descriptor: NearbyContextDescriptor): string {
  const sources = [
    ...(descriptor.headingTexts ?? []),
    descriptor.containerAriaLabel,
    ...(descriptor.otherAriaLabels ?? []),
  ];
  for (const source of sources) {
    if (typeof source !== "string") continue;
    const cleaned = source.replace(/\s+/g, " ").trim();
    if (cleaned) return truncate(cleaned, 60);
  }
  return "";
}

/** Visibility-relevant traits of a single ancestor element. */
export interface AncestorVisibilityDescriptor {
  ariaHidden: boolean;
  inert: boolean;
  opacityZero: boolean;
  visibility: string;
}

/**
 * Pure decision helper: true when any ancestor makes the element invisible
 * (aria-hidden="true", inert, computed opacity 0, or visibility hidden/collapse).
 * Note: opacity is multiplicative, so an opacity-0 ancestor hides descendants
 * regardless of the descendant's own opacity. Offscreen ancestors are NOT
 * considered hidden — scroll steps rely on elements outside the viewport.
 *
 * `opacityZero` is set only for a transparent ancestor that is ALSO
 * non-hit-testable (pointer-events: none). A transparent ancestor that still
 * receives pointer events is a hidden-but-clickable control (the classic
 * opacity:0 injection / clickjacking vector): it stays in the snapshot so the
 * deterministic Safety Gate can still pause on it, and so hidden dangerous
 * controls are never silently promoted to "invisible to the agent".
 */
export function shouldSkipHiddenAncestor(
  descriptors: readonly AncestorVisibilityDescriptor[],
): boolean {
  for (const d of descriptors) {
    if (d.ariaHidden || d.inert || d.opacityZero) return true;
    if (d.visibility === "hidden" || d.visibility === "collapse") return true;
  }
  return false;
}

type AncestorDescriptorCache = WeakMap<Element, AncestorVisibilityDescriptor>;

function describeAncestor(el: Element, cache?: AncestorDescriptorCache): AncestorVisibilityDescriptor {
  const cached = cache?.get(el);
  if (cached) return cached;
  const style = window.getComputedStyle(el);
  const descriptor: AncestorVisibilityDescriptor = {
    ariaHidden: el.getAttribute("aria-hidden") === "true",
    inert: el.hasAttribute("inert"),
    opacityZero: Number.parseFloat(style.opacity) === 0 && style.pointerEvents === "none",
    visibility: style.visibility,
  };
  cache?.set(el, descriptor);
  return descriptor;
}

function isHiddenByAncestors(el: Element, cache?: AncestorDescriptorCache): boolean {
  const descriptors: AncestorVisibilityDescriptor[] = [];
  let parent = composedParentElement(el);
  while (parent) {
    descriptors.push(describeAncestor(parent, cache));
    parent = composedParentElement(parent);
  }
  return shouldSkipHiddenAncestor(descriptors);
}

/** Minimal geometry read from `getBoundingClientRect()` (pure scoring input). */
export interface RectLike {
  left: number;
  top: number;
  right: number;
  bottom: number;
  width: number;
  height: number;
}

/**
 * Visibility check that also returns the element's measured rect, so callers
 * (scoring, snapshot geometry) can reuse one layout read per element instead
 * of calling `getBoundingClientRect()` again for every sort comparison.
 */
function visibilityRect(el: HTMLElement, ancestorCache?: AncestorDescriptorCache): RectLike | null {
  if (!el.isConnected) return null;
  if (isInsideOverlay(el)) return null;
  if (el.hidden) return null;
  const rect = el.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return null;
  const style = window.getComputedStyle(el);
  if (style.display === "none") return null;
  if (style.visibility === "hidden" || style.visibility === "collapse") return null;
  if (Number.parseFloat(style.opacity) === 0) return null;
  if (isHiddenByAncestors(el, ancestorCache)) return null;
  return rect;
}

export function isElementVisible(el: HTMLElement, ancestorCache?: AncestorDescriptorCache): boolean {
  return visibilityRect(el, ancestorCache) !== null;
}

/**
 * `input` element types whose visible label is the `value` (or `alt`) HTML
 * attribute — these are buttons, not text fields.
 */
export const INPUT_BUTTON_TYPES: ReadonlySet<string> = new Set([
  "submit",
  "button",
  "reset",
  "image",
]);

/**
 * Pure: the visible text of an `input[type=submit|button|reset|image]`
 * control — the `value` attribute (or `alt` for image buttons). The `value`
 * of these input types is authored UI text, never user-entered data.
 */
export function inputButtonText(
  type: string,
  value?: string | null,
  alt?: string | null,
): string {
  if (!INPUT_BUTTON_TYPES.has(type.toLowerCase())) return "";
  if (type.toLowerCase() === "image") return iconTextFromAlts([alt]);
  return iconTextFromAlts([value]);
}

export function detectRole(el: HTMLElement): ElementRole {
  const tag = el.tagName.toLowerCase();
  const roleAttr = (el.getAttribute("role") ?? "").toLowerCase();
  const typeAttr = (el.getAttribute("type") ?? "").toLowerCase();

  if (tag === "input") {
    if (typeAttr === "checkbox") return "checkbox";
    if (typeAttr === "radio") return "radio";
    if (INPUT_BUTTON_TYPES.has(typeAttr)) return "button";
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

/**
 * Per-extraction caches shared across all elements of one snapshot build.
 * The DOM is not mutated during a build, so computed strings can be reused
 * safely; a fresh context is created for every `buildSnapshots()` call.
 */
interface ContainerInfo {
  headingTexts: string[];
  containerAria: string;
  ariaLabelNodes: Array<{ node: Element; label: string }>;
}

interface TableInfo {
  tableName: string;
  theadHeaderCells: Element[] | null;
  firstHeaderOnlyRow: Element | null;
  firstHeaderOnlyRowCells: Element[] | null;
  rowIndexByRow: Map<Element, number>;
}

interface SnapshotBuildContext {
  containerInfo: Map<Element, ContainerInfo>;
  tableInfo: Map<Element, TableInfo>;
  rowCells: Map<Element, Element[]>;
  cellText: Map<Element, string>;
}

function createSnapshotBuildContext(): SnapshotBuildContext {
  return {
    containerInfo: new Map(),
    tableInfo: new Map(),
    rowCells: new Map(),
    cellText: new Map(),
  };
}

function visibleText(el: HTMLElement, role: ElementRole): string {
  // Never expose the value of form fields — only labels/visible text.
  if (role === "input" || role === "textarea" || role === "select") return "";
  // input[type=submit|button|reset|image] are buttons whose visible label is
  // the authored value/alt attribute (never user-entered data).
  if (el.tagName.toLowerCase() === "input") {
    return inputButtonText(
      el.getAttribute("type") ?? "text",
      el.getAttribute("value"),
      el.getAttribute("alt"),
    );
  }
  const raw = el.innerText || el.textContent || "";
  if (raw.replace(/\s+/g, " ").trim()) return truncate(raw, 120);
  // Icon-only controls (e.g. <button><img alt="Edit"></button> or an <svg>
  // with a <title>): innerText is empty, so fall back to the icon's text.
  return iconAltFor(el);
}

/** True for elements that hold typed text (input fields, textarea, select). */
function isTextField(tag: string, type: string | undefined): boolean {
  if (tag === "textarea" || tag === "select") return true;
  return tag === "input" && !INPUT_BUTTON_TYPES.has((type ?? "text").toLowerCase());
}

/** Alt/title text of icons inside an icon-only control (img[alt], svg > title). */
function iconAltFor(el: HTMLElement): string {
  if (typeof el.querySelector !== "function") return "";
  const alts: Array<string | null | undefined> = [];
  const img = el.querySelector("img[alt]");
  if (img) alts.push(img.getAttribute("alt"));
  const svgTitle = el.querySelector("svg title");
  if (svgTitle) alts.push(svgTitle.textContent);
  return iconTextFromAlts(alts);
}

/**
 * Adjacent visible text for an unlabeled form field: the parent's own leading
 * text node, then the nearest preceding non-control sibling's text. Headings
 * and containers of other controls are skipped so they stay context, not label.
 */
function implicitLabelText(el: HTMLElement): string {
  const tag = el.tagName.toLowerCase();
  if (!isTextField(tag, el.getAttribute("type") ?? undefined)) return "";
  const preceding: string[] = [];
  let sibling = el.previousElementSibling;
  while (sibling && preceding.length < 3) {
    const sibTag = sibling.tagName.toLowerCase();
    const isHeading = /^h[1-6]$/.test(sibTag) || sibling.getAttribute("role") === "heading";
    const hasControl =
      sibling.matches("input, textarea, select, button, a[href]") ||
      sibling.querySelector("input, textarea, select, button") !== null;
    if (!isHeading && !hasControl) {
      const htmlEl = sibling as HTMLElement;
      preceding.push(htmlEl.innerText || sibling.textContent || "");
    }
    sibling = sibling.previousElementSibling;
  }
  let parentText = "";
  const parent = el.parentElement;
  if (parent) {
    for (const node of Array.from(parent.childNodes)) {
      if (node === el) break;
      if (node.nodeType === Node.TEXT_NODE) parentText += node.textContent ?? "";
    }
  }
  return pickImplicitFieldLabel(preceding, parentText);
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

/** First associated `<label>`'s text (empty for elements without labels). */
function firstLabelText(el: HTMLElement): string {
  if (!("labels" in el)) return "";
  const labels = (el as HTMLInputElement).labels;
  return labels && labels.length > 0 ? (labels[0]?.innerText ?? "") : "";
}

/**
 * Pure-ish (reads computed style): text painted by CSS `::before` / `::after`
 * `content` on the element, e.g. a button whose visible label is
 * `content: "Delete account"` in CSS. `innerText` never includes
 * pseudo-element content, so a destructive control labelled only by CSS was
 * invisible to the Safety Gate. Non-string content (`none`, `normal`, `url()`,
 * `attr()`, counters) is ignored; quoted CSS strings are unquoted and joined
 * (≤200 chars).
 */
export function pseudoContentText(el: HTMLElement): string {
  const parts: string[] = [];
  for (const pseudo of ["::before", "::after"] as const) {
    let content = "";
    try {
      content = window.getComputedStyle(el, pseudo).content ?? "";
    } catch {
      content = "";
    }
    const trimmed = content.trim();
    if (!trimmed || trimmed === "none" || trimmed === "normal") continue;
    const literals = trimmed.match(/"(?:[^"\\]|\\.)*"|'(?:[^'\\]|\\.)*'/g);
    if (!literals) continue;
    for (const literal of literals) {
      const inner = literal
        .slice(1, -1)
        .replace(/\\(["'\\])/g, "$1")
        .replace(/\\A\s?/g, " ");
      if (inner.trim()) parts.push(inner);
    }
  }
  return parts.length > 0 ? truncate(parts.join(" "), 200) : "";
}

/** Live metadata for the deterministic safety gate (never includes values). */
export function extractElementMeta(el: HTMLElement): ElementMeta {
  const tag = el.tagName.toLowerCase();
  const role = detectRole(el);
  const descriptor = fieldDescriptorFromElement(el);
  const isFormField = isTextField(tag, descriptor.type);
  const text = isFormField ? "" : visibleText(el, role);

  const ariaLabelAttr = el.getAttribute("aria-label") ?? "";
  const labelledBy = labelledByText(el);
  const title = el.getAttribute("title") ?? undefined;
  const placeholder = el.getAttribute("placeholder") ?? undefined;
  const name = el.getAttribute("name") ?? undefined;
  const idAttr = el.id || undefined;
  const describedBy = describedByText(el);
  const pseudo = pseudoContentText(el);

  // Same label priority as toSnapshot, so the Safety Gate and the
  // snapshot/model never disagree about an element's label.
  const labelSource = pickLabelSource({
    ariaLabel: ariaLabelAttr,
    labelledBy,
    labelText: firstLabelText(el),
    text,
    title,
    placeholder,
    implicitLabel: implicitLabelText(el),
    describedBy,
    name,
    id: idAttr,
    maxLength: 200,
  });
  // Surface aria-labelledby text (and, as a last resort, aria-describedby) as
  // ariaLabel so the Safety Gate's keyword scan sees the accessible name and
  // description even when aria-label is absent. Round-25: a hidden sensitive
  // aria-describedby ("Delete account") on a visible "Continue" button used to
  // be invisible to the gate.
  const ariaLabel = ariaLabelAttr || labelledBy || describedBy;

  const style = window.getComputedStyle(el);
  const rect = el.getBoundingClientRect();
  const hidden =
    el.hidden ||
    isHiddenInput(descriptor) ||
    style.display === "none" ||
    style.visibility === "hidden" ||
    rect.width === 0 ||
    rect.height === 0 ||
    isHiddenByAncestors(el);
  const disabled =
    ("disabled" in el && Boolean((el as { disabled?: boolean }).disabled)) ||
    el.getAttribute("aria-disabled") === "true";

  const meta: ElementMeta = {
    role,
    tag: tag.slice(0, 24),
    label: labelSource,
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
  if (pseudo) meta.pseudo = pseudo.slice(0, 200);
  return meta;
}

function toSnapshot(
  el: HTMLElement,
  id: number,
  measuredRect?: RectLike,
  ctx?: SnapshotBuildContext,
): DomElementSnapshot {
  const tag = el.tagName.toLowerCase();
  const role = detectRole(el);
  const descriptor = fieldDescriptorFromElement(el);
  const sensitive = isSensitiveField(descriptor);
  const isFormField = isTextField(tag, descriptor.type);

  const ariaLabel = el.getAttribute("aria-label") ?? "";
  const title = el.getAttribute("title") ?? "";
  const placeholder = el.getAttribute("placeholder") ?? "";
  const name = el.getAttribute("name") ?? "";
  const text = visibleText(el, role);

  // Shared priority with extractElementMeta: aria-label → aria-labelledby →
  // <label> → visible text → title → placeholder → implicit adjacent text →
  // name → aria-describedby → id.
  const describedBy = describedByText(el);
  const labelSource = pickLabelSource({
    ariaLabel,
    labelledBy: labelledByText(el),
    labelText: firstLabelText(el),
    text,
    title,
    placeholder,
    implicitLabel: implicitLabelText(el),
    name,
    describedBy,
    id: el.id || "",
    maxLength: 120,
  });

  const disabled =
    ("disabled" in el && Boolean((el as { disabled?: boolean }).disabled)) ||
    el.getAttribute("aria-disabled") === "true";

  const snapshot: DomElementSnapshot = {
    id,
    role,
    tag: tag.slice(0, 24),
    label: labelSource,
    text,
    // No raw values ever leave the content script. Sensitive fields are
    // flagged so the UI / prompt can show them as redacted.
    valueMasked: sensitive || isFormField,
    disabled,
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
  const dialog = composedClosest(el, DIALOG_SELECTOR);
  const dialogName = dialog ? dialogNameFor(dialog) : "";
  let context = nearbyContext(el, ctx);
  if (!context) context = tableContextForElement(el, ctx);
  // aria-describedby hint text disambiguates icon-only / unlabeled controls —
  // on its own when there is no section/table context, or appended to it when
  // the hint differs from the label (twin icon buttons inside one section).
  if (describedBy && describedBy !== labelSource) {
    context = mergeContextWithHint(context, describedBy);
  }
  if (dialog) context = dialogContextFor(dialogName, context);
  if (context) snapshot.context = context;
  if (dialog) snapshot.inDialog = true;
  // Viewport flag is derived from the (rounded) measured rect; the rect itself
  // is not part of the payload — the background never reads geometry, so
  // omitting it shrinks every EXTRACT_DOM message.
  const r = measuredRect ?? el.getBoundingClientRect();
  const rx = Math.round(r.left);
  const ry = Math.round(r.top);
  const rw = Math.round(r.width);
  const rh = Math.round(r.height);
  snapshot.inViewport = ry + rh > 0 && rx + rw > 0 && ry < window.innerHeight && rx < window.innerWidth;
  return snapshot;
}

/** Resolve an id within the element's own tree (document or shadow root). */
function getElementByIdInScope(el: Element, id: string): HTMLElement | null {
  const root = el.getRootNode();
  if (typeof ShadowRoot !== "undefined" && root instanceof ShadowRoot) {
    return root.getElementById(id) as HTMLElement | null;
  }
  if (typeof Document !== "undefined" && root instanceof Document) {
    return root.getElementById(id) as HTMLElement | null;
  }
  return null;
}

/** Text of the elements referenced by aria-labelledby (same tree scope). */
function labelledByText(el: HTMLElement): string {
  const ids = (el.getAttribute("aria-labelledby") ?? "").split(/\s+/).filter(Boolean);
  if (ids.length === 0) return "";
  return ids
    .map((id) => {
      const target = getElementByIdInScope(el, id);
      return target ? target.innerText || target.textContent || "" : "";
    })
    .map((text) => text.replace(/\s+/g, " ").trim())
    .filter(Boolean)
    .join(" ");
}

/** Text of the elements referenced by aria-describedby (same tree scope), ≤120 chars. */
function describedByText(el: HTMLElement): string {
  const ids = (el.getAttribute("aria-describedby") ?? "").split(/\s+/).filter(Boolean);
  if (ids.length === 0) return "";
  return describedByLabel(
    ids.map((id) => {
      const target = getElementByIdInScope(el, id);
      return target ? target.innerText || target.textContent || "" : "";
    }),
  );
}

function isTableCellElement(el: Element): boolean {
  const tag = el.tagName.toLowerCase();
  return tag === "td" || tag === "th";
}

function cellText(el: Element): string {
  const htmlEl = el as HTMLElement;
  return htmlEl.innerText || el.textContent || "";
}

/** Cached `cellText` for one snapshot build (innerText forces layout; read once). */
function cachedCellText(el: Element, ctx?: SnapshotBuildContext): string {
  if (!ctx) return cellText(el);
  const hit = ctx.cellText.get(el);
  if (hit !== undefined) return hit;
  const text = cellText(el);
  ctx.cellText.set(el, text);
  return text;
}

/**
 * Pure: whether a table's caption / accessible name should be repeated in
 * every cell's context. When the page (or shadow root) contains a single
 * table, its name is page-level context the model already has from the title,
 * and repeating it on every element only burns prompt tokens; with two or more
 * tables the caption is what tells them apart, so it is kept.
 */
export function includeTableCaption(tableCount: number): boolean {
  return tableCount > 1;
}

/** Number of <table> elements in the table's own tree scope (document / shadow root). */
function tableCountInScope(table: Element): number {
  const root = table.getRootNode() as ParentNode | null;
  if (root && typeof root.querySelectorAll === "function") {
    return root.querySelectorAll("table").length;
  }
  return 1;
}

/** Cell children of a <tr>, cached per row for one snapshot build. */
function rowCellElements(row: Element, ctx?: SnapshotBuildContext): Element[] {
  const cached = ctx?.rowCells.get(row);
  if (cached) return cached;
  const cells = Array.from(row.children).filter(isTableCellElement);
  ctx?.rowCells.set(row, cells);
  return cells;
}

/**
 * Table-level data computed once per table per snapshot build: `querySelectorAll("tr")`
 * + `indexOf` + header-row scans per cell were O(cells × rows) on large tables.
 */
function tableInfoFor(table: Element, ctx?: SnapshotBuildContext): TableInfo {
  const cached = ctx?.tableInfo.get(table);
  if (cached) return cached;
  const captionEl = table.querySelector("caption");
  const caption = captionEl ? cachedCellText(captionEl, ctx) : "";
  const tableName = includeTableCaption(tableCountInScope(table))
    ? caption || table.getAttribute("aria-label") || ""
    : "";
  const allRows = Array.from(table.querySelectorAll("tr"));
  const rowIndexByRow = new Map<Element, number>();
  allRows.forEach((tr, index) => rowIndexByRow.set(tr, index + 1));
  const theadRow = table.querySelector("thead tr");
  const theadHeaderCells = theadRow ? rowCellElements(theadRow, ctx) : null;
  let firstHeaderOnlyRow: Element | null = null;
  if (!theadRow) {
    firstHeaderOnlyRow =
      allRows.find((tr) => {
        if (tr.children.length === 0) return false;
        const children = Array.from(tr.children);
        return children.every(isTableCellElement) && children.every((c) => c.tagName.toLowerCase() === "th");
      }) ?? null;
  }
  const info: TableInfo = {
    tableName,
    theadHeaderCells,
    firstHeaderOnlyRow,
    firstHeaderOnlyRowCells: firstHeaderOnlyRow ? rowCellElements(firstHeaderOnlyRow, ctx) : null,
    rowIndexByRow,
  };
  ctx?.tableInfo.set(table, info);
  return info;
}

/**
 * Table/grid context for an element inside a <td>/<th>: table caption (or
 * accessible name, only when the scope has multiple tables) + row header +
 * column header at the cell's column index (fallback: the control's
 * aria-label, then "Column <letter>").
 */
function tableContextForElement(el: HTMLElement, ctx?: SnapshotBuildContext): string {
  const cell = composedClosest(el, "td, th");
  if (!cell) return "";
  const table = composedClosest(cell, "table");
  if (!table) return "";
  const row = composedParentElement(cell);
  if (!row || row.tagName.toLowerCase() !== "tr") return "";
  const rowCells = rowCellElements(row, ctx);
  const columnPosition = rowCells.indexOf(cell);
  if (columnPosition < 0) return "";

  const info = tableInfoFor(table, ctx);
  const rowHeader = rowCells.find(
    (candidate) => candidate !== cell && candidate.tagName.toLowerCase() === "th",
  );
  const rowLabel = rowHeader ? cachedCellText(rowHeader, ctx) : "";

  // Column header: thead's first row, else a header-only row that isn't this row.
  const headerCells =
    info.theadHeaderCells ??
    (info.firstHeaderOnlyRow && info.firstHeaderOnlyRow !== row ? info.firstHeaderOnlyRowCells : null);
  let columnHeader = "";
  if (headerCells) {
    const headerCell = headerCells[columnPosition];
    if (headerCell) columnHeader = cachedCellText(headerCell, ctx);
  }

  const rowIndex = info.rowIndexByRow.get(row) ?? 0;
  return tableContextForCell({
    caption: info.tableName,
    rowLabel,
    columnHeader,
    cellLabel: el.getAttribute("aria-label") ?? "",
    rowIndex,
    columnIndex: columnPosition + 1,
  });
}

/** Container heading data, cached per container for one snapshot build. */
function containerInfoFor(container: Element, ctx?: SnapshotBuildContext): ContainerInfo {
  const cached = ctx?.containerInfo.get(container);
  if (cached) return cached;
  const info: ContainerInfo = {
    headingTexts: Array.from(container.querySelectorAll("h1, h2, h3, h4, legend")).map(
      (heading) => (heading as HTMLElement).innerText || heading.textContent || "",
    ),
    containerAria: container.getAttribute("aria-label") ?? "",
    ariaLabelNodes: Array.from(container.querySelectorAll("[aria-label]")).map((node) => ({
      node,
      label: node.getAttribute("aria-label") ?? "",
    })),
  };
  ctx?.containerInfo.set(container, info);
  return info;
}

/** Short disambiguating context: nearest enclosing section/form heading, legend, or aria-label. */
function nearbyContext(el: HTMLElement, ctx?: SnapshotBuildContext): string {
  const container = composedClosest(
    el,
    "form, section, fieldset, dialog, [role='dialog'], [role='group']",
  );
  if (!container) return "";
  const info = containerInfoFor(container, ctx);
  const otherAriaLabels = info.ariaLabelNodes
    .filter((entry) => entry.node !== el)
    .map((entry) => entry.label);
  return pickNearbyContext({
    headingTexts: info.headingTexts,
    containerAriaLabel: info.containerAria || null,
    otherAriaLabels,
  });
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
    snapshot.inDialog ?? false,
  ]);
}

/**
 * Pure: deterministic 64-bit-ish signature hash of a full snapshot (element
 * count + each element's {@link signatureOf}). Excludes ids and geometry, so
 * scroll-only jitter does not change it, while any change to role/tag/type/
 * label/text/placeholder/disabled/valueMasked/autocomplete/checked/
 * selectedOption/options does. Used to detect actions with no visible DOM
 * change (pre-step vs post-step snapshot).
 */
export function hashSnapshotSignatures(snapshots: readonly DomElementSnapshot[]): string {
  const input = `${snapshots.length}\u0000${snapshots.map(signatureOf).join("\u0001")}`;
  let h1 = 0xdeadbeef ^ input.length;
  let h2 = 0x41c6ce57 ^ input.length;
  for (let i = 0; i < input.length; i++) {
    const ch = input.charCodeAt(i);
    h1 = Math.imul(h1 ^ ch, 2654435761);
    h2 = Math.imul(h2 ^ ch, 1597334677);
  }
  h1 = Math.imul(h1 ^ (h1 >>> 16), 2246822507) ^ Math.imul(h2 ^ (h2 >>> 13), 3266489909);
  h2 = Math.imul(h2 ^ (h2 >>> 16), 2246822507) ^ Math.imul(h1 ^ (h1 >>> 13), 3266489909);
  return (4294967296 * (2097151 & h2) + (h1 >>> 0)).toString(16).padStart(16, "0");
}

/**
 * Pure: score an element's rect for snapshot ranking. Elements intersecting
 * the viewport sort first (0), then by normalised distance from the viewport
 * centre; offscreen elements add 1000 so they only fill remaining slots.
 */
export function scoreRect(
  rect: RectLike,
  viewportWidth: number,
  viewportHeight: number,
): number {
  const intersects =
    rect.bottom > 0 && rect.right > 0 && rect.top < viewportHeight && rect.left < viewportWidth;
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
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

/**
 * Pure-ish memoized ancestor walk: true when any composed-tree ancestor of
 * `el` satisfies `isInteractive`. Results are cached per ancestor node in
 * `cache` (an interactive node itself is never cached as having an interactive
 * ancestor), so a page with many controls under the same wrappers walks each
 * ancestor chain once instead of running a selector match per ancestor per
 * candidate.
 */
export function memoizedHasInteractiveAncestor<N>(
  el: N,
  isInteractive: (node: N) => boolean,
  parentOf: (node: N) => N | null,
  cache: Map<N, boolean>,
): boolean {
  let parent = parentOf(el);
  const path: N[] = [];
  let result = false;
  while (parent !== null) {
    const cached = cache.get(parent);
    if (cached !== undefined) {
      result = cached;
      break;
    }
    if (isInteractive(parent)) {
      result = true;
      break;
    }
    path.push(parent);
    parent = parentOf(parent);
  }
  for (const node of path) cache.set(node, result);
  return result;
}

/**
 * Collect interactive elements from the document AND every open shadow root.
 * The overlay host is skipped entirely (its internal UI is never page content).
 *
 * Candidates come from one native `querySelectorAll(INTERACTIVE_SELECTOR)`
 * (C++ side) instead of `*` + a JS `matches()` call per node; a separate cheap
 * pass only looks for open shadow hosts to recurse into.
 */
function collectInteractives(root: Document | ShadowRoot, out: HTMLElement[]): void {
  for (const el of root.querySelectorAll<HTMLElement>(INTERACTIVE_SELECTOR)) {
    out.push(el);
  }
  for (const el of root.querySelectorAll<HTMLElement>("*")) {
    if (el.localName === OVERLAY_HOST_TAG) continue;
    const shadow = el.shadowRoot;
    if (shadow) collectInteractives(shadow, out);
  }
}

function buildSnapshots(): {
  snapshots: DomElementSnapshot[];
  signatureById: Map<number, string>;
} {
  const vw = window.innerWidth;
  const vh = window.innerHeight;
  const all: HTMLElement[] = [];
  collectInteractives(document, all);
  const ancestorCache: AncestorDescriptorCache = new WeakMap();
  const interactiveSet = new WeakSet<Element>();
  for (const el of all) interactiveSet.add(el);
  const isInteractive = (node: Element): boolean => interactiveSet.has(node);
  const interactiveAncestorCache = new Map<Element, boolean>();
  const ctx = createSnapshotBuildContext();
  const candidates: Array<{ el: HTMLElement; rect: RectLike }> = [];
  for (const el of all) {
    // One layout read per candidate, reused for scoring and snapshot geometry.
    const rect = visibilityRect(el, ancestorCache);
    if (!rect) continue;
    const tag = el.localName || el.tagName.toLowerCase();
    if (
      shouldSkipNestedInteractive(
        tag,
        memoizedHasInteractiveAncestor(el, isInteractive, composedParentElement, interactiveAncestorCache),
      )
    ) {
      continue;
    }
    candidates.push({ el, rect });
  }
  candidates.sort((a, b) => scoreRect(a.rect, vw, vh) - scoreRect(b.rect, vw, vh));
  const chosen = candidates.slice(0, MAX_ELEMENTS);

  const snapshots: DomElementSnapshot[] = [];
  const signatureById = new Map<number, string>();
  for (const { el, rect } of chosen) {
    const id = getOrAssignId(el);
    const snapshot = toSnapshot(el, id, rect, ctx);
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
    snapshotGen: snapshotGeneration,
  };
}

/** Full snapshot (isDelta: false). Resets delta baseline and bumps generation. */
export function extractFullSnapshot(): DomSnapshotPayload {
  const { snapshots, signatureById } = buildSnapshots();
  lastSignatureById = signatureById;
  snapshotGeneration += 1;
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

  snapshotGeneration += 1;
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
