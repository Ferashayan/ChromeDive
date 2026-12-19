import { describe, expect, it } from "vitest";
import {
  LIVE_LOG_MAX_ENTRIES,
  LIVE_LOG_STORAGE_KEY,
  LiveLogStore,
  LONG_FIRST_ACTION_MS,
  LONG_PLAN_MS,
  LONG_RUN_MS,
  RAW_PLAN_MAX_CHARS,
  capLiveLogEntries,
  describeStepForLog,
  formatLiveLogExport,
  isSlowFirstAction,
  isSlowPlan,
  isSlowRun,
  makeLiveLogEntry,
  parseStoredLiveLog,
  sanitizePageForLog,
  summarizeStepsForLog,
  type LiveLogEntry,
  type LiveLogStorage,
} from "@lib/liveLog";

function fakeStorage(): LiveLogStorage & { data: Record<string, unknown> } {
  const data: Record<string, unknown> = {};
  return {
    data,
    async get(key: string) {
      return key in data ? { [key]: data[key] } : {};
    },
    async set(items: Record<string, unknown>) {
      Object.assign(data, items);
    },
    async remove(key: string) {
      delete data[key];
    },
  };
}

describe("sanitizePageForLog", () => {
  it("keeps origin + pathname and strips query/hash", () => {
    expect(sanitizePageForLog("https://shop.example.com/checkout?token=secret#frag")).toBe(
      "https://shop.example.com/checkout",
    );
    expect(sanitizePageForLog("http://127.0.0.1:8080/")).toBe("http://127.0.0.1:8080");
  });

  it("handles empty and non-URL values safely", () => {
    expect(sanitizePageForLog("")).toBeNull();
    expect(sanitizePageForLog(null)).toBeNull();
    expect(sanitizePageForLog("chrome://extensions")).toBe("chrome://extensions");
  });
});

describe("describeStepForLog / summarizeStepsForLog", () => {
  it("describes a step compactly", () => {
    expect(describeStepForLog({ type: "click", targetId: 3, text: null })).toBe("click #3");
    expect(describeStepForLog({ type: "type", targetId: 5, text: "hello" })).toBe(
      'type #5 text="hello"',
    );
    expect(describeStepForLog({ type: "done", targetId: null, text: null })).toBe("done");
    expect(describeStepForLog(null)).toBeNull();
  });

  it("summarizes runtime statuses with the plan's step types", () => {
    const plan = {
      steps: [
        { type: "click", targetId: 3 },
        { type: "done", targetId: null },
      ],
    } as never;
    const summary = summarizeStepsForLog(
      [
        { index: 0, status: "done", reasonCode: "OK" },
        { index: 1, status: "done", reasonCode: "PLAN_COMPLETE" },
      ],
      plan,
    );
    expect(summary).toBe("0:click#3 done(OK) | 1:done done(PLAN_COMPLETE)");
    expect(summarizeStepsForLog([], null)).toBeNull();
  });
});

describe("slow thresholds", () => {
  it("classifies long responses at the configured thresholds", () => {
    expect(isSlowPlan(LONG_PLAN_MS - 1)).toBe(false);
    expect(isSlowPlan(LONG_PLAN_MS)).toBe(true);
    expect(isSlowPlan(null)).toBe(false);
    expect(isSlowFirstAction(LONG_FIRST_ACTION_MS)).toBe(true);
    expect(isSlowFirstAction(100)).toBe(false);
    expect(isSlowRun(LONG_RUN_MS + 1)).toBe(true);
    expect(isSlowRun(Number.NaN)).toBe(false);
  });
});

describe("makeLiveLogEntry", () => {
  it("fills defaults and bounds long fields", () => {
    const entry = makeLiveLogEntry(
      {
        category: "wrong_act",
        kind: "no_visible_change",
        code: "NO_VISIBLE_CHANGE",
        message: "x".repeat(1000),
        prompt: "y".repeat(5000),
        rawPlanJson: "z".repeat(RAW_PLAN_MAX_CHARS + 500),
        detail: "d".repeat(2000),
      },
      new Date("2026-12-19T12:00:00.000Z"),
    );
    expect(entry.at).toBe("2026-12-19T12:00:00.000Z");
    expect(entry.id.length).toBeGreaterThan(0);
    expect(entry.message.length).toBeLessThanOrEqual(300);
    expect(entry.prompt.length).toBeLessThanOrEqual(1000);
    expect(entry.rawPlanJson?.length).toBe(RAW_PLAN_MAX_CHARS);
    expect(entry.detail?.length).toBeLessThanOrEqual(600);
    expect(entry.stepIndex).toBeNull();
    expect(entry.model).toBeNull();
  });
});

describe("parseStoredLiveLog", () => {
  it("round-trips stored entries and ignores corrupt rows", () => {
    const entry = makeLiveLogEntry({ category: "error", kind: "run_error", code: "X" });
    const parsed = parseStoredLiveLog({ version: 1, entries: [entry, { bad: true }, null, "x"] });
    expect(parsed).toHaveLength(1);
    expect(parsed[0]).toEqual(entry);
    expect(parseStoredLiveLog(undefined)).toEqual([]);
    expect(parseStoredLiveLog("not json")).toEqual([]);
  });

  it("accepts a JSON string snapshot", () => {
    const entry = makeLiveLogEntry({ category: "long", kind: "slow_plan", code: "SLOW_PLAN" });
    expect(parseStoredLiveLog(JSON.stringify({ entries: [entry] }))).toHaveLength(1);
  });
});

describe("capLiveLogEntries", () => {
  it("keeps only the newest entries", () => {
    const items = Array.from({ length: LIVE_LOG_MAX_ENTRIES + 5 }, (_, i) => i);
    const capped = capLiveLogEntries(items);
    expect(capped).toHaveLength(LIVE_LOG_MAX_ENTRIES);
    expect(capped[0]).toBe(5);
    expect(capped[capped.length - 1]).toBe(LIVE_LOG_MAX_ENTRIES + 4);
  });
});

describe("LiveLogStore", () => {
  it("appends entries in order, persists to the injected storage and warns", async () => {
    const storage = fakeStorage();
    const warnings: string[] = [];
    const store = new LiveLogStore(
      storage,
      () => new Date("2026-12-19T12:00:00.000Z"),
      (entry) => warnings.push(`${entry.category}/${entry.kind}`),
    );
    await store.append({ category: "error", kind: "run_error", code: "PLANNING_FAILED" });
    await store.append({ category: "wrong_act", kind: "no_visible_change", code: "NO_VISIBLE_CHANGE" });
    const entries = await store.read();
    expect(entries.map((e) => e.kind)).toEqual(["run_error", "no_visible_change"]);
    expect(warnings).toEqual(["error/run_error", "wrong_act/no_visible_change"]);
    expect(storage.data[LIVE_LOG_STORAGE_KEY]).toBeTruthy();
  });

  it("serializes concurrent appends without losing entries", async () => {
    const storage = fakeStorage();
    const store = new LiveLogStore(storage, () => new Date(0), () => {});
    await Promise.all(
      Array.from({ length: 10 }, (_, i) =>
        store.append({ category: "long", kind: `k${i}`, code: "SLOW" }),
      ),
    );
    const entries = await store.read();
    expect(entries).toHaveLength(10);
  });

  it("caps the log at LIVE_LOG_MAX_ENTRIES and clears it", async () => {
    const storage = fakeStorage();
    const store = new LiveLogStore(storage, () => new Date(0), () => {});
    for (let i = 0; i < LIVE_LOG_MAX_ENTRIES + 3; i++) {
      await store.append({ category: "error", kind: `e${i}`, code: "E" });
    }
    const entries = await store.read();
    expect(entries).toHaveLength(LIVE_LOG_MAX_ENTRIES);
    expect(entries[0]?.kind).toBe("e3");
    await store.clear();
    expect(await store.read()).toEqual([]);
  });

  it("never throws when storage fails", async () => {
    const broken: LiveLogStorage = {
      get: async () => {
        throw new Error("no storage");
      },
      set: async () => {
        throw new Error("no storage");
      },
      remove: async () => {
        throw new Error("no storage");
      },
    };
    const store = new LiveLogStore(broken, () => new Date(0), () => {});
    await expect(store.append({ category: "error", kind: "x", code: "X" })).resolves.toBeNull();
    expect(await store.read()).toEqual([]);
    await expect(store.clear()).resolves.toBeUndefined();
  });
});

describe("formatLiveLogExport", () => {
  it("produces pretty JSON with a count", () => {
    const entries: LiveLogEntry[] = [
      makeLiveLogEntry({ category: "error", kind: "run_error", code: "E" }),
    ];
    const parsed = JSON.parse(formatLiveLogExport(entries)) as { count: number; entries: unknown[] };
    expect(parsed.count).toBe(1);
    expect(parsed.entries).toHaveLength(1);
  });
});
