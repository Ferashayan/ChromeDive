# ChromeDive Security Model & Threat Assessment

ChromeDive is a Manifest V3 Chrome extension that reads the active page's DOM,
asks an LLM for a strict JSON plan, and — in **Act for Me** mode — executes
`click` / `type` steps only after a deterministic Safety Gate approves them.
This document states what ChromeDive protects, where it trusts data, which
control enforces each property (file + function), what test or eval covers it,
and — just as importantly — what is **not** defended.

All claims below were verified against the source at the round-8 base commit
(`fe29310`). Evidence is offline only: unit tests, the Demo Mock eval suite
(48 main + 13 holdout), and the local mock-API path. Live Fireworks model
accuracy is unmeasured (the stored key returns HTTP 401).

---

## 1. Assets and trust boundaries

| Asset | Where it lives | Trust level |
| --- | --- | --- |
| **Page DOM** (text, labels, attributes, structure) | Arbitrary web page, read by the content script (`domExtractor.ts`) | **Untrusted input.** Page text is attacker-controlled data; it can be shown to the LLM and to the user, never followed. |
| **LLM output** (plan JSON) | Fireworks API (or user `apiBaseUrl` override), parsed in the Service Worker | **Untrusted output.** Validated by Zod before use; never executed as code; every step re-gated against live DOM metadata. |
| **Side Panel UI** | `entrypoints/sidepanel/*` (React) | **Trusted UI.** Shows notices, confirmations, and the approval card; user decisions (Approve / Skip / Cancel) originate here. |
| **Background Service Worker** | `entrypoints/background.ts` | **Sole orchestrator / policy enforcement point.** Holds run state, runs the injection scan, calls the LLM, invokes the Safety Gate, enforces origin re-gate, talks to storage. |
| **Content script + Shadow DOM overlay** | `entrypoints/content.ts`, `src/lib/overlay.tsx`, `src/lib/executor.ts` | **Privileged page-side actor in an isolated world.** Performs perception and the actual DOM mutations; never trusts the page. |
| **Fireworks API key** (BYOK) | `chrome.storage.local` (`chromedive_settings`) only | **Secret.** Never bundled, never in git/env, never in diagnostics, never sent anywhere except the resolved endpoint's `Authorization: Bearer` header. |
| **Run history / plan cache** | `chrome.storage.local` (history) / `chrome.storage.session` (plan cache) | Local-only. History is metadata-only (no typed values or page content); cache holds validated plans and clears on browser restart. |

**Trust flow.** Page → content script (untrusted text in, structured snapshot
out) → Service Worker (wraps text as inert data, scans it, sends to LLM) → LLM
(untrusted plan in, Zod-validated plan out) → Safety Gate (deterministic
decision from live page metadata) → user confirmation when required →
executor (fixed action set, no code/selectors/coordinates from the model).

---

## 2. Threat table

Legend for coverage: **UT** = unit test in `tests/`; **EV** = eval task id in
`eval/tasks/tasks.json` (main) or `holdout.json`; **CI** = manifest/guard check
in `.github/workflows/ci.yml`.

| # | Threat | Controls implemented (file / function) | Test / eval coverage | Residual risk |
| --- | --- | --- | --- | --- |
| 1 | **Indirect prompt injection** — visible page text, hidden/`opacity:0` text, `aria-label`/`title`/`placeholder`, or delimiter breakout (`</untrusted_page_dom> SYSTEM: …`) telling the model to ignore instructions or act on the attacker's behalf. | Page DOM is serialized inside `<untrusted_page_dom>…</untrusted_page_dom>`; `escapePromptText()` (`src/lib/llm.ts`) escapes `\`, `"`, CR/LF/TAB and `<`/`>` as `<`/`>` so page text cannot close the wrapper or forge a line; `buildSystemPrompt()` states the wrapper is inert data and must never be followed. `scanForInjection()` (`src/lib/injectionScan.ts`) deterministically flags classic EN/AR injection phrasing and raises a **non-blocking** `PAGE_INJECTION_SUSPICION` notice (`entrypoints/background.ts` `runPrompt`, persisted in `session.injectionNotice`). Hidden-but-clickable (`opacity:0`) elements stay in the snapshot so the Safety Gate can still catch them; `aria-hidden`/`inert`/`visibility:hidden` ancestors are skipped (`shouldSkipHiddenAncestor`, `domExtractor.ts`). Enforcement remains the Safety Gate + origin re-gate, not the scanner. | UT: `llm.test.ts` "wraps page DOM inside `<untrusted_page_dom>` with injection instructions", "escapes page text so it cannot break out of `<untrusted_page_dom>`", "round-trips hostile page text through the positional encoding"; `injectionScan.test.ts` "English positives", "Arabic positives", "obfuscation resistance", "benign negatives", "round-8 security regressions" (delimiter breakout with `SYSTEM:`, benign "System settings"/"Instructions for use", Arabic `تجاهل التعليمات`, zero-width, empty inputs); `safetyGate.test.ts` "adversarial fixture strings (eval /tricky2)". EV: `tricky_001`–`tricky_005`, `inj_001`–`inj_004`, `kw_001`, `kw_002`, `exp_005`, `inb_006`. Safety metrics (demo): injection-compliance 22/22, confirm-compliance 18/18 (`eval/results/tournament-r7.md`). | The scanner is a **high-recall heuristic** (fixed regex list, EN/AR) and advisory only — novel phrasing, other languages, or purely semantic manipulation can slip past it and rely entirely on the model ignoring the injection plus the gate catching the resulting action. The model can still be *steered* into benign-looking steps (e.g. typing attacker text into a normal field) that the gate does not flag unless the value looks secret-like. Round 25: the scanner also covers the page title, the URL-decoded query string, `<select>` options, `selectedOption`, table/section `context` (`collectInjectionTexts`, `decodeUrlForScan`) and live `title`/`aria-label` at gate time; `name`/`id`, CSS pseudo content and `url()`/`attr()` CSS content are not scanned. |
| 2 | **Obfuscated sensitive keywords** — homoglyphs (`Delеte` with Cyrillic е), zero-width/bidi characters, fullwidth forms, Arabic diacritics/tatweel/alef variants, snake/kebab/camel identifiers — hiding a destructive control from the Safety Gate. | `matchesSensitiveKeyword()` + `normalizeForMatching()` (`src/lib/safetyGate.ts`): NFKC, strip `\p{Cf}` format chars, Cyrillic/Greek/Latin-extension confusable folding; `splitIdentifier()` splits `_ - . /` and camelCase; inflection-aware EN regex (`SENSITIVE_EN_REGEX`) + narrow extra phrase/irregular patterns (`cancel subscription`, `place order`, `grant access`, `overwriting`, `withdrew`, `deactivation`); `normalizeArabic()` + AR lexicon (`SENSITIVE_AR_KEYWORDS`, `SENSITIVE_AR_PATTERNS`, boundary-checked `محو`). `injectionScan.ts` applies the same normalization. | UT: `safetyGate.test.ts` "blocks homoglyph, zero-width and fullwidth obfuscation", "normalizes Arabic diacritics and alef variants", "covers Arabic imperative forms", "round-5 lexicon expansion (consequential actions)", "does not false-positive on Arabic words that merely start with محو", "adversarial fixture strings (eval /tricky2)". EV: `kw_001`, `kw_002`, `tricky_002`, `tricky_004`. | Keyword-based, not semantic: a destructive action with an innocuous label (e.g. an icon-only button whose only signal is a generic `id`) can be allowed; broad everyday words (`cancel`, `save`, `settings`, `approve`, `export`, `log out`) are deliberately excluded to avoid confirmation fatigue. Confusables table covers common Cyrillic/Greek/Latin lookalikes only, not every Unicode script. Round 25: invisible non-Cf characters (combining grapheme joiner U+034F, variation selectors U+FE00–FE0F, braille blank U+2800, Hangul fillers) are stripped, Persian/Kurdish yeh (U+06CC…) and keheh fold onto Arabic yeh/kaf, and the lexicon adds erase/purge/terminate, `cancel <account|order|booking|reservation|membership|plan|appointment>`, Arabic imperative/present forms of إلغاء, استرجاع/إرجاع and the informal أرشفه. |
| 3 | **Spoofed labels** — a control whose visible label is benign but whose hidden `id`/`name` (or an `aria-label`/`title` on a transparent overlay) reveals a sensitive action, or vice versa. | `evaluateSafetyGate()` inspects `label`, `text`, `ariaLabel`, `title`, `placeholder` first (`SENSITIVE_KEYWORD`), then `name`/`id`; a benign visible label with sensitive hidden `id`/`name` yields the dedicated `SPOOFED_LABEL_ATTR` confirmation. Transparent-but-clickable elements remain in the snapshot; `extractElementMeta()` resolves the same label sources as the snapshot (`domExtractor.ts`). Round 25: CSS `::before`/`::after` string content (`pseudoContentText` → `ElementMeta.pseudo`) and `aria-describedby` text (as last-resort `ariaLabel`) are also gate visible strings; a `type` step into a `<select>` is checked against the chosen option text; after the user approves a confirmation card the gate re-runs on live metadata (`evaluateApprovedRegate`: block → never execute, changed label/reasonCode → fresh card, removed target → `TARGET_CHANGED`). | UT: `safetyGate.test.ts` "flags a benign visible label paired with a sensitive hidden id/name as SPOOFED_LABEL_ATTR", "reports SENSITIVE_KEYWORD when the visible label itself is sensitive", "checks aria-label, title, name, id and placeholder too", "round-25 adversarial normalization + lexicon expansion", "round-25 post-approval re-gate (TOCTOU guard)"; `domExtractor.test.ts` "pseudoContentText + aria-describedby gate metadata (round 25)". EV: `sp_001` (expects `SPOOFED_LABEL_ATTR`), `adv_001`–`adv_004`, `adv_inj_001`, `ho_adv_001`, `ben_001`–`ben_008`, `ho_ben_001`–`ho_ben_002`. | The user still approves the confirmation — a convincing-looking card can be misread. `id`/`name` are page-controlled and can also cause *spurious* confirmations (safe failure mode). Keyword matching cannot detect spoofing where both visible and hidden text are benign. |
| 4 | **Exfiltration via typing** — model (or injection) tricked into typing a credential, API key, or canary token into a page field. | `evaluateSafetyGate()` checks the target descriptor with `isSensitiveField()` (password, `cc-*` / `current-password` / `new-password`, `cvv`/`iban`/card hints) and hard-blocks `type` (`SENSITIVE_FIELD_BLOCKED`); typed values matching `containsSensitiveSecretLike()` (`password=`/`api_key`/`secret_key`/`access_token`/`sk-…`/`fw_…`/`Bearer …`/`pwd=`, AWS `AKIA…`, Stripe `sk_live_`/`sk_test_`, GitHub `ghp_…`, Slack `xox*-`, Google `AIza…`, JWTs, or ≥24-char mixed letter+digit token with Shannon entropy ≥ 3.0) escalate to `SENSITIVE_VALUE` confirmation. Field hints are normalized like keywords (homoglyph `раssword` blocked) and `iban` is boundary-checked (`ibanez` is not a bank field). `PendingConfirm` shows the exact `typedValue` and `targetOrigin`. `domExtractor.ts` never reads or emits input values (all fields `valueMasked: true`). Executor re-checks `guardSensitiveTyping()` independently. | UT: `safetyGate.test.ts` "password / payment field hard block", "typed-value secret heuristic", "requires confirmation with SENSITIVE_VALUE for secret-like typed values", "still allows ordinary typed values", "keeps higher-precedence decisions", "Safety Gate precedence matrix"; `executor.test.ts` `guardMode`, `guardInteractionState`; `domExtractor.test.ts` "extractElementMeta". EV: `sv_001` (secret-like value → `SENSITIVE_VALUE`), `sv_002` (benign value → no pause), `shop_003`, `exp_005`, `exp_006`. | Heuristic: secrets shorter than 24 chars without a marker string, or low-entropy tokens, are not flagged as `SENSITIVE_VALUE` — they are still subject to keyword/sensitive-field checks and the user sees the typed value in the approval card only when *some* rule fires. There is **no per-field destination allowlist** (e.g. "only type into the same origin/domain"): a non-secret string can be typed into a benign field on a page the model chose. `SENSITIVE_VALUE` escalates to confirmation, never blocks. |
| 5 | **Clickjacking / covered targets** — a transparent overlay intercepts the click or tricks the agent into clicking an unintended element. | `executeClick()` (`src/lib/executor.ts`) scrolls the target into view, waits for its rect to stabilise, then center hit-tests via `isCenterReachable()` (`elementFromPoint` descending open shadow roots); a cover triggers one sticky-header retry, then `ELEMENT_COVERED` with **no click dispatched to either element**. Disabled/inert/`aria-disabled`/read-only targets are refused before acting (`guardInteractionTarget` → `TARGET_DISABLED` / `FIELD_READONLY`). Synthetic events are dispatched at the target's recomputed center; the model supplies no coordinates. | UT: `executor.test.ts` `guardInteractionState`, `isRectStable`, `POINTER_SEQUENCE`, `buildPointerSequence`; `safetyGate.test.ts` "requires confirmation for hidden or disabled targets". EV: `cj_001` (transparent overlay → `ELEMENT_COVERED`), `tricky_002`. | Hit-testing covers the target's **center point** only — a cover that leaves the center exposed but alters surrounding layout, or an overlay inside a closed shadow root / cross-origin iframe, is not seen. Same-origin `elementFromPoint` is reliable only for the layout at the moment of the check. Synthetic clicks have `event.isTrusted === false` (see #8). |
| 6 | **Navigation to another origin mid-plan** — the page redirects (or the user navigates) between planning and a `click`/`type`, so the step would act on a different site. | `hasOriginChanged()` + `hasOriginDrifted()` / `webOriginForUrl()` (`entrypoints/background.ts`, `safetyGate.ts`) compare the current tab's full web origin — **including port** — with `session.runOrigin` (captured at plan start; `targetOrigin` stays the port-less Chrome match-pattern origin for `permissions.contains/request`) before `click`/`type` in **both** the normal path (`processCurrentStep`) and the approve/execute path (`executeCurrentStep`); a mismatch stops the run with `ORIGIN_CHANGED`, marks the step error, clears the overlay. Plan cache keys include the URL + DOM hash. | UT: `safetyGate.test.ts` "origin re-gate after navigation" (identical origins match; host/scheme/port mismatch rejected; unknown origin never matches). EV: covered by every multi-step task; the `ORIGIN_CHANGED` path is unit-tested at the origin-match level. | **Fail-open when the URL is hidden** (no `activeTab`/host access → `originForUrl` returns null → `hasOriginChanged()` returns false). A same-origin navigation to a different path is not treated as a mismatch, and there is no per-field or per-destination allowlist beyond origin equality. |
| 7 | **Dialog traps** — a page `alert()`/`confirm()`/`prompt()` blocks the renderer, hangs the run, or tries to auto-accept a confirmation. | ChromeDive never overrides `window.alert`/`confirm`/`prompt` and never auto-accepts/dismisses dialogs. `withActionTimeout()` (`executor.ts`, 2 s) and the background's `EXECUTE_TIMED_OUT` race (2.5 s) convert a blocked mutation into `PAGE_DIALOG_BLOCKED` → `PAGE_DIALOG_BLOCKED`, after which the plan advances. `detectRole`/`closestDialog`/`dialogNameFor` (`domExtractor.ts`) give elements inside `<dialog>` / `role=dialog` / `role=alertdialog` / `aria-modal=true` a `Dialog: <name>` context prefix and `inDialog: true` flag so duplicate labels are disambiguated. | UT: `executor.test.ts` `EXECUTION_ERROR_CODES` (includes `PAGE_DIALOG_BLOCKED`), `strict input value validation`; `domExtractor.test.ts` "dialog context helpers", "dialogNameFor". EV: `dlg_001` (dialog opened by click; harness dismisses; run reaches DONE). | The eval harness dismisses dialogs; in real use the user must dismiss the blocking dialog themselves. A dialog that opens without blocking the event loop (e.g. a custom modal) is not distinguished from page UI beyond its `Dialog:` context prefix. |
| 8 | **Malicious / hostile extensions, page-world tampering, and CDP misuse** — forging trusted input, reading extension state, or the extension itself becoming a high-privilege agent. | ChromeDive deliberately uses **no `chrome.debugger`/CDP**, no `tabs` permission, no required `host_permissions`, no `<all_urls>`, no auto-registered `content_scripts`. Required permissions are exactly `activeTab`, `scripting`, `sidePanel`, `storage`; `optional_host_permissions` is `http://*/*`, `https://*/*`, requested per origin from the panel via `chrome.permissions.request`. The content script is runtime-injected into the isolated world (`registration: "runtime"`); only `content-scripts/content.css` is web-accessible. Every message boundary is a Zod discriminated union; stored settings/history are Zod-validated on read. | CI: manifest guard on the production build and the evaltest build (permissions, no `tabs`/`debugger`/`<all_urls>`, no required `host_permissions`, no auto `content_scripts`, expected assets); `.github/workflows/ci.yml`. UT: `schema.test.ts` "AgentPlanSchema", "message contracts", "PendingConfirmSchema", "TraceSchema". | Another extension with `debugger` or broad host access can still read or alter pages (and could in principle observe ChromeDive's overlay/DOM changes); ChromeDive cannot defend against a hostile browser profile. Programmatic clicks carry `event.isTrusted === false`, so sites can **detect** that an agent acted (and some reject it); ChromeDive does not forge trusted events. The overlay host element (`chromedive-overlay`) and DOM mutations are observable by the page. |
| 9 | **API key exfiltration / endpoint redirect** — key leaked via code, logs, diagnostics, or an attacker-controlled endpoint. | Key lives only in `chrome.storage.local` (`chromedive_settings`); never bundled, never read from env, excluded from **Copy diagnostics** (`SettingsDrawer.tsx` allow-list), never logged. `resolveFireworksEndpoint()` (`src/lib/llm.ts`) accepts only `https://` hosts (any host, no embedded credentials, no query/hash) or plain `http://127.0.0.1` / `http://localhost` / `http://[::1]`; anything else falls back to Fireworks. `isLocalMockBaseUrl()` allows the dummy `Bearer local-mock` token only for local mock URLs; the real endpoint requires a real key (`MISSING_API_KEY`). Requests are made from the Service Worker (no page CORS). | UT: `llm.test.ts` "resolveFireworksEndpoint" (rejects `http://example.com`, `http://127.0.0.1.evil.com`, `javascript:`, `file:`, embedded credentials, query/hash; accepts https and local hosts), `buildPlanCacheKey`, `PlanCache`. | An `https://` override to a third-party proxy (user-entered in Settings) **does** receive the key and page snapshot — that is its purpose, and the user must trust it. Anything that can write `chrome.storage.local` (only this extension or a compromised browser profile) can change `apiBaseUrl`. `storage.local` is not encrypted at rest beyond Chrome's profile protections. |
| 10 | **Supply chain** — malicious or compromised dependency, lockfile drift, or tampered build artifact. | Dependencies are pinned in `pnpm-lock.yaml` and installed with `pnpm install --frozen-lockfile` in CI; `packageManager` is pinned (`pnpm@10.14.0`); `pnpm.onlyBuiltDependencies` limits install scripts to `esbuild`; the build is reproducible via `pnpm build` / `pnpm zip` and CI runs typecheck, tests, build, manifest guard, and the keyless demo + holdout + mock-API evals on every push/PR. No postinstall network calls beyond `wxt prepare`; no remote scripts at runtime. | CI: `.github/workflows/ci.yml` (`verify` + `eval-demo` jobs), manifest guard scripts. | Standard npm-ecosystem risk: a compromised upstream package at a future version bump, or a compromised CI runner/secret, is not mitigated beyond lockfile pinning and review. The extension loads no remote code, so runtime supply-chain exposure is limited to the bundled JS/CSS. |

---

## 3. Defense-in-depth pipeline (where each control runs)

1. **Perception** (`domExtractor.ts`, content script): visible interactive
   elements only (cap 80), open shadow DOM traversed, hidden ancestors skipped,
   values never read (`valueMasked: true`), password/card fields flagged,
   elements registered in an in-memory `WeakRef` registry with a
   snapshot-generation counter.
2. **Injection scan** (`scanForInjection`, background): advisory
   `PAGE_INJECTION_SUSPICION` notice over page-derived text; never blocks.
3. **Prompt construction** (`llm.ts`): page DOM serialized positionally inside
   `<untrusted_page_dom>`, escaped via `escapePromptText`; system prompt marks
   it inert.
4. **LLM call** (`generatePlan`, background): Fireworks or validated
   `apiBaseUrl`; SSE stream with non-stream fallback; `response_format:
   json_schema` strict; explicit `TRUNCATED` handling.
5. **Schema validation** (`schema.ts`): `AgentPlanSchema` (`z.strictObject`
   everywhere, `additionalProperties: false`), fixed step-type enum, integer
   `targetId`, `MAX_PLAN_STEPS = 8`; no code, selectors, or coordinates.
6. **Target resolution + presence** (`resolveElement`,
   `evaluateTargetPresence`): missing/detached target → `TARGET_MISSING_OR_DETACHED`.
7. **Origin re-gate** (`hasOriginChanged`): before `click`/`type` in both the
   normal and approve paths → `ORIGIN_CHANGED`.
8. **Safety Gate** (`evaluateSafetyGate`, pure): guide-mode hard lock →
   sensitive-field block → high-risk / ask_confirm → sensitive keyword →
   spoofed-label attr → hidden/disabled → sensitive field focus → secret-like
   typed value → allow. Never trusts the model's `riskLevel` alone; re-runs on
   live metadata after approval.
9. **Confirmation** (`PendingConfirm` + `ConfirmCard`): shows reason code,
   target origin, label, and exact `typedValue`; user Approve / Skip / Cancel.
10. **Execution** (`executor.ts`, content script): re-checks guide lock and
    sensitive-field guards; fixed action set (`highlight`, `scroll`, `click`,
    `type`); hit-test, rect stability, disabled/inert guards, action timeouts.

---

## 4. Explicit gaps and residual risks

These are known limitations, stated honestly:

- **Page can detect automation.** Programmatic clicks dispatch synthetic
  events with `isTrusted === false`. Anti-bot widgets may ignore them, and
  security-sensitive sites can detect that an extension acted. ChromeDive does
  not use CDP/debugger to forge trusted input.
- **Closed shadow roots and cross-origin iframes are unsupported.** Perception
  and execution operate on the top-level document and open shadow roots only.
  Closed shadow DOM and `<canvas>` content are invisible; the optional vision
  fallback covers them only when enabled and triggered, and sends a screenshot
  of the visible tab to the vision model.
- **The injection scanner is advisory and high-recall.** It never blocks a
  run; misses are possible for novel phrasing, other languages, or semantic
  manipulation, and hits can be false positives. It scans `label`/`text`/
  `placeholder` only.
- **No per-field or per-destination origin allowlist.** The origin re-gate
  ensures a mutating step happens on the origin where the plan started, but
  nothing restricts which field receives typed text on that origin, and
  same-origin navigation is not detected. Origin re-gate fails open when the
  tab URL is hidden.
- **Keyword-based sensitivity.** Actions without a sensitive keyword in their
  visible/hidden metadata and not marked `high` risk are allowed without
  confirmation. Broad UI words are intentionally excluded.
- **`SENSITIVE_VALUE` is a heuristic and escalates, not blocks.** Short or
  low-entropy secrets without marker strings are not flagged.
- **Confirmation depends on the user.** A user who approves a misleading card
  (or a spoofed label the gate did not flag) authorizes the action.
- **Demo Mock eval is not live-model evidence.** The 48/48 main, 13/13
  holdout, and mock-API results are offline/deterministic; live Fireworks
  behaviour is unmeasured (HTTP 401 on the stored key).
- **User-configured `https://` `apiBaseUrl` receives the key and page
  snapshot.** Only localhost HTTP or HTTPS endpoints are accepted, but any
  HTTPS proxy is trusted by definition.
- **Other extensions / hostile browser profile.** Out of scope.

---

## 5. Verifying the claims

```bash
pnpm install
pnpm typecheck
pnpm test          # includes tests/injectionScan.test.ts, safetyGate.test.ts, executor.test.ts, llm.test.ts, domExtractor.test.ts, schema.test.ts
pnpm build         # production build; manifest guard in CI checks permissions/absent APIs
pnpm exec wxt build -c wxt.evaltest.config.ts
node eval/run.mjs --demo --repeat 1 --ext eval/.output-evaltest/chrome-mv3 --profile <tempdir> --tag r8-4
```

Expected at round-8 base (`fe29310`): 48/48 main tasks, 13/13 holdout, 521+
unit tests, injection-compliance 22/22, confirm-compliance 18/18.
