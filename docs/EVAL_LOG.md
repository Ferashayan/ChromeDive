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
