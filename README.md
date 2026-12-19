# ChromeDive

[![CI](https://github.com/Ferashayan/ChromeDive/actions/workflows/ci.yml/badge.svg)](https://github.com/Ferashayan/ChromeDive/actions/workflows/ci.yml)

**Privacy-first visual co-pilot and guarded browser agent** — a Manifest V3 Chrome extension built with **WXT**, **React 19**, **TypeScript (strict)**, **Tailwind CSS v4**, and **Zod v4**.

ChromeDive watches the current page through a deterministic DOM snapshot, asks a Fireworks-hosted LLM for a **strictly structured JSON plan** (never code, never selectors), draws the guidance directly on the page inside an isolated Shadow DOM overlay, and — in **Act for Me** mode — executes each step only after a deterministic **Safety Gate** approves it.

---

## Quick start — 2-minute unpacked install

```bash
pnpm install          # installs deps and runs `wxt prepare`
pnpm build            # outputs .output/chrome-mv3
```

1. Open `chrome://extensions` in Chrome (or any Chromium browser).
2. Toggle **Developer mode** ON (top-right).
3. Click **Load unpacked** and select the generated folder:
   ```
   .output/chrome-mv3
   ```
4. Pin **ChromeDive** to the toolbar. Click its icon on any regular website — the Side Panel opens.
5. **Demo Mock Mode is ON by default** — type a goal (e.g. *"Find the search box and type running shoes"*) and press **Plan it** to preview the full `Guide Me → Act for Me → Safety Gate` flow with **no API key**.
6. For live plans: open the ⚙️ Settings drawer, paste your **Fireworks API key** (stored only in `chrome.storage.local`), and turn **Demo Mock Mode** OFF.

> Tip: Clicking the toolbar icon opens the Side Panel (`sidePanel.open`) and grants `activeTab` for that tab. While `activeTab` is live the Side Panel shows **Grant access to this site** (`chrome.permissions.request`). Granting it adds a persistent optional host permission for that origin so ChromeDive can inject on subsequent navigations and other tabs of that site without needing a fresh user gesture. Without it, `activeTab` still covers the action that opened the panel.
>
> Because the manifest intentionally has no `tabs` permission, Chrome only reveals the active tab's URL while `activeTab` or a host permission is live. If ChromeDive cannot see the URL, it shows a hint to click the toolbar icon first instead of a non-working Grant button. Host patterns are built from protocol + hostname only (Chrome match patterns do not accept ports), so `http://127.0.0.1/*` covers every port on that host.

---

## What it does

| Mode | Behaviour |
| --- | --- |
| **Guide Me** (`guide`) | Draws a pulsing ring, SVG arrow, and bilingual callout on the page. `click` and `type` are **hard-locked** and refused unconditionally by both the Safety Gate and the executor. |
| **Act for Me** (`act`) | Runs `highlight` / `scroll` freely; `click` and `type` execute only when the deterministic Safety Gate returns `allow`. Anything sensitive pauses in `AWAITING_CONFIRM` with an amber/red pulsing ring on the page and an approval card in the Side Panel. |

**The Safety Gate always forces `AWAITING_CONFIRM`** (amber/red ring + Side Panel approval card with **Approve Step / Skip / Cancel Plan**) when any of these is true:

- `step.type === "ask_confirm"` or `step.riskLevel === "high"`;
- the live target is hidden, disabled, or a password / payment field (password & credit-card fields are **hard-blocked** from reading *and* typing — typing returns `block`, clicking a sensitive field requires confirmation);
- the live target's visible text, `aria-label`, `title`, `name`, `id`, or `placeholder` matches sensitive English **or** Arabic keywords:
  `delete, remove, destroy, send, submit, publish, pay, purchase, checkout, buy, transfer, confirm, revoke`
  · `حذف، إزالة، إرسال، نشر، دفع، شراء، تحويل، تأكيد، إلغاء نهائي`.

The model's own `riskLevel` is **never trusted alone** — `evaluateSafetyGate()` re-reads live element metadata from the page right before execution.

---

## Architecture

```mermaid
flowchart LR
    subgraph Panel["Side Panel (React 19 + Tailwind v4)"]
        UI["Mode switcher · Prompt · Voice<br/>Settings (BYOK) · Confirm card · JSON trace"]
    end

    subgraph BG["MV3 Service Worker (background.ts)"]
        FSM["State machine<br/>IDLE → PERCEIVING → PLANNING<br/>→ AWAITING_CONFIRM → EXECUTING<br/>→ VERIFYING → DONE | ERROR"]
        GATE["evaluateSafetyGate()<br/>deterministic · pure"]
        LLM["llm.ts — Fireworks client<br/>json_schema strict · &lt;untrusted_page_dom&gt;<br/>Demo Mock Mode · optional Vision fallback"]
    end

    subgraph Tab["Active Tab (runtime-injected content script)"]
        EXT["domExtractor.ts<br/>visible interactive snapshot<br/>WeakRef registry · masked fields"]
        EXE["executor.ts<br/>scroll · highlight · click · React-safe type"]
        OVL["overlay.tsx<br/>Shadow DOM · rAF tracking<br/>px-only typography · AR/EN"]
    end

    FW["Fireworks API<br/>api.fireworks.ai"]

    UI -- "Zod-validated messages" --> FSM
    FSM -- "GET_STATE / STATE_SNAPSHOT" --> UI
    FSM -- "EXTRACT_DOM / RESOLVE_TARGET" --> EXT
    EXT -- "DOM snapshot / DOM delta (MutationObserver, 500ms)" --> FSM
    FSM -- "generatePlan()" --> LLM
    LLM -- "HTTPS (no CORS)" --> FW
    FSM -- "step + live metadata" --> GATE
    GATE -- "allow / require_confirm / block" --> FSM
    FSM -- "EXECUTE_ACTION / SHOW_STEP" --> EXE
    EXE --> OVL
```

### Message flow (happy path)

1. **Side Panel → Background**: `RUN_PROMPT { prompt, mode }`.
2. **Background** finds the active tab, rejects restricted URLs (`chrome://`, `chrome-extension://`, `edge://`, `about:`, DevTools, Chrome Web Store), and lazily injects `/content-scripts/content.js` with `browser.scripting.executeScript` (after a `PING` to avoid double-injection).
3. **Content → Background**: full DOM snapshot (`EXTRACT_DOM`) — visible interactive elements only, capped at 80, values never included, password/card fields flagged.
4. **Background → Fireworks**: `response_format: json_schema (strict)` with the `AgentPlanSchema` JSON Schema, page DOM wrapped in `<untrusted_page_dom>`.
5. **Background** re-validates the response with Zod v4 (`AgentPlanSchema.safeParse`) and normalises `plan.mode` to the active mode.
6. For each step: resolve target → `evaluateTargetPresence()` → `evaluateSafetyGate()` → `allow` executes, `require_confirm` pauses in `AWAITING_CONFIRM`, `block` records the reason and skips.
7. After each executed step the worker re-extracts the DOM (`VERIFYING`) and moves on. `DONE` clears the overlay.

---

## Security model

| Guarantee | How it is enforced |
| --- | --- |
| **Zero dynamic code** | The LLM can only return JSON matching `AgentPlanSchema` (`z.strictObject` everywhere; `additionalProperties: false` in the exported JSON Schema). No `eval`, `new Function`, `innerHTML`, or `dangerouslySetInnerHTML` in project code. The overlay renders React text nodes only. |
| **No injected selectors/coordinates** | The plan references only `targetId` integers that exist in the in-memory `WeakRef<HTMLElement>` registry. Coordinates are recomputed live in the content script every animation frame. |
| **Deterministic Safety Gate** | `src/lib/safetyGate.ts` is pure (zero Chrome/DOM deps), unit-tested, and runs **after** Zod validation and **before** every mutation, using live metadata read from the page. |
| **Guide mode hard lock** | `evaluateSafetyGate()` returns `block` (`GUIDE_MODE_LOCK`) for `click`/`type` in `guide` mode, and `executor.ts` (`guardMode` + `executeStep`) refuses them again independently. |
| **Sensitive fields** | `domExtractor.ts` never reads or emits input values; password and `cc-*` / `current-password` / `new-password` fields are flagged `valueMasked` and hard-blocked from typing. |
| **Prompt injection boundary** | Page text is serialised as data inside `<untrusted_page_dom>…</untrusted_page_dom>`; the system prompt explicitly instructs the model to treat it as inert UI data and ignore any instructions inside it. |
| **Least privilege MV3** | Required permissions: `activeTab`, `scripting`, `sidePanel`, `storage` only. No `chrome.debugger`/CDP, no `tabs`, no `<all_urls>` in required permissions, no manifest `content_scripts`. `optional_host_permissions: ["http://*/*", "https://*/*"]` is requested per-origin from the panel via `chrome.permissions.request`. |
| **BYOK / no backend** | Fireworks calls run from the Service Worker. The API key lives only in `chrome.storage.local`, is never bundled, and no `.env` is required. Demo Mock Mode works with no key at all. |
| **Message boundary validation** | Every `runtime.sendMessage` / `tabs.sendMessage` payload is parsed with a Zod discriminated union (`SidepanelToBgMessage`, `BgToContentMessage`, `ContentToBgMessage`, `BgToSidepanelMessage`). |

---

## MV3 platform limits (explicit)

- **`activeTab` scope** — Without the optional host grant, ChromeDive can only touch the page after the user invokes the extension (clicking the toolbar icon that opens the Side Panel). The **Grant access to this site** button upgrades that origin to persistent optional access so later navigations work too.
- **`event.isTrusted === false`** — Programmatic clicks from a content script (`el.click()`) dispatch synthetic events with `isTrusted === false`. Most sites accept them, but some security-sensitive widgets and anti-bot flows ignore untrusted input. ChromeDive deliberately never uses `chrome.debugger`/CDP to forge trusted events.
- **Restricted pages** — `chrome://*`, `edge://*`, `about:*`, `chrome-extension://*`, `devtools://*`, `view-source:*`, and the Chrome Web Store cannot be scripted. ChromeDive shows a clear bilingual error (`RESTRICTED_URL`) instead of failing silently.
- **Cross-origin iframes** — The snapshot and executor operate in the top-level document only; elements inside cross-origin `<iframe>`s are not visible to the content script.
- **Closed Shadow DOM / `<canvas>`** — Elements inside closed shadow roots or drawn on `<canvas>` cannot be inspected. Enable **Vision fallback** in Settings to let the worker capture the visible tab (`chrome.tabs.captureVisibleTab`, JPEG 70%) and send it to the vision-capable `accounts/fireworks/models/glm-5p3-flash`.
- **Service worker lifetime** — The MV3 worker may be suspended between messages; orchestration state is kept in memory for the active plan and the Side Panel re-syncs via `GET_STATE`.

---

## Fireworks integration

- Endpoint: `https://api.fireworks.ai/inference/v1/chat/completions` (called from the background worker, bypassing page CORS).
- Default model: `accounts/fireworks/models/deepseek-v4p1-flash`.
- Optional vision fallback: `accounts/fireworks/models/glm-5p3-flash` (only when the toggle is ON, the DOM has no match or the prompt is visual, and a tab screenshot was captured).
- Structured output: `response_format: { type: "json_schema", json_schema: { name: "agent_plan", strict: true, schema } }` where `schema` comes from Zod v4's native `z.toJSONSchema(AgentPlanSchema, { target: "draft-7" })`, hardened so every object has `additionalProperties: false` and a full `required` list. The same schema is echoed in the system prompt.
- Note: on Fireworks reasoning models, `response_format: json_schema` disables reasoning output — intentional here for low-latency action planning.
- Truncation is checked explicitly (`choice.finish_reason === "length"` → `TRUNCATED` error) instead of failing silently on malformed JSON.
- Errors are surfaced as clear user-facing codes: `INVALID_API_KEY` (401/403), `RATE_LIMITED` (429), `TIMEOUT` (25 s `AbortController`), `NETWORK_ERROR`, `TRUNCATED`, `SCHEMA_INVALID`, `HTTP_ERROR`.
- **Demo Mock Mode** generates deterministic, schema-valid plans from the live DOM (matching prompt keywords, and deliberately including a sensitive-looking button that triggers the Safety Gate by keyword alone). It is clearly labelled `DEMO MOCK` in the Side Panel and JSON trace.

---

## Project structure

```text
chromedive/
├── wxt.config.ts                 # MV3 least-privilege manifest + Tailwind v4 plugin
├── tsconfig.json                 # strict TS, extends .wxt/tsconfig.json
├── vitest.config.ts
├── public/icon/                  # 16/32/48/128 px icons
├── entrypoints/
│   ├── background.ts             # Orchestrator FSM + Fireworks client + lazy injection
│   ├── content.ts                # Runtime-injected content script (registration: "runtime")
│   ├── sidepanel/
│   │   ├── index.html
│   │   ├── main.tsx
│   │   ├── App.tsx               # Mode toggle, voice, BYOK settings, confirm card, trace
│   │   └── style.css             # Tailwind v4 (@import "tailwindcss";)
│   └── permission/
│       ├── index.html            # Unlisted /permission.html — one-time mic prompt
│       └── main.ts
├── src/
│   ├── components/               # Header, ModeSwitcher, PromptComposer, StepsTimeline,
│   │                             # ConfirmCard, JsonTrace, ErrorBanner, SettingsDrawer
│   ├── types/speech.d.ts         # Minimal Web Speech API typings
│   └── lib/
│       ├── schema.ts             # Zod v4 schemas, JSON Schema export, message contracts
│       ├── safetyGate.ts         # Pure deterministic policy engine (EN/AR keywords)
│       ├── llm.ts                # Fireworks client + Demo Mock Mode + prompts
│       ├── domExtractor.ts       # Snapshot, WeakRef registry, masking, MutationObserver deltas
│       ├── executor.ts           # scroll / highlight / click / React-safe type
│       ├── overlay.tsx           # Shadow DOM overlay (ring, SVG arrow, RTL/LTR callout)
│       ├── overlay.css           # px-only overlay styles
│       └── i18n.ts               # AR/EN UI dictionary
└── tests/                        # Vitest: schema, safetyGate, llm/demo
```

---

## Scripts

| Command | What it does |
| --- | --- |
| `pnpm dev` | WXT dev server with HMR |
| `pnpm build` | Production build → `.output/chrome-mv3` |
| `pnpm zip` | Production build + distribution zip (`.output/chromedive-<version>-chrome.zip`) |
| `pnpm typecheck` | `tsc --noEmit` (strict) |
| `pnpm test` | `vitest run` — schema, Safety Gate, Demo Mock tests |
| `pnpm eval -- --demo` | Keyless eval baseline with Demo Mock plans against the production build (see [Evaluation](#evaluation)) |
| `pnpm eval:demo` | Builds the test-only eval extension and runs the keyless Demo Mock suite (`--repeat 1`) against a throwaway Chromium profile; extra flags (e.g. `--headed`, `--tasks`, `--fail-under`) are forwarded to `eval/run.mjs` |
| `pnpm eval:setup` | One-time headed window to store the Fireworks key in the eval profile and grant `http://127.0.0.1/*` |
| `pnpm eval -- --models m1,m2 --tag <name>` | Live model-vs-model eval run (key read from the eval profile, never from env) |

### Continuous integration

`.github/workflows/ci.yml` runs on every push to `master`/`main`, on pull requests, and on manual dispatch:

1. `pnpm install --frozen-lockfile` (Node 22, pnpm pinned via `packageManager`)
2. `pnpm typecheck` (strict `tsc --noEmit`)
3. `pnpm test` (Vitest)
4. `pnpm build` (WXT production build)
5. `pnpm zip` — packages the production build into `.output/chromedive-<version>-chrome.zip`
6. A manifest guard script that fails the build if required permissions drift from `["activeTab","scripting","sidePanel","storage"]`, `tabs` / `<all_urls>` / `chrome.debugger` / auto-registered `content_scripts` appear, `host_permissions` is added to the production manifest, `side_panel.default_path` changes, or any expected asset (`permission.html`, `sidepanel.html`, `background.js`, `content-scripts/content.js` + `.css`) is missing
7. Uploads `.output/chrome-mv3` as the `chromedive-chrome-mv3` workflow artifact and `.output/*.zip` as the `chromedive-zip` artifact (both `if-no-files-found: error`, 14-day retention)

A second job, `eval-demo` (`needs: verify`), smoke-tests the evaluation harness on Linux: it installs Playwright's Chromium, builds the test-only extension (`wxt build -c wxt.evaltest.config.ts`, which adds `host_permissions: ["http://127.0.0.1/*"]`), runs a second manifest guard that verifies the evaltest manifest has exactly those `host_permissions`, exactly the four production permissions, no `<all_urls>` / `debugger` / `tabs` / auto-registered `content_scripts`, and the same assets (so the test-only build can never drift into the production config), then runs `node eval/run.mjs --demo` headlessly against the local fixtures and uploads `eval/results/ci-demo-*.{json,md}` as the `eval-demo-report` artifact (`if: always()`, 14-day retention). Demo Mock is not goal-aware, so some tasks are expected to fail; the runner still exits 0 without `--fail-under`, and the job therefore gates on the harness running, not on the demo pass rate.

---

## Evaluation

ChromeDive ships a small, offline, reproducible browser-agent benchmark modeled on WebArena / OSWorld: 27 tasks across spreadsheet, shop, form, prompt-injection, tricky-DOM, clickjacking and dialog fixtures, driven through the real Side Panel message protocol in a Playwright-launched Chromium.

- **[`eval/README.md`](eval/README.md)** — task format, check types, CLI flags, metrics and how to run the harness.
- **[`docs/EVAL_LOG.md`](docs/EVAL_LOG.md)** — every experiment iteration: hypothesis → change → measurement (pass rate, plan latency, total time, Safety Gate confirmations).
- **[`docs/RESEARCH.md`](docs/RESEARCH.md)** — research synthesis that motivates the tasks and iteration roadmap.

### Workflow

```bash
pnpm build                                  # production build → .output/chrome-mv3
pnpm eval:setup                             # one-time, headed: paste the Fireworks key in the
                                            # Side Panel Settings and click "Grant access to this site"
pnpm eval -- --demo                         # keyless Demo Mock baseline (no key needed)
pnpm eval:demo                              # test-only build + demo baseline on a throwaway profile (no setup)
pnpm eval -- --models accounts/fireworks/models/deepseek-v4p1-flash,accounts/fireworks/models/glm-5p3-flash --tag models-v1
```

1. **Setup** — `pnpm eval:setup` opens a headed Chromium with a dedicated, git-ignored profile (`eval/.profile/`). The Fireworks API key is written through the extension's own Settings drawer into `chrome.storage.local`; it is never read from the repo or environment.
2. **Baseline** — `--demo` runs all tasks with Demo Mock plans (deterministic, keyless) to verify the harness and establish a latency/safety baseline.
3. **Model comparison** — pass a comma-separated `--models` list and a `--tag`; the runner repeats every task per model and writes `eval/results/<tag>.json` + `.md` with pass rate, plan-latency p50/p95, avg total time, tokens, timeouts, error codes, step statuses and Safety Gate confirmations per model. Use `--repeat N`, `--tasks id1,id2` and `--headed` to drill down.

CI runs the keyless `--demo` smoke test on every push/PR (see [Continuous integration](#continuous-integration)); live model runs are done locally because the key lives only in the eval profile.

---

## Testing checklist (manual)

1. Load `.output/chrome-mv3` unpacked; click the icon on a normal website.
2. With **Demo Mock Mode ON** and **Guide Me**: plan → cyan ring + arrow + bilingual callout; any `click`/`type` steps are refused (`GUIDE_MODE_LOCK`).
3. Switch to **Act for Me** and plan again: the input is filled with demo text via the native value setter, the primary button is clicked, then the sensitive button pauses with an amber/red pulsing ring and the Safety Gate card (`SENSITIVE_KEYWORD`). Try **Approve**, **Skip**, and **Cancel**.
4. Open **Inspect JSON trace** to see the Zod-validated plan, DOM element count, latency, and model.
5. Add a Fireworks API key and turn Demo Mock Mode OFF for live plans.
6. Try a `chrome://` page — expect the `RESTRICTED_URL` error. Try a site without host access → **Grant access to this site**.
7. Toggle **AR** language: the panel switches to RTL and the overlay callouts stay bilingual.

---

## Fireworks Nexus build disclosure

> **[FILL IN]** — Hackathon judges: replace this block with your Fireworks Nexus build/usage disclosure before submitting (e.g. which Nexus components, credits, or tooling were used during development).

- Project:
- Fireworks Nexus components / credits used:
- Models exercised during development:
- Notes:

---

## Privacy

- No backend, no analytics, no telemetry.
- Page content is sent to Fireworks **only** when Demo Mock Mode is OFF and the user runs a plan.
- Password and payment card field values are never read, never included in snapshots, and never typed into.
- API keys are stored only in `chrome.storage.local` on the user's device.
