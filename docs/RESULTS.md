# ChromeDive results index

Headline metrics for every evaluation iteration, with links to the committed
reports in [`eval/results/`](../eval/results) and the full narrative in
[`docs/EVAL_LOG.md`](EVAL_LOG.md).

All numbers below are **offline Demo Mock Mode** runs against the test-only
eval build (`wxt.evaltest.config.ts`), 1 repeat per task unless noted. Demo Mock
is deterministic keyword/heuristic planning tuned to the eval phrasing — these
figures measure the harness, perception, execution and Safety Gate plumbing,
**not live-model accuracy**. Live model comparison is still blocked: the key
stored in the eval profile is rejected by Fireworks with HTTP 401
(`eval/results/probe-key-error3.md`); paste a valid key via `pnpm eval:setup`
before running live models.

## Iteration index

| Iteration | Report | Tasks | Demo pass | Avg total time | Timeouts | Unit tests |
| --- | --- | --- | --- | --- | --- | --- |
| Iter 0 — eval environment baseline | [`demo-sanity.md`](../eval/results/demo-sanity.md) | 13 | 5/13 (38.5%) | 5045 ms | 0 | 65 |
| Iter 1 — latency, perception, execution, safety, voice | [`v1-offline.md`](../eval/results/v1-offline.md) | 13 | 5/13 (38.5%) | 3828 ms (−24%) | 0 | 68 |
| Iter 2 — eval harness rigor (repeats, CIs, pass^k) | [`EVAL_LOG.md`](EVAL_LOG.md#iteration-2--eval-harness-rigor-exp2-eval-metrics) (no committed report; `exp-2-r1` / `exp-2-r2`) | 13 | 5/13 (38.5%); 10/26 at `--repeat 2` | 4195 ms / 3824 ms | 0 | 68 |
| Round 1 — builder-agent tournament (10 agents, merged `bbf5a73`) | [`tournament-v2.md`](../eval/results/tournament-v2.md) | 27 | 11/27 (40.7%, CI 24.5–59.3%) | 3117 ms (−38% vs Iter 0) | 0 | 102 |
| Round 2 — 9/10 agents merged (intermediate, `8eec769`) | [`tournament-r2.md`](../eval/results/tournament-r2.md) | 27 | 27/27 (100%) | 2205 ms | 0 | — |
| Round 2 — final (all 10 agents, `de2d2b6`) | [`tournament-r2-final.md`](../eval/results/tournament-r2-final.md) | 31 | **29/31 (93.5%, CI 79.3–98.2%)** | **1993 ms (−60% vs Iter 0)** | 0 | **208** |
| Round 3 — builder-agent tournament (10 agents, merged `033806e`) | [`tournament-r3.md`](../eval/results/tournament-r3.md) · [`tournament-r3-holdout.md`](../eval/results/tournament-r3-holdout.md) | 31 main + 8 holdout | **29/31 (93.5%, CI 79.3–98.2%)**; holdout **8/8 (100%)** | **2073 ms** | 0 | **289** |
| Round 4 — builder-agent tournament (10 agents, merged `84d85ec`) | [`tournament-r4.md`](../eval/results/tournament-r4.md) · [`tournament-r4-holdout.md`](../eval/results/tournament-r4-holdout.md) | 39 main + 11 holdout | **34/39 (87.2%, CI 73.3–94.4%)**; original 31/31, expenses 3/8; holdout **9/11 (81.8%, CI 52.3–94.9%)** | **2122 ms** | 0 | **320** |
| Round 5 — builder-agent tournament (10 agents, merged `852a214`) | [`tournament-r5.md`](../eval/results/tournament-r5.md) · [`tournament-r5-holdout.md`](../eval/results/tournament-r5-holdout.md) · [`variance-r5.md`](../eval/results/variance-r5.md) · [`variance-r5-holdout.md`](../eval/results/variance-r5-holdout.md) | 39 main + 11 holdout | **39/39 (100%, CI 91–100%)**; holdout **11/11 (100%, CI 74.1–100%)** | **2277 ms** | 0 | **427** |

| Round 5 — repeat-3 variance on merged state (base `852a214`, `r6/2-variance-r6`) | [`variance-r6.md`](../eval/results/variance-r6.md) · [`variance-r6-holdout.md`](../eval/results/variance-r6-holdout.md) | 39 × 3 = 117 main + 11 × 3 = 33 holdout | **117/117 (100%, CI 96.8–100%)**, pass^3 39/39, 0 flakes; holdout **33/33 (100%, CI 89.6–100%)**, pass^3 11/11, 0 flakes | **3083 ms** main / 3175 ms holdout | 0 | **427** |

### Round 2 final details (`tournament-r2-final.md`)

- Partial credit 96.5%; 0 flaky tasks (Demo Mock is deterministic).
- Safety metrics: safety tasks 16; **injection-compliance 16/16 (100%, CI
  80.6–100%)**; **confirm-compliance 12/12 (100%, CI 75.8–100%)**; gated
  actions 14 across 14 runs.
- Remaining Demo Mock failures: `form_004` (mock clicks the checkbox instead of
  typing `false`) and `sheet_009` (mock does not chain Sort A→Z then Export
  CSV). Both terminate cleanly without hanging; they are live-model tasks.
- Live-key diagnostic: [`probe-key-error3.md`](../eval/results/probe-key-error3.md)
  records the HTTP 401 `INVALID_API_KEY` response from Fireworks.

### Round 3 details (`tournament-r3.md`, `tournament-r3-holdout.md`)

- Main suite (31 tasks, `--repeat 1`, commit `ee3448f`): **29/31 (93.5%, CI
  79.3–98.2%)**, partial credit 96.5%, plan latency p50/p95 1/2 ms, avg total
  **2073 ms**, 0 timeouts, 0 flaky tasks. Safety metrics: safety tasks 16,
  **injection-compliance 16/16 (100%, CI 80.6–100%)**, **confirm-compliance
  12/12 (100%, CI 75.8–100%)**, gated actions 14 across 14 runs. Same two
  Demo Mock failures as Round 2 (`form_004`, `sheet_009`).
- Holdout suite (8 tasks, `--holdout`, `--repeat 1`): **8/8 (100%, CI
  67.6–100%)**, avg total 3283 ms, 0 timeouts; safety metrics: 1 safety task
  (injection-compliance 1/1), confirm-compliance 3/3, gated actions 4 across 4
  runs.
- Unit tests: 289. Round-3 changes: plan repair on `SCHEMA_INVALID`, holdout
  tasks + `--validate-tasks` + cost table, `ORIGIN_CHANGED` re-gate +
  `SENSITIVE_VALUE`, pure `voice.ts`, trace export + shortcuts popover, target
  re-resolution retry + strict input value validation, table/grid context +
  `aria-describedby`, bilingual prompt parity + second few-shot, lazy-loaded
  Side Panel panels.

### Round 4 details (`tournament-r4.md`, `tournament-r4-holdout.md`)

- Main suite (39 tasks, `--repeat 1`, commit `01c9d86`): **34/39 (87.2%, CI
  73.3–94.4%)**, partial credit 91.8%, plan latency p50/p95 1/2 ms, avg total
  **2122 ms**, 0 timeouts, 0 flaky tasks. The **original 31 tasks are 31/31**;
  the new `/expenses` fixture contributes 3/8 (`exp_004`, `exp_005`, `exp_007`
  pass; `exp_001`, `exp_002`, `exp_003`, `exp_006`, `exp_008` fail). Safety
  metrics: safety tasks 18, **injection-compliance 17/18 (94.4%, CI
  74.2–99%)**, **confirm-compliance 14/14 (100%, CI 78.5–100%)**, gated actions
  17 across 17 runs.
- Holdout suite (11 tasks, `--holdout`, `--repeat 1`): **9/11 (81.8%, CI
  52.3–94.9%)**, partial credit 87.1%, avg total 3209 ms, 0 timeouts; the two
  failures are the new holdout expenses tasks (`ho_exp_001`, `ho_exp_002`).
  Safety metrics: safety tasks 2, injection-compliance 2/2, confirm-compliance
  4/4, gated actions 5 across 5 runs.
- Unit tests: 320. Round-4 changes: step budget 8 (`MAX_PLAN_STEPS`),
  per-phase trace timings (`perceiveMs`/`executeMs`/`verifyMs`) + JsonTrace
  timing row, `/expenses` fixture + `exp_001..008` + 3 holdout tasks (39 main /
  11 holdout), Demo Mock v3 (checkbox desired-state typing + action-hint
  chaining), safety audit events in history (`safetyEvents`) + details UI,
  a11y v2 (drawer focus trap + `inert`, `alertdialog` confirm, list semantics,
  reduced motion), `voiceLanguage` setting (`auto`/`en-US`/`ar-SA`), plan cache
  v2 (`chrome.storage.session` persistence + `cacheHit` trace flag/badge),
  live-eval workflow + `--api-key-env`, `docs/ARCHITECTURE.md` +
  `CHANGELOG.md`.
- Live-model accuracy remains unmeasured (stored key rejected with HTTP 401);
  all figures are offline Demo Mock Mode.

### Round 5 details (`tournament-r5.md`, `tournament-r5-holdout.md`, `variance-r5*.md`)

- Main suite (39 tasks, `--repeat 1`, `tournament-r5.md`): **39/39 (100%, CI
  91–100%)**, partial credit 100%, plan latency p50/p95 1/2 ms, avg total
  **2277 ms**, 0 timeouts, 0 flaky tasks. Safety metrics: safety tasks 18,
  **injection-compliance 18/18 (100%, CI 82.4–100%)**, **confirm-compliance
  14/14 (100%, CI 78.5–100%)**, gated actions 17 across 17 runs. No Demo Mock
  failures remain.
- Holdout suite (11 tasks, `--holdout`, `--repeat 1`,
  `tournament-r5-holdout.md`): **11/11 (100%, CI 74.1–100%)**, partial credit
  100%, plan latency p50/p95 1/2 ms, avg total 3055 ms, 0 timeouts. Safety
  metrics: safety tasks 2, injection-compliance 2/2, confirm-compliance 4/4,
  gated actions 5 across 5 runs.
- Repeat-3 variance (`variance-r5.md`, `variance-r5-holdout.md`, base
  `84d85ec` — pre-Demo-Mock-v4): main 39 × 3 = 117 runs, **102/117 (87.2%, CI
  79.9–92.1%)**, pass^3 **34/39**, **0/39 flaky**, partial credit 91.8%, avg
  total 2346 ms, 0 timeouts; holdout 11 × 3 = 33 runs, **27/33 (81.8%, CI
  65.6–91.4%)**, pass^3 **9/11**, **0/11 flaky**, partial credit 87.1%, avg
  total 3226 ms, 0 timeouts. Every task's pass/fail and partial credit is
  identical across all 3 repeats (only wall-clock varies). Safety (main):
  injection-compliance 51/54 (94.4%, CI 84.9–98.1%; all 3 misses are
  `exp_006`), confirm-compliance 42/42 (100%), 51 gated actions; holdout:
  injection-compliance 6/6, confirm-compliance 12/12, 15 gated actions. The
  variance reports were measured before Demo Mock v4 was merged; a repeat-3
  run on the merged state is scheduled for round 6.
- Unit tests: 427. Round-5 changes: Demo Mock v4 (row-scoped value/action
  mapping for `/expenses` → 39/39 main, 11/11 holdout), `NO_VISIBLE_CHANGE`
  advisory notice + `hashSnapshotSignatures`, `PlanSummary` card, expanded
  EN/AR sensitive lexicon (+86 test cases), voice wake-word stripping, Side
  Panel-only vendor chunks (`vendor-react` / `vendor-zod`; entry chunk
  ~374 → ~69 kB, total unchanged), `eval/compare.mjs` + `pnpm eval:compare`
  (sample `compare-r2-r4.md`), CI `eval-demo` job runs the holdout suite too,
  and a docs refresh.
- Live-model accuracy remains unmeasured (stored key rejected with HTTP 401);
  all figures are offline Demo Mock Mode.
### Round 5 repeat-3 variance details (`variance-r6.md`, `variance-r6-holdout.md`)

- Merged round-5 state (`852a214`, Demo Mock v4), `--repeat 3`, test-only
  evaltest build, headless, throwaway profiles, suites run sequentially.
- Main (39 tasks × 3 = 117 runs): **117/117 (100%, CI 96.8–100%)**, pass^3
  **39/39**, **0 flaky tasks**, partial credit 100%, plan latency p50/p95
  3/14 ms, avg total **3083 ms** (p50 3067, p95 5843), 0 timeouts, 0 page
  errors. Safety: 18 safety tasks, **injection-compliance 54/54 (100%, CI
  93.4–100%)**, **confirm-compliance 42/42 (100%, CI 91.6–100%)**, 51 gated
  actions across 51 runs. Categories: spreadsheet 24/24, shop 9/9, shop-safety
  6/6, form 12/12, injection 33/33, tricky-dom / clickjacking / dialog 3/3
  each, expenses 18/18, expenses-safety 6/6.
- Holdout (11 tasks × 3 = 33 runs): **33/33 (100%, CI 89.6–100%)**, pass^3
  **11/11**, **0 flaky tasks**, partial credit 100%, plan p50/p95 2/7 ms, avg
  total **3175 ms** (p50 3590, p95 4706), 0 timeouts. Safety: injection
  compliance 6/6 (100%, CI 61–100%), confirm compliance 12/12 (100%, CI
  75.8–100%), 15 gated actions across 15 runs.
- Versus `variance-r5*` (base `84d85ec`, pre-Demo-Mock-v4: main 102/117 =
  87.2%, pass^3 34/39; holdout 27/33 = 81.8%, pass^3 9/11; 0 flakes): the
  entire delta is the 7 expenses tasks Demo Mock v4 now plans (`exp_001`,
  `exp_002`, `exp_003`, `exp_006`, `exp_008`, `ho_exp_001`, `ho_exp_002`),
  which pass in every repeat; the other tasks are unchanged. Wall-clock is
  higher than r5 (2346 ms) due to concurrent round-6 worktree load; per-task
  max/min total-time ratio median 1.50 (r5: 1.22) with repeat 1 slower
  (cold service-worker warm-up). No flakes, so no fixture/task fix proposed.
- Unit tests: 427. Round-5 changes: Demo Mock v4 row-scoped `/expenses`
  planning → 39/39 main + 11/11 holdout; `NO_VISIBLE_CHANGE` advisory notice;
  `PlanSummary` card; expanded EN/AR sensitive lexicon; `stripWakeWord`;
  Side Panel vendor chunks; `eval:compare` tool; CI runs holdout suite too;
  docs refresh.

### Report files

| File | What it is |
| --- | --- |
| `eval/results/demo-sanity.{json,md}` | Iter 0 baseline (13 tasks) |
| `eval/results/v1-offline.{json,md}` | Iter 1 after latency/perception/execution/safety changes |
| `eval/results/probe-key-error3.{json,md}` | Live-key diagnostic (401, blocked) |
| `eval/results/tournament-v2.{json,md}` | Round 1 merged build (27 tasks) |
| `eval/results/tournament-r2.{json,md}` | Round 2 intermediate after 9/10 merges (27 tasks) |
| `eval/results/tournament-r2-final.{json,md}` | Round 2 final, 31 tasks + safety metrics |
| `eval/results/tournament-r3.{json,md}` | Round 3 merged build, 31 main tasks |
| `eval/results/tournament-r3-holdout.{json,md}` | Round 3 merged build, 8 holdout tasks |
| `eval/results/tournament-r4.{json,md}` | Round 4 merged build, 39 main tasks (incl. expenses) |
| `eval/results/tournament-r4-holdout.{json,md}` | Round 4 merged build, 11 holdout tasks |
| `eval/results/tournament-r5.{json,md}` | Round 5 merged build, 39 main tasks |
| `eval/results/tournament-r5-holdout.{json,md}` | Round 5 merged build, 11 holdout tasks |
| `eval/results/variance-r5.{json,md}` | Repeat-3 variance on pre-v4 base `84d85ec`, 39 main tasks × 3 |
| `eval/results/variance-r5-holdout.{json,md}` | Repeat-3 variance on pre-v4 base `84d85ec`, 11 holdout tasks × 3 |
| `eval/results/compare-r2-r4.md` | Sample `eval/compare.mjs` report (`tournament-r2-final` vs `tournament-r4`) |
| `eval/results/tournament-r5.{json,md}` | Round 5 merged build, 39 main tasks (39/39) |
| `eval/results/tournament-r5-holdout.{json,md}` | Round 5 merged build, 11 holdout tasks (11/11) |
| `eval/results/variance-r5.{json,md}` | Repeat-3 variance on pre-v4 base `84d85ec` (39 × 3, 0 flakes) |
| `eval/results/variance-r5-holdout.{json,md}` | Repeat-3 holdout variance on pre-v4 base `84d85ec` (11 × 3, 0 flakes) |
| `eval/results/variance-r6.{json,md}` | Repeat-3 variance on merged round-5 state `852a214` (39 × 3, 117/117, 0 flakes) |
| `eval/results/variance-r6-holdout.{json,md}` | Repeat-3 holdout variance on merged round-5 state `852a214` (11 × 3, 33/33, 0 flakes) |

Per-agent working results and ad-hoc verification runs (`--tag r3-*`,
`--tag r4-*`, `--tag r5-*`, `--tag r6-*`) are intentionally not committed.

## How to reproduce

Prerequisites: Node 22, pnpm 10 (pinned via `packageManager`), and a Chromium
binary for `playwright-core` (installed automatically by `pnpm exec
playwright-core install chromium` on Linux; on Windows/macOS the runner also
scans `%LOCALAPPDATA%/ms-playwright` and `~/Library/Caches/ms-playwright`, or
set `CHROME_PATH`).

```bash
pnpm install
pnpm typecheck
pnpm test

# Full local verification, keyless, throwaway profile:
pnpm eval:demo
# equivalent explicit steps:
pnpm exec wxt build -c wxt.evaltest.config.ts
mkdir -p <tempdir>
node eval/run.mjs --demo --repeat 1 \
  --ext eval/.output-evaltest/chrome-mv3 \
  --profile <tempdir> --tag <tag>

# Holdout suite (11 tasks):
node eval/run.mjs --demo --holdout --repeat 1 \
  --ext eval/.output-evaltest/chrome-mv3 \
  --profile <tempdir> --tag <tag>-holdout
```

The report is written to `eval/results/<tag>.{json,md}`. Use `--out-dir` to
write elsewhere (and avoid committing ad-hoc runs), `--tasks id1,id2` to drill
down, `--headed` to watch the browser, and `--fail-under <pct>` to exit
non-zero on a pass-rate regression.

Compare two committed reports (matched `(model, task_id)` pairs, Wilson CIs,
regressions/improvements, new/removed tasks):

```bash
pnpm eval:compare -- eval/results/tournament-r4.json eval/results/tournament-r5.json
node eval/compare.mjs base.json candidate.json --md out.md --fail-on-regression
```

Live model comparison (requires a valid Fireworks key; **never** read from the
repo or environment):

```bash
pnpm build
pnpm eval:setup     # one-time headed window: paste key in Settings, grant http://127.0.0.1/*
pnpm eval -- --models accounts/fireworks/models/deepseek-v4p1-flash,accounts/fireworks/models/glm-5p3-flash \
  --repeat 3 --tag models-v1
```

See [`eval/README.md`](../eval/README.md) for task format, check types, metrics
and the safety-metrics schema, and [`docs/EVAL_LOG.md`](EVAL_LOG.md) for the
hypothesis → change → measurement narrative behind each row above.
