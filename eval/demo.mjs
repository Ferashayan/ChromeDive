// Keyless local demo eval: builds the test-only eval extension (adds
// host_permissions ["http://127.0.0.1/*"] for fixtures only), then runs the
// Demo Mock suite against a throwaway Chromium profile.
//
// Usage:
//   pnpm eval:demo
//   pnpm eval:demo --headed --tasks shop_001,sheet_001
//
// Extra arguments are forwarded to eval/run.mjs BEFORE the defaults below, so
// they override them (run.mjs uses the first occurrence of each flag), e.g.
// `--tag`, `--out-dir`, `--repeat`, `--tasks`, `--fail-under`, `--headed`.
// The runner requires the profile directory to exist before it starts; this
// wrapper creates a fresh temp directory for it (and leaves the report in a
// sibling `results/` directory under the same temp root).

import { spawnSync } from "node:child_process";
import { existsSync, mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const EXT_DIR = "eval/.output-evaltest/chrome-mv3";
const WXT_BIN = resolve(ROOT, "node_modules", "wxt", "bin", "wxt.mjs");

function runNode(args) {
  const res = spawnSync(process.execPath, args, { cwd: ROOT, stdio: "inherit" });
  if (res.error) throw res.error;
  return res.status ?? 1;
}

if (!existsSync(WXT_BIN)) {
  console.error(`wxt not found at ${WXT_BIN}. Run \`pnpm install\` first.`);
  process.exit(1);
}

console.log("Building test-only eval extension (wxt.evaltest.config.ts)…");
const buildStatus = runNode([WXT_BIN, "build", "-c", "wxt.evaltest.config.ts"]);
if (buildStatus !== 0) process.exit(buildStatus);

const tmpRoot = mkdtempSync(join(tmpdir(), "chromedive-eval-demo-"));
const profileDir = join(tmpRoot, "profile");
const outDir = join(tmpRoot, "results");
mkdirSync(profileDir, { recursive: true });

const forwarded = process.argv.slice(2);
const defaults = [
  "--demo",
  "--repeat",
  "1",
  "--ext",
  EXT_DIR,
  "--profile",
  profileDir,
  "--out-dir",
  outDir,
  "--tag",
  "demo-sanity",
];

let exitCode = 1;
try {
  exitCode = runNode([resolve(ROOT, "eval", "run.mjs"), ...forwarded, ...defaults]);
} finally {
  // The throwaway profile is safe to delete; reports stay under tmpRoot/results.
  try {
    rmSync(profileDir, { recursive: true, force: true });
  } catch {
    /* best effort */
  }
}
process.exit(exitCode);
