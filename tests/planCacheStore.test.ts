/**
 * R25 cache lane — session-storage persistence controller tests.
 * Covers hydration, debounced/coalesced writes, flush, clear-vs-inflight-write
 * races, clear-during-hydration, and storage failure tolerance.
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  PLAN_CACHE_STORAGE_KEY,
  PlanCache,
  buildPlanCacheKey,
  serializePlanCache,
  type CachedPlan,
  type SerializedPlanCacheEntry,
} from "@lib/llm";
import { PlanCacheStore, type PlanCacheStorage } from "@lib/planCacheStore";
import { AgentPlanSchema } from "@lib/schema";

const plan = AgentPlanSchema.parse({
  steps: [
    {
      type: "done",
      targetId: null,
      text: null,
      instructionAr: "تم",
      instructionEn: "Done",
      riskLevel: "low",
    },
  ],
  mode: "act",
  summary: "Done",
});

const entry = (model = "m1"): CachedPlan => ({
  plan,
  rawJson: JSON.stringify(plan),
  model,
  demo: false,
  usedVisionFallback: false,
  promptTokens: 10,
  completionTokens: 5,
});

function serialized(key: string, lastUsed: number, expiresAt: number): [string, SerializedPlanCacheEntry] {
  return [key, { ...entry(key), expiresAt, lastUsed }];
}

class FakeStorage implements PlanCacheStorage {
  data: Record<string, unknown> = {};
  gets = 0;
  sets = 0;
  removes = 0;
  failGet = false;
  failSet = false;
  failRemove = false;
  /** When set, get() waits for this promise before resolving. */
  getGate: Promise<void> | null = null;
  /** When set, set() waits for this promise before writing. */
  setGate: Promise<void> | null = null;

  async get(key: string): Promise<Record<string, unknown>> {
    this.gets += 1;
    if (this.getGate) await this.getGate;
    if (this.failGet) throw new Error("storage unavailable");
    return key in this.data ? { [key]: this.data[key] } : {};
  }

  async set(items: Record<string, unknown>): Promise<void> {
    this.sets += 1;
    if (this.setGate) await this.setGate;
    if (this.failSet) throw new Error("quota");
    Object.assign(this.data, items);
  }

  async remove(key: string): Promise<void> {
    this.removes += 1;
    if (this.failRemove) throw new Error("storage unavailable");
    delete this.data[key];
  }

  entries(): Record<string, SerializedPlanCacheEntry> {
    const raw = this.data[PLAN_CACHE_STORAGE_KEY];
    if (typeof raw !== "string") return {};
    return (JSON.parse(raw) as { entries: Record<string, SerializedPlanCacheEntry> }).entries;
  }
}

function deferred(): { promise: Promise<void>; resolve: () => void } {
  let resolve!: () => void;
  const promise = new Promise<void>((r) => {
    resolve = r;
  });
  return { promise, resolve };
}

afterEach(() => {
  vi.useRealTimers();
});

describe("PlanCacheStore — hydration", () => {
  it("hydrates live entries from session storage and drops expired ones", async () => {
    const now = 10_000;
    const raw = serializePlanCache([serialized("live", 1, now + 30_000), serialized("dead", 2, now - 1)], {
      now: 1_000,
    });
    const storage = new FakeStorage();
    storage.data[PLAN_CACHE_STORAGE_KEY] = raw;
    const cache = new PlanCache({ now: () => now });
    const store = new PlanCacheStore({ cache, storage, now: () => now });
    await store.ready();
    expect(cache.size).toBe(1);
    expect(cache.get("live")?.model).toBe("live");
    expect(cache.get("dead")).toBeNull();
  });

  it("starts empty and resolves when session storage is unavailable", async () => {
    const storage = new FakeStorage();
    storage.failGet = true;
    const cache = new PlanCache({ now: () => 1_000 });
    const store = new PlanCacheStore({ cache, storage, now: () => 1_000 });
    await expect(store.ready()).resolves.toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("discards a stale snapshot when clear() runs while hydration is in flight", async () => {
    const now = 10_000;
    const storage = new FakeStorage();
    storage.data[PLAN_CACHE_STORAGE_KEY] = serializePlanCache([serialized("stale", 1, now + 30_000)], {
      now: 1_000,
    });
    const gate = deferred();
    storage.getGate = gate.promise;
    const cache = new PlanCache({ now: () => now });
    const store = new PlanCacheStore({ cache, storage, now: () => now });
    const clearing = store.clear();
    gate.resolve();
    await clearing;
    await store.ready();
    expect(cache.get("stale")).toBeNull();
    expect(cache.size).toBe(0);
    expect(storage.data).not.toHaveProperty(PLAN_CACHE_STORAGE_KEY);
  });
});

describe("PlanCacheStore — debounced persistence", () => {
  it("coalesces bursts of schedulePersist() into one write after the debounce", async () => {
    vi.useFakeTimers();
    const now = 1_000;
    const storage = new FakeStorage();
    const cache = new PlanCache({ now: () => now });
    const store = new PlanCacheStore({ cache, storage, now: () => now, debounceMs: 250 });
    await store.ready();
    cache.set("a", entry("a"));
    store.schedulePersist();
    await vi.advanceTimersByTimeAsync(100);
    cache.set("b", entry("b"));
    store.schedulePersist();
    await vi.advanceTimersByTimeAsync(200);
    expect(storage.sets).toBe(0); // debounce restarted
    await vi.advanceTimersByTimeAsync(60);
    expect(storage.sets).toBe(1);
    expect(Object.keys(storage.entries()).sort()).toEqual(["a", "b"]);
  });

  it("persistNow flushes immediately and cancels the pending debounce timer", async () => {
    vi.useFakeTimers();
    const storage = new FakeStorage();
    const cache = new PlanCache({ now: () => 1_000 });
    const store = new PlanCacheStore({ cache, storage, now: () => 1_000, debounceMs: 250 });
    await store.ready();
    cache.set("a", entry("a"));
    store.schedulePersist();
    await store.persistNow();
    expect(storage.sets).toBe(1);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(storage.sets).toBe(1);
  });

  it("skips the write when the cache is empty and swallows storage errors", async () => {
    const storage = new FakeStorage();
    const cache = new PlanCache({ now: () => 1_000 });
    const store = new PlanCacheStore({ cache, storage, now: () => 1_000 });
    await store.ready();
    await store.persistNow();
    expect(storage.sets).toBe(0);

    cache.set("a", entry("a"));
    storage.failSet = true;
    await expect(store.persistNow()).resolves.toBeUndefined();
    // The in-memory cache keeps working after a failed write.
    expect(cache.get("a")?.model).toBe("a");
  });

  it("persists LRU recency from cache.get() so hydration restores the order", async () => {
    let now = 1_000;
    const storage = new FakeStorage();
    const cache = new PlanCache({ maxEntries: 2, now: () => now });
    const store = new PlanCacheStore({ cache, storage, now: () => now });
    await store.ready();
    cache.set("a", entry("a"));
    now = 2_000;
    cache.set("b", entry("b"));
    now = 3_000;
    expect(cache.get("a")?.model).toBe("a"); // touch "a"
    await store.persistNow();
    expect(storage.entries()["a"]!.lastUsed).toBe(3_000);
    expect(storage.entries()["b"]!.lastUsed).toBe(2_000);
    // Restored cache evicts the least-recently-used entry ("b") first.
    now = 4_000;
    const restored = new PlanCache({ maxEntries: 2, now: () => now });
    const store2 = new PlanCacheStore({ cache: restored, storage, now: () => now });
    await store2.ready();
    restored.set("c", entry("c"));
    expect(restored.get("b")).toBeNull();
    expect(restored.get("a")?.model).toBe("a");
  });

  it("serializes concurrent writes so an older snapshot cannot overwrite a newer one", async () => {
    const storage = new FakeStorage();
    const cache = new PlanCache({ now: () => 1_000 });
    const store = new PlanCacheStore({ cache, storage, now: () => 1_000 });
    await store.ready();
    cache.set("a", entry("a"));
    const gate = deferred();
    storage.setGate = gate.promise;
    const first = store.persistNow();
    cache.set("b", entry("b"));
    const second = store.persistNow();
    gate.resolve();
    await Promise.all([first, second]);
    expect(storage.sets).toBe(2);
    // The final stored snapshot is the newer one (contains both entries).
    expect(Object.keys(storage.entries()).sort()).toEqual(["a", "b"]);
  });
});

describe("PlanCacheStore — clear", () => {
  it("cancels a pending debounced write and removes the persisted snapshot", async () => {
    vi.useFakeTimers();
    const storage = new FakeStorage();
    storage.data[PLAN_CACHE_STORAGE_KEY] = serializePlanCache([serialized("old", 1, 99_000)], { now: 1_000 });
    const cache = new PlanCache({ now: () => 1_000 });
    const store = new PlanCacheStore({ cache, storage, now: () => 1_000, debounceMs: 250 });
    await store.ready();
    cache.set("new", entry("new"));
    store.schedulePersist();
    await store.clear();
    expect(cache.size).toBe(0);
    expect(storage.data).not.toHaveProperty(PLAN_CACHE_STORAGE_KEY);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(storage.sets).toBe(0);
    expect(storage.data).not.toHaveProperty(PLAN_CACHE_STORAGE_KEY);
  });

  it("a write already in flight when clear() is called cannot resurrect entries", async () => {
    const storage = new FakeStorage();
    const cache = new PlanCache({ now: () => 1_000 });
    const store = new PlanCacheStore({ cache, storage, now: () => 1_000 });
    await store.ready();
    cache.set("a", entry("a"));
    const gate = deferred();
    storage.setGate = gate.promise;
    const write = store.persistNow(); // starts set(), now blocked on the gate
    await new Promise((r) => setTimeout(r, 0));
    expect(storage.sets).toBe(1); // the write really is in flight
    const clearing = store.clear(); // queued behind the in-flight write
    expect(cache.size).toBe(0);
    gate.resolve();
    await Promise.all([write, clearing]);
    expect(storage.sets).toBe(1);
    expect(storage.removes).toBe(1);
    expect(storage.data).not.toHaveProperty(PLAN_CACHE_STORAGE_KEY);
  });

  it("a queued write that has not started yet is dropped when clear() runs first", async () => {
    const storage = new FakeStorage();
    const cache = new PlanCache({ now: () => 1_000 });
    const store = new PlanCacheStore({ cache, storage, now: () => 1_000 });
    await store.ready();
    cache.set("a", entry("a"));
    const write = store.persistNow(); // queued on a microtask, not started yet
    const clearing = store.clear(); // bumps the epoch first
    await Promise.all([write, clearing]);
    expect(storage.sets).toBe(0);
    expect(storage.data).not.toHaveProperty(PLAN_CACHE_STORAGE_KEY);
  });

  it("swallows a failing remove and still clears memory", async () => {
    const storage = new FakeStorage();
    storage.failRemove = true;
    const cache = new PlanCache({ now: () => 1_000 });
    const store = new PlanCacheStore({ cache, storage, now: () => 1_000 });
    await store.ready();
    cache.set("a", entry("a"));
    await expect(store.clear()).resolves.toBeUndefined();
    expect(cache.size).toBe(0);
  });

  it("after clear(), new entries are cached and persisted normally", async () => {
    const storage = new FakeStorage();
    const cache = new PlanCache({ now: () => 1_000 });
    const store = new PlanCacheStore({ cache, storage, now: () => 1_000 });
    await store.ready();
    cache.set("a", entry("a"));
    await store.clear();
    cache.set("b", entry("b"));
    await store.persistNow();
    expect(Object.keys(storage.entries())).toEqual(["b"]);
  });
});

describe("PlanCacheStore — key round trip", () => {
  it("persists and rehydrates the real cache key for an unchanged request", async () => {
    const key = buildPlanCacheKey({
      url: "https://shop.example.com/cart",
      prompt: "Add to cart",
      mode: "act",
      model: "m1",
      demoMode: false,
      domHash: "0123456789abcdef",
      language: "en",
      promptVersion: "p3",
    });
    const storage = new FakeStorage();
    const cache = new PlanCache({ now: () => 1_000 });
    const store = new PlanCacheStore({ cache, storage, now: () => 1_000 });
    await store.ready();
    cache.set(key, entry("m1"));
    await store.persistNow();

    // Simulate a service-worker restart.
    const cache2 = new PlanCache({ now: () => 2_000 });
    const store2 = new PlanCacheStore({ cache: cache2, storage, now: () => 2_000 });
    await store2.ready();
    expect(cache2.get(key)?.model).toBe("m1");
  });
});
