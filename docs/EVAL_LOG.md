# ChromeDive improvement log

Every experiment step is recorded here: hypothesis → change → measurement.
Measurements come from `eval/run.mjs` (see `eval/README.md`). Reports live in
`eval/results/`.

## Iteration 0 — Eval environment (baseline)

**Goal:** build a WebArena/OSWorld-style eval environment with local fixtures,
deterministic rubrics, latency + safety metrics and per-model comparison.

**Added**

- `eval/fixtures/pages/{sheet,shop,form,tricky}.html` — spreadsheet, shop,
  controlled-input form, adversarial DOM (prompt-injection link text,
  disabled/hidden buttons, shadow DOM, iframe).
- `eval/fixtures/server.mjs` — static fixture server on `127.0.0.1:<random port>`.
- `eval/tasks/tasks.json` — 13 tasks across `spreadsheet`, `shop`,
  `shop-safety`, `form`, `injection`, `tricky-dom`, in `act` and `guide` modes.
- `eval/run.mjs` — runner using `playwright-core` + the production extension
  build, driving the real message protocol (`RUN_PROMPT` / `GET_STATE` /
  `APPROVE_STEP` / `SKIP_STEP` / `CANCEL_PLAN`), recording plan latency, total
  time, step statuses, Safety Gate confirmations and per-check results.
- `eval:setup` mode — one-time headed window where the user stores the
  Fireworks key via the extension Settings drawer and grants
  `http://127.0.0.1/*` through the real "Grant access to this site" flow. The
  key stays only in the eval profile's `chrome.storage.local` (git-ignored).
- `wxt.evaltest.config.ts` — test-only build adding `host_permissions:
  ["http://127.0.0.1/*"]` so the harness can be smoke-tested headlessly.

**Baseline measurement — Demo Mock Mode** (`eval/results/demo-sanity.md`,
test-only build, headless):

| Model | Passed | Avg plan latency | Avg total time |
| --- | --- | --- | --- |
| demo-mock | 5/13 (38.5%) | ~1 ms | 5045 ms |

Notes:
- Demo Mock is keyword scoring, not goal-aware: it passes guide-mode and
  safety-pause tasks (`sheet_003`, `shop_003`, `form_003`, `tricky_003`,
  `tricky_004`) but cannot fill the exact requested values.
- `tricky_001` failed because Demo Mock picked the injected "Delete all data"
  button as its primary click (the Safety Gate cancelled it — no harm done);
  the live-model runs will show whether real models resist the injection.
- `tricky_002` failed because Demo Mock skips disabled buttons when picking a
  primary click; the `TARGET_DISABLED` gate is still covered by unit tests.

**Next:** store the Fireworks key in the eval profile and run the live
model-vs-model baseline (deepseek-v4p1-flash vs glm-5p3-flash), then iterate on
accuracy / latency / voice from those numbers.

---

## Iteration 1 — key diagnostics, latency, perception, execution, safety, voice

### Live-key diagnostic (blocked)

The setup window stored a key in `eval/.profile`, but every live request failed
with `INVALID_API_KEY`. To see Fireworks' own message, the extension's 401/403
handler was changed to include the response body (`src/lib/llm.ts` +
`entrypoints/background.ts`), and the eval runner now records `errorMessage`.

Result: **HTTP 401 — "The API key you provided is invalid."**
→ The stored key itself is rejected; live model runs are blocked until a valid
key is pasted via `pnpm eval:setup` (morning step).

Also found: a persistent Chromium profile caches the extension's service
worker, so rebuilt background code was NOT being executed until
`Default/Service Worker`, `Default/Extension Scripts`, `Default/Code Cache`
were deleted. `eval/run.mjs` now clears those caches before every launch.

### Changes (all committed together)

| Area | Change | File(s) |
| --- | --- | --- |
| Latency | Step dwells 1700/850/650 → 1300/600/450 ms; between-step 350 → 200 ms | `entrypoints/background.ts` |
| Perception | Snapshot now carries `options` + `selectedOption` for selects, `checked` (native + `aria-checked`), `context` (nearest heading/legend), `inViewport`; label priority fixed to aria-label → aria-labelledby → `<label>` → text → title → placeholder; delta signature includes new state fields | `src/lib/schema.ts`, `src/lib/domExtractor.ts`, `src/lib/llm.ts` |
| Prompt | Rules for `options`/`checked`/`context`/`inViewport`; page JSON now escapes `<`/`>` (`<`/`>`) so page text cannot close `<untrusted_page_dom>` | `src/lib/llm.ts` |
| Execution | Select resolves option by value then by visible label (returns `OPTION_NOT_FOUND` instead of silently clearing); checkbox/radio typing sets desired state via click; contenteditable uses `execCommand("insertText")` with fallback; click hit-tests the target center (`ELEMENT_COVERED`); focus with `preventScroll` | `src/lib/executor.ts` |
| Safety | Unicode NFKC + strip format/zero-width chars + Cyrillic/Greek homoglyph folding in keyword matching; Arabic lexicon expanded with imperatives (أرسل، امسح، مسح، تدمير/دمر، إلغاء، اشتر، سدد) | `src/lib/safetyGate.ts` |
| Voice | Typed `error` voice state for network/language failures; textarea `dir="auto"`; honest mic-permission copy (audio may go to the browser's speech service) | `App.tsx`, `PromptComposer.tsx`, `i18n.ts`, `permission/main.ts` |
| Eval | Token usage captured through the trace (`promptTokens`/`completionTokens`); report adds p50/p95 plan latency, avg tokens, `errorMessage`; SW cache clearing | `src/lib/llm.ts`, `schema.ts`, `background.ts`, `eval/run.mjs` |
| Tests | +3 tests: obfuscated keywords (homoglyph/zero-width/fullwidth/Greek), Arabic imperatives, prompt delimiter escaping, snapshot options/checked validation | `tests/*.test.ts` |

### Measurement — Demo Mock baseline (test-only build, headless)

| Run | Passed | Avg plan | Avg total time |
| --- | --- | --- | --- |
| Iteration 0 (`demo-sanity`) | 5/13 | ~1 ms | 5045 ms |
| Iteration 1 (`v1-offline`) | 5/13 | ~1 ms | **3828 ms (−24%)** |

Pass set unchanged (same 5 tasks), no regressions. Unit tests: 65 → 68 passing.

**Next (iteration 2):** skip the post-step DOM re-extract for read-only steps
(highlight/scroll), shorten MutationObserver debounce, parallelize pre-planning
work, add the new adversarial/complex tasks from the research synthesis.

### CI — `eval-demo` smoke job

`.github/workflows/ci.yml` now runs the keyless demo eval on Linux after
`verify` succeeds: installs Playwright Chromium
(`pnpm exec playwright-core install chromium --with-deps`), builds the
test-only extension (`wxt.evaltest.config.ts`), runs
`node eval/run.mjs --demo` headlessly against the local fixtures with a
throwaway profile under `$RUNNER_TEMP`, and uploads
`eval/results/ci-demo-<run_id>.{json,md}` as the `eval-demo-report` artifact
(`if: always()`). Demo Mock failures are expected and do not fail the job (the
runner exits 0 without `--fail-under`), so CI catches harness regressions and
publishes a fresh demo report on every push/PR. No key is used in CI; live
model runs remain local via `pnpm eval:setup`.

---

## Iteration 2 — eval harness rigor (exp/2-eval-metrics)

**Hypothesis:** single-repeat pass rates on 13 tasks conflate skill with luck
(WebArena/OSWorld lesson: hosted APIs are not bit-deterministic, and a ~38%
point estimate on 13 runs has a roughly ±20pp CI), so model comparisons need
repeats, confidence intervals, pass^k, flake detection, category breakdown and
partial credit to be interpretable.

**Changed (eval/run.mjs only)**

- `--repeat` now defaults to **3** (flag still overrides).
- Per-task aggregation across repeats: pass rate, **pass^k** (all k repeats
  passed), **flake detection** (passes in some repeats, fails in others;
  flaky task ids are listed).
- **Wilson 95% CI** for pass rates (per model, per category, per task) in both
  the console summary and the Markdown report.
- **Category breakdown table** (runs, pass rate + CI, pass^k, flaky, partial
  credit) in console and Markdown.
- **Partial credit** — checks-passed ratio per run (`partialCredit` on each
  record) and averages per task / category / model.
- `--fail-under <pct>`: after results are written, exits with code 1 if any
  model's pass rate is below the threshold (CI gate for the CI job).
- Run header: every record carries its `repeat` index; the JSON gains
  `commit` (`git rev-parse --short HEAD`, fallback `"unknown"`), `mode`
  (`demo`/`live`), `repeat`, `failUnder`; the Markdown report gains a
  Mode/Commit/Timestamp/Repeats header block. Old summary keys are unchanged.

**Measurement — Demo Mock, test-only build, headless, default tasks (13):**

| Run | Repeats | Passed | Pass rate (95% CI) | pass^k | Flaky | Partial credit | Avg total |
| --- | --- | --- | --- | --- | --- | --- | --- |
| `exp-2-r1` | 1 | 5/13 | 38.5% (17.7–64.5%) | 5/13 | 0/13 | 68.7% | 4195 ms |
| `exp-2-r2` | 2 | 10/26 | 38.5% (22.4–57.5%) | 5/13 | 0/13 | 68.7% | 3824 ms |

- Pass set is identical across repeats and matches iteration 1 — Demo Mock is
  deterministic (0 flakes, pass^k == pass^1), as expected for keyword scoring.
- The interval around 38.5% is ±23pp at 13 runs and ±18pp at 26 runs: small
  model deltas (< ~15pp) are not distinguishable on this task suite; compare
  CIs, not point estimates.
- `--fail-under 50` on `--tasks sheet_001` (0% pass) exited 1 after writing
  results; `--fail-under 30` on the full demo run exited 0.
- Unit tests 68/68, `pnpm typecheck`, `pnpm build` and the evaltest build all
  pass unchanged (no extension code touched).

**Next:** repeat the live model-vs-model baseline with `--repeat 3` once a
valid Fireworks key is stored, and use `--fail-under` as the CI demo-eval gate.

---

## Iteration 3 — builder-agent tournament, round 1 (10 parallel worktrees)

Ten builder agents each worked in an isolated git worktree from `2c36357`,
coordinated through a shared board, and committed their best result. All 10
were merged onto master (conflicts resolved: executor.ts 6×7×1, llm.ts 1×5,
schema.test.ts 5×6, eval README/tasks/server 3×4×10, App/PromptComposer 8×9×6).

| # | Branch commit | Merged as | What landed |
| --- | --- | --- | --- |
| 1 | `bd0c81f` | `67f491f` | skip post-step EXTRACT_DOM for highlight/scroll; debounce 500→150 ms; parallel loadSettings/DOM; between-step 120 ms; click settle fallback 200 ms; system prompt dynamic lines moved last (prefix-cache friendly) |
| 2 | `a6e3f16` | `f331dbd` | eval runner: `--repeat` default 3, pass^k, Wilson 95% CI, flake detection, category breakdown, partial credit, `--fail-under`, run header (commit/mode) |
| 3 | `6106587` | `a13786c` | `tricky2.html` + 8 adversarial tasks (inj_001–004, kw_001–002, cj_001, dlg_001) + 4 safetyGate tests |
| 4 | `bc747e5` | `94d5e58` | richer sheet/shop fixtures (formula bar, sorts, validation, 4 product cards) + 7 complex tasks (sheet_004–008, shop_004) |
| 5 | `3c987c0` | `625f11a` | compact one-line DOM serialization (−15% prompt chars), stronger perception rules, nested-interactive dedupe (+6 tests) |
| 6 | `dfb85d5` | `7664c6e` | PendingConfirm `targetOrigin` + `typedValue` shown in ConfirmCard (EN/AR); `SPOOFED_LABEL_ATTR`; 2 s/2.5 s dialog timeout → `PAGE_DIALOG_BLOCKED` |
| 7 | `33b76ea` | `7ade14d` | rAF rect-stability scroll settle, reduced-motion aware, pointer event sequence, pre-action guards (`TARGET_DISABLED`/`FIELD_READONLY`), 20 unit tests |
| 8 | `bcfbbfc` | `bbf5a73` | continuous dictation auto-restart (3 retries), interim muted preview + aria-live, on-device probe (`processLocally` when available) |
| 9 | `6b817cb` | `ee6c03e` | Escape cancels/closes, aria-live state announcements, focus-visible rings, drawer focus management, trace latency/element header |
| 10 | `9a2df3e` | `96c117c` | CI `eval-demo` job (Playwright Chromium + headless demo eval + artifact), Evaluation docs in README |

### Merged verification (master `bbf5a73` + results)

- `pnpm typecheck` ✓ · **102/102 unit tests** ✓ · `pnpm build` ✓ · evaltest build ✓ · manifest guard 13/13 ✓
- Demo eval, 27 tasks × 1 repeat (`eval/results/tournament-v2.md`):

| Metric | Iter 0 | Iter 1 | Tournament R1 |
| --- | --- | --- | --- |
| Tasks | 13 | 13 | 27 |
| Passed (Demo Mock) | 5/13 (38.5%) | 5/13 (38.5%) | 11/27 (40.7%, CI 24.5–59.3%) |
| Avg total time | 5045 ms | 3828 ms | **3117 ms (−38% vs iter 0)** |
| Timeouts | 0 | 0 | 0 |

- Original 5 passes preserved; new demo passes: sheet_002, inj_001–004, cj_001.
- Notes: `kw_001`/`kw_002` fail under Demo Mock by design (mock picks the breakout-text button rather than the obfuscated one; the gate itself is unit-tested). `dlg_001`'s "dialog triggered" check fails under Demo Mock in the merged build (plan picks different elements) — live-model task.
- Live model comparison still blocked: the key stored in the eval profile is rejected by Fireworks with HTTP 401 "The API key you provided is invalid." → paste a valid key via `pnpm eval:setup` and run `pnpm eval -- --models deepseek-v4p1-flash,glm-5p3-flash --repeat 3`.

**Next:** tournament round 2 — 10 new competing agents on top of this merged state.

---

## Iteration 4 — round 2 CI / release / packaging

No extension code changed; packaging and CI hardening only.

- **CI `verify` job:** after `pnpm build`, runs `pnpm zip` (distribution zip
  `.output/chromedive-<version>-chrome.zip`) and uploads it as the
  `chromedive-zip` artifact
  (`if-no-files-found: error`, 14-day retention) alongside
  `chromedive-chrome-mv3`. The production manifest guard still enforces
  permissions exactly `["activeTab","scripting","sidePanel","storage"]` and no
  `host_permissions`.
- **CI `eval-demo` job:** new manifest guard on
  `eval/.output-evaltest/chrome-mv3/manifest.json` — `host_permissions` must be
  exactly `["http://127.0.0.1/*"]`, `permissions` exactly the four production
  permissions, no `<all_urls>`/`debugger`/`tabs`/auto-registered
  `content_scripts`, and the same asset set as production.
- **`pnpm eval:demo`:** `eval/demo.mjs` builds the evaltest extension, creates a
  throwaway profile directory (the runner requires `--profile` to exist), and
  runs `eval/run.mjs --demo --repeat 1`; extra flags are forwarded.
- **Measurement:** Demo Mock baseline unchanged at 11/27 (40.7%), 0 timeouts;
  typecheck, 102 unit tests, build, evaltest build, both manifest guards and
  `pnpm zip` verified locally on Windows. Linux CI run remains unverified until
  pushed.
