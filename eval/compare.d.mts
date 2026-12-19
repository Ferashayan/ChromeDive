// Minimal type declarations for eval/compare.mjs, imported by unit tests.
export function wilson95(passed: number, n: number): { low: number; high: number } | null;
export function mulberry32(seed: number): () => number;
export function signTestP(wins: number, losses: number): number | null;
export function pairedLatencyStats(
  baseRecords: unknown[],
  candRecords: unknown[],
  metric: string,
  opts?: { resamples?: number; seed?: number },
): {
  metric: string;
  n: number;
  pairs: Array<{ model: string; task_id: string; repeat: number; base: number; cand: number; delta: number }>;
  meanDelta: number | null;
  medianDelta: number | null;
  ciLow: number | null;
  ciHigh: number | null;
  wins: number;
  losses: number;
  ties: number;
  signTestP: number | null;
};
export function aggregate(records: unknown[]): Map<string, Record<string, unknown>>;
export function compareResults(
  baseline: Record<string, unknown>,
  candidate: Record<string, unknown>,
  opts?: Record<string, unknown>,
): { markdown: string; regressions: unknown[]; improvements: unknown[]; newTasks: string[]; removedTasks: string[]; matchedPairs: number };
export function parseArgs(argv: string[]): { positional: string[]; md: string | null; failOnRegression: boolean; paired: boolean; help: boolean };
