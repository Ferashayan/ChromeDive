/**
 * Pure pause-act scheduler for live voice ("act while speaking").
 *
 * Both voice engines (the Side Panel and the pinned voice-engine page) run the
 * same flow: speech-recognition results arrive as interim/final text, and the
 * transcript is submitted for planning once the user pauses. This module owns
 * that decision so it can be unit-tested with fake timers and tuned in one
 * place:
 *
 * - a result the engine marked `final` means end-of-speech was already
 *   detected by the recognizer → short debounce (`finalMs`);
 * - a recognition session ending (`onend`, with `continuous=false`) while the
 *   user still wants to listen is also end-of-speech → shorten any pending
 *   timer to `finalMs`;
 * - a repeated identical interim result does NOT postpone the pending timer
 *   (re-emitting the same hypothesis is not new speech);
 * - interim text that already looks sentence-complete gets a shorter debounce,
 *   while text ending in a connector/preposition or a number that can still
 *   grow gets a longer one so words are not cut mid-phrase.
 *
 * The submitted text is always the latest merged transcript; the decision to
 * submit (minimum words, dedupe against the last submitted text, busy check)
 * is unchanged from the original inline timers.
 */

export interface PauseActPolicy {
  /** Debounce after an engine-final result or session end (end of speech). */
  finalMs: number;
  /** Debounce when an unchanged interim re-arrives and no timer is pending. */
  stableMs: number;
  /** Default debounce while only changing interim text exists. */
  interimMs: number;
  /** Shorter interim debounce when the transcript ends with sentence punctuation. */
  completeMs: number;
  /** Longer interim debounce when the transcript ends mid-phrase (connector / comma). */
  incompleteMs: number;
  /** Longer interim debounce when the transcript ends with a number that may still grow. */
  numericMs: number;
  /** Minimum whitespace-separated words before auto-submitting. */
  minWords: number;
}

export const PAUSE_ACT_POLICY: PauseActPolicy = {
  finalMs: 120,
  stableMs: 250,
  interimMs: 500,
  completeMs: 350,
  incompleteMs: 700,
  numericMs: 650,
  minWords: 2,
};

const SENTENCE_END_RE = /[.!?؟。…]$/;
const CLAUSE_CONTINUE_RE = /[,،;؛:]$/;

/** Normalizes a single trailing token for dictionary lookups (lowercase, no marks). */
function normalizeCueToken(raw: string): string {
  return raw
    .toLowerCase()
    .replace(/[ـً-ٰٟ]/g, "")
    .replace(/[أإآٱ]/g, "ا")
    .replace(/ى/g, "ي")
    .replace(/ة/g, "ه");
}

const EN_INCOMPLETE_TAIL = new Set<string>([
  "and",
  "or",
  "but",
  "to",
  "into",
  "onto",
  "of",
  "the",
  "a",
  "an",
  "in",
  "on",
  "at",
  "for",
  "with",
  "from",
  "then",
  "equals",
  "equal",
]);

const AR_INCOMPLETE_TAIL = new Set<string>([
  "و",
  "او",
  "ثم",
  "الي",
  "علي",
  "في",
  "من",
  "عن",
  "مع",
  "يساوي",
  "بين",
  "بعد",
  "قبل",
]);

const NUMBER_WORDS = new Set<string>([
  // English units, teens, tens, hundred
  "zero",
  "one",
  "two",
  "three",
  "four",
  "five",
  "six",
  "seven",
  "eight",
  "nine",
  "ten",
  "eleven",
  "twelve",
  "thirteen",
  "fourteen",
  "fifteen",
  "sixteen",
  "seventeen",
  "eighteen",
  "nineteen",
  "twenty",
  "thirty",
  "forty",
  "fifty",
  "sixty",
  "seventy",
  "eighty",
  "ninety",
  "hundred",
  // Arabic units, teens, tens, hundred (normalized: no hamza/taa-marbuta)
  "صفر",
  "واحد",
  "واحده",
  "اثنان",
  "اثنين",
  "اثنتان",
  "اثنتين",
  "ثلاثه",
  "ثلاث",
  "اربعه",
  "اربع",
  "خمسه",
  "خمس",
  "سته",
  "ست",
  "سبعه",
  "سبع",
  "ثمانيه",
  "ثمان",
  "تسعه",
  "تسع",
  "عشر",
  "عشره",
  "عشرون",
  "عشرين",
  "ثلاثون",
  "ثلاثين",
  "اربعون",
  "اربعين",
  "خمسون",
  "خمسين",
  "ستون",
  "ستين",
  "سبعون",
  "سبعين",
  "ثمانون",
  "ثمانين",
  "تسعون",
  "تسعين",
  "مئه",
  "مائه",
]);

function lastToken(text: string): string {
  const match = /([\p{L}\p{M}\p{N}]+)[.!?؟。…,،;؛:]*$/u.exec(text.trim());
  return match?.[1] ?? "";
}

/** True when the transcript already ends like a finished sentence. */
export function isSentenceComplete(text: string): boolean {
  return SENTENCE_END_RE.test(text.trim());
}

/** True when the transcript ends mid-phrase (conjunction/preposition/comma). */
export function endsWithConnector(text: string): boolean {
  const trimmed = text.trim();
  if (CLAUSE_CONTINUE_RE.test(trimmed)) return true;
  const token = normalizeCueToken(lastToken(trimmed));
  if (!token) return false;
  return EN_INCOMPLETE_TAIL.has(token) || AR_INCOMPLETE_TAIL.has(token);
}

/** True when the transcript ends with a number that a continuing word could grow. */
export function endsWithOpenNumber(text: string): boolean {
  const trimmed = text.trim();
  if (/\d$/.test(trimmed)) return true;
  const token = normalizeCueToken(lastToken(trimmed));
  return token.length > 0 && NUMBER_WORDS.has(token);
}

/**
 * Debounce (ms) before acting on `candidate`. `hasFinal` means the recognizer
 * marked the result final (it already detected end-of-speech).
 */
export function pauseActDelayMs(
  candidate: string,
  hasFinal: boolean,
  policy: PauseActPolicy = PAUSE_ACT_POLICY,
): number {
  if (hasFinal) return policy.finalMs;
  const trimmed = candidate.trim();
  if (!trimmed) return policy.interimMs;
  if (isSentenceComplete(trimmed)) return policy.completeMs;
  if (endsWithConnector(trimmed)) return policy.incompleteMs;
  if (endsWithOpenNumber(trimmed)) return policy.numericMs;
  return policy.interimMs;
}

/** True when `candidate` is a new, long-enough transcript to auto-submit. */
export function isActableTranscript(
  candidate: string,
  lastSubmitted: string,
  minWords: number = PAUSE_ACT_POLICY.minWords,
): boolean {
  const text = candidate.trim();
  if (!text || text === lastSubmitted.trim()) return false;
  const words = text.split(/\s+/).filter(Boolean).length;
  return words >= minWords;
}

export interface PauseActCallbacks {
  /** False once the user stopped listening (or the engine is shutting down). */
  isActive: () => boolean;
  /** True while a plan is already running; the pause must not submit then. */
  isBusy: () => boolean;
  /** Called with the trimmed transcript to run. */
  onSubmit: (text: string) => void;
}

/**
 * Stateful scheduler shared by both voice engines. All timer state lives here
 * so callers only forward recognition events:
 *
 *   onResult(mergedPrompt, Boolean(finals))  // every onresult with text
 *   onSessionEnd(mergedPrompt)               // onend while still listening
 *   cancel() / reset()                       // stop / new command
 */
export class PauseActController {
  private timer: ReturnType<typeof setTimeout> | null = null;
  /** Whether the pending timer was armed with the short end-of-speech delay. */
  private armedFinal = false;
  private lastCandidate = "";
  private lastSubmitted = "";

  constructor(
    private readonly callbacks: PauseActCallbacks,
    private readonly policy: PauseActPolicy = PAUSE_ACT_POLICY,
  ) {}

  /** Latest candidate text observed (for debugging/tests). */
  get candidate(): string {
    return this.lastCandidate;
  }

  /** Latest text submitted through this controller (for debugging/tests). */
  get submitted(): string {
    return this.lastSubmitted;
  }

  /** True while a debounce timer is pending. */
  get pending(): boolean {
    return this.timer !== null;
  }

  onResult(candidate: string, hasFinal: boolean): void {
    const changed = candidate !== this.lastCandidate;
    this.lastCandidate = candidate;
    if (!changed) {
      if (hasFinal && !this.armedFinal) {
        // Engine finalized the same text we already showed: act soon.
        this.arm(true);
      } else if (this.timer === null) {
        // Repeated stable hypothesis with no pending timer (e.g. the previous
        // timer fired while a run was busy): a short stable wait is enough.
        this.arm(hasFinal, hasFinal ? this.policy.finalMs : this.policy.stableMs);
      }
      return;
    }
    this.arm(hasFinal);
  }

  /**
   * Recognition session ended (`onend`) while the user still wants to listen.
   * With continuous=false this is the recognizer's end-of-utterance signal, so
   * any pending pause timer can fire after the short end-of-speech delay.
   */
  onSessionEnd(candidate: string): void {
    if (!this.callbacks.isActive()) return;
    const trimmed = candidate.trim();
    if (!trimmed) return;
    const changed = candidate !== this.lastCandidate;
    this.lastCandidate = candidate;
    if (changed) {
      this.arm(true);
      return;
    }
    if (this.timer !== null && !this.armedFinal) {
      this.arm(true);
      return;
    }
    if (this.timer === null && trimmed !== this.lastSubmitted) {
      this.arm(true);
    }
  }

  /** Cancel any pending timer (user stopped, submitted, or plan cancelled). */
  cancel(): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.armedFinal = false;
  }

  /** Cancel and forget the current command (start of a fresh listening loop). */
  reset(): void {
    this.cancel();
    this.lastCandidate = "";
    this.lastSubmitted = "";
  }

  private arm(hasFinal: boolean, delayOverride?: number): void {
    if (this.timer !== null) {
      clearTimeout(this.timer);
      this.timer = null;
    }
    this.armedFinal = hasFinal;
    const delay = delayOverride ?? pauseActDelayMs(this.lastCandidate, hasFinal, this.policy);
    this.timer = setTimeout(() => {
      this.timer = null;
      this.armedFinal = false;
      this.fire();
    }, delay);
  }

  private fire(): void {
    if (!this.callbacks.isActive() || this.callbacks.isBusy()) return;
    const text = this.lastCandidate.trim();
    if (!isActableTranscript(text, this.lastSubmitted, this.policy.minWords)) return;
    this.lastSubmitted = text;
    this.callbacks.onSubmit(text);
  }
}
