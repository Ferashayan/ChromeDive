# ChromeDive eval run — probe-key-error3

Tasks: 1 · Runs: 1

## Summary per model

| Model | Passed | Pass rate | Avg plan latency | Avg total time | Timeouts | Errors |
| --- | --- | --- | --- | --- | --- | --- |
| accounts/fireworks/models/deepseek-v4p1-flash | 0/1 | 0% | — ms | 618 ms | 0 | INVALID_API_KEY×1 |

## Per-task results

### accounts/fireworks/models/deepseek-v4p1-flash

| Task | Category | Mode | Result | Terminal | Plan ms | Total ms | Steps (done/blocked/skipped) | Confirmations |
| --- | --- | --- | --- | --- | --- | --- | --- | --- |
| sheet_001 | spreadsheet | act | FAIL | ERROR (INVALID_API_KEY) | — | 618 | 0/0/0 of 0 | — |

## Failed checks

- **accounts/fireworks/models/deepseek-v4p1-flash / sheet_001** — B2 = 120 (expr=false); B3 = 80 (expr=false); B4 total = 200 (expr=false); plan reached DONE (got "ERROR") [INVALID_API_KEY: Fireworks rejected the API key or model access (401/403) (Fireworks rejected the API key or model access (HTTP 401): The API key you provided is invalid.. Check the key and model in Settings.). Check the key and model in Settings.]
