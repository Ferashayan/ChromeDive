import { browser } from "wxt/browser";
import { createShadowRootUi } from "wxt/utils/content-script-ui/shadow-root";
import { defineContentScript } from "wxt/utils/define-content-script";
import {
  extractElementMeta,
  extractFullSnapshot,
  getSnapshotGeneration,
  hashSnapshotSignatures,
  resolveElement,
  setDeltaTracking,
} from "@lib/domExtractor";
import { executeStep } from "@lib/executor";
import { mountOverlay, overlayController } from "@lib/overlay";
import { mountWidget, widgetController } from "@lib/widget";
import "@lib/overlay.css";
import { parseBgToContent, type BgToContentMessage } from "@lib/contentMessages";
import type { ContentToBgMessage } from "@lib/schema";

declare global {
  // eslint-disable-next-line no-var
  var __chromediveContentActive: boolean | undefined;
}

/**
 * ChromeDive runtime-injected content script.
 *
 * `registration: "runtime"` + no `matches` => WXT does NOT add it to
 * `manifest.content_scripts` and it is never auto-injected on `<all_urls>`.
 * The background service worker lazily injects `/content-scripts/content.js`
 * via `browser.scripting.executeScript` when the user invokes ChromeDive on
 * the active tab.
 *
 * `cssInjectionMode: "ui"` => the imported overlay stylesheet is bundled to
 * `/content-scripts/content.css` and loaded into the Shadow Root by
 * `createShadowRootUi` — no `scripting.insertCSS` needed, and host page CSS
 * (or rem scaling) can never affect the overlay.
 */

/**
 * Lazily created Shadow DOM UI (overlay + floating widget). Creating it costs a
 * CSS fetch + shadow-root setup, which perception/EXTRACT_DOM never needs, so
 * it is deferred to the first SHOW_STEP / SHOW_WIDGET message.
 */
let ensureUi: (() => Promise<void>) | null = null;

function requestUi(): void {
  if (!ensureUi) return;
  void ensureUi().catch(() => {
    /* UI mount failed (e.g. no body) — messaging/extraction still work */
  });
}

async function handleMessage(raw: unknown): Promise<unknown> {
  const msg: BgToContentMessage | null = parseBgToContent(raw);
  if (!msg) return { ok: false, error: "INVALID_MESSAGE" };

  switch (msg.type) {
    case "PING":
      return { ok: true, pong: true };

    case "EXTRACT_DOM": {
      const payload = extractFullSnapshot();
      return { ok: true, payload };
    }

    case "RESOLVE_TARGET": {
      const snapshotGen = getSnapshotGeneration();
      const el = resolveElement(msg.targetId);
      if (!el) {
        return { ok: true, resolution: { exists: false, connected: false }, meta: null, snapshotGen };
      }
      return {
        ok: true,
        resolution: { exists: true, connected: el.isConnected },
        meta: extractElementMeta(el),
        snapshotGen,
      };
    }

    case "SHOW_STEP": {
      overlayController.showStep({
        stepIndex: msg.stepIndex,
        totalSteps: msg.totalSteps,
        step: msg.step,
        tone: msg.tone,
        targetId: msg.targetId,
      });
      requestUi();
      return { ok: true };
    }

    case "EXECUTE_ACTION": {
      // Fast-act: for mutating steps, compute the pre-action DOM signature
      // hash in-process right before acting (the same value the background's
      // separate pre-step EXTRACT_DOM produced) and return it with the result.
      // Saves one background<->content round trip + Zod parse per click/type
      // step; the snapshot also refreshes the element registry first, so the
      // target is resolved against fresh state.
      const mutatesPage = msg.step.type === "click" || msg.step.type === "type";
      let preHash: string | null = null;
      if (mutatesPage) {
        preHash = hashSnapshotSignatures(extractFullSnapshot().elements);
      }
      const el = msg.step.targetId !== null ? resolveElement(msg.step.targetId) : null;
      const result = await executeStep(msg.step, el, {
        mode: msg.mode,
        stepIndex: msg.stepIndex,
        totalSteps: 1,
        overlay: overlayController,
      });
      return { ok: true, result, preHash };
    }

    case "CLEAR_OVERLAY": {
      overlayController.clear();
      return { ok: true };
    }

    case "SHOW_WIDGET": {
      widgetController.show();
      requestUi();
      return { ok: true };
    }

    case "HIDE_WIDGET": {
      widgetController.hide();
      return { ok: true };
    }

    case "STATE_UPDATE": {
      widgetController.setStateUpdate({
        state: msg.state,
        mode: msg.mode,
        language: msg.language,
        sentenceEn: msg.sentenceEn,
        sentenceAr: msg.sentenceAr,
        pending: msg.pending,
      });
      return { ok: true };
    }

    case "VOICE_UPDATE": {
      widgetController.setVoice({ listening: msg.listening, transcript: msg.transcript });
      return { ok: true };
    }

    case "SET_DELTA_TRACKING": {
      setDeltaTracking(msg.enabled, (payload) => {
        const delta: ContentToBgMessage = { type: "DOM_DELTA", payload };
        void browser.runtime.sendMessage(delta).catch(() => {
          /* background may be asleep / no active plan — ignore */
        });
      });
      return { ok: true };
    }
  }
}

export default defineContentScript({
  registration: "runtime",
  cssInjectionMode: "ui",

  async main(ctx) {
    // Guard against double injection (same isolated-world global persists
    // across scripting.executeScript calls).
    if (globalThis.__chromediveContentActive) return;
    globalThis.__chromediveContentActive = true;

    // Register the listener synchronously: the UI is mounted lazily on the
    // first SHOW_STEP / SHOW_WIDGET, so nothing async runs before this.
    browser.runtime.onMessage.addListener((message, _sender, sendResponse) => {
      void handleMessage(message)
        .then((response) => sendResponse(response))
        .catch(() => sendResponse({ ok: false, error: "CONTENT_HANDLER_FAILED" }));
      return true;
    });

    let uiPromise: Promise<void> | null = null;
    let unmountOverlay: (() => void) | null = null;
    let unmountWidget: (() => void) | null = null;
    ensureUi = () => {
      if (!uiPromise) {
        uiPromise = createShadowRootUi(ctx, {
          name: "chromedive-overlay",
          position: "overlay",
          anchor: "body",
          append: "last",
          onMount(container) {
            unmountOverlay = mountOverlay(container);
            unmountWidget = mountWidget(container);
            return null;
          },
          onRemove() {
            unmountOverlay?.();
            unmountOverlay = null;
            unmountWidget?.();
            unmountWidget = null;
          },
        })
          .then((ui) => {
            ui.mount();
          })
          .catch((err) => {
            uiPromise = null;
            throw err;
          });
      }
      return uiPromise;
    };

    ctx.onInvalidated(() => {
      overlayController.clear();
      setDeltaTracking(false);
      ensureUi = null;
      globalThis.__chromediveContentActive = false;
    });
  },
});
