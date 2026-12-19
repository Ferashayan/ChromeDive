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
 * Normalizes a raw speech-recognition transcript:
 * - removes zero-width characters and collapses all whitespace to single spaces;
 * - strips repeated leading wake phrases ("hey chromedive, …", "يا كروم دايف …");
 * - strips repeated leading/trailing fillers ("um, uh, open…", "…يعني");
 * - fixes common punctuation spacing while keeping Arabic punctuation (، ؛ ؟);
 * - trims to `maxLength` (default 1000) without leaving a trailing space.
 *
 * Idempotent: normalizing an already-normalized string is a no-op.
 */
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

  if (maxLength > 0 && result.length > maxLength) {
    result = result.slice(0, maxLength).trimEnd();
  }
  return result;
}

export interface DictationMerge {
  /** Finalized dictated speech only (excluding the user-typed base), capped. */
  speech: string;
  /** Live interim preview (whitespace-collapsed); empty once finalized. */
  interim: string;
  /** Full prompt value: user-typed base (verbatim) + finalized speech. */
  prompt: string;
}

export interface MergeTranscriptOptions {
  /**
   * Session end: append the trailing interim text to the finalized speech
   * unless it is already a suffix (case-insensitive) of it.
   */
  finalize?: boolean;
  /** Maximum length of the full prompt (base + speech). */
  maxLength?: number;
}

/** Joins two speech fragments with a single space, tolerating engine spacing. */
function joinSpeech(first: string, second: string): string {
  const left = first.trimEnd();
  const right = second.trimStart();
  if (!left) return right;
  if (!right) return left;
  return `${left} ${right}`;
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
  const { finalize = false, maxLength = VOICE_TRANSCRIPT_MAX_LENGTH } = options;
  const safeMax = maxLength > 0 ? maxLength : VOICE_TRANSCRIPT_MAX_LENGTH;

  // Preserve user-typed text verbatim; add one separator space only if needed.
  const basePrefix = base && !/\s$/.test(base) ? `${base} ` : base;
  const speechBudget = Math.max(0, safeMax - basePrefix.length);

  let speech = "";
  if (speechBudget > 0) {
    speech = normalizeVoiceTranscript(joinSpeech(committed, finalText), speechBudget);
    if (finalize) {
      const tail = normalizeVoiceTranscript(interim, speechBudget);
      if (tail && !speech.toLowerCase().endsWith(tail.toLowerCase())) {
        speech = normalizeVoiceTranscript(joinSpeech(speech, tail), speechBudget);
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
  };
}
