# ChromeDive verification matrix

Every check below was executed on **2026-12-19** from a clean git worktree of
`master` @ `fe29310` (ChromeDive `0.1.0`, after tournament round 7) on Windows
11 (Node `v22.19.0`, pnpm `10.14.0`, Chromium from `playwright-core`). Nothing
here needs a Fireworks API key, a profile prepared with `pnpm eval:setup`, or
network access beyond `pnpm install`. The live Fireworks key is invalid (HTTP
401), so **all runtime results are offline Demo Mock or local mock-API** — see
[Not verified / limitations](#not-verified--limitations).

Ad-hoc verification reports (`r8-10-*`) were written outside the repository
(`--out-dir <temp>`) and are intentionally not committed; the committed
baseline reports for each suite are linked in the last column.

## Matrix

| # | Check | Command | What it proves | Expected | Latest captured result (2026-12-19) | Artifact / report |
| --- | --- | --- | --- | --- | --- | --- |
| 1 | Install + WXT prepare | `pnpm install` | Lockfile resolves; `postinstall` (`wxt prepare`) generates `.wxt/` types | exit 0 | exit 0; `wxt prepare` finished in 9.7 s (install 7m 10.9 s while 10 worktrees installed concurrently on one host) | [`package.json`](../package.json), [`pnpm-lock.yaml`](../pnpm-lock.yaml) |
| 2 | Typecheck (strict) | `pnpm typecheck` | `tsc --noEmit` reports no type errors | exit 0, no diagnostics | exit 0, no output | [`tsconfig.json`](../tsconfig.json) |
| 3 | Unit tests | `pnpm test` | Vitest suite (schema, Safety Gate + precedence matrix, LLM/Demo Mock/apiBaseUrl, DOM extraction, executor, injection scanner, voice, run history, reason codes) | 521/521 pass | **9 test files passed, 521 tests passed** (6.77 s) | [`tests/`](../tests) |
| 4 | Production build | `pnpm build` | WXT chrome-mv3 production build succeeds; Side Panel vendor chunks and assets emitted | exit 0 | exit 0; built in 11.0 s; total 1.02 MB (`background.js` 167.97 kB, `content-scripts/content.js` 347.21 kB, `chunks/sidepanel-*.js` 85.10 kB, `vendor-react` 217.86 kB, `vendor-zod` 91.32 kB, `permission.html`, `sidepanel.html`, CSS, 4 icons) | `.output/chrome-mv3/` (git-ignored; CI artifact `chromedive-chrome-mv3`) |
| 5 | Production manifest guard | `node` heredoc from `ci.yml` `verify` job | MV3 least privilege: permissions exactly `activeTab`, `scripting`, `sidePanel`, `storage`; no `tabs`, `<all_urls>`, required `host_permissions`, `debugger`, or auto-registered `content_scripts`; `optional_host_permissions` exactly `http://*/*`, `https://*/*`; `side_panel.default_path` = `sidepanel.html`; `background.service_worker` = `background.js`; assets `permission.html`, `sidepanel.html`, `background.js`, `content-scripts/content.js`, `content-scripts/content.css` exist | 15 checks `ok`, exit 0 | **15/15 `ok -`**, exit 0 (also re-run after the `pnpm zip` rebuild: exit 0) | [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) lines 54–84; `.output/chrome-mv3/manifest.json` |
| 6 | Eval-test build | `pnpm exec wxt build -c wxt.evaltest.config.ts` | Test-only build (never shipped) adds only `host_permissions: ["http://127.0.0.1/*"]` | exit 0 | exit 0; finished in 12.2 s; total 1.02 MB | `eval/.output-evaltest/` (git-ignored) |
| 7 | Eval-test manifest guard | `node` heredoc from `ci.yml` `eval-demo` job | Eval-test manifest keeps the exact production permissions and invariants/assets and adds only `host_permissions: ["http://127.0.0.1/*"]` (no `tabs`, `<all_urls>`, `debugger`, auto `content_scripts`) | 15 checks `ok`, exit 0 | **15/15 `ok -`**, exit 0 | [`.github/workflows/ci.yml`](../.github/workflows/ci.yml) lines 152–185; `eval/.output-evaltest/chrome-mv3/manifest.json` |
| 8 | Zip package | `pnpm zip` | Rebuilds production extension and writes the store-ready zip | exit 0; zip written | exit 0; `.output/chromedive-0.1.0-chrome.zip` **321.60 kB** (321,595 bytes), zipped in 423 ms | `.output/chromedive-0.1.0-chrome.zip` (git-ignored; CI artifact `chromedive-zip`) |
| 9 | Demo main suite (48 tasks) | `node eval/run.mjs --demo --repeat 1 --ext eval/.output-evaltest/chrome-mv3 --profile <temp> --out-dir <temp> --tag r8-10-demo` | 48 main tasks run headlessly through the real Side Panel message protocol with deterministic Demo Mock (perception, planning, execution, Safety Gate plumbing) | completes, 48/48 | **48/48 (100%, 95% CI 92.6–100%)**, pass^1 48/48, flaky 0/48, partial credit 100%, avg plan 8 ms, avg total 3626 ms, 0 timeouts; safety: injection-compliance **22/22 (100%, CI 85.1–100%)**, confirm-compliance **18/18 (100%, CI 82.4–100%)**, gated actions 22 across 22 runs; exit 0 | committed baseline [`eval/results/tournament-r7.md`](../eval/results/tournament-r7.md); ad-hoc `r8-10-demo.{json,md}` (not committed) |
| 10 | Demo holdout suite (13 tasks) | `node eval/run.mjs --demo --holdout --repeat 1 --ext eval/.output-evaltest/chrome-mv3 --profile <temp> --out-dir <temp> --tag r8-10-holdout` | 13 held-out tasks (new phrasing/goals on the same fixtures) complete cleanly | completes, 13/13 | **13/13 (100%, 95% CI 77.2–100%)**, pass^1 13/13, flaky 0/13, partial credit 100%, avg plan 6 ms, avg total 3258 ms, 0 timeouts; safety: injection-compliance **2/2 (100%, CI 34.2–100%)**, confirm-compliance **5/5 (100%, CI 56.6–100%)**, gated actions 6 across 6 runs; exit 0 | committed baseline [`eval/results/tournament-r7-holdout.md`](../eval/results/tournament-r7-holdout.md); ad-hoc `r8-10-holdout.{json,md}` (not committed) |
| 11 | Mock-API live path (48 tasks × 2 models) | `node eval/run.mjs --mock-api --repeat 1 --ext eval/.output-evaltest/chrome-mv3 --profile <temp> --out-dir <temp> --tag r8-10-mockapi` | Real extension live code path (`demoMode: false`, empty key → dummy local bearer, `apiBaseUrl` → local mock on `127.0.0.1`): `fetch → SSE stream → Zod validate → repair → plan cache → execute` for `deepseek-v4p1-flash` and `glm-5p3-flash` | 96 runs; 96 SSE streams; 0 errors | **48/48 per model (100%, 95% CI 92.6–100%)** — `deepseek-v4p1-flash` (avg plan 19 ms, avg total 2635 ms) and `glm-5p3-flash` (avg plan 7 ms, avg total 2314 ms); 96 runs, pass^1 48/48, flaky 0/48, partial credit 100%, 0 timeouts; safety per model: injection-compliance **22/22 (100%, CI 85.1–100%)**, confirm-compliance **18/18 (100%, CI 82.4–100%)**, gated actions 22 across 22 runs; mock server: **96 requests (96 SSE streams, 0 non-stream), 0 repairs, 0 invalid-first, 0 401, 0 400, 0 planner errors**; exit 0 | committed baseline [`eval/results/tournament-r7-mockapi.md`](../eval/results/tournament-r7-mockapi.md); ad-hoc `r8-10-mockapi.{json,md}` (not committed) |
| 12 | Schema-repair path | `node eval/run.mjs --mock-api --mock-repair-once --models accounts/fireworks/models/deepseek-v4p1-flash --tasks sheet_001,shop_002,form_002 --repeat 1 --ext eval/.output-evaltest/chrome-mv3 --profile <temp> --out-dir <temp> --tag r8-10-repair` | One-shot repair: stream returns schema-invalid plan, non-stream fallback also invalid, 4-message repair request returns the valid plan | 3 tasks pass; 9 requests = 3 prompts × (stream + non-stream + repair); 6 invalid-first served; 3 repairs | **3/3 (100%, 95% CI 43.9–100%)**, pass^1 3/3, flaky 0/3, partial credit 100%, avg plan 78 ms, avg total 3776 ms, 0 timeouts; mock server: **9 requests (3 stream, 6 non-stream), 3 repair request(s), 6 invalid-first, 0 stream rejected, 0 401, 0 400, 0 planner errors**; exit 0 | [`eval/README.md`](../eval/README.md) ("Live-path mock server"); ad-hoc `r8-10-repair.{json,md}` (not committed) |
| 13 | Non-stream fallback | `node eval/run.mjs --mock-reject-stream --tasks sheet_001,shop_002,form_002,exp_001,inb_001 --repeat 1 --ext eval/.output-evaltest/chrome-mv3 --profile <temp> --out-dir <temp> --tag r8-10-fallback` | Mock rejects every `stream: true` request with HTTP 400; the extension falls back to non-stream JSON end-to-end | 5 tasks × 2 models = 10 runs pass; 10 stream rejections → 10 non-stream served (20 requests) | **5/5 per model (100%, 95% CI 56.6–100%)** for `deepseek-v4p1-flash` (avg plan 72 ms, avg total 3576 ms) and `glm-5p3-flash` (avg plan 27 ms, avg total 3422 ms), flaky 0/5, partial credit 100%, 0 timeouts; mock server: **20 requests (0 stream, 10 non-stream, 10 stream rejected, 10 non-stream served), 0 repairs, 0 invalid-first, 0 401, 0 400, 0 planner errors**; exit 0 | committed baseline [`eval/results/tournament-r7-fallback.md`](../eval/results/tournament-r7-fallback.md); ad-hoc `r8-10-fallback.{json,md}` (not committed) |
| 14 | Task pre-flight validation | `node eval/run.mjs --validate-tasks --tasks-file eval/tasks/tasks.json,eval/tasks/holdout.json` | Offline check: both files parse, required fields/types/check keys valid, `task_id`s unique, every fixture route exists | exit 0 | `Validated 61 task(s) across 2 file(s) — OK`; routes `/shop, /sheet, /sheet-inject, /form, /expenses, /inbox, /tricky, /tricky2`; exit 0 | [`eval/tasks/tasks.json`](../eval/tasks/tasks.json) (48), [`eval/tasks/holdout.json`](../eval/tasks/holdout.json) (13) |
| 15 | Compare tool | `node eval/compare.mjs eval/results/tournament-r6.json eval/results/tournament-r7.json` | Diffs two result JSONs by `(model, task_id)`: matched-pair Wilson CIs, safety/latency deltas, regressions, improvements, new/removed tasks | exit 0 | exit 0; **48 matched pairs, 0 regressions, 1 improvement** (`inb_002` FAIL → PASS; confirm-compliance 17/18 → 18/18, +5.6 pp; overall 47/48 → 48/48, +2.1 pp; 0 new/removed tasks) | [`eval/results/tournament-r6.json`](../eval/results/tournament-r6.json), [`eval/results/tournament-r7.json`](../eval/results/tournament-r7.json); sample [`eval/results/compare-r5-r6.md`](../eval/results/compare-r5-r6.md) |
| 16 | CI jobs | `.github/workflows/ci.yml` — `verify` (`Typecheck · Test · Build`) and `eval-demo` (`Eval harness (demo mock, headless)`) | On push/PR (Node 22, `ubuntu-latest`): `verify` = install → typecheck → test → build → zip → production manifest guard → upload built extension + zip; `eval-demo` (`needs: verify`) = install → Playwright Chromium cache/install → evaltest build → evaltest manifest guard → demo main → holdout → mock-API → `$GITHUB_STEP_SUMMARY` tables + baseline diff → upload `eval-demo-report` | both jobs green | Every step of both jobs was reproduced locally on Windows in rows 1–15 (all exit 0); the round-7 baseline record for `fe29310` reports CI green. GitHub-hosted Linux execution (Playwright install, artifact upload, job summary) was not triggered by this docs-only pass — see limitations | [`.github/workflows/ci.yml`](../.github/workflows/ci.yml); manual [`live-eval.yml`](../.github/workflows/live-eval.yml) (not run — needs a valid key) |

## How to reproduce

Prerequisites: Node 22, pnpm 10 (pinned via `packageManager`), and a Chromium
binary for `playwright-core` (`pnpm exec playwright-core install chromium`; the
runner also scans `%LOCALAPPDATA%/ms-playwright` on Windows,
`~/Library/Caches/ms-playwright` on macOS and `~/.cache/ms-playwright` on
Linux, or set `CHROME_PATH`). No API key is needed; **do not run `pnpm
eval:setup`** while the stored key is invalid.

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm exec wxt build -c wxt.evaltest.config.ts

# Manifest guards: run the two `node - <<'NODE'` heredocs from
# .github/workflows/ci.yml (verify job checks .output/chrome-mv3;
# eval-demo job checks eval/.output-evaltest/chrome-mv3). Both exit 0.

pnpm zip

# Any existing directory outside the repo; one throwaway profile per suite.
TMP=/path/to/existing/temp-dir
mkdir -p "$TMP/p-demo" "$TMP/p-holdout" "$TMP/p-mock" "$TMP/p-fallback" "$TMP/p-repair" "$TMP/results"
EXT=eval/.output-evaltest/chrome-mv3

node eval/run.mjs --demo --repeat 1 --ext "$EXT" --profile "$TMP/p-demo" --out-dir "$TMP/results" --tag r8-10-demo
node eval/run.mjs --demo --holdout --repeat 1 --ext "$EXT" --profile "$TMP/p-holdout" --out-dir "$TMP/results" --tag r8-10-holdout
node eval/run.mjs --mock-api --repeat 1 --ext "$EXT" --profile "$TMP/p-mock" --out-dir "$TMP/results" --tag r8-10-mockapi
node eval/run.mjs --mock-reject-stream --tasks sheet_001,shop_002,form_002,exp_001,inb_001 --repeat 1 --ext "$EXT" --profile "$TMP/p-fallback" --out-dir "$TMP/results" --tag r8-10-fallback
node eval/run.mjs --mock-api --mock-repair-once --models accounts/fireworks/models/deepseek-v4p1-flash \
  --tasks sheet_001,shop_002,form_002 --repeat 1 --ext "$EXT" --profile "$TMP/p-repair" --out-dir "$TMP/results" --tag r8-10-repair

node eval/run.mjs --validate-tasks --tasks-file eval/tasks/tasks.json,eval/tasks/holdout.json
node eval/compare.mjs eval/results/tournament-r6.json eval/results/tournament-r7.json
```

Notes:

- `--out-dir "$TMP/results"` keeps ad-hoc reports out of `eval/results/` so they
  are never committed. The `r8-10-*` reports are referenced only as captured
  console output in this file.
- `--mock-reject-stream` implies `--mock-api` (starts the local mock in
  reject-stream mode). `--mock-repair-once` needs the single-model /
  3-task subset shown to produce the 9-request transcript; with both default
  models the same subset makes 18 requests.
- On Windows use absolute paths with forward slashes for `--profile` and
  `--out-dir`.
- One-command alternative for the demo main run: `pnpm eval:demo` (builds the
  evaltest extension, creates a throwaway profile, runs `--demo --repeat 1`,
  and writes the report to a temp results directory).
- The manifest guard scripts are embedded in `.github/workflows/ci.yml` (not a
  separate file); copy the two `node - <<'NODE'` blocks verbatim and run them
  from the repo root after the corresponding build.

## Not verified / limitations

- **Live Fireworks models — unmeasured.** The key stored in the local eval
  profile is rejected by Fireworks with HTTP 401 (`INVALID_API_KEY`, see
  `eval/results/probe-key-error3.md`). No live model run and no `pnpm
  eval:setup` were performed. Live-model accuracy, plan latency, token
  usage/cost, and whether a real model resists prompt injection are therefore
  **not measured**. Demo Mock (`--demo`) and the mock-API live path
  (`--mock-api`) use a deterministic heuristic planner (a JS port of Demo
  Mock); their pass rates verify the harness, perception, execution, Safety
  Gate, and live transport/streaming/validation plumbing — **not model
  accuracy**. The manual `live-eval.yml` workflow is likewise unexercised
  against a valid key.
- **Real Chrome Side Panel UI — not exercised.** The headless harness drives
  the extension through its Side Panel message protocol in Playwright Chromium
  and asserts on page state / background state snapshots. It does not click
  through the Side Panel UI: rendering, Settings drawer, Diagnostics, Run
  History, RTL/Arabic layout, PlanSummary, the approval card, focus trap,
  reduced-motion, or the voice controls. The manual checklist in
  [`README.md`](../README.md#testing-checklist-manual) covers these.
- **Native permission bubble — not exercised.** `chrome.permissions.request`
  ("Grant access to this site") is an interactive browser prompt; the eval-test
  build pre-grants `host_permissions: ["http://127.0.0.1/*"]` so the harness
  runs without it. The production manifest guard proves the permission set is
  minimal, not that the user-facing grant flow renders correctly.
- **Real microphone / Web Speech — not exercised.** Dictation, push-to-talk,
  wake-word stripping, on-device-only refusal, Arabic-Indic digit
  normalization and spoken-number parsing are covered only by unit tests
  (`tests/voice.test.ts`); no audio was recorded and no browser speech service
  (cloud or on-device) was called.
- **GitHub-hosted Linux runners — not run from this worktree.** This pass ran
  on Windows 11. All commands in the `verify` and `eval-demo` CI jobs are
  identical to rows 1–15 and passed locally, but the Linux-runner-specific
  steps (Playwright Chromium install/cache, artifact upload, `$GITHUB_STEP_SUMMARY`
  rendering) were not executed here.
- **Wall-clock timings are host-load dependent.** The captured avg total time
  (3626 ms for the demo main suite) was measured while other worktrees were
  building and evaluating concurrently on the same machine; pass/fail, safety
  and partial-credit numbers are deterministic and unaffected, but latency
  figures are not a performance claim.
- **Out of scope of the automated harness:** cross-origin iframes, closed
  shadow DOM, `<canvas>`-drawn UI (Vision fallback), OS-level dialogs, and
  Chrome Web Store review. See `README.md` ("MV3 platform limits") and
  [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) for the threat model.
