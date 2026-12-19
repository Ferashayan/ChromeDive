/**
 * Session-storage persistence for the in-memory {@link PlanCache}.
 *
 * The MV3 service worker can be suspended at any time, so the cache snapshot
 * is mirrored to `chrome.storage.session` (memory-backed; cleared on browser
 * restart — never `storage.local`). This controller owns everything about that
 * mirror and is decoupled from `chrome.*` through a tiny storage interface so
 * the ordering/race guarantees below can be unit-tested:
 *
 *  - Hydration runs once at construction; lookups await `ready()`. If the cache
 *    is cleared while hydration is still in flight, the stale snapshot is
 *    discarded instead of repopulating the cache.
 *  - Saves are debounced (coalesced) and run through a serial queue, so an
 *    older snapshot can never overwrite a newer one.
 *  - `clear()` bumps an epoch, cancels a pending debounce and is queued behind
 *    any in-flight write: a slow `storage.set` that started before the clear
 *    can never leave entries behind in session storage after it.
 *  - Storage failures (unavailable API, quota) are swallowed — the in-memory
 *    cache keeps working for the lifetime of the worker.
 */
import {
  PLAN_CACHE_STORAGE_KEY,
  PlanCache,
  deserializePlanCache,
  serializePlanCache,
} from "./llm";

/** Minimal subset of `chrome.storage.session` used by the plan-cache mirror. */
export interface PlanCacheStorage {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
  remove(key: string): Promise<void>;
}

export const PLAN_CACHE_SAVE_DEBOUNCE_MS = 250;

export interface PlanCacheStoreOptions {
  cache: PlanCache;
  storage: PlanCacheStorage;
  now?: () => number;
  debounceMs?: number;
}

export class PlanCacheStore {
  private readonly cache: PlanCache;
  private readonly storage: PlanCacheStorage;
  private readonly now: () => number;
  private readonly debounceMs: number;
  private saveTimer: ReturnType<typeof setTimeout> | null = null;
  /** Bumped by `clear()`; queued writes from an older epoch are dropped. */
  private epoch = 0;
  /** Serializes storage writes/removes so they land in call order. */
  private queue: Promise<void> = Promise.resolve();
  private readonly readyPromise: Promise<void>;

  constructor(opts: PlanCacheStoreOptions) {
    this.cache = opts.cache;
    this.storage = opts.storage;
    this.now = opts.now ?? Date.now;
    this.debounceMs = opts.debounceMs ?? PLAN_CACHE_SAVE_DEBOUNCE_MS;
    this.readyPromise = this.hydrate();
  }

  /** Resolves once the initial session-storage hydration has settled. */
  ready(): Promise<void> {
    return this.readyPromise;
  }

  private async hydrate(): Promise<void> {
    const epoch = this.epoch;
    try {
      const stored = await this.storage.get(PLAN_CACHE_STORAGE_KEY);
      // A clear() while the read was in flight wins over the stale snapshot.
      if (epoch !== this.epoch) return;
      const entries = deserializePlanCache(stored[PLAN_CACHE_STORAGE_KEY], { now: this.now() });
      if (entries.length > 0) this.cache.hydrate(entries);
    } catch {
      /* session storage unavailable — start with an empty in-memory cache */
    }
  }

  /** Schedule a debounced snapshot write (coalesces bursts of cache updates). */
  schedulePersist(): void {
    if (this.saveTimer !== null) clearTimeout(this.saveTimer);
    this.saveTimer = setTimeout(() => {
      this.saveTimer = null;
      void this.persistNow();
    }, this.debounceMs);
  }

  /**
   * Write the current live cache snapshot now (cancels any pending debounce).
   * Serialized behind earlier writes; skipped when the cache is empty or was
   * cleared after this write was queued.
   */
  persistNow(): Promise<void> {
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    const epoch = this.epoch;
    return this.enqueue(async () => {
      if (epoch !== this.epoch) return;
      const entries = this.cache.exportEntries();
      if (entries.length === 0) return;
      const raw = serializePlanCache(entries, { now: this.now() });
      try {
        await this.storage.set({ [PLAN_CACHE_STORAGE_KEY]: raw });
      } catch {
        /* session storage unavailable or quota — cache still works in memory */
      }
    });
  }

  /**
   * Wipe the in-memory cache and the persisted snapshot. Queued behind any
   * in-flight write so a pre-clear write can never resurrect entries.
   */
  clear(): Promise<void> {
    this.epoch += 1;
    if (this.saveTimer !== null) {
      clearTimeout(this.saveTimer);
      this.saveTimer = null;
    }
    this.cache.clear();
    return this.enqueue(async () => {
      try {
        await this.storage.remove(PLAN_CACHE_STORAGE_KEY);
      } catch {
        /* session storage unavailable — the in-memory cache is still cleared */
      }
    });
  }

  private enqueue(task: () => Promise<void>): Promise<void> {
    const run = this.queue.then(task, task);
    // Keep the chain alive even if a task throws unexpectedly.
    this.queue = run.catch(() => {});
    return run;
  }
}
