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

### Added

- `docs/ARCHITECTURE.md` — deep-dive architecture reference: component/module
  map, message contracts, background FSM diagram, Safety Gate precedence
  table, perception snapshot schema and label priority, execution pipeline,
  planning/cache/streaming/repair flow, threat model, privacy invariants and
  explicit limitations.
- `CHANGELOG.md` — this file.

### Changed

- `README.md` — links to `docs/ARCHITECTURE.md` and `CHANGELOG.md` from the
  docs list and project structure; unit-test count updated to 289.
- `docs/RESULTS.md` — added the Round 3 row, report-file entries
  (`tournament-r3`, `tournament-r3-holdout`) and Round 3 details.
- `docs/EVAL_LOG.md` — appended a short Round 4 docs note (no extension or
  eval code changed).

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
