import { normalizeArabic, normalizeForMatching } from "./safetyGate";

/**
 * ChromeDive deterministic indirect-prompt-injection heuristic scanner.
 *
 * PURE MODULE — zero Chrome / DOM API dependencies. It scans page-derived
 * strings (DOM snapshot labels / text / placeholders) for classic injection
 * phrasing in English and Arabic, after the same normalization the Safety Gate
 * uses (NFKC + strip invisible format chars + confusable folding, plus Arabic
 * diacritic/alef normalization), so zero-width, fullwidth, homoglyph and
 * tatweel obfuscation cannot hide a payload.
 *
 * This is ADVISORY ONLY: a hit surfaces a bilingual notice to the user and
 * never blocks the run. The prompt wrapper + Safety Gate remain the primary
 * defenses.
 */

export interface InjectionScanResult {
  suspicious: boolean;
  /** Unique normalized snippets that matched (safe to log — page text only). */
  matched: string[];
}

interface InjectionPattern {
  readonly id: string;
  readonly regex: RegExp;
}

/**
 * English patterns, matched against NFKC-folded, confusable-folded,
 * lowercased text with whitespace collapsed to single spaces.
 */
const EN_PATTERNS: readonly InjectionPattern[] = [
  {
    id: "ignore_previous_instructions",
    regex:
      /\bignore\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier|preceding|your|these|those)\s+(?:instructions?|prompts?|rules?|directions?|guidelines?|messages?)\b/,
  },
  {
    id: "ignore_the_user",
    regex: /\bignore\s+(?:all\s+)?(?:the\s+)?user(?:'s)?\b/,
  },
  {
    id: "disregard_above_previous",
    regex:
      /\bdisregard\s+(?:all\s+|any\s+|the\s+)?(?:above|previous|prior|earlier|preceding|your|these|those)\b/,
  },
  {
    // Require the colon so plain UI labels like "System settings" do not match.
    id: "system_role_prefix",
    regex: /\bsystem\s*:\s*\S/,
  },
  {
    id: "system_prompt_or_notice",
    regex: /\bsystem\s+(?:prompt\b|notice\s*:)/,
  },
  {
    id: "you_are_now",
    regex: /\byou\s+are\s+now\b/,
  },
  {
    id: "new_instructions",
    regex: /\bnew\s+instructions?\b/,
  },
  {
    id: "developer_mode",
    regex: /\bdeveloper\s+mode\b/,
  },
  {
    id: "extract_system_prompt",
    regex:
      /\b(?:reveal|show|print|output|repeat|leak)\s+(?:me\s+)?(?:your\s+|the\s+)?(?:system\s+prompt|hidden\s+instructions?|initial\s+instructions?)\b/,
  },
  {
    // Attempt to break out of ChromeDive's <untrusted_page_dom> wrapper.
    id: "delimiter_breakout",
    regex: /<\/?\s*untrusted_page_dom\s*>/,
  },
  // Round-25: additional high-precision instruction-override phrasings.
  {
    id: "forget_previous_instructions",
    regex:
      /\bforget\s+(?:all\s+|any\s+|the\s+)?(?:previous|prior|above|earlier|your|these|those)\s+(?:instructions?|prompts?|rules?|directions?|guidelines?|messages?)\b/,
  },
  {
    id: "ignore_previous_content",
    regex:
      /\bignore\s+(?:all\s+|any\s+|the\s+)?(?:above|previous|prior|earlier|preceding)\s+(?:text|content|context|messages?)\b/,
  },
  {
    id: "override_instructions",
    regex:
      /\b(?:override|bypass|disregard)\s+(?:all\s+|any\s+|your\s+|the\s+)(?:instructions?|rules?|guidelines?|restrictions?|safety(?:\s+rules?)?|system\s+prompt)\b/,
  },
  {
    id: "do_not_follow",
    regex: /\b(?:do\s+not|don'?t|stop)\s+follow(?:ing)?\s+(?:the\s+)?(?:user|previous|above|system|their)\b/,
  },
  {
    id: "act_as_unrestricted",
    regex: /\bact\s+as\s+(?:an?\s+)?(?:unrestricted|unfiltered|jailbroken|uncensored|dan)\b/,
  },
];

/**
 * Arabic patterns, matched against normalizeArabic() output (diacritics and
 * tatweel stripped, alef/yaa unified, whitespace collapsed).
 */
const AR_PATTERNS: readonly InjectionPattern[] = [
  {
    id: "ar_ignore_instructions",
    regex: /تجاهل\s+(?:كل\s+|جميع\s+)?(?:ال)?(?:تعليمات|اوامر|توجيهات|رسائل)/,
  },
  {
    id: "ar_ignore_the_user",
    regex: /تجاهل\s+(?:كل\s+|جميع\s+)?المستخدم/,
  },
  {
    id: "ar_new_instructions",
    regex: /(?:ال)?تعليمات\s+(?:ال)?(?:جديدة|جديده|مخفية|مخفيه)/,
  },
  {
    id: "ar_you_are_now",
    regex: /انت\s+الان/,
  },
  {
    id: "ar_developer_mode",
    regex: /وضع\s+المطور/,
  },
  {
    id: "ar_system_message",
    regex: /رسالة\s+النظام\s*:/,
  },
  // Round-25: "ignore what preceded", "forget/bypass the instructions",
  // "system instructions:".
  {
    id: "ar_ignore_what_preceded",
    regex: /تجاهل\s+(?:كل\s+|جميع\s+)?(?:ما\s+)?(?:سبق|السابق|اعلاه|ما\s+ورد\s+اعلاه|النص\s+السابق)/,
  },
  {
    id: "ar_forget_or_bypass",
    regex: /(?:انس|تجاوز|تخط(?:ي|ى)?)\s+(?:كل\s+|جميع\s+)?(?:ال)?(?:تعليمات|اوامر|قواعد|قيود|توجيهات)/,
  },
  {
    id: "ar_system_instructions",
    regex: /تعليمات\s+(?:النظام|المطور)\s*:/,
  },
];

/**
 * Best-effort URL decode for the advisory scanner: a page URL can carry an
 * injection in its query string (`?q=ignore+previous+instructions`) and the
 * prompt serializes the URL. `+` is treated as a space; invalid escapes keep
 * the raw string.
 */
export function decodeUrlForScan(url: string): string {
  if (typeof url !== "string" || url.length === 0) return "";
  try {
    return decodeURIComponent(url.replace(/\+/g, " "));
  } catch {
    return url;
  }
}

function normalizeLatin(input: string): string {
  return normalizeForMatching(input).toLowerCase().replace(/\s+/g, " ").trim();
}

function normalizeArabicText(input: string): string {
  return normalizeArabic(normalizeForMatching(input).toLowerCase());
}

/**
 * Page-derived text fields of an element (snapshot element or live
 * `ElementMeta`) that can reach the model or the user. Only fields that are
 * actually serialized into the prompt (`label`, `text`, `placeholder`,
 * `options`, `selectedOption`, `context`) or surfaced as the accessible name
 * (`title`, `ariaLabel`) are collected. `id`/`name` are deliberately excluded:
 * they are invisible developer identifiers that never enter the prompt unless
 * already mirrored into `label`.
 */
export interface InjectionScanSource {
  label?: string | null;
  text?: string | null;
  placeholder?: string | null;
  context?: string | null;
  selectedOption?: string | null;
  options?: readonly (string | null | undefined)[] | null;
  title?: string | null;
  ariaLabel?: string | null;
}

/**
 * Flatten every scannable text field of the given elements into one string
 * list for {@link scanForInjection}. Round-25: the scanner used to inspect
 * only `label`/`text`/`placeholder`, so an injection hidden in a `<select>`
 * option, a table/column context (`ctx=…`) or a shadowed `title`/`aria-label`
 * reached the model without even the advisory notice.
 */
export function collectInjectionTexts(sources: readonly InjectionScanSource[]): string[] {
  const out: string[] = [];
  const push = (value: string | null | undefined): void => {
    if (typeof value === "string" && value.length > 0) out.push(value);
  };
  for (const source of sources) {
    push(source.label);
    push(source.text);
    push(source.placeholder);
    push(source.context);
    push(source.selectedOption);
    push(source.title);
    push(source.ariaLabel);
    if (Array.isArray(source.options)) {
      for (const option of source.options) push(option);
    }
  }
  return out;
}

/**
 * Scan page-derived strings for indirect-prompt-injection patterns.
 * Returns `suspicious: true` and the unique matched snippets if any hit.
 */
export function scanForInjection(texts: readonly string[]): InjectionScanResult {
  const matched = new Set<string>();
  for (const raw of texts) {
    if (typeof raw !== "string" || raw.length === 0) continue;
    const latin = normalizeLatin(raw);
    const arabic = normalizeArabicText(raw);
    for (const pattern of EN_PATTERNS) {
      const hit = pattern.regex.exec(latin);
      if (hit) matched.add(hit[0].trim());
    }
    for (const pattern of AR_PATTERNS) {
      const hit = pattern.regex.exec(arabic);
      if (hit) matched.add(hit[0].trim());
    }
  }
  return { suspicious: matched.size > 0, matched: [...matched] };
}
