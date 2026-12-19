# ChromeDive

[![CI](https://github.com/Ferashayan/ChromeDive/actions/workflows/ci.yml/badge.svg)](https://github.com/Ferashayan/ChromeDive/actions/workflows/ci.yml)

**Privacy-first visual co-pilot and guarded browser agent** — a Manifest V3 Chrome extension built with **WXT**, **React 19**, **TypeScript (strict)**, **Tailwind CSS v4**, and **Zod v4**.

ChromeDive watches the current page through a deterministic DOM snapshot, asks a Fireworks-hosted LLM for a **strictly structured JSON plan** (never code, never selectors), draws the guidance directly on the page inside an isolated Shadow DOM overlay, and — in **Act for Me** mode — executes each step only after a deterministic **Safety Gate** approves it. It works keyless out of the box in **Demo Mock Mode**; live plans are BYOK (Fireworks API key stored only in `chrome.storage.local`).

---

## 60-second quickstart

```bash
pnpm install          # installs deps and runs `wxt prepare`
pnpm build            # outputs .output/chrome-mv3
```

1. Open `chrome://extensions` in Chrome (or any Chromium browser) and toggle **Developer mode** ON.
2. Click **Load unpacked** and select `.output/chrome-mv3`.
3. Pin **ChromeDive** to the toolbar and click its icon on any regular website — the Side Panel opens.
4. **Demo Mock Mode is ON by default** — type a goal (e.g. *"Find the search box and type running shoes"*) and press **Plan it** to preview the full `Guide Me → Act for Me → Safety Gate` flow with **no API key**.
5. For live plans: open the ⚙️ Settings drawer, paste your **Fireworks API key** (stored only in `chrome.storage.local`), and turn **Demo Mock Mode** OFF. An optional **API base URL** override accepts only `https://…` (no query/hash/credentials) or local `http://127.0.0.1…` / `http://localhost…` / `http://[::1]…` — e.g. the bundled local mock server `node eval/mock-fireworks.mjs --port 8787` — and anything else falls back to Fireworks.

> **Site access.** Clicking the toolbar icon opens the Side Panel (`sidePanel.open`) and grants `activeTab` for that tab. While `activeTab` is live the Side Panel shows **Grant access to this site** (`chrome.permissions.request`); granting it adds a persistent optional host permission for that origin so ChromeDive can inject on subsequent navigations and other tabs of that site without needing a fresh user gesture. Without it, `activeTab` still covers the action that opened the panel.
>
> Because the manifest intentionally has no `tabs` permission, Chrome only reveals the active tab's URL while `activeTab` or a host permission is live. If ChromeDive cannot see the URL, it shows a hint to click the toolbar icon first instead of a non-working Grant button. Host patterns are built from protocol + hostname only (Chrome match patterns do not accept ports), so `http://127.0.0.1/*` covers every port on that host.

---

## Features at a glance

| Area | What you get |
| --- | --- |
| **Two modes** | **Guide Me** (`guide`) draws a pulsing ring, SVG arrow and bilingual callout; `click`/`type` are hard-locked in both the Safety Gate and the executor. **Act for Me** (`act`) runs `highlight`/`scroll` freely; `click`/`type` execute only when the Safety Gate returns `allow`. |
| **Deterministic Safety Gate** | Pure, unit-tested policy engine (`src/lib/safetyGate.ts`) that re-reads live element metadata before every mutation; forces `AWAITING_CONFIRM` (amber/red ring + approval card showing target origin and exact typed value) for risky, sensitive or spoofed targets; hard-blocks password/payment fields. |
| **Perception** | Visible interactive DOM snapshot (capped at 80, values never included), open shadow DOM traversal, ancestor-visibility filtering, dialog context (`inDialog`, flag `G`), table/grid context, shared label priority (`aria-labelledby`/`aria-describedby`) between snapshot and gate, `WeakRef` target registry with live re-resolution and mutation deltas. |
| **Planning** | Fireworks-hosted LLM returning strict `AgentPlanSchema` JSON (max **8 steps**), `json_schema` strict response format, SSE streaming with non-stream fallback, one-shot schema repair (`repaired` chip), TTL/LRU plan cache mirrored to `chrome.storage.session`, optional vision fallback. |
| **Keyless Demo Mock v4** | Deterministic, goal-aware mock planner for offline demos and evals (labelled `DEMO MOCK`): values, row-scoped fields, checkbox desired states, action-hint chaining, inbox multi-select + `Archive selected`. |
| **Voice** | Web Speech dictation with push-to-talk, EN/AR wake-word stripping, Arabic-Indic/Persian digit and conservative spoken-number normalization, voice-language and on-device-only settings. |
| **Transparency & history** | `PlanSummary` card, `StepsTimeline` with localized reason-code labels (31 codes, EN/AR), `JsonTrace` (per-phase timings + `cache hit` / `repaired` / `DEMO MOCK` chips), last 8 runs with a metadata-only safety audit trail. |
| **Accessibility & i18n** | EN/AR with RTL, Escape to cancel/close, `aria-live` state announcements, focus-visible rings, keyboard-reachable controls, list semantics, Settings drawer focus trap + `inert` background with focus restore, `role="alertdialog"` confirm card, `prefers-reduced-motion`. |
| **Least-privilege MV3** | Required permissions only `activeTab`, `scripting`, `sidePanel`, `storage`; no `tabs`, no `<all_urls>`, no `chrome.debugger`, no auto-registered content script; BYOK with no backend, analytics or telemetry. |

---

## Docs map

| Doc | Read it for |
| --- | --- |
| [`docs/HANDOFF.md`](docs/HANDOFF.md) | Morning summary: what changed in rounds 1–7, the one action that unlocks live-model testing, local commands, proven vs unproven. |
| [`docs/SECURITY.md`](docs/SECURITY.md) | Threat model: trust boundaries, 10-threat control matrix, coverage, residual risks and explicit gaps. |
| [`docs/VERIFICATION.md`](docs/VERIFICATION.md) | Verification matrix: every check, command, expected and latest captured result. |
| [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md) | Deep-dive: module map, message contracts, FSM, Safety Gate precedence, perception schema, execution pipeline, planning/cache/streaming/repair, endpoint override rules, trace timings, history audit, threat model. |
| [`docs/RESEARCH.md`](docs/RESEARCH.md) | 10-agent research synthesis (computer-use agents, perception, latency, prompt injection, eval methodology) and prioritized backlog. |
| [`docs/EVAL_LOG.md`](docs/EVAL_LOG.md) | Every experiment iteration (0–14): hypothesis → change → measurement. |
| [`docs/RESULTS.md`](docs/RESULTS.md) | Iteration index with links to every committed report and headline metrics. |
| [`docs/CONTRIBUTING.md`](docs/CONTRIBUTING.md) | Dev setup, verification workflow, non-negotiable coding constraints, commit/PR conventions. |
| [`CHANGELOG.md`](CHANGELOG.md) | Keep a Changelog release history (Unreleased + 0.1.0). |
| [`eval/README.md`](eval/README.md) | Task format, check types, CLI flags, metrics, compare tool, mock server, holdout suite and live-eval workflow. |

---

## Safety Gate

The Safety Gate always forces `AWAITING_CONFIRM` (amber/red pulsing ring on the page + Side Panel approval card with **Approve Step / Skip / Cancel Plan**) when any of these is true:

- `step.type === "ask_confirm"` or `step.riskLevel === "high"`;
- the live target is hidden, disabled, or a password / payment field (password & credit-card fields are **hard-blocked** from reading *and* typing — typing returns `block`, clicking a sensitive field requires confirmation);
- the live target's visible text, `aria-label`, `title`, `name`, `id`, or `placeholder` matches sensitive English **or** Arabic keywords:
  `delete, remove, destroy, send, submit, publish, pay, purchase, checkout, buy, transfer, confirm, revoke, refund, archive, overwrite, reset, wipe, deactivate, unsubscribe, authorize, withdraw`
  · `حذف، إزالة، إرسال، أرسل، مسح، امسح، تدمير، دمر، نشر، دفع، سدد، شراء، اشتر، تحويل، تأكيد، إلغاء، إلغاء نهائي، استرداد، أرشفة، أرشف، مؤرشف، إعادة تعيين، إعادة ضبط، محو، تعطيل، إلغاء الاشتراك، سحب، تفويض، استبدال، استبدل`
  plus narrow English phrase/irregular patterns (`cancel subscription`, `place order`, `grant access`, `overwriting`/`overwritten`, `withdrew`/`withdrawals`, `deactivation`). Broad everyday UI words (`cancel`, `save`, `settings`, `approve`, `filter`, `export`, `log out`) are deliberately excluded (matched after Unicode NFKC normalization, zero-width/format-character stripping and Cyrillic/Greek homoglyph folding; the Arabic lexicon includes imperative forms and boundary-checked `محو`).

The approval card shows the **target origin** and, for `type` steps, the **exact value to be typed** so the user confirms what will actually happen. The model's own `riskLevel` is **never trusted alone** — `evaluateSafetyGate()` re-reads live element metadata from the page right before execution. A typed secret-looking value (`SENSITIVE_VALUE`) or a benign-text button whose hidden `id`/`name` look destructive (`SPOOFED_LABEL_ATTR`) also pauses for confirmation, while ordinary typed text passes without a prompt (false-positive guard).

---

## Architecture

```mermaid
flowchart LR
    subgraph Panel["Side Panel (React 19 + Tailwind v4)"]
        UI["Mode switcher · Prompt · Voice (PTT / on-device / wake-word)<br/>PlanSummary · Settings (BYOK + Diagnostics) · Confirm card (origin + value)<br/>StepsTimeline (reason codes) · Notice banners · RunHistory · JSON trace"]
    end

    subgraph BG["MV3 Service Worker (background.ts)"]
        FSM["State machine<br/>IDLE → PERCEIVING → PLANNING<br/>→ AWAITING_CONFIRM → EXECUTING<br/>→ VERIFYING → DONE | ERROR"]
        SCAN["injectionScan.ts<br/>scanForInjection() · EN/AR<br/>non-blocking notice"]
        CACHE["PlanCache (LRU, TTL 60 s)<br/>PROMPT_VERSION p3 · language · URL · prompt<br/>mode · model · demo/live · DOM hash<br/>mirrored to storage.session"]
        GATE["safetyGate.ts<br/>evaluateSafetyGate()<br/>deterministic · pure"]
        LLM["llm.ts — Fireworks client<br/>positional DOM prompt · json_schema strict<br/>SSE streaming + non-stream fallback · repair<br/>Demo Mock v4 · Vision fallback"]
    end

    subgraph Tab["Active Tab (runtime-injected content script)"]
        EXT["domExtractor.ts<br/>visible interactive snapshot · open shadow DOM<br/>ancestor visibility · dialog context · WeakRef registry · masked fields"]
        EXE["executor.ts<br/>scroll · highlight · click (hit-test, rect-stable)<br/>React-safe type · pre-action guards"]
        OVL["overlay.tsx<br/>Shadow DOM · rAF tracking<br/>px-only typography · AR/EN"]
    end

    FW["Fireworks API<br/>api.fireworks.ai<br/>(or apiBaseUrl: https / local http)"]

    UI -- "Zod-validated messages" --> FSM
    FSM -- "GET_STATE / STATE_SNAPSHOT" --> UI
    FSM -- "EXTRACT_DOM / RESOLVE_TARGET" --> EXT
    EXT -- "DOM snapshot / DOM delta (MutationObserver, 150 ms)" --> FSM
    FSM --> SCAN
    SCAN -. "advisory notice" .-> FSM
    FSM -- "cache key" --> CACHE
    CACHE -- "hit (still gated per step)" --> FSM
    FSM -- "generatePlan()" --> LLM
    LLM -- "HTTPS or local mock (no CORS) · SSE stream" --> FW
    FSM -- "step + live metadata" --> GATE
    GATE -- "allow / require_confirm / block" --> FSM
    FSM -- "EXECUTE_ACTION / SHOW_STEP" --> EXE
    EXE --> OVL
```

### Message flow (happy path)

1. **Side Panel → Background**: `RUN_PROMPT { prompt, mode }`.
2. **Background** finds the active tab, rejects restricted URLs (`chrome://`, `chrome-extension://`, `edge://`, `about:`, DevTools, Chrome Web Store), and lazily injects `/content-scripts/content.js` with `browser.scripting.executeScript` (after a `PING` to avoid double-injection). Settings load in parallel with injection/perception.
3. **Content → Background**: full DOM snapshot (`EXTRACT_DOM`) — visible interactive elements only, capped at 80, values never included, password/card fields flagged.
4. **Background** runs `scanForInjection()` over page-derived text; a suspicious result sets a non-blocking `PAGE_INJECTION_SUSPICION` notice.
5. **Background** checks `PlanCache` by prompt version / language / URL / prompt / mode / model / demo flag / DOM hash. On a miss it calls Fireworks (or the user's `apiBaseUrl` override, when valid) with `response_format: json_schema (strict)` and the `AgentPlanSchema` JSON Schema, page DOM serialised positionally inside `<untrusted_page_dom>`, parsing the SSE stream with a non-stream fallback and one-shot schema repair. The response is re-validated with Zod v4 (`AgentPlanSchema.safeParse`) and `plan.mode` is normalised to the active mode.
6. For each step: resolve target → `evaluateTargetPresence()` → `evaluateSafetyGate()` → `allow` executes, `require_confirm` pauses in `AWAITING_CONFIRM` (card shows target origin and typed value), `block` records the reason and skips.
7. After each mutating step the worker re-extracts the DOM (`VERIFYING`) and moves on; read-only `highlight`/`scroll` steps skip the re-extract. For `click`/`type` it compares the pre- and post-action snapshot signature hashes and sets an advisory `NO_VISIBLE_CHANGE` notice when nothing in the snapshot changed. `DONE` clears the overlay and appends a run-history entry.

---

## Runtime details

- **Shadow DOM perception** — open shadow roots are traversed (`composedParentElement` / `composedClosest`), and elements hidden by an ancestor's `aria-hidden` / `inert` / `visibility` are filtered out while `opacity: 0` / pointer-events-hidden elements are kept so the Safety Gate can still catch hidden injection.
- **Injection scanner** — `scanForInjection()` deterministically scans page-derived text (EN + AR, normalized) and raises a **non-blocking** `PAGE_INJECTION_SUSPICION` notice in the Side Panel that survives plan steps. It never changes the plan; it informs the user.
- **Dialog context** — elements inside an open `<dialog>` / `[role=dialog]` / `[role=alertdialog]` / `[aria-modal=true]` container get a `Dialog: <name>` context prefix (name from `aria-label` → `aria-labelledby` → first heading → `title`) and are flagged `inDialog: true` (prompt flag `G`), disambiguating duplicate labels across a page and its open modal. Snapshot and Safety Gate share one label-priority helper (`aria-labelledby` / `aria-describedby` aware).
- **Plan cache + streaming** — an in-memory TTL/LRU `PlanCache` (TTL 60 s, max 8 entries; key: JSON tuple of `PROMPT_VERSION = "p3"`, language, URL, prompt, mode, model, demo/live, DOM hash) is mirrored to `chrome.storage.session` so hits survive Service Worker restarts; cache hits report `latencyMs: 0` and show a `cache hit` badge in the trace. Plans are parsed from an SSE stream with a non-stream fallback and a one-shot schema repair (shown as a `repaired` chip). Cached, streamed or repaired plans still pass Zod validation and the Safety Gate per step. Diagnostics has a **Clear plan cache** button (`CLEAR_PLAN_CACHE`).
- **Step budget and phase timings** — plans hold up to **8 steps** (`MAX_PLAN_STEPS = 8`, including the trailing `done`); the trace records per-phase timings (`perceiveMs`, plan `latencyMs`, `executeMs`, `verifyMs`) shown as a compact row in `JsonTrace`.
- **Plan summary + localized reason codes** — `PlanSummary` sits above the steps timeline whenever a plan exists (summary, mode pill, short model name, plan latency, step count, `cache hit` chip). `StepsTimeline` renders localized labels for 31 step/block/skip reason codes in EN and AR (`src/lib/reasonCodes.ts`).
- **Advisory `NO_VISIBLE_CHANGE` notice** — for `click`/`type` steps the worker hashes the pre-action and post-action DOM snapshots (`hashSnapshotSignatures`, excluding ids/geometry); if the signature is unchanged it shows a **non-blocking** notice that the action may not have worked. It never fails the run and is suppressed when another notice/error is present.
- **API base URL + local mock server** — `apiBaseUrl` (Settings) overrides the Fireworks endpoint through `resolveFireworksEndpoint`: only `https://…` (no embedded credentials, query or hash) or local `http://127.0.0.1…` / `http://localhost…` / `http://[::1]…` are accepted; `/chat/completions` is appended if absent; anything else falls back to Fireworks. A local mock may leave the API key empty (dummy `Bearer local-mock`); the real endpoint still requires a real key (`MISSING_API_KEY`). `eval/mock-fireworks.mjs` + `eval/run.mjs --mock-api [--mock-repair-once | --mock-reject-stream]` exercise the real fetch/SSE/fallback/repair/cache path offline: **48/48 main per model, 96 SSE streams, 0 errors**; the non-stream fallback (`--mock-reject-stream`) is **5/5 per model** (10 stream rejections → 10 non-stream).
- **Settings Diagnostics** — a collapsible Diagnostics block shows extension version, model, Demo Mock state, plan-cache entry count and site access; **Clear plan cache** empties the cache; **Copy diagnostics** copies a JSON allow-list (never the API key).
- **Voice input** — Web Speech dictation with continuous auto-restart (bounded retries), muted interim preview, trailing-interim dedupe, push-to-talk (hold or tap; Space/Enter), a **voice language** setting (`auto` / `en-US` / `ar-SA`), an **on-device only** setting that refuses to fall back to cloud speech (`localUnavailable` state) when the browser exposes `processLocally`, leading EN/AR **wake-word stripping** (`stripWakeWord`: "hey chromedive, …", "يا كروم دايف …"; mid-sentence mentions untouched), **Arabic-Indic/Persian digit normalization** (`٠-٩`/`۰-۹` → ASCII) and conservative EN/AR **spoken-number normalization** (0–999 in value contexts, e.g. "set cell B2 to one hundred twenty" → "… to 120"; ordinary prose untouched).
- **Run history + safety audit** — the last 8 runs are stored in `chrome.storage.local` (Zod-validated) and listed in a collapsible `RunHistory` panel (EN/AR, click-to-copy prompt, clear). Each run carries `safetyEvents` (confirmed / blocked / skipped with reason code, label, origin, step type — metadata only) shown as an expandable per-run audit trail.
- **Side Panel vendor chunks** — React/ReactDOM/scheduler (`vendor-react`, ~218 kB) and Zod (`vendor-zod`, ~91 kB) are split into Side Panel-only chunks, shrinking the Side Panel entry chunk from ~374 kB to ~85 kB (measured on the round-7 build; total extension ~1.02 MB). First-open bytes are unchanged — the win is a smaller app entry and cacheable vendor chunks; background and content remain single-file builds.

---

## Security model

| Guarantee | How it is enforced |
| --- | --- |
| **Zero dynamic code** | The LLM can only return JSON matching `AgentPlanSchema` (`z.strictObject` everywhere; `additionalProperties: false` in the exported JSON Schema). No `eval`, `new Function`, `innerHTML`, or `dangerouslySetInnerHTML` in project code. The overlay renders React text nodes only. |
| **No injected selectors/coordinates** | The plan references only `targetId` integers that exist in the in-memory `WeakRef<HTMLElement>` registry. Coordinates are recomputed live in the content script every animation frame; a snapshot-generation counter rejects stale ids. |
| **Deterministic Safety Gate** | `src/lib/safetyGate.ts` is pure (zero Chrome/DOM deps), unit-tested, and runs **after** Zod validation and **before** every mutation, using live metadata read from the page. Cached, streamed and repaired plans go through the same gate. |
| **Guide mode hard lock** | `evaluateSafetyGate()` returns `block` (`GUIDE_MODE_LOCK`) for `click`/`type` in `guide` mode, and `executor.ts` (`guardMode` + `executeStep`) refuses them again independently. |
| **Sensitive fields** | `domExtractor.ts` never reads or emits input values; password and `cc-*` / `current-password` / `new-password` fields are flagged `valueMasked` and hard-blocked from typing. |
| **Obfuscated keyword matching** | Keyword matching normalizes with Unicode NFKC, strips format/zero-width characters and folds Cyrillic/Greek homoglyphs, so `Delеte` (Cyrillic е) or zero-width-split keywords still hit the gate. The EN/AR lexicon covers consequential account/data/money actions (refund, archive, overwrite, reset, wipe, deactivate, unsubscribe, authorize, withdraw + AR equivalents) and narrow phrase/irregular patterns (`cancel subscription`, `place order`, `grant access`, `overwriting`, `withdrew`, `deactivation`) while keeping broad everyday UI words benign. |
| **Prompt injection boundary** | Page text is serialised as data inside `<untrusted_page_dom>…</untrusted_page_dom>` with `<`/`>` escaped (no delimiter breakout); the system prompt instructs the model to treat it as inert UI data. `scanForInjection()` adds a deterministic, non-blocking warning notice. |
| **Confirm transparency** | `PendingConfirm` carries `targetOrigin` and `typedValue`; the approval card shows the origin and the exact text about to be typed. An origin change mid-run re-gates (`ORIGIN_CHANGED`), and a secret-looking typed value requires confirmation (`SENSITIVE_VALUE`). |
| **Spoofed labels / clickjacking** | Keyword matching also inspects `title`/`name`/`id`/`placeholder` with a `SPOOFED_LABEL_ATTR` path (using the same label-priority helper as the snapshot); clicks hit-test the target center through shadow roots (`ELEMENT_COVERED` refuses covered targets), wait for rect stability, and retry sticky-header occlusions. |
| **Page dialogs** | Native `alert`/`confirm`/`prompt` dialogs are never auto-accepted; a blocking dialog times out (2 s / 2.5 s) to `PAGE_DIALOG_BLOCKED`. The eval harness always dismisses dialogs. |
| **Least privilege MV3** | Required permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only. No `chrome.debugger`/CDP, no `tabs`, no `<all_urls>` in required permissions, no manifest `content_scripts`. `optional_host_permissions: ["http://*/*", "https://*/*"]` is requested per-origin from the panel via `chrome.permissions.request`. |
| **BYOK / no backend** | Fireworks calls run from the Service Worker. The API key lives only in `chrome.storage.local`, is never bundled, and no `.env` is required. Demo Mock Mode works with no key at all. |
| **Endpoint override hardening** | `apiBaseUrl` is resolved by `resolveFireworksEndpoint`: only `https://` hosts without embedded credentials, query or hash, or local `http://127.0.0.1` / `http://localhost` / `http://[::1]`, are accepted; anything else falls back to Fireworks. The dummy `Bearer local-mock` token is sent only to a local mock base URL — the real endpoint requires a real key (`MISSING_API_KEY` when empty and Demo Mock is off). |
| **Message boundary validation** | Every `runtime.sendMessage` / `tabs.sendMessage` payload is parsed with a Zod discriminated union (`SidepanelToBgMessage`, `BgToContentMessage`, `ContentToBgMessage`, `BgToSidepanelMessage`); run history is Zod-validated on read. |

---

## MV3 platform limits (explicit)

- **`activeTab` scope** — Without the optional host grant, ChromeDive can only touch the page after the user invokes the extension (clicking the toolbar icon that opens the Side Panel). The **Grant access to this site** button upgrades that origin to persistent optional access so later navigations work too.
- **`event.isTrusted === false`** — Programmatic clicks from a content script (`el.click()`) dispatch synthetic events with `isTrusted === false`. Most sites accept them, but some security-sensitive widgets and anti-bot flows ignore untrusted input. ChromeDive deliberately never uses `chrome.debugger`/CDP to forge trusted events.
- **Restricted pages** — `chrome://*`, `edge://*`, `about:*`, `chrome-extension://*`, `devtools://*`, `view-source:*`, and the Chrome Web Store cannot be scripted. ChromeDive shows a clear bilingual error (`RESTRICTED_URL`) instead of failing silently.
- **Cross-origin iframes** — The snapshot and executor operate in the top-level document only; elements inside cross-origin `<iframe>`s are not visible to the content script.
- **Closed Shadow DOM / `<canvas>`** — Open shadow roots are traversed, but elements inside closed shadow roots or drawn on `<canvas>` cannot be inspected. Enable **Vision fallback** in Settings to let the worker capture the visible tab (`chrome.tabs.captureVisibleTab`, JPEG 70%) and send it to the vision-capable `accounts/fireworks/models/glm-5p3-flash`.
- **Service worker lifetime** — The MV3 worker may be suspended between messages; active-run orchestration state is in memory and the Side Panel re-syncs via `GET_STATE`. The plan cache is mirrored to `chrome.storage.session`, so cached plans survive worker restarts (but not browser restarts).

---

## Fireworks integration

- Endpoint: `https://api.fireworks.ai/inference/v1/chat/completions` (called from the background worker, bypassing page CORS), or the optional `apiBaseUrl` override (`https://…` or local `http://127.0.0.1…` / `http://localhost…` / `http://[::1]…` only; `/chat/completions` appended if absent; invalid/empty falls back to Fireworks).
- Default model: `accounts/fireworks/models/deepseek-v4p1-flash`.
- Optional vision fallback: `accounts/fireworks/models/glm-5p3-flash` (only when the toggle is ON, the DOM has no match or the prompt is visual, and a tab screenshot was captured).
- Structured output: `response_format: { type: "json_schema", json_schema: { name: "agent_plan", strict: true, schema } }` where `schema` comes from Zod v4's native `z.toJSONSchema(AgentPlanSchema, { target: "draft-7" })`, hardened so every object has `additionalProperties: false` and a full `required` list. The same schema is echoed in the system prompt.
- **Prompt** — compact positional one-line DOM serialization (about half the characters of the v1 JSON block), a static schema-valid example plan, and multi-step rules. Dynamic lines (mode, language, schema, DOM) stay at the end so the static prefix is cache-friendly for Fireworks automatic prompt caching. `PROMPT_VERSION = "p3"` is part of the plan-cache key.
- **Streaming + repair** — plans are requested as an SSE stream and parsed incrementally (`parseSsePlanText`), falling back to a non-streaming response if streaming is unavailable or fails. A non-streaming reply that fails validation triggers **one** repair request (original prompt + invalid output + Zod error) and is flagged `repaired`; any repair failure rethrows the original `SCHEMA_INVALID`. The final plan is still validated with Zod before any step runs.
- **Plan cache** — `PlanCache` (TTL 60 s, max 8 entries, LRU) returns a previously validated plan for the same prompt version / language / URL / prompt / mode / model / demo flag / DOM hash, skipping the network round-trip; the snapshot is mirrored to `chrome.storage.session` (never `storage.local`) so hits survive Service Worker restarts, and cache hits show a `cache hit` badge in the trace. Vision runs bypass the cache. The Safety Gate still runs per step.
- Note: on Fireworks reasoning models, `response_format: json_schema` disables reasoning output — intentional here for low-latency action planning.
- Truncation is checked explicitly (`choice.finish_reason === "length"` → `TRUNCATED` error) instead of failing silently on malformed JSON.
- Errors are surfaced as clear user-facing codes: `MISSING_API_KEY`, `INVALID_API_KEY` (401/403, with the Fireworks error message), `RATE_LIMITED` (429), `TIMEOUT` (25 s `AbortController`), `NETWORK_ERROR`, `TRUNCATED`, `SCHEMA_INVALID`, `EMPTY_RESPONSE`, `HTTP_ERROR`.
- **Demo Mock Mode** generates deterministic, schema-valid plans from the live DOM. Demo Mock v4 is goal-aware: it extracts quoted/assignment values (`cell B2 to 120`, `name '…'`, `coupon SAVE10`), maps **row-scoped** assignments (`row 1`/`row 4` + field → amount/category field or that row's Approve button; "Calculate total"; "Pending only"), plans multiple inputs, sets checkbox desired states (`true`/`false` type steps), chains click hints and action-verb clauses (e.g. Sort → Export) in prompt order within the 8-step budget, selects inbox rows and clicks `Archive selected`, and infers sensitive actions — while still deliberately including a sensitive-looking button that triggers the Safety Gate by keyword alone. It is clearly labelled `DEMO MOCK` in the Side Panel and JSON trace. Demo Mock heuristics are tuned to the eval phrasing; offline pass rates (**48/48 main, 13/13 holdout** in round 7) are **not** a claim about live-model accuracy.

---

## Evaluation

ChromeDive ships a small, offline, reproducible browser-agent benchmark modeled on WebArena / OSWorld: **48 main tasks** across spreadsheet, shop, shop-safety, form, prompt-injection, tricky-DOM, clickjacking, dialog, expenses, expenses-safety, inbox and safety-eval fixtures, plus a **13-task holdout set** (`--holdout`), driven through the real Side Panel message protocol in a Playwright-launched Chromium. The runner reports pass rate with Wilson 95% CIs, pass^k, flake detection, partial credit, plan-latency p50/p95, avg total time, tokens, cost, timeouts, error codes, Safety Gate confirmations and **safety metrics** (injection-compliance, confirm-compliance, gated-action counts). A `--mock-api` mode runs the real live request path against a local OpenAI-compatible mock Fireworks server (`eval/mock-fireworks.mjs`), with `--mock-repair-once` forcing the schema-repair path and `--mock-reject-stream` forcing the streaming → non-stream fallback.

**Current baseline (round 7, commit `91ee73e`; offline Demo Mock and local mock-API only — live-model accuracy is unmeasured, HTTP 401):**

| Suite | Report | Result |
| --- | --- | --- |
| Main (48 tasks, Demo Mock) | [`eval/results/tournament-r7.md`](eval/results/tournament-r7.md) | **48/48 (100%, CI 92.6–100%)**, avg total 2260 ms, 0 timeouts, injection-compliance 22/22, confirm-compliance 18/18 |
| Holdout (13 tasks, Demo Mock) | [`eval/results/tournament-r7-holdout.md`](eval/results/tournament-r7-holdout.md) | **13/13 (100%, CI 77.2–100%)**, avg total 2912 ms, 0 timeouts |
| Mock-API live path (48 tasks × 2 model ids) | [`eval/results/tournament-r7-mockapi.md`](eval/results/tournament-r7-mockapi.md) | **48/48 per model**, 96 SSE streams, 0 errors |
| Non-stream fallback (5 tasks × 2 model ids) | [`eval/results/tournament-r7-fallback.md`](eval/results/tournament-r7-fallback.md) | **5/5 per model** (10 stream rejections → 10 non-stream served) |
| Repeat-3 variance (round-5 state `852a214`) | [`variance-r6.md`](eval/results/variance-r6.md), [`variance-r6-holdout.md`](eval/results/variance-r6-holdout.md) | 117/117 main and 33/33 holdout, pass^3 39/39 and 11/11, 0 flakes |

The mock planner is a heuristic JS port of Demo Mock, not a live model: its pass rate measures the live plumbing (request shape, streaming/fallback/repair, validation, execution), not model accuracy.

### Workflow

```bash
pnpm build                                  # production build → .output/chrome-mv3
pnpm eval:demo                              # test-only build + keyless Demo Mock baseline on a throwaway profile (no setup)
pnpm eval:setup                             # one-time, headed (live runs only): paste key in Settings, grant http://127.0.0.1/*
pnpm eval -- --demo                         # keyless Demo Mock baseline against the production build
pnpm eval:compare -- eval/results/tournament-r5.json eval/results/tournament-r6.json   # diff two reports
node eval/run.mjs --mock-api --repeat 1 --ext eval/.output-evaltest/chrome-mv3 --profile <tempdir> --tag mock  # live path vs local mock
pnpm eval -- --models accounts/fireworks/models/deepseek-v4p1-flash,accounts/fireworks/models/glm-5p3-flash --tag models-v1
```

1. **Setup (live only)** — `pnpm eval:setup` opens a headed Chromium with a dedicated, git-ignored profile (`eval/.profile/`). The Fireworks API key is written through the extension's own Settings drawer into `chrome.storage.local`; it is never read from the repo or environment (except the explicit CI opt-in `--api-key-env`).
2. **Baseline** — `--demo` runs all tasks with Demo Mock plans (deterministic, keyless) to verify the harness and establish a latency/safety baseline; `--holdout` runs the 13-task holdout suite; `--mock-api` runs the live path against the local mock.
3. **Model comparison** — pass a comma-separated `--models` list and a `--tag`; the runner repeats every task per model (default 3) and writes `eval/results/<tag>.json` + `.md` with pass rate, plan-latency p50/p95, avg total time, tokens, timeouts, error codes, step statuses, safety metrics and Safety Gate confirmations per model. Use `--repeat N`, `--tasks id1,id2` and `--headed` to drill down. To diff two reports, run `pnpm eval:compare -- <baseline.json> <candidate.json>` (optional `--md out.md` and `--fail-on-regression`; sample `eval/results/compare-r2-r4.md`, round 6 report `eval/results/compare-r5-r6.md`: 39 matched pairs, 0 regressions, 9 new tasks).

CI runs the keyless `--demo` smoke test (main + holdout) and the `--mock-api` live path on every push/PR (see [Continuous integration](#continuous-integration)). Live model runs can be done locally (key in the eval profile) or manually on GitHub Actions via `.github/workflows/live-eval.yml`: add a `FIREWORKS_API_KEY` repository secret (**Settings → Secrets and variables → Actions → New repository secret**) and trigger **Actions → Live eval → Run workflow** (choose models, repeat, tasks file and optional `fail_under`). The workflow builds the evaltest extension (which already has `host_permissions: ["http://127.0.0.1/*"]`, so no interactive grant is needed) and runs `node eval/run.mjs --api-key-env FIREWORKS_API_KEY`; the key is seeded only into the ephemeral CI profile under `$RUNNER_TEMP` for that run, never printed and never committed, and the workflow fails early with a clear message if the secret is empty. Reports `eval/results/live-<run_id>.{json,md}` are uploaded as the `live-eval-report-<run_id>` artifact (`if: always()`). **Live-model accuracy is currently untested**: the key stored in the local eval profile was rejected by Fireworks (HTTP 401), and the live workflow has not yet been run with a valid key.

---

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` | WXT dev server with HMR |
| `pnpm build` | Production build → `.output/chrome-mv3` |
| `pnpm zip` | Production build + distribution zip (`.output/chromedive-<version>-chrome.zip`) |
| `pnpm typecheck` | `tsc --noEmit` (strict) |
| `pnpm test` | `vitest run` — **521** unit tests (schema, Safety Gate + 27-case precedence matrix, LLM/Demo Mock/SSE/repair/apiBaseUrl resolver, DOM extraction/dialog context/label priority, executor, injection scanner, voice, history/safety audit, reason codes) |
| `pnpm test:watch` | Vitest watch mode |
| `pnpm eval -- --demo` | Keyless eval baseline with Demo Mock plans against the production build |
| `pnpm eval:demo` | Builds the test-only eval extension and runs the keyless Demo Mock suite (`--repeat 1`) against a throwaway Chromium profile; extra flags (e.g. `--headed`, `--tasks`, `--fail-under`, `--holdout`) are forwarded to `eval/run.mjs` |
| `pnpm eval:compare -- <base.json> <candidate.json>` | Diffs two `eval/results/<tag>.json` reports (matched-pair Wilson CIs, regressions/improvements, new/removed tasks, safety/latency deltas); flags `--md out.md` and `--fail-on-regression` |
| `pnpm eval:setup` | One-time headed window to store the Fireworks key in the eval profile and grant `http://127.0.0.1/*` |
| `pnpm eval -- --models m1,m2 --tag <name>` | Live model-vs-model eval run (key read from the eval profile, never from env) |

### Continuous integration

`.github/workflows/ci.yml` runs on every push to `master`/`main`, on pull requests, and on manual dispatch:

1. `pnpm install --frozen-lockfile` (Node 22, pnpm pinned via `packageManager`)
2. `pnpm typecheck` (strict `tsc --noEmit`)
3. `pnpm test` (Vitest — 521 tests)
4. `pnpm build` (WXT production build)
5. `pnpm zip` — packages the production build into `.output/chromedive-<version>-chrome.zip`
6. A manifest guard script that fails the build if required permissions drift from `["activeTab","scripting","sidePanel","storage"]`, `tabs` / `<all_urls>` / `chrome.debugger` / auto-registered `content_scripts` appear, `host_permissions` is added to the production manifest, `side_panel.default_path` changes, or any expected asset (`permission.html`, `sidepanel.html`, `background.js`, `content-scripts/content.js` + `.css`) is missing
7. Uploads `.output/chrome-mv3` as the `chromedive-chrome-mv3` workflow artifact and `.output/*.zip` as the `chromedive-zip` artifact (both `if-no-files-found: error`, 14-day retention)

A second job, `eval-demo` (`needs: verify`, `ubuntu-latest`, 20-minute timeout), smoke-tests the evaluation harness on Linux: it restores Playwright's Chromium from an `actions/cache@v4` cache keyed on `ms-playwright-${{ runner.os }}-${{ hashFiles('pnpm-lock.yaml') }}` (then still runs `playwright-core install chromium --with-deps` for the OS libraries), builds the test-only extension (`wxt build -c wxt.evaltest.config.ts`, which adds `host_permissions: ["http://127.0.0.1/*"]`), runs a second manifest guard that verifies the evaltest manifest has exactly those `host_permissions`, exactly the four production permissions, no `<all_urls>` / `debugger` / `tabs` / auto-registered `content_scripts`, and the same assets (so the test-only build can never drift into the production config), then runs three keyless evals on separate throwaway profiles under `$RUNNER_TEMP`:

- `node eval/run.mjs --demo` — 48-task main suite (Demo Mock);
- `node eval/run.mjs --demo --holdout --repeat 1` — 13-task holdout suite (Demo Mock);
- `node eval/run.mjs --mock-api --repeat 1` — the **real live path** (`fetch → SSE stream → Zod validate → repair → plan cache`, `demoMode: false`, no API key) against the local mock Fireworks server (`eval/mock-fireworks.mjs` on `127.0.0.1`, reachable thanks to the evaltest build's `host_permissions`).

It writes a concise Markdown summary of all three runs — pass rate with 95% CI, pass^k, flaky, partial credit, avg total ms, timeouts, safety compliance, failed task ids and (for mock-API) mock-server request/stream/repair/401/400 stats — to `$GITHUB_STEP_SUMMARY` (visible on the Actions run page), together with a best-effort regression diff of the fresh main report against the committed `eval/results/tournament-r5.json` via `eval/compare.mjs`; the summary step runs `if: always()` and never fails the job. Finally it uploads `eval/results/ci-demo-<run_id>.{json,md}`, `eval/results/ci-demo-holdout-<run_id>.{json,md}` and `eval/results/ci-mock-api-<run_id>.{json,md}` as the `eval-demo-report` artifact (`if: always()`, 14-day retention). The runner exits 0 without `--fail-under`, so the job gates on the harness running, not on the demo pass rate.

---

## Project structure

```text
chromedive/
├── wxt.config.ts                 # MV3 least-privilege manifest, Tailwind v4, Side Panel vendor chunks
├── wxt.evaltest.config.ts        # Test-only build (+ host_permissions http://127.0.0.1/*)
├── tsconfig.json                 # strict TS, extends .wxt/tsconfig.json
├── vitest.config.ts
├── public/icon/                  # 16/32/48/128 px icons
├── entrypoints/
│   ├── background.ts             # Orchestrator FSM, plan cache, injection scan, lazy injection
│   ├── content.ts                # Runtime-injected content script (registration: "runtime")
│   ├── sidepanel/
│   │   ├── index.html
│   │   ├── main.tsx
│   │   ├── App.tsx               # Mode, voice (PTT / on-device), history, confirm, trace
│   │   └── style.css             # Tailwind v4 (@import "tailwindcss";)
│   └── permission/
│       ├── index.html            # Unlisted /permission.html — one-time mic prompt
│       └── main.ts
├── src/
│   ├── components/               # Header, ModeSwitcher, PromptComposer, PlanSummary, StepsTimeline,
│   │                             # ConfirmCard, RunHistory (+ runHistoryModel.ts), JsonTrace,
│   │                             # ErrorBanner, SettingsDrawer (incl. Diagnostics)
│   ├── types/speech.d.ts         # Minimal Web Speech API typings (incl. processLocally)
│   └── lib/
│       ├── schema.ts             # Zod v4 schemas, JSON Schema export, message contracts
│       ├── safetyGate.ts         # Pure deterministic policy engine (EN/AR, obfuscation-aware)
│       ├── injectionScan.ts      # Deterministic prompt-injection scanner (EN/AR)
│       ├── reasonCodes.ts        # Reason-code → i18n key map (31 codes, EN/AR)
│       ├── llm.ts                # Fireworks client + apiBaseUrl resolver, PlanCache (+ session snapshot), SSE, repair, Demo Mock v4
│       ├── domExtractor.ts       # Snapshot, open shadow DOM, visibility, WeakRef registry, deltas, dialog context, label priority, hashSnapshotSignatures
│       ├── executor.ts           # scroll / highlight / click / React-safe type + guards
│       ├── overlay.tsx           # Shadow DOM overlay (ring, SVG arrow, RTL/LTR callout)
│       ├── overlay.css           # px-only overlay styles
│       ├── voice.ts              # Pure wake-word/filler stripping, digit/spoken-number normalization, transcript merge helpers
│       └── i18n.ts               # AR/EN UI dictionary
├── tests/                        # Vitest: schema, safetyGate (incl. 27-case precedence matrix), llm/Demo Mock/SSE/repair,
│                                 # domExtractor, executor, injectionScan, voice, runHistoryModel, reasonCodes (521 tests)
├── eval/
│   ├── fixtures/                 # Local fixture pages (incl. expenses.html, inbox.html) + static server (127.0.0.1)
│   ├── tasks/tasks.json          # 48 main tasks (incl. exp_001..008, inb_001..006, sv_001/sp_001/sv_002)
│   ├── tasks/holdout.json        # 13 holdout tasks (loaded with --holdout)
│   ├── run.mjs                   # Playwright runner (live + demo + mock-api, --holdout, --api-key-env, --mock-repair-once, --mock-reject-stream)
│   ├── mock-fireworks.mjs        # Local OpenAI-compatible mock Fireworks server (127.0.0.1; SSE + non-stream + --repair-once + --reject-stream)
│   ├── compare.mjs               # Diff two result JSONs (regressions/improvements, matched-pair CIs)
│   ├── demo.mjs                  # `pnpm eval:demo` wrapper (test-only build + temp profile)
│   ├── results/                  # Committed experiment reports (<tag>.json + .md, incl. tournament-r7*, variance-r6*, compare-r5-r6.md)
│   └── README.md
├── docs/
│   ├── ARCHITECTURE.md           # Deep-dive: modules, messages, FSM, gate order, pipeline, threats
│   ├── RESEARCH.md               # 10-agent research synthesis + backlog
│   ├── EVAL_LOG.md               # Iteration log: hypothesis → change → measurement
│   ├── RESULTS.md                # Iteration index with links + headline metrics
│   └── CONTRIBUTING.md           # Dev setup, workflow, coding constraints
├── CHANGELOG.md                  # Keep a Changelog history (Unreleased + 0.1.0)
└── .github/workflows/
    ├── ci.yml                    # verify (typecheck/test/build/zip/manifest guard) + eval-demo (demo, holdout, mock-API)
    └── live-eval.yml             # manual workflow_dispatch live Fireworks eval (FIREWORKS_API_KEY secret)
```

---

## Testing checklist (manual)

1. Load `.output/chrome-mv3` unpacked; click the icon on a normal website.
2. With **Demo Mock Mode ON** and **Guide Me**: plan → cyan ring + arrow + bilingual callout; any `click`/`type` steps are refused (`GUIDE_MODE_LOCK`).
3. Switch to **Act for Me** and plan again: the input is filled with demo text via the native value setter, the primary button is clicked, then the sensitive button pauses with an amber/red pulsing ring and the Safety Gate card (`SENSITIVE_KEYWORD`) showing the target origin. Try **Approve**, **Skip**, and **Cancel**. For a `type` step, check the card shows the exact text to be typed.
4. Confirm the **PlanSummary** card above the timeline shows the plan summary, mode pill, short model name, plan latency, step count and (on a repeat run) the `cache hit` chip; step rows show localized reason-code labels in EN and AR. Open **Inspect JSON trace** to see the Zod-validated plan, DOM element count, latency, model, vision-fallback flag, per-phase timing row (`perceive · plan · execute · verify`) and the `DEMO MOCK` / `cache hit` / `repaired` badges. Run the same prompt twice on an unchanged page to see the plan cache skip the network round-trip (`latencyMs: 0`, `cache hit` badge).
5. Check the **RunHistory** panel lists the finished runs (EN/AR, click-to-copy prompt, clear) with a per-run safety audit summary (confirmed / blocked / skipped) that expands to show reason codes, labels and origins.
6. On a page with open shadow DOM controls, confirm they appear in the snapshot; on a page with prompt-injection-looking text, confirm the non-blocking `PAGE_INJECTION_SUSPICION` notice appears without altering the plan. Click a control that does not change the page and confirm the advisory `NO_VISIBLE_CHANGE` notice appears without failing the run.
7. Add a Fireworks API key and turn Demo Mock Mode OFF for live plans (requires a valid key).
8. Try a `chrome://` page — expect the `RESTRICTED_URL` error. Try a site without host access → **Grant access to this site**.
9. Voice: start dictation (tap or hold push-to-talk; Space/Enter); say a wake phrase such as "Hey ChromeDive, open the page" (or "يا كروم دايف …") and confirm only the command remains in the prompt; change **Voice language** (`auto` / `en-US` / `ar-SA`) and confirm it is used for recognition and the on-device probe; with **On-device only** ON in Settings, a browser without local recognition should show the `localUnavailable` state rather than silently using cloud speech.
10. Toggle **AR** language: the panel switches to RTL and the overlay callouts stay bilingual. Press **Escape** while a plan is awaiting confirmation to cancel. Open Settings and confirm Tab cycles inside the drawer while the background is inert; enable OS reduced motion and confirm animations stop. Expand **Diagnostics** and confirm version, model, Demo Mock state, cache entries and site access render, **Clear plan cache** resets the entry count, and **Copy diagnostics** copies JSON without the API key.
11. Optional local mock: run `node eval/mock-fireworks.mjs --port 8787`, set **API base URL** to `http://127.0.0.1:8787/v1`, leave the API key empty, turn Demo Mock OFF and plan a task — the request goes to the mock (invalid base URLs like `http://example.com/v1` fall back to Fireworks).

---

## Privacy

- No backend, no analytics, no telemetry.
- Page content is sent to Fireworks (or the user-configured `apiBaseUrl` override — `https://` or local `http://127.0.0.1` / `http://localhost` / `http://[::1]` only) **only** when Demo Mock Mode is OFF and the user runs a plan.
- Password and payment card field values are never read, never included in snapshots, and never typed into.
- API keys are stored only in `chrome.storage.local` on the user's device.
- Run history (last 8 prompts + outcomes + metadata-only safety audit events: kind, reason code, label, origin, step type — never typed values or page content) is stored only in `chrome.storage.local` on the user's device and can be cleared from the panel.
- The plan-cache snapshot is mirrored only to `chrome.storage.session` (memory-backed, cleared on browser restart), never `chrome.storage.local`.
- Voice: Web Speech recognition is cloud-backed by default in Chrome; enable **On-device only** to refuse cloud fallback. Audio is handled by the browser's speech service, not by ChromeDive.

---

## Fireworks Nexus build disclosure

> **[FILL IN]** — Hackathon judges: replace this block with your Fireworks Nexus build/usage disclosure before submitting (e.g. which Nexus components, credits, or tooling were used during development).

- Project:
- Fireworks Nexus components / credits used:
- Models exercised during development:
- Notes:
