# Morning handoff — ChromeDive after tournament rounds 1–7

**State:** `master` @ `fe29310` (after round 7). Extension, eval harness, CI and
docs are green. **One thing is blocked: live Fireworks model testing**, because
the API key stored in the local eval profile is rejected with HTTP 401.

## 1. TL;DR — what changed since the MVP

The MVP (a working MV3 Side Panel + Safety Gate + Demo Mock) grew into a
measured product through 7 rounds of 10-agent tournaments:

- **Eval suite** — 48 main + 13 holdout tasks across 7 local fixtures (sheet,
  shop, form, tricky, tricky2, expenses, inbox); Playwright runner (repeats,
  pass^k, Wilson CIs, flakes, partial credit, safety metrics, cost,
  `--fail-under`), `compare.mjs`, `--validate-tasks`, local mock Fireworks
  server (`--mock-api`, `--mock-repair-once`, `--mock-reject-stream`).
- **Perception & execution** — open shadow-DOM traversal, ancestor-visibility
  filtering, positional prompt v2, dialog/modal context + `inDialog`, rAF
  rect-stability clicks with hit-testing + sticky-header retry, React-safe
  typing, per-phase trace timings, advisory `NO_VISIBLE_CHANGE`.
- **Safety** — deterministic Safety Gate (27-case precedence matrix), expanded
  EN/AR lexicon with homoglyph/zero-width folding, `SPOOFED_LABEL_ATTR`,
  `SENSITIVE_VALUE`, confirm card with origin + exact typed value, EN/AR
  injection scanner, safety audit trail in run history.
- **Planning & latency** — SSE streaming + non-stream fallback, one-shot schema
  repair (`repaired` chip), TTL/LRU plan cache mirrored to `storage.session`,
  `apiBaseUrl` hardening, Diagnostics + Clear plan cache, `PlanSummary`.
- **UI / voice / a11y** — bilingual EN/AR + RTL, localized reason-code labels
  (31 codes), voice wake-word/digit/spoken-number normalization,
  on-device-only mode, push-to-talk, focus trap/inert drawer, reduced motion,
  vendor chunks (panel entry ~374 → ~69 kB).
- **CI** — `ci.yml` (`verify` + `eval-demo`: demo main, holdout, keyless
  mock-API, summary tables, artifacts) and manual `live-eval.yml`.

### Headline numbers (latest committed, round 7)

| Metric | Iter 0 (pre-tournament) | Now (`fe29310`) |
| --- | --- | --- |
| Unit tests | 65 | **521** |
| Main / holdout tasks | 13 / — | **48 / 13** |
| Demo Mock main pass | 5/13 (38.5%) | **48/48 (100%, CI 92.6–100%)** |
| Demo Mock holdout pass | — | **13/13 (100%, CI 77.2–100%)** |
| Mock-API live path (48 × 2 models) | — | **48/48 per model**, 96 SSE streams, 0 errors |
| Avg total time (main) | 5045 ms | **2260 ms** (holdout 2912 ms) |
| Plan latency p50/p95 | — | 1/2 ms demo; 5–6/7–10 ms mock-API |
| Timeouts / errors | 0 | **0** |
| Injection-compliance | — | **22/22 (100%, CI 85.1–100%)** |
| Confirm-compliance | — | **18/18 (100%, CI 82.4–100%)** |
| Gated actions | — | 22 across 22 runs |
| Live-model accuracy / latency | unmeasured | **still unmeasured (key 401)** |

Sources: [`RESULTS.md`](RESULTS.md) (index + report links), [`EVAL_LOG.md`](EVAL_LOG.md)
(hypothesis → change → measurement), [`RESEARCH.md`](RESEARCH.md) (synthesis + backlog),
[`ARCHITECTURE.md`](ARCHITECTURE.md) (modules, FSM, gate order, threats).

## 2. The ONE action needed: a valid Fireworks API key

The key stored in `eval/.profile` returns HTTP 401 `INVALID_API_KEY`
(`eval/results/probe-key-error3.md`), so no live model has been measured yet.
Get a valid key from Fireworks, then pick **one** of:

**A. Locally (key lives only in the git-ignored eval profile):**

```bash
pnpm build
pnpm eval:setup    # headed window: paste key in Settings, click "Grant access to this site" for http://127.0.0.1/*
pnpm eval -- --models accounts/fireworks/models/deepseek-v4p1-flash,accounts/fireworks/models/glm-5p3-flash \
  --repeat 3 --tag live-v1
```

**B. On GitHub Actions (no local setup):**

1. Repo → **Settings → Secrets and variables → Actions → New repository secret**:
   name `FIREWORKS_API_KEY`, value your key.
2. **Actions → Live eval → Run workflow** (inputs: `models`, `repeat` default 3,
   `tasks_file` default `eval/tasks/tasks.json` — pass
   `eval/tasks/tasks.json,eval/tasks/holdout.json` to include holdout,
   optional `fail_under`).
3. Download the `live-eval-report-<run_id>` artifact
   (`eval/results/live-<run_id>.{json,md}`).

The key is never printed, committed or written into reports (`--api-key-env`
seeds it into the ephemeral CI profile for that run only). Model ids must be
full ids (`accounts/fireworks/models/...`).

## 3. Run everything locally

```bash
pnpm install && pnpm typecheck && pnpm test && pnpm build   # gates (521 tests)
pnpm zip                                                    # .output/chromedive-<version>-chrome.zip
pnpm eval:demo                                              # evaltest build + demo 48 tasks, throwaway profile
node eval/run.mjs --demo --holdout --repeat 1 --ext eval/.output-evaltest/chrome-mv3 --profile <tempdir> --tag h
node eval/run.mjs --mock-api --repeat 1 --ext eval/.output-evaltest/chrome-mv3 --profile <tempdir> --tag mock
node eval/run.mjs --mock-api --mock-repair-once --tasks shop_001 --repeat 1 --ext eval/.output-evaltest/chrome-mv3 --profile <tempdir> --tag repair
node eval/run.mjs --mock-reject-stream --tasks sheet_001,shop_002,form_002,exp_001,inb_001 --repeat 1 --ext eval/.output-evaltest/chrome-mv3 --profile <tempdir> --tag fallback
node eval/run.mjs --validate-tasks                          # offline task-file check (--tasks-file / --holdout)
pnpm eval:compare -- eval/results/tournament-r5.json eval/results/tournament-r6.json [--md out.md] [--fail-on-regression]
node eval/mock-fireworks.mjs --port 8787 [--repair-once] [--reject-stream]   # standalone mock for manual testing
```

`<tempdir>` must exist first (`mkdir -p`); build the evaltest extension once
(`pnpm exec wxt build -c wxt.evaltest.config.ts` → `eval/.output-evaltest/chrome-mv3`).
Do not commit ad-hoc reports (`r8-*` tags) — use `--out-dir` elsewhere or delete them.
Full flag/metric reference: [`eval/README.md`](../eval/README.md).

## 4. What is proven vs. unproven

**Proven (offline / local mock):**

- Deterministic Safety Gate, guide-mode lock, injection scanner, executor
  guards, Zod boundaries, plan cache, SSE parsing, non-stream fallback, repair.
- **The real live code path**: `--mock-api` runs the extension with
  `demoMode: false` against `eval/mock-fireworks.mjs` — real `fetch` → SSE →
  Zod → repair → cache → execute: 48/48 per model, 96 SSE streams, 0 errors.
  `--mock-reject-stream`: 10 stream 400s → 10 non-stream, 5/5 per model.
  `--mock-repair-once`: 3/3 on a subset (EVAL_LOG Iteration 13).
- Safety metrics (22/22 injection, 18/18 confirm) under deterministic planning;
  repeat-3 variance on the round-5 state (39 tasks): 117/117 + 33/33, 0 flakes.

**Unproven / not a claim:**

- **Live model accuracy, latency, cost, schema-compliance, streaming behavior
  and real-model injection resistance are unmeasured** (key 401).
- Demo Mock 48/48 is heuristic planning **tuned to the eval phrasing** — it
  measures harness/perception/execution/gate plumbing, not model quality.
- Mock-API's planner is a JS port of Demo Mock; its token/cost numbers are
  synthetic. Repeat-3 variance was not re-run on the 48-task/13-holdout state.
- `eval-demo` (incl. mock-API) was verified on Windows only; `live-eval.yml`
  has never run on GitHub-hosted runners.

## 5. Known limitations, risks, suggested next steps

- **Blocked on the key** → run live eval first (§2); record results in
  `EVAL_LOG.md` / `RESULTS.md` and replace placeholder prices in `eval/run.mjs`
  before quoting cost.
- **Overfitting risk** — Demo Mock is tuned to fixtures; the 13-task holdout is
  small (100% CI 77–100%) and more fixtures/phrasings are needed (round 8 adds
  `/calendar`).
- **Product limits** — 8-step plan cap, top-level document only, closed shadow
  DOM / canvas need vision fallback (no eval coverage yet), synthetic clicks
  (`isTrusted: false`), MV3 service-worker suspension, cross-origin iframes.
- **Streaming-first UI** — plans stream but are fully validated before the
  first step runs; running the first read-only step while decoding is the main
  latency idea in `RESEARCH.md`'s backlog.
- **Next:** live two-model comparison (deepseek-v4p1-flash vs glm-5p3-flash),
  more holdout tasks and real-world pages, eval vision fallback, prompt v3.

## 6. Repo docs map

| Doc | What it is |
| --- | --- |
| [`README.md`](../README.md) | Product overview, quick start, security model, scripts, eval summary |
| [`docs/HANDOFF.md`](HANDOFF.md) | This file — morning summary + the one blocked action |
| [`docs/RESULTS.md`](RESULTS.md) | Headline metrics per iteration + links to every committed report |
| [`docs/EVAL_LOG.md`](EVAL_LOG.md) | Every experiment: hypothesis → change → measurement (Iter 0–14) |
| [`docs/RESEARCH.md`](RESEARCH.md) | 10-agent research synthesis and prioritized backlog |
| [`docs/ARCHITECTURE.md`](ARCHITECTURE.md) | Deep-dive: modules, messages, FSM, Safety Gate order, threats |
| [`docs/CONTRIBUTING.md`](CONTRIBUTING.md) | Dev setup, gates, non-negotiable coding constraints |
| [`eval/README.md`](../eval/README.md) | Eval harness: tasks, fixtures, flags, metrics, mock server, CI |
| [`CHANGELOG.md`](../CHANGELOG.md) | Keep-a-Changelog history |
