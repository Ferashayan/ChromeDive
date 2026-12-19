import { browser } from "wxt/browser";
import { widgetStatusLine } from "@lib/voice";

/**
 * Floating on-page widget (Skydive-style): a small orb + a one-sentence status
 * pill rendered inside the same Shadow DOM root as the step overlay.
 *
 * It is HIDDEN until the background sends SHOW_WIDGET (toolbar-icon click), so
 * eval runs and background plan execution are never affected by it.
 * Actions are forwarded to the background as WIDGET_ACTION messages; the orb
 * toggles the compact voice-bar window (speech + TTS live in an extension page).
 *
 * Arch note (r25): plain DOM (no React) — see overlay.tsx for why. Same class
 * names / structure / ARIA as the previous React tree.
 */

export interface WidgetState {
  visible: boolean;
  state: string;
  mode: "guide" | "act";
  language: "en" | "ar";
  sentenceEn: string;
  sentenceAr: string;
  pending: boolean;
  listening: boolean;
  transcript: string;
}

const INITIAL: WidgetState = {
  visible: false,
  state: "IDLE",
  mode: "guide",
  language: "en",
  sentenceEn: "Ready.",
  sentenceAr: "جاهز.",
  pending: false,
  listening: false,
  transcript: "",
};

let current: WidgetState = INITIAL;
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

export const widgetController = {
  show(): void {
    current = { ...current, visible: true };
    emit();
  },
  hide(): void {
    current = { ...current, visible: false, pending: false };
    emit();
  },
  setStateUpdate(update: {
    state: string;
    mode: "guide" | "act";
    language: "en" | "ar";
    sentenceEn: string;
    sentenceAr: string;
    pending: boolean;
  }): void {
    current = { ...current, ...update };
    emit();
  },
  setVoice(update: { listening: boolean; transcript: string }): void {
    current = { ...current, listening: update.listening, transcript: update.transcript };
    emit();
  },
  reset(): void {
    current = INITIAL;
    emit();
  },
};

function act(action: "toggle_voice" | "approve" | "skip" | "cancel" | "open_panel" | "hide"): void {
  void browser.runtime.sendMessage({ type: "WIDGET_ACTION", action }).catch(() => {
    /* background asleep or tab closing — ignore */
  });
}

const SVG_NS = "http://www.w3.org/2000/svg";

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

function micIcon(): SVGSVGElement {
  const svg = document.createElementNS(SVG_NS, "svg");
  svg.setAttribute("width", "22");
  svg.setAttribute("height", "22");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("fill", "none");
  svg.setAttribute("aria-hidden", "true");
  const rect = document.createElementNS(SVG_NS, "rect");
  rect.setAttribute("x", "9");
  rect.setAttribute("y", "3");
  rect.setAttribute("width", "6");
  rect.setAttribute("height", "11");
  rect.setAttribute("rx", "3");
  rect.setAttribute("fill", "currentColor");
  const path = document.createElementNS(SVG_NS, "path");
  path.setAttribute("d", "M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3");
  path.setAttribute("stroke", "currentColor");
  path.setAttribute("stroke-width", "2");
  path.setAttribute("stroke-linecap", "round");
  svg.append(rect, path);
  return svg;
}

/**
 * Mount the floating widget into `container` (the Shadow Root UI container).
 * Returns an unmount function.
 */
export function mountWidget(container: HTMLElement): () => void {
  let destroyed = false;

  const root = make("div", "cd-widget");
  const orb = make("button", "cd-orb");
  orb.type = "button";
  orb.addEventListener("click", () => act("toggle_voice"));
  orb.append(micIcon());

  const panel = make("div", "cd-widget-panel");
  const sentence = make("p", "cd-widget-sentence");
  sentence.setAttribute("role", "status");
  sentence.setAttribute("aria-live", "polite");

  const actions = make("div", "cd-widget-actions");
  const approveBtn = make("button", "cd-widget-btn cd-widget-btn--ok");
  approveBtn.type = "button";
  approveBtn.addEventListener("click", () => act("approve"));
  const skipBtn = make("button", "cd-widget-btn");
  skipBtn.type = "button";
  skipBtn.addEventListener("click", () => act("skip"));
  const cancelBtn = make("button", "cd-widget-btn cd-widget-btn--danger");
  cancelBtn.type = "button";
  cancelBtn.addEventListener("click", () => act("cancel"));
  actions.append(approveBtn, skipBtn, cancelBtn);

  const meta = make("div", "cd-widget-meta");
  const modeLabel = make("span", "cd-widget-mode");
  const panelBtn = make("button", "cd-widget-link");
  panelBtn.type = "button";
  panelBtn.addEventListener("click", () => act("open_panel"));
  const closeBtn = make("button", "cd-widget-close", "✕");
  closeBtn.type = "button";
  closeBtn.addEventListener("click", () => act("hide"));
  meta.append(modeLabel, panelBtn, closeBtn);

  panel.append(sentence, meta);
  root.append(orb, panel);
  root.style.display = "none";
  container.append(root);

  let actionsAttached = false;

  const render = (): void => {
    if (destroyed) return;
    const s = current;
    if (!s.visible) {
      root.style.display = "none";
      return;
    }
    root.style.display = "";
    const arabic = s.language === "ar";
    const busy = ["PERCEIVING", "PLANNING", "EXECUTING", "VERIFYING"].includes(s.state);
    const confirm = s.pending && s.state === "AWAITING_CONFIRM";
    const text = widgetStatusLine({
      listening: s.listening,
      transcript: s.transcript,
      sentence: arabic ? s.sentenceAr : s.sentenceEn,
      listeningLabel: arabic ? "أستمع…" : "Listening…",
    });
    const orbClass = [
      "cd-orb",
      s.listening ? "cd-orb--listening" : "",
      busy ? "cd-orb--busy" : "",
      confirm ? "cd-orb--confirm" : "",
    ]
      .filter(Boolean)
      .join(" ");

    root.setAttribute("dir", arabic ? "rtl" : "ltr");
    orb.className = orbClass;
    orb.setAttribute("aria-label", arabic ? "الميكروفون — اضغط للتحدث" : "Microphone — click to speak");
    orb.setAttribute("title", arabic ? "تحدّث مع ChromeDive" : "Talk to ChromeDive");
    sentence.textContent = text;

    if (confirm && !actionsAttached) {
      // Confirm actions sit between the sentence and the meta row.
      panel.insertBefore(actions, meta);
      actionsAttached = true;
    } else if (!confirm && actionsAttached) {
      panel.removeChild(actions);
      actionsAttached = false;
    }
    if (confirm) {
      approveBtn.textContent = arabic ? "موافقة" : "Approve";
      skipBtn.textContent = arabic ? "تخطي" : "Skip";
      cancelBtn.textContent = arabic ? "إلغاء" : "Cancel";
    }

    modeLabel.textContent = s.mode === "guide" ? (arabic ? "أرشدني" : "Guide") : arabic ? "نفّذ عني" : "Act";
    panelBtn.textContent = arabic ? "اللوحة" : "Panel";
    closeBtn.setAttribute("aria-label", arabic ? "إخفاء" : "Hide");
  };

  const unsubscribe = subscribe(render);
  render();

  return () => {
    destroyed = true;
    unsubscribe();
    root.remove();
  };
}
