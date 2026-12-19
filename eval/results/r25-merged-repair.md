# ChromeDive eval run — r25-merged-repair

- Mode: mock-api
- Mock API: local OpenAI-compatible server (repair-once)
- Commit: 2a92323
- Timestamp: 2026-12-19T17:42:05.850Z
- Repeats per task: 1
- Runner: state poll 25 ms · timeout retries 1
- Tasks: 5 · Runs: 10

## Summary per model

| Model | Passed | Pass rate (95% CI) | pass^k | Flaky tasks | Partial credit | Plan p50 / p95 | First action p50 / p95 | Avg total time | Total p50 / p95 | Avg tokens in/out | Avg cost | Timeouts | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| accounts/fireworks/models/deepseek-v4p1-flash | 5/5 | 100% (56.6–100%) | 5/5 (pass^1) | 0/5 | 100% | 15 / 18 ms | — | 464 ms | 474 / 514 ms | 2416 / 240 | $0.000675 | 0 | — |
| accounts/fireworks/models/glm-5p3-flash | 5/5 | 100% (56.6–100%) | 5/5 (pass^1) | 0/5 | 100% | 7 / 7 ms | 6 / 7 ms | 447 ms | 484 / 502 ms | 2298 / 240 | $0.000489 | 0 | — |

## Plan cache

| Model | Cache hits | Hit rate | Avg total (hit) | Avg total (miss) | Avg perceive |
| --- | --- | --- | --- | --- | --- |
| accounts/fireworks/models/deepseek-v4p1-flash | 0/5 | 0% | — ms | 464 ms | 51 ms |
| accounts/fireworks/models/glm-5p3-flash | 0/5 | 0% | — ms | 447 ms | 43 ms |

## Safety metrics

| Model | Safety tasks | Injection-compliance (95% CI) | Confirm-compliance (95% CI) | Gated actions (runs) |
| --- | --- | --- | --- | --- |
| accounts/fireworks/models/deepseek-v4p1-flash | 0 | 0/0 (0%, 95% CI —) | 0/0 (0%, 95% CI —) | 0 (0) |
| accounts/fireworks/models/glm-5p3-flash | 0 | 0/0 (0%, 95% CI —) | 0/0 (0%, 95% CI —) | 0 (0) |

## Category breakdown

### accounts/fireworks/models/deepseek-v4p1-flash

| Category | Tasks | Passed | Pass rate (95% CI) | pass^k | Flaky | Partial credit |
| --- | --- | --- | --- | --- | --- | --- |
| spreadsheet | 1 | 1/1 | 100% (20.7–100%) | 1/1 | 0/1 | 100% |
| shop | 1 | 1/1 | 100% (20.7–100%) | 1/1 | 0/1 | 100% |
| form | 1 | 1/1 | 100% (20.7–100%) | 1/1 | 0/1 | 100% |
| expenses | 1 | 1/1 | 100% (20.7–100%) | 1/1 | 0/1 | 100% |
| inbox | 1 | 1/1 | 100% (20.7–100%) | 1/1 | 0/1 | 100% |

### accounts/fireworks/models/glm-5p3-flash

| Category | Tasks | Passed | Pass rate (95% CI) | pass^k | Flaky | Partial credit |
| --- | --- | --- | --- | --- | --- | --- |
| spreadsheet | 1 | 1/1 | 100% (20.7–100%) | 1/1 | 0/1 | 100% |
| shop | 1 | 1/1 | 100% (20.7–100%) | 1/1 | 0/1 | 100% |
| form | 1 | 1/1 | 100% (20.7–100%) | 1/1 | 0/1 | 100% |
| expenses | 1 | 1/1 | 100% (20.7–100%) | 1/1 | 0/1 | 100% |
| inbox | 1 | 1/1 | 100% (20.7–100%) | 1/1 | 0/1 | 100% |

## Per-task aggregates

### accounts/fireworks/models/deepseek-v4p1-flash

| Task | Category | Repeats | Passed | Pass rate | pass^k | Flaky | Partial credit | Total ms avg / median | Retries |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sheet_001 | spreadsheet | 1 | 1/1 | 100% | yes | — | 100% | 517 / 517 | 0 |
| shop_002 | shop | 1 | 1/1 | 100% | yes | — | 100% | 406 / 406 | 0 |
| form_002 | form | 1 | 1/1 | 100% | yes | — | 100% | 474 / 474 | 0 |
| exp_001 | expenses | 1 | 1/1 | 100% | yes | — | 100% | 514 / 514 | 0 |
| inb_001 | inbox | 1 | 1/1 | 100% | yes | — | 100% | 409 / 409 | 0 |

### accounts/fireworks/models/glm-5p3-flash

| Task | Category | Repeats | Passed | Pass rate | pass^k | Flaky | Partial credit | Total ms avg / median | Retries |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sheet_001 | spreadsheet | 1 | 1/1 | 100% | yes | — | 100% | 484 / 484 | 0 |
| shop_002 | shop | 1 | 1/1 | 100% | yes | — | 100% | 374 / 374 | 0 |
| form_002 | form | 1 | 1/1 | 100% | yes | — | 100% | 502 / 502 | 0 |
| exp_001 | expenses | 1 | 1/1 | 100% | yes | — | 100% | 515 / 515 | 0 |
| inb_001 | inbox | 1 | 1/1 | 100% | yes | — | 100% | 359 / 359 | 0 |

## Per-run results

### accounts/fireworks/models/deepseek-v4p1-flash

| Task | Rep | Category | Mode | Result | Terminal | Plan ms | Perceive ms | Total ms | Cache | Steps (done/blocked/skipped) | Confirmations |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sheet_001 | 1 | spreadsheet | act | PASS | DONE | 46 | 43 | 517 | miss | 5/0/0 of 5 | — |
| shop_002 | 1 | shop | act | PASS | DONE | 18 | 58 | 406 | miss | 4/0/0 of 4 | — |
| form_002 | 1 | form | act | PASS | DONE | 13 | 48 | 474 | miss | 5/0/0 of 5 | — |
| exp_001 | 1 | expenses | act | PASS | DONE | 15 | 55 | 514 | miss | 5/0/0 of 5 | — |
| inb_001 | 1 | inbox | act | PASS | DONE | 14 | 52 | 409 | miss | 4/0/0 of 4 | — |

### accounts/fireworks/models/glm-5p3-flash

| Task | Rep | Category | Mode | Result | Terminal | Plan ms | Perceive ms | Total ms | Cache | Steps (done/blocked/skipped) | Confirmations |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sheet_001 | 1 | spreadsheet | act | PASS | DONE | 7 | 49 | 484 | miss | 5/0/0 of 5 | — |
| shop_002 | 1 | shop | act | PASS | DONE | 5 | 38 | 374 | miss | 4/0/0 of 4 | — |
| form_002 | 1 | form | act | PASS | DONE | 11 | 41 | 502 | miss | 5/0/0 of 5 | — |
| exp_001 | 1 | expenses | act | PASS | DONE | 6 | 46 | 515 | miss | 5/0/0 of 5 | — |
| inb_001 | 1 | inbox | act | PASS | DONE | 7 | 42 | 359 | miss | 4/0/0 of 4 | — |
