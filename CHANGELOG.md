# Changelog

All notable changes to ChromeDive are documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).
ChromeDive is currently pre-1.0 (`0.1.0` in `package.json` and the manifest).

> **Measurement note.** Evaluation figures below are **offline Demo Mock Mode**
> results against the test-only eval build. Live-model accuracy is unmeasured:
> the Fireworks key stored in the eval profile was rejected with HTTP 401
> (`eval/results/probe-key-error3.md`).

## [Unreleased]

### Added — tournament round 5

- **Demo Mock v4 (row-scoped mapping):** `extractRowValueAssignments` parses
  `(row, field, value)` assignments from `/expenses`-style goals ("set the
  amount for row 1 (Office supplies) to 100", continuation clauses, "change
  the category for row 4 to 'Operations'", value-first phrasing);
  `rowNumberOf` reads the row from an element's label/context, `matchRowField`
  picks the row's field, and `nearestRowMention` scopes click hints to the
  nearest "row N" (row 4's Approve button), alongside "Calculate total" and
  "Pending only" mapping → **39/39 main, 11/11 holdout** (offline Demo Mock).
- **Advisory `NO_VISIBLE_CHANGE` notice:** `hashSnapshotSignatures` in
  `domExtractor.ts` hashes element count + per-element signature fields (role,
  tag, type, label, text, placeholder, disabled, valueMasked, autocomplete,
  checked, selectedOption, options; ids/geometry excluded). The background
  takes a pre-action `EXTRACT_DOM` for `click`/`type` and, in `VERIFYING`,
  sets a non-blocking `NO_VISIBLE_CHANGE` notice when the post-action hash is
  unchanged (suppressed when another notice/error is present; never fails the
  run).
- **`PlanSummary` card:** compact card above the steps timeline showing
  `plan.summary`, mode pill, short model name, plan latency, step count and a
  `cache hit` chip (EN/AR).
- **Expanded EN/AR sensitive lexicon:** new EN keywords `refund, archive,
  overwrite, reset, wipe, deactivate, unsubscribe, authorize, authorise,
  withdraw` plus narrow extra patterns (`overwriting`/`overwritten`/
  `overwrote`, `withdrew`/`withdrawal(s)`, `deactivation`,
  `cancel subscription`, `place order`, `grant access`/`permission(s)`); new
  AR keywords `استرداد, أرشفة, أرشف, مؤرشف, إعادة تعيين, إعادة ضبط, محو,
  تعطيل, إلغاء الاشتراك, سحب, تفويض, استبدال, استبدل` with boundary-checked
  `محو` and definite-article reset forms; +86 test cases. Broad everyday UI
  words (`cancel`, `save`, `settings`, `approve`, `filter`, `export`,
  `log out`) are deliberately excluded.
- **Voice wake-word stripping:** `stripWakeWord` in `src/lib/voice.ts` removes
  one or more leading EN/AR wake phrases ("hey/hi/ok/okay/hello chromedive",
  "chrome dive", "يا كروم دايف", "كروم ديف") before filler stripping; only a
  leading phrase is removed and mid-sentence "chromedive" is untouched.
- **Side Panel vendor chunks:** a `vite:build:extendConfig` hook in
  `wxt.config.ts` (mirrored in `wxt.evaltest.config.ts`) applies
  `manualChunks` only to the HTML entrypoint group (`sidepanel` + `permission`)
  so React/ReactDOM/scheduler build into `vendor-react` (~218 kB) and Zod into
  `vendor-zod` (~87 kB); the Side Panel entry chunk drops from ~374 kB to
  ~69 kB while total extension size is unchanged and `background.js` /
  `content-scripts/content.js` stay single-file IIFE builds.
- **Eval compare tool:** `eval/compare.mjs` + `pnpm eval:compare` diffs two
  `eval/results/<tag>.json` reports (matched `(model, task_id)` pairs, Wilson
  95% CIs for all tasks and matched pairs only, per-model/safety/latency
  deltas, per-task regressions/improvements, new/removed tasks, `--md`,
  `--fail-on-regression`); sample report `eval/results/compare-r2-r4.md`.
- **CI holdout run:** the `eval-demo` job in `.github/workflows/ci.yml` now
  also runs the 11-task holdout suite (`--demo --holdout --repeat 1`) on its
  own throwaway profile and uploads `ci-demo-holdout-<run_id>.{json,md}`
  alongside the main report.
- **Docs (round 5):** refreshed `docs/ARCHITECTURE.md`, `CHANGELOG.md`,
  `docs/RESULTS.md`, `README.md` and `docs/EVAL_LOG.md` for round 5.

### Added — tournament round 4

- **Plan step budget 8:** `MAX_PLAN_STEPS = 8` in `src/lib/schema.ts` drives
  `AgentPlanSchema` (`steps.max(8)`), the exported JSON Schema (`maxItems: 8`),
  the system-prompt rule and multi-step wording, and the Demo Mock caps; tests
  updated for the new budget.
- **Per-phase trace timings:** `Trace` gains nullable `perceiveMs`,
  `executeMs` and `verifyMs` (plan phase stays `latencyMs`; 0 on a cache hit),
  accumulated in `entrypoints/background.ts`; `JsonTrace` renders a compact
  `perceive · plan · execute · verify` timing row.
- **Expenses fixture and tasks:** new `/expenses` fixture (5-row approval
  table with categories, Calculate total, Pending-only toggle, per-row
  Approve/Delete, Submit, injected row note) plus `exp_001..exp_008` and three
  new holdout tasks → **39 main / 11 holdout** tasks.
- **Demo Mock v3:** checkbox desired-state typing (`extractCheckboxIntents`
  emits a `type` step carrying `"true"`/`"false"` instead of a blind toggle)
  and action-hint chaining (`extractActionHints` merged with click hints in
  prompt order, same-verb family cap, off-screen scroll pre-step) → **31/31**
  on the original 31 tasks.
- **Safety audit log in history:** each history entry carries `safetyEvents`
  (kind `confirm|blocked|skipped`, `reasonCode`, truncated label, origin, step
  type; ≤20 per run, no typed values or page content) built by
  `buildSafetyEvents()`; `RunHistory` shows a per-run summary and expandable
  details.
- **Accessibility v2:** `SettingsDrawer` focus trap (Tab/Shift+Tab) with the
  background content `inert`/`aria-hidden` and focus restore on close;
  `ConfirmCard` is `role="alertdialog"` and focuses Approve; list semantics on
  step and history lists; `prefers-reduced-motion: reduce` disables
  spin/bounce/pulse/fade animations.
- **Voice language setting:** `voiceLanguage` (`auto | en-US | ar-SA`,
  default `auto`) in `Settings` and the Settings drawer; it drives
  `recognition.lang` and the on-device availability probe (`auto` follows the
  UI language) without changing the UI language.
- **Plan cache v2:** `PlanCache` snapshots are mirrored to
  `chrome.storage.session` (`chromedive_plan_cache`, Zod-validated `version: 1`
  snapshot with absolute expiry and LRU order, debounced 250 ms save, flushed
  on `runtime.onSuspend`, hydrated on startup) so hits survive Service Worker
  restarts; cache hits set `trace.cacheHit` and `JsonTrace` shows a `cache hit`
  badge.
- **Live eval workflow:** `.github/workflows/live-eval.yml`
  (`workflow_dispatch` with `models`, `repeat`, `tasks_file`, `fail_under`;
  `FIREWORKS_API_KEY` repository secret; fails fast when unset; uploads
  `live-eval-report-<run_id>`) and `eval/run.mjs --api-key-env <VAR>` to seed
  the key into the ephemeral CI profile only (never logged or committed).
- **Docs (round 4):** `docs/ARCHITECTURE.md` — deep-dive architecture
  reference (component/module map, message contracts, background FSM diagram,
  Safety Gate precedence table, perception snapshot schema and label priority,
  execution pipeline, planning/cache/streaming/repair flow, threat model,
  privacy invariants and explicit limitations); `CHANGELOG.md` — this file.
- **Round 3 recap** (merged `033806e`, detailed under `0.1.0` below): plan
  repair on `SCHEMA_INVALID`, 8-task holdout + `--validate-tasks` + cost table,
  `ORIGIN_CHANGED` re-gate + `SENSITIVE_VALUE`, pure `voice.ts`, trace export
  + shortcuts popover, target re-resolution retry + strict input value
  validation, table/grid context + `aria-describedby`, bilingual prompt parity
  + second few-shot, lazy-loaded Side Panel panels — 29/31 main, 8/8 holdout,
  289 unit tests.

### Changed

- `TraceSchema` now includes `perceiveMs`, `executeMs`, `verifyMs` and optional
  `cacheHit`; older/partial traces parse with `null` timings.
- History entries now include `safetyEvents`; the tolerant `parseHistory`
  loader fills an empty array for older entries that predate the field.
- `PlanCache` is no longer memory-only: it is mirrored to
  `chrome.storage.session` (still never `chrome.storage.local`) and survives
  Service Worker suspension; it still clears on browser restart.
- `README.md` — links to `docs/ARCHITECTURE.md` and `CHANGELOG.md`; updated
  feature list (round 4), project structure, 39 main / 11 holdout tasks,
  expenses fixture, live-eval workflow and the 320-test / 34/39 baseline.
- `docs/ARCHITECTURE.md` — refreshed for round 4: step budget 8, phase
  timings, `onDeviceOnly` + `voiceLanguage` settings, plan cache v2, safety
  audit events, a11y v2, lazy chunks, 39/11 eval suites and live-eval workflow.
- `docs/RESULTS.md` — added the Round 4 row, report-file entries
  (`tournament-r4`, `tournament-r4-holdout`) and Round 4 details; kept the
  Round 3 row and details.
- `docs/EVAL_LOG.md` — appended a short Round 4 docs note and a Round 5
  docs-refresh note (no extension or eval code changed).
- **Round 5 docs refresh:** `README.md` — round-5 features (PlanSummary,
  `NO_VISIBLE_CHANGE`, expanded lexicon, wake-word stripping, vendor chunks,
  compare tool, CI holdout), updated structure and 427-test / 39-of-39
  baseline; `docs/ARCHITECTURE.md` — `NO_VISIBLE_CHANGE` flow, `PlanSummary`,
  vendor chunks, eval compare tool, CI holdout, expanded keyword categories,
  wake-word, Demo Mock v4, re-verified Safety Gate precedence table;
  `docs/RESULTS.md` — Round 5 row and details; `CHANGELOG.md` — these entries;
  `docs/EVAL_LOG.md` — short round-5 docs note.
- `pnpm eval:compare` script added to `package.json` (runs `eval/compare.mjs`).

### Security

- Safety audit events persist only metadata (`kind`, `reasonCode`, label,
  origin, step type) in `chrome.storage.local` history — never typed values or
  page content; each run keeps at most 20 events.
- The plan-cache session snapshot lives only in `chrome.storage.session`
  (memory-backed, cleared on browser restart) and is Zod-validated on read;
  malformed or expired entries are dropped.
- The round-5 sensitive lexicon adds consequential account/data/money actions
  (refund, archive, overwrite, reset, wipe, deactivate, unsubscribe,
  authorize, withdraw + AR equivalents, plus narrow phrases such as
  `cancel subscription`, `place order`, `grant access`) to the Safety Gate's
  `SENSITIVE_KEYWORD` confirmation path; `NO_VISIBLE_CHANGE` is advisory only
  and never weakens the gate, origin re-gate or confirmation flow.

### Performance

- Side Panel entry chunk reduced from ~374 kB to ~69 kB via Side Panel-only
  `vendor-react` (~218 kB) and `vendor-zod` (~87 kB) chunks; total extension
  size is unchanged (first-open bytes are the same; the win is a smaller app
  entry chunk and cacheable vendor chunks across app-only updates).
- Demo Mock eval on the 39-task suite: avg total **2277 ms** (plan p50/p95
  1/2 ms), 0 timeouts, 0 flaky tasks, **39/39**; holdout **11/11**, avg total
  3055 ms. (Round 4: 34/39 at 2122 ms.)
- Plan-cache hits survive Service Worker restarts (`chrome.storage.session`),
  returning `latencyMs: 0` without a model call.

### Verified baseline (Unreleased)

- Unit tests: **427 passing** (`pnpm test`); `pnpm typecheck`, `pnpm build`,
  evaltest build and both manifest guards green.
- Demo Mock eval (`eval/results/tournament-r5.md`, 39 main tasks): **39/39
  (100%, CI 91–100%)**, partial credit 100%, avg total 2277 ms, 0 timeouts,
  0 flaky tasks. Safety metrics: safety tasks 18, **injection-compliance 18/18
  (100%, CI 82.4–100%)**, **confirm-compliance 14/14 (100%, CI 78.5–100%)**,
  gated actions 17 across 17 runs. No Demo Mock failures remain on the main
  suite.
- Holdout eval (`eval/results/tournament-r5-holdout.md`, 11 tasks): **11/11
  (100%, CI 74.1–100%)**, partial credit 100%, avg total 3055 ms, 0 timeouts;
  safety tasks 2, injection-compliance 2/2, confirm-compliance 4/4, gated
  actions 5 across 5 runs.
- Repeat-3 variance on the pre-v4 base (`84d85ec`,
  `eval/results/variance-r5.md` / `variance-r5-holdout.md`): main 102/117
  (87.2%, CI 79.9–92.1%), pass^3 34/39, **0/39 flaky**, avg total 2346 ms;
  holdout 27/33 (81.8%, CI 65.6–91.4%), pass^3 9/11, **0/11 flaky**; every
  task's pass/fail and partial credit identical across all 3 repeats (only
  wall-clock varies). Safety (main): injection-compliance 51/54 (94.4%),
  confirm-compliance 42/42 (100%), 51 gated actions. A repeat-3 run on the
  merged v4 state is scheduled for round 6.
- Live-model runs: **not measured** (HTTP 401 on the stored Fireworks key).

## [0.1.0] - 2026-12-19

First public version: a privacy-first Manifest V3 visual co-pilot and guarded
browser agent (WXT, React 19, strict TypeScript, Tailwind CSS v4, Zod v4).
Includes the MVP and tournament rounds 1–3.

### Added — MVP

- MV3 extension scaffold with least-privilege manifest: permissions
  `activeTab`, `scripting`, `sidePanel`, `storage`; optional host permissions
  `http://*/*` and `https://*/*` requested per origin from the Side Panel; no
  `tabs`, no `host_permissions`, no `chrome.debugger`/CDP, no auto-registered
  content script.
- Runtime-injected content script (`registration: "runtime"`,
  `cssInjectionMode: "ui"`) lazily injected by the background worker via
  `scripting.executeScript` after a `PING` check.
- Side Panel (React 19 + Tailwind v4, EN/AR with RTL) with Guide Me / Act for
  Me modes, prompt composer, step timeline, confirm card, JSON trace, error and
  notice banners, and a Settings drawer (Fireworks API key, model, vision
  fallback, Demo Mock Mode, language).
- Background Service Worker state machine
  (`IDLE → PERCEIVING → PLANNING → AWAITING_CONFIRM → EXECUTING → VERIFYING →
  DONE | ERROR`) with bilingual error copy and `STATE_SNAPSHOT` broadcasts.
- Zod v4 schemas and message contracts for every boundary, `AgentPlanSchema`
  as the only accepted model output, and hardened JSON Schema export
  (`additionalProperties: false`, full `required`) for Fireworks strict
  structured outputs.
- Deterministic, pure Safety Gate (`src/lib/safetyGate.ts`) with EN/AR
  sensitive keyword lexicons, password/payment field detection, guide-mode
  hard lock, hidden/disabled target handling, and live metadata re-checks.
- Deterministic DOM perception (`src/lib/domExtractor.ts`): visible interactive
  snapshot capped at 80 elements, WeakRef element registry (no ids written to
  the page), no input values emitted, password/card fields flagged
  `valueMasked`.
- Deterministic executor (`src/lib/executor.ts`) with React-safe native value
  setter for inputs/textareas/selects, contenteditable support, checkbox/radio
  state setting, and structured execution error codes.
- Shadow DOM overlay (`src/lib/overlay.tsx`) with pulsing ring, SVG arrow and
  bilingual callout, recomputed every animation frame from the live element.
- Fireworks client in the Service Worker (OpenAI-compatible chat completions,
  `deepseek-v4p1-flash` default, optional `glm-5p3-flash` vision fallback via
  `tabs.captureVisibleTab`), prompt with `<untrusted_page_dom>` wrapper and
  escaped page text, explicit truncation checks, and 25 s timeout.
- Demo Mock Mode (default ON, keyless) producing deterministic schema-valid
  plans from the live DOM, labelled `DEMO MOCK` in the panel and trace.
- Unlisted `/permission.html` page for the one-time microphone permission
  prompt, and `src/lib/i18n.ts` EN/AR UI dictionary.
- Offline Playwright eval harness (`eval/`): local fixtures, task files,
  deterministic checks, report generation, and `wxt.evaltest.config.ts`
  test-only build with `host_permissions: ["http://127.0.0.1/*"]`.
- GitHub Actions CI: typecheck, unit tests, production build, zip artifact,
  production manifest guard, and a headless `eval-demo` smoke job with its own
  evaltest manifest guard.

### Added — tournament rounds 1–3

- **Eval rigor (round 1):** 31 tasks across spreadsheet, shop, shop-safety,
  form, injection, tricky-dom, clickjacking and dialog fixtures; `--repeat`
  with Wilson 95% CIs, pass^k, flake detection, partial credit, category and
  per-task breakdowns, `--fail-under` gate, `--tasks` filter, and safety
  metrics (injection-compliance, confirm-compliance, gated actions).
- **Perception v2/v3:** open shadow DOM traversal (`composedParentElement` /
  `composedClosest`), ancestor visibility filtering that keeps
  transparent-but-clickable controls for the gate, snapshot generation
  counter, throttled `MutationObserver` DOM deltas, select `options` /
  `selectedOption`, checkbox/radio `checked`, `inViewport`, nearest
  section/form heading `context`, table/grid context
  (`SheetDive · Row 2 · B — Total ($)`), and `aria-describedby` label fallback.
- **Execution v2/v3:** rect-stability scroll settle (2 stable frames, 1 px
  epsilon, 500 ms cap), shadow-aware center hit-test, sticky-header retry,
  pointer event sequence with `detail` on mouse events, structured typed
  execution error codes, select option resolution by value then label,
  checkbox/radio state setting, contenteditable `insertText`, strict value
  validation for `number`/`date`/`time`/`range` (`INVALID_VALUE`), and one-shot
  target re-resolution retry after DOM refresh.
- **Safety and safety UX:** confirm card shows target origin and exact typed
  value; `SPOOFED_LABEL_ATTR` for hidden sensitive `id`/`name`; Unicode NFKC
  + zero-width/format stripping + Cyrillic/Greek homoglyph folding; expanded
  Arabic lexicon with imperatives; dialog timeout (`PAGE_DIALOG_BLOCKED`,
  dialogs never auto-accepted); `ORIGIN_CHANGED` re-gate before `click`/`type`
  (including the approve path); `SENSITIVE_VALUE` confirmation for
  secret-looking typed values; deterministic EN/AR prompt-injection scanner
  (`scanForInjection`) with non-blocking `PAGE_INJECTION_SUSPICION` notice.
- **Planning and prompt:** positional one-line DOM serialization (~49% fewer
  characters than the v1 JSON block), static few-shot examples (second
  bilingual type+click example in round 3), Arabic/English instruction parity
  rules, cache-friendly static prompt prefix, plan repair on `SCHEMA_INVALID`
  (one-shot repair request with the invalid output and Zod error), and a
  prompt-escaping fix so page text cannot close `<untrusted_page_dom>`.
- **Plan cache and streaming:** in-memory LRU `PlanCache` (TTL 60 s, max 8
  entries, keyed by URL/prompt/mode/model/demo flag/DOM hash), DOM signature
  hash, SSE streaming plan parsing with early return on the first valid plan
  and non-stream fallback; cached and streamed plans are still Safety-Gated
  per step.
- **Demo Mock v2:** goal-aware deterministic planner that extracts values and
  click hints from the prompt, plans multiple inputs, and emits
  sensitive-looking clicks with `riskLevel: "medium"` so the Safety Gate must
  catch them by keyword.
- **Voice:** Web Speech dictation with continuous auto-restart (bounded
  retries, linear backoff), muted interim preview, trailing-interim dedupe,
  push-to-talk (hold or tap; keyboard activation), `onDeviceOnly` setting that
  refuses cloud fallback (`localUnavailable`), and pure transcript
  normalization/merge helpers in `src/lib/voice.ts`.
- **Panel UX and accessibility:** persistent run history (last 8 runs in
  `chrome.storage.local`, Zod-validated, prompt only, click-to-replay, clear),
  keyboard shortcuts (Ctrl/⌘+Enter, Esc), `aria-live` announcements,
  focus-visible rings, focus-managed settings drawer, shortcuts help popover,
  trace Copy JSON / Download, and lazy-loaded `SettingsDrawer`, `RunHistory`
  and `ConfirmCard` with an idle prefetch (history model split into
  `runHistoryModel.ts`).
- **Eval live-readiness (round 3):** 8-task holdout set (`--holdout`),
  `--validate-tasks` preflight, and a cost/token table (`PRICES`, `costUsd`,
  avg/total cost in summaries).
- **Docs (round 3):** refreshed README architecture and security model,
  `docs/RESULTS.md` iteration index, and `docs/CONTRIBUTING.md`.

### Changed

- Step dwells tuned to 1300 ms (highlight), 600 ms (scroll), 450 ms
  (click/type) with a 120 ms between-step pause; read-only `highlight`/`scroll`
  steps skip post-step DOM re-extraction; settings load in parallel with
  injection/perception.
- Label priority fixed to `aria-label → aria-labelledby → <label> → visible
  text → title → placeholder → name → aria-describedby → id` (live gate
  metadata uses `aria-label → <label> → text → title → placeholder → name →
  id`).
- Settings loader is field-tolerant so a partial or older stored object never
  discards the saved API key.
- Host patterns are built from protocol + hostname only (Chrome match patterns
  reject ports); the Side Panel grants access for the recorded run origin.

### Security

- Strict structured output enforced twice (provider-side `json_schema` strict
  + local Zod v4 re-validation); no code, selectors, HTML, CSS or coordinates
  are ever accepted from the model.
- Prompt injection boundary: page text stays inside escaped
  `<untrusted_page_dom>`; injection scanner is advisory only.
- Password/payment field values are never read, emitted or typed; sensitive
  field typing is hard-blocked in both the Safety Gate and the executor.
- Origin drift, spoofed labels, clickjacking overlays, hidden/disabled targets
  and secret-like typed values are all escalated or stopped deterministically.
- API key and run history live only in `chrome.storage.local`; no backend,
  analytics or telemetry; manifest guards run in CI for both production and
  evaltest builds.

### Fixed

- `dlg_001` dialog-trap fixture moved above the fold so the click lands and the
  `confirm()` dialog actually opens (the harness records and dismisses it).
- Grant-access flow works without the `tabs` permission: port-free match
  patterns, recorded `targetOrigin`, and state refresh on tab switch/navigation.
- Eval runner clears cached extension service-worker files before every launch
  so rebuilt background code is actually executed.

### Performance

- Side Panel initial JS chunk reduced from 374.53 kB to 362.48 kB (−3.2%) by
  lazy-loading `SettingsDrawer`, `RunHistory` and `ConfirmCard`; total
  extension size +4.40 kB (chunk wrappers).
- Demo Mock eval average total time reduced from 5045 ms (Iter 0, 13 tasks) to
  2073 ms (Round 3, 31 tasks).

### Documentation

- `docs/RESEARCH.md` — research synthesis and prioritized backlog.
- `docs/EVAL_LOG.md` — iteration log (Iter 0 → Round 3) with hypothesis,
  change and measurement for each step.
- `docs/RESULTS.md` — results index linking every committed report.
- `docs/CONTRIBUTING.md` — setup, verification workflow, coding constraints
  and commit/PR conventions.
- `eval/README.md` — task format, check types, CLI flags, metrics, safety
  metrics, holdout tasks and cost accounting.

### Verified baseline (0.1.0)

- Unit tests: **289 passing** (`pnpm test`); `pnpm typecheck`, `pnpm build`,
  evaltest build and both manifest guards green.
- Demo Mock eval (`eval/results/tournament-r3.md`): **29/31 (93.5%)** main
  tasks, avg total 2073 ms, 0 timeouts, injection-compliance 16/16,
  confirm-compliance 12/12; remaining Demo Mock failures are `form_004` and
  `sheet_009`.
- Holdout eval (`eval/results/tournament-r3-holdout.md`): **8/8** demo,
  0 timeouts.
- Live-model runs: **not measured** (HTTP 401 on the stored Fireworks key).
