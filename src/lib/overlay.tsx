import { resolveElement } from "./domExtractor";
import type { OverlayApi, OverlayShowPayload } from "./executor";
import type { OverlayTone } from "./schema";

/**
 * Shadow DOM overlay (mounted by `entrypoints/content.ts`).
 * Renders:
 *  1. a pulsing highlight ring around the live target element,
 *  2. a lightweight SVG connector arrow from badge to target,
 *  3. a compact bilingual (AR RTL / EN LTR) callout pill with step counter
 *     and risk badge when paused by the Safety Gate.
 *
 * Scroll-drift prevention: we never cache coordinates — only the target id
 * (resolved through the WeakRef registry). The element's
 * `getBoundingClientRect()` is recomputed every animation frame, plus on
 * capture-phase `scroll` and `resize`, until the overlay is cleared.
 *
 * Arch note (r25): this module is plain DOM (no React) so the runtime-injected
 * content script does not ship React + react-dom (~218 kB) — the bundle is
 * compiled by Chrome on every fresh-tab injection, so its size is latency.
 * The rendered DOM structure / class names / ARIA match the previous React
 * tree exactly (overlay.css is unchanged).
 */

export type OverlayState = OverlayShowPayload;

let currentState: OverlayState | null = null;
const listeners = new Set<() => void>();

function emit(): void {
  for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export const overlayController: OverlayApi & { getState(): OverlayState | null } = {
  showStep(payload: OverlayShowPayload): void {
    currentState = payload;
    emit();
  },
  clear(): void {
    if (currentState === null) return;
    currentState = null;
    emit();
  },
  getState(): OverlayState | null {
    return currentState;
  },
};

/* -------------------------------------------------------------------------- */
/*  Geometry helpers (pure, px)                                               */
/* -------------------------------------------------------------------------- */

interface LiveRect {
  left: number;
  top: number;
  width: number;
  height: number;
}

interface BadgeSize {
  width: number;
  height: number;
}

const EDGE_MARGIN = 12;
const RING_PADDING = 6;
const BADGE_GAP = 14;
const ARROW_SPACE = 26;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), Math.max(min, max));
}

function rectsAlmostEqual(a: LiveRect | null, b: LiveRect): boolean {
  if (!a) return false;
  return (
    Math.abs(a.left - b.left) < 0.5 &&
    Math.abs(a.top - b.top) < 0.5 &&
    Math.abs(a.width - b.width) < 0.5 &&
    Math.abs(a.height - b.height) < 0.5
  );
}

const TONE_COLORS: Record<OverlayTone, string> = {
  guide: "#22d3ee",
  act: "#34d399",
  confirm: "#f59e0b",
};

const TONE_LABELS: Record<OverlayTone, { en: string; ar: string }> = {
  guide: { en: "Guide", ar: "إرشاد" },
  act: { en: "Act", ar: "تنفيذ" },
  confirm: { en: "Confirm", ar: "تأكيد" },
};

interface BadgeLayout {
  left: number;
  top: number;
  placement: "top" | "bottom" | "floating";
  anchorX: number;
  anchorY: number;
}

function computeBadgeLayout(
  rect: LiveRect | null,
  viewport: { width: number; height: number },
  badge: BadgeSize,
): BadgeLayout {
  // No live target: float the badge at the bottom center of the viewport.
  if (!rect) {
    const left = clamp((viewport.width - badge.width) / 2, EDGE_MARGIN, viewport.width - badge.width - EDGE_MARGIN);
    const top = Math.max(EDGE_MARGIN, viewport.height - badge.height - 20);
    return { left, top, placement: "floating", anchorX: left + badge.width / 2, anchorY: top };
  }

  let placement: "top" | "bottom" = "top";
  let top = rect.top - BADGE_GAP - ARROW_SPACE - badge.height;
  if (top < EDGE_MARGIN) {
    placement = "bottom";
    top = rect.top + rect.height + BADGE_GAP + ARROW_SPACE;
  }
  top = clamp(top, EDGE_MARGIN, viewport.height - badge.height - EDGE_MARGIN);

  const centered = rect.left + rect.width / 2 - badge.width / 2;
  const left = clamp(centered, EDGE_MARGIN, viewport.width - badge.width - EDGE_MARGIN);

  const anchorX = left + badge.width / 2;
  const anchorY = placement === "top" ? top + badge.height : top;
  return { left, top, placement, anchorX, anchorY };
}

/* -------------------------------------------------------------------------- */
/*  Vanilla DOM renderer                                                      */
/* -------------------------------------------------------------------------- */

function make<K extends keyof HTMLElementTagNameMap>(
  tag: K,
  className?: string,
  text?: string,
): HTMLElementTagNameMap[K] {
  const node = document.createElement(tag);
  if (className) node.className = className;
  if (text !== undefined) node.textContent = text;
  return node;
}

const SVG_NS = "http://www.w3.org/2000/svg";

/**
 * Mount the overlay into `container` (the Shadow Root UI container).
 * Returns an unmount function that removes listeners and DOM.
 */
export function mountOverlay(container: HTMLElement): () => void {
  const root = make("div", "cd-root");
  root.setAttribute("aria-live", "polite");

  const ring = make("div", "cd-ring");
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("class", "cd-arrow");
  svg.setAttribute("aria-hidden", "true");
  const arrowLine = document.createElementNS(SVG_NS, "path");
  arrowLine.setAttribute("fill", "none");
  arrowLine.setAttribute("stroke-width", "2.5");
  arrowLine.setAttribute("stroke-linecap", "round");
  arrowLine.setAttribute("stroke-dasharray", "6 5");
  const arrowHead = document.createElementNS(SVG_NS, "polygon");
  svg.append(arrowLine, arrowHead);

  const badge = make("div", "cd-badge");
  badge.setAttribute("role", "status");
  const badgeTop = make("div", "cd-badge__top");
  const stepPill = make("span", "cd-step-pill");
  const toneDot = make("span", "cd-tone-dot");
  const toneWrap = make("span");
  const toneEn = make("span", "cd-ltr");
  const toneAr = make("span", "cd-ar");
  const risk = make("span", "cd-risk");
  toneWrap.append(toneEn, document.createTextNode(" · "), toneAr);
  badgeTop.append(stepPill, toneDot, toneWrap);
  const lineAr = make("p", "cd-line cd-ar");
  lineAr.setAttribute("dir", "rtl");
  lineAr.setAttribute("lang", "ar");
  const lineEn = make("p", "cd-line cd-line--sub cd-ltr");
  lineEn.setAttribute("dir", "ltr");
  lineEn.setAttribute("lang", "en");
  badge.append(badgeTop, lineAr, lineEn);

  root.append(ring, svg, badge);
  root.style.display = "none";
  container.append(root);

  let rect: LiveRect | null = null;
  let viewport = { width: window.innerWidth, height: window.innerHeight };
  let badgeSize: BadgeSize = { width: 240, height: 84 };
  let shownTone: OverlayTone | null = null;
  let shownRisk: string | null = null;
  let rafId = 0;
  let trackingTargetId: number | null = null;
  let destroyed = false;

  const measureBadge = (): void => {
    const width = badge.offsetWidth;
    const height = badge.offsetHeight;
    if (Math.abs(badgeSize.width - width) >= 0.5 || Math.abs(badgeSize.height - height) >= 0.5) {
      badgeSize = { width, height };
    }
  };

  const render = (): void => {
    if (destroyed) return;
    const state = currentState;
    if (!state) {
      root.style.display = "none";
      return;
    }
    root.style.display = "";
    const tone: OverlayTone = state.tone;
    const step = state.step;
    root.dataset.tone = tone;
    const showRiskBadge = tone === "confirm" || step.riskLevel === "high" || step.type === "ask_confirm";
    const riskLabel = step.riskLevel === "high" ? "HIGH RISK" : "CONFIRM";

    if (shownTone !== tone) {
      shownTone = tone;
      ring.className = `cd-ring cd-ring--${tone}`;
      badge.className = `cd-badge cd-badge--${tone}`;
      toneDot.className = `cd-tone-dot cd-tone-dot--${tone}`;
      arrowLine.setAttribute("stroke", TONE_COLORS[tone]);
      arrowHead.setAttribute("fill", TONE_COLORS[tone]);
    }
    const toneLabel = TONE_LABELS[tone];
    toneEn.textContent = `ChromeDive · ${toneLabel.en}`;
    toneAr.textContent = toneLabel.ar;
    stepPill.textContent = `${state.stepIndex + 1}/${state.totalSteps}`;
    lineAr.textContent = step.instructionAr;
    lineEn.textContent = step.instructionEn;

    const riskKey = showRiskBadge ? riskLabel : "";
    if (shownRisk !== riskKey) {
      shownRisk = riskKey;
      if (showRiskBadge) {
        risk.className = `cd-risk${step.riskLevel === "high" ? " cd-risk--high" : ""}`;
        risk.textContent = `⚠ ${riskLabel}`;
        if (risk.parentNode !== badgeTop) badgeTop.append(risk);
      } else if (risk.parentNode === badgeTop) {
        badgeTop.removeChild(risk);
      }
    }

    // Measure the badge after content changes (mirrors React's useLayoutEffect,
    // which re-ran on every state / rect / viewport change).
    measureBadge();

    const layout = computeBadgeLayout(rect, viewport, badgeSize);
    badge.style.left = `${layout.left}px`;
    badge.style.top = `${layout.top}px`;

    if (rect) {
      ring.style.display = "";
      ring.style.left = `${rect.left - RING_PADDING}px`;
      ring.style.top = `${rect.top - RING_PADDING}px`;
      ring.style.width = `${rect.width + RING_PADDING * 2}px`;
      ring.style.height = `${rect.height + RING_PADDING * 2}px`;
    } else {
      ring.style.display = "none";
    }

    // Arrow geometry: from badge anchor to the center of the target rect.
    let arrow: { line: string; head: string } | null = null;
    if (rect && layout.placement !== "floating") {
      const tx = rect.left + rect.width / 2;
      const ty = rect.top + rect.height / 2;
      const ax = layout.anchorX;
      const ay = layout.anchorY;
      const dx = tx - ax;
      const dy = ty - ay;
      const len = Math.hypot(dx, dy);
      if (len > 18) {
        const ux = dx / len;
        const uy = dy / len;
        const headLength = 12;
        const headWidth = 6;
        const baseX = tx - ux * headLength;
        const baseY = ty - uy * headLength;
        const perpX = -uy;
        const perpY = ux;
        arrow = {
          line: `M ${ax.toFixed(1)} ${ay.toFixed(1)} L ${baseX.toFixed(1)} ${baseY.toFixed(1)}`,
          head: `${tx.toFixed(1)},${ty.toFixed(1)} ${(baseX + perpX * headWidth).toFixed(1)},${(baseY + perpY * headWidth).toFixed(1)} ${(baseX - perpX * headWidth).toFixed(1)},${(baseY - perpY * headWidth).toFixed(1)}`,
        };
      }
    }
    if (arrow) {
      svg.style.display = "";
      svg.setAttribute("width", String(viewport.width));
      svg.setAttribute("height", String(viewport.height));
      svg.setAttribute("viewBox", `0 0 ${viewport.width} ${viewport.height}`);
      arrowLine.setAttribute("d", arrow.line);
      arrowHead.setAttribute("points", arrow.head);
    } else {
      svg.style.display = "none";
    }
  };

  const measureTarget = (): void => {
    const id = trackingTargetId;
    if (id === null) return;
    const target = resolveElement(id);
    if (!target) {
      if (rect !== null) {
        rect = null;
        render();
      }
      return;
    }
    const r = target.getBoundingClientRect();
    const next: LiveRect = { left: r.left, top: r.top, width: r.width, height: r.height };
    if (!rectsAlmostEqual(rect, next)) {
      rect = next;
      render();
    }
  };

  const stopTracking = (): void => {
    if (trackingTargetId === null) return;
    trackingTargetId = null;
    if (rafId) cancelAnimationFrame(rafId);
    rafId = 0;
    window.removeEventListener("scroll", onScroll, true);
    window.removeEventListener("resize", onResize);
  };

  const loop = (): void => {
    if (destroyed || trackingTargetId === null) return;
    measureTarget();
    rafId = requestAnimationFrame(loop);
  };

  function onScroll(): void {
    measureTarget();
  }

  function onResize(): void {
    viewport = { width: window.innerWidth, height: window.innerHeight };
    measureTarget();
    render();
  }

  const onViewportResize = (): void => {
    viewport = { width: window.innerWidth, height: window.innerHeight };
    render();
  };

  const syncTracking = (): void => {
    const targetId = currentState?.targetId ?? null;
    if (targetId === trackingTargetId) return;
    stopTracking();
    rect = null;
    if (targetId !== null) {
      trackingTargetId = targetId;
      window.addEventListener("scroll", onScroll, true);
      window.addEventListener("resize", onResize);
      measureTarget();
      rafId = requestAnimationFrame(loop);
    }
  };

  const onState = (): void => {
    if (destroyed) return;
    syncTracking();
    render();
  };

  window.addEventListener("resize", onViewportResize);
  const unsubscribe = subscribe(onState);
  onState();

  return () => {
    destroyed = true;
    unsubscribe();
    stopTracking();
    window.removeEventListener("resize", onViewportResize);
    root.remove();
  };
}
