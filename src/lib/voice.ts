/**
 * Pure voice-dictation helpers for the Side Panel.
 *
 * Kept browser-free so transcript normalization and the multi-session
 * dictation merge can be unit-tested under Node without a speech engine.
 */

/** Matches the prompt textarea's maxLength. */
export const VOICE_TRANSCRIPT_MAX_LENGTH = 1000;

const ZERO_WIDTH_RE = /\p{Cf}/gu;
// JS \s already covers NBSP, ideographic space, line/paragraph separators, etc.
const WHITESPACE_RE = /\s+/g;

/**
 * Leading/trailing hesitation fillers (EN + AR). They are stripped only as
 * whole tokens at the edges of the transcript — "umbrella" or "ahmed" are
 * untouched because the filler must be followed/preceded by a separator.
 */
const FILLER_WORDS = "(?:um+|uh+|er+m?|hm+|ah+|يعني|أم|ام|آه|اه|همم)";
const LEADING_FILLER_RE = new RegExp(
  `^${FILLER_WORDS}(?=$|[\\s,،.;:!?؟])[\\s,،.;:!?؟]*`,
  "iu",
);
const TRAILING_FILLER_RE = new RegExp(
  `(?:^|[\\s,،.;:!?؟]+)${FILLER_WORDS}[\\s,،.;:!?؟]*$`,
  "iu",
);

/** Spaces before punctuation are dropped: "hello , world !" → "hello, world!". */
const PUNCTUATION_BEFORE_SPACE_RE = /\s+([.,!?;:،؛؟])/g;
/**
 * Ensure a single space after list-style punctuation when it is missing and the
 * next char is a letter (not a digit, so "1,000" and "3:30" stay intact).
 */
const PUNCTUATION_AFTER_SPACE_RE = /([,;،؛])(?=[^\s\d.,;:!?،؛؟])/g;

function collapseWhitespace(text: string): string {
  return text.replace(ZERO_WIDTH_RE, "").replace(WHITESPACE_RE, " ").trim();
}

/**
 * Leading wake phrase, matched only at the very start of the transcript:
 * - EN: "hey/hi/ok/okay/hello chromedive" (repeated vocatives allowed), or a
 *   bare "chromedive" / "chrome dive" / "chrome-dive" with optional punctuation;
 * - AR: "يا كروم دايف", "يا كروم ديف", "كروم دايف" (optional "يا" and punctuation).
 * The lookahead requires a separator or end-of-string after the phrase so
 * "chromediver" or "chrome divemaster" are left alone.
 */
const WAKE_WORD_RE = new RegExp(
  "^(?:" +
    "(?:(?:hey|hi|ok|okay|hello)[\\s,،.;:!?؟-]*)*chrome[\\s-]*dive" +
    "|" +
    "(?:يا[\\s،,.;:!?؟-]*)*كروم[\\s]+(?:دايف|ديف)" +
    ")(?=$|[\\s,،.;:!?؟-])[\\s,،.;:!?؟-]*",
  "iu",
);

/**
 * Strips one or more leading wake phrases from a transcript, e.g.
 * "Hey ChromeDive, open the page" → "open the page" and
 * "يا كروم دايف افتح الموقع" → "افتح الموقع".
 *
 * Only a leading wake phrase is removed; "chromedive" mid-sentence is
 * untouched. Zero-width characters and whitespace are normalized the same way
 * as `normalizeVoiceTranscript`, so the function is idempotent.
 */
export function stripWakeWord(text: string): string {
  let result = collapseWhitespace(text);
  while (result) {
    const next = result.replace(WAKE_WORD_RE, "");
    if (next === result) break;
    result = next.trimStart();
  }
  return result;
}

/**
 * Converts Arabic-Indic digits (٠١٢٣٤٥٦٧٨٩, U+0660–U+0669) and Extended
 * Arabic-Indic / Persian digits (۰۱۲۳۴۵۶۷۸۹, U+06F0–U+06F9) to ASCII 0–9.
 * ASCII digits and all other characters are left untouched. Idempotent.
 */
export function normalizeVoiceDigits(text: string): string {
  return text.replace(/[٠-٩۰-۹]/g, (char) => {
    const code = char.charCodeAt(0);
    const zero = code >= 0x06f0 ? 0x06f0 : 0x0660;
    return String.fromCharCode(0x30 + (code - zero));
  });
}

/* ------------------------------------------------------------------------- *
 * Spoken-number normalization (EN + AR, 0–999, conservative)
 * ------------------------------------------------------------------------- */

interface VoiceToken {
  text: string;
  start: number;
  end: number;
  /** Lowercased Latin form for English lookups. */
  en: string;
  /** Diacritic-free, letter-normalized Arabic form for Arabic lookups. */
  ar: string;
}

interface ParsedNumber {
  value: number;
  /** Exclusive index of the last consumed token. */
  end: number;
}

/** Indexed access for bounds-checked token lookups (strict indexed access). */
function tokenAt(tokens: VoiceToken[], index: number): VoiceToken {
  const token = tokens[index];
  if (!token) throw new RangeError(`token index out of range: ${index}`);
  return token;
}

const TOKEN_RE = /[\p{L}\p{M}\p{N}]+/gu;
// Diacritics (harakat), superscript alef and tatweel are ignored when matching.
const ARABIC_MARKS_RE = /[ـً-ٰٟ]/g;

/**
 * Normalizes an Arabic token for dictionary matching only (the original text
 * is never rewritten): drops diacritics/tatweel, unifies alef forms, ى→ي,
 * ة→ه and folds the مائة spelling into مئة.
 */
function normalizeArabicToken(token: string): string {
  return token
    .toLowerCase()
    .replace(ARABIC_MARKS_RE, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه")
    .replace(/مائه/g, "مئه");
}

function tokenizeVoiceText(text: string): VoiceToken[] {
  const tokens: VoiceToken[] = [];
  const re = new RegExp(TOKEN_RE.source, TOKEN_RE.flags);
  let match: RegExpExecArray | null = re.exec(text);
  while (match !== null) {
    const raw = match[0];
    tokens.push({
      text: raw,
      start: match.index,
      end: match.index + raw.length,
      en: raw.toLowerCase(),
      ar: normalizeArabicToken(raw),
    });
    match = re.exec(text);
  }
  return tokens;
}

/** True when two adjacent tokens are separated only by whitespace. */
function gapIsSpace(text: string, prev: VoiceToken, next: VoiceToken): boolean {
  return /^\s+$/.test(text.slice(prev.end, next.start));
}

/** True when two adjacent tokens are separated by whitespace or a hyphen. */
function gapIsSpaceOrHyphen(
  text: string,
  prev: VoiceToken,
  next: VoiceToken,
): boolean {
  const gap = text.slice(prev.end, next.start);
  return /^\s+$/.test(gap) || /^\s*[-‐-―]\s*$/.test(gap);
}

const EN_UNITS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
};
const EN_TEENS: Record<string, number> = {
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
};
const EN_TENS: Record<string, number> = {
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  seventy: 70,
  eighty: 80,
  ninety: 90,
};

function parseEnglishUnder100(
  tokens: VoiceToken[],
  text: string,
  start: number,
): ParsedNumber | null {
  if (start >= tokens.length) return null;
  const word = tokenAt(tokens, start).en;
  const tens = EN_TENS[word];
  if (tens !== undefined) {
    let value = tens;
    let end = start + 1;
    if (
      end < tokens.length &&
      gapIsSpaceOrHyphen(text, tokenAt(tokens, end - 1), tokenAt(tokens, end))
    ) {
      const unit = EN_UNITS[tokenAt(tokens, end).en];
      if (unit !== undefined && unit >= 1 && unit <= 9) {
        value += unit;
        end += 1;
      }
    }
    return { value, end };
  }
  const teen = EN_TEENS[word];
  if (teen !== undefined) return { value: teen, end: start + 1 };
  const unit = EN_UNITS[word];
  if (unit !== undefined) return { value: unit, end: start + 1 };
  return null;
}

/** Parses "zero".."nine hundred ninety nine" (0–999) starting at `start`. */
function parseEnglishNumber(
  tokens: VoiceToken[],
  text: string,
  start: number,
): ParsedNumber | null {
  if (start >= tokens.length) return null;
  const word = tokenAt(tokens, start).en;
  let hundreds = -1;
  let afterHundred = start;
  if (word === "hundred") {
    hundreds = 100;
    afterHundred = start + 1;
  } else {
    const unit = EN_UNITS[word];
    if (
      unit !== undefined &&
      unit >= 1 &&
      unit <= 9 &&
      start + 1 < tokens.length &&
      tokenAt(tokens, start + 1).en === "hundred" &&
      gapIsSpaceOrHyphen(text, tokenAt(tokens, start), tokenAt(tokens, start + 1))
    ) {
      hundreds = unit * 100;
      afterHundred = start + 2;
    }
  }
  if (hundreds < 0) return parseEnglishUnder100(tokens, text, start);

  let value = hundreds;
  let end = afterHundred;
  let consumedAnd = false;
  if (
    end < tokens.length &&
    tokenAt(tokens, end).en === "and" &&
    gapIsSpaceOrHyphen(text, tokenAt(tokens, end - 1), tokenAt(tokens, end))
  ) {
    consumedAnd = true;
    end += 1;
  }
  let remainder: ParsedNumber | null = null;
  if (
    end < tokens.length &&
    gapIsSpaceOrHyphen(text, tokenAt(tokens, end - 1), tokenAt(tokens, end))
  ) {
    const parsed = parseEnglishUnder100(tokens, text, end);
    if (parsed && parsed.value > 0) remainder = parsed;
  }
  if (remainder) {
    value += remainder.value;
    end = remainder.end;
  } else if (consumedAnd) {
    end = afterHundred;
  }
  return { value, end };
}

const AR_UNITS: Record<string, number> = {
  صفر: 0,
  واحد: 1,
  واحده: 1,
  اثنان: 2,
  اثنين: 2,
  اثنتان: 2,
  اثنتين: 2,
  ثلاثه: 3,
  ثلاث: 3,
  اربعه: 4,
  اربع: 4,
  خمسه: 5,
  خمس: 5,
  سته: 6,
  ست: 6,
  سبعه: 7,
  سبع: 7,
  ثمانيه: 8,
  ثمان: 8,
  تسعه: 9,
  تسع: 9,
};
// Prefixes of 11–19 ("أحد عشر" … "تسعة عشر").
const AR_TEEN_PREFIX: Record<string, number> = {
  احد: 1,
  اثنا: 2,
  اثني: 2,
  اثنتا: 2,
  اثنتي: 2,
  ثلاثه: 3,
  ثلاث: 3,
  اربعه: 4,
  اربع: 4,
  خمسه: 5,
  خمس: 5,
  سته: 6,
  ست: 6,
  سبعه: 7,
  سبع: 7,
  ثمانيه: 8,
  ثمان: 8,
  تسعه: 9,
  تسع: 9,
};
const AR_TENS: Record<string, number> = {
  عشرون: 20,
  عشرين: 20,
  ثلاثون: 30,
  ثلاثين: 30,
  اربعون: 40,
  اربعين: 40,
  خمسون: 50,
  خمسين: 50,
  ستون: 60,
  ستين: 60,
  سبعون: 70,
  سبعين: 70,
  ثمانون: 80,
  ثمانين: 80,
  تسعون: 90,
  تسعين: 90,
};
const AR_HUNDREDS: Record<string, number> = {
  مئه: 100,
  مئتان: 200,
  مائتان: 200,
  مئتين: 200,
  مائتين: 200,
  ثلاثمئه: 300,
  اربعمئه: 400,
  خمسمئه: 500,
  ستمئه: 600,
  سبعمئه: 700,
  ثمانمئه: 800,
  تسعمئه: 900,
};

const AR_KNOWN_WORDS = new Set<string>([
  ...Object.keys(AR_UNITS),
  ...Object.keys(AR_TEEN_PREFIX),
  ...Object.keys(AR_TENS),
  ...Object.keys(AR_HUNDREDS),
  "عشر",
  "عشره",
]);

interface ArabicConnector {
  /** Normalized word following the "و" conjunction. */
  word: string;
  /** Token index of that word. */
  nextIndex: number;
}

/**
 * Reads an Arabic "و" conjunction at token `index`: either a standalone "و"
 * token or the "و" prefix attached to the following number word
 * ("وعشرون"). Returns the normalized word without the conjunction.
 */
function readArabicConnector(
  tokens: VoiceToken[],
  text: string,
  index: number,
): ArabicConnector | null {
  if (index <= 0 || index >= tokens.length) return null;
  if (!gapIsSpace(text, tokenAt(tokens, index - 1), tokenAt(tokens, index))) return null;
  const word = tokenAt(tokens, index).ar;
  if (word === "و") {
    if (
      index + 1 < tokens.length &&
      gapIsSpace(text, tokenAt(tokens, index), tokenAt(tokens, index + 1))
    ) {
      return { word: tokenAt(tokens, index + 1).ar, nextIndex: index + 1 };
    }
    return null;
  }
  if (word.length > 1 && word.startsWith("و") && !AR_KNOWN_WORDS.has(word)) {
    const stripped = word.slice(1);
    if (AR_KNOWN_WORDS.has(stripped)) {
      return { word: stripped, nextIndex: index };
    }
  }
  return null;
}

function parseArabicUnder100(
  tokens: VoiceToken[],
  text: string,
  start: number,
  firstWord?: string,
): ParsedNumber | null {
  if (start >= tokens.length) return null;
  const word = firstWord ?? tokenAt(tokens, start).ar;
  const tens = AR_TENS[word];
  if (tens !== undefined) {
    let value = tens;
    let end = start + 1;
    const connector = readArabicConnector(tokens, text, end);
    if (connector) {
      const unit = AR_UNITS[connector.word];
      if (unit !== undefined && unit >= 1 && unit <= 9) {
        value += unit;
        end = connector.nextIndex + 1;
      }
    }
    return { value, end };
  }
  const teenPrefix = AR_TEEN_PREFIX[word];
  if (
    teenPrefix !== undefined &&
    start + 1 < tokens.length &&
    gapIsSpace(text, tokenAt(tokens, start), tokenAt(tokens, start + 1))
  ) {
    const next = tokenAt(tokens, start + 1).ar;
    if (next === "عشر" || next === "عشره") {
      return { value: 10 + teenPrefix, end: start + 2 };
    }
  }
  if (word === "عشر" || word === "عشره") return { value: 10, end: start + 1 };
  const unit = AR_UNITS[word];
  if (unit !== undefined) {
    // "خمسة وعشرون" = unit + و + tens (21–99).
    if (unit >= 1 && unit <= 9) {
      const connector = readArabicConnector(tokens, text, start + 1);
      if (connector) {
        const followingTens = AR_TENS[connector.word];
        if (followingTens !== undefined) {
          return { value: unit + followingTens, end: connector.nextIndex + 1 };
        }
      }
    }
    return { value: unit, end: start + 1 };
  }
  return null;
}

/** Parses Arabic number words for 0–999 starting at `start`. */
function parseArabicNumber(
  tokens: VoiceToken[],
  text: string,
  start: number,
): ParsedNumber | null {
  if (start >= tokens.length) return null;
  const word = tokenAt(tokens, start).ar;
  let hundreds = -1;
  let afterHundred = start;
  const direct = AR_HUNDREDS[word];
  if (direct !== undefined) {
    hundreds = direct;
    afterHundred = start + 1;
  } else {
    const unit = AR_UNITS[word];
    if (
      unit !== undefined &&
      unit >= 3 &&
      unit <= 9 &&
      start + 1 < tokens.length &&
      tokenAt(tokens, start + 1).ar === "مئه" &&
      gapIsSpace(text, tokenAt(tokens, start), tokenAt(tokens, start + 1))
    ) {
      hundreds = unit * 100;
      afterHundred = start + 2;
    }
  }
  if (hundreds < 0) return parseArabicUnder100(tokens, text, start);

  let value = hundreds;
  let end = afterHundred;
  const connector = readArabicConnector(tokens, text, end);
  if (connector) {
    const remainder = parseArabicUnder100(
      tokens,
      text,
      connector.nextIndex,
      connector.word,
    );
    if (remainder && remainder.value > 0 && remainder.value < 100) {
      value += remainder.value;
      end = remainder.end;
    }
  }
  return { value, end };
}

const EN_BEFORE_CONTEXT = new Set<string>([
  "to",
  "equals",
  "equal",
  "cell",
  "cells",
  "row",
  "rows",
  "amount",
  "value",
  "values",
  "total",
  "price",
  "quantity",
  "qty",
  "number",
  "no",
  "column",
  "col",
  "into",
  // UI nouns commonly followed by a spoken number ("open page two",
  // "click option three", "go to tab 4").
  "page",
  "tab",
  "slide",
  "step",
  "item",
  "option",
  "button",
  "field",
  "link",
  "box",
  "checkbox",
  "menu",
]);
const AR_BEFORE_CONTEXT = new Set<string>([
  "الي", // إلى
  "خليه", // خلية
  "الخليه",
  "مبلغ",
  "المبلغ",
  "يساوي",
  "صف",
  "الصف",
  "رقم",
  "عمود",
  "قيمه", // قيمة
  "القيمه",
  "سعر",
  "السعر",
  "كميه", // كمية
  "الكميه",
  // UI nouns commonly followed by a spoken number ("افتح الصفحة اثنين",
  // "اضغط الزر ثلاثة").
  "الصفحه",
  "صفحه",
  "التبويب",
  "تبويب",
  "الشريحه",
  "شريحه",
  "الخطوه",
  "خطوه",
  "العنصر",
  "عنصر",
  "الخيار",
  "خيار",
  "الزر",
  "زر",
  "الحقل",
  "حقل",
  "الرابط",
  "رابط",
  "المربع",
  "مربع",
  "القائمه",
  "قائمه",
]);
const EN_AFTER_CONTEXT = new Set<string>([
  "percent",
  "dollar",
  "dollars",
  "usd",
  "sar",
  "egp",
  "aed",
  "eur",
  "euro",
  "euros",
  "riyal",
  "riyals",
  "kg",
  "km",
  "cm",
  "mm",
  "mg",
  "ml",
  "gb",
  "mb",
  "ms",
  "second",
  "seconds",
  "sec",
  "minute",
  "minutes",
  "min",
  "hour",
  "hours",
  "day",
  "days",
  "week",
  "weeks",
  "month",
  "months",
  "year",
  "years",
]);
const AR_AFTER_CONTEXT = new Set<string>([
  "ريال",
  "ريالات",
  "دولار",
  "دولارات",
  "جنيه",
  "درهم",
  "بالمئه", // بالمئة
  "كيلو",
  "كجم",
  "كم",
  "سم",
  "متر",
  "امتار",
  "جرام",
  "لتر",
  "ساعه", // ساعة
  "ساعات",
  "دقيقه", // دقيقة
  "دقائق",
  "ثانيه", // ثانية
  "ثواني",
  "يوم",
  "ايام",
  "شهر",
  "اشهر",
  "سنه", // سنة
  "سنوات",
]);
// Prose words that turn a single number word into a non-numeric usage
// ("one of the buttons", "خمسة من الأزرار"); blocks conversion even when a
// preceding context keyword is present.
const EN_PROSE_NEXT = new Set<string>([
  "of",
  "the",
  "a",
  "an",
  "or",
  "and",
  "in",
  "on",
  "for",
  "with",
  "from",
  "by",
  "that",
  "which",
  "who",
  "whom",
  "whose",
  "is",
  "are",
  "was",
  "were",
  "be",
  "been",
  "being",
  "has",
  "have",
  "had",
  "do",
  "does",
  "did",
  "will",
  "would",
  "can",
  "could",
  "should",
  "may",
  "might",
  "must",
  "not",
  "as",
  "if",
  "than",
  "then",
  "so",
  "but",
  "more",
  "most",
  "very",
  "too",
  "also",
  "just",
  "only",
  "like",
  "such",
  "per",
]);
const AR_PROSE_NEXT = new Set<string>([
  "من",
  "في",
  "علي", // على
  "عن",
  "هو",
  "هي",
  "هم",
  "التي",
  "الذي",
  "الذين",
  "ما",
  "لا",
  "لم",
  "لن",
  "قد",
  "كان",
  "كانت",
  "يكون",
  "او", // أو
  "ثم",
  "بل",
  "لكن",
  "حتي", // حتى
  "اذا", // إذا
  "مع",
  "بين",
  "عند",
  "كل",
  "بعض",
  "هذا",
  "هذه",
  "ذلك",
  "تلك",
  "منذ",
  "خلال",
  "ضد",
  "نحو",
  "لدي", // لدى
]);

function hasNumericContext(
  tokens: VoiceToken[],
  text: string,
  start: number,
  end: number,
  prevConverted: boolean,
): boolean {
  if (prevConverted) return true;
  const phraseStart = tokenAt(tokens, start).start;
  const phraseEnd = tokenAt(tokens, end - 1).end;
  const beforeChar = text.slice(0, phraseStart).trimEnd().slice(-1);
  const afterChar = text.slice(phraseEnd).trimStart().slice(0, 1);
  if (beforeChar && "=#$€£".includes(beforeChar)) return true;
  if (afterChar && "%٪$€£°".includes(afterChar)) return true;
  if (start > 0) {
    const prev = tokenAt(tokens, start - 1);
    if (EN_BEFORE_CONTEXT.has(prev.en) || AR_BEFORE_CONTEXT.has(prev.ar)) {
      return true;
    }
    if (/\d/.test(prev.text)) return true;
  }
  if (end < tokens.length) {
    const next = tokenAt(tokens, end);
    if (EN_AFTER_CONTEXT.has(next.en) || AR_AFTER_CONTEXT.has(next.ar)) {
      return true;
    }
    if (/\d/.test(next.text)) return true;
  }
  return false;
}

/**
 * Converts conservative spoken number phrases (0–999, English + Arabic) to
 * ASCII digits. Supports units, teens, tens, hundreds and compounds joined by
 * "and"/hyphens or the Arabic "و" ("one hundred twenty" → "120",
 * "forty-five" → "45", "مئة وعشرون" → "120", "خمسين" → "50").
 *
 * A phrase is converted only when it is:
 * - the whole text (a pure number phrase: "two hundred" → "200", "zero" → "0"), or
 * - in an obvious value context: preceded by a keyword such as "to", "=",
 *   "cell", "row", "amount", Arabic "إلى"/"خلية"/"مبلغ", adjacent to a digit
 *   or unit ("percent", "$", "ريال", …), or following a just-converted phrase.
 *
 * Ordinary prose is left untouched: "one of the buttons", "there are two
 * hundred people" and "خمسة من الأزرار" are unchanged. Deterministic and
 * idempotent (digits produced never match a number word again).
 */
export function normalizeSpokenNumbers(text: string): string {
  const tokens = tokenizeVoiceText(text);
  if (tokens.length === 0) return text;

  let result = "";
  let cursor = 0;
  let convertedThrough = 0;
  let i = 0;
  while (i < tokens.length) {
    const english = parseEnglishNumber(tokens, text, i);
    const arabic = parseArabicNumber(tokens, text, i);
    let parsed: ParsedNumber | null = null;
    if (english && arabic) {
      parsed = english.end >= arabic.end ? english : arabic;
    } else {
      parsed = english ?? arabic;
    }
    if (parsed && parsed.end > i) {
      const start = i;
      const end = parsed.end;
      const pure = start === 0 && end === tokens.length;
      const singleWord = end - start === 1;
      const next = end < tokens.length ? tokenAt(tokens, end) : null;
      const proseUsage =
        singleWord &&
        next !== null &&
        (EN_PROSE_NEXT.has(next.en) || AR_PROSE_NEXT.has(next.ar));
      const prevConverted = convertedThrough > 0 && start === convertedThrough;
      if (
        !proseUsage &&
        (pure || hasNumericContext(tokens, text, start, end, prevConverted))
      ) {
        const phraseStart = tokenAt(tokens, start).start;
        const phraseEnd = tokenAt(tokens, end - 1).end;
        result += text.slice(cursor, phraseStart) + String(parsed.value);
        cursor = phraseEnd;
        convertedThrough = end;
        i = end;
        continue;
      }
    }
    i += 1;
  }
  result += text.slice(cursor);
  return result;
}

/**
 * Normalizes a raw speech-recognition transcript:
 * - removes zero-width characters and collapses all whitespace to single spaces;
 * - strips repeated leading wake phrases ("hey chromedive, …", "يا كروم دايف …");
 * - strips repeated leading/trailing fillers ("um, uh, open…", "…يعني");
 * - fixes common punctuation spacing while keeping Arabic punctuation (، ؛ ؟);
 * - converts Arabic-Indic / Persian digits to ASCII and spoken number phrases
 *   in value contexts to digits ("set cell B2 to one hundred twenty" → "… to 120");
 * - trims to `maxLength` (default 1000) without leaving a trailing space.
 *
 * Idempotent: normalizing an already-normalized string is a no-op.
 */
/**
 * Pick the best installed TTS voice for a language tag (e.g. "ar-SA").
 * Exact tag match first, then same primary language (ar-EG for ar-SA, en-GB
 * for en-US), preferring local voices. Returns null when NO voice for that
 * language exists — callers must then stay silent rather than let the browser
 * fall back to a wrong-language (e.g. Chinese) default voice.
 */
export function pickSpeechVoice<T extends { lang: string; localService?: boolean }>(
  langTag: string,
  voices: readonly T[],
): T | null {
  const wanted = langTag.trim().toLowerCase().replace(/_/g, "-");
  if (!wanted || voices.length === 0) return null;
  const norm = (voice: { lang: string }): string => voice.lang.trim().toLowerCase().replace(/_/g, "-");
  const exact = voices.find((voice) => norm(voice) === wanted);
  if (exact) return exact;
  const primary = wanted.split("-")[0] ?? "";
  if (!primary) return null;
  const sameLanguage = voices.filter((voice) => norm(voice).split("-")[0] === primary);
  if (sameLanguage.length === 0) return null;
  return sameLanguage.find((voice) => voice.localService === true) ?? sameLanguage[0] ?? null;
}

export function normalizeVoiceTranscript(
  text: string,
  maxLength: number = VOICE_TRANSCRIPT_MAX_LENGTH,
): string {
  let result = collapseWhitespace(text);
  if (!result) return "";

  // Strip wake phrases and leading fillers together until stable so that
  // "um, hey chromedive …" is fully cleaned in a single pass (idempotency).
  while (result) {
    const next = stripWakeWord(result)
      .replace(LEADING_FILLER_RE, "")
      .trimStart();
    if (next === result) break;
    result = next;
  }
  while (result) {
    const next = result.replace(TRAILING_FILLER_RE, "");
    if (next === result) break;
    result = next.trimEnd();
  }
  if (!result) return "";

  result = result
    .replace(PUNCTUATION_BEFORE_SPACE_RE, "$1")
    .replace(PUNCTUATION_AFTER_SPACE_RE, "$1 ")
    .replace(WHITESPACE_RE, " ")
    .trim();

  result = normalizeVoiceDigits(result);
  result = normalizeSpokenNumbers(result)
    .replace(WHITESPACE_RE, " ")
    .trim();

  if (maxLength > 0 && result.length > maxLength) {
    result = result.slice(0, maxLength).trimEnd();
  }
  return result;
}

/**
 * Resolves the speech-recognition language tag used for `recognition.lang`
 * and the on-device availability probe. "auto" follows the UI language.
 * Shared by the Side Panel and the voice-engine page.
 */
export function resolveVoiceLangTag(voiceLanguage: string, uiLanguage: string): string {
  if (voiceLanguage === "en-US" || voiceLanguage === "ar-SA") return voiceLanguage;
  return uiLanguage === "ar" ? "ar-SA" : "en-US";
}

/**
 * Delay before the live loop reopens the microphone after a voice-started run
 * finishes (DONE/ERROR). The old 300 ms wait was arbitrary; 100 ms still lets
 * the final state broadcast settle without keeping the user waiting.
 */
export const LIVE_LOOP_RESTART_MS = 100;

/**
 * Caches on-device speech availability per language tag. Probing calls
 * `SpeechRecognition.available({ langs, processLocally: true })` — an async
 * round trip to the browser speech service — which otherwise runs before
 * every recognition session start (each `continuous=false` `onend` restart and
 * every live-loop command). Results are cached per language tag; call
 * `clear()` when the language changes.
 */
export class OnDeviceAvailabilityCache {
  private readonly cache = new Map<string, boolean>();
  private probes = 0;

  constructor(private readonly probe: (langTag: string) => Promise<boolean>) {}

  /** Number of real probe calls made (diagnostics/tests). */
  get probeCount(): number {
    return this.probes;
  }

  async isAvailable(langTag: string): Promise<boolean> {
    const cached = this.cache.get(langTag);
    if (cached !== undefined) return cached;
    this.probes += 1;
    let available = false;
    try {
      available = (await this.probe(langTag)) === true;
    } catch {
      available = false;
    }
    this.cache.set(langTag, available);
    return available;
  }

  clear(): void {
    this.cache.clear();
  }
}

/**
 * One-line status for the on-page widget (and the voice-engine page):
 * while listening, show the live transcript when there is one, otherwise a
 * "Listening…" label — NOT the idle/agent sentence ("Ready — say a goal."),
 * which is misleading while the mic is open. Outside listening, show the
 * agent's state sentence.
 */
export function widgetStatusLine(args: {
  listening: boolean;
  transcript: string;
  sentence: string;
  listeningLabel: string;
}): string {
  if (args.listening) {
    const transcript = args.transcript.trim();
    return transcript || args.listeningLabel;
  }
  return args.sentence;
}

/** Listening state forwarded to the on-page widget (CD_VOICE_STATE). */
export interface VoiceReport {
  listening: boolean;
  transcript: string;
}

/**
 * True when a new voice report differs from the last one sent, so repeated
 * identical `onresult` events (or duplicate stop/end reports) do not cost a
 * runtime message + background→content hop + widget re-render.
 */
export function voiceReportChanged(prev: VoiceReport | null, next: VoiceReport): boolean {
  if (prev === null) return true;
  return prev.listening !== next.listening || prev.transcript !== next.transcript;
}

export interface DictationMerge {
  /** Finalized dictated speech only (excluding the user-typed base), capped. */
  speech: string;
  /** Live interim preview (whitespace-collapsed); empty once finalized. */
  interim: string;
  /** Full prompt value: user-typed base (verbatim) + finalized speech. */
  prompt: string;
  /**
   * Raw (un-normalized, whitespace-collapsed) dictated text for carrying across
   * recognition sessions when `rawCommitted` is used. Empty when there is no
   * speech budget left.
   */
  rawSpeech: string;
}

export interface MergeTranscriptOptions {
  /**
   * Session end: append the trailing interim text to the finalized speech
   * unless it is already a suffix (case-insensitive, at a word boundary) of it.
   */
  finalize?: boolean;
  /** Maximum length of the full prompt (base + speech). */
  maxLength?: number;
  /**
   * Treat `committed` as raw (un-normalized) dictated text and store
   * `rawSpeech` back as the committed value for the next merge. The joined raw
   * text is normalized as one string, so a spoken-number phrase, filler or
   * wake phrase split across recognition sessions (continuous=false ends the
   * session on pauses) still normalizes as if it were spoken in one go —
   * e.g. "set the amount to one" + "hundred twenty" → "set the amount to 120"
   * instead of "set the amount to 1 hundred twenty".
   */
  rawCommitted?: boolean;
}

/** Joins two speech fragments with a single space, tolerating engine spacing. */
function joinSpeech(first: string, second: string): string {
  const left = first.trimEnd();
  const right = second.trimStart();
  if (!left) return right;
  if (!right) return left;
  return `${left} ${right}`;
}

/** Word form used for overlap comparison (case-insensitive, edge punctuation ignored). */
function comparableWord(word: string): string {
  return word
    .toLowerCase()
    .replace(/^[\p{P}]+|[\p{P}]+$/gu, "");
}

/**
 * Appends `tail` to `speech`, removing duplicated words at the join:
 * - a whole trailing repeat is dropped ("hello world" + "world", "click Go" +
 *   "Go" — case-insensitive, punctuation ignored);
 * - a partial overlap (last k words of `speech` == first k words of `tail`)
 *   is merged ("open the" + "the page" → "open the page"), which is common
 *   when the engine revises an interim hypothesis while finalizing.
 * Comparison is word-bounded, so "I see the cat" + "at" keeps "at".
 */
function joinWithOverlap(speech: string, tail: string): string {
  const left = speech.trim();
  const right = tail.trim();
  if (!left) return right;
  if (!right) return left;
  const sWords = left.split(/\s+/);
  const tWords = right.split(/\s+/);
  const max = Math.min(sWords.length, tWords.length);
  for (let k = max; k >= 1; k -= 1) {
    let match = true;
    for (let i = 0; i < k; i += 1) {
      const sWord = sWords[sWords.length - k + i] ?? "";
      const tWord = tWords[i] ?? "";
      if (comparableWord(sWord) !== comparableWord(tWord)) {
        match = false;
        break;
      }
    }
    if (match) return joinSpeech(left, tWords.slice(k).join(" "));
  }
  return joinSpeech(left, right);
}

/**
 * Pure dictation-state merge used by `onresult` (live) and `onend` (finalize).
 *
 * - `base`: user-typed prompt captured when dictation started — never normalized;
 *   only a single separator space is inserted before dictated speech.
 * - `committed`: finalized speech from previous recognition sessions.
 * - `interim`: current session's unfinalized words (shown muted in the UI).
 * - `finalText`: current session's finalized words from this event.
 *
 * The speech portion is passed through `normalizeVoiceTranscript`; the returned
 * `prompt` is capped at `maxLength` and `speech` is capped so `base + speech`
 * fits as well. With `finalize: true`, trailing interim is committed once
 * (deduped against an existing suffix) and the interim preview is cleared.
 */
export function mergeTranscript(
  base: string,
  committed: string,
  interim: string,
  finalText: string,
  options: MergeTranscriptOptions = {},
): DictationMerge {
  const {
    finalize = false,
    maxLength = VOICE_TRANSCRIPT_MAX_LENGTH,
    rawCommitted = false,
  } = options;
  const safeMax = maxLength > 0 ? maxLength : VOICE_TRANSCRIPT_MAX_LENGTH;

  // Preserve user-typed text verbatim; add one separator space only if needed.
  const basePrefix = base && !/\s$/.test(base) ? `${base} ` : base;
  const speechBudget = Math.max(0, safeMax - basePrefix.length);

  let speech = "";
  let rawSpeech = "";
  if (speechBudget > 0) {
    if (rawCommitted) {
      // Join the raw text first (overlap-aware), then normalize once so
      // phrases split across recognition sessions (numbers, fillers, wake
      // phrases) still parse.
      rawSpeech = collapseWhitespace(joinWithOverlap(committed, finalText));
      if (finalize) {
        const tail = collapseWhitespace(interim);
        if (tail) rawSpeech = collapseWhitespace(joinWithOverlap(rawSpeech, tail));
      }
      speech = normalizeVoiceTranscript(rawSpeech, speechBudget);
    } else {
      speech = normalizeVoiceTranscript(joinWithOverlap(committed, finalText), speechBudget);
      if (finalize) {
        const tail = normalizeVoiceTranscript(interim, speechBudget);
        if (tail) speech = normalizeVoiceTranscript(joinWithOverlap(speech, tail), speechBudget);
      }
    }
  }

  const prompt = speech
    ? `${basePrefix}${speech}`.slice(0, safeMax).trimEnd()
    : base.slice(0, safeMax);

  return {
    speech,
    interim: finalize ? "" : collapseWhitespace(interim),
    prompt,
    rawSpeech,
  };
}
