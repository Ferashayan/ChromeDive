import { describe, expect, it } from "vitest";
import {
  LIVE_LOOP_RESTART_MS,
  OnDeviceAvailabilityCache,
  VOICE_TRANSCRIPT_MAX_LENGTH,
  mergeTranscript,
  normalizeSpokenNumbers,
  normalizeVoiceDigits,
  normalizeVoiceTranscript,
  pickSpeechVoice,
  resolveVoiceLangTag,
  stripWakeWord,
  voiceReportChanged,
  widgetStatusLine,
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

describe("stripWakeWord / normalizeVoiceTranscript — wake phrases (EN/AR)", () => {
  it("strips leading English wake phrases case-insensitively", () => {
    expect(stripWakeWord("hey chromedive open the page")).toBe("open the page");
    expect(stripWakeWord("Hey ChromeDive, open the page")).toBe("open the page");
    expect(stripWakeWord("hi chromedive open the page")).toBe("open the page");
    expect(stripWakeWord("ok chromedive open the page")).toBe("open the page");
    expect(stripWakeWord("OK, Chrome Dive! open the page")).toBe("open the page");
    expect(stripWakeWord("hello chromedive: open the page")).toBe("open the page");
    expect(stripWakeWord("HEY CHROMEDIVE OPEN THE PAGE")).toBe("OPEN THE PAGE");
    expect(stripWakeWord("chromedive, open the page")).toBe("open the page");
    expect(stripWakeWord("chrome dive open the page")).toBe("open the page");
    expect(stripWakeWord("chrome-dive, open the page")).toBe("open the page");
  });

  it("strips leading Arabic wake phrases", () => {
    expect(stripWakeWord("يا كروم دايف افتح الموقع")).toBe("افتح الموقع");
    expect(stripWakeWord("يا كروم ديف افتح الموقع")).toBe("افتح الموقع");
    expect(stripWakeWord("كروم دايف افتح الموقع")).toBe("افتح الموقع");
    expect(stripWakeWord("يا كروم دايف، افتح الموقع")).toBe("افتح الموقع");
    expect(stripWakeWord("يا كروم ديف؟ افتح الموقع")).toBe("افتح الموقع");
  });

  it("strips repeated and mixed wake phrases", () => {
    expect(stripWakeWord("hey chromedive, hey chromedive open the page")).toBe(
      "open the page",
    );
    expect(stripWakeWord("يا كروم دايف يا كروم دايف افتح الموقع")).toBe("افتح الموقع");
    expect(stripWakeWord("hey chromedive يا كروم دايف افتح الموقع")).toBe("افتح الموقع");
    expect(stripWakeWord("hey hey chromedive open the page")).toBe("open the page");
  });

  it("returns empty for wake-only input", () => {
    expect(stripWakeWord("hey chromedive")).toBe("");
    expect(stripWakeWord("chromedive,")).toBe("");
    expect(stripWakeWord("يا كروم دايف")).toBe("");
    expect(normalizeVoiceTranscript("Hey ChromeDive!")).toBe("");
  });

  it("leaves mid-sentence mentions and partial words untouched", () => {
    expect(stripWakeWord("open chromedive docs")).toBe("open chromedive docs");
    expect(stripWakeWord("search for chrome dive")).toBe("search for chrome dive");
    expect(stripWakeWord("the chromedive extension")).toBe("the chromedive extension");
    expect(stripWakeWord("افتح موقع كروم دايف")).toBe("افتح موقع كروم دايف");
    expect(stripWakeWord("chromediver tools")).toBe("chromediver tools");
    expect(stripWakeWord("chrome divemaster")).toBe("chrome divemaster");
    expect(normalizeVoiceTranscript("open chromedive docs")).toBe("open chromedive docs");
    expect(normalizeVoiceTranscript("افتح كروم دايف")).toBe("افتح كروم دايف");
  });

  it("composes with filler stripping and punctuation cleanup", () => {
    expect(normalizeVoiceTranscript("um, hey chromedive open the page")).toBe(
      "open the page",
    );
    expect(normalizeVoiceTranscript("hey chromedive, um, open the page !")).toBe(
      "open the page!",
    );
    expect(normalizeVoiceTranscript("  hey​ chromedive   open  the page ")).toBe(
      "open the page",
    );
    expect(normalizeVoiceTranscript("يا كروم دايف، افتح الموقع ، من فضلك ؟")).toBe(
      "افتح الموقع، من فضلك؟",
    );
  });

  it("is idempotent for stripWakeWord and normalizeVoiceTranscript", () => {
    const wakeOnce = stripWakeWord("  Hey ChromeDive,  open   the page  ");
    expect(wakeOnce).toBe("open the page");
    expect(stripWakeWord(wakeOnce)).toBe(wakeOnce);

    const once = normalizeVoiceTranscript(" um, hey chromedive, open the page ! ");
    expect(once).toBe("open the page!");
    expect(normalizeVoiceTranscript(once)).toBe(once);
    expect(stripWakeWord(once)).toBe(once);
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

describe("normalizeVoiceDigits — Arabic-Indic and Persian digits", () => {
  it("converts Arabic-Indic digits (U+0660–U+0669) to ASCII", () => {
    expect(normalizeVoiceDigits("٠١٢٣٤٥٦٧٨٩")).toBe("0123456789");
    expect(normalizeVoiceDigits("الخلية ب٢ = ٣٤٥")).toBe("الخلية ب2 = 345");
  });

  it("converts Extended Arabic-Indic / Persian digits (U+06F0–U+06F9) to ASCII", () => {
    expect(normalizeVoiceDigits("۰۱۲۳۴۵۶۷۸۹")).toBe("0123456789");
    expect(normalizeVoiceDigits("مبلغ ۱۲۵۰ ریال")).toBe("مبلغ 1250 ریال");
  });

  it("leaves ASCII digits and other text untouched and is idempotent", () => {
    expect(normalizeVoiceDigits("price 1,000 dollars")).toBe("price 1,000 dollars");
    expect(normalizeVoiceDigits("٤٢ and 42")).toBe("42 and 42");
    const once = normalizeVoiceDigits("خلية B٢ إلى ١٢٠");
    expect(once).toBe("خلية B2 إلى 120");
    expect(normalizeVoiceDigits(once)).toBe(once);
  });
});

describe("normalizeSpokenNumbers — English", () => {
  it("converts pure number phrases to digits", () => {
    expect(normalizeSpokenNumbers("one hundred twenty")).toBe("120");
    expect(normalizeSpokenNumbers("one hundred and twenty")).toBe("120");
    expect(normalizeSpokenNumbers("two hundred")).toBe("200");
    expect(normalizeSpokenNumbers("forty five")).toBe("45");
    expect(normalizeSpokenNumbers("forty-five")).toBe("45");
    expect(normalizeSpokenNumbers("twenty one")).toBe("21");
    expect(normalizeSpokenNumbers("zero")).toBe("0");
    expect(normalizeSpokenNumbers("nine hundred ninety nine")).toBe("999");
    expect(normalizeSpokenNumbers("One Hundred Twenty.")).toBe("120.");
  });

  it("converts number phrases in obvious value contexts", () => {
    expect(normalizeSpokenNumbers("set cell B2 to one hundred twenty")).toBe(
      "set cell B2 to 120",
    );
    expect(normalizeSpokenNumbers("set the amount to forty five")).toBe(
      "set the amount to 45",
    );
    expect(normalizeSpokenNumbers("row five")).toBe("row 5");
    expect(normalizeSpokenNumbers("= two hundred")).toBe("= 200");
    expect(normalizeSpokenNumbers("five dollars")).toBe("5 dollars");
    expect(normalizeSpokenNumbers("five %")).toBe("5 %");
    expect(normalizeSpokenNumbers("change row 3 to two")).toBe("change row 3 to 2");
  });

  it("leaves ordinary prose untouched", () => {
    expect(normalizeSpokenNumbers("one of the buttons")).toBe("one of the buttons");
    expect(normalizeSpokenNumbers("to one of the buttons")).toBe(
      "to one of the buttons",
    );
    expect(normalizeSpokenNumbers("there are two hundred people")).toBe(
      "there are two hundred people",
    );
    expect(normalizeSpokenNumbers("click one button")).toBe("click one button");
    expect(normalizeSpokenNumbers("open the page")).toBe("open the page");
  });

  it("is idempotent", () => {
    const samples = [
      "set cell B2 to one hundred twenty",
      "one hundred and twenty",
      "set the amount to five five",
      "one of the buttons",
    ];
    for (const sample of samples) {
      const once = normalizeSpokenNumbers(sample);
      expect(normalizeSpokenNumbers(once)).toBe(once);
    }
  });
});

describe("normalizeSpokenNumbers — Arabic", () => {
  it("converts pure number phrases to digits", () => {
    expect(normalizeSpokenNumbers("مئة وعشرون")).toBe("120");
    expect(normalizeSpokenNumbers("مائة")).toBe("100");
    expect(normalizeSpokenNumbers("خمسين")).toBe("50");
    expect(normalizeSpokenNumbers("مئة وخمسة وعشرون")).toBe("125");
    expect(normalizeSpokenNumbers("ثلاثمائة وأربعون")).toBe("340");
    expect(normalizeSpokenNumbers("خمسة وعشرين")).toBe("25");
    expect(normalizeSpokenNumbers("اثنا عشر")).toBe("12");
    expect(normalizeSpokenNumbers("صفر")).toBe("0");
  });

  it("converts number phrases in obvious value contexts", () => {
    expect(normalizeSpokenNumbers("خلية B2 إلى مئة وعشرون")).toBe(
      "خلية B2 إلى 120",
    );
    expect(normalizeSpokenNumbers("مبلغ خمسين ريال")).toBe("مبلغ 50 ريال");
    expect(normalizeSpokenNumbers("خلية B2 إلى خمسة وعشرين")).toBe(
      "خلية B2 إلى 25",
    );
  });

  it("leaves ordinary Arabic prose untouched", () => {
    expect(normalizeSpokenNumbers("خمسة من الأزرار")).toBe("خمسة من الأزرار");
    expect(normalizeSpokenNumbers("واحد من الخيارات")).toBe("واحد من الخيارات");
    expect(normalizeSpokenNumbers("افتح الموقع")).toBe("افتح الموقع");
  });

  it("is idempotent", () => {
    const samples = ["مئة وعشرون", "إلى مئة وعشرون", "خمسة من الأزرار"];
    for (const sample of samples) {
      const once = normalizeSpokenNumbers(sample);
      expect(normalizeSpokenNumbers(once)).toBe(once);
    }
  });
});

describe("normalizeVoiceTranscript — digits and spoken numbers", () => {
  it("normalizes Arabic-Indic digits and spoken numbers together", () => {
    expect(normalizeVoiceTranscript("set cell B2 to one hundred twenty")).toBe(
      "set cell B2 to 120",
    );
    expect(normalizeVoiceTranscript("الخلية B٢ إلى مئة وعشرون")).toBe(
      "الخلية B2 إلى 120",
    );
    expect(normalizeVoiceTranscript("٢٠٠")).toBe("200");
    expect(normalizeVoiceTranscript("مائة")).toBe("100");
  });

  it("keeps prose untouched", () => {
    expect(normalizeVoiceTranscript("one of the buttons")).toBe("one of the buttons");
    expect(normalizeVoiceTranscript("خمسة من الأزرار")).toBe("خمسة من الأزرار");
  });

  it("is idempotent with digits and spoken numbers", () => {
    const samples = [
      "set cell B2 to one hundred twenty",
      "الخلية B٢ إلى مئة وعشرون",
      "one of the buttons",
      "مبلغ خمسين ريال",
    ];
    for (const sample of samples) {
      const once = normalizeVoiceTranscript(sample);
      expect(normalizeVoiceTranscript(once)).toBe(once);
    }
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

  it("strips wake phrases from dictated speech but leaves the typed base alone", () => {
    const merged = mergeTranscript("Note: ", "", "", "hey chromedive open the page");
    expect(merged.prompt).toBe("Note: open the page");
    expect(merged.speech).toBe("open the page");
    expect(mergeTranscript("hey chromedive", "", "", "open the page").prompt).toBe(
      "hey chromedive open the page",
    );
    expect(
      mergeTranscript("", "", "", "يا كروم دايف افتح الموقع", { finalize: true }).speech,
    ).toBe("افتح الموقع");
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

describe("pickSpeechVoice", () => {
  const voices = [
    { lang: "zh-CN", name: "Chinese", localService: true },
    { lang: "en-US", name: "English US", localService: true },
    { lang: "en-GB", name: "English UK", localService: false },
    { lang: "ar-SA", name: "Arabic SA", localService: false },
    { lang: "ar-EG", name: "Arabic EG", localService: true },
  ];

  it("prefers an exact tag match", () => {
    expect(pickSpeechVoice("en-US", voices)?.name).toBe("English US");
    expect(pickSpeechVoice("ar-SA", voices)?.name).toBe("Arabic SA");
  });

  it("falls back to the same primary language, preferring local voices", () => {
    expect(pickSpeechVoice("ar-AE", voices)?.name).toBe("Arabic EG");
    expect(pickSpeechVoice("en-AU", voices)?.name).toBe("English US");
  });

  it("returns null when no voice speaks the language (never a wrong-language default)", () => {
    expect(pickSpeechVoice("fr-FR", voices)).toBeNull();
    expect(pickSpeechVoice("ar-SA", [])).toBeNull();
    expect(pickSpeechVoice("", voices)).toBeNull();
  });
});

describe("resolveVoiceLangTag", () => {
  it("follows the UI language when voiceLanguage is auto", () => {
    expect(resolveVoiceLangTag("auto", "en")).toBe("en-US");
    expect(resolveVoiceLangTag("auto", "ar")).toBe("ar-SA");
  });

  it("keeps an explicit voice language regardless of the UI language", () => {
    expect(resolveVoiceLangTag("en-US", "ar")).toBe("en-US");
    expect(resolveVoiceLangTag("ar-SA", "en")).toBe("ar-SA");
  });

  it("falls back to the UI language for unknown values", () => {
    expect(resolveVoiceLangTag("fr-FR", "ar")).toBe("ar-SA");
    expect(resolveVoiceLangTag("", "en")).toBe("en-US");
  });
});

describe("voiceReportChanged — CD_VOICE_STATE dedupe", () => {
  it("reports the first state", () => {
    expect(voiceReportChanged(null, { listening: true, transcript: "" })).toBe(true);
  });

  it("skips identical consecutive reports", () => {
    const prev = { listening: true, transcript: "open the page" };
    expect(voiceReportChanged(prev, { listening: true, transcript: "open the page" })).toBe(false);
  });

  it("reports transcript or listening changes", () => {
    const prev = { listening: true, transcript: "open the" };
    expect(voiceReportChanged(prev, { listening: true, transcript: "open the page" })).toBe(true);
    expect(voiceReportChanged(prev, { listening: false, transcript: "open the" })).toBe(true);
    expect(voiceReportChanged(prev, { listening: false, transcript: "" })).toBe(true);
  });
});

describe("mergeTranscript — trailing-interim dedupe is word-bounded", () => {
  it("does not drop a legitimate trailing word that is a substring suffix", () => {
    expect(
      mergeTranscript("", "", "at", "I see the cat", { finalize: true }).speech,
    ).toBe("I see the cat at");
    expect(
      mergeTranscript("", "", "go", "click the logo", { finalize: true }).speech,
    ).toBe("click the logo go");
  });

  it("still dedupes a whole trailing word sequence", () => {
    expect(
      mergeTranscript("", "", "the cat", "I see the cat", { finalize: true }).speech,
    ).toBe("I see the cat");
    expect(
      mergeTranscript("", "", "Go", "click Go", { finalize: true }).speech,
    ).toBe("click Go");
  });
});

describe("mergeTranscript — rawCommitted across recognition sessions", () => {
  it("normalizes a spoken-number phrase split across two sessions (EN)", () => {
    const first = mergeTranscript("", "", "", "set the amount to one", {
      finalize: true,
      rawCommitted: true,
    });
    expect(first.speech).toBe("set the amount to 1");
    expect(first.rawSpeech).toBe("set the amount to one");

    const second = mergeTranscript("", first.rawSpeech, "", "hundred twenty", {
      finalize: true,
      rawCommitted: true,
    });
    expect(second.speech).toBe("set the amount to 120");
    expect(second.rawSpeech).toBe("set the amount to one hundred twenty");

    // The old normalized-committed path mangled the split phrase ("1 120"):
    const legacy = mergeTranscript("", first.speech, "", "hundred twenty", {
      finalize: true,
    });
    expect(legacy.speech).toBe("set the amount to 1 120");
  });

  it("normalizes an Arabic spoken-number phrase split across two sessions", () => {
    const first = mergeTranscript("", "", "", "خلية B2 إلى مئة", {
      finalize: true,
      rawCommitted: true,
    });
    expect(first.speech).toBe("خلية B2 إلى 100");
    const second = mergeTranscript("", first.rawSpeech, "", "وعشرون", {
      finalize: true,
      rawCommitted: true,
    });
    expect(second.speech).toBe("خلية B2 إلى 120");
  });

  it("carries trailing interim in rawSpeech and keeps the typed base verbatim", () => {
    const first = mergeTranscript("Note: ", "", "set the amount to one", "", {
      finalize: true,
      rawCommitted: true,
    });
    expect(first.prompt).toBe("Note: set the amount to 1");
    expect(first.rawSpeech).toBe("set the amount to one");

    const second = mergeTranscript("Note: ", first.rawSpeech, "", "hundred", {
      finalize: true,
      rawCommitted: true,
    });
    expect(second.prompt).toBe("Note: set the amount to 100");
  });

  it("strips a wake word split from the command across sessions", () => {
    const first = mergeTranscript("", "", "", "hey chromedive", {
      finalize: true,
      rawCommitted: true,
    });
    expect(first.speech).toBe("");
    expect(first.rawSpeech).toBe("hey chromedive");
    const second = mergeTranscript("", first.rawSpeech, "", "open the page", {
      finalize: true,
      rawCommitted: true,
    });
    expect(second.speech).toBe("open the page");
  });

  it("keeps rawSpeech empty when the typed base already fills maxLength", () => {
    const merged = mergeTranscript("12345678", "", "", "open the page", {
      finalize: true,
      rawCommitted: true,
      maxLength: 8,
    });
    expect(merged.speech).toBe("");
    expect(merged.rawSpeech).toBe("");
    expect(merged.prompt).toBe("12345678");
  });
});

describe("OnDeviceAvailabilityCache — probe once per language", () => {
  it("probes once for repeated session starts in the same language", async () => {
    let probes = 0;
    const cache = new OnDeviceAvailabilityCache(async (lang) => {
      probes += 1;
      await Promise.resolve();
      return lang === "en-US";
    });
    // First start + 4 continuous=false restarts / live-loop commands.
    for (let i = 0; i < 5; i += 1) {
      expect(await cache.isAvailable("en-US")).toBe(true);
    }
    expect(probes).toBe(1);
    expect(cache.probeCount).toBe(1);
  });

  it("caches per language tag and caches negative/failed probes", async () => {
    const seen: string[] = [];
    const cache = new OnDeviceAvailabilityCache(async (lang) => {
      seen.push(lang);
      if (lang === "ar-SA") throw new Error("unavailable");
      return lang === "en-US";
    });
    expect(await cache.isAvailable("en-US")).toBe(true);
    expect(await cache.isAvailable("ar-SA")).toBe(false);
    expect(await cache.isAvailable("ar-SA")).toBe(false);
    expect(await cache.isAvailable("en-US")).toBe(true);
    expect(seen).toEqual(["en-US", "ar-SA"]);
  });

  it("re-probes after clear() (language change)", async () => {
    let probes = 0;
    const cache = new OnDeviceAvailabilityCache(async () => {
      probes += 1;
      return true;
    });
    await cache.isAvailable("en-US");
    cache.clear();
    await cache.isAvailable("en-US");
    expect(probes).toBe(2);
  });
});

describe("LIVE_LOOP_RESTART_MS", () => {
  it("reopens the mic 100 ms after a run instead of 300 ms", () => {
    expect(LIVE_LOOP_RESTART_MS).toBe(100);
  });
});

describe("mergeTranscript — overlapping interim/final tails", () => {
  it("merges a partial word overlap instead of duplicating words", () => {
    expect(
      mergeTranscript("", "", "the page", "open the", { finalize: true }).speech,
    ).toBe("open the page");
    expect(
      mergeTranscript("", "", "cell B2 to one", "set cell B2", { finalize: true }).speech,
    ).toBe("set cell B2 to 1");
    expect(
      mergeTranscript("", "", "افتح الموقع", "افتح", { finalize: true }).speech,
    ).toBe("افتح الموقع");
  });

  it("dedupes a trailing repeat ignoring case and edge punctuation", () => {
    expect(
      mergeTranscript("", "", "Page", "open the page.", { finalize: true }).speech,
    ).toBe("open the page.");
    expect(
      mergeTranscript("", "", "WORLD!", "Hello World", { finalize: true }).speech,
    ).toBe("Hello World");
  });

  it("keeps non-overlapping words", () => {
    expect(
      mergeTranscript("", "", "and click Go", "open the page", { finalize: true }).speech,
    ).toBe("open the page and click Go");
  });

  it("merges overlapping raw tails across sessions (rawCommitted)", () => {
    const first = mergeTranscript("", "", "", "set the amount to", {
      finalize: true,
      rawCommitted: true,
    });
    const second = mergeTranscript("", first.rawSpeech, "", "to one hundred twenty", {
      finalize: true,
      rawCommitted: true,
    });
    expect(second.speech).toBe("set the amount to 120");
  });
});

describe("normalizeVoiceTranscript — spoken numbers after UI nouns", () => {
  it("converts English numbers after page/tab/option/button nouns", () => {
    expect(normalizeVoiceTranscript("open page two")).toBe("open page 2");
    expect(normalizeVoiceTranscript("click option three")).toBe("click option 3");
    expect(normalizeVoiceTranscript("go to tab four")).toBe("go to tab 4");
    expect(normalizeVoiceTranscript("click button five")).toBe("click button 5");
  });

  it("converts Arabic numbers after UI nouns", () => {
    expect(normalizeVoiceTranscript("افتح الصفحه اثنين")).toBe("افتح الصفحه 2");
    expect(normalizeVoiceTranscript("اضغط الزر ثلاثة")).toBe("اضغط الزر 3");
    expect(normalizeVoiceTranscript("اختر الخيار خمسه")).toBe("اختر الخيار 5");
  });

  it("still leaves prose and article+number untouched", () => {
    expect(normalizeVoiceTranscript("click one button")).toBe("click one button");
    expect(normalizeVoiceTranscript("click the one button")).toBe("click the one button");
    expect(normalizeVoiceTranscript("one of the buttons")).toBe("one of the buttons");
    expect(normalizeVoiceTranscript("خمسة من الأزرار")).toBe("خمسة من الأزرار");
  });
});

describe("widgetStatusLine — listening feedback", () => {
  it("shows the live transcript while listening", () => {
    expect(
      widgetStatusLine({
        listening: true,
        transcript: "open the page",
        sentence: "Ready — say a goal.",
        listeningLabel: "Listening…",
      }),
    ).toBe("open the page");
  });

  it("shows Listening… (EN/AR) while listening with no words yet", () => {
    expect(
      widgetStatusLine({
        listening: true,
        transcript: "   ",
        sentence: "Ready — say a goal.",
        listeningLabel: "Listening…",
      }),
    ).toBe("Listening…");
    expect(
      widgetStatusLine({
        listening: true,
        transcript: "",
        sentence: "جاهز — قل هدفك.",
        listeningLabel: "أستمع…",
      }),
    ).toBe("أستمع…");
  });

  it("shows the agent sentence when not listening", () => {
    expect(
      widgetStatusLine({
        listening: false,
        transcript: "stale words",
        sentence: "Done.",
        listeningLabel: "Listening…",
      }),
    ).toBe("Done.");
  });
});
