import { describe, expect, it } from "vitest";
import {
  VOICE_TRANSCRIPT_MAX_LENGTH,
  mergeTranscript,
  normalizeVoiceTranscript,
} from "@lib/voice";

describe("normalizeVoiceTranscript — whitespace and length", () => {
  it("collapses whitespace, tabs, newlines and zero-width characters", () => {
    expect(normalizeVoiceTranscript("  open   the \t\n page  ")).toBe("open the page");
    expect(normalizeVoiceTranscript("open​ the﻿ page")).toBe("open the page");
    expect(normalizeVoiceTranscript("   \n\t ")).toBe("");
  });

  it("trims to the max length without a trailing space", () => {
    expect(normalizeVoiceTranscript("hello world", 11)).toBe("hello world");
    expect(normalizeVoiceTranscript("hello world", 5)).toBe("hello");
    expect(normalizeVoiceTranscript("hello world", 8)).toBe("hello wo");
    expect(normalizeVoiceTranscript("abcde fgh", 6)).toBe("abcde");
    expect(normalizeVoiceTranscript("hello world", 0)).toBe("hello world");
    expect(normalizeVoiceTranscript("x".repeat(1200))).toHaveLength(VOICE_TRANSCRIPT_MAX_LENGTH);
  });

  it("is idempotent", () => {
    const once = normalizeVoiceTranscript(" um, يعني  افتح   الموقع ، من فضلك ؟ ");
    expect(normalizeVoiceTranscript(once)).toBe(once);
  });
});

describe("normalizeVoiceTranscript — fillers (EN/AR)", () => {
  it("strips leading fillers, including repeated ones and their punctuation", () => {
    expect(normalizeVoiceTranscript("um, open the page")).toBe("open the page");
    expect(normalizeVoiceTranscript("uh uh open the page")).toBe("open the page");
    expect(normalizeVoiceTranscript("Umm... open the page")).toBe("open the page");
    expect(normalizeVoiceTranscript("hmm open the page")).toBe("open the page");
    expect(normalizeVoiceTranscript("يعني افتح الموقع")).toBe("افتح الموقع");
    expect(normalizeVoiceTranscript("يعني، افتح الموقع")).toBe("افتح الموقع");
    expect(normalizeVoiceTranscript("آه افتح الموقع")).toBe("افتح الموقع");
  });

  it("strips trailing fillers", () => {
    expect(normalizeVoiceTranscript("open the page, um")).toBe("open the page");
    expect(normalizeVoiceTranscript("open the page uh.")).toBe("open the page");
    expect(normalizeVoiceTranscript("open the page , um")).toBe("open the page");
    expect(normalizeVoiceTranscript("افتح الموقع يعني")).toBe("افتح الموقع");
    expect(normalizeVoiceTranscript("افتح الموقع، يعني")).toBe("افتح الموقع");
  });

  it("returns empty for filler-only input", () => {
    expect(normalizeVoiceTranscript("um")).toBe("");
    expect(normalizeVoiceTranscript("uh, um.")).toBe("");
    expect(normalizeVoiceTranscript("يعني")).toBe("");
  });

  it("does not strip fillers embedded inside words or mid-sentence", () => {
    expect(normalizeVoiceTranscript("umbrella stand")).toBe("umbrella stand");
    expect(normalizeVoiceTranscript("ahmed opened the page")).toBe("ahmed opened the page");
    expect(normalizeVoiceTranscript("album cover")).toBe("album cover");
    expect(normalizeVoiceTranscript("open um the page")).toBe("open um the page");
  });
});

describe("normalizeVoiceTranscript — punctuation spacing (EN/AR)", () => {
  it("removes spaces before punctuation and keeps English punctuation", () => {
    expect(normalizeVoiceTranscript("hello , world !")).toBe("hello, world!");
    expect(normalizeVoiceTranscript("what ? yes ; no : ok .")).toBe("what? yes; no: ok.");
  });

  it("inserts a space after commas/semicolons between letters but not digits", () => {
    expect(normalizeVoiceTranscript("one,two;three")).toBe("one, two; three");
    expect(normalizeVoiceTranscript("price 1,000 dollars")).toBe("price 1,000 dollars");
    expect(normalizeVoiceTranscript("meet at 3:30")).toBe("meet at 3:30");
  });

  it("keeps Arabic punctuation ، ؛ ؟ and fixes its spacing", () => {
    expect(normalizeVoiceTranscript("مرحبا ، كيف حالك ؟")).toBe("مرحبا، كيف حالك؟");
    expect(normalizeVoiceTranscript("أولاً،ثانياً؛ثالثاً")).toBe("أولاً، ثانياً؛ ثالثاً");
    expect(normalizeVoiceTranscript("  يعني  افتح   الموقع ، من فضلك ؟ ")).toBe(
      "افتح الموقع، من فضلك؟",
    );
  });
});

describe("mergeTranscript — live onresult merge", () => {
  it("shows finalized text in the prompt and keeps interim as a separate preview", () => {
    const merged = mergeTranscript("", "", "open the", "open");
    expect(merged.prompt).toBe("open");
    expect(merged.interim).toBe("open the");
    expect(merged.speech).toBe("open");
  });

  it("collapses whitespace in the interim preview", () => {
    const merged = mergeTranscript("", "", "  open   the ", "");
    expect(merged.interim).toBe("open the");
    expect(merged.prompt).toBe("");
  });

  it("keeps the user-typed base verbatim and adds one separator space", () => {
    expect(mergeTranscript("Search for", "", "", "red shoes").prompt).toBe(
      "Search for red shoes",
    );
    expect(mergeTranscript("Search for ", "", "", "red shoes").prompt).toBe(
      "Search for red shoes",
    );
    expect(mergeTranscript("  um  typed ", "", "", "red shoes").prompt).toBe(
      "  um  typed red shoes",
    );
    expect(mergeTranscript("Search for", "", "", "").prompt).toBe("Search for");
  });

  it("accumulates finals across sessions", () => {
    const first = mergeTranscript("", "", "", "open the page", { finalize: true });
    expect(first.speech).toBe("open the page");
    const second = mergeTranscript("", first.speech, "", " and click Go");
    expect(second.prompt).toBe("open the page and click Go");
    expect(second.speech).toBe("open the page and click Go");
  });

  it("normalizes dictated speech but not user-typed text", () => {
    const merged = mergeTranscript("My  note: ", "", "", "  um, open   the page ! ");
    expect(merged.prompt).toBe("My  note: open the page!");
    expect(merged.speech).toBe("open the page!");
  });
});

describe("mergeTranscript — finalize onend merge", () => {
  it("commits trailing interim when it is new text and clears the preview", () => {
    const merged = mergeTranscript("", "", "world", "hello", { finalize: true });
    expect(merged.speech).toBe("hello world");
    expect(merged.prompt).toBe("hello world");
    expect(merged.interim).toBe("");
  });

  it("commits interim-only sessions", () => {
    const merged = mergeTranscript("", "", "open the page", "", { finalize: true });
    expect(merged.speech).toBe("open the page");
    expect(merged.prompt).toBe("open the page");
  });

  it("dedupes trailing interim already present as a suffix (case-insensitive)", () => {
    expect(
      mergeTranscript("", "", "world", "hello world", { finalize: true }).speech,
    ).toBe("hello world");
    expect(
      mergeTranscript("", "", "WORLD", "Hello World", { finalize: true }).speech,
    ).toBe("Hello World");
    expect(
      mergeTranscript("", "hello", "world", " world", { finalize: true }).speech,
    ).toBe("hello world");
  });

  it("dedupes when the interim tail repeats across sessions", () => {
    const first = mergeTranscript("", "", "click Go", "click Go", { finalize: true });
    expect(first.speech).toBe("click Go");
    const second = mergeTranscript("", first.speech, "Go", "", { finalize: true });
    expect(second.speech).toBe("click Go");
  });

  it("ignores filler-only trailing interim", () => {
    expect(mergeTranscript("", "", "um", "open the page", { finalize: true }).speech).toBe(
      "open the page",
    );
  });

  it("normalizes the committed speech and the appended interim", () => {
    const merged = mergeTranscript("Base: ", "", "  open   the page ! ", " um, hello , ", {
      finalize: true,
    });
    expect(merged.speech).toBe("hello, open the page!");
    expect(merged.prompt).toBe("Base: hello, open the page!");
  });
});

describe("mergeTranscript — length caps", () => {
  it("caps speech so base + speech fits maxLength", () => {
    const merged = mergeTranscript("abc ", "", "", "hello world", { maxLength: 8 });
    expect(merged.prompt).toBe("abc hell");
    expect(merged.prompt.length).toBeLessThanOrEqual(8);
    expect(merged.speech).toBe("hell");
  });

  it("caps across sessions and never exceeds maxLength", () => {
    const first = mergeTranscript("", "", "", "hello", { finalize: true, maxLength: 8 });
    const second = mergeTranscript("", first.speech, "", " world", {
      finalize: true,
      maxLength: 8,
    });
    expect(second.prompt.length).toBeLessThanOrEqual(8);
    expect(second.prompt).toBe("hello wo");
  });

  it("returns an empty speech when the base already fills the cap", () => {
    const merged = mergeTranscript("12345678", "", "ignored", "also ignored", {
      finalize: true,
      maxLength: 8,
    });
    expect(merged.speech).toBe("");
    expect(merged.prompt).toBe("12345678");
  });
});
