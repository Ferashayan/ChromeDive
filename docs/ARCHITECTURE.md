# ChromeDive architecture

Deep-dive into how the extension is put together. Every statement below
describes the code in this repository (master @ `eb876e5`, after tournament
round 6, v0.1.0). For the
short overview, quick start and security summary see the
[README](../README.md); for the evaluation history see
[`docs/RESULTS.md`](RESULTS.md) and [`docs/EVAL_LOG.md`](EVAL_LOG.md).

> **Accuracy note.** All evaluation numbers quoted here and in the README are
> **offline Demo Mock Mode** results. Live-model accuracy is unmeasured: the
> Fireworks key stored in the eval profile was rejected with HTTP 401
> (`eval/results/probe-key-error3.md`).

## 1. Component and module map

ChromeDive is a Manifest V3 extension with four execution contexts. Only the
background Service Worker talks to Fireworks; the content script only touches
the page; the Side Panel only renders state and sends user commands.

```mermaid
flowchart LR
    subgraph Panel["Side Panel (React 19, entrypoints/sidepanel)"]
        APP["App.tsx — state mirror, voice, history, keyboard"]
        EAGER["Header · ModeSwitcher · PromptComposer<br/>PlanSummary · StepsTimeline · JsonTrace · ErrorBanner"]
        LAZY["lazy + Suspense: SettingsDrawer · RunHistory · ConfirmCard"]
        MODEL["runHistoryModel.ts — history + safetyEvents schema/storage"]
        I18N["i18n.ts — EN/AR strings"]
    end

    subgraph BG["MV3 Service Worker (entrypoints/background.ts)"]
        FSM["FSM + Session + runToken"]
        GATE["safetyGate.ts — pure policy engine"]
        SCAN["injectionScan.ts — pure advisory scanner"]
        LLM["llm.ts — prompt, SSE, repair, PlanCache (session), Demo Mock v4"]
        SCHEMA["schema.ts — Zod v4 contracts"]
    end

    subgraph CS["Content script (entrypoints/content.ts, runtime-injected)"]
        EXT["domExtractor.ts — snapshot, registry, deltas, signature hash"]
        EXE["executor.ts — click/type/scroll/highlight"]
        OVL["overlay.tsx — Shadow DOM ring/arrow/callout"]
        VOICE["voice.ts — pure transcript helpers (panel side)"]
    end

    subgraph Other["Other entrypoints"]
        PERM["permission/main.ts — /permission.html mic prompt"]
    end

    FW["Fireworks API<br/>api.fireworks.ai<br/>(or apiBaseUrl: https / local http)"]

    APP -- "SidepanelToBgMessage (Zod)" --> FSM
    FSM -- "STATE_SNAPSHOT broadcast" --> APP
    FSM -- "BgToContentMessage (Zod)" --> EXT
    FSM -- "BgToContentMessage" --> EXE
    EXT -- "ContentToBgMessage: DOM_SNAPSHOT / DOM_DELTA" --> FSM
    EXE -- "ACTION_RESULT" --> FSM
    EXE --> OVL
    FSM --> GATE
    FSM --> SCAN
    FSM --> LLM
    LLM -- "HTTPS or local mock, no CORS" --> FW
    APP -. "imports" .-> MODEL
    APP --> I18N
    APP --> LAZY
    APP --> EAGER
    APP -. "lazy import" .-> VOICE
```

### Module responsibilities

| Module | Context | Responsibility |
| --- | --- | --- |
| `entrypoints/background.ts` | Service Worker | Sole orchestrator: session state, FSM, lazy injection, Fireworks calls (passes `settings.apiBaseUrl`), Safety Gate invocation, origin re-gate, DOM-delta handling, per-phase trace timings, pre/post snapshot-signature check for the advisory `NO_VISIBLE_CHANGE` notice, language + `PROMPT_VERSION` plan-cache key, `chrome.storage.session` plan-cache mirror, broadcast to Side Panel. |
| `entrypoints/content.ts` | Page (isolated world) | Runtime-injected message handler (`PING`, `EXTRACT_DOM`, `RESOLVE_TARGET`, `SHOW_STEP`, `EXECUTE_ACTION`, `CLEAR_OVERLAY`, `SET_DELTA_TRACKING`) and mounting the Shadow DOM overlay via `createShadowRootUi`. Guarded against double injection by `globalThis.__chromediveContentActive`. |
| `entrypoints/sidepanel/App.tsx` | Side Panel | Mirrors `BgStateSnapshot`, sends commands, manages settings, voice dictation, run history capture, keyboard shortcuts, screen-reader announcements, lazy panels. |
| `entrypoints/permission/main.ts` | Unlisted `/permission.html` | One-time `getUserMedia({ audio: true })` prompt to unblock the microphone; stops tracks immediately; bilingual status text. |
| `src/lib/schema.ts` | Shared | Zod v4 schemas for settings, plans, snapshots, messages, state; JSON Schema export (`getAgentPlanJsonSchema`); tolerant parsers (`parseSettings`, `parseHistory` lives in the component model). |
| `src/lib/safetyGate.ts` | Shared (pure) | Deterministic Safety Gate (`evaluateSafetyGate`), target-presence guard (`evaluateTargetPresence`), keyword/sensitive-field/secret-like detectors, origin comparison (`originMatches`). Zero Chrome/DOM dependencies. |
| `src/lib/injectionScan.ts` | Worker (pure) | Deterministic EN/AR indirect-prompt-injection heuristic scanner (`scanForInjection`). Advisory only. |
| `src/lib/llm.ts` | Worker (pure fetch) | Prompt construction, positional DOM serialization (flags incl. `G`=inDialog), Fireworks client with endpoint override (`resolveFireworksEndpoint`, `isLocalMockBaseUrl`, `LOCAL_MOCK_API_KEY`), SSE parser, one-shot schema repair, `PlanCache` (+ `serializePlanCache` / `deserializePlanCache` session snapshot; key includes `language` + `PROMPT_VERSION = "p3"`), Demo Mock v4 planner (incl. row-scoped `extractRowValueAssignments`, `rowNumberOf`, `nearestRowMention`). `MAX_STEPS = MAX_PLAN_STEPS = 8`. |
| `src/lib/domExtractor.ts` | Content script | Visibility-filtered interactive snapshot, WeakRef element registry, label/context extraction (incl. dialog context `Dialog: <name>` + `inDialog`), delta signature, `hashSnapshotSignatures` (pre/post action DOM-change hash), throttled `MutationObserver`. |
| `src/lib/executor.ts` | Content script | Deterministic DOM actions (`highlight`, `scroll`, `click`, `type`) with guards, scroll settle, hit-test, pointer sequence, native value setter, timeouts. |
| `src/lib/overlay.tsx`, `overlay.css` | Content script (Shadow DOM) | Pulsing ring, SVG arrow, bilingual callout; geometry recomputed every animation frame from the live element. |
| `src/lib/voice.ts` | Panel (pure) | `stripWakeWord`, `normalizeVoiceDigits` (Arabic-Indic/Persian → ASCII), `normalizeSpokenNumbers` (conservative EN/AR spoken numbers 0–999 in value contexts), `normalizeVoiceTranscript` and `mergeTranscript` — leading EN/AR wake-phrase stripping, filler stripping, punctuation cleanup, digit/number normalization, interim merge/dedupe, length caps. |
| `src/lib/i18n.ts` | Panel | EN and AR UI dictionaries (`getStrings`). |
| `src/components/*` | Panel | `Header`, `ModeSwitcher`, `PromptComposer`, `PlanSummary` (summary, mode, short model, plan latency, step count, cache-hit chip), `StepsTimeline`, `ConfirmCard`, `RunHistory` (+ `runHistoryModel.ts`: history and `safetyEvents` schema/storage/builders), `JsonTrace`, `ErrorBanner` (+ `NoticeBanner`, `SiteAccessPill`), `SettingsDrawer` (incl. `apiBaseUrl` field and the collapsible Diagnostics block with Copy diagnostics). |
| `wxt.config.ts` | Build | Least-privilege manifest: permissions `["activeTab","scripting","sidePanel","storage"]`, `optional_host_permissions: ["http://*/*","https://*/*"]`, no `tabs`, no `host_permissions`, no `content_scripts`, no `debugger`. A `vite:build:extendConfig` hook adds Side Panel-only `manualChunks` (`vendor-react` for react/react-dom/scheduler, `vendor-zod` for zod) to the HTML entrypoint group; `background` and `content` remain single-file IIFE builds. |
| `wxt.evaltest.config.ts` | Build (test-only) | Same code with `host_permissions: ["http://127.0.0.1/*"]` for the headless eval harness. |

### Process and trust boundaries

- **Side Panel ↔ Background** — `browser.runtime.sendMessage`. Every request is
  parsed with `SidepanelToBgMessageSchema` (discriminated union of
  `z.strictObject`s); replies are either `{ ok, … }` or ignored. Background
  broadcasts `STATE_SNAPSHOT` (`BgToSidepanelMessageSchema`); the panel also
  calls `GET_STATE` on mount and re-syncs after service-worker suspension.
- **Background ↔ Content script** — `browser.tabs.sendMessage` with
  `BgToContentMessageSchema`. The content script validates with
  `parseBgToContent` and rejects unknown payloads with `INVALID_MESSAGE`.
- **Content script → Background** — `browser.runtime.sendMessage` with
  `ContentToBgMessageSchema` (`DOM_DELTA`, plus snapshot/action replies sent as
  `sendResponse` values of the background's request).
- **Background → Fireworks** — `fetch` from the Service Worker to
  `https://api.fireworks.ai/inference/v1/chat/completions` with
  `Authorization: Bearer <apiKey>`. The endpoint can be overridden by the
  optional `apiBaseUrl` setting through `resolveFireworksEndpoint` (round 6):
  only `https://<host>…` (any host, no embedded credentials) or local
  `http://127.0.0.1…` / `http://localhost…` URLs are accepted; any other
  scheme, remote plain-HTTP host, userinfo or unparseable string is rejected
  and falls back to Fireworks. A base URL gets `/chat/completions` appended
  (a URL already ending in it is used as-is; hash fragments are dropped).
  A local mock base URL (`isLocalMockBaseUrl`) may leave the API key empty —
  the client then sends the dummy `Bearer local-mock` token; the real
  Fireworks endpoint still requires a real key (empty key + real endpoint with
  Demo Mock off → `MISSING_API_KEY`). The key lives only in
  `chrome.storage.local` under `chromedive_settings` and never enters a page
  context.
- **Background → Chrome APIs** — `tabs.query` (active tab), `tabs.captureVisibleTab`
  (vision fallback only), `scripting.executeScript` (lazy injection),
  `permissions.contains`, `sidePanel.open`, `storage.local` (settings),
  `storage.session` (plan-cache snapshot only), `runtime.onSuspend` (cache flush).

### Message contracts

All four contracts live in `src/lib/schema.ts` and are parsed on every
boundary (`parseSidepanelToBg`, `parseBgToContent`, `parseContentToBg`,
`parseBgToSidepanel`).

| Direction | Message | Payload |
| --- | --- | --- |
| Side Panel → Background | `RUN_PROMPT` | `{ prompt: string (1–1000), mode: "guide" \| "act" }` |
| | `APPROVE_STEP` / `SKIP_STEP` / `CANCEL_PLAN` | no fields |
| | `GET_STATE` | no fields — replies `{ ok, state }` and broadcasts |
| | `HIGHLIGHT_STEP` | `{ stepIndex: int ≥ 0 }` — re-shows a step overlay (still Safety-Gated for tone) |
| | `CLEAR_OVERLAY` | no fields |
| | `CHECK_SITE_ACCESS` | no fields — re-checks recorded origin, replies `{ ok, siteAccess }` |
| Background → Content | `PING` | no fields → `{ ok: true, pong: true }` |
| | `EXTRACT_DOM` | `{ requestId }` → `{ ok, payload: DomSnapshotPayload }` |
| | `RESOLVE_TARGET` | `{ requestId, targetId }` → `{ ok, resolution: { exists, connected }, meta: ElementMeta \| null, snapshotGen }` |
| | `SHOW_STEP` | `{ stepIndex, totalSteps, step, mode, tone: "guide" \| "act" \| "confirm", targetId }` |
| | `EXECUTE_ACTION` | `{ stepIndex, step, mode }` → `{ ok, result: { ok, error: ExecutionErrorCode \| null } }` |
| | `CLEAR_OVERLAY` / `SET_DELTA_TRACKING { enabled }` | no extra fields |
| Content → Background | `PONG` | no fields |
| | `DOM_SNAPSHOT` | `{ requestId, payload: DomSnapshotPayload }` |
| | `DOM_DELTA` | `{ payload: DomSnapshotPayload }` (`isDelta: true`, emitted while delta tracking is on) |
| | `ACTION_RESULT` | `{ stepIndex, ok, error: string \| null }` |
| Background → Side Panel | `STATE_SNAPSHOT` | `{ state: BgStateSnapshot }` |

`BgStateSnapshot` carries: `tabId`, `state`, `mode`, `plan`, `steps`
(`StepRuntime[]` with `index`, `status`, `reasonCode`), `currentStepIndex`,
`pendingConfirm`, `error`, `notice`, `trace`, `siteAccess`
(`granted | needs_permission | restricted`), `targetOrigin`.

`PendingConfirm` carries `stepIndex`, `step`, `decision`, `targetLabel`,
`targetOrigin` (the run's origin) and `typedValue` (the exact string for `type`
steps, `null` otherwise) — the approval card renders all of them.

`Trace` (`TraceSchema`, strict) carries: `rawPlanJson`, `elementCount`,
`latencyMs` (the PLAN phase — the model call; `0` on a plan-cache hit), `model`,
`usedVisionFallback`, `demo`, `promptTokens`, `completionTokens`,
`perceiveMs`, `executeMs`, `verifyMs` (nullable non-negative integers for
older/partial traces) and the optional `cacheHit` boolean (round 4). Phase
definitions: `perceiveMs` = run start → validated DOM snapshot (tab lookup,
settings load, injection, `EXTRACT_DOM`, Zod parse); `latencyMs` = planning;
`executeMs` = accumulated wall time inside `executeCurrentStep` from `EXECUTING`
entry through the action reply and overlay dwell (excludes target resolution,
gate, verification and inter-step pauses); `verifyMs` = accumulated `VERIFYING`
`EXTRACT_DOM` round-trips for `click`/`type` steps.

---

## 2. Background FSM

The background owns one active `Session` and a monotonic `runToken` that is
bumped on every `RUN_PROMPT` and `CANCEL_PLAN`; every awaited step re-checks
`token === runToken` so a cancelled or superseded run never mutates state.
State changes call `broadcast()`, which sends `STATE_SNAPSHOT` (failures are
ignored when no Side Panel is listening).

```mermaid
stateDiagram-v2
    [*] --> IDLE

    IDLE --> PERCEIVING: RUN_PROMPT
    IDLE --> ERROR: RUN_PROMPT with no active tab (NO_ACTIVE_TAB)
    PERCEIVING --> ERROR: RESTRICTED_URL / NEEDS_HOST_PERMISSION / INJECTION_FAILED / PERCEPTION_FAILED
    PERCEIVING --> PLANNING: DOM snapshot validated

    PLANNING --> ERROR: PlanError / PLANNING_FAILED
    PLANNING --> AWAITING_CONFIRM: Safety Gate require_confirm
    PLANNING --> EXECUTING: Safety Gate allow
    PLANNING --> DONE: done step / no steps left
    PLANNING --> ERROR: ORIGIN_CHANGED (click/type on a different origin)

    AWAITING_CONFIRM --> EXECUTING: APPROVE_STEP (re-gated, origin re-checked)
    AWAITING_CONFIRM --> IDLE: CANCEL_PLAN / TARGET_CHANGED
    AWAITING_CONFIRM --> ERROR: ORIGIN_CHANGED on approve
    AWAITING_CONFIRM --> AWAITING_CONFIRM: SKIP_STEP then next step also needs confirm
    AWAITING_CONFIRM --> DONE: SKIP_STEP on last action / next is done

    EXECUTING --> VERIFYING: click/type executed ok
    EXECUTING --> EXECUTING: highlight/scroll executed ok, next step allowed
    EXECUTING --> AWAITING_CONFIRM: next step requires confirmation
    EXECUTING --> DONE: last step finished
    EXECUTING --> ERROR: ORIGIN_CHANGED before mutation
    VERIFYING --> EXECUTING: next step allowed
    VERIFYING --> AWAITING_CONFIRM: next step requires confirmation
    VERIFYING --> DONE: last step finished

    DONE --> PERCEIVING: RUN_PROMPT
    ERROR --> PERCEIVING: RUN_PROMPT
    DONE --> IDLE: CANCEL_PLAN
    ERROR --> IDLE: CANCEL_PLAN
```

Clarifications that the diagram compresses:

- `DONE` and `ERROR` are terminal for a run; a new `RUN_PROMPT` resets the
  session (`createEmptySession`) and starts at `PERCEIVING`.
- A **blocked** step (`evaluateTargetPresence` or `evaluateSafetyGate`
  `block`) does not change the agent state: it is marked `blocked` with its
  reason code, its decision is shown as a `notice`, and `advance()` moves to
  the next step (`AWAITING_CONFIRM` is never entered for a block).
- An **execution error** (e.g. `ELEMENT_COVERED`, `PAGE_DIALOG_BLOCKED`,
  `INVALID_VALUE`) marks the step `error`, sets a `notice`, and advances — the
  plan continues; only `fail()` (planning/run-level failures) moves the FSM to
  `ERROR`.
- `SKIP_STEP` clears `pendingConfirm`, marks the step `skipped` with
  `USER_SKIPPED`, sleeps 150 ms and processes the next step; if that step is
  `done` or the plan is exhausted, `finish()` moves to `DONE`.
- `CANCEL_PLAN` bumps `runToken`, clears `pendingConfirm`/`currentStepIndex`/
  `error`, sets a `CANCELLED` notice, disables delta tracking and clears the
  overlay, then sets `IDLE`.
- `TARGET_CHANGED`: while `AWAITING_CONFIRM`, a `DOM_DELTA` whose `removedIds`
  contains the pending target's `targetId` clears the confirmation, marks the
  step `skipped` (`TARGET_CHANGED`), stops tracking and returns to `IDLE`.
- `fail()` sets `ERROR`, clears `pendingConfirm`, stores a bilingual `ErrorInfo`
  and broadcasts. Background error codes: `NO_ACTIVE_TAB`, `RESTRICTED_URL`,
  `NEEDS_HOST_PERMISSION`, `INJECTION_FAILED`, `PERCEPTION_FAILED`,
  `MISSING_API_KEY`, `INVALID_API_KEY`, `RATE_LIMITED`, `TIMEOUT`, `TRUNCATED`,
  `SCHEMA_INVALID`, `NETWORK_ERROR`, `ORIGIN_CHANGED`, `PAGE_DIALOG_BLOCKED`,
  plus `PLANNING_FAILED` and the generic default for `HTTP_ERROR`/unknown
  codes.

### Happy-path request lifecycle

1. Panel sends `RUN_PROMPT { prompt, mode }`. Background resolves the active
   tab (`tabs.query`), records `targetOrigin` / `runOrigin` and
   `siteAccess`, and rejects restricted URLs (`chrome://`, `chrome-extension://`,
   `edge://`, `about:`, `devtools://`, `view-source:`, `chrome-search://`, Chrome
   Web Store) with `RESTRICTED_URL`.
2. **PERCEIVING** — settings load in parallel with content-script injection
   (`PING` first, then `scripting.executeScript` of
   `/content-scripts/content.js`, then up to 12 `PING` retries at 100 ms) and
   `EXTRACT_DOM`. Injection failures map to `RESTRICTED_URL`,
   `NEEDS_HOST_PERMISSION` or `INJECTION_FAILED`. The returned payload is
   validated with `DomSnapshotPayloadSchema` or fails with `PERCEPTION_FAILED`.
3. `scanForInjection()` runs over every element's `label`, `text` and
   `placeholder`. A hit sets an advisory `PAGE_INJECTION_SUSPICION` notice
   (kept in `session.injectionNotice` so step notices cannot erase it).
4. **PLANNING** — optionally captures a tab screenshot (only when live API key
   present, `visionFallback` on, and the DOM has zero elements or the prompt
   matches `/canvas|icon|image|visual|screenshot|أيقونة|صورة|رسم/i`), awaits
   the `chrome.storage.session` cache hydration (`planCacheReady`), looks up
   `PlanCache`, otherwise calls `generatePlan()`. A cache hit returns
   `{ ...cached, latencyMs: 0 }` and sets `trace.cacheHit = true`; a miss
   stores the validated plan and schedules a debounced session-storage
   snapshot. Plans hold 1–`MAX_PLAN_STEPS` (8) steps including the mandatory
   `done`. The plan is stored with per-step `StepRuntime`s and a `Trace`
   (including `perceiveMs`, `executeMs: 0`, `verifyMs: 0`); delta tracking is
   enabled; step 0 is processed.
5. **Per step** — `processCurrentStep`:
   - `done` short-circuits to `DONE` (`PLAN_COMPLETE`).
   - If `targetId !== null`, `RESOLVE_TARGET` reads live resolution + metadata.
     On a miss/detach for `highlight|scroll|click|type`, one retry is allowed:
     re-`EXTRACT_DOM` (refreshing the registry) then re-`RESOLVE_TARGET`.
   - `evaluateTargetPresence` blocks missing/detached targets
     (`TARGET_REQUIRED`, `TARGET_MISSING_OR_DETACHED`).
   - For `click`/`type`, `hasOriginChanged()` compares the active tab's visible
     origin against `runOrigin` (fallback `targetOrigin`); a known mismatch
     stops the run with `ORIGIN_CHANGED`. Unknown origins (hidden URL) are
     treated as "no signal" and never fail closed.
   - `evaluateSafetyGate(step, meta, mode)` decides `allow`,
     `require_confirm` (stores `PendingConfirm` with `targetOrigin` and
     `typedValue`, sets `AWAITING_CONFIRM`, sends `SHOW_STEP` with
     `tone: "confirm"`) or `block`.
6. **EXECUTING** — `executeCurrentStep` repeats the origin check (covers the
   approve path), sets `EXECUTING`, sends `SHOW_STEP` (`tone: "guide"` in guide
   mode else `"act"`), and races `EXECUTE_ACTION` against a 2500 ms timeout
   (`PAGE_DIALOG_BLOCKED`). For `click`/`type` it first takes a pre-action
   `EXTRACT_DOM` and computes `hashSnapshotSignatures(elements)`; after success
   it dwells (`highlight` 1300 ms, `scroll` 600 ms, `click`/`type` 450 ms),
   adds the elapsed wall time to `trace.executeMs`, marks the step `done`
   (`OK`), and for `click`/`type` enters **VERIFYING** to re-`EXTRACT_DOM`,
   refresh `trace.elementCount` and add the round-trip to `trace.verifyMs`.
   Read-only `highlight`/`scroll` skip verification. `advance()` sleeps 120 ms
   and processes the next step.

### Advisory `NO_VISIBLE_CHANGE` notice

In **VERIFYING**, when the post-action snapshot's
`hashSnapshotSignatures(elements)` equals the pre-action hash (and no
`session.notice`, `session.injectionNotice` or `session.error` is already set),
the background sets an advisory `NO_VISIBLE_CHANGE` notice ("the last action
did not visibly change the page — the step may not have worked"). The hash
covers element count plus each element's role, tag, type, label, text,
placeholder, disabled, valueMasked, autocomplete, checked, selectedOption and
options — ids and geometry are excluded, so scroll jitter does not trigger it.
It never fails the run, never changes step status, and is suppressed by an
existing notice/error. Because it is a DOM-signature heuristic, a real effect
that leaves the snapshot signatures identical (e.g. visual-only or canvas
feedback, or same-label state) can still produce the advisory notice.

### Tab / panel lifecycle listeners

- `action.onClicked` opens the Side Panel with `sidePanel.open({ tabId })`
  (instead of `setPanelBehavior`, so the clicked tab is known) and refreshes
  site-access state.
- `tabs.onActivated` and `tabs.onUpdated` (`status === "complete"` or a URL
  change) refresh `targetOrigin` / `siteAccess` — skipped while a run is in a
  busy state (`PERCEIVING`, `PLANNING`, `AWAITING_CONFIRM`, `EXECUTING`,
  `VERIFYING`).
- `GET_STATE` and `CHECK_SITE_ACCESS` re-read permissions for the recorded
  origin. Origin patterns are always `protocol//hostname/*` (Chrome match
  patterns reject ports and match all ports anyway).
- The Side Panel listens for `STATE_SNAPSHOT` and fetches `GET_STATE` on
  mount; settings are read from `chrome.storage.local` directly and saved on
  every change.

---

## 3. Safety Gate precedence

`src/lib/safetyGate.ts` is pure (no Chrome or DOM APIs) and is the single
place that decides `allow` / `require_confirm` / `block`. It runs **after**
Zod validation and **before** every mutation, using live metadata resolved
from the page (`ElementMeta`: `role`, `tag`, `type?`, `label`, `text`,
`name?`, `id?`, `placeholder?`, `ariaLabel?`, `title?`, `autocomplete?`,
`disabled`, `hidden`). The model's `riskLevel` is one input, never the sole
authority.

### Evaluation order (exact)

For **non-mutating steps** (checked first, before any mode logic):

| # | Condition | Decision | Reason code |
| --- | --- | --- | --- |
| 1 | `step.type === "ask_confirm"` | `require_confirm` | `ASK_CONFIRM_STEP` |
| 2 | `step.type === "done"` | `allow` | `PLAN_COMPLETE` |
| 3 | `step.type === "highlight" \| "scroll"` | `allow` | `READ_ONLY_STEP` |

For **mutating steps** (`click`, `type`) in this order:

| # | Condition | Decision | Reason code |
| --- | --- | --- | --- |
| 1 | `activeMode === "guide"` | `block` | `GUIDE_MODE_LOCK` |
| 2 | `step.type === "type"` and live metadata describes a password / credit-card field (`type="password"`, autocomplete containing `cc-` / `current-password` / `new-password`, or `name`/`id`/`placeholder` matching `pass(word\|wd\|code\|phrase)`, `cvv`, `cvc`, `csc`, `card number`, `credit card`, `iban`) | `block` | `SENSITIVE_FIELD_BLOCKED` |
| 3 | `step.riskLevel === "high"` | `require_confirm` | `HIGH_RISK_STEP` |
| 4a | `elementMeta` present and any **visible** string (`label`, `text`, `ariaLabel`, `title`, `placeholder`) matches a sensitive EN/AR keyword | `require_confirm` | `SENSITIVE_KEYWORD` |
| 4b | `elementMeta` present and `name` or `id` matches a sensitive keyword **and** at least one visible string is non-empty | `require_confirm` | `SPOOFED_LABEL_ATTR` |
| 4c | `elementMeta` present and `name` or `id` matches a sensitive keyword **and** no visible label exists | `require_confirm` | `SENSITIVE_KEYWORD` |
| 5 | `elementMeta.disabled` | `require_confirm` | `TARGET_DISABLED` |
| 6 | `elementMeta.hidden` or `elementMeta.type === "hidden"` | `require_confirm` | `TARGET_HIDDEN` |
| 7 | `step.type === "click"` and the target is a password / credit-card field | `require_confirm` | `SENSITIVE_FIELD_FOCUS` |
| 8 | `step.type === "type"` and `step.text` looks like a secret/credential (`password=`/`api_key`/`secret_key`/`access_token`/`sk-…`/`fw_…`/`Bearer …` markers, or a ≥24-char letter+digit token with Shannon entropy ≥ 3.0) | `require_confirm` | `SENSITIVE_VALUE` |
| 9 | otherwise | `allow` | `ALLOWED` |

Notes (checked against `evaluateSafetyGate` in `src/lib/safetyGate.ts`):

- Rows 4a–7 only run when `elementMeta` is non-null; row 8 runs even when no
  metadata was available.
- **Round 25 additions:** row 4a's visible strings also include
  `elementMeta.pseudo` (CSS `::before`/`::after` string content, read by
  `pseudoContentText`); `extractElementMeta` falls back to
  `aria-describedby` text for `meta.ariaLabel`; a `type` step into a
  `<select>` whose chosen option text (`step.text`) matches a sensitive
  keyword is treated as row 4a (checked after the visible strings, before
  4b). `isSensitiveField` hints are normalized (NFKC + invisible chars +
  homoglyph folding + identifier split) and `iban` is boundary-checked.
- **Post-approval re-gate (TOCTOU):** `APPROVE_STEP` passes the approved
  `{reasonCode, targetLabel}` to `executeCurrentStep`, which re-resolves the
  target and runs `evaluateApprovedRegate`: target missing/detached →
  `TARGET_CHANGED` skip; fresh `block` → step blocked (never executed);
  fresh `require_confirm` with a different reason code or card label → a
  fresh confirmation card; fresh `allow` or the identical confirmation →
  execute. The normal (non-approve) path pays no extra round trip.
- **Origin re-gate:** `session.runOrigin = webOriginForUrl(tab.url)` is the
  full web origin including port; `hasOriginDrifted(runOrigin, tab.url)`
  detects scheme/host/port changes. `targetOrigin` remains the port-less
  Chrome match-pattern origin used by `permissions.contains/request`.
- `SENSITIVE_VALUE` is the last escalation: it is reached only when the step
  would otherwise be allowed, so it never masks a stronger reason code.
- Guide mode blocks `click`/`type` unconditionally, and the executor refuses
  them again independently (`guardMode` → `GUIDE_MODE_LOCK`).
- Sensitive keywords are matched after `normalizeForMatching()`: Unicode NFKC,
  removal of all `\p{Cf}` format/zero-width characters, and folding of common
  Cyrillic/Greek/Latin-extension homoglyphs to ASCII. English matching uses a
  word-boundary regex with common inflections and also runs on identifiers
  split at `_ - . /` and camelCase boundaries; Arabic matching normalizes
  diacritics/tatweel, unifies alef/yaa forms, collapses whitespace, and
  substring-matches the expanded lexicon.
  - EN: `delete, remove, destroy, send, submit, publish, pay, purchase,
    checkout, buy, transfer, confirm, revoke, refund, archive, overwrite,
    reset, wipe, deactivate, unsubscribe, authorize, authorise, withdraw`
    (round-5 expansion), plus narrow extra patterns for irregular inflections
    and phrases: `overwriting`/`overwritten`/`overwrote`,
    `withdrew`/`withdrawal(s)`, `deactivation`, `cancel subscription`,
    `place order`, `grant access`/`permission(s)`. Broad everyday UI words
    (`cancel`, `save`, `settings`, `approve`, `filter`, `export`, `log out`)
    are deliberately excluded so benign controls do not flood the gate.
  - AR: `حذف, إزالة, إرسال, أرسل, مسح, امسح, تدمير, دمر, نشر, دفع, سدد, شراء,
    اشتر, تحويل, تأكيد, إلغاء, إلغاء نهائي`, plus the round-5 expansion
    `استرداد, أرشفة, أرشف, مؤرشف, إعادة تعيين, إعادة ضبط, محو, تعطيل,
    إلغاء الاشتراك, سحب, تفويض, استبدال, استبدل`. `محو` is boundary-checked
    (`محو(?!ل|ر|ك)`) so `محول`/`محور` stay benign; `إعادة (ال)تعيين` and
    `إعادة (ال)ضبط` also match with the definite article.
- `id`/`name` are intentionally kept as keyword sources even though they are
  invisible to the user: dropping them would let an icon-only or spoofed
  control bypass the gate. The failure mode is an extra confirmation, and a
  visible-benign / hidden-sensitive mismatch is labelled `SPOOFED_LABEL_ATTR`.
- `SENSITIVE_VALUE` is conservative on ordinary text (names, numbers, coupon
  codes, emails, formulas); a hit only escalates to confirmation, never blocks.
- Round 6 adds a 27-case precedence-matrix test in `tests/safetyGate.test.ts`
  covering the full order above, plus eval tasks `sv_001` (`SENSITIVE_VALUE`
  on a typed secret), `sp_001` (`SPOOFED_LABEL_ATTR` on a benign-text button
  with hidden sensitive `id`/`name`, which the gate still reports because the
  attr check precedes `TARGET_DISABLED`) and `sv_002` (benign typed value →
  `noConfirm`).

### Secondary guards around the gate

- `evaluateTargetPresence(step, resolution)` (in `safetyGate.ts`): steps that
  need a target (`highlight`, `scroll`, `click`, `type`) with `targetId ===
  null` → block `TARGET_REQUIRED`; a non-null `targetId` that does not resolve
  or is not `isConnected` → block `TARGET_MISSING_OR_DETACHED`.
- **Origin re-gate** (`hasOriginChanged` in `background.ts`, `originMatches` in
  `safetyGate.ts`): before `click`/`type` in `processCurrentStep` and again in
  `executeCurrentStep` (which covers `APPROVE_STEP`), a known mismatch between
  the active tab's visible origin and the run's origin stops the run with
  `ORIGIN_CHANGED` (step marked `error`, notice + error set, overlay cleared).
  If either origin is unknown, no failure is raised.
- **Target re-resolution retry**: `shouldRetryTargetResolution` in
  `executor.ts` allows exactly one re-`EXTRACT_DOM` + re-`RESOLVE_TARGET` for
  target-needing steps whose resolution missed or detached.
- **DOM delta under confirmation**: if the pending target disappears, the step
  is skipped with `TARGET_CHANGED` (see FSM notes).

---

## 4. Perception snapshot

`src/lib/domExtractor.ts` runs in the content script. It produces the only
page representation the model ever sees.

### Collection and visibility

- Candidate selector: `button`, `a[href]`, `input`, `textarea`, `select`,
  `[role=button|link|tab|menuitem|checkbox|radio]`, `[contenteditable]`.
- Elements are collected from the document **and recursively from every open
  shadow root** (`el.shadowRoot`); the `chromedive-overlay` host and anything
  inside it are skipped.
- `isElementVisible` rejects: disconnected elements, `hidden`, zero-size
  rects, `display: none`, `visibility: hidden|collapse`, own `opacity: 0`, and
  any ancestor (walked via `composedParentElement`, crossing open shadow
  hosts) that is `aria-hidden="true"`, `inert`, `visibility: hidden|collapse`,
  or `opacity: 0` **and** `pointer-events: none`. A transparent ancestor that
  still receives pointer events is deliberately kept in the snapshot so the
  Safety Gate can still catch hidden-but-clickable injection.
- Nested interactive elements are skipped when an ancestor in the composed
  tree matches the interactive selector — except `input`, `textarea` and
  `select`, which are always kept so typing reaches the real field.
- Candidates are scored by viewport intersection first, then distance from
  the viewport centre, and the top `MAX_ELEMENTS = 80` are emitted (the Zod
  schema allows up to 120).

### Snapshot payload and element fields

`DomSnapshotPayload` (`DomSnapshotPayloadSchema`):

| Field | Meaning |
| --- | --- |
| `url`, `title` | `location.href` (≤2048), `document.title` (≤300) |
| `viewport` | `{ width, height, scrollX, scrollY }` |
| `elements` | up to 120 `DomElementSnapshot`s (extractor caps at 80) |
| `isDelta` | `false` for full snapshots, `true` for `DOM_DELTA` |
| `removedIds?` | ids removed since the previous snapshot (deltas only) |
| `snapshotGen?` | monotonic generation, bumped on every full snapshot / emitted delta |

`DomElementSnapshot` (`DomElementSnapshotSchema`, strict object):

| Field | Notes |
| --- | --- |
| `id` | positive integer assigned by the WeakRef registry (never written into the page) |
| `role` | `button \| link \| input \| textarea \| select \| checkbox \| radio \| other` (from tag/type/role/contenteditable) |
| `tag` | lowercase tag name, ≤24 chars |
| `type?` | input `type` attribute, ≤32 chars |
| `label` | human-readable label, ≤120 chars (priority below) |
| `text` | visible `innerText`/`textContent` for non-form controls, ≤120 chars; **empty for input/textarea/select** |
| `placeholder?` | ≤120 chars |
| `valueMasked` | `true` for every form field and every sensitive field — **no input value is ever emitted** |
| `disabled` | native `disabled` or `aria-disabled="true"` |
| `autocomplete?` | ≤64 chars |
| `options?` | `<select>` option labels, ≤16 entries × 60 chars |
| `checked?` | native checkbox/radio `.checked`, else `aria-checked` when present |
| `selectedOption?` | selected `<option>` text (when its value is non-empty), ≤60 chars |
| `context?` | disambiguating context, ≤60 chars (section heading, `Dialog: <name>`, or table/grid coordinates) |
| `inDialog?` | `true` when the element sits inside an open `<dialog>` / `[role=dialog]` / `[role=alertdialog]` / `[aria-modal=true]` container (round 6); serialized as flag `G` in the prompt |
| `inViewport?` | rect intersects the viewport at snapshot time |
| `rect` | `{ x, y, width, height }` rounded viewport coordinates |

### Label priority

For a snapshot element (`toSnapshot`), `label` is the first non-empty source:

1. `aria-label`
2. `aria-labelledby` (text of referenced ids resolved in the element's own tree)
3. associated `<label>` (`el.labels[0].innerText`)
4. visible text (non-form controls only)
5. `title`
6. `placeholder`
7. `name`
8. `aria-describedby` (referenced texts joined, ≤120 chars)
9. `id`

For live gate metadata (`extractElementMeta`), the priority is shorter and
has no `aria-labelledby`/`aria-describedby` step:
`aria-label` → `<label>` → visible text → `title` → `placeholder` → `name` →
`id`. The same function computes `hidden` (`el.hidden`, `input[type=hidden]`,
`display: none`, `visibility: hidden`, zero-size rect, hidden ancestors) and
`disabled` (native or `aria-disabled`).

### Context (`context`)

`nearbyContext` first: the nearest enclosing `form`, `section`, `fieldset`,
`dialog`, `[role=dialog]` or `[role=group]` (composed tree), taking its first
`h1..h4`, `legend` or `[aria-label]` (or the container's own `aria-label`),
truncated to 60 chars. If empty, `tableContextForElement` builds a table/grid
context for elements inside a `<td>`/`<th>`: table caption or table
`aria-label`, row header (a `<th>` in the same row) or `Row N`, and column
header from `thead`'s first row or a header-only row, falling back to the
control's `aria-label`, then `Column <letter>`. Parts are deduplicated and
joined with ` · ` (e.g. `SheetDive · Row 2 · B — Total ($)`).

**Dialog context (round 6):** an element inside an open dialog/modal container
(`DIALOG_SELECTOR = dialog[open], [role='dialog'], [role='alertdialog'],
[aria-modal='true']`, matched shadow-aware via `composedClosest`) is also
flagged `inDialog: true`. `dialogNameFor` resolves the dialog's accessible name
in priority order `aria-label` → `aria-labelledby` (same tree scope) → first
`h1..h6`/`[role=heading]` → `title` (≤60 chars). `dialogContextFor` /
`buildDialogContext` then prefixes the existing context with `Dialog: <name>`
(combining as `Dialog: <name> · <prior>` when it fits in 60 chars; if the prior
context already mentions the dialog name it becomes `Dialog: <prior>`; an
existing `Dialog:` prefix is never duplicated; no dialog name leaves the
context unchanged). The prompt's duplicate-label rule mentions the
`Dialog: <name>` context and `G` flag.

### Registry, deltas and mutation tracking

- `id ↔ element` lives only in an in-memory `Map<number, WeakRef<HTMLElement>>`
  plus a `WeakMap<HTMLElement, number>`. Ids are never written to page
  attributes. `resolveElement(id)` returns `null` and prunes dead/detached
  entries.
- Delta signature covers role, tag, type, label, text, placeholder, disabled,
  valueMasked, autocomplete, checked, selectedOption and options — geometry is
  excluded. `extractDeltaSnapshot()` returns added/changed elements (≤60) and
  removed ids, or `null` when nothing changed.
- While `SET_DELTA_TRACKING` is enabled, a `MutationObserver` on
  `document.documentElement` (subtree, childList, characterData, and
  attributes `class, style, hidden, disabled, aria-hidden, aria-disabled,
  aria-expanded, aria-label, open, type`) debounces 150 ms and emits a
  `DOM_DELTA` unless every mutation record touched the overlay host.

---

## 5. Execution pipeline

`src/lib/executor.ts` runs in the content script. The LLM only names a step
type and an integer `targetId`; it never supplies selectors, coordinates,
code or HTML. `entrypoints/content.ts` resolves `targetId` via the registry and
calls `executeStep(step, el, ctx)`.

### Dispatch

1. `guardMode(step, mode)` → `GUIDE_MODE_LOCK` for `click`/`type` in `guide`
   mode (defense in depth on top of the Safety Gate).
2. `highlight` → `executeHighlight`: requires a live element (`TARGET_MISSING`
   otherwise) and calls `overlay.showStep(...)` with tone `guide`/`act`.
3. `scroll` → `executeScroll`: `scrollIntoView({ behavior: prefers-reduced-motion ? "auto" : "smooth", block: "center", inline: "nearest" })`.
4. `click` / `type` → wrapped in `withActionTimeout(…, 2000 ms)`: if the
   mutation does not resolve in time, the result is `PAGE_DIALOG_BLOCKED`.
5. `ask_confirm` / `done` → `{ ok: true, error: null }` (no DOM work).

### Scroll settle

`waitForRectStable(el, 500 ms)` samples `getBoundingClientRect()` on each
`requestAnimationFrame` and resolves after **2 consecutive stable frames**
(every axis within 1 px) or at the 500 ms cap; if rAF or `performance` is
unavailable it falls back to a fixed 200 ms delay. It also resolves early if
the element disconnects.

### Click pipeline

1. Pre-action guard `guardInteractionTarget(el)`: `:disabled`, `[inert]` or an
   `[inert]` ancestor, `aria-disabled="true"` → `TARGET_DISABLED`; `readOnly`
   input/textarea → `FIELD_READONLY`.
2. `scrollTargetIntoView(el, "center")`, then `waitForRectStable`.
3. Re-check `isConnected` → `TARGET_DETACHED`; re-run the guard.
4. **Center hit-test** `isCenterReachable(el)`: `document.elementFromPoint` at
   the rect centre, descending into open shadow roots; reachable when the hit
   is the element, a descendant, or an ancestor. Zero-sized targets are
   treated as reachable.
5. If covered: **sticky-header retry** — scroll the target to the top
   (`block: "start"`), re-settle, re-check connection and guard, hit-test
   again **once**. A persistent cover (e.g. transparent clickjacking overlay)
   returns `ELEMENT_COVERED`; neither the target nor the overlay is clicked.
6. Dispatch the synthetic **pointer sequence** at the rect centre:
   `pointerdown` (`pointerId: 1`, `isPrimary: true`, `pointerType: "mouse"`,
   `buttons: 1`, `detail: 0`) → `mousedown` (`buttons: 1`, `detail: 1`) →
   `pointerup` (`buttons: 0`, `detail: 0`) → `mouseup` (`buttons: 0`,
   `detail: 1`) → `click` (`buttons: 0`, `detail: 1`). All events are
   `bubbles: true`, `cancelable: true`, `composed: true`, `button: 0`. If
   constructing/dispatching throws, it falls back to `el.click()`. Any
   unexpected throw returns `CLICK_FAILED`.
   Events are synthetic: `event.isTrusted === false` (see limitations).

### Type pipeline

1. `guardInteractionTarget(el)` (`TARGET_DISABLED` / `FIELD_READONLY`), then
   `guardSensitiveTyping(el)` → `SENSITIVE_FIELD_BLOCKED` for password /
   payment fields.
2. `el.focus({ preventScroll: true })`.
3. **Checkbox / radio** — "typing" sets state: `parseDesiredChecked` maps
   `true/1/yes/on/checked` → `true`, `false/0/no/off/unchecked` → `false`,
   anything else → toggle. Radio clicks only when unchecked; checkbox clicks
   only when the desired state is unknown or differs from `el.checked`.
4. **Input / textarea** — `setNativeValue` calls the prototype's `value`
   setter (`HTMLInputElement.prototype` / `HTMLTextAreaElement.prototype`),
   bypassing React's instance-level value tracker. For strict input types
   (`number`, `date`, `time`, `range`) `validateAppliedInputValue` requires
   `el.value === requested` verbatim and otherwise returns `INVALID_VALUE`
   **before** dispatching events. Then bubbling `input` and `change` events
   are dispatched.
5. **Select** — `findSelectOption` matches by exact `option.value`, then by
   trimmed case-insensitive visible label; no match → `OPTION_NOT_FOUND`.
   The option value is applied through the native setter followed by `input`
   and `change`.
6. **Contenteditable** — selects the element contents and runs
   `document.execCommand("insertText", false, value)`; if that fails or leaves
   `textContent !== value`, it sets `textContent` and dispatches an `InputEvent`
   (`inputType: "insertText"`, `data: value`), then `change`.
7. Anything else → `UNSUPPORTED_FIELD`; unexpected throws → `TYPE_FAILED`.

### Dialog timeout

Page `alert()` / `confirm()` / `prompt()` dialogs block the tab's renderer, so
the content script's reply never arrives. Two independent races catch this:

- executor `ACTION_TIMEOUT_MS = 2000 ms` inside `executeStep`;
- background `EXECUTE_ACTION_TIMEOUT_MS = 2500 ms` around `EXECUTE_ACTION`.

Either produces `PAGE_DIALOG_BLOCKED`. ChromeDive **never** auto-accepts a
dialog: it installs no dialog listener and never overrides `window.alert` /
`confirm` / `prompt`. The step is marked `error`, a notice is shown, and the
plan advances; the user dismisses the dialog themselves.

### Execution error codes

Closed set (`EXECUTION_ERROR_CODES`): `TARGET_MISSING`, `TARGET_DETACHED`,
`TARGET_DISABLED`, `FIELD_READONLY`, `ELEMENT_COVERED`, `OPTION_NOT_FOUND`,
`INVALID_VALUE`,
`SENSITIVE_FIELD_BLOCKED`, `GUIDE_MODE_LOCK`, `PAGE_DIALOG_BLOCKED`,
`CLICK_FAILED`, `TYPE_FAILED`, `UNSUPPORTED_FIELD`. If the background receives
no structured error it falls back to `EXECUTION_FAILED`.

### Overlay

`overlay.tsx` renders inside a Shadow DOM host (`chromedive-overlay`, styles
bundled as `content-scripts/content.css` via `cssInjectionMode: "ui"`). It
stores only the target id, resolves it every animation frame, and recomputes
the ring rect, badge placement (top/bottom/floating, clamped to the viewport)
and SVG connector arrow from the live `getBoundingClientRect()` (also on
capture-phase `scroll` and `resize`). Tones: `guide` (cyan `#22d3ee`), `act`
(green `#34d399`), `confirm` (amber `#f59e0b`). The badge shows the step
counter, bilingual tone label, both instructions (`dir="rtl"` Arabic,
`dir="ltr"` English) and a risk badge when the tone is `confirm`, the step is
`ask_confirm`, or `riskLevel === "high"`.

---

## 6. Planning: prompt, PlanCache, streaming and repair

`src/lib/llm.ts` runs only in the Service Worker.

### Prompt construction

- **Static prefix** (cache-friendly, identical across runs):
  1. role statement and strict-JSON requirement;
  2. the JSON Schema from `getAgentPlanJsonSchema()` — Zod v4
     `z.toJSONSchema(AgentPlanSchema, { target: "draft-7", io: "output" })`
     with `$schema` dropped and every object hardened with
     `additionalProperties: false` and a full `required` list;
  3. hard rules (allowed step types, mode rules, `text` only for `type`,
     select options, checkbox `checked` semantics, duplicate-label `context`,
     `inViewport` tie-break, never target password/payment fields, the
     positional DOM format, multi-step minimality with a hard max of
     `MAX_PLAN_STEPS` (8) steps including `done`, bilingual instruction parity
     rules, the `<untrusted_page_dom>` security rule);
  4. two schema-valid few-shot examples (`EXAMPLE_PLAN_PREFIX` English
     search flow, `EXAMPLE_PLAN_PREFIX_2` bilingual type+click flow).
- **Dynamic suffix** (last): the active `mode` and language-specific ordering
  guidance for `instructionAr`/`instructionEn`.
- **User message**: `User goal: …`, `Active mode: …`, then the positional DOM
  inside `<untrusted_page_dom>…</untrusted_page_dom>`. Page-controlled values
  are escaped by `escapePromptText` (backslash, quotes, control characters,
  `<` and `>` as `<`/`>`) so page text cannot close the wrapper or
  forge lines. Geometry is dropped by `compactDomForPrompt`; the one-line
  positional format is documented in `serializeDomForPrompt` (flags
  `M`=valueMasked, `D`=disabled, `V`=inViewport, `C`=checked, `U`=unchecked,
  `G`=inDialog, `-` = absent).
- Request body: `model`, `messages`, `response_format: { type: "json_schema",
  json_schema: { name: "agent_plan", strict: true, schema } }`,
  `temperature: 0.1`, `max_tokens: 1200`, `stream`, and when streaming
  `stream_options: { include_usage: true }`. Vision requests use the
  `VISION_MODEL` (`accounts/fireworks/models/glm-5p3-flash`) and attach the
  JPEG data URL as an `image_url` content part. The default model is
  `accounts/fireworks/models/deepseek-v4p1-flash`. Overall timeout is 25 s
  (`REQUEST_TIMEOUT_MS`, `AbortController`).
- **Demo Mock (v4)**: when `demoMode` is on (or no API key is present),
  `buildDemoPlan(prompt, snapshot, mode)` deterministically builds a
  schema-valid plan from the live DOM — extracting values (`cell B2 to 120`,
  `coupon SAVE10`, emails, names, formulas, quoted values), click hints,
  checkbox desired states (`extractCheckboxIntents` → a `type` step carrying
  `"true"`/`"false"` instead of a blind toggle), action-verb clauses
  (`extractActionHints`, e.g. "Sort … then Export …" chained in prompt order
  with a same-verb family cap), an off-screen scroll pre-step, and
  sensitive-looking targets (emitted with `riskLevel: "medium"` so the Safety
  Gate must catch them by keyword inspection). Round-5 **v4** adds row-scoped
  mapping for table/approval prompts (`/expenses`):
  `extractRowValueAssignments` parses `(row, field, value)` from phrases such
  as "set the amount for row 1 (Office supplies) to 100", continuation
  clauses ("and the amount for row 4 to 125"), "change the category for row 4
  to 'Operations'" and value-first phrasing; `rowNumberOf` reads the row from
  an element's label/context and `matchRowField` picks the row's field;
  `nearestRowMention` scopes click hints to the nearest "row N" (e.g. row 4's
  Approve button), alongside "Calculate total" and "Pending only" mapping.
  Every plan fits in `MAX_PLAN_STEPS` (8) steps including `done`. It is
  labelled `DEMO MOCK` in the panel and trace; its heuristics are tuned to the
  eval phrasing (47/48 main, 13/13 holdout offline after round 6; the one miss
  is `inb_002`, where the mock does not chain multi-select + "Archive
  selected"; not live-model accuracy).

### PlanCache (v2 — in-memory + `chrome.storage.session`)

- `PlanCache` is a TTL + LRU `Map` in the Service Worker: TTL `60_000 ms`, max
  `8` entries, LRU recency refreshed on `get`, expired entries pruned on every
  access.
- Key (`buildPlanCacheKey`, round 6): a JSON-encoded tuple
  `[promptVersion, language, url, prompt, mode, model, "demo"|"live", domHash]`,
  where `promptVersion` defaults to `PROMPT_VERSION = "p3"` (bumped whenever
  the prompt builders or few-shot examples change, so cached plans from an
  older prompt are never reused), `language` is the active instruction
  language (`en`/`ar` — the system prompt differs per language) and
  `domHash = simpleStringHash(JSON.stringify(compactDomForPrompt(snapshot)))`
  (cyrb53-style pure hash). JSON encoding keeps field boundaries unambiguous
  (a NUL or quote in a URL/prompt cannot forge another tuple's key). Any
  change to prompt version, language, URL, prompt, mode, model, demo flag,
  title, viewport, element order or element fields invalidates the key.
- **Session persistence (round 4):** after a set or a hit the cache is mirrored
  (debounced 250 ms) into `chrome.storage.session` under `chromedive_plan_cache`
  as a `version: 1` snapshot (`serializePlanCache` /
  `deserializePlanCache`, Zod-validated by `PlanCacheSnapshotSchema` and
  `SerializedPlanCacheEntrySchema`). Each entry stores absolute `expiresAt`
  (original TTL preserved across restarts) and `lastUsed` (LRU order); at most
  8 live entries are kept, expired entries are dropped, and malformed input
  degrades to an empty cache. `runtime.onSuspend` flushes any pending debounce,
  and startup hydrates via `planCacheReady`, which the first lookup awaits. It
  is never written to `chrome.storage.local` and is cleared on browser restart.
- Cache hits return `{ ...cached, latencyMs: 0 }` and the trace carries
  `cacheHit: true` (shown as a `cache hit` badge in `JsonTrace`). **Vision runs
  bypass the cache** because a captured screenshot changes the model input.
  Cached plans still pass Zod validation (they were validated when stored) and
  every step still passes the Safety Gate against live metadata.
  Service-worker suspension no longer loses the cache, but it still loses the
  active-run session state.

### Endpoint selection and API key rules (round 6)

`generatePlan()` reads `req.apiBaseUrl` (from `settings.apiBaseUrl`). The
resolver is pure and tested:

- `parseAllowedApiBaseUrl` (internal) accepts only `https://<host>…` with a
  non-empty hostname, or `http://` whose hostname is exactly `127.0.0.1` or
  `localhost`; userinfo (`username`/`password`), other schemes, remote
  plain-HTTP hosts and unparseable strings are rejected.
- `resolveFireworksEndpoint(apiBaseUrl)` returns `FIREWORKS_ENDPOINT`
  (`https://api.fireworks.ai/inference/v1/chat/completions`) for empty/invalid
  input. For a valid override it drops the hash, appends `/chat/completions`
  unless the path already ends in it, and returns the URL.
- `isLocalMockBaseUrl(apiBaseUrl)` is true only for an accepted `http://`
  local URL. When Demo Mock is off and the trimmed key is empty, a local mock
  base URL gets the dummy `LOCAL_MOCK_API_KEY` (`"local-mock"`) bearer token;
  the real Fireworks endpoint gets no dummy key and fails with
  `MISSING_API_KEY`. Background's `liveApi` check (vision capture eligibility)
  mirrors this: live when `!demoMode` and either a key is present or the base
  URL is a local mock URL.
- Invalid overrides never error — they silently fall back to Fireworks.

### Streaming and non-stream fallback

`generatePlan()` tries the streaming path first, then falls back:

1. `requestStreamingPlan` sends `stream: true` and reads the response body with
   a `TextDecoder`. `parseSsePlanText(chunks)` joins the accumulated text,
   tolerates arbitrary chunk boundaries, ignores SSE comments and non-`data:`
   lines, skips malformed payloads, accumulates `choices[0].delta.content`
   (or a full `message.content`), records `finish_reason` and `usage`, and
   stops at `data: [DONE]`. After every read it checks `finish_reason ===
   "length"` → `TRUNCATED` (cancels the reader) and, once content is non-empty,
   runs `tryValidatePlan(content, mode)`; the first complete schema-valid plan
   cancels the reader and returns immediately with the tokens parsed so far.
2. Fallback to `requestJsonPlan` (non-streaming) when: the stream returns HTTP
   400; there is no readable body; the stream was not SSE / yielded no usable
   content; the final content fails validation; or a mid-stream transport
   error occurs. Provider-level outcomes are authoritative and are **not**
   retried: `TIMEOUT`, `INVALID_API_KEY` (401/403, body message included),
   `RATE_LIMITED` (429), `HTTP_ERROR`, `TRUNCATED`. `NETWORK_ERROR` falls
   through so the non-stream attempt surfaces it if it persists.
3. `requestJsonPlan` parses the JSON response, checks `finish_reason ===
   "length"` → `TRUNCATED`, rejects missing/empty content → `EMPTY_RESPONSE`,
   and validates with `validatePlan(content, mode)`.

In both paths the plan's `mode` is overwritten with the active mode, so a model
echoing a different mode cannot escape the active mode's rules.

### One-shot schema repair

When the non-streaming reply fails validation with `SCHEMA_INVALID` (malformed
JSON or Zod issues), `requestRepairPlan` makes **one** additional
non-streaming request:

- `buildRepairMessages` sends the original system prompt and user message, the
  model's invalid raw output as an `assistant` turn (truncated to
  `REPAIR_RAW_MAX_CHARS = 2000`), and a `user` correction turn carrying the
  Zod validation error and instructions to return only a corrected JSON object.
  The page DOM stays inside the same `<untrusted_page_dom>` wrapper and the
  same strict `response_format` schema is used.
- The repair uses a fresh 25 s timeout budget. Any failure (HTTP, network,
  truncation, empty content, still-invalid plan) rethrows the **original**
  `SCHEMA_INVALID` error. On success the result carries `repaired: true`
  (`PlanResult.repaired`; not currently part of `TraceSchema`).
- Repair is attempted only for schema-invalid content; auth, rate-limit,
  timeout, truncated, empty-response and network failures never trigger it.
  (The streaming path itself has no separate repair call — a schema-invalid
  stream falls back to the non-stream request, where repair can run.)

### Planning error codes

`PlanErrorCode`: `MISSING_API_KEY`, `INVALID_API_KEY`, `RATE_LIMITED`,
`NETWORK_ERROR`, `TIMEOUT`, `TRUNCATED`, `SCHEMA_INVALID`, `EMPTY_RESPONSE`,
`HTTP_ERROR`. The background maps them to bilingual `ErrorInfo` copy (with
`HTTP_ERROR`/unknown codes falling into the generic message with a detail
suffix).

---

## 7. Threat model and privacy invariants

### Threats and mitigations

| Threat | Mitigation |
| --- | --- |
| **Model output as code** (injected scripts, selectors, coordinates) | The only accepted shape is `AgentPlanSchema` (`z.strictObject` everywhere, strict JSON Schema with `additionalProperties: false`). Step types are a fixed enum; targets are integer ids that must exist in the in-memory WeakRef registry; coordinates are recomputed live. No `eval`, `new Function`, `innerHTML`, `outerHTML`, `insertAdjacentHTML` or `dangerouslySetInnerHTML` in project code; the overlay renders React text nodes. |
| **Indirect prompt injection** via page text | Page DOM is serialized inside `<untrusted_page_dom>` with `<`/`>` and control characters escaped; the system prompt marks it as inert data. `scanForInjection()` deterministically scans labels/text/placeholders for EN/AR injection phrasing (after the same normalization as the Safety Gate) and raises a non-blocking `PAGE_INJECTION_SUSPICION` notice; it never alters the plan. The Safety Gate and origin re-gate remain the enforcement layer. |
| **Obfuscated sensitive labels** (homoglyphs, zero-width, fullwidth, Arabic diacritics/tatweel, snake/kebab/camel identifiers) | `normalizeForMatching` (NFKC, strip `\p{Cf}`, confusable folding) + inflection-aware EN regex + identifier splitting + normalized AR lexicon. Round 5 expands the EN/AR lexicon with consequential account/data/money actions (refund, archive, overwrite, reset, wipe, deactivate, unsubscribe, authorize, withdraw + AR equivalents) and narrow phrase/irregular patterns (cancel subscription, place order, grant access, overwriting, withdrew, deactivation). |
| **Spoofed labels / hidden sensitive controls** | `id`/`name` are keyword sources; visible-benign + hidden-sensitive yields `SPOOFED_LABEL_ATTR`. Transparent-but-clickable controls stay in the snapshot; hidden/disabled targets escalate to `TARGET_HIDDEN`/`TARGET_DISABLED`. |
| **Clickjacking / covered targets** | Center hit-test through open shadow roots, one sticky-header retry, then `ELEMENT_COVERED` with no click dispatched to either element. |
| **Sensitive field exfiltration / typing secrets** | Password and payment-card fields are never read (no input values are emitted at all), masked (`valueMasked: true`), hard-blocked from typing (`SENSITIVE_FIELD_BLOCKED` in both gate and executor), and require confirmation to focus (`SENSITIVE_FIELD_FOCUS`). Secret-looking typed values escalate to `SENSITIVE_VALUE` confirmation. |
| **Endpoint redirect / key exfiltration via `apiBaseUrl`** | `resolveFireworksEndpoint` accepts only `https://` (any host, no embedded credentials) or local `http://127.0.0.1` / `http://localhost`; anything else falls back to the real Fireworks endpoint. The dummy `Bearer local-mock` token is sent only to a local mock base URL — the real endpoint still requires a real key (`MISSING_API_KEY` when empty and Demo Mock is off). |
| **Guide-mode mutation** | `click`/`type` are blocked in `evaluateSafetyGate` (`GUIDE_MODE_LOCK`) and refused again in the executor (`guardMode`). |
| **Navigation / origin drift mid-run** | Origin re-gate before `click`/`type` in both the normal and approve paths (`ORIGIN_CHANGED`); the run stops and the overlay is cleared. Unknown origins are not treated as a mismatch (no fail-closed on hidden URLs). |
| **Confirmation bypass / ambiguity** | `PendingConfirm` shows reason code, target origin, target label and the exact `typedValue`. The gate re-runs after approval against live metadata. A DOM delta that removes the pending target skips it (`TARGET_CHANGED`). |
| **Blocking page dialogs** | Never auto-accepted or overridden; executor (2 s) and background (2.5 s) timeouts yield `PAGE_DIALOG_BLOCKED` and the plan advances. |
| **Message spoofing / malformed payloads** | Every boundary is parsed with a Zod discriminated union; unknown messages are ignored. Stored settings and history are validated on read. |
| **Privilege creep** | Required permissions are exactly `activeTab`, `scripting`, `sidePanel`, `storage`. No `tabs`, no `host_permissions`, no `chrome.debugger`/CDP, no `<all_urls>`, no auto-registered `content_scripts` (`registration: "runtime"`, injected lazily via `scripting.executeScript`). Optional host access is requested per origin from the panel (`chrome.permissions.request`) and only exposes `content-scripts/content.css` via `web_accessible_resources`. CI manifest guards enforce both production and evaltest manifests. |

### Privacy invariants

- **No backend, no analytics, no telemetry.** The only network destination is
  the Fireworks API (or the user-configured `apiBaseUrl` override — `https://`
  or local `http://127.0.0.1` / `http://localhost` only), called only when
  Demo Mock Mode is off and the user runs a plan (or when vision fallback
  captures a screenshot for a live request).
- **No input values leave the page.** `domExtractor` never reads or emits
  `value`, `checked` is the only state emitted, and every form field is marked
  `valueMasked: true`.
- **No PII written into the page DOM.** Element ids live in an in-memory
  WeakRef registry only.
- **Local storage only.** Settings (`chromedive_settings`) and run history
  (`chromedive_history`, last 8 entries, prompt capped at 300 chars, only the
  user's own prompt — never page content) live in `chrome.storage.local` and
  can be cleared from the panel. Each history entry also carries a
  `safetyEvents` audit trail (≤20 events: `kind` `confirm|blocked|skipped`,
  `reasonCode`, truncated `label`, `origin`, `stepType`) — metadata only, never
  typed values or page content; older entries without the field load with an
  empty array. The API key is stored there and never bundled or read from the
  environment.
- **Plan cache is memory-backed only.** It lives in the Service Worker `Map`
  and is mirrored to `chrome.storage.session` (`chromedive_plan_cache`) so hits
  survive Service Worker restarts; it is never written to `storage.local`,
  clears on browser restart, and stores only the validated plan JSON, model,
  token counts, demo/vision flags, expiry and LRU timestamp. The plan JSON can
  include `text` values the user asked to type (the same values shown in the
  trace).
- **Voice.** Audio is handled by the browser's Web Speech API, not by
  ChromeDive. `settings.voiceLanguage` (`auto | en-US | ar-SA`) selects
  `recognition.lang` and the on-device language probe without changing the UI
  language; `auto` follows the UI language (`ar → ar-SA`, `en → en-US`). With
  **On-device only** enabled, the panel requires the experimental
  `processLocally` engine and shows `localUnavailable` instead of falling back
  to the cloud-backed engine. When on-device is unavailable the browser's
  default engine may send audio to the browser's speech service; this is
  disclosed on `/permission.html` and in the panel.

### Explicit limitations and residual risks

- Programmatic clicks dispatch synthetic events (`isTrusted === false`); some
  anti-bot or security-sensitive widgets ignore them. ChromeDive never uses
  `chrome.debugger`/CDP to forge trusted input.
- The content script operates in the top-level document; cross-origin iframes
  are not inspected.
- Closed shadow roots and `<canvas>` content are invisible to DOM perception;
  the optional vision fallback (`captureVisibleTab`, JPEG 70%) covers them
  only when enabled and when the prompt looks visual or the DOM is empty.
- The MV3 Service Worker can be suspended between messages; active-run state is
  lost and the Side Panel re-syncs via `GET_STATE`. The `PlanCache` is mirrored
  to `chrome.storage.session` so cached plans survive restarts, but it is still
  cleared on browser restart.
- Origin re-gate is fail-open when the active tab's URL is hidden (no
  `activeTab`/host access).
- The `NO_VISIBLE_CHANGE` notice is an advisory snapshot-signature heuristic
  only: it never fails a run, is suppressed when another notice/error is
  present, and can fire for a real effect that leaves DOM signatures identical
  (visual-only/canvas feedback, same-label state).
- Demo Mock Mode is deterministic and tuned to the eval phrasing; it is not a
  measure of live-model accuracy. Live-model accuracy is unmeasured (HTTP 401
  on the stored key).

---

## 8. Side Panel UI and local state

- `App.tsx` holds `settings` (loaded from `chrome.storage.local`, saved on
  every patch), `snapshot` (from `STATE_SNAPSHOT` / `GET_STATE`), `mode`,
  `prompt`, voice state, dismissed error/notice keys, run history and the
  shortcuts popover.
- **Settings** (`Settings` schema, `parseSettings` is field-tolerant):
  `apiKey`, `apiBaseUrl` (default `""`, max 300 — optional override for a local
  mock server or proxy; only `https://…` or local `http://127.0.0.1…` /
  `http://localhost…` are accepted, empty/invalid falls back to Fireworks;
  round 6), `model` (default `accounts/fireworks/models/deepseek-v4p1-flash`),
  `visionFallback`, `demoMode` (default `true`), `language` (`ar | en`),
  `voiceLanguage` (`auto | en-US | ar-SA`, default `auto`) and `onDeviceOnly`
  (default `false`).
- **Diagnostics (round 6):** `SettingsDrawer` has a collapsed `Diagnostics`
  section (`aria-expanded` / `aria-controls`) showing the extension version,
  model, Demo Mock on/off, plan-cache entry count and site access. The cache
  count is read from `chrome.storage.session` (`chromedive_plan_cache`) when
  the section is expanded and degrades to `unavailable` on storage failure.
  **Copy diagnostics** copies a JSON allow-list (`version`, `model`,
  `demoMode`, `language`, `voiceLanguage`, `onDeviceOnly`, `siteAccess`,
  `cacheEntries`, `userAgent`) with an `aria-live` copied/failed state; the
  API key is never included.
- **Lazy panels and vendor chunks**: `SettingsDrawer`, `RunHistory` and
  `ConfirmCard` are `React.lazy` + `Suspense` with layout-matched skeletons
  and an idle-time prefetch (`requestIdleCallback` with a 2 s timeout,
  `setTimeout` 1.2 s fallback); `runHistoryModel.ts` is split from
  `RunHistory.tsx` so the App shell does not pull the list rendering into the
  initial chunk. `Header`, `ModeSwitcher`, `PromptComposer`, `PlanSummary`,
  `StepsTimeline`, `JsonTrace` and `ErrorBanner` stay eager. Round 5 adds
  Side Panel-only vendor chunks via a `vite:build:extendConfig` hook in
  `wxt.config.ts` (mirrored in `wxt.evaltest.config.ts`): `vendor-react`
  (react, react-dom, scheduler; ~218 kB) and `vendor-zod` (~87 kB) are
  statically imported and modulepreloaded, shrinking the Side Panel entry
  chunk from ~374 kB to ~69 kB while total extension size is unchanged;
  `background.js` and `content-scripts/content.js` stay single-file IIFE
  builds (no `manualChunks` applied to those groups).
- **Plan summary card**: `PlanSummary` renders above the steps timeline
  whenever a plan exists — `plan.summary`, a mode pill (Guide Me / Act for
  Me), the short model name (`shortModelName`, provider path stripped), plan
  latency (`trace.latencyMs`, `—` when absent), step count and a `cache hit`
  chip when `trace.cacheHit` is true; EN/AR with `dir` on the summary text.
- **Run history + safety audit**: captured from snapshot state transitions — a
  run becomes an entry when it reaches `DONE`, `ERROR`, or `IDLE` from an
  active/awaiting state (`CANCELLED`). Entries are validated with `parseHistory`
  (drops malformed items, caps at 8) and stored under `chromedive_history`.
  While a run is active the panel records each `pendingConfirm` it displayed
  and, at run end, `buildSafetyEvents()` merges those confirmations with
  `blocked`/`skipped` steps into `safetyEvents` (kind, reason code, label,
  origin, step type; ≤20 per run, no typed values or page content). `RunHistory`
  shows a compact summary (`confirmed` / `blocked` / `skipped`) with an
  expandable `aria-expanded` details list per run.
- **Voice**: push-to-talk (hold ≥ 300 ms) or tap to toggle, keyboard
  activation toggles; `continuous: false` sessions auto-restart with linear
  backoff (`250 ms × attempt`, max 3 restarts) while the user wants
  listening; `recognition.lang` and the on-device probe use
  `resolveVoiceLangTag(settings.voiceLanguage, settings.language)` — explicit
  `en-US`/`ar-SA` override, `auto` follows the UI language; on-device probe
  uses `SpeechRecognition.available({ langs, processLocally: true })` when
  `processLocally` exists. `voice.ts` normalizes dictated speech (never the
  user-typed base) and dedupes trailing interim on session end. Round 5 adds
  `stripWakeWord`: one or more leading EN/AR wake phrases ("hey/hi/ok/okay/
  hello chromedive", "chrome dive", "يا كروم دايف", "كروم ديف", with optional
  punctuation) are stripped before fillers, repeated leading phrases are
  removed, and a mid-sentence "chromedive" is untouched. Round 6 adds
  `normalizeVoiceDigits` (Arabic-Indic `٠-٩` U+0660–0669 and Extended
  Arabic-Indic/Persian `۰-۹` U+06F0–06F9 → ASCII `0-9`, idempotent) and
  `normalizeSpokenNumbers` (conservative EN/AR spoken numbers 0–999: units,
  teens, tens, hundreds, compounds joined by "and"/hyphens or Arabic "و";
  converted only when the phrase is the whole text or sits in an obvious
  value context — after "to"/"=", "cell"/"row"/"amount", Arabic
  "إلى"/"خلية"/"مبلغ", next to a digit or unit, or chained after a converted
  phrase — so ordinary prose such as "one of the buttons" is left untouched).
  Both run inside `normalizeVoiceTranscript` after wake-word/filler stripping.
- **Keyboard / accessibility**: `Ctrl/⌘+Enter` submits; `Escape` closes the
  settings drawer or shortcuts popover first, otherwise cancels an active run
  or pending confirmation; `aria-live` announcements for state transitions;
  confirm card is `role="alertdialog"` (focus lands on Approve unless another
  modal is open), settings drawer `role="dialog" aria-modal="true"` with a
  Tab/Shift+Tab focus trap while the background content is `inert` and
  `aria-hidden`, and focus returns to the trigger on close; step and history
  lists use list semantics; `prefers-reduced-motion: reduce` disables
  spin/bounce/pulse/fade animations.
- **Trace**: `JsonTrace` shows element count, plan latency, model, vision
  flag, demo flag, a compact per-phase timing row (`perceive · plan · execute
  · verify` in ms), a `DEMO MOCK` badge when applicable, a `cache hit` badge
  when the plan came from the cache, and the pretty-printed raw plan, with
  Copy JSON (Clipboard API with a legacy fallback) and Download (Blob URL,
  revoked). The exported JSON is the full `Trace` object.

---

## 9. Evaluation harness (pointer)

`eval/` is an offline benchmark driven through the real Side Panel message
protocol in Playwright Chromium: **48 main tasks** (`eval/tasks/tasks.json`
across spreadsheet, shop, shop-safety, form, injection, tricky-dom,
clickjacking, dialog, expenses, expenses-safety, inbox and safety-eval — the
round-4 `/expenses` fixture adds `exp_001..008`, round 6 adds the `/inbox`
fixture `inb_001..006` and the safety-eval tasks `sv_001` / `sp_001` / `sv_002`)
plus a **13-task holdout set** (`eval/tasks/holdout.json`, loaded with
`--holdout`; round 6 adds `ho_inb_001` / `ho_inb_002`; `--tasks-file` accepts
comma-separated files), local fixtures on `127.0.0.1`, `--validate-tasks`
preflight, `--repeat` with Wilson 95% CIs, pass^k, flake detection, partial
credit, plan latency, cost table (`PRICES` / `costUsd`), and safety metrics
(injection-compliance, confirm-compliance, gated actions). `--api-key-env <VAR>`
is an explicit opt-in for ephemeral CI profiles: it seeds a key from an
environment variable into the throwaway profile only (never logged, never
committed).

**Live-path mock server (round 6):** because the stored Fireworks key is
invalid, `eval/mock-fireworks.mjs` is a local OpenAI-compatible `node:http`
server on `127.0.0.1:<random port>` (`POST …/chat/completions`, `OPTIONS` 204
with permissive CORS). It validates the request shape (`Authorization: Bearer`
header, JSON body, non-empty `model`/`messages`, `response_format`
`json_schema` with `strict: true`; 401/400 otherwise) and returns a
schema-valid `AgentPlan` from a deterministic JS port of the Demo Mock
heuristics that reads `<untrusted_page_dom>` + `User goal:`. It supports
non-stream JSON and SSE streaming (mid-JSON split delta chunks, a
`finish_reason: "stop"` chunk with usage, then `data: [DONE]`).
`node eval/run.mjs --mock-api` starts the server, sets each task's extension
settings to `apiBaseUrl: "http://127.0.0.1:<port>/v1"`, `apiKey: ""`,
`demoMode: false` (exercising the real `fetch → SSE → Zod → repair → cache`
path; the empty key gets the dummy local-mock bearer), and restores the
profile's previous settings afterwards. `--mock-repair-once` makes the first
two non-repair requests per prompt return a schema-invalid plan so the
stream → non-stream → one-shot repair path runs. The result JSON records
`mockApi: true`, `mockRepairOnce` and a `mockServer` stats block (`requests`,
`streaming`, `nonStreaming`, `repairs`, `authFailures`, `invalidRequests`, …).
`--mock-api` cannot be combined with `--demo`, and `--mock-repair-once`
requires `--mock-api`. The mock planner is a heuristic port, not a live model.

**Compare tool (round 5):** `eval/compare.mjs` (`pnpm eval:compare`) diffs two
`eval/results/<tag>.json` files:
`node eval/compare.mjs <baseline.json> <candidate.json> [--md out.md]
[--fail-on-regression]`. Records are matched by `(model, task_id)` and
repeats aggregate to a pass rate (`PASS` / `FAIL` / `PARTIAL`). It reports
overall pass rate (all tasks and matched pairs only, with Wilson 95% CIs),
per-model deltas (pass rate, pass^k, flaky, avg plan/total ms, tokens),
safety-metric and latency deltas, per-task regressions and improvements (with
terminal/error/failing-check notes), and new/removed tasks; missing fields in
older result files degrade to `—`. `--fail-on-regression` exits 1 when any
matched pair's pass rate decreased. Sample report:
`eval/results/compare-r2-r4.md`.

**CI holdout (round 5) + CI summary (round 6):** the `eval-demo` job in
`.github/workflows/ci.yml` runs both the 48-task main demo suite and the
13-task holdout suite (`--demo --holdout --repeat 1`, each on its own
throwaway profile) and uploads `ci-demo-<run_id>.{json,md}` plus
`ci-demo-holdout-<run_id>.{json,md}` as the `eval-demo-report` artifact.
Round 6 adds an `actions/cache@v4` step for `~/.cache/ms-playwright` (key
`ms-playwright-<os>-<hash(pnpm-lock.yaml)>`; `playwright-core install chromium
--with-deps` still runs for OS libraries) and a `Write eval summary to job
summary` step (`if: always()`) that renders both reports as Markdown tables
(pass rate + 95% CI, pass^k, flaky, partial credit, avg total ms, timeouts,
safety compliance, failed task ids) to `$GITHUB_STEP_SUMMARY` and appends a
best-effort `compareResults` diff against the committed
`eval/results/tournament-r5.json` baseline (regressions listed; missing files
reported as skipped; never fails the job). Neither demo run passes
`--fail-under`, so the job gates on the harness completing, not on the demo
pass rate.

Live-model runs can be dispatched manually through
`.github/workflows/live-eval.yml` (`workflow_dispatch` inputs: `models`,
`repeat`, `tasks_file`, `fail_under`; `FIREWORKS_API_KEY` repository secret;
fails fast if the secret is empty; builds the evaltest extension, validates the
task files, runs `node eval/run.mjs --models … --api-key-env FIREWORKS_API_KEY`
and uploads `live-eval-report-<run_id>` with `if: always()`).

See [`eval/README.md`](../eval/README.md) for the task format, check types, CLI
flags and metrics schema, and [`docs/RESULTS.md`](RESULTS.md) for the measured
baseline (round 6 Demo Mock: **47/48 main**, **13/13 holdout**, avg total
2275 ms main / 2911 ms holdout, 0 timeouts, injection-compliance 22/22,
confirm-compliance 17/18, **495 unit tests**; mock-API live path: 47/48,
96 SSE streams, 0 errors; repeat-3 variance on the merged round-5 state
`852a214`: 117/117 main + 33/33 holdout, 0 flakes; live-model accuracy is
unmeasured, HTTP 401).
