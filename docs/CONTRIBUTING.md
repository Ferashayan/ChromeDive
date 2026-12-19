# Contributing to ChromeDive

Thanks for helping improve ChromeDive. This guide covers local setup, the
verification workflow, the hard coding constraints that keep the extension safe
to ship, and commit/PR conventions.

## Development setup

Requirements: **Node 22**, **pnpm 10** (pinned in `package.json` via
`packageManager`), and a Chromium browser for manual testing and evals.

```bash
pnpm install        # installs deps and runs `wxt prepare` (generates .wxt/)
pnpm dev            # WXT dev server with HMR (load .output/chrome-mv3 unpacked)
```

Project layout is documented in the [README](../README.md#project-structure):
`entrypoints/` holds the MV3 entrypoints (background worker, runtime-injected
content script, Side Panel, permission page), `src/lib/` holds pure/testable
logic and schemas, `src/components/` holds Side Panel React components,
`tests/` holds Vitest suites, `eval/` holds the offline benchmark and `docs/`
holds research, the experiment log and the results index.

## Scripts

| Command | Purpose |
| --- | --- |
| `pnpm dev` | WXT dev server with HMR |
| `pnpm build` | Production build → `.output/chrome-mv3` |
| `pnpm zip` | Production build + store-ready zip in `.output/` |
| `pnpm typecheck` | `tsc --noEmit` (strict) |
| `pnpm test` | `vitest run` (unit tests) |
| `pnpm test:watch` | Vitest watch mode |
| `pnpm eval -- --demo` | Keyless Demo Mock eval against the production build |
| `pnpm eval:demo` | Test-only eval build + keyless demo run on a throwaway profile |
| `pnpm eval:setup` | One-time headed profile setup for live runs (stores the key in `chrome.storage.local`) |
| `pnpm eval -- --models m1,m2 --tag <name>` | Live model-vs-model eval (local only) |

## Test and eval workflow

Before opening a PR, run the same gates as CI (`.github/workflows/ci.yml`):

```bash
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm zip
```

For changes that touch runtime behaviour, also run the keyless browser eval:

```bash
pnpm exec wxt build -c wxt.evaltest.config.ts
mkdir -p <tempdir>
node eval/run.mjs --demo --repeat 1 \
  --ext eval/.output-evaltest/chrome-mv3 \
  --profile <tempdir> --tag <your-tag>
```

- Current baseline: **31 tasks, 29/31 Demo Mock pass, avg ~1993 ms, 0 timeouts**
  (`eval/results/tournament-r2-final.md`). Don't regress it silently; if a
  change legitimately moves the baseline, say so in the PR and update
  `docs/EVAL_LOG.md` and `docs/RESULTS.md`.
- **Do not commit ad-hoc eval reports** (`r3-*`, personal tags). Only the
  curated iteration reports in `eval/results/` are committed; CI uploads its
  own `ci-demo-*` reports as artifacts.
- Never commit `eval/.profile/`, `.output/`, `eval/.output-evaltest/`,
  `node_modules/`, API keys or any browser profile.
- **Live model runs** need a valid Fireworks key pasted through
  `pnpm eval:setup` into the git-ignored eval profile. Keys are never read from
  the repo or environment, and CI never uses one.
- The eval build (`wxt.evaltest.config.ts`) adds only
  `host_permissions: ["http://127.0.0.1/*"]`. Never load it as the product and
  never copy that permission into `wxt.config.ts`.

### Unit tests

- Pure logic (Safety Gate, injection scanner, schema, LLM prompt/Demo Mock/SSE
  parsing, DOM extraction helpers, executor guards) must be unit-tested in
  `tests/` without Chrome APIs.
- Add tests alongside behaviour changes; keep the suite fast and deterministic
  (no network, no real timers where avoidable).

## Coding constraints

These are non-negotiable for extension source (`entrypoints/`, `src/`):

1. **Strict TypeScript.** `strict` is on; no `any` escapes, no non-null
   assertions without cause, no `@ts-ignore`. `pnpm typecheck` must pass.
2. **No dynamic code.** No `eval`, `new Function`, `setTimeout`/`setInterval`
   with string bodies, `innerHTML`, `outerHTML`, `insertAdjacentHTML`, or
   `dangerouslySetInnerHTML`. The overlay renders React text nodes only; the
   model returns JSON validated by `AgentPlanSchema` (`z.strictObject`), never
   code or selectors.
3. **Schemas at every boundary.** All `runtime.sendMessage` /
   `tabs.sendMessage` payloads, storage reads (settings, run history) and LLM
   output go through Zod v4 schemas in `src/lib/schema.ts`. Keep
   `additionalProperties: false` in the exported JSON Schema and update
   `getAgentPlanJsonSchema()` when the plan schema changes.
4. **Safety Gate stays pure and authoritative.** `src/lib/safetyGate.ts` must
   have zero Chrome/DOM dependencies and remain the single place that decides
   `allow` / `require_confirm` / `block`. The model's `riskLevel` is never
   trusted alone. Guide mode's `click`/`type` lock must be enforced in both the
   gate and the executor. Sensitive-field values are never read, emitted or
   typed.
5. **Permissions policy (least privilege MV3).** Required permissions are
   exactly `["activeTab", "scripting", "sidePanel", "storage"]`. No `tabs`, no
   `<all_urls>`, no `chrome.debugger`/CDP, no `host_permissions` in the
   production manifest, no auto-registered `content_scripts` (the content
   script is `registration: "runtime"` and lazily injected), and
   `optional_host_permissions` stays `["http://*/*", "https://*/*"]`.
   `side_panel.default_path` stays `sidepanel.html`.
6. **Manifest guards must pass.** CI runs a guard on the production manifest
   and a second guard on the evaltest manifest (exactly
   `host_permissions: ["http://127.0.0.1/*"]`, same four permissions, no
   `<all_urls>`/`debugger`/`tabs`/auto `content_scripts`, same asset list). Do
   not weaken or bypass them; if a new asset is required, update the guard in
   the same PR with justification.
7. **No untrusted text becomes instructions.** Page text stays inside
   `<untrusted_page_dom>` with `<`/`>` escaped; `scanForInjection()` warnings
   are informational and must not silently change a plan.
8. **Bilingual UI.** User-facing strings live in `src/lib/i18n.ts` (`EN` and
   `AR`) and must be added to both dictionaries; keep RTL and `dir="auto"`
   support working.
9. **Privacy.** No analytics, telemetry or backend. Only `chrome.storage.local`
   for settings/history; nothing leaves the device unless the user runs a live
   plan with Demo Mock Mode off.

## Commit and PR conventions

- **Branch** off `master`; never push directly to `master`.
- **Commit messages**: short imperative subject, optionally prefixed with the
  area or tournament scope, e.g. `r2/5-injection-scan: deterministic EN/AR
  injection scanner` or `docs: update README architecture`. Keep one logical
  change per commit; explain *why* in the body when it isn't obvious.
- **PRs** should state: what changed, which constraints above are affected
  (permissions, schemas, Safety Gate, prompt), verification commands run and
  their results, and any change to the eval baseline. Include before/after
  metrics for performance, accuracy or safety changes, and note explicitly when
  a number is Demo Mock (offline) rather than live-model.
- **Never commit** secrets, API keys, `eval/.profile/`, build output or
  ad-hoc eval reports. Never claim live-model accuracy that has not been
  measured with a valid key.
- Keep PRs small and reviewable; docs-only changes should still run
  `pnpm typecheck` and `pnpm test` and must not touch extension source.
