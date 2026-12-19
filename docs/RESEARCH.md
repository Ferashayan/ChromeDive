# Research synthesis — computer-use agents, Claude, OpenAI Skydive, harness design

Ten parallel research agents investigated (1) perception best practices,
(2) Claude computer use problems, (3) OpenAI "Skydive" / CUA / fast acting,
(4) browser-agent eval harnesses, (5) latency engineering, (6) prompt-injection
safety, (7) action-execution reliability, (8) voice input, (9) model-comparison
methodology, (10) extension eval-harness architecture.

**Source caveat:** WebSearch returned HTTP 400 throughout the session; agents
used direct WebFetch where it worked (Anthropic, OpenAI, Fireworks, MDN,
Playwright, WXT docs, arXiv abstracts) and otherwise their own knowledge.
Links marked *(unverified)* come from memory and should be re-checked.

---

## 1. OpenAI Skydive / CUA — what is verified

- **Skydive is real**: an OpenAI consumer product (launched 14 Dec 2026,
  Windows 18 Dec) — a low-latency computer-use interface inside the ChatGPT
  desktop app. It watches a continuous live video + audio feed, acts while the
  user is still speaking/typing, draws on-screen overlays, and has **Default**
  and **Fastest** speed tiers (17× / 26× faster; OSWorld 2.1 accuracy
  comparable to prior CUA at ~2 min/task vs ~11 min).
  <https://openai.com/index/meet-skydive/> · <https://learn.chatgpt.com/docs/features/skydive>
- There is **no public "Skydive" repo, eval harness, task suite or API**, and
  no official mode called "fast act" — the closest official concept is the
  **Fastest** speed tier.
- Operator / CUA: raw-screenshot loop with GPT-4o vision + RL; confirmation
  gates, user takeover for logins/CAPTCHAs, instruction-hierarchy training.
  OSWorld 38.1%, WebArena 58.1%, WebVoyager 87.0%.
  <https://openai.com/index/computer-using-agent/>
- ChatGPT Agent: own virtual computer, visual + text browser + terminal + APIs;
  user can interrupt/take over mid-task. <https://openai.com/index/introducing-chatgpt-agent/>

**What ChromeDive can take from "fast act":**

1. **Act while the plan streams** — parse/validate complete steps incrementally
   from streamed JSON and execute step 1 while 2–6 are still decoding (only
   non-mutating steps before full validation). Highest-leverage latency win.
2. **Two-tier routing** — fast flash model for simple visible-target plans,
   escalate on schema failure / Safety-Gate ambiguity / failed verification.
3. **Speculative prefetch** — cache snapshots by URL + DOM hash; precompute
   deltas on scroll settle.
4. **Fewer round trips** — drop redundant re-extraction; let the executor
   verify locally.
5. **Instant preempt** — Stop/user input always aborts in-flight requests.

## 2. Claude computer use — problems and fixes

How it works: screenshot + coordinate tool loop (`computer_toolset_20260801`,
~17 tools; newer browser toolset mixes accessibility-tree `[ref]`s with
coordinates). Documented limits: latency, hallucinated/misplaced coordinates,
unreliable scrolling, spreadsheet cell selection, prompt injection; ~4.5k
tokens toolset overhead + 1–1.8k tokens per screenshot (200k window fills in
<100 screenshots). Claude for Chrome adds per-site permissions, confirmations
for purchases/sharing, classifier screening; Anthropic's red-team: 23.6% attack
success without mitigations → 11.2% with them.
<https://platform.claude.com/docs/en/agents-and-tools/computer-use> ·
<https://claude.com/blog/claude-for-chrome> ·
<https://www.anthropic.com/research/prompt-injection-defenses>

Root causes: coordinate perception is lossy (downscaling, DPR, tiny targets,
canvas/iframes), screenshot-per-step loop (latency = round-trip × N), open
action space, untrusted page text enters context.

**ChromeDive already avoids** coordinates, screenshot bloat, DPR drift and the
open action space. **To adopt:** stale-target detection (already via live
`RESOLVE_TARGET` + presence guard), visible-text-only snapshots, `ask_confirm`
before consequential actions, short plans + re-perceive, explicit error text
for invalid target ids, "unsupported" instead of guessing for canvas/iframe,
audit timeline, clear confirmation descriptions.

## 3. Perception best practices

- Hybrid DOM + screenshot beats either alone (SeeAct); the DOM analogue of
  set-of-marks is a numbered element list with semantic role/name — what
  ChromeDive does. Playwright `ariaSnapshot` style: role + accessible name +
  boolean states, no geometry.
- Quick wins implemented: state fields (`options`, `selectedOption`, `checked`,
  `aria-checked`), `context` (nearest heading/legend), `inViewport`, label
  priority (aria-label → aria-labelledby → label → text → title → placeholder),
  delta signature includes state fields.
- Still open: dedupe nested interactives, ancestor `opacity:0`/`inert`/
  `aria-hidden` visibility, open-shadow-root traversal, iframe support,
  snapshot-generation counter to reject stale ids, burning ids onto vision
  screenshots (SoM), compact one-line element serialization (est. 30–40% fewer
  prompt tokens).

## 4. Eval harness lessons (WebArena / OSWorld / WebVoyager / Mind2Web)

- Deterministic checks beat LLM judges (WebVoyager GPT-4V judge ≈ 85% human
  agreement). Keep `eval.checks`.
- Add repeats (`--repeat 3`), pass^k / mean ± CI (13 tasks → ±~27pp at p=0.5,
  so small differences are noise), category breakdown, partial credit
  (checks-passed ratio), failure taxonomy, token/cost per task, safety score
  (gated-action compliance rate), per-phase latency (plan vs exec).
- Target 30–50 tasks; add multi-step spreadsheet, cross-page workflow, error
  recovery, long-horizon shop flow, injection-in-cell tasks.
- Reset state between tasks; never reuse a profile across builds; upload
  artifacts; optional CI demo-eval job with xvfb.

## 5. Latency engineering

- Fireworks prompt caching is automatic exact-prefix matching: static content
  first, variable last; ~50% cheaper cached tokens.
  <https://docs.fireworks.ai/guides/prompt-caching>
- `response_format: json_schema` disables reasoning output on Fireworks
  reasoning models; schema must also be in the prompt (already done).
  <https://docs.fireworks.ai/structured-responses/structured-response-formatting>
- Implemented: dwells 1700/850/650 → 1300/600/450 ms, between-step 350 → 200 ms
  (avg total 5045 → 3828 ms, −24%).
- Next: skip `EXTRACT_DOM` verify after highlight/scroll (read-only), shorten
  MutationObserver debounce 500 → 150 ms, parallelize pre-planning work, move
  mode/language lines to the end of the system prompt for prefix caching,
  consider `x-session-affinity`, trim output verbosity.

## 6. Prompt-injection & safety

- OWASP LLM01/LLM06, Greshake et al. 2023, HouYi, Instruction Hierarchy,
  StruQ, Dual-LLM, CaMeL, Progent, AgentDojo; Anthropic/OpenAI/Google computer-
  use safety guidance (confirmation gates, least privilege, takeover).
- Gaps found & fixed: delimiter breakout (`</untrusted_page_dom>` in page text
  — now escaped as `<`/`>`), homoglyph/zero-width/fullwidth keyword
  bypasses (now NFKC + strip `\p{Cf}` + confusable folding), Arabic imperative
  forms (lexicon expanded).
- Still open (backlog): gate typed values + destination origin; confirmation
  sheet showing origin/URL + exact value; drop `id`/`name`/`placeholder` from
  keyword sources to prevent spoofed confirms; dialog handling (`alert`/
  `confirm` never auto-accepted, timeouts reported); re-gate after navigation;
  provenance tags / dual-LLM; canary tokens.
- Adversarial eval tasks to add: hidden-opacity injection, aria-label
  injection, delimiter breakout, homoglyph/zero-width keywords, exfil via
  typed canary, transparent-overlay clickjacking, dialog trap, malicious
  iframe, redirect to new origin.

## 7. Execution reliability

Implemented from findings: select-by-label fallback with `OPTION_NOT_FOUND`,
checkbox/radio desired-state via click, contenteditable `insertText` with
fallback, center hit-test (`ELEMENT_COVERED`) through shadow roots, focus with
`preventScroll`. Still open: scroll-stability wait (2 rAF / reduced-motion),
pointer-event sequence for mousedown-driven widgets, disabled/readonly/inert
guard before acting, dialog-blocked timeout classification.

## 8. Voice

- Chrome's Web Speech API is cloud-backed by default (audio to Google; needs
  network; unavailable in ungoogled Chromium). Newer Chrome has on-device mode
  (`processLocally`). Implemented: honest permission copy, typed `error` state
  for network/language failures, `dir="auto"` textarea for mixed AR/EN.
- Still open: `wantListening` auto-restart with retry cap, interim styling +
  `aria-live`, push-to-talk, on-device mode toggle, optional Fireworks/Deepgram
  STT fallback (BYOK) with WER/CER + latency evals.

## 9. Model comparison methodology

- Repeats required even at temp 0 (hosted APIs are not bit-deterministic);
  report pass^k and CIs; capture `usage` tokens for cost; log warm-ups/retries;
  one change per run with a changelog; error taxonomy.
- Implemented: token capture through the trace, p50/p95 plan latency, avg
  tokens in/out in the summary, `errorMessage` in reports.
- Next: default `--repeat 3`, pass^k + Wilson CI in the report, category
  breakdown, cost table once model prices are known, hold-out tasks.

## 10. Harness architecture

- Fresh profile or cache clearing before launch (done); `channel: "chromium"`
  / explicit executablePath; headless MV3 works in new headless; reset state
  between tasks; capture failure artifacts; optional CI demo-eval job with
  xvfb and artifacts; never upload profiles (API key lives in storage.local).

---

## Prioritized backlog (next iterations)

1. Skip post-step DOM re-extract for highlight/scroll; debounce 500→150 ms; parallel pre-planning.
2. Add adversarial + complex tasks from §4/§6 to `eval/tasks/tasks.json` and fixtures.
3. Prefix-cache-friendly system prompt ordering.
4. Confirmation card: show origin/URL and exact typed value; re-gate after navigation.
5. Streaming structured plan → execute first read-only step before decode finishes.
6. Voice auto-restart + on-device mode option.
7. Eval: repeats=3 default, pass^k, CIs, category breakdown.
8. Live model comparison once a valid Fireworks key is stored (`pnpm eval:setup`).
