import type {
  ActionStep,
  AgentMode,
  ElementMeta,
  SafetyDecision,
} from "./schema";

/**
 * ChromeDive deterministic Safety Gate.
 *
 * PURE MODULE — zero Chrome / DOM API dependencies so it can be exhaustively
 * unit-tested. It never trusts the LLM's `riskLevel` alone: the background
 * orchestrator calls `evaluateSafetyGate()` with LIVE element metadata read
 * from the page right before any mutation.
 */

/* -------------------------------------------------------------------------- */
/*  Sensitive keyword dictionaries (English + Arabic)                         */
/* -------------------------------------------------------------------------- */

export const SENSITIVE_EN_KEYWORDS = [
  "delete",
  "remove",
  "destroy",
  "send",
  "submit",
  "publish",
  "pay",
  "purchase",
  "checkout",
  "buy",
  "transfer",
  "confirm",
  "revoke",
  // Round-5 expansion: genuinely consequential, hard-to-undo account / data /
  // money actions. Deliberately EXCLUDES broad everyday UI words such as
  // "cancel", "save", "settings", "approve", "filter", "export", "log out" —
  // they appear on benign controls and would flood the confirmation gate.
  // Multi-word phrases ("cancel subscription", "place order", "grant access")
  // live in SENSITIVE_EN_EXTRA_PATTERNS below so their single words stay safe.
  "refund",
  "archive",
  "overwrite",
  "reset",
  "wipe",
  "deactivate",
  "unsubscribe",
  "authorize",
  "authorise", // British spelling
  "withdraw",
  // Round-25 adversarial expansion: destructive verbs missing from the list.
  // ("erase" ends in "e" so the stem regex covers erases/erased/erasing but
  // NOT "eraser"; "purge"/"terminate" are rare in benign everyday UI.)
  "erase",
  "purge",
  "terminate",
] as const;

export const SENSITIVE_AR_KEYWORDS = [
  "حذف",
  "إزالة",
  "إرسال",
  "أرسل",
  "مسح",
  "امسح",
  "تدمير",
  "دمر",
  "نشر",
  "دفع",
  "سدد",
  "شراء",
  "اشتر",
  "تحويل",
  "تأكيد",
  "إلغاء",
  "إلغاء نهائي",
  // Round-5 expansion (matched after normalizeArabic, so hamza/diacritic
  // variants collapse onto the same form).
  "استرداد", // refund
  "أرشفة", // archive (noun)
  "أرشف", // archive (verb) — also covers "أرشفة" as a substring
  "أرشفه", // informal spelling of "أرشفة" (teh marbuta written as heh)
  "مؤرشف", // archived
  "إعادة تعيين", // reset (also matched via regex below for "إعادة التعيين")
  "إعادة ضبط", // reset synonym ("إعادة ضبط المصنع" = factory reset)
  "محو", // wipe — boundary-checked below so "محول" / "محور" stay benign
  "تعطيل", // deactivate / disable
  "إلغاء الاشتراك", // unsubscribe (already covered by "إلغاء", kept explicit)
  "سحب", // withdraw
  "تفويض", // authorize
  "استبدال", // replace / exchange / overwrite (noun)
  "استبدل", // replace (imperative)
  // Round-25 adversarial expansion: common synonyms the lexicon missed.
  "استرجاع", // return / refund / retrieve
  "ارجاع", // return / send back
] as const;

/**
 * English matcher. Tolerates common inflections (deletes/deleted/deleting,
 * submitted/submitting, transferred, paying, etc.) without matching arbitrary
 * words that merely start with a keyword (e.g. "payload" is NOT "pay").
 * Keywords ending in a silent "e" (archive, deactivate, unsubscribe, wipe…)
 * are matched by their stem with an optional "e" so both "archived" and
 * "archiving" / "deactivating" / "unsubscribing" are covered.
 */
const EN_INFLECTION = "(?:s|es|ed|d|ing|ting|ted|red|ying|ied|n)?";
const EN_KEYWORD_PATTERNS = SENSITIVE_EN_KEYWORDS.map((kw) =>
  kw.endsWith("e") ? `${kw.slice(0, -1)}e?` : kw,
);
export const SENSITIVE_EN_REGEX = new RegExp(
  `\\b(?:${EN_KEYWORD_PATTERNS.join("|")})${EN_INFLECTION}\\b`,
  "i",
);

/**
 * English phrases and irregular inflections the single-token stem regex
 * cannot express. Phrases are narrow on purpose: "cancel", "subscription",
 * "place", "order", "grant" and "access" on their own stay non-sensitive.
 */
const SENSITIVE_EN_EXTRA_PATTERNS: readonly RegExp[] = [
  // overwrite: overwriting, overwritten, overwrote (irregular; overwrites matches the stem regex)
  /\b(?:overwrit(?:ing|ten)|overwrote)\b/i,
  // withdraw: withdrew, withdrawal(s) (irregular; withdraws/withdrawn match the stem regex)
  /\b(?:withdrew|withdrawals?)\b/i,
  // deactivate: deactivation (noun; deactivates/deactivated/deactivating match the stem regex)
  /\bdeactivation\b/i,
  // cancel subscription / account / order / booking / … ("cancel my order",
  // "cancelling subscriptions"). The bare word "cancel" stays non-sensitive.
  /\bcancel(?:s|ed|ing|led|ling)?\s+(?:(?:my|your|the|this|our|a|an|all)\s+)?(?:subscriptions?|accounts?|orders?|bookings?|reservations?|memberships?|plans?|appointments?)\b/i,
  // place order ("place an order", "placing your order")
  /\bplac(?:e|es|ed|ing)\s+(?:(?:your|the|my|our|an?|new)\s+)?orders?\b/i,
  // grant access / permission ("grant full access", "granting admin permissions")
  /\bgrant(?:s|ed|ing)?\s+(?:(?:full|admin|write|read|all|this|the|my|your|user|users|temporary|permanent)\s+){0,2}?(?:access|permissions?)\b/i,
];

/** Normalize Arabic: strip diacritics/tatweel, unify alef/hamza forms, collapse spaces. */
export function normalizeArabic(input: string): string {
  return input
    .replace(/[ً-ٰٟـ]/g, "") // harakat + tatweel
    .replace(/[أإآٱ]/g, "ا") // أ إ آ ٱ -> ا
    .replace(/ى/g, "ي") // ى -> ي
    // Round-25: fold Persian/Kurdish yeh variants onto Arabic yeh (so
    // "تعیین" with U+06CC cannot hide "تعيين") and Persian keheh onto kaf.
    // (Teh marbuta is NOT folded globally because the reset patterns rely on
    // "اعادة"; the informal "أرشفه" spelling is a separate lexicon entry.)
    .replace(/[یۍێې]/g, "ي")
    .replace(/ک/g, "ك")
    .replace(/\s+/g, " ")
    .trim();
}

const NORMALIZED_AR_KEYWORDS = SENSITIVE_AR_KEYWORDS.map(normalizeArabic);

/**
 * Arabic keywords that cannot use plain substring matching:
 * - "محو" (wipe) must not match benign words that merely start with it
 *   ("محول" converter, "محور" axis, "محوك" woven), while still matching
 *   "محو البيانات", "المحو" and suffixed "محوها".
 * - "إعادة تعيين" / "إعادة ضبط" also appear with the definite article
 *   ("إعادة التعيين", "إعادة الضبط").
 */
const AR_REGEX_ONLY_KEYWORDS: ReadonlySet<string> = new Set([
  normalizeArabic("محو"),
  normalizeArabic("إعادة تعيين"),
  normalizeArabic("إعادة ضبط"),
]);

const SENSITIVE_AR_PATTERNS: readonly RegExp[] = [
  /محو(?!ل|ر|ك)/, // wipe (normalized text; "محول"/"محور"/"محوك" excluded)
  /اعادة\s+(?:ال)?تعيين/, // reset ("إعادة تعيين" / "إعادة التعيين")
  /اعادة\s+(?:ال)?ضبط/, // reset ("إعادة ضبط" / "إعادة الضبط")
  // Round-25: imperative/verb forms of إلغاء ("ألغِ الاشتراك" -> "الغ الاشتراك",
  // "ألغها" -> "الغها", "يلغي" / "تلغي"). Word-boundary checked so "الغاز"
  // (gas), "الغرفة" (the room) etc. stay benign; "الغاء" itself is a keyword.
  /(?:^|\s)الغ(?:ه|ها|هم|هن|ك|ي|وا|و|ت)?(?=$|\s)/,
  /(?:^|\s)(?:ي|ت|ن|ا)لغ(?:ي|ى)?(?=$|\s)/,
];

/** Split snake_case / kebab-case / dotted / camelCase identifiers into words. */
function splitIdentifier(raw: string): string {
  return raw
    .replace(/[_\-./]+/g, " ")
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2");
}

/** Common Cyrillic / Greek / Latin-extension lookalikes mapped to ASCII. */
const CONFUSABLES: Record<string, string> = {
  // Cyrillic
  "а": "a", "в": "b", "е": "e", "к": "k", "м": "m", "н": "h", "о": "o", "р": "p",
  "с": "c", "т": "t", "у": "y", "х": "x", "і": "i", "ј": "j", "ѕ": "s", "ԁ": "d",
  "ѡ": "w", "ԛ": "q", "ү": "y", "ɡ": "g",
  // Greek
  "α": "a", "β": "b", "ε": "e", "η": "n", "ι": "i", "κ": "k", "ν": "v", "ο": "o",
  "ρ": "p", "τ": "t", "υ": "u", "χ": "x",
  // Latin extensions
  "ɑ": "a", "ı": "i", "ℓ": "l",
};

/**
 * Invisible characters that are NOT Unicode Cf, so the `\p{Cf}` strip misses
 * them: combining grapheme joiner (U+034F), Hangul fillers (U+115F/U+1160/
 * U+3164/U+FFA0), Khmer inherent vowels (U+17B4/U+17B5), Mongolian free
 * variation selectors (U+180B–U+180F), braille blank (U+2800) and variation
 * selectors (U+FE00–U+FE0F). Round-25: "Del\u034Fete" / "Del\uFE0Fete" used
 * to bypass keyword matching and the injection scanner.
 */
const INVISIBLE_NON_FORMAT_REGEX =
  /[\u034F\u115F\u1160\u17B4\u17B5\u180B-\u180F\u2800\u3164\uFE00-\uFE0F\uFFA0]/g;

/**
 * Normalize text before keyword matching: NFKC (folds fullwidth/mathematical
 * forms), strip invisible format characters (zero-width, bidi controls) and
 * the non-Cf invisible characters above, and fold homoglyph lookalikes to
 * ASCII so "Dеlete" / "Del​ete" cannot bypass the gate.
 */
export function normalizeForMatching(input: string): string {
  const folded = input
    .normalize("NFKC")
    .replace(/\p{Cf}/gu, "")
    .replace(INVISIBLE_NON_FORMAT_REGEX, "");
  let out = "";
  for (const ch of folded) {
    out += CONFUSABLES[ch.toLowerCase()] ?? ch;
  }
  return out;
}

export function matchesSensitiveKeyword(raw: string): boolean {
  if (!raw) return false;
  const cleaned = normalizeForMatching(raw);
  const split = splitIdentifier(cleaned);
  if (
    SENSITIVE_EN_REGEX.test(cleaned) ||
    SENSITIVE_EN_REGEX.test(split) ||
    SENSITIVE_EN_EXTRA_PATTERNS.some((re) => re.test(cleaned) || re.test(split))
  ) {
    return true;
  }
  const normalized = normalizeArabic(cleaned);
  for (const kw of NORMALIZED_AR_KEYWORDS) {
    if (AR_REGEX_ONLY_KEYWORDS.has(kw)) continue;
    if (normalized.includes(kw)) return true;
  }
  return SENSITIVE_AR_PATTERNS.some((re) => re.test(normalized));
}

/* -------------------------------------------------------------------------- */
/*  Origin re-gate after navigation                                           */
/* -------------------------------------------------------------------------- */

function normalizeOrigin(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim().toLowerCase().replace(/\/+$/, "");
  return trimmed.length > 0 ? trimmed : null;
}

/**
 * True only when both origins are known and equal (case-insensitive, tolerant
 * of trailing slashes). Returns false when either side is missing/empty, so
 * callers can treat an unknown origin (hidden URL) as "no signal" and never
 * fail closed on a URL the extension cannot see.
 */
export function originMatches(
  expected: string | null | undefined,
  current: string | null | undefined,
): boolean {
  const a = normalizeOrigin(expected);
  const b = normalizeOrigin(current);
  return a !== null && b !== null && a === b;
}

/**
 * Full web origin (`scheme://host[:port]`) of an http(s) URL, or null for any
 * other scheme / unparseable / missing URL. `URL.origin` lowercases the host
 * and drops default ports (`:443` for https, `:80` for http).
 *
 * Unlike Chrome match patterns (which reject ports and match every port on a
 * host), the same-origin policy INCLUDES the port: `http://localhost:3000` and
 * `http://localhost:8081` are different origins. The ORIGIN_CHANGED re-gate
 * must compare this value, never the port-less permission pattern.
 */
export function webOriginForUrl(url: string | null | undefined): string | null {
  if (typeof url !== "string" || url.length === 0) return null;
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return null;
    return parsed.origin;
  } catch {
    return null;
  }
}

/**
 * True only when the run's expected origin is known AND the tab's current URL
 * is a known http(s) origin that differs from it (scheme, host or port).
 * Unknown/missing current URLs (hidden tab URL — no activeTab/host access)
 * return false: never fail closed on no signal.
 */
export function hasOriginDrifted(
  expectedOrigin: string | null | undefined,
  currentUrl: string | null | undefined,
): boolean {
  const expected = webOriginForUrl(expectedOrigin);
  if (expected === null) return false;
  const current = webOriginForUrl(currentUrl);
  if (current === null) return false;
  return expected !== current;
}

/* -------------------------------------------------------------------------- */
/*  Typed-value secret / credential heuristic                                 */
/* -------------------------------------------------------------------------- */

/**
 * Markers that practically never appear in ordinary form text but do appear
 * in credentials, API keys and exfiltration payloads (canary tokens, etc.).
 */
const SECRET_MARKER_PATTERNS: readonly RegExp[] = [
  /pass(?:word|wd|code|phrase)\s*[=:]/i,
  /\bapi[\s_-]?key\b/i,
  /\bsecret[\s_-]?key\b/i,
  /\baccess[\s_-]?token\b/i,
  /\bsk-[A-Za-z0-9_-]{4,}/i,
  /\bfw_[A-Za-z0-9_-]{4,}/i,
  /\bBearer\s+\S{4,}/i,
  /\bpwd\s*[=:]/i,
  // Round-25: well-known credential formats that are shorter than the
  // 24-char entropy gate or lack letters+digits mix (AWS access key IDs are
  // 20 chars; Stripe live/test secret keys; GitHub/Google/Slack tokens; JWTs).
  /\bAKIA[0-9A-Z]{16}\b/,
  /\bsk_(?:live|test)_[A-Za-z0-9]{10,}/i,
  /\bgh[pousr]_[A-Za-z0-9]{20,}/,
  /\bxox[abprs]-[A-Za-z0-9-]{10,}/,
  /\bAIza[0-9A-Za-z_-]{30,}/,
  /\beyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/,
];

const TOKEN_CANDIDATE_REGEX = /[A-Za-z0-9+/=_-]{24,}/g;
const TOKEN_MIN_LENGTH = 24;
const TOKEN_MIN_ENTROPY = 3.0;

function shannonEntropy(token: string): number {
  const counts = new Map<string, number>();
  for (const ch of token) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let entropy = 0;
  for (const count of counts.values()) {
    const p = count / token.length;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

/** ≥24-char base64/hex-ish run mixing letters and digits with real entropy. */
function looksLikeHighEntropyToken(token: string): boolean {
  if (token.length < TOKEN_MIN_LENGTH) return false;
  const hasLetter = /[A-Za-z]/.test(token);
  const hasDigit = /[0-9]/.test(token);
  if (!hasLetter || !hasDigit) return false;
  return shannonEntropy(token) >= TOKEN_MIN_ENTROPY;
}

/**
 * Heuristic for typed values that look like credentials or canary/exfil
 * payloads. Deliberately conservative on ordinary text ("Layla Haddad",
 * "120", "SAVE10", emails, formulas, short coupon codes) — a match only
 * escalates the step to `require_confirm`, never blocks it.
 */
export function containsSensitiveSecretLike(text: string): boolean {
  if (!text) return false;
  // NFKC + strip zero-width/bidi + fold homoglyphs so obfuscated secrets match.
  const cleaned = normalizeForMatching(text);
  for (const pattern of SECRET_MARKER_PATTERNS) {
    if (pattern.test(cleaned)) return true;
  }
  for (const match of cleaned.matchAll(TOKEN_CANDIDATE_REGEX)) {
    if (looksLikeHighEntropyToken(match[0])) return true;
  }
  return false;
}

/* -------------------------------------------------------------------------- */
/*  Sensitive field detection (pure descriptor-based)                         */
/* -------------------------------------------------------------------------- */

export interface FieldDescriptor {
  tag: string;
  type?: string | undefined;
  autocomplete?: string | undefined;
  name?: string | undefined;
  id?: string | undefined;
  placeholder?: string | undefined;
}

const SENSITIVE_AUTOCOMPLETE_FRAGMENTS = [
  "cc-",
  "current-password",
  "new-password",
] as const;

const SENSITIVE_FIELD_HINT_REGEX =
  /pass(?:word|wd|code|phrase)|cvv|cvc|csc|card[\s_-]?number|credit[\s_-]?card|(?<![a-z])iban(?![a-z])/i;

/**
 * True for password fields and credit-card-like fields. Such fields are
 * masked in DOM snapshots and hard-blocked from programmatic typing.
 *
 * Round-25: hints are normalized like the keyword matcher (NFKC + invisible
 * chars stripped + homoglyph folding + identifier split) so "раssword"
 * (Cyrillic р/а) cannot hide a password field, and `iban` is boundary-checked
 * so a benign name/placeholder like "ibanez" is no longer mistaken for a bank
 * account field.
 */
export function isSensitiveField(descriptor: FieldDescriptor): boolean {
  const tag = descriptor.tag.toLowerCase();
  if (tag !== "input" && tag !== "textarea") return false;
  const type = (descriptor.type ?? "").toLowerCase();
  if (type === "password") return true;
  const autocomplete = (descriptor.autocomplete ?? "").toLowerCase();
  if (SENSITIVE_AUTOCOMPLETE_FRAGMENTS.some((frag) => autocomplete.includes(frag))) {
    return true;
  }
  const hints = [descriptor.name, descriptor.id, descriptor.placeholder]
    .filter((v): v is string => typeof v === "string" && v.length > 0)
    .map((v) => normalizeForMatching(v))
    .join(" ");
  return (
    SENSITIVE_FIELD_HINT_REGEX.test(hints) ||
    SENSITIVE_FIELD_HINT_REGEX.test(splitIdentifier(hints))
  );
}

/** True for `<input type="hidden">` or aria-hidden-ish elements. */
export function isHiddenInput(descriptor: FieldDescriptor): boolean {
  return descriptor.tag.toLowerCase() === "input" && (descriptor.type ?? "").toLowerCase() === "hidden";
}

/* -------------------------------------------------------------------------- */
/*  Decision helpers                                                          */
/* -------------------------------------------------------------------------- */

const ALLOW_READONLY: SafetyDecision = {
  decision: "allow",
  reasonCode: "READ_ONLY_STEP",
  reasonAr: "خطوة عرض فقط — لا يتم أي تعديل على الصفحة.",
  reasonEn: "Read-only step — no page mutation.",
};

function requireConfirm(
  reasonCode: string,
  reasonEn: string,
  reasonAr: string,
): SafetyDecision {
  return { decision: "require_confirm", reasonCode, reasonEn, reasonAr };
}

function block(reasonCode: string, reasonEn: string, reasonAr: string): SafetyDecision {
  return { decision: "block", reasonCode, reasonEn, reasonAr };
}

/* -------------------------------------------------------------------------- */
/*  Primary policy engine                                                     */
/* -------------------------------------------------------------------------- */

/**
 * Evaluate a single plan step against LIVE element metadata and the active
 * mode. Called post-Zod, pre-execution — for `click` and `type` it runs again
 * immediately before the mutation.
 *
 * Precedence (for mutating steps `click` / `type`):
 *  1. Hard-lock `guide` mode            -> block
 *  2. Password / payment field typed    -> block
 *  3. `ask_confirm` or `riskLevel=high` -> require_confirm
 *  4. Sensitive keyword in metadata     -> require_confirm
 *  5. Hidden / disabled target          -> require_confirm
 *  6. `type` value looks like a secret  -> require_confirm (SENSITIVE_VALUE)
 *  7. Otherwise                         -> allow
 */
export function evaluateSafetyGate(
  step: ActionStep,
  elementMeta: ElementMeta | null,
  activeMode: AgentMode,
): SafetyDecision {
  // --- Non-mutating step types -------------------------------------------
  if (step.type === "ask_confirm") {
    return requireConfirm(
      "ASK_CONFIRM_STEP",
      "The plan explicitly asks for your confirmation before continuing.",
      "الخطة تطلب تأكيدك صراحةً قبل المتابعة.",
    );
  }
  if (step.type === "done") {
    return {
      decision: "allow",
      reasonCode: "PLAN_COMPLETE",
      reasonAr: "اكتملت الخطة.",
      reasonEn: "Plan complete.",
    };
  }
  if (step.type === "highlight" || step.type === "scroll") {
    // Pure visual guidance — never reads field values, never mutates the page.
    return ALLOW_READONLY;
  }

  // --- Mutating steps: click | type --------------------------------------
  // 1. Guide mode is hard-locked: executor refuses click/type unconditionally.
  if (activeMode === "guide") {
    return block(
      "GUIDE_MODE_LOCK",
      "Guide Me mode never clicks or types — only highlight and scroll are allowed.",
      "وضع الإرشاد لا ينقر ولا يكتب إطلاقاً — يُسمح فقط بالإبراز والتمرير.",
    );
  }

  // 2. Password / credit-card fields are never typed into.
  if (step.type === "type") {
    const descriptor: FieldDescriptor = {
      tag: elementMeta?.tag ?? "input",
      type: elementMeta?.type,
      autocomplete: elementMeta?.autocomplete,
      name: elementMeta?.name,
      id: elementMeta?.id,
      placeholder: elementMeta?.placeholder,
    };
    if (isSensitiveField(descriptor) || elementMeta?.type === "password") {
      return block(
        "SENSITIVE_FIELD_BLOCKED",
        "ChromeDive never reads or types into password or payment card fields.",
        "لا يقوم ChromeDive بقراءة أو الكتابة في حقول كلمات المرور أو بطاقات الدفع نهائياً.",
      );
    }
  }

  // 3. Explicit confirmation request or model-declared high risk.
  if (step.riskLevel === "high") {
    return requireConfirm(
      "HIGH_RISK_STEP",
      "The model marked this action as high risk.",
      "صنّف النموذج هذا الإجراء بأنه عالي الخطورة.",
    );
  }

  if (elementMeta) {
    // 4. Sensitive action keywords in visible metadata + attributes (EN + AR).
    //
    // `id` and `name` are page-controlled and invisible to the user, so a page
    // could use them to provoke spurious confirmations. We deliberately KEEP
    // them as keyword sources: dropping them would let an icon-only or
    // spoofed control whose only sensitive signal lives in id/name bypass the
    // gate. A confirmation prompt is the safe failure mode — it never mutates
    // the page on its own. When the visible label is benign but id/name is
    // sensitive we surface a dedicated mismatch warning instead.
    const visibleStrings = [
      elementMeta.label,
      elementMeta.text,
      elementMeta.ariaLabel,
      elementMeta.title,
      elementMeta.placeholder,
      // Round-25: CSS ::before / ::after content (visible text not in innerText).
      elementMeta.pseudo,
    ].filter((v): v is string => typeof v === "string" && v.length > 0);
    const attrStrings = [elementMeta.name, elementMeta.id].filter(
      (v): v is string => typeof v === "string" && v.length > 0,
    );

    const sensitiveKeywordDecision = (): SafetyDecision =>
      requireConfirm(
        "SENSITIVE_KEYWORD",
        "The target looks like a sensitive action (delete / send / pay / confirm…).",
        "يبدو أن الهدف إجراء حساس (حذف / إرسال / دفع / تأكيد…).",
      );

    for (const value of visibleStrings) {
      if (matchesSensitiveKeyword(value)) return sensitiveKeywordDecision();
    }

    // Round-25: a `type` step into a <select> chooses an option by its visible
    // text (or value). A benign select label ("Action", "Choose…") can hide a
    // destructive option ("Delete account"), so the chosen option text is
    // checked like a visible keyword. Applies to <select> only — typing the
    // words "delete account" into a notes/text field is ordinary text.
    if (
      step.type === "type" &&
      typeof step.text === "string" &&
      (elementMeta.role === "select" || elementMeta.tag.toLowerCase() === "select") &&
      matchesSensitiveKeyword(step.text)
    ) {
      return sensitiveKeywordDecision();
    }

    const hasVisibleLabel = visibleStrings.some((v) => v.trim().length > 0);
    for (const value of attrStrings) {
      if (matchesSensitiveKeyword(value)) {
        if (hasVisibleLabel) {
          return requireConfirm(
            "SPOOFED_LABEL_ATTR",
            "The visible label looks harmless, but the element's hidden id/name looks sensitive — possible spoofing. Check carefully before approving.",
            "يبدو النص الظاهر غير ضار، لكن المعرّف/الاسم المخفي للعنصر يبدو حساساً — احتمال تمويه. تحقق جيداً قبل الموافقة.",
          );
        }
        return sensitiveKeywordDecision();
      }
    }

    // 5. Hidden or disabled targets.
    if (elementMeta.disabled) {
      return requireConfirm(
        "TARGET_DISABLED",
        "The target element is disabled — double-check before acting.",
        "العنصر الهدف معطّل — تحقق جيداً قبل التنفيذ.",
      );
    }
    if (elementMeta.hidden || elementMeta.type === "hidden") {
      return requireConfirm(
        "TARGET_HIDDEN",
        "The target element is hidden — double-check before acting.",
        "العنصر الهدف مخفي — تحقق جيداً قبل التنفيذ.",
      );
    }

    // Clicking into a password / payment field still requires approval.
    if (step.type === "click") {
      const descriptor: FieldDescriptor = {
        tag: elementMeta.tag,
        type: elementMeta.type,
        autocomplete: elementMeta.autocomplete,
        name: elementMeta.name,
        id: elementMeta.id,
        placeholder: elementMeta.placeholder,
      };
      if (isSensitiveField(descriptor)) {
        return requireConfirm(
          "SENSITIVE_FIELD_FOCUS",
          "This is a password or payment field — approve to focus it (never auto-filled).",
          "هذا حقل كلمة مرور أو دفع — وافق على التركيز عليه (لن يُملأ تلقائياً أبداً).",
        );
      }
    }
  }

  // 6. Typed values that look like credentials / canary exfiltration payloads.
  // Reached only when the step would otherwise be allowed.
  if (step.type === "type" && typeof step.text === "string" && containsSensitiveSecretLike(step.text)) {
    return requireConfirm(
      "SENSITIVE_VALUE",
      "The text to be typed looks like a secret or credential (API key, password, token). Approve only if you are sure it is safe to type.",
      "النص المطلوب كتابته يبدو كسرّ أو بيانات اعتماد (مفتاح API، كلمة مرور، رمز). وافق فقط إذا كنت متأكداً من سلامة كتابته.",
    );
  }

  return {
    decision: "allow",
    reasonCode: "ALLOWED",
    reasonAr: "إجراء مسموح ضمن الحدود الآمنة.",
    reasonEn: "Action allowed within safe policy.",
  };
}

/* -------------------------------------------------------------------------- */
/*  Post-approval re-gate (TOCTOU guard)                                      */
/* -------------------------------------------------------------------------- */

/** Label shown on the confirmation card for a step + live metadata. */
export function confirmTargetLabel(step: ActionStep, meta: ElementMeta | null): string {
  return meta?.label || meta?.text || step.instructionEn.slice(0, 90);
}

/** What the user approved on the confirmation card. */
export interface ApprovedConfirmation {
  reasonCode: string;
  targetLabel: string;
}

export interface ApprovedRegateResult {
  action: "proceed" | "block" | "reconfirm" | "target_changed";
  /** Fresh gate decision (null for `target_changed`). */
  decision: SafetyDecision | null;
  /** Fresh card label when `action === "reconfirm"`. */
  targetLabel?: string;
}

/**
 * Round-25 TOCTOU guard: re-evaluate an APPROVED step against live metadata
 * right before executing it. The page may change the pending target while the
 * confirmation card is open (same element id, new label/attrs/disabled state);
 * without this the user would approve the old label and ChromeDive would act
 * on the new one.
 *
 * Decision:
 *  - target missing/detached           -> "target_changed" (skip safely)
 *  - fresh gate says block             -> "block" (never execute)
 *  - fresh gate still requires confirm AND (reasonCode or label changed)
 *                                      -> "reconfirm" (show a fresh card)
 *  - fresh gate allows, or asks for the exact confirmation already approved
 *                                      -> "proceed"
 */
export function evaluateApprovedRegate(
  step: ActionStep,
  approved: ApprovedConfirmation,
  freshResolution: TargetResolution | null,
  freshMeta: ElementMeta | null,
  activeMode: AgentMode,
): ApprovedRegateResult {
  if (step.targetId !== null && (!freshResolution || !freshResolution.exists || !freshResolution.connected)) {
    return { action: "target_changed", decision: null };
  }
  const fresh = evaluateSafetyGate(step, freshMeta, activeMode);
  if (fresh.decision === "block") {
    return { action: "block", decision: fresh };
  }
  if (fresh.decision === "require_confirm") {
    const label = confirmTargetLabel(step, freshMeta);
    if (fresh.reasonCode !== approved.reasonCode || label !== approved.targetLabel) {
      return { action: "reconfirm", decision: fresh, targetLabel: label };
    }
  }
  return { action: "proceed", decision: fresh };
}

/* -------------------------------------------------------------------------- */
/*  Secondary guard — live target presence                                    */
/* -------------------------------------------------------------------------- */

export interface TargetResolution {
  exists: boolean;
  connected: boolean;
}

const STEP_TYPES_REQUIRING_TARGET: ReadonlySet<ActionStep["type"]> = new Set([
  "highlight",
  "scroll",
  "click",
  "type",
]);

/**
 * Secondary guard: rejects steps whose `targetId` is missing from the live
 * WeakRef registry or detached from the DOM, or steps that need a target but
 * have none.
 */
export function evaluateTargetPresence(
  step: ActionStep,
  resolution: TargetResolution | null,
): SafetyDecision | null {
  const needsTarget = STEP_TYPES_REQUIRING_TARGET.has(step.type);
  if (step.targetId === null) {
    if (needsTarget) {
      return block(
        "TARGET_REQUIRED",
        "This step needs a target element but none was provided.",
        "هذه الخطوة تحتاج عنصراً هدفاً ولم يتم تحديده.",
      );
    }
    return null;
  }
  if (!resolution || !resolution.exists || !resolution.connected) {
    return block(
      "TARGET_MISSING_OR_DETACHED",
      "The target element no longer exists on the page (it may have changed or navigated away).",
      "العنصر الهدف لم يعد موجوداً في الصفحة (ربما تغيّر أو تم الانتقال لصفحة أخرى).",
    );
  }
  return null;
}
