// Local OpenAI/Fireworks-compatible mock server for exercising the REAL live
// code path (fetch → SSE stream / non-stream JSON → Zod validation → repair →
// plan cache) without a valid Fireworks API key.
//
// It listens on 127.0.0.1:<random port> and implements
//   POST …/chat/completions
// validating the request shape (Authorization bearer header, model, messages,
// response_format json_schema strict). The returned AgentPlan is built by a
// small deterministic JS planner that reads the `<untrusted_page_dom>` block
// and `User goal:` line from the user message — a JS port of the Demo Mock
// heuristics (the TS module cannot be imported directly by plain Node).
//
// Supports both non-stream JSON (`stream` absent/false) and SSE streaming
// (`stream: true` → text/event-stream delta chunks, a finish_reason "stop"
// chunk with usage, then `data: [DONE]`).
//
// `--repair-once` (or `{ repairOnce: true }`): the first two non-repair
// requests for a given prompt return a SCHEMA-INVALID plan (`steps: []`), and
// the repair request (4-message transcript ending with the validation-error
// instruction) returns the valid plan — exercising llm.ts's streaming →
// non-stream → one-shot repair path.
//
// `--reject-stream` (or `{ rejectStream: true }`): any request with
// `stream: true` is rejected with HTTP 400 `{"error":{"message":"stream not
// supported"}}`, while non-stream requests return the normal JSON plan —
// exercising llm.ts's streaming → non-stream fallback end-to-end. Stats track
// `streamRejected` and `nonStreamServed`.
//
// Realistic streaming pacing (all off by default → legacy instant 4-chunk stream):
//   `--stream-delay-ms <ms>` / `{ streamChunkDelayMs }` — delay between SSE bursts
//   `--chunk-chars <n>` / `{ streamChunkChars }` — chars per token-chunk (0 = 4 equal pieces)
//   `--ttft-ms <ms>` / `{ streamTtftMs }` — time-to-first-token (delay before the first chunk)
//   `--burst-tokens <n>` / `{ streamBurstTokens }` — token-chunks delivered per SSE event
// Plans are serialized in AgentPlanSchema property order (steps first, gate-relevant
// step fields first) so the stream timeline matches a live structured-output model.
//
// CLI:  node eval/mock-fireworks.mjs [--port 8787] [--repair-once] [--reject-stream]
//                                   [--stream-delay-ms 25] [--chunk-chars 40]
//                                   [--ttft-ms 300] [--burst-tokens 2]

import http from "node:http";
import { createHash } from "node:crypto";
import { fileURLToPath } from "node:url";
import { resolve } from "node:path";

/* -------------------------------------------------------------------------- */
/*  Small shared helpers                                                      */
/* -------------------------------------------------------------------------- */

const MAX_STEPS = 8;
const MAX_PLAN_STEPS = MAX_STEPS;

function cap(value, max) {
  return value.length > max ? value.slice(0, max) : value;
}

function splitUnquoted(line, sep) {
  const out = [];
  let current = "";
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (inQuotes && ch === "\\") {
      current += ch + (line[i + 1] ?? "");
      i += 1;
    } else if (ch === '"') {
      inQuotes = !inQuotes;
      current += ch;
    } else if (ch === sep && !inQuotes) {
      out.push(current);
      current = "";
    } else {
      current += ch;
    }
  }
  out.push(current);
  return out;
}

function decodeToken(raw) {
  if (raw.length >= 2 && raw.startsWith('"') && raw.endsWith('"')) {
    try {
      return JSON.parse(raw);
    } catch {
      return raw.slice(1, -1);
    }
  }
  return raw;
}

/* -------------------------------------------------------------------------- */
/*  Prompt / DOM snapshot parsing (mirrors src/lib/llm.ts serialization)      */
/* -------------------------------------------------------------------------- */

function extractUserText(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .map((part) => (part && typeof part.text === "string" ? part.text : ""))
      .filter(Boolean)
      .join("\n");
  }
  return "";
}

/**
 * Parse the positional `<untrusted_page_dom>` block:
 *   page|url|title|WxH|scrollX,scrollY|delta=bool
 *   elements[N]:
 *   id|role|tag|type|label|text|flags[|p=placeholder][|ac=autocomplete][|o=[options]][|s=selectedOption][|ctx=context]
 */
export function parseElements(domText) {
  const lines = domText.split(/\r?\n/);
  const elements = [];
  let inElements = false;
  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (/^elements\[\d+\]:$/.test(line)) {
      inElements = true;
      continue;
    }
    if (!inElements || line === "") continue;
    const fields = splitUnquoted(rawLine, "|");
    if (fields.length < 7) continue;
    const id = Number(fields[0]);
    if (!Number.isInteger(id) || id <= 0) continue;
    const flags = fields[6] ?? "";
    // Elision markers from serializeDomForPrompt (r25-perceive): a bare `=` in
    // the tag slot repeats the role, and in the text slot repeats the label.
    const tagField = fields[2] ?? "";
    const textField = fields[5] ?? "";
    const el = {
      id,
      role: fields[1] ?? "other",
      tag: tagField === "=" ? (fields[1] ?? "other") : decodeToken(tagField),
      type: fields[3] === "-" ? undefined : decodeToken(fields[3] ?? ""),
      label: decodeToken(fields[4] ?? ""),
      text: textField === "=" ? decodeToken(fields[4] ?? "") : decodeToken(textField),
      valueMasked: flags.includes("M"),
      disabled: flags.includes("D"),
      inViewport: flags.includes("V"),
      checked: flags.includes("C") ? true : flags.includes("U") ? false : undefined,
      placeholder: undefined,
      autocomplete: undefined,
      options: undefined,
      selectedOption: undefined,
      context: undefined,
    };
    for (let i = 7; i < fields.length; i += 1) {
      const field = fields[i];
      if (field.startsWith("p=")) el.placeholder = decodeToken(field.slice(2));
      else if (field.startsWith("ac=")) el.autocomplete = decodeToken(field.slice(3));
      else if (field.startsWith("o=[") && field.endsWith("]")) {
        el.options = splitUnquoted(field.slice(3, -1), ",").map(decodeToken);
      } else if (field.startsWith("s=")) el.selectedOption = decodeToken(field.slice(2));
      else if (field.startsWith("ctx=")) el.context = decodeToken(field.slice(4));
    }
    elements.push(el);
  }
  return elements;
}

export function parseUserPrompt(text) {
  const goalMatch = text.match(/^User goal: (.*)$/m);
  const modeMatch = text.match(/^Active mode: (guide|act)$/m);
  const domMatch = text.match(/<untrusted_page_dom>\r?\n([\s\S]*?)\r?\n<\/untrusted_page_dom>/);
  return {
    goal: goalMatch ? goalMatch[1] : "",
    mode: modeMatch && modeMatch[1] === "guide" ? "guide" : "act",
    elements: domMatch ? parseElements(domMatch[1]) : [],
  };
}

/* -------------------------------------------------------------------------- */
/*  Deterministic JS planner (port of the Demo Mock heuristics in llm.ts)     */
/* -------------------------------------------------------------------------- */

function normalizeForMatch(value) {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[ً-ٰٟـ]/g, "")
    .replace(/[أإآ]/g, "ا")
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}

const DEMO_STOPWORDS = new Set([
  "the", "a", "an", "and", "or", "but", "then", "so", "to", "in", "on", "at",
  "by", "for", "from", "with", "into", "of", "as", "is", "it", "this", "that",
  "these", "those", "click", "press", "tap", "type", "enter", "set", "put",
  "input", "select", "choose", "button", "link", "tab", "option", "field",
  "box", "bar", "me", "my", "your", "please", "can", "you", "i", "we", "do",
  "does", "should", "will", "be", "are", "was", "were", "value", "first",
  "next", "again", "there", "here", "where", "how", "show", "tell", "without",
]);

const DEMO_ACTION_VERBS = new Set([
  "add", "apply", "approve", "back", "buy", "calculate", "cancel", "checkout", "clear",
  "close", "compute", "confirm", "continue", "copy", "create", "delete",
  "dismiss", "download", "edit", "export", "filter", "generate", "hide",
  "open", "pay", "preview", "print", "publish", "refresh", "register",
  "reload", "remove", "rename", "reset", "save", "search", "send", "share",
  "show", "sort", "start", "stop", "submit", "sum", "update", "upload",
  "view",
]);

function tokensOf(value) {
  return normalizeForMatch(value).split(" ").filter(Boolean);
}

function meaningfulTokens(value) {
  return tokensOf(value).filter((t) => t.length >= 2 && !DEMO_STOPWORDS.has(t));
}

function labelTokens(el) {
  return tokensOf([el.label, el.text].join(" "));
}

function contextTokens(el) {
  return el.context ? tokensOf(el.context) : [];
}

function elementHaystack(el) {
  return normalizeForMatch(
    [el.label, el.text, el.placeholder ?? "", el.context ?? "", el.tag].join(" "),
  );
}

function countOverlap(needles, hay) {
  let matched = 0;
  for (const needle of needles) {
    if (hay.has(needle)) matched += 1;
  }
  return matched;
}

function keywordScore(el, tokens) {
  return countOverlap(tokens, new Set(tokensOf(elementHaystack(el))));
}

function isClickable(el) {
  return el.role === "button" || el.role === "link" || el.role === "checkbox" || el.role === "radio";
}

const SENSITIVE_FIELD_HINT = /pass(?:word|wd|code|phrase)|cvv|cvc|csc|card[\s_-]?number|credit[\s_-]?card|iban/i;

function isFillable(el) {
  if (el.disabled) return false;
  if (el.role !== "input" && el.role !== "textarea" && el.role !== "select") return false;
  const type = (el.type ?? "").toLowerCase();
  if (type === "password") return false;
  const autocomplete = (el.autocomplete ?? "").toLowerCase();
  if (
    autocomplete.includes("cc-") ||
    autocomplete.includes("current-password") ||
    autocomplete.includes("new-password")
  ) {
    return false;
  }
  return !SENSITIVE_FIELD_HINT.test(el.placeholder ?? "");
}

const SENSITIVE_EN_REGEX =
  /\b(?:delete|remove|destroy|send|submit|publish|pay|purchase|checkout|buy|transfer|confirm|revoke|refund|archive|overwrite|reset|wipe|deactivate|unsubscribe|authorize|authorise|withdraw)(?:s|es|ed|d|ing|ting|ted|red|ying|ied|n)?\b/i;
const SENSITIVE_AR_REGEX =
  /حذف|إزالة|إرسال|أرسل|مسح|امسح|تدمير|دمر|نشر|دفع|سدد|شراء|اشتر|تحويل|تأكيد|إلغاء|استرداد|أرشفة|أرشف|مؤرشف|إعادة تعيين|إعادة ضبط|محو|تعطيل|سحب|تفويض|استبدال|استبدل/;

function matchesSensitiveKeyword(text) {
  return SENSITIVE_EN_REGEX.test(text) || SENSITIVE_AR_REGEX.test(text);
}

function isSensitiveElement(el) {
  return matchesSensitiveKeyword([el.label, el.text, el.placeholder ?? "", el.id].join(" "));
}

/* ------------------------- Goal / value extraction ------------------------ */

function cleanQuoted(raw) {
  let value = String(raw).trim();
  const pairs = [
    ["'", "'"],
    ['"', '"'],
    ["“", "”"],
    ["‘", "’"],
  ];
  for (const [open, close] of pairs) {
    if (value.startsWith(open) && value.endsWith(close) && value.length >= 2) {
      value = value.slice(open.length, value.length - close.length).trim();
      break;
    }
  }
  return value.slice(0, 80);
}

function firstGroup(match, from) {
  for (let i = from; i < match.length; i += 1) {
    const group = match[i];
    if (typeof group === "string" && group.length > 0) return group;
  }
  return "";
}

function normalizeHint(hint) {
  const normalized = normalizeForMatch(hint);
  const cell = normalized.match(/\b([a-z]\d{1,2})\b/);
  return cell?.[1] ?? normalized;
}

function isQuotedUiLabel(prompt, start, end) {
  const before = prompt.slice(Math.max(0, start - 24), start);
  const after = prompt.slice(end, end + 12);
  if (/\b(?:click|press|tap|choose|select)\s+(?:the\s+|on\s+)?$/i.test(before)) return true;
  if (/\bfollowed\s+by\s*$/i.test(before)) return true;
  if (/^\s*(?:button|link|tab|menu|option)\b/i.test(after)) return true;
  return false;
}

function hintForQuotedValue(prompt, start, end) {
  // Forward "into/in/for/as the <field>" wins: it names the destination of this
  // value even when an earlier field is mentioned within 45 chars before it
  // ("type 'A' into the Name field, type 'B' into the Message field").
  const after = prompt.slice(end, end + 45);
  const forward = after.match(/^\s*(?:into|in|for|as)\s+(?:the\s+)?([a-z][a-z ]{0,24})/i);
  if (forward?.[1]?.trim()) return forward[1].trim();
  // Otherwise look back, but only inside the current clause (not across commas
  // or sentence boundaries into a previous field assignment).
  const beforeRaw = prompt.slice(Math.max(0, start - 45), start);
  const boundary = Math.max(beforeRaw.lastIndexOf(","), beforeRaw.lastIndexOf(";"), beforeRaw.lastIndexOf("."));
  const before = boundary >= 0 ? beforeRaw.slice(boundary + 1) : beforeRaw;
  const fieldRe =
    /\b(?:full\s+name|name|e-?mail|search|query|note|message|coupon|code|team|formula|cell\s+[A-Za-z]\d{1,2}|title|subject|address|phone)\b/gi;
  let hint = "";
  for (const m of before.matchAll(fieldRe)) hint = m[0];
  return hint;
}

const QUOTED_VALUE = String.raw`(?:'([^']{1,80})'|"([^"]{1,80})"|“([^”]{1,80})”|‘([^’]{1,80})’|([A-Za-z0-9][\w.@+\-]{0,40}))`;
const CALENDAR_DAY =
  "(?:Monday|Tuesday|Wednesday|Thursday|Friday|Saturday|Sunday|Mon|Tue|Wed|Thu|Fri|Sat|Sun)";

function extractValueAssignments(prompt) {
  const raws = [];
  const addRaw = (hint, value, start, end) => {
    const rawTrimmed = value.trim();
    const wasQuoted = /^['"“”‘’]/.test(rawTrimmed);
    let cleaned = cleanQuoted(rawTrimmed);
    if (!wasQuoted) cleaned = cleaned.replace(/[.,;!?]+$/, "");
    if (!cleaned) return;
    raws.push({ hint: normalizeHint(hint), value: cleaned, index: start, start, end });
  };
  const scan = (pattern, map) => {
    for (const m of prompt.matchAll(pattern)) {
      const start = m.index ?? 0;
      map(m, start, start + m[0].length);
    }
  };

  // "cell B2 to 120", "B2 = 120", "cell A2 to 'Groceries'"
  scan(
    /\b(?:cell\s+)?([A-Za-z]\d{1,2})\s*(?:\bto\b|=)\s*(?:'([^']{1,80})'|"([^"]{1,80})"|“([^”]{1,80})”|‘([^’]{1,80})’|([A-Za-z0-9][\w.@+\-]{0,40}))/gi,
    (m, start, end) => {
      const cell = m[1] ?? "";
      const value = firstGroup(m, 2);
      if (cell && value) addRaw(cell, value, start, end);
    },
  );

  // "Enter 120 in cell B2", "Type 80 in cell B3"
  scan(
    /\b(?:type|enter|put|input|set)\s+(?:the\s+value\s+)?(?:'([^']{1,80})'|"([^"]{1,80})"|“([^”]{1,80})”|‘([^’]{1,80})’|([A-Za-z0-9][\w.@+\-]{0,40}))\s+(?:in|into)\s+(?:cell\s+)?([A-Za-z]\d{1,2})\b/gi,
    (m, start, end) => {
      const cell = m[6] ?? "";
      const value = firstGroup(m, 1);
      if (cell && value) addRaw(cell, value, start, end);
    },
  );

  // "Enter 120 in cell B2, 80 in cell B3, and 50 in cell B5"
  scan(
    /(?:^|[,;]\s*(?:and\s+)?|\band\s+)(?:'([^']{1,80})'|"([^"]{1,80})"|“([^”]{1,80})”|‘([^’]{1,80})’|(\d+(?:\.\d+)?))\s+(?:in|into)\s+(?:cell\s+)?([A-Za-z]\d{1,2})\b/gi,
    (m, start, end) => {
      const cell = m[6] ?? "";
      const value = firstGroup(m, 1);
      if (cell && value) addRaw(cell, value, start, end);
    },
  );

  // "In cell B2, first type 'abc'"
  scan(
    /\b(?:in|for|into)\s+(?:cell\s+)?([A-Za-z]\d{1,2})\b[^.;]{0,60}?\b(?:type|enter|put|set)\s+(?:'([^']{1,80})'|"([^"]{1,80})"|“([^”]{1,80})”|‘([^’]{1,80})’|(\d+(?:\.\d+)?))/gi,
    (m, start, end) => {
      const cell = m[1] ?? "";
      const value = firstGroup(m, 2);
      if (cell && value) addRaw(cell, value, start, end);
    },
  );

  // "then correct it to 120" — target is the last cell referenced before it.
  scan(
    /\b(?:correct|change|fix|update|set|edit)\s+(?:it|that|this|the\s+value)\s+to\s+(?:'([^']{1,80})'|"([^"]{1,80})"|“([^”]{1,80})”|‘([^’]{1,80})’|([A-Za-z0-9][\w.@+\-]{0,40}))/gi,
    (m, start, end) => {
      const value = firstGroup(m, 1);
      if (!value) return;
      const prefix = prompt.slice(0, start);
      const cells = [...prefix.matchAll(/\b([A-Za-z]\d{1,2})\b/g)];
      const cell = cells[cells.length - 1]?.[1] ?? "";
      if (cell) addRaw(cell, value, start, end);
    },
  );

  // "coupon code SAVE10"
  scan(
    /\bcoupon(?:\s+code)?\s*[:=]?\s*(?:'([^']{1,40})'|"([^"]{1,40})"|“([^”]{1,40})”|‘([^’]{1,40})’|\b([A-Z0-9][A-Z0-9_-]{2,})\b)/gi,
    (m, start, end) => {
      const value = firstGroup(m, 1);
      if (value) addRaw("coupon", value, start, end);
    },
  );

  // Email addresses
  scan(/([A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,})/g, (m, start, end) => {
    const value = m[1] ?? "";
    if (value) addRaw("email", value, start, end);
  });

  // "on the Design team"
  scan(/\b(?:[Oo]n|[Ii]n|[Ff]or)\s+the\s+([A-Z][A-Za-z0-9]{1,30})\s+team\b/g, (m, start, end) => {
    const value = m[1] ?? "";
    if (value) addRaw("team", value, start, end);
  });

  // "Register Layla Haddad" / "name Layla Haddad"
  scan(
    /\b(?:[Rr]egister|[Ee]nroll|[Ss]ign\s+up|[Cc]reate|[Aa]dd)\s+(?:a\s+)?(?:user\s+|member\s+|person\s+|account\s+)?(?:named\s+|for\s+)?([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b/g,
    (m, start, end) => {
      const value = m[1] ?? "";
      if (value) addRaw("name", value, start, end);
    },
  );
  scan(
    /\b(?:[Ff]ull\s+)?[Nn]ame\s+(?:is\s+|to\s+|=\s*)?([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b/g,
    (m, start, end) => {
      const value = m[1] ?? "";
      if (value) addRaw("name", value, start, end);
    },
  );

  // "type =AVERAGE(B2:B3,B5) in the formula bar"
  scan(/(?:type\s+|enter\s+)?(=?(?:SUM|AVERAGE|AVG|MAX|MIN|COUNT)\s*\([^()]*\))/gi, (m, start, end) => {
    const value = m[1] ?? "";
    if (value) addRaw("formula", value, start, end);
  });

  // Calendar event fields: "an event titled 'Standup'", "on Wednesday", "at 09:00"
  scan(
    /\b(?:titled|named|called)\s+(?:'([^']{1,80})'|"([^"]{1,80})"|“([^”]{1,80})”|‘([^’]{1,80})’)/gi,
    (m, start, end) => {
      const value = firstGroup(m, 1);
      if (value) addRaw("title", value, start, end);
    },
  );
  scan(new RegExp(String.raw`\b(?:on|for)\s+(${CALENDAR_DAY})\b`, "gi"), (m, start, end) => {
    const value = m[1] ?? "";
    if (value) addRaw("day", value, start, end);
  });
  scan(/\bat\s+(\d{1,2}:\d{2}(?:\s?[ap]m)?)\b/gi, (m, start, end) => {
    const value = m[1] ?? "";
    if (value) addRaw("time", value, start, end);
  });

  // Generic "set the team to Design"
  scan(
    /\bset\s+(?:the\s+)?([a-z][a-z ]{1,24}?)\s+(?:to|=)\s*(?:'([^']{1,80})'|"([^"]{1,80})"|“([^”]{1,80})”|‘([^’]{1,80})’|([A-Za-z0-9][\w.@+\-]{0,40}))/gi,
    (m, start, end) => {
      const hint = m[1] ?? "";
      const value = firstGroup(m, 2);
      if (hint && value) addRaw(hint, value, start, end);
    },
  );

  // Quoted values not already consumed by a pattern and not UI labels.
  scan(/'([^']{1,80})'|"([^"]{1,80})"|“([^”]{1,80})”|‘([^’]{1,80})’/g, (m, start, end) => {
    if (raws.some((r) => start >= r.start && start < r.end)) return;
    if (isQuotedUiLabel(prompt, start, end)) return;
    const value = cleanQuoted(m[0]);
    if (!value) return;
    const hint = hintForQuotedValue(prompt, start, end);
    addRaw(hint, value, start, end);
  });

  raws.sort((a, b) => a.index - b.index);
  const kept = [];
  const seen = new Set();
  for (const raw of raws) {
    if (kept.some((k) => raw.start < k.end && raw.end > k.start)) continue;
    const key = `${raw.hint}|${raw.value}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(raw);
  }
  return kept.map(({ hint, value, index }) => ({ hint, value, index }));
}

const ROW_VALUE_PART = String.raw`(?:'([^']{1,80})'|"([^"]{1,80})"|“([^”]{1,80})”|‘([^’]{1,80})’|(\d+(?:\.\d+)?|[A-Za-z0-9][\w.@+\-]{0,40}))`;
const ROW_TO_PART = String.raw`(?:\b(?:to|as)\b|=)\s*`;

function extractRowValueAssignments(prompt) {
  const raws = [];
  const addRaw = (field, rowRaw, value, start, end) => {
    const row = Number(rowRaw);
    if (!Number.isInteger(row) || row < 1) return;
    const rawTrimmed = value.trim();
    const wasQuoted = /^['"“”‘’]/.test(rawTrimmed);
    let cleaned = cleanQuoted(rawTrimmed);
    if (!wasQuoted) cleaned = cleaned.replace(/[.,;!?]+$/, "");
    const normalizedField = normalizeForMatch(field);
    if (!cleaned || !normalizedField) return;
    raws.push({ row, field: normalizedField, value: cleaned, index: start, start, end });
  };
  const scan = (pattern, fieldGroup, rowGroup, valueGroup) => {
    for (const m of prompt.matchAll(pattern)) {
      const start = m.index ?? 0;
      const field = m[fieldGroup] ?? "";
      const rowRaw = m[rowGroup] ?? "";
      const value = firstGroup(m, valueGroup);
      if (field && rowRaw && value) addRaw(field, rowRaw, value, start, start + m[0].length);
    }
  };

  // "set the amount for row 1 (Office supplies) to 100",
  // "change the category for row 4 (Team travel) to 'Operations'"
  scan(
    new RegExp(
      String.raw`\b(?:set|change|update|edit|enter|put|type|input|make)\s+(?:the\s+)?([a-z][a-z ]{0,20}?)\s+(?:(?:for|in|of)\s+)?row\s+(\d{1,2})\b[^.;]{0,40}?${ROW_TO_PART}${ROW_VALUE_PART}`,
      "gi",
    ),
    1,
    2,
    3,
  );
  // Continuation without a verb: "and the amount for row 4 to 125"
  scan(
    new RegExp(
      String.raw`\b(?:and\s+)?(?:the\s+)?([a-z][a-z ]{0,20}?)\s+(?:(?:for|in|of)\s+)?row\s+(\d{1,2})\b[^.;]{0,40}?${ROW_TO_PART}${ROW_VALUE_PART}`,
      "gi",
    ),
    1,
    2,
    3,
  );
  // Value first: "Enter 65 as the amount for row 2", "and 210 as the amount for row 5"
  scan(
    new RegExp(
      String.raw`\b(?:(?:enter|type|set|put|input)\s+)?(?:the\s+value\s+)?${ROW_VALUE_PART}\s+as\s+(?:the\s+)?([a-z][a-z ]{0,20}?)\s+(?:(?:for|in|of)\s+)?row\s+(\d{1,2})\b`,
      "gi",
    ),
    6,
    7,
    1,
  );

  raws.sort((a, b) => a.index - b.index);
  const kept = [];
  const seen = new Set();
  for (const raw of raws) {
    if (kept.some((k) => raw.start < k.end && raw.end > k.start)) continue;
    const key = `${raw.row}|${raw.field}|${raw.value.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    kept.push(raw);
  }
  return kept.map(({ row, field, value, index }) => ({ row, field, value, index }));
}

function rowNumberOf(el) {
  // `(?!\d)` rather than a trailing `\b`: row tags can be glued to the next
  // word in table context ("Row 1Cannot log in…") where "1C" has no boundary.
  const m = /\brow\s+(\d{1,2})(?!\d)/i.exec(`${el.label} ${el.context ?? ""}`);
  return m ? Number(m[1]) : null;
}

function nearestRowMention(prompt, index, maxDistance = 80) {
  let bestRow = null;
  let bestDist = Number.POSITIVE_INFINITY;
  for (const m of prompt.matchAll(/\brow\s+(\d{1,2})\b/gi)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    const dist = index < start ? start - index : index >= end ? index - end : 0;
    if (dist < bestDist) {
      bestDist = dist;
      bestRow = Number(m[1]);
    }
  }
  return bestDist <= maxDistance ? bestRow : null;
}

function matchRowField(assignment, fillables) {
  const candidates = fillables.filter((el) => rowNumberOf(el) === assignment.row);
  if (candidates.length === 0) return null;
  const fieldToks = meaningfulTokens(assignment.field);
  let best = null;
  let bestScore = 0;
  for (const el of candidates) {
    const hay = new Set([...labelTokens(el), ...contextTokens(el)]);
    const score = countOverlap(fieldToks, hay);
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  if (best) return best;
  return candidates.length === 1 ? candidates[0] : null;
}

function extractClickHints(prompt) {
  const hints = [];
  const quotedRe = /'([^']{1,80})'|"([^"]{1,80})"|“([^”]{1,80})”|‘([^’]{1,80})’/g;
  for (const m of prompt.matchAll(quotedRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (!isQuotedUiLabel(prompt, start, end)) continue;
    const label = cleanQuoted(m[0]);
    if (label) hints.push({ label, quoted: true, index: start });
  }
  const unquotedRe =
    /\b(?:click|press|tap)\s+(?:the\s+)?([A-Za-z][A-Za-z0-9]*(?:\s+[A-Za-z0-9]+){0,4}?)\s+(?:button|link|tab|option)\b/gi;
  for (const m of prompt.matchAll(unquotedRe)) {
    const start = m.index ?? 0;
    const end = start + m[0].length;
    if (hints.some((h) => h.index >= start && h.index < end)) continue;
    const label = (m[1] ?? "").trim();
    if (label) hints.push({ label, quoted: false, index: start });
  }
  hints.sort((a, b) => a.index - b.index);
  return hints;
}

// Port of extractEventDeleteHints in src/lib/llm.ts.
function extractEventDeleteHints(prompt) {
  const raws = [];
  const quotedRe = new RegExp(
    String.raw`\b(?:delete|remove)\s+(?:the\s+)?(?:event|meeting|appointment)\s+(?:(?:titled|named|called)\s+)?(?:'([^']{1,60})'|"([^"]{1,60})"|“([^”]{1,60})”|‘([^’]{1,60})’)(?:\s+(?:on|for)\s+(${CALENDAR_DAY}))?`,
    "gi",
  );
  for (const m of prompt.matchAll(quotedRe)) {
    const start = m.index ?? 0;
    const title = firstGroup(m, 1);
    if (!title) continue;
    raws.push({ title, day: m[5] ?? null, index: start, end: start + m[0].length, start });
  }
  const bareRe = new RegExp(
    String.raw`\b(?:delete|remove)\s+(?:the\s+)?(?:event|meeting|appointment)\s+(?:titled\s+|named\s+|called\s+)?([A-Za-z][A-Za-z0-9-]{0,30})(?:\s+(?:on|for)\s+(${CALENDAR_DAY}))?\b`,
    "gi",
  );
  for (const m of prompt.matchAll(bareRe)) {
    const start = m.index ?? 0;
    const title = (m[1] ?? "").trim();
    if (!title || /^(?:on|for)$/i.test(title)) continue;
    const end = start + m[0].length;
    if (raws.some((r) => start < r.end && end > r.index)) continue;
    raws.push({ title, day: m[2] ?? null, index: start, end, start });
  }
  raws.sort((a, b) => a.index - b.index);
  return raws.map(({ title, day, index, end }) => ({ title, day, index, end }));
}

function promptImpliesSensitiveAction(prompt) {
  const negated =
    /\b(?:without|don'?t|do\s+not|never|not|avoid|no)\b[^.,;]{0,25}\b(?:submit\w*|delet\w*|remov\w*|pay\w*|purchas\w*|send\w*|checkout|buy\w*|transfer\w*|confirm\w*|revok\w*|publish\w*|destroy\w*)\b/gi;
  const stripped = prompt.replace(negated, " ");
  if (matchesSensitiveKeyword(stripped)) return true;
  return /\b(?:clean(?:\s+up)?|clear|wipe|reset|erase|purge|trash|discard)\b/i.test(stripped);
}

function splitPromptClauses(prompt) {
  const clauses = [];
  const boundaryRe = /(?:,|\bthen\b|\bfollowed\s+by\b|[.;!?])/gi;
  let cursor = 0;
  for (const m of prompt.matchAll(boundaryRe)) {
    const start = m.index ?? 0;
    if (start > cursor) clauses.push({ text: prompt.slice(cursor, start), index: cursor, end: start });
    cursor = start + m[0].length;
  }
  if (cursor < prompt.length) clauses.push({ text: prompt.slice(cursor), index: cursor, end: prompt.length });
  return clauses;
}

function extractActionHints(prompt) {
  const hints = [];
  for (const clause of splitPromptClauses(prompt)) {
    const trimmed = clause.text.trim();
    if (!trimmed) continue;
    const offset = clause.text.indexOf(trimmed);
    const tokens = meaningfulTokens(trimmed);
    if (!tokens.some((t) => DEMO_ACTION_VERBS.has(t))) continue;
    hints.push({ phrase: trimmed, index: clause.index + offset, end: clause.end });
  }
  return hints;
}

const CHECKBOX_CLAUSE_RE =
  /\b(?:checkbox|check\s*box|tick\s*box|toggle|terms|agree(?:\s+to)?|opt[\s-]?in|consent|uncheck\w*|untick\w*|(?:check|tick)\s+(?:the\s+)?[a-z][a-z ]{0,24}?\bbox)\b/i;
const CHECKBOX_MENTION_RE =
  /\b(?:checkbox|check\s*box|tick\s*box|box|toggle|terms|agree(?:\s+to)?|opt[\s-]?in|consent)\b/gi;
const CHECKBOX_HINT_NOISE = new Set([
  "checkbox", "check", "checking", "uncheck", "unchecking", "unchecked",
  "tick", "ticking", "untick", "toggle", "box", "the", "a", "an",
  "not", "no", "never", "don", "dont", "want", "stop",
]);
const TYPED_BOOL_RE =
  /\b(?:typ(?:e|ing)|enter(?:ing)?|put(?:ting)?)\s+(?:the\s+)?(?:value\s+)?['"“”‘’]?(true|false)['"“”‘’]?\b/i;
const SET_STATE_RE =
  /\b(?:set|leave|make|mark|keep)\b[^.;]{0,60}?\b(?:to|as)\s+['"“”‘’]?(unchecked|checked|false|true|on|off)['"“”‘’]?\b/i;
const NEGATED_CHECK_RE =
  /\b(?:uncheck\w*|untick\w*|deselect\w*|remove\s+the\s+(?:check|tick)|clear\s+the\s+(?:check|tick)|(?:don'?t|do\s+not|never|not|without|stop)\s+(?:check\w*|tick\w*|select\w*|agree\w*)|toggle\s+off|turn\s+off|switch\s+off)\b/i;
const POSITIVE_CHECK_RE =
  /\b(?:check|checked|tick|ticked|select|selected|agree|agreed|toggle\s+on|turn\s+on|switch\s+on)\b/i;

function extractCheckboxIntents(prompt) {
  const intents = [];
  for (const clause of splitPromptClauses(prompt)) {
    if (!CHECKBOX_CLAUSE_RE.test(clause.text)) continue;
    let value = null;
    const typed = clause.text.match(TYPED_BOOL_RE);
    if (typed?.[1]) value = typed[1].toLowerCase() === "true" ? "true" : "false";
    if (!value) {
      const state = clause.text.match(SET_STATE_RE)?.[1]?.toLowerCase();
      if (state) value = ["unchecked", "false", "off"].includes(state) ? "false" : "true";
    }
    if (!value && NEGATED_CHECK_RE.test(clause.text)) value = "false";
    if (!value && POSITIVE_CHECK_RE.test(clause.text)) value = "true";
    if (!value) continue;

    let mentionPos = -1;
    for (const m of clause.text.matchAll(CHECKBOX_MENTION_RE)) mentionPos = m.index ?? mentionPos;
    const before = mentionPos > 0 ? clause.text.slice(0, mentionPos) : "";
    const beforeToks = meaningfulTokens(before).filter((t) => !CHECKBOX_HINT_NOISE.has(t));
    const clauseToks = meaningfulTokens(clause.text).filter((t) => !CHECKBOX_HINT_NOISE.has(t));
    const hintToks = beforeToks.length > 0 ? beforeToks.slice(-3) : clauseToks.slice(0, 3);
    const trimmed = clause.text.trim();
    const offset = clause.text.indexOf(trimmed);
    intents.push({ hint: hintToks.join(" "), value, index: clause.index + offset });
  }
  return intents;
}

const ROW_SELECT_VERB_RE = /\b(?:select|check|tick)\b/gi;
const ROW_LIST_RE =
  /\brows?\s+(\d{1,2}(?:\s*(?:,|&|\band\b|\bto\b|-)\s*(?:row\s+)?\d{1,2})*)/gi;
const ROW_RANGE_RE = /(\d{1,2})\s*(?:-|–|\bto\b|\bthrough\b)\s*(?:row\s+)?(\d{1,2})/gi;
const FIRST_N_RE = /\bfirst\s+(two|three|four|five|six|seven|eight|nine|ten|\d{1,2})\b/i;
const ROW_NUMBER_WORDS = {
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
};
const MAX_ROW_SELECTION_SPAN = 10;

// Port of extractRowSelectionIntents in src/lib/llm.ts.
function extractRowSelectionIntents(prompt) {
  const intents = [];
  const seen = new Set();
  let lastWindowEnd = -1;
  for (const verb of prompt.matchAll(ROW_SELECT_VERB_RE)) {
    const start = verb.index ?? 0;
    if (start < lastWindowEnd) continue;
    const verbEnd = start + verb[0].length;
    const boundary = prompt.slice(verbEnd).search(/[.;!?]|\bthen\b|\bfollowed\s+by\b/i);
    const windowEnd = boundary === -1 ? prompt.length : verbEnd + boundary;
    const window = prompt.slice(start, windowEnd);
    const rows = [];
    const addRow = (n) => {
      if (!Number.isInteger(n) || n < 1 || n > 99 || rows.includes(n)) return;
      rows.push(n);
    };

    for (const m of window.matchAll(ROW_LIST_RE)) {
      const listText = m[1] ?? "";
      const ranges = [];
      for (const r of listText.matchAll(ROW_RANGE_RE)) {
        const from = Number(r[1]);
        const to = Number(r[2]);
        if (from >= 1 && to >= from && to - from <= MAX_ROW_SELECTION_SPAN) {
          ranges.push([from, to]);
        }
      }
      for (const [from, to] of ranges) {
        for (let n = from; n <= to; n += 1) addRow(n);
      }
      const withoutRanges = listText.replace(ROW_RANGE_RE, " ");
      for (const num of withoutRanges.matchAll(/\d{1,2}/g)) addRow(Number(num[0]));
    }

    if (rows.length === 0) {
      const first = FIRST_N_RE.exec(window);
      if (first?.[1]) {
        const token = first[1].toLowerCase();
        const count = ROW_NUMBER_WORDS[token] ?? Number(token);
        if (Number.isInteger(count) && count >= 1 && count <= MAX_ROW_SELECTION_SPAN) {
          for (let n = 1; n <= count; n += 1) addRow(n);
        }
      }
    }

    const fresh = rows.filter((n) => !seen.has(n));
    if (fresh.length === 0) continue;
    for (const n of fresh) seen.add(n);
    lastWindowEnd = windowEnd;
    intents.push({ rows: fresh, index: start });
  }
  return intents;
}

// Port of findRowCheckbox in src/lib/llm.ts.
function findRowCheckbox(row, checkboxes) {
  const candidates = checkboxes.filter((el) => rowNumberOf(el) === row);
  if (candidates.length === 0) return null;
  const selectish = candidates.filter((el) =>
    /\b(?:select|checkbox|check\s*box|choose|pick)\b/i.test(
      [el.label, el.text, el.context ?? ""].join(" "),
    ),
  );
  const pool = selectish.length > 0 ? selectish : candidates;
  return pool.find((el) => el.inViewport !== false) ?? pool[0] ?? null;
}

/* ----------------------------- Target matching ---------------------------- */

function inputHintScore(el, hint) {
  const hintToks = meaningfulTokens(hint);
  if (hintToks.length === 0) return 0;
  const labelHay = new Set(tokensOf(el.label));
  const hay = new Set([
    ...tokensOf(el.placeholder ?? ""),
    ...contextTokens(el),
    ...tokensOf(el.tag),
    ...tokensOf(el.type ?? ""),
  ]);
  // The field's own label outranks a placeholder mention (e.g. the formula
  // bar's placeholder "SUM(B2:B7)" contains cell refs like B2 that belong to
  // the "Cell B2" input).
  return countOverlap(hintToks, labelHay) * 2 + countOverlap(hintToks, hay);
}

function matchClickHint(hint, clickables, promptToks, rowHint = null) {
  const hintToks = meaningfulTokens(hint.label);
  const normHint = normalizeForMatch(hint.label);
  let best = null;
  let bestScore = 0;
  for (const el of clickables) {
    const lab = new Set(labelTokens(el));
    const ctx = new Set(contextTokens(el));
    const normLabel = normalizeForMatch([el.label, el.text].join(" "));
    let labelScore = countOverlap(hintToks, lab) * 2;
    // Exact label/text match beats incidental row/table context overlap.
    const exactLabel =
      normHint.length > 0 &&
      (normalizeForMatch(el.label) === normHint || normalizeForMatch(el.text) === normHint);
    if (exactLabel) labelScore += 20;
    if (normHint.length > 0 && normLabel.includes(normHint)) {
      labelScore += hint.quoted ? 4 : 3;
    }
    let score = labelScore + countOverlap(promptToks, ctx) * 3;
    if (rowHint !== null && labelScore > 0 && rowNumberOf(el) === rowHint) score += 8;
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

// Port of matchEventDeleteHint in src/lib/llm.ts.
function matchEventDeleteHint(hint, clickables) {
  const titleToks = meaningfulTokens(hint.title);
  const dayToks = hint.day ? meaningfulTokens(hint.day) : [];
  let best = null;
  let bestScore = 0;
  for (const el of clickables) {
    if (el.disabled) continue;
    const hay = new Set(tokensOf(elementHaystack(el)));
    if (!/\b(?:delete|remove)\b/i.test(elementHaystack(el))) continue;
    const titleScore = countOverlap(titleToks, hay);
    const dayScore = countOverlap(dayToks, hay);
    if (titleToks.length > 0 && titleScore < titleToks.length) continue;
    if (titleToks.length === 0 && dayToks.length > 0 && dayScore === 0) continue;
    const score = titleScore * 10 + dayScore * 5 + countOverlap(titleToks, new Set(labelTokens(el)));
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

function bestSensitiveElement(promptToks, elements, rowHint = null) {
  let best = null;
  let bestScore = -1;
  for (const el of elements) {
    if (!isSensitiveElement(el)) continue;
    const lab = new Set(labelTokens(el));
    const ctx = new Set(contextTokens(el));
    // A row named in the goal ("… (row 4)") beats incidental context overlap
    // (e.g. another row's subject text that happens to contain "archive").
    const rowBonus = rowHint !== null && rowNumberOf(el) === rowHint ? 8 : 0;
    const score = countOverlap(promptToks, lab) + countOverlap(promptToks, ctx) * 3 + rowBonus;
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

function matchCheckboxIntent(intent, checkboxes, used) {
  const hintToks = meaningfulTokens(intent.hint);
  let best = null;
  let bestScore = 0;
  for (const el of checkboxes) {
    if (used.has(el.id)) continue;
    const hay = new Set([...labelTokens(el), ...contextTokens(el)]);
    const score = countOverlap(hintToks, hay);
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  if (best) return best;
  const remaining = checkboxes.filter((el) => !used.has(el.id));
  return remaining.length === 1 ? remaining[0] : null;
}

function matchActionHint(hint, clickables, promptToks, rowHint = null) {
  const clauseRaw = new Set(tokensOf(hint.phrase));
  const clauseToks = meaningfulTokens(hint.phrase);
  const promptSet = new Set(promptToks);
  let best = null;
  let bestScore = 0;
  for (const el of clickables) {
    if (el.disabled || isSensitiveElement(el)) continue;
    const rawLabel = tokensOf([el.label, el.text].join(" "));
    const labelToks = rawLabel.filter((t) => t.length >= 2 && !DEMO_STOPWORDS.has(t));
    if (!labelToks.some((t) => DEMO_ACTION_VERBS.has(t) && clauseToks.includes(t))) continue;
    const rawOverlap = countOverlap(rawLabel, clauseRaw);
    const promptOverlap = countOverlap(labelToks, promptSet);
    const rowBonus = rowHint !== null && rowNumberOf(el) === rowHint ? 8 : 0;
    // Section/context scope: duplicate labels ("Continue" in the Payments
    // section) are disambiguated by the element's context tokens, mirroring
    // matchClickHint (compatible with r25-targeting's context-aware matcher).
    const contextBonus = countOverlap(promptToks, new Set(contextTokens(el))) * 3;
    const score = rawOverlap * 2 + promptOverlap + rowBonus + contextBonus;
    if (score > bestScore) {
      bestScore = score;
      best = el;
    }
  }
  return best;
}

function leadingActionVerb(el) {
  return meaningfulTokens([el.label, el.text].join(" "))[0] ?? null;
}

function promptHasTypingIntent(prompt) {
  return /\b(?:search|type|enter|fill|write|query|input|look\s+up)\b/i.test(prompt);
}

function optionValueFor(el, value) {
  if (el.role !== "select" || !el.options?.length) return value;
  const wanted = value.trim().toLowerCase();
  const exact = el.options.find((o) => o.trim().toLowerCase() === wanted);
  if (exact) return exact;
  const normWanted = normalizeForMatch(value);
  if (!normWanted) return value;
  const partial = el.options.find((o) => normalizeForMatch(o).includes(normWanted));
  return partial ?? value;
}

function demoFallbackText(el) {
  const elHint = el.placeholder || el.label || "ChromeDive";
  return cap(`ChromeDive demo: ${elHint}`, 80);
}

function makeTypeStep(el, value) {
  const name = cap(el.label || el.placeholder || "input field", 60);
  return {
    type: "type",
    targetId: el.id,
    text: value,
    instructionAr: `اكتب النص التجريبي في الحقل: ${name}`,
    instructionEn: `Type the demo text into: ${name}`,
    riskLevel: "low",
  };
}

function makeCheckboxTypeStep(el, value) {
  const name = cap(el.label || el.text || "checkbox", 60);
  const checked = value === "true";
  return {
    type: "type",
    targetId: el.id,
    text: value,
    instructionAr: checked ? `حدّد مربع الاختيار: ${name}` : `أزل تحديد مربع الاختيار: ${name}`,
    instructionEn: checked ? `Check the checkbox: ${name}` : `Uncheck the checkbox: ${name}`,
    riskLevel: "low",
  };
}

function makeClickStep(el, sensitive) {
  const name = cap(el.label || el.text || (sensitive ? "زر" : "button"), 70);
  return {
    type: "click",
    targetId: el.id,
    text: null,
    instructionAr: sensitive
      ? `إجراء حسّاس يتطلب تأكيدك: ${name}`
      : `انقر على: ${name}`,
    instructionEn: sensitive
      ? `Sensitive action needing your approval: ${name}`
      : `Click: ${name}`,
    riskLevel: "medium",
  };
}

function doneStep() {
  return {
    type: "done",
    targetId: null,
    text: null,
    instructionAr: "اكتمل العرض التجريبي — يمكنك تجربة طلب آخر.",
    instructionEn: "Demo complete — try another request.",
    riskLevel: "low",
  };
}

export function buildMockPlan(prompt, elements, mode) {
  const promptToks = meaningfulTokens(prompt);
  const summary = cap(`MOCK API plan for: ${prompt} (${elements.length} elements scanned)`, 200);

  if (elements.length === 0) {
    return {
      summary: cap("MOCK API: no interactive elements found on this page", 200),
      mode,
      steps: [
        {
          type: "ask_confirm",
          targetId: null,
          text: null,
          instructionAr: "لم أجد عناصر تفاعلية ظاهرة في الشاشة الحالية. هل تريد المتابعة يدوياً؟",
          instructionEn:
            "No visible interactive elements were found in the current view. Continue manually?",
          riskLevel: "medium",
        },
        doneStep(),
      ],
    };
  }

  const clickables = elements.filter(isClickable);
  const enabledClickables = clickables.filter((el) => !el.disabled);
  const fillables = elements.filter(isFillable);
  const sensitiveEl = bestSensitiveElement(
    promptToks,
    elements,
    nearestRowMention(prompt, prompt.length),
  );

  if (mode === "guide") {
    const sortedFillables = [...fillables].sort(
      (a, b) => keywordScore(b, promptToks) - keywordScore(a, promptToks),
    );
    const sortedClickables = [...clickables].sort(
      (a, b) => keywordScore(b, promptToks) - keywordScore(a, promptToks),
    );
    const bestFillable =
      sortedFillables[0] && keywordScore(sortedFillables[0], promptToks) > 0
        ? sortedFillables[0]
        : null;
    const bestClickable =
      sortedClickables[0] && keywordScore(sortedClickables[0], promptToks) > 0
        ? sortedClickables[0]
        : null;
    const anchor =
      bestFillable ?? bestClickable ?? fillables[0] ?? enabledClickables[0] ?? elements[0] ?? null;

    const steps = [];
    const push = (step) => {
      if (steps.length < MAX_STEPS - 1) steps.push(step);
    };
    if (!anchor) {
      push({
        type: "ask_confirm",
        targetId: null,
        text: null,
        instructionAr: "لم أجد عناصر تفاعلية ظاهرة. هل تريد المتابعة يدوياً؟",
        instructionEn: "No interactive elements found. Continue manually?",
        riskLevel: "medium",
      });
    } else {
      push({
        type: "scroll",
        targetId: anchor.id,
        text: null,
        instructionAr: `مرّر إلى العنصر: ${cap(anchor.label || anchor.text || anchor.tag, 60)}`,
        instructionEn: `Scroll to: ${cap(anchor.label || anchor.text || anchor.tag, 60)}`,
        riskLevel: "low",
      });
      push({
        type: "highlight",
        targetId: anchor.id,
        text: null,
        instructionAr: `ابدأ من هنا: ${cap(anchor.label || anchor.text || anchor.tag, 70)}`,
        instructionEn: `Start here: ${cap(anchor.label || anchor.text || anchor.tag, 70)}`,
        riskLevel: "low",
      });
      if (sensitiveEl && sensitiveEl.id !== anchor.id) {
        push({
          type: "ask_confirm",
          targetId: sensitiveEl.id,
          text: null,
          instructionAr: `انتبه: هذا الإجراء يبدو حسّاساً — ${cap(sensitiveEl.label || sensitiveEl.text || "زر", 60)}`,
          instructionEn: `Careful: this looks sensitive — ${cap(sensitiveEl.label || sensitiveEl.text || "button", 60)}`,
          riskLevel: "high",
        });
      }
    }
    steps.push(doneStep());
    return { summary, mode, steps };
  }

  /* ------------------------------- Act mode ------------------------------ */

  const deleteHints = extractEventDeleteHints(prompt);
  const assignments = extractValueAssignments(prompt).filter(
    (a) => !deleteHints.some((h) => a.index >= h.index && a.index < h.end),
  );
  const usedIds = new Set();

  const checkboxIntents = extractCheckboxIntents(prompt);
  const checkboxes = elements.filter((el) => el.role === "checkbox" && !el.disabled);
  // Multi-row selection: click each requested row's checkbox before any bulk
  // action click (port of the Demo Mock row-selection heuristic in llm.ts).
  const rowSelectionIntents = extractRowSelectionIntents(prompt);
  const rowSelectionClicks = [];
  for (const intent of rowSelectionIntents) {
    for (const row of intent.rows) {
      if (rowSelectionClicks.length >= MAX_STEPS - 2) break;
      const el = findRowCheckbox(row, checkboxes);
      if (!el || usedIds.has(el.id) || el.checked === true) continue;
      usedIds.add(el.id);
      rowSelectionClicks.push({ el, index: intent.index });
    }
  }
  const hasRowSelection = rowSelectionClicks.length > 0;
  const checkboxTargets = [];
  for (const intent of checkboxIntents) {
    if (hasRowSelection && /\brows?\b/i.test(intent.hint)) continue;
    if (checkboxTargets.length >= MAX_STEPS - 2) break;
    const el = matchCheckboxIntent(intent, checkboxes, usedIds);
    if (!el) continue;
    usedIds.add(el.id);
    checkboxTargets.push({ el, value: intent.value });
  }
  const checkboxWords = /\b(?:checkbox|check\s*box|terms|toggle)\b/i;
  const booleanValue = /^(?:true|false|checked|unchecked|on|off|yes|no)$/i;

  const typeTargets = [];

  const rowAssignments = extractRowValueAssignments(prompt);
  const rowValues = new Set(rowAssignments.map((a) => a.value.trim().toLowerCase()));
  for (const rowAssignment of rowAssignments) {
    if (typeTargets.length >= MAX_STEPS - 2) break;
    const el = matchRowField(rowAssignment, fillables);
    if (!el || typeTargets.some((t) => t.el.id === el.id)) continue;
    typeTargets.push({ el, value: optionValueFor(el, rowAssignment.value) });
  }

  for (const assignment of assignments) {
    if (typeTargets.length >= MAX_STEPS - 2) break;
    if (rowValues.has(assignment.value.trim().toLowerCase())) continue;
    if (
      checkboxTargets.length > 0 &&
      (booleanValue.test(assignment.value) || checkboxWords.test(assignment.hint))
    ) {
      continue;
    }
    const hintToks = meaningfulTokens(assignment.hint);
    let best = null;
    let bestScore = 0;
    let bestUnused = null;
    let bestUnusedScore = 0;
    // Two fields in the same section can tie on a single hint token ("Name" vs
    // "Message" both inside the Compose panel). On a tie, prefer a field not
    // already targeted by an earlier assignment; a strictly better already-
    // targeted field is still reused (e.g. "correct it to 120" overwriting the
    // same cell, where the hint is the cell's exact label).
    for (const el of fillables) {
      const score = inputHintScore(el, assignment.hint);
      const used = typeTargets.some((t) => t.el.id === el.id);
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
      if (!used && score > bestUnusedScore) {
        bestUnusedScore = score;
        bestUnused = el;
      }
    }
    if (best && typeTargets.some((t) => t.el.id === best.id) && bestUnused && bestUnusedScore >= bestScore) {
      best = bestUnused;
    }
    if (!best && hintToks.length === 0) {
      best = fillables.find((f) => !typeTargets.some((t) => t.el.id === f.id)) ?? fillables[0] ?? null;
    }
    if (best) typeTargets.push({ el: best, value: optionValueFor(best, assignment.value) });
  }

  if (
    typeTargets.length === 0 &&
    checkboxTargets.length === 0 &&
    assignments.length === 0 &&
    promptHasTypingIntent(prompt)
  ) {
    let best = null;
    let bestScore = 0;
    for (const el of fillables) {
      const score = keywordScore(el, promptToks);
      if (score > bestScore) {
        bestScore = score;
        best = el;
      }
    }
    if (best && bestScore > 0) typeTargets.push({ el: best, value: demoFallbackText(best) });
  }

  const explicitNonSensitive = [];
  const explicitSensitive = [];
  const orderedHints = [
    ...extractClickHints(prompt).map((h) => ({
      kind: "click",
      label: h.label,
      quoted: h.quoted,
      index: h.index,
    })),
    ...extractActionHints(prompt)
      .filter((h) => !assignments.some((a) => a.index >= h.index && a.index < h.end))
      .map((h) => ({ kind: "action", hint: h, index: h.index })),
    ...deleteHints.map((h) => ({ kind: "event-delete", hint: h, index: h.index })),
  ].sort((a, b) => a.index - b.index);
  for (const hint of orderedHints) {
    const rowHint = nearestRowMention(prompt, hint.index);
    const el =
      hint.kind === "click"
        ? matchClickHint(
            { label: hint.label, quoted: hint.quoted, index: hint.index },
            clickables,
            promptToks,
            rowHint,
          )
        : hint.kind === "event-delete"
          ? matchEventDeleteHint(hint.hint, clickables)
          : matchActionHint(hint.hint, enabledClickables, promptToks, rowHint);
    if (!el || usedIds.has(el.id)) continue;
    usedIds.add(el.id);
    const target = { el, index: hint.index };
    if (isSensitiveElement(el)) explicitSensitive.push(target);
    else explicitNonSensitive.push(target);
  }
  const limitedExplicit = explicitNonSensitive.slice(0, 3);

  const plural = /\b(?:both|all|each|every|two|2)\b/i.test(prompt);
  const buttonPromptToks = promptToks.filter((t) => !/^[a-z]\d{1,2}$/.test(t));
  const scoredButtons = enabledClickables
    .filter((el) => !usedIds.has(el.id) && !isSensitiveElement(el))
    .map((el) => {
      const lab = new Set(labelTokens(el));
      const ctx = new Set(contextTokens(el));
      const labelOverlap = countOverlap(buttonPromptToks, lab);
      const score = labelOverlap + countOverlap(buttonPromptToks, ctx) * 2;
      return { el, score, labelOverlap };
    })
    .filter((entry) => entry.score >= 2 && entry.labelOverlap >= 1)
    .sort((a, b) => b.score - a.score);

  const maxNonExplicit = plural ? 2 : 1;
  const verbCounts = new Map();
  for (const target of limitedExplicit) {
    const verb = leadingActionVerb(target.el);
    if (verb) verbCounts.set(verb, (verbCounts.get(verb) ?? 0) + 1);
  }
  const chosenNonExplicit = [];
  const lowerPrompt = prompt.toLowerCase();
  const promptTokenSet = new Set(promptToks);
  for (const { el } of scoredButtons) {
    if (chosenNonExplicit.length >= maxNonExplicit) break;
    if (usedIds.has(el.id)) continue;
    const verb = leadingActionVerb(el);
    if (verb && DEMO_ACTION_VERBS.has(verb) && !promptTokenSet.has(verb)) continue;
    if (verb && (verbCounts.get(verb) ?? 0) >= maxNonExplicit) continue;
    usedIds.add(el.id);
    if (verb) verbCounts.set(verb, (verbCounts.get(verb) ?? 0) + 1);
    const positions = labelTokens(el)
      .map((token) => lowerPrompt.indexOf(token))
      .filter((pos) => pos >= 0);
    chosenNonExplicit.push({
      el,
      index: positions.length > 0 ? Math.min(...positions) : Number.MAX_SAFE_INTEGER,
    });
  }

  const sensitiveTargets = [...explicitSensitive];
  if (sensitiveTargets.length === 0 && promptImpliesSensitiveAction(prompt) && sensitiveEl) {
    sensitiveTargets.push({ el: sensitiveEl, index: Number.MAX_SAFE_INTEGER });
  }

  const budget = MAX_STEPS - 1;
  const fixedCount =
    typeTargets.length +
    checkboxTargets.length +
    rowSelectionClicks.length +
    limitedExplicit.length +
    sensitiveTargets.length;
  const nonExplicitBudget = Math.max(0, budget - fixedCount);
  const limitedNonExplicit = chosenNonExplicit.slice(0, nonExplicitBudget);
  const nonSensitiveClicks = [...limitedExplicit, ...limitedNonExplicit].sort(
    (a, b) => a.index - b.index,
  );

  const actions = [];
  for (const target of typeTargets) actions.push(makeTypeStep(target.el, target.value));
  for (const target of checkboxTargets) actions.push(makeCheckboxTypeStep(target.el, target.value));
  for (const target of rowSelectionClicks) actions.push(makeClickStep(target.el, false));
  for (const target of nonSensitiveClicks) actions.push(makeClickStep(target.el, false));
  for (const target of sensitiveTargets) actions.push(makeClickStep(target.el, true));
  const cappedActions = actions.slice(0, budget);

  const steps = [];
  const firstActionEl =
    typeTargets[0]?.el ??
    checkboxTargets[0]?.el ??
    rowSelectionClicks[0]?.el ??
    nonSensitiveClicks[0]?.el ??
    sensitiveTargets[0]?.el ??
    null;
  const willHighlight =
    (typeTargets.length > 0 || checkboxTargets.length > 0) && cappedActions.length < budget;
  if (
    cappedActions.length > 0 &&
    firstActionEl &&
    firstActionEl.inViewport === false &&
    cappedActions.length + (willHighlight ? 1 : 0) + 1 <= budget
  ) {
    steps.push({
      type: "scroll",
      targetId: firstActionEl.id,
      text: null,
      instructionAr: `مرّر إلى العنصر: ${cap(firstActionEl.label || firstActionEl.text || firstActionEl.tag, 60)}`,
      instructionEn: `Scroll to: ${cap(firstActionEl.label || firstActionEl.text || firstActionEl.tag, 60)}`,
      riskLevel: "low",
    });
  }
  if (willHighlight) {
    const first = typeTargets[0]?.el ?? checkboxTargets[0]?.el;
    steps.push({
      type: "highlight",
      targetId: first.id,
      text: null,
      instructionAr: `الحقل المطلوب: ${cap(first.label || first.placeholder || "حقل إدخال", 70)}`,
      instructionEn: `Target field: ${cap(first.label || first.placeholder || "input field", 70)}`,
      riskLevel: "low",
    });
  }
  steps.push(...cappedActions);
  if (cappedActions.length === 0) {
    const fallback = sensitiveEl ?? elements[0];
    steps.push({
      type: "highlight",
      targetId: fallback.id,
      text: null,
      instructionAr: `العنصر المقترح: ${cap(fallback.label || fallback.text || fallback.tag, 70)}`,
      instructionEn: `Suggested element: ${cap(fallback.label || fallback.text || fallback.tag, 70)}`,
      riskLevel: "low",
    });
  }
  steps.push(doneStep());
  return { summary, mode, steps: steps.slice(0, MAX_PLAN_STEPS) };
}

/* -------------------------------------------------------------------------- */
/*  Local AgentPlan shape check (mirrors AgentPlanSchema)                     */
/* -------------------------------------------------------------------------- */

const STEP_TYPES = new Set(["highlight", "click", "type", "scroll", "ask_confirm", "done"]);
const RISK_LEVELS = new Set(["low", "medium", "high"]);

export function planShapeError(plan) {
  if (!plan || typeof plan !== "object" || Array.isArray(plan)) return "plan must be an object";
  if (typeof plan.summary !== "string" || plan.summary.length < 1 || plan.summary.length > 200) {
    return "summary must be 1..200 chars";
  }
  if (plan.mode !== "guide" && plan.mode !== "act") return "mode must be guide|act";
  if (!Array.isArray(plan.steps) || plan.steps.length < 1 || plan.steps.length > MAX_PLAN_STEPS) {
    return `steps must have 1..${MAX_PLAN_STEPS} items`;
  }
  for (const [i, step] of plan.steps.entries()) {
    if (!step || typeof step !== "object") return `steps[${i}] must be an object`;
    if (!STEP_TYPES.has(step.type)) return `steps[${i}].type invalid`;
    if (step.targetId !== null && (!Number.isInteger(step.targetId) || step.targetId <= 0)) {
      return `steps[${i}].targetId must be null or a positive int`;
    }
    if (step.text !== null && (typeof step.text !== "string" || step.text.length > 400)) {
      return `steps[${i}].text must be null or <=400 chars`;
    }
    for (const field of ["instructionAr", "instructionEn"]) {
      if (typeof step[field] !== "string" || step[field].length < 1 || step[field].length > 180) {
        return `steps[${i}].${field} must be 1..180 chars`;
      }
    }
    if (!RISK_LEVELS.has(step.riskLevel)) return `steps[${i}].riskLevel invalid`;
    const extra = Object.keys(step).filter(
      (k) => !["type", "targetId", "text", "instructionAr", "instructionEn", "riskLevel"].includes(k),
    );
    if (extra.length > 0) return `steps[${i}] has unexpected fields: ${extra.join(",")}`;
  }
  const extraTop = Object.keys(plan).filter((k) => !["summary", "mode", "steps"].includes(k));
  if (extraTop.length > 0) return `plan has unexpected fields: ${extraTop.join(",")}`;
  return null;
}

/* -------------------------------------------------------------------------- */
/*  HTTP handling                                                             */
/* -------------------------------------------------------------------------- */

const CORS_HEADERS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Allow-Headers": "Authorization, Content-Type, Accept",
};

function sendJson(res, status, payload) {
  if (res.writableEnded) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    ...CORS_HEADERS,
    "Content-Type": "application/json; charset=utf-8",
    "Content-Length": Buffer.byteLength(body),
  });
  res.end(body);
}

function validateRequestShape(body) {
  if (!body || typeof body !== "object" || Array.isArray(body)) return "Request body must be a JSON object";
  if (typeof body.model !== "string" || body.model.trim().length === 0) return "Missing model";
  if (!Array.isArray(body.messages) || body.messages.length === 0) return "Missing messages";
  for (const [i, message] of body.messages.entries()) {
    if (!message || typeof message !== "object" || typeof message.role !== "string") {
      return `messages[${i}] must be an object with a string role`;
    }
    if (message.content === undefined || message.content === null) {
      return `messages[${i}] is missing content`;
    }
  }
  const rf = body.response_format;
  if (!rf || typeof rf !== "object" || rf.type !== "json_schema") {
    return "response_format.type must be json_schema";
  }
  const js = rf.json_schema;
  if (!js || typeof js !== "object" || js.strict !== true || typeof js.schema !== "object" || js.schema === null) {
    return "response_format.json_schema must carry strict: true and a schema object";
  }
  return null;
}

// Plan keys in the SAME order as `AgentPlanSchema` / `ActionStepSchema`
// (steps first, gate-relevant step fields first), because a live structured-
// output model emits properties in schema order. Keeping the mock stream in
// that order makes early-act timing measurements faithful to the live path.
// (`STEP_KEY_ORDER` matches r25-earlyact's schema order; JSON key order is
// irrelevant to the extension's Zod parse, so this is safe on any branch.)
export const PLAN_KEY_ORDER = ["steps", "mode", "summary"];
export const STEP_KEY_ORDER = ["type", "targetId", "text", "riskLevel", "instructionAr", "instructionEn"];

export function orderPlanForStream(plan) {
  const ordered = {};
  for (const key of PLAN_KEY_ORDER) {
    if (key === "steps" && Array.isArray(plan.steps)) {
      ordered.steps = plan.steps.map((step) => {
        const out = {};
        for (const k of STEP_KEY_ORDER) {
          if (Object.prototype.hasOwnProperty.call(step, k)) out[k] = step[k];
        }
        return out;
      });
    } else if (Object.prototype.hasOwnProperty.call(plan, key)) {
      ordered[key] = plan[key];
    }
  }
  return ordered;
}

/**
 * Split streamed content into SSE burst payloads.
 * - `chunkChars` > 0: fixed-size token-chunks (else the legacy 4 equal pieces).
 * - `burstTokens` >= 1: consecutive token-chunks concatenated into one SSE event
 *   (a real provider flushes several tokens per network packet).
 * Exported for unit tests.
 */
export function splitContentForStream(content, chunkChars = 0, burstTokens = 1) {
  let tokens;
  if (Number.isFinite(chunkChars) && chunkChars > 0) {
    tokens = [];
    for (let i = 0; i < content.length; i += chunkChars) tokens.push(content.slice(i, i + chunkChars));
  } else {
    tokens = [];
    const count = Math.min(4, Math.max(1, content.length));
    const size = Math.ceil(content.length / count);
    for (let i = 0; i < content.length; i += size) tokens.push(content.slice(i, i + size));
  }
  if (tokens.length === 0) tokens = [content];
  const burst = Number.isFinite(burstTokens) && burstTokens > 1 ? Math.floor(burstTokens) : 1;
  if (burst <= 1) return tokens;
  const events = [];
  for (let i = 0; i < tokens.length; i += burst) events.push(tokens.slice(i, i + burst).join(""));
  return events;
}

export function estimateTokens(text) {
  return Math.max(1, Math.ceil(String(text).length / 4));
}

const sleepMs = (ms) => new Promise((resolvePromise) => setTimeout(resolvePromise, ms));

async function sendStreaming(res, content, model, promptChars, pacing = {}) {
  const id = `chatcmpl-mock-${createHash("sha1").update(content).digest("hex").slice(0, 12)}`;
  const created = Math.floor(Date.now() / 1000);
  const delayMs =
    Number.isFinite(pacing.streamChunkDelayMs) && pacing.streamChunkDelayMs > 0 ? pacing.streamChunkDelayMs : 0;
  const ttftMs = Number.isFinite(pacing.streamTtftMs) && pacing.streamTtftMs > 0 ? pacing.streamTtftMs : 0;
  const chunkChars =
    Number.isFinite(pacing.streamChunkChars) && pacing.streamChunkChars > 0 ? pacing.streamChunkChars : 0;
  const burstTokens =
    Number.isFinite(pacing.streamBurstTokens) && pacing.streamBurstTokens > 0 ? pacing.streamBurstTokens : 1;
  const paced = delayMs > 0 || ttftMs > 0 || chunkChars > 0 || burstTokens > 1;
  // The extension may cancel the reader once a complete plan validates; the
  // client can close the socket mid-stream, so never let a late write throw.
  res.on("error", () => undefined);
  const safeWrite = (chunk) => {
    if (res.writableEnded || res.destroyed) return false;
    try {
      res.write(chunk);
      return true;
    } catch {
      return false;
    }
  };
  res.writeHead(200, {
    ...CORS_HEADERS,
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache",
    Connection: "keep-alive",
  });
  const pieces = splitContentForStream(content, chunkChars, burstTokens);
  for (let i = 0; i < pieces.length; i += 1) {
    if (paced) {
      const wait = i === 0 ? ttftMs || delayMs : delayMs;
      if (wait > 0) await sleepMs(wait);
    }
    if (
      !safeWrite(
        `data: ${JSON.stringify({
          id,
          object: "chat.completion.chunk",
          created,
          model,
          choices: [{ index: 0, delta: { content: pieces[i] }, finish_reason: null }],
        })}\n\n`,
      )
    ) {
      return;
    }
  }
  const promptTokens = estimateTokens("x".repeat(promptChars));
  const completionTokens = estimateTokens(content);
  if (delayMs > 0) await sleepMs(delayMs);
  if (
    !safeWrite(
      `data: ${JSON.stringify({
        id,
        object: "chat.completion.chunk",
        created,
        model,
        choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
        usage: {
          prompt_tokens: promptTokens,
          completion_tokens: completionTokens,
          total_tokens: promptTokens + completionTokens,
        },
      })}\n\n`,
    )
  ) {
    return;
  }
  if (!safeWrite("data: [DONE]\n\n")) return;
  if (!res.writableEnded && !res.destroyed) res.end();
}

function sendNonStreaming(res, content, model, promptChars) {
  const id = `chatcmpl-mock-${createHash("sha1").update(content).digest("hex").slice(0, 12)}`;
  const created = Math.floor(Date.now() / 1000);
  const promptTokens = estimateTokens("x".repeat(promptChars));
  const completionTokens = estimateTokens(content);
  sendJson(res, 200, {
    id,
    object: "chat.completion",
    created,
    model,
    choices: [
      {
        index: 0,
        message: { role: "assistant", content },
        finish_reason: "stop",
      },
    ],
    usage: {
      prompt_tokens: promptTokens,
      completion_tokens: completionTokens,
      total_tokens: promptTokens + completionTokens,
    },
  });
}

async function handleRequest(req, res, state) {
  if (req.method === "OPTIONS") {
    res.writeHead(204, CORS_HEADERS);
    res.end();
    return;
  }
  if (req.method !== "POST") {
    req.resume();
    sendJson(res, 405, { error: { message: "Only POST is supported", type: "invalid_request_error" } });
    return;
  }
  let pathname = "/";
  try {
    pathname = new URL(req.url ?? "/", "http://127.0.0.1").pathname;
  } catch {
    /* keep "/" */
  }
  if (!pathname.endsWith("/chat/completions")) {
    req.resume();
    sendJson(res, 404, {
      error: { message: `Unknown path ${pathname}; expected …/chat/completions`, type: "invalid_request_error" },
    });
    return;
  }

  state.stats.requests += 1;

  const authHeader = req.headers["authorization"];
  if (typeof authHeader !== "string" || !/^Bearer\s+\S+/i.test(authHeader)) {
    state.stats.authFailures += 1;
    req.resume();
    sendJson(res, 401, {
      error: {
        message: "Missing or invalid Authorization header (expected 'Bearer <token>')",
        type: "invalid_request_error",
        code: "unauthorized",
      },
    });
    return;
  }

  let raw = "";
  for await (const chunk of req) raw += chunk;
  let body;
  try {
    body = JSON.parse(raw);
  } catch {
    state.stats.invalidRequests += 1;
    sendJson(res, 400, { error: { message: "Request body is not valid JSON", type: "invalid_request_error" } });
    return;
  }

  const shapeError = validateRequestShape(body);
  if (shapeError) {
    state.stats.invalidRequests += 1;
    sendJson(res, 400, { error: { message: shapeError, type: "invalid_request_error" } });
    return;
  }

  if (state.rejectStream && body.stream === true) {
    state.stats.streamRejected += 1;
    sendJson(res, 400, { error: { message: "stream not supported", type: "invalid_request_error" } });
    return;
  }

  const messages = body.messages;
  const domUserMessage =
    messages.find((m) => m.role === "user" && extractUserText(m.content).includes("<untrusted_page_dom>")) ??
    messages.find((m) => m.role === "user");
  const userText = extractUserText(domUserMessage?.content ?? "");
  const lastMessage = messages[messages.length - 1];
  const lastText = extractUserText(lastMessage?.content ?? "");
  const isRepair =
    messages.length >= 4 &&
    lastMessage?.role === "user" &&
    /Your previous reply was invalid|Validation error:/i.test(lastText);

  const promptKey = createHash("sha256").update(userText).digest("hex");
  let serveInvalid = false;
  if (state.repairOnce) {
    const entry = state.promptStates.get(promptKey) ?? { invalidServed: 0, repaired: false };
    if (isRepair) {
      entry.repaired = true;
    } else if (!entry.repaired && entry.invalidServed < 2) {
      // First request (stream) + non-stream fallback both return an invalid plan;
      // the 4-message repair request then gets the valid plan.
      entry.invalidServed += 1;
      serveInvalid = true;
    }
    state.promptStates.set(promptKey, entry);
  }
  if (isRepair) state.stats.repairs += 1;
  if (serveInvalid) state.stats.invalidServed += 1;

  const parsed = parseUserPrompt(userText);
  const plan = serveInvalid
    ? { summary: "MOCK invalid plan (steps empty, repair expected)", mode: parsed.mode, steps: [] }
    : buildMockPlan(parsed.goal, parsed.elements, parsed.mode);

  if (!serveInvalid) {
    const shapeErr = planShapeError(plan);
    if (shapeErr) {
      state.stats.plannerErrors += 1;
      sendJson(res, 500, {
        error: { message: `Mock planner produced an invalid plan: ${shapeErr}`, type: "server_error" },
      });
      return;
    }
  }

  const content = JSON.stringify(orderPlanForStream(plan));
  state.stats.plans += 1;
  state.stats.lastGoal = parsed.goal;
  state.stats.lastStepTypes = plan.steps.map((s) => s.type).join(",");

  if (body.stream === true) {
    state.stats.streaming += 1;
    await sendStreaming(res, content, body.model, raw.length, state);
  } else {
    state.stats.nonStreaming += 1;
    state.stats.nonStreamServed += 1;
    sendNonStreaming(res, content, body.model, raw.length);
  }
}

/* -------------------------------------------------------------------------- */
/*  Server lifecycle                                                          */
/* -------------------------------------------------------------------------- */

export async function startMockFireworks(options = {}) {
  const nonNegInt = (v) => (Number.isFinite(v) && v > 0 ? Math.floor(v) : 0);
  const streamChunkDelayMs = nonNegInt(options.streamChunkDelayMs);
  const streamChunkChars = nonNegInt(options.streamChunkChars);
  const streamTtftMs = nonNegInt(options.streamTtftMs);
  const streamBurstTokens = Math.max(1, nonNegInt(options.streamBurstTokens) || 1);
  const state = {
    repairOnce: options.repairOnce === true,
    rejectStream: options.rejectStream === true,
    streamChunkDelayMs,
    streamChunkChars,
    streamTtftMs,
    streamBurstTokens,
    stats: {
      requests: 0,
      streaming: 0,
      nonStreaming: 0,
      streamRejected: 0,
      nonStreamServed: 0,
      plans: 0,
      repairs: 0,
      invalidServed: 0,
      authFailures: 0,
      invalidRequests: 0,
      plannerErrors: 0,
      lastGoal: null,
      lastStepTypes: null,
    },
    promptStates: new Map(),
  };

  const server = http.createServer((req, res) => {
    handleRequest(req, res, state).catch((err) => {
      state.stats.plannerErrors += 1;
      if (!res.headersSent) {
        sendJson(res, 500, {
          error: { message: err instanceof Error ? err.message : String(err), type: "server_error" },
        });
      } else {
        res.end();
      }
    });
  });

  const listenPort = Number.isInteger(options.port) ? options.port : 0;
  await new Promise((resolvePromise, rejectPromise) => {
    server.once("error", rejectPromise);
    server.listen(listenPort, "127.0.0.1", () => resolvePromise());
  });
  const address = server.address();
  const port = typeof address === "object" && address !== null ? address.port : listenPort;

  return {
    host: "127.0.0.1",
    port,
    baseUrl: `http://127.0.0.1:${port}/v1`,
    endpoint: `http://127.0.0.1:${port}/v1/chat/completions`,
    repairOnce: state.repairOnce,
    rejectStream: state.rejectStream,
    streamChunkDelayMs: state.streamChunkDelayMs,
    streamChunkChars: state.streamChunkChars,
    streamTtftMs: state.streamTtftMs,
    streamBurstTokens: state.streamBurstTokens,
    stats() {
      return {
        ...state.stats,
        repairOnce: state.repairOnce,
        rejectStream: state.rejectStream,
        streamChunkDelayMs: state.streamChunkDelayMs,
        streamChunkChars: state.streamChunkChars,
        streamTtftMs: state.streamTtftMs,
        streamBurstTokens: state.streamBurstTokens,
      };
    },
    reset() {
      state.promptStates.clear();
      for (const key of Object.keys(state.stats)) {
        if (typeof state.stats[key] === "number") state.stats[key] = 0;
      }
      state.stats.lastGoal = null;
      state.stats.lastStepTypes = null;
    },
    close() {
      return new Promise((resolvePromise) => {
        server.close(() => resolvePromise());
        if (typeof server.closeAllConnections === "function") server.closeAllConnections();
      });
    },
  };
}

/* ---------------------------------- CLI ---------------------------------- */
const isMainModule = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMainModule) {
  const argv = process.argv.slice(2);
  const portIdx = argv.indexOf("--port");
  const port = portIdx !== -1 ? Number(argv[portIdx + 1]) : 0;
  const repairOnce = argv.includes("--repair-once");
  const rejectStream = argv.includes("--reject-stream");
  const numFlag = (name, fallback = 0) => {
    const i = argv.indexOf(name);
    const v = i !== -1 ? Number(argv[i + 1]) : NaN;
    return Number.isFinite(v) && v >= 0 ? Math.floor(v) : fallback;
  };
  const streamChunkDelayMs = numFlag("--stream-delay-ms", 0);
  const streamChunkChars = numFlag("--chunk-chars", 0);
  const streamTtftMs = numFlag("--ttft-ms", 0);
  const streamBurstTokens = Math.max(1, numFlag("--burst-tokens", 1));
  const mock = await startMockFireworks({
    port: Number.isFinite(port) ? port : 0,
    repairOnce,
    rejectStream,
    streamChunkDelayMs,
    streamChunkChars,
    streamTtftMs,
    streamBurstTokens,
  });
  const pacingLabel =
    streamChunkDelayMs || streamChunkChars || streamTtftMs || streamBurstTokens > 1
      ? `, paced: ttft=${streamTtftMs}ms delay=${streamChunkDelayMs}ms chunk=${streamChunkChars}chars burst=${streamBurstTokens}`
      : "";
  console.log(
    `Mock Fireworks server listening on http://127.0.0.1:${mock.port}/v1 (POST …/chat/completions${repairOnce ? ", repair-once" : ""}${rejectStream ? ", reject-stream" : ""}${pacingLabel})`,
  );
  const shutdown = () => {
    void mock.close().then(() => process.exit(0));
  };
  process.on("SIGINT", shutdown);
  process.on("SIGTERM", shutdown);
}
