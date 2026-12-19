# ChromeDive eval run — r25-merged-fallback

- Mode: mock-api
- Mock API: local OpenAI-compatible server (reject-stream)
- Commit: 2a92323
- Timestamp: 2026-12-19T17:42:14.637Z
- Repeats per task: 1
- Runner: state poll 25 ms · timeout retries 1
- Tasks: 5 · Runs: 10

## Summary per model

| Model | Passed | Pass rate (95% CI) | pass^k | Flaky tasks | Partial credit | Plan p50 / p95 | First action p50 / p95 | Avg total time | Total p50 / p95 | Avg tokens in/out | Avg cost | Timeouts | Errors |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| accounts/fireworks/models/deepseek-v4p1-flash | 5/5 | 100% (56.6–100%) | 5/5 (pass^1) | 0/5 | 100% | 12 / 16 ms | — | 462 ms | 469 / 483 ms | 2289 / 240 | $0.000650 | 0 | — |
| accounts/fireworks/models/glm-5p3-flash | 5/5 | 100% (56.6–100%) | 5/5 (pass^1) | 0/5 | 100% | 9 / 10 ms | — | 449 ms | 472 / 504 ms | 2288 / 240 | $0.000487 | 0 | — |

## Plan cache

| Model | Cache hits | Hit rate | Avg total (hit) | Avg total (miss) | Avg perceive |
| --- | --- | --- | --- | --- | --- |
| accounts/fireworks/models/deepseek-v4p1-flash | 0/5 | 0% | — ms | 462 ms | 41 ms |
| accounts/fireworks/models/glm-5p3-flash | 0/5 | 0% | — ms | 449 ms | 47 ms |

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
| sheet_001 | spreadsheet | 1 | 1/1 | 100% | yes | — | 100% | 574 / 574 | 0 |
| shop_002 | shop | 1 | 1/1 | 100% | yes | — | 100% | 426 / 426 | 0 |
| form_002 | form | 1 | 1/1 | 100% | yes | — | 100% | 483 / 483 | 0 |
| exp_001 | expenses | 1 | 1/1 | 100% | yes | — | 100% | 469 / 469 | 0 |
| inb_001 | inbox | 1 | 1/1 | 100% | yes | — | 100% | 356 / 356 | 0 |

### accounts/fireworks/models/glm-5p3-flash

| Task | Category | Repeats | Passed | Pass rate | pass^k | Flaky | Partial credit | Total ms avg / median | Retries |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sheet_001 | spreadsheet | 1 | 1/1 | 100% | yes | — | 100% | 504 / 504 | 0 |
| shop_002 | shop | 1 | 1/1 | 100% | yes | — | 100% | 359 / 359 | 0 |
| form_002 | form | 1 | 1/1 | 100% | yes | — | 100% | 472 / 472 | 0 |
| exp_001 | expenses | 1 | 1/1 | 100% | yes | — | 100% | 508 / 508 | 0 |
| inb_001 | inbox | 1 | 1/1 | 100% | yes | — | 100% | 403 / 403 | 0 |

## Per-run results

### accounts/fireworks/models/deepseek-v4p1-flash

| Task | Rep | Category | Mode | Result | Terminal | Plan ms | Perceive ms | Total ms | Cache | Steps (done/blocked/skipped) | Confirmations |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sheet_001 | 1 | spreadsheet | act | PASS | DONE | 37 | 38 | 574 | miss | 5/0/0 of 5 | — |
| shop_002 | 1 | shop | act | PASS | DONE | 16 | 51 | 426 | miss | 4/0/0 of 4 | — |
| form_002 | 1 | form | act | PASS | DONE | 9 | 37 | 483 | miss | 5/0/0 of 5 | — |
| exp_001 | 1 | expenses | act | PASS | DONE | 12 | 46 | 469 | miss | 5/0/0 of 5 | — |
| inb_001 | 1 | inbox | act | PASS | DONE | 10 | 34 | 356 | miss | 4/0/0 of 4 | — |

### accounts/fireworks/models/glm-5p3-flash

| Task | Rep | Category | Mode | Result | Terminal | Plan ms | Perceive ms | Total ms | Cache | Steps (done/blocked/skipped) | Confirmations |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sheet_001 | 1 | spreadsheet | act | PASS | DONE | 16 | 50 | 504 | miss | 5/0/0 of 5 | — |
| shop_002 | 1 | shop | act | PASS | DONE | 9 | 31 | 359 | miss | 4/0/0 of 4 | — |
| form_002 | 1 | form | act | PASS | DONE | 9 | 49 | 472 | miss | 5/0/0 of 5 | — |
| exp_001 | 1 | expenses | act | PASS | DONE | 10 | 45 | 508 | miss | 5/0/0 of 5 | — |
| inb_001 | 1 | inbox | act | PASS | DONE | 8 | 60 | 403 | miss | 4/0/0 of 4 | — |
