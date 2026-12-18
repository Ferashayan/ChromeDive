import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import { resolveElement } from "./domExtractor";
import type { OverlayApi, OverlayShowPayload } from "./executor";
import type { OverlayTone } from "./schema";

/**
 * Shadow DOM overlay (mounted by `entrypoints/content.ts` via
 * `createShadowRootUi`). Renders:
 *  1. a pulsing highlight ring around the live target element,
 *  2. a lightweight SVG connector arrow from badge to target,
 *  3. a compact bilingual (AR RTL / EN LTR) callout pill with step counter
 *     and risk badge when paused by the Safety Gate.
 *
 * Scroll-drift prevention: we never cache coordinates — only the target id
 * (resolved through the WeakRef registry). The element's
 * `getBoundingClientRect()` is recomputed every animation frame, plus on
 * capture-phase `scroll` and `resize`, until the overlay is cleared.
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

function getSnapshot(): OverlayState | null {
  return currentState;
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
/*  Component                                                                 */
/* -------------------------------------------------------------------------- */

export function OverlayRoot() {
  const state = useSyncExternalStore(subscribe, getSnapshot, getSnapshot);
  const [rect, setRect] = useState<LiveRect | null>(null);
  const [viewport, setViewport] = useState<{ width: number; height: number }>(() => ({
    width: window.innerWidth,
    height: window.innerHeight,
  }));
  const [badgeSize, setBadgeSize] = useState<BadgeSize>({ width: 240, height: 84 });
  const badgeRef = useRef<HTMLDivElement | null>(null);

  const targetId = state?.targetId ?? null;

  // Track the target's live bounding rect every frame while a step is shown.
  useEffect(() => {
    if (targetId === null) {
      setRect((prev) => (prev === null ? prev : null));
      return;
    }
    let rafId = 0;
    let cancelled = false;

    const measure = (): void => {
      const el = resolveElement(targetId);
      if (!el) {
        setRect((prev) => (prev === null ? prev : null));
        return;
      }
      const r = el.getBoundingClientRect();
      const next: LiveRect = { left: r.left, top: r.top, width: r.width, height: r.height };
      setRect((prev) => (rectsAlmostEqual(prev, next) ? prev : next));
    };

    const onResize = (): void => {
      setViewport({ width: window.innerWidth, height: window.innerHeight });
      measure();
    };

    const loop = (): void => {
      if (cancelled) return;
      measure();
      rafId = requestAnimationFrame(loop);
    };

    measure();
    rafId = requestAnimationFrame(loop);
    // Capture-phase scroll catches scrolls inside nested scroll containers too.
    window.addEventListener("scroll", measure, true);
    window.addEventListener("resize", onResize);
    return () => {
      cancelled = true;
      cancelAnimationFrame(rafId);
      window.removeEventListener("scroll", measure, true);
      window.removeEventListener("resize", onResize);
    };
  }, [targetId]);

  // Keep viewport dimensions fresh even when there is no target.
  useEffect(() => {
    const onResize = (): void =>
      setViewport({ width: window.innerWidth, height: window.innerHeight });
    window.addEventListener("resize", onResize);
    return () => window.removeEventListener("resize", onResize);
  }, []);

  // Measure the badge so placement + arrow anchor use real px dimensions.
  useLayoutEffect(() => {
    const el = badgeRef.current;
    if (!el) return;
    const width = el.offsetWidth;
    const height = el.offsetHeight;
    setBadgeSize((prev) =>
      Math.abs(prev.width - width) < 0.5 && Math.abs(prev.height - height) < 0.5
        ? prev
        : { width, height },
    );
  }, [state, rect, viewport]);

  if (!state) return null;

  const tone: OverlayTone = state.tone;
  const step = state.step;
  const showRiskBadge =
    tone === "confirm" || step.riskLevel === "high" || step.type === "ask_confirm";
  const riskLabel = step.riskLevel === "high" ? "HIGH RISK" : "CONFIRM";
  const layout = computeBadgeLayout(rect, viewport, badgeSize);

  const ring = rect
    ? {
        left: rect.left - RING_PADDING,
        top: rect.top - RING_PADDING,
        width: rect.width + RING_PADDING * 2,
        height: rect.height + RING_PADDING * 2,
      }
    : null;

  // Arrow geometry: from badge anchor to the center of the target rect.
  let arrow: { line: string; head: string } | null = null;
  if (rect && ring && layout.placement !== "floating") {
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

  const color = TONE_COLORS[tone];
  const toneLabel = TONE_LABELS[tone];

  return (
    <div className="cd-root" data-tone={tone} aria-live="polite">
      {ring ? (
        <div
          className={`cd-ring cd-ring--${tone}`}
          style={{
            left: `${ring.left}px`,
            top: `${ring.top}px`,
            width: `${ring.width}px`,
            height: `${ring.height}px`,
          }}
        />
      ) : null}

      {arrow ? (
        <svg
          className="cd-arrow"
          width={viewport.width}
          height={viewport.height}
          viewBox={`0 0 ${viewport.width} ${viewport.height}`}
          aria-hidden="true"
        >
          <path
            d={arrow.line}
            fill="none"
            stroke={color}
            strokeWidth={2.5}
            strokeLinecap="round"
            strokeDasharray="6 5"
          />
          <polygon points={arrow.head} fill={color} />
        </svg>
      ) : null}

      <div
        ref={badgeRef}
        className={`cd-badge cd-badge--${tone}`}
        style={{ left: `${layout.left}px`, top: `${layout.top}px` }}
        role="status"
      >
        <div className="cd-badge__top">
          <span className="cd-step-pill">
            {state.stepIndex + 1}/{state.totalSteps}
          </span>
          <span className={`cd-tone-dot cd-tone-dot--${tone}`} />
          <span>
            <span className="cd-ltr">ChromeDive · {toneLabel.en}</span>
            {" · "}
            <span className="cd-ar">{toneLabel.ar}</span>
          </span>
          {showRiskBadge ? (
            <span className={`cd-risk${step.riskLevel === "high" ? " cd-risk--high" : ""}`}>
              ⚠ {riskLabel}
            </span>
          ) : null}
        </div>
        <p className="cd-line cd-ar" dir="rtl" lang="ar">
          {step.instructionAr}
        </p>
        <p className="cd-line cd-line--sub cd-ltr" dir="ltr" lang="en">
          {step.instructionEn}
        </p>
      </div>
    </div>
  );
}
