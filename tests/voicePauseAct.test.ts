import { afterEach, describe, expect, it, vi } from "vitest";
import { mergeTranscript } from "@lib/voice";
import {
  PAUSE_ACT_POLICY,
  PauseActController,
  endsWithConnector,
  endsWithOpenNumber,
  isActableTranscript,
  isSentenceComplete,
  pauseActDelayMs,
} from "@lib/voicePauseAct";

/**
 * Simulated-timer harness mirroring the real voice engines:
 * - "legacy" reproduces the pre-r25 inline timers (fixed 500 ms debounce reset
 *   on every onresult with text; onend does not touch the timer);
 * - "new" drives PauseActController exactly like both App.tsx engines do.
 */
type SimEvent =
  | { at: number; kind: "result"; finals: string; interim: string }
  | { at: number; kind: "end" }
  | { at: number; kind: "stop" };

interface Submit {
  at: number;
  text: string;
}

const LEGACY_PAUSE_ACT_MS = 500;

function runScenario(engine: "legacy" | "new", events: SimEvent[]): Submit[] {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  let committed = "";
  let sessionFinal = "";
  let sessionInterim = "";
  let wantListening = true;
  let busy = false;
  let legacyTimer: ReturnType<typeof setTimeout> | null = null;
  let legacyCandidate = "";
  let legacySubmitted = "";
  const submits: Submit[] = [];

  const controller = new PauseActController({
    isActive: () => wantListening,
    isBusy: () => busy,
    onSubmit: (text) => {
      submits.push({ at: Date.now(), text });
      wantListening = false;
      controller.cancel();
    },
  });

  const record = (text: string) => {
    submits.push({ at: Date.now(), text });
    wantListening = false;
  };

  for (const ev of events) {
    vi.advanceTimersByTime(Math.max(0, ev.at - Date.now()));
    if (ev.kind === "result") {
      sessionFinal = ev.finals;
      sessionInterim = ev.interim;
      const merged = mergeTranscript("", committed, ev.interim, ev.finals, { maxLength: 1000 });
      if (engine === "legacy") {
        if (merged.prompt || ev.finals || ev.interim) {
          if (legacyTimer !== null) clearTimeout(legacyTimer);
          legacyTimer = setTimeout(() => {
            legacyTimer = null;
            if (!wantListening || busy) return;
            const text = legacyCandidate.trim();
            const words = text.split(/\s+/).filter(Boolean).length;
            if (words >= 2 && text !== legacySubmitted) {
              legacySubmitted = text;
              record(text);
            }
          }, LEGACY_PAUSE_ACT_MS);
        }
        // Legacy code acted on `merged.prompt`, which excludes interim words.
        legacyCandidate = merged.prompt;
      } else if (wantListening && (ev.finals || ev.interim)) {
        // New code acts on the full visible transcript (finalized + interim),
        // normalized the same way a session end would commit it.
        const live = mergeTranscript("", committed, ev.interim, ev.finals, {
          finalize: true,
          maxLength: 1000,
        });
        controller.onResult(live.prompt, Boolean(ev.finals));
      }
    } else if (ev.kind === "end") {
      const merged = mergeTranscript("", committed, sessionInterim, sessionFinal, {
        finalize: true,
        maxLength: 1000,
      });
      const hadSpeech = Boolean(sessionFinal || sessionInterim);
      committed = merged.speech;
      sessionFinal = "";
      sessionInterim = "";
      if (engine === "new" && wantListening && hadSpeech) controller.onSessionEnd(merged.prompt);
    } else {
      wantListening = false;
      if (legacyTimer !== null) clearTimeout(legacyTimer);
      controller.cancel();
    }
  }
  vi.advanceTimersByTime(5000);
  vi.useRealTimers();
  return submits;
}

function speechEvents(
  steps: Array<{ at: number; finals?: string; interim?: string }>,
  endAt?: number,
): SimEvent[] {
  const events: SimEvent[] = steps.map((step) => ({
    at: step.at,
    kind: "result" as const,
    finals: step.finals ?? "",
    interim: step.interim ?? "",
  }));
  if (endAt !== undefined) events.push({ at: endAt, kind: "end" });
  return events;
}

afterEach(() => {
  vi.useRealTimers();
});

describe("pauseActDelayMs — adaptive debounce policy", () => {
  it("uses the short end-of-speech delay for engine-final results", () => {
    expect(pauseActDelayMs("open the page", true)).toBe(PAUSE_ACT_POLICY.finalMs);
    expect(pauseActDelayMs("open the page", true)).toBeLessThan(PAUSE_ACT_POLICY.interimMs);
  });

  it("keeps the 500 ms default for ordinary interim text", () => {
    expect(pauseActDelayMs("open the page", false)).toBe(500);
    expect(pauseActDelayMs("افتح الموقع", false)).toBe(500);
  });

  it("shortens interim text that already ends like a sentence (EN/AR)", () => {
    expect(pauseActDelayMs("open the page.", false)).toBe(PAUSE_ACT_POLICY.completeMs);
    expect(pauseActDelayMs("open the page?", false)).toBe(PAUSE_ACT_POLICY.completeMs);
    expect(pauseActDelayMs("افتح الموقع؟", false)).toBe(PAUSE_ACT_POLICY.completeMs);
    expect(isSentenceComplete("open the page!")).toBe(true);
    expect(isSentenceComplete("open the page")).toBe(false);
  });

  it("lengthens interim text ending mid-phrase (connector / comma, EN/AR)", () => {
    expect(pauseActDelayMs("set the amount to", false)).toBe(PAUSE_ACT_POLICY.incompleteMs);
    expect(pauseActDelayMs("open the page,", false)).toBe(PAUSE_ACT_POLICY.incompleteMs);
    expect(pauseActDelayMs("اضغط على", false)).toBe(PAUSE_ACT_POLICY.incompleteMs);
    expect(pauseActDelayMs("اذهب الي", false)).toBe(PAUSE_ACT_POLICY.incompleteMs);
    expect(pauseActDelayMs("اكتب ثم", false)).toBe(PAUSE_ACT_POLICY.incompleteMs);
    expect(endsWithConnector("click the button and")).toBe(true);
    expect(endsWithConnector("click the button")).toBe(false);
  });

  it("lengthens interim text ending with a number that may still grow (EN/AR)", () => {
    expect(pauseActDelayMs("set cell B2 to 1", false)).toBe(PAUSE_ACT_POLICY.numericMs);
    expect(pauseActDelayMs("set cell B2 to 12", false)).toBe(PAUSE_ACT_POLICY.numericMs);
    expect(pauseActDelayMs("اختر خمسة", false)).toBe(PAUSE_ACT_POLICY.numericMs);
    expect(pauseActDelayMs("مبلغ خمسين", false)).toBe(PAUSE_ACT_POLICY.numericMs);
    expect(endsWithOpenNumber("one hundred")).toBe(true);
    expect(endsWithOpenNumber("open the page")).toBe(false);
  });

  it("does not treat common command endings as incomplete", () => {
    expect(pauseActDelayMs("click the button", false)).toBe(500);
    expect(pauseActDelayMs("click go", false)).toBe(500);
    expect(pauseActDelayMs("open the settings page", false)).toBe(500);
  });
});

describe("isActableTranscript — submission guards", () => {
  it("requires at least two words and a new transcript", () => {
    expect(isActableTranscript("open the page", "")).toBe(true);
    expect(isActableTranscript("open", "")).toBe(false);
    expect(isActableTranscript("", "")).toBe(false);
    expect(isActableTranscript("open the page", "open the page")).toBe(false);
    expect(isActableTranscript("open the page", "open the page ")).toBe(false);
  });
});

describe("time-to-act after speech ends — legacy 500 ms timer vs PauseActController", () => {
  it("EN final result: 500 ms → 120 ms after the engine finalizes", () => {
    const events = speechEvents(
      [
        { at: 0, interim: "open the" },
        { at: 200, interim: "open the page" },
        { at: 450, finals: "open the page" },
      ],
      520,
    );
    const legacy = runScenario("legacy", events);
    const next = runScenario("new", events);
    expect(legacy).toHaveLength(1);
    expect(next).toHaveLength(1);
    expect(legacy[0]?.text).toBe("open the page");
    expect(next[0]?.text).toBe("open the page");
    expect(legacy[0]?.at).toBe(950); // 450 + 500
    expect(next[0]?.at).toBe(570); // 450 + 120
    expect((legacy[0]?.at ?? 0) - (next[0]?.at ?? 0)).toBe(380);
  });

  it("AR wake-word command: 500 ms → 120 ms, wake phrase stripped before submit", () => {
    const events = speechEvents(
      [
        { at: 0, interim: "يا كروم" },
        { at: 250, interim: "يا كروم دايف افتح الموقع" },
        { at: 500, finals: "يا كروم دايف افتح الموقع" },
      ],
      560,
    );
    const legacy = runScenario("legacy", events);
    const next = runScenario("new", events);
    expect(legacy[0]?.text).toBe("افتح الموقع");
    expect(next[0]?.text).toBe("افتح الموقع");
    expect(legacy[0]?.at).toBe(1000);
    expect(next[0]?.at).toBe(620);
  });

  it("English wake-word + spoken number: 500 ms → 120 ms, digits normalized", () => {
    const events = speechEvents(
      [
        { at: 0, interim: "hey chromedive set cell B2 to one" },
        { at: 300, interim: "hey chromedive set cell B2 to one hundred twenty" },
        { at: 550, finals: "hey chromedive set cell B2 to one hundred twenty" },
      ],
      610,
    );
    const legacy = runScenario("legacy", events);
    const next = runScenario("new", events);
    expect(legacy[0]?.text).toBe("set cell B2 to 120");
    expect(next[0]?.text).toBe("set cell B2 to 120");
    expect(legacy[0]?.at).toBe(1050);
    expect(next[0]?.at).toBe(670);
  });

  it("Arabic-Indic digits and Arabic spoken numbers: 500 ms → 120 ms", () => {
    const events = speechEvents(
      [
        { at: 0, interim: "الخلية ب٢ إلى" },
        { at: 250, interim: "الخلية ب٢ إلى مئة وعشرون" },
        { at: 480, finals: "الخلية ب٢ إلى مئة وعشرون" },
      ],
      530,
    );
    const legacy = runScenario("legacy", events);
    const next = runScenario("new", events);
    expect(legacy[0]?.text).toBe("الخلية ب2 إلى 120");
    expect(next[0]?.text).toBe("الخلية ب2 إلى 120");
    expect(legacy[0]?.at).toBe(980);
    expect(next[0]?.at).toBe(600);
  });

  it("interim-only utterance (no engine final): legacy never acts; new acts 120 ms after onend", () => {
    // Engine never sends a final result before ending the session.
    const events = speechEvents(
      [
        { at: 0, interim: "open the" },
        { at: 200, interim: "open the page" },
      ],
      450,
    );
    const legacy = runScenario("legacy", events);
    const next = runScenario("new", events);
    // Legacy candidate was `merged.prompt` (finalized text only) → empty → never submitted.
    expect(legacy).toHaveLength(0);
    expect(next[0]?.at).toBe(570); // onend at 450 + 120
    expect(next[0]?.text).toBe("open the page");
  });

  it("interim-only stable speech acts 500 ms after the last interim change, before engine endpointing", () => {
    const events = speechEvents(
      [
        { at: 0, interim: "open the" },
        { at: 200, interim: "open the page" },
      ],
      1500,
    );
    const legacy = runScenario("legacy", events);
    const next = runScenario("new", events);
    expect(legacy).toHaveLength(0);
    expect(next[0]?.at).toBe(700); // 200 + 500 (engine session ended only at 1500)
    expect(next[0]?.text).toBe("open the page");
  });

  it("repeated identical interim re-emits do not postpone the pause (fires 500 ms after last change)", () => {
    const events = speechEvents([
      { at: 0, interim: "open the" },
      { at: 200, interim: "open the page" },
      { at: 300, interim: "open the page" },
      { at: 400, interim: "open the page" },
      { at: 500, interim: "open the page" },
      { at: 600, interim: "open the page" },
    ]);
    const legacy = runScenario("legacy", events);
    const next = runScenario("new", events);
    expect(legacy).toHaveLength(0);
    expect(next[0]?.at).toBe(700); // 200 + 500, not 600 + 500
    expect(next[0]?.text).toBe("open the page");
  });

  it("interim that keeps changing mid-number waits longer before acting", () => {
    // "one" → "one hundred" → "one hundred twenty": each interim ends in a
    // number (normalized "1", "100"), so the pause-act debounce is numericMs.
    const events = speechEvents([
      { at: 0, interim: "set cell B2 to one" },
      { at: 250, interim: "set cell B2 to one hundred" },
      { at: 500, interim: "set cell B2 to one hundred twenty" },
    ]);
    const legacy = runScenario("legacy", events);
    const next = runScenario("new", events);
    expect(legacy).toHaveLength(0);
    expect(next[0]?.at).toBe(1150); // 500 + numericMs 650
    expect(next[0]?.text).toBe("set cell B2 to 120");
  });

  it("connector tail extends the interim wait; a final result still fires quickly", () => {
    const interimOnly = speechEvents([
      { at: 0, interim: "click the" },
      { at: 200, interim: "click the button and" },
    ]);
    const legacy = runScenario("legacy", interimOnly);
    const next = runScenario("new", interimOnly);
    expect(legacy).toHaveLength(0);
    expect(next[0]?.at).toBe(900); // 200 + incompleteMs 700

    const withFinal = speechEvents(
      [
        { at: 0, interim: "click the" },
        { at: 200, interim: "click the button and" },
        { at: 500, finals: "click the button and save" },
      ],
      560,
    );
    const nextFinal = runScenario("new", withFinal);
    expect(nextFinal[0]?.at).toBe(620); // 500 + finalMs 120
    expect(nextFinal[0]?.text).toBe("click the button and save");
  });

  it("sentence-final punctuation shortens the interim wait", () => {
    const events = speechEvents([{ at: 200, interim: "open the page." }]);
    const legacy = runScenario("legacy", events);
    const next = runScenario("new", events);
    expect(legacy).toHaveLength(0);
    expect(next[0]?.at).toBe(550); // 200 + completeMs 350
  });
});

describe("PauseActController — guards and lifecycle", () => {
  it("does not submit wake-word-only or single-word transcripts", () => {
    const wakeOnly = runScenario(
      "new",
      speechEvents([{ at: 0, finals: "hey chromedive" }], 50),
    );
    expect(wakeOnly).toHaveLength(0);
    const singleWord = runScenario("new", speechEvents([{ at: 0, finals: "open" }], 50));
    expect(singleWord).toHaveLength(0);
  });

  it("submits the same phrase again after reset (live loop next command)", () => {
    vi.useFakeTimers();
    const submitted: string[] = [];
    const controller = new PauseActController({
      isActive: () => true,
      isBusy: () => false,
      onSubmit: (text) => submitted.push(text),
    });
    controller.onResult("open the page", true);
    vi.advanceTimersByTime(120);
    expect(submitted).toEqual(["open the page"]);

    // Duplicate re-emits after submit do nothing while the text is unchanged.
    controller.onResult("open the page", true);
    vi.advanceTimersByTime(1000);
    expect(submitted).toEqual(["open the page"]);

    controller.reset();
    controller.onResult("open the page", true);
    vi.advanceTimersByTime(120);
    expect(submitted).toEqual(["open the page", "open the page"]);
  });

  it("never submits while busy, and recovers on the next stable result", () => {
    vi.useFakeTimers();
    let busy = true;
    const submitted: string[] = [];
    const controller = new PauseActController({
      isActive: () => true,
      isBusy: () => busy,
      onSubmit: (text) => submitted.push(text),
    });
    controller.onResult("open the page", true);
    vi.advanceTimersByTime(120);
    expect(submitted).toEqual([]);

    busy = false;
    controller.onResult("open the page", true); // unchanged re-emit → stableMs
    vi.advanceTimersByTime(PAUSE_ACT_POLICY.stableMs);
    expect(submitted).toEqual(["open the page"]);
  });

  it("cancel() (user stop / plan cancel) prevents a pending submit", () => {
    vi.useFakeTimers();
    const submitted: string[] = [];
    const controller = new PauseActController({
      isActive: () => true,
      isBusy: () => false,
      onSubmit: (text) => submitted.push(text),
    });
    controller.onResult("open the page", false);
    expect(controller.pending).toBe(true);
    controller.cancel();
    expect(controller.pending).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(submitted).toEqual([]);
  });

  it("onSessionEnd with no speech (empty candidate) never arms", () => {
    vi.useFakeTimers();
    const submitted: string[] = [];
    const controller = new PauseActController({
      isActive: () => true,
      isBusy: () => false,
      onSubmit: (text) => submitted.push(text),
    });
    controller.onSessionEnd("");
    expect(controller.pending).toBe(false);
    vi.advanceTimersByTime(2000);
    expect(submitted).toEqual([]);
  });

  it("onSessionEnd ignores events once the user stopped listening", () => {
    vi.useFakeTimers();
    const submitted: string[] = [];
    let active = true;
    const controller = new PauseActController({
      isActive: () => active,
      isBusy: () => false,
      onSubmit: (text) => submitted.push(text),
    });
    controller.onResult("open the page", false);
    active = false; // user tapped mic to stop → onend finalizes without acting
    controller.onSessionEnd("open the page");
    vi.advanceTimersByTime(2000);
    expect(submitted).toEqual([]);
  });

  it("acts on the merged prompt including the user-typed base", () => {
    const merged = mergeTranscript("Search for", "", "red shoes", "", { finalize: true });
    expect(merged.prompt).toBe("Search for red shoes");
    vi.useFakeTimers();
    const submitted: string[] = [];
    const controller = new PauseActController({
      isActive: () => true,
      isBusy: () => false,
      onSubmit: (text) => submitted.push(text),
    });
    controller.onResult(merged.prompt, false);
    vi.advanceTimersByTime(500);
    expect(submitted).toEqual(["Search for red shoes"]);
  });
});
