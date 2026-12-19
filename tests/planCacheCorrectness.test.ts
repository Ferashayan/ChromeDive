/**
 * R25 cache lane — plan-cache correctness / invalidation safety tests.
 *
 * A cached plan is only ever reused for the exact model input it was generated
 * for. These tests pin the contract that every input that can change the plan
 * (page URL, title, viewport/scroll, every serialized element field, prompt,
 * mode, model, demo flag, language, prompt version) changes the cache key, and
 * that geometry-only jitter (rects, snapshotGen) does not — the model never
 * sees those fields.
 *
 * They also prove the cache can never bypass the deterministic Safety Gate:
 * a cached click on a now-risky label still requires confirmation on live
 * metadata, and a changed label/disabled state never resolves to the old entry.
 */
import { describe, expect, it } from "vitest";
import {
  PlanCache,
  PROMPT_VERSION,
  buildPlanCacheKey,
  hashDomSnapshot,
  serializePlanCache,
  deserializePlanCache,
  type CachedPlan,
  type PlanCacheKeyInput,
} from "@lib/llm";
import { evaluateSafetyGate } from "@lib/safetyGate";
import { AgentPlanSchema, type ActionStep, type DomSnapshotPayload, type ElementMeta } from "@lib/schema";

const baseSnapshot: DomSnapshotPayload = {
  url: "https://shop.example.com/cart",
  title: "Cart",
  viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 0 },
  isDelta: false,
  elements: [
    {
      id: 1,
      role: "input",
      tag: "input",
      type: "text",
      label: "Search products",
      text: "",
      placeholder: "Search products",
      valueMasked: false,
      disabled: false,
      rect: { x: 100, y: 40, width: 320, height: 36 },
    },
    {
      id: 2,
      role: "button",
      tag: "button",
      label: "Add to cart",
      text: "Add to cart",
      valueMasked: false,
      disabled: false,
      context: "Cart",
      inViewport: true,
      rect: { x: 100, y: 200, width: 140, height: 40 },
    },
    {
      id: 3,
      role: "button",
      tag: "button",
      label: "Delete account",
      text: "Delete account",
      valueMasked: false,
      disabled: false,
      rect: { x: 100, y: 300, width: 160, height: 40 },
    },
  ],
};

function keyInput(snap: DomSnapshotPayload, overrides: Partial<PlanCacheKeyInput> = {}): PlanCacheKeyInput {
  return {
    url: snap.url,
    prompt: "Add the item to my cart",
    mode: "act",
    model: "accounts/fireworks/models/deepseek-v4p1-flash",
    demoMode: false,
    domHash: hashDomSnapshot(snap),
    language: "en",
    promptVersion: PROMPT_VERSION,
    ...overrides,
  };
}

function patchEl(
  snap: DomSnapshotPayload,
  index: number,
  patch: Partial<DomSnapshotPayload["elements"][number]>,
): DomSnapshotPayload {
  return { ...snap, elements: snap.elements.map((el, i) => (i === index ? { ...el, ...patch } : el)) };
}

const cachedPlan: CachedPlan = {
  plan: AgentPlanSchema.parse({
    steps: [
      {
        type: "click",
        targetId: 2,
        text: null,
        instructionAr: "اضغط إضافة إلى السلة",
        instructionEn: "Click Add to cart",
        riskLevel: "low",
      },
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
    summary: "Add the item to the cart",
  }),
  rawJson: "{}",
  model: "accounts/fireworks/models/deepseek-v4p1-flash",
  demo: false,
  usedVisionFallback: false,
  promptTokens: 2000,
  completionTokens: 150,
};

describe("plan cache invalidation — safety-relevant DOM metadata", () => {
  const baseHash = hashDomSnapshot(baseSnapshot);
  const baseKey = buildPlanCacheKey(keyInput(baseSnapshot));

  // Every element field that is serialized into the model prompt.
  const fieldChanges: Array<[string, Partial<DomSnapshotPayload["elements"][number]>]> = [
    ["label", { label: "Delete account" }],
    ["text", { text: "Different text" }],
    ["disabled", { disabled: true }],
    ["valueMasked", { valueMasked: true }],
    ["placeholder", { placeholder: "Type here" }],
    ["autocomplete", { autocomplete: "current-password" }],
    ["options", { options: ["A", "B"] }],
    ["selectedOption", { selectedOption: "B" }],
    ["checked", { checked: true }],
    ["context", { context: "Checkout" }],
    ["inDialog", { inDialog: true }],
    ["inViewport", { inViewport: false }],
    ["type", { type: "email" }],
    ["role", { role: "link" }],
    ["tag", { tag: "a" }],
    ["id", { id: 99 }],
  ];

  for (const [name, patch] of fieldChanges) {
    it(`invalidates when an element's ${name} changes`, () => {
      const changed = patchEl(baseSnapshot, 1, patch);
      expect(hashDomSnapshot(changed)).not.toBe(baseHash);
      expect(buildPlanCacheKey(keyInput(changed))).not.toBe(baseKey);
    });
  }

  it("invalidates when a label turns into a sensitive keyword (spoofing attempt)", () => {
    const benign = patchEl(baseSnapshot, 1, { label: "Continue", text: "Continue" });
    const sensitive = patchEl(benign, 1, { label: "Delete account", text: "Delete account" });
    const cache = new PlanCache({ now: () => 1_000 });
    const benignKey = buildPlanCacheKey(keyInput(benign));
    cache.set(benignKey, cachedPlan);
    // Same prompt, same URL, same element ids — only the label changed.
    expect(cache.get(buildPlanCacheKey(keyInput(sensitive)))).toBeNull();
    expect(cache.get(benignKey)).not.toBeNull();
  });

  it("invalidates on URL, origin, title, viewport, scroll and delta-flag changes", () => {
    const variants: Array<[string, DomSnapshotPayload]> = [
      ["other origin", { ...baseSnapshot, url: "https://evil.example.com/cart" }],
      ["other path", { ...baseSnapshot, url: "https://shop.example.com/checkout" }],
      ["other title", { ...baseSnapshot, title: "Checkout" }],
      ["other viewport width", { ...baseSnapshot, viewport: { ...baseSnapshot.viewport, width: 800 } }],
      ["scrolled", { ...baseSnapshot, viewport: { ...baseSnapshot.viewport, scrollY: 120 } }],
      ["delta snapshot", { ...baseSnapshot, isDelta: true }],
    ];
    for (const [name, variant] of variants) {
      expect(hashDomSnapshot(variant), name).not.toBe(baseHash);
      expect(buildPlanCacheKey(keyInput(variant)), name).not.toBe(baseKey);
    }
  });

  it("invalidates when an element is added, removed or reordered", () => {
    const added: DomSnapshotPayload = {
      ...baseSnapshot,
      elements: [
        ...baseSnapshot.elements,
        {
          id: 4,
          role: "button",
          tag: "button",
          label: "Pay now",
          text: "Pay now",
          valueMasked: false,
          disabled: false,
          rect: { x: 0, y: 0, width: 10, height: 10 },
        },
      ],
    };
    const removed: DomSnapshotPayload = { ...baseSnapshot, elements: baseSnapshot.elements.slice(0, 2) };
    const reordered: DomSnapshotPayload = { ...baseSnapshot, elements: [...baseSnapshot.elements].reverse() };
    for (const variant of [added, removed, reordered]) {
      expect(hashDomSnapshot(variant)).not.toBe(baseHash);
    }
  });

  it("ignores geometry-only jitter (rects, snapshotGen) — never sent to the model", () => {
    const jittered = patchEl(
      { ...baseSnapshot, snapshotGen: 42 },
      1,
      { rect: { x: 111, y: 222, width: 140, height: 40 } },
    );
    expect(hashDomSnapshot(jittered)).toBe(baseHash);
    expect(buildPlanCacheKey(keyInput(jittered))).toBe(baseKey);
  });

  it("is stable across structurally equal snapshots (fresh objects, different key insertion order)", () => {
    const clone: DomSnapshotPayload = {
      elements: baseSnapshot.elements.map((el) => {
        const { rect, ...rest } = el;
        // Rebuild each element with a different property insertion order.
        return { rect, ...Object.fromEntries(Object.entries(rest).reverse()) } as typeof el;
      }),
      isDelta: false,
      viewport: { scrollY: 0, scrollX: 0, height: 720, width: 1280 },
      title: "Cart",
      url: "https://shop.example.com/cart",
    };
    expect(hashDomSnapshot(clone)).toBe(baseHash);
    expect(buildPlanCacheKey(keyInput(clone))).toBe(baseKey);
  });
});

describe("plan cache invalidation — request identity", () => {
  const baseKey = buildPlanCacheKey(keyInput(baseSnapshot));

  it("keeps every non-DOM key input distinct", () => {
    const variants: Array<Partial<PlanCacheKeyInput>> = [
      { prompt: "Add the item to my cart " }, // trailing space can change typed text
      { prompt: "add the item to my cart" }, // case can change typed text
      { prompt: "أضف العنصر إلى السلة" },
      { mode: "guide" },
      { model: "accounts/fireworks/models/glm-5p3-flash" },
      { demoMode: true },
      { language: "ar" },
      { promptVersion: "p0" },
      { url: "https://shop.example.com/checkout" },
    ];
    for (const variant of variants) {
      expect(buildPlanCacheKey(keyInput(baseSnapshot, variant))).not.toBe(baseKey);
    }
  });

  it("does NOT normalize prompt whitespace/case/diacritics (typed text is taken verbatim)", () => {
    // A plan for "type Hello" would type the literal text "Hello". Reusing it
    // for "type hello" or "type  Hello" would type the wrong characters, so
    // prompts are keyed byte-for-byte. (Arabic tashkeel is also meaning-bearing
    // for names and is never stripped.)
    const typed = (prompt: string) => buildPlanCacheKey(keyInput(baseSnapshot, { prompt }));
    const variants = ["type Hello", "type hello", "type  Hello", " type Hello", "type Helo\u0301", "type Héló"];
    expect(new Set(variants.map(typed)).size).toBe(variants.length);
  });

  it("a stored plan is only returned for the exact same snapshot + request", () => {
    const cache = new PlanCache({ now: () => 1_000 });
    cache.set(baseKey, cachedPlan);
    expect(cache.get(buildPlanCacheKey(keyInput(structuredClone(baseSnapshot))))).toBe(cachedPlan);
    const changed = patchEl(baseSnapshot, 2, { label: "Delete everything", text: "Delete everything" });
    expect(cache.get(buildPlanCacheKey(keyInput(changed)))).toBeNull();
  });
});

describe("cached plans still pass the deterministic Safety Gate on live metadata", () => {
  const clickStep = cachedPlan.plan.steps[0] as ActionStep;
  const meta = (label: string, overrides: Partial<ElementMeta> = {}): ElementMeta => ({
    role: "button",
    tag: "button",
    label,
    text: label,
    disabled: false,
    hidden: false,
    ...overrides,
  });

  it("requires confirmation for a risky cached target even though the plan was cached", () => {
    const decision = evaluateSafetyGate(clickStep, meta("Delete account"), "act");
    expect(decision.decision).toBe("require_confirm");
  });

  it("blocks or confirms when live metadata is disabled/hidden, regardless of cache", () => {
    const disabled = evaluateSafetyGate(clickStep, meta("Add to cart", { disabled: true }), "act");
    expect(disabled.decision).not.toBe("allow");
    const hidden = evaluateSafetyGate(clickStep, meta("Add to cart", { hidden: true }), "act");
    expect(hidden.decision).not.toBe("allow");
  });

  it("allows the benign cached target only on matching live metadata", () => {
    const decision = evaluateSafetyGate(clickStep, meta("Add to cart"), "act");
    expect(decision.decision).toBe("allow");
  });
});

describe("plan cache persistence hardening — per-entry validation", () => {
  const key = buildPlanCacheKey(keyInput(baseSnapshot));
  const entry = (overrides: Record<string, unknown> = {}) => ({
    ...cachedPlan,
    expiresAt: 61_000,
    lastUsed: 1_000,
    ...overrides,
  });

  it("drops an oversized key or rawJson entry instead of poisoning the whole snapshot", () => {
    const hugeKey = "k".repeat(5_000);
    const hugeRaw = entry({ rawJson: "x".repeat(25_000) });
    const good = entry();
    const raw = serializePlanCache(
      [
        [hugeKey, entry()],
        ["huge-raw", hugeRaw],
        [key, good],
      ],
      { now: 1_000 },
    );
    const out = deserializePlanCache(raw, { now: 1_000 });
    expect(out.map(([k]) => k)).toEqual([key]);
  });

  it("skips schema-invalid entries individually on deserialize", () => {
    const raw = JSON.stringify({
      version: 1,
      entries: {
        bad: entry({ promptTokens: -1 }),
        alsoBad: { plan: { summary: "x" } },
        [key]: entry(),
      },
    });
    const out = deserializePlanCache(raw, { now: 1_000 });
    expect(out.map(([k]) => k)).toEqual([key]);
  });

  it("returns nothing for a non-object entries record or wrong version", () => {
    expect(deserializePlanCache(JSON.stringify({ version: 1, entries: "nope" }))).toEqual([]);
    expect(deserializePlanCache(JSON.stringify({ version: 2, entries: { [key]: entry() } }))).toEqual([]);
  });
});
