import { describe, expect, it } from "vitest";
import { shouldSkipNestedInteractive } from "@lib/domExtractor";
import {
  AgentPlanSchema,
  BgStateSnapshotSchema,
  BgToContentMessageSchema,
  ContentToBgMessageSchema,
  DEFAULT_SETTINGS,
  DomSnapshotPayloadSchema,
  PendingConfirmSchema,
  SettingsSchema,
  SidepanelToBgMessageSchema,
  TraceSchema,
  getAgentPlanJsonSchema,
  parseSettings,
  parseSidepanelToBg,
} from "@lib/schema";

const validStep = {
  type: "highlight",
  targetId: 3,
  text: null,
  instructionAr: "انقر هنا",
  instructionEn: "Click here",
  riskLevel: "low",
};

const validPlan = {
  summary: "Find the search box",
  mode: "guide",
  steps: [validStep, { ...validStep, type: "done", targetId: null }],
};

describe("AgentPlanSchema", () => {
  it("accepts a valid plan", () => {
    const result = AgentPlanSchema.safeParse(validPlan);
    expect(result.success).toBe(true);
  });

  it("rejects extra fields on steps (strict objects)", () => {
    const withExtraStep = {
      ...validPlan,
      steps: [{ ...validStep, selector: "#search", script: "alert(1)" }],
    };
    expect(AgentPlanSchema.safeParse(withExtraStep).success).toBe(false);
  });

  it("rejects extra top-level fields", () => {
    expect(AgentPlanSchema.safeParse({ ...validPlan, html: "<b>x</b>" }).success).toBe(false);
  });

  it("rejects empty and oversized step lists (accepts up to 8 steps)", () => {
    expect(AgentPlanSchema.safeParse({ ...validPlan, steps: [] }).success).toBe(false);
    const eight = Array.from({ length: 8 }, () => validStep);
    expect(AgentPlanSchema.safeParse({ ...validPlan, steps: eight }).success).toBe(true);
    const nine = Array.from({ length: 9 }, () => validStep);
    expect(AgentPlanSchema.safeParse({ ...validPlan, steps: nine }).success).toBe(false);
  });

  it("rejects unknown step types, risk levels and modes", () => {
    expect(
      AgentPlanSchema.safeParse({ ...validPlan, steps: [{ ...validStep, type: "eval" }] }).success,
    ).toBe(false);
    expect(
      AgentPlanSchema.safeParse({ ...validPlan, steps: [{ ...validStep, riskLevel: "extreme" }] })
        .success,
    ).toBe(false);
    expect(AgentPlanSchema.safeParse({ ...validPlan, mode: "auto" }).success).toBe(false);
  });

  it("rejects non-positive or non-integer targetId", () => {
    for (const targetId of [0, -1, 1.5, "3"]) {
      const result = AgentPlanSchema.safeParse({
        ...validPlan,
        steps: [{ ...validStep, targetId }],
      });
      expect(result.success).toBe(false);
    }
  });

  it("rejects overlong instructions and step text", () => {
    expect(
      AgentPlanSchema.safeParse({
        ...validPlan,
        steps: [{ ...validStep, instructionEn: "x".repeat(181) }],
      }).success,
    ).toBe(false);
    expect(
      AgentPlanSchema.safeParse({
        ...validPlan,
        steps: [{ ...validStep, text: "x".repeat(401) }],
      }).success,
    ).toBe(false);
  });
});

describe("getAgentPlanJsonSchema()", () => {
  const schema = getAgentPlanJsonSchema() as Record<string, unknown>;

  it("emits no $schema and no external $ref", () => {
    const serialized = JSON.stringify(schema);
    expect(serialized).not.toContain("$ref");
    expect(schema.$schema).toBeUndefined();
  });

  it("reflects the 8-step budget as steps.maxItems === 8", () => {
    const props = schema.properties as Record<string, unknown>;
    const steps = props.steps as Record<string, unknown>;
    expect(steps.maxItems).toBe(8);
    expect(steps.minItems).toBe(1);
  });

  it("forces additionalProperties:false and full required on every object", () => {
    const visit = (node: unknown): void => {
      if (Array.isArray(node)) {
        node.forEach(visit);
        return;
      }
      if (typeof node !== "object" || node === null) return;
      const obj = node as Record<string, unknown>;
      if (typeof obj.properties === "object" && obj.properties !== null) {
        expect(obj.additionalProperties).toBe(false);
        expect([...(obj.required as string[])].sort()).toEqual(
          Object.keys(obj.properties as Record<string, unknown>).sort(),
        );
      }
      Object.values(obj).forEach(visit);
    };
    visit(schema);
  });
});

describe("PendingConfirmSchema", () => {
  const base = {
    stepIndex: 0,
    step: { ...validStep, type: "type", text: "hello@example.com" },
    decision: {
      decision: "require_confirm",
      reasonCode: "SENSITIVE_KEYWORD",
      reasonAr: "سبب",
      reasonEn: "reason",
    },
    targetLabel: "Email",
    targetOrigin: "https://example.com",
    typedValue: "hello@example.com",
  };

  it("accepts targetOrigin and typedValue (both nullable)", () => {
    const parsed = PendingConfirmSchema.safeParse(base);
    expect(parsed.success).toBe(true);
    if (parsed.success) {
      expect(parsed.data.targetOrigin).toBe("https://example.com");
      expect(parsed.data.typedValue).toBe("hello@example.com");
    }
    expect(PendingConfirmSchema.safeParse({ ...base, targetOrigin: null, typedValue: null }).success).toBe(
      true,
    );
  });

  it("requires targetOrigin and typedValue and bounds their lengths", () => {
    const { targetOrigin: _o, ...withoutOrigin } = base;
    const { typedValue: _t, ...withoutValue } = base;
    expect(PendingConfirmSchema.safeParse(withoutOrigin).success).toBe(false);
    expect(PendingConfirmSchema.safeParse(withoutValue).success).toBe(false);
    expect(PendingConfirmSchema.safeParse({ ...base, targetOrigin: "x".repeat(301) }).success).toBe(
      false,
    );
    expect(PendingConfirmSchema.safeParse({ ...base, typedValue: "x".repeat(401) }).success).toBe(
      false,
    );
  });
});

describe("TraceSchema per-phase timing", () => {
  const baseTrace = {
    rawPlanJson: "{}",
    elementCount: 3,
    latencyMs: 12,
    model: "demo-mock",
    usedVisionFallback: false,
    demo: true,
    promptTokens: null,
    completionTokens: null,
    perceiveMs: 5,
    executeMs: 1300,
    verifyMs: 8,
  };

  it("accepts non-negative integer phase timings and nulls", () => {
    expect(TraceSchema.safeParse(baseTrace).success).toBe(true);
    expect(TraceSchema.safeParse({ ...baseTrace, latencyMs: 0 }).success).toBe(true);
    expect(
      TraceSchema.safeParse({ ...baseTrace, perceiveMs: null, executeMs: null, verifyMs: null })
        .success,
    ).toBe(true);
    const parsed = TraceSchema.parse(baseTrace);
    expect(parsed.perceiveMs).toBe(5);
    expect(parsed.executeMs).toBe(1300);
    expect(parsed.verifyMs).toBe(8);
  });

  it("rejects negative, fractional or non-numeric phase timings", () => {
    for (const field of ["perceiveMs", "executeMs", "verifyMs"] as const) {
      expect(TraceSchema.safeParse({ ...baseTrace, [field]: -1 }).success).toBe(false);
      expect(TraceSchema.safeParse({ ...baseTrace, [field]: 1.5 }).success).toBe(false);
      expect(TraceSchema.safeParse({ ...baseTrace, [field]: "5" }).success).toBe(false);
    }
  });

  it("requires the phase timing fields (strict object)", () => {
    for (const field of ["perceiveMs", "executeMs", "verifyMs"] as const) {
      const { [field]: _omit, ...withoutField } = baseTrace;
      expect(TraceSchema.safeParse(withoutField).success).toBe(false);
    }
    expect(TraceSchema.safeParse({ ...baseTrace, planMs: 1 }).success).toBe(false);
  });
});

describe("DomElementSnapshot inDialog flag", () => {
  const payload = {
    url: "https://example.com",
    title: "Example",
    viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 0 },
    elements: [] as unknown[],
    isDelta: false,
  };
  const element = {
    id: 1,
    role: "button",
    tag: "button",
    label: "Pay",
    text: "Pay",
    valueMasked: false,
    disabled: false,
    rect: { x: 0, y: 0, width: 10, height: 10 },
  };

  it("accepts elements with and without the optional inDialog flag", () => {
    expect(DomSnapshotPayloadSchema.safeParse({ ...payload, elements: [element] }).success).toBe(
      true,
    );
    expect(
      DomSnapshotPayloadSchema.safeParse({
        ...payload,
        elements: [{ ...element, inDialog: true }],
      }).success,
    ).toBe(true);
    expect(
      DomSnapshotPayloadSchema.safeParse({
        ...payload,
        elements: [{ ...element, inDialog: false }],
      }).success,
    ).toBe(true);
  });

  it("rejects non-boolean inDialog values", () => {
    expect(
      DomSnapshotPayloadSchema.safeParse({
        ...payload,
        elements: [{ ...element, inDialog: "yes" }],
      }).success,
    ).toBe(false);
  });
});

describe("nested interactive dedupe (domExtractor)", () => {
  it("skips click-like descendants nested inside another interactive element", () => {
    expect(shouldSkipNestedInteractive("A", true)).toBe(true);
    expect(shouldSkipNestedInteractive("BUTTON", true)).toBe(true);
    expect(shouldSkipNestedInteractive("DIV", true)).toBe(true);
  });

  it("keeps top-level interactives and nested form fields", () => {
    expect(shouldSkipNestedInteractive("A", false)).toBe(false);
    expect(shouldSkipNestedInteractive("BUTTON", false)).toBe(false);
    expect(shouldSkipNestedInteractive("INPUT", true)).toBe(false);
    expect(shouldSkipNestedInteractive("TEXTAREA", true)).toBe(false);
    expect(shouldSkipNestedInteractive("SELECT", true)).toBe(false);
  });
});

describe("message contracts", () => {
  it("accepts valid side panel -> background messages", () => {
    expect(parseSidepanelToBg({ type: "RUN_PROMPT", prompt: "find login", mode: "act" })).not.toBeNull();
    expect(parseSidepanelToBg({ type: "APPROVE_STEP" })).not.toBeNull();
    expect(parseSidepanelToBg({ type: "CANCEL_PLAN" })).not.toBeNull();
  });

  it("rejects unknown types and extra fields at message boundaries", () => {
    expect(parseSidepanelToBg({ type: "RUN_PROMPT", prompt: "x", mode: "act", evil: true })).toBeNull();
    expect(parseSidepanelToBg({ type: "EVAL", code: "1+1" })).toBeNull();
    expect(parseSidepanelToBg({ type: "RUN_PROMPT", prompt: "", mode: "act" })).toBeNull();
    expect(SidepanelToBgMessageSchema.safeParse({ type: "HIGHLIGHT_STEP", stepIndex: -1 }).success).toBe(
      false,
    );
  });

  it("accepts CLEAR_PLAN_CACHE and rejects extra fields on it", () => {
    expect(SidepanelToBgMessageSchema.safeParse({ type: "CLEAR_PLAN_CACHE" }).success).toBe(true);
    expect(
      SidepanelToBgMessageSchema.safeParse({ type: "CLEAR_PLAN_CACHE", force: true }).success,
    ).toBe(false);
    expect(
      SidepanelToBgMessageSchema.safeParse({ type: "CLEAR_PLAN_CACHE", key: "chromedive_plan_cache" })
        .success,
    ).toBe(false);
  });

  it("round-trips CLEAR_PLAN_CACHE through parseSidepanelToBg", () => {
    const parsed = parseSidepanelToBg({ type: "CLEAR_PLAN_CACHE" });
    expect(parsed).toEqual({ type: "CLEAR_PLAN_CACHE" });
    const reencoded = JSON.parse(JSON.stringify(parsed)) as unknown;
    expect(parseSidepanelToBg(reencoded)).toEqual({ type: "CLEAR_PLAN_CACHE" });
    expect(parseSidepanelToBg({ type: "CLEAR_PLAN_CACHE", extra: 1 })).toBeNull();
  });

  it("accepts PREWARM (no fields, no prompt/tab smuggling) and rejects extra fields", () => {
    expect(SidepanelToBgMessageSchema.safeParse({ type: "PREWARM" }).success).toBe(true);
    expect(parseSidepanelToBg({ type: "PREWARM" })).toEqual({ type: "PREWARM" });
    expect(parseSidepanelToBg({ type: "PREWARM", prompt: "x" })).toBeNull();
    expect(parseSidepanelToBg({ type: "PREWARM", tabId: 1 })).toBeNull();
    expect(parseSidepanelToBg({ type: "PREWARM", url: "https://a.test" })).toBeNull();
  });

  it("validates background <-> content messages", () => {
    expect(BgToContentMessageSchema.safeParse({ type: "PING" }).success).toBe(true);
    expect(BgToContentMessageSchema.safeParse({ type: "EXECUTE_ACTION" }).success).toBe(false);
    expect(ContentToBgMessageSchema.safeParse({ type: "PONG" }).success).toBe(true);
    expect(
      ContentToBgMessageSchema.safeParse({ type: "DOM_DELTA", payload: { url: "https://a.test" } })
        .success,
    ).toBe(false);
  });

  it("parses partial settings tolerantly, merging over defaults", () => {
    expect(parseSettings(undefined)).toEqual(DEFAULT_SETTINGS);
    expect(parseSettings({ language: "ar" })).toEqual({ ...DEFAULT_SETTINGS, language: "ar" });
    expect(parseSettings({ apiKey: "fw_test", demoMode: false, language: "bogus" })).toEqual({
      ...DEFAULT_SETTINGS,
      apiKey: "fw_test",
      demoMode: false,
    });
    expect(parseSettings("not-an-object")).toEqual(DEFAULT_SETTINGS);
  });

  it("defaults onDeviceOnly to false and parses it tolerantly", () => {
    expect(DEFAULT_SETTINGS.onDeviceOnly).toBe(false);
    // Stored settings written before the field existed keep the default.
    expect(parseSettings({ apiKey: "fw_test", language: "ar" })).toEqual({
      ...DEFAULT_SETTINGS,
      apiKey: "fw_test",
      language: "ar",
      onDeviceOnly: false,
    });
    expect(parseSettings({ onDeviceOnly: true })).toEqual({
      ...DEFAULT_SETTINGS,
      onDeviceOnly: true,
    });
    // Invalid values fall back to the default instead of discarding other fields.
    expect(parseSettings({ onDeviceOnly: "yes", apiKey: "fw_keep" })).toEqual({
      ...DEFAULT_SETTINGS,
      apiKey: "fw_keep",
    });
    expect(SettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
    expect(SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, onDeviceOnly: "yes" }).success).toBe(false);
    const { onDeviceOnly: _omit, ...withoutField } = DEFAULT_SETTINGS;
    expect(SettingsSchema.safeParse(withoutField).success).toBe(false);
  });

  it("defaults apiBaseUrl to empty and parses it tolerantly", () => {
    expect(DEFAULT_SETTINGS.apiBaseUrl).toBe("");
    // Stored settings written before the field existed keep the "" default.
    expect(parseSettings({ apiKey: "fw_test", language: "ar" })).toEqual({
      ...DEFAULT_SETTINGS,
      apiKey: "fw_test",
      language: "ar",
    });
    expect(parseSettings({ apiBaseUrl: "http://127.0.0.1:8787/v1" })).toEqual({
      ...DEFAULT_SETTINGS,
      apiBaseUrl: "http://127.0.0.1:8787/v1",
    });
    expect(parseSettings({ apiBaseUrl: "https://proxy.example.com/v1", apiKey: "fw_keep" })).toEqual({
      ...DEFAULT_SETTINGS,
      apiBaseUrl: "https://proxy.example.com/v1",
      apiKey: "fw_keep",
    });
    // Invalid values (wrong type / too long) fall back to "" without discarding other fields.
    expect(parseSettings({ apiBaseUrl: 42, apiKey: "fw_keep" })).toEqual({
      ...DEFAULT_SETTINGS,
      apiKey: "fw_keep",
    });
    expect(parseSettings({ apiBaseUrl: "x".repeat(301), demoMode: false })).toEqual({
      ...DEFAULT_SETTINGS,
      demoMode: false,
    });
    expect(SettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
    expect(
      SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, apiBaseUrl: "http://localhost:8787/v1" }).success,
    ).toBe(true);
    expect(SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, apiBaseUrl: "x".repeat(301) }).success).toBe(
      false,
    );
    expect(SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, apiBaseUrl: 123 }).success).toBe(false);
    const { apiBaseUrl: _omit, ...withoutField } = DEFAULT_SETTINGS;
    expect(SettingsSchema.safeParse(withoutField).success).toBe(false);
  });

  it("TraceSchema accepts an optional cacheHit boolean (omitted by default)", () => {
    const base = {
      rawPlanJson: null,
      elementCount: 3,
      latencyMs: 0,
      model: "demo-mock",
      usedVisionFallback: false,
      demo: true,
      promptTokens: null,
      completionTokens: null,
      perceiveMs: null,
      executeMs: null,
      verifyMs: null,
    };
    const without = TraceSchema.safeParse(base);
    expect(without.success).toBe(true);
    if (without.success) expect(without.data.cacheHit).toBeUndefined();
    expect(TraceSchema.safeParse({ ...base, cacheHit: true }).success).toBe(true);
    expect(TraceSchema.safeParse({ ...base, cacheHit: false }).success).toBe(true);
    expect(TraceSchema.safeParse({ ...base, cacheHit: "yes" }).success).toBe(false);
    expect(TraceSchema.safeParse({ ...base, cacheHit: null }).success).toBe(false);
  });

  it("TraceSchema accepts an optional repaired boolean (omitted by default)", () => {
    const base = {
      rawPlanJson: null,
      elementCount: 3,
      latencyMs: 0,
      model: "demo-mock",
      usedVisionFallback: false,
      demo: true,
      promptTokens: null,
      completionTokens: null,
      perceiveMs: null,
      executeMs: null,
      verifyMs: null,
    };
    const without = TraceSchema.safeParse(base);
    expect(without.success).toBe(true);
    if (without.success) expect(without.data.repaired).toBeUndefined();
    const withTrue = TraceSchema.safeParse({ ...base, repaired: true });
    expect(withTrue.success).toBe(true);
    if (withTrue.success) expect(withTrue.data.repaired).toBe(true);
    expect(TraceSchema.safeParse({ ...base, repaired: false }).success).toBe(true);
    expect(TraceSchema.safeParse({ ...base, repaired: "yes" }).success).toBe(false);
    expect(TraceSchema.safeParse({ ...base, repaired: 1 }).success).toBe(false);
    expect(TraceSchema.safeParse({ ...base, repaired: null }).success).toBe(false);
  });

  it("defaults voiceLanguage to auto and parses it tolerantly", () => {
    expect(DEFAULT_SETTINGS.voiceLanguage).toBe("auto");
    // Stored settings written before the field existed keep the "auto" default.
    expect(parseSettings({ apiKey: "fw_test", language: "ar" })).toEqual({
      ...DEFAULT_SETTINGS,
      apiKey: "fw_test",
      language: "ar",
      voiceLanguage: "auto",
    });
    expect(parseSettings({ voiceLanguage: "en-US" })).toEqual({
      ...DEFAULT_SETTINGS,
      voiceLanguage: "en-US",
    });
    expect(parseSettings({ voiceLanguage: "ar-SA", language: "en" })).toEqual({
      ...DEFAULT_SETTINGS,
      language: "en",
      voiceLanguage: "ar-SA",
    });
    // Invalid values fall back to "auto" instead of discarding other fields.
    expect(parseSettings({ voiceLanguage: "fr-FR", apiKey: "fw_keep", language: "ar" })).toEqual({
      ...DEFAULT_SETTINGS,
      apiKey: "fw_keep",
      language: "ar",
      voiceLanguage: "auto",
    });
    expect(parseSettings({ voiceLanguage: 42, onDeviceOnly: true })).toEqual({
      ...DEFAULT_SETTINGS,
      voiceLanguage: "auto",
      onDeviceOnly: true,
    });
    expect(SettingsSchema.safeParse(DEFAULT_SETTINGS).success).toBe(true);
    expect(SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, voiceLanguage: "ar" }).success).toBe(false);
    expect(SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, voiceLanguage: "fr-FR" }).success).toBe(
      false,
    );
    const { voiceLanguage: _omit, ...withoutField } = DEFAULT_SETTINGS;
    expect(SettingsSchema.safeParse(withoutField).success).toBe(false);
  });

  it("defaults voiceAutoRun to true and parses it tolerantly", () => {
    expect(DEFAULT_SETTINGS.voiceAutoRun).toBe(true);
    expect(parseSettings({ voiceAutoRun: false })).toEqual({ ...DEFAULT_SETTINGS, voiceAutoRun: false });
    expect(parseSettings({ voiceAutoRun: "nope", apiKey: "fw_keep" })).toEqual({
      ...DEFAULT_SETTINGS,
      apiKey: "fw_keep",
    });
    expect(SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, voiceAutoRun: "yes" }).success).toBe(false);
  });

  it("defaults voicePauseAct to true and parses it tolerantly", () => {
    expect(DEFAULT_SETTINGS.voicePauseAct).toBe(true);
    expect(parseSettings({ voicePauseAct: false })).toEqual({
      ...DEFAULT_SETTINGS,
      voicePauseAct: false,
    });
    expect(parseSettings({ voicePauseAct: "x", apiKey: "fw_keep" })).toEqual({
      ...DEFAULT_SETTINGS,
      apiKey: "fw_keep",
    });
  });

  it("state snapshot carries the recorded targetOrigin (nullable, bounded)", () => {
    const base = {
      tabId: 7,
      state: "ERROR",
      mode: "act",
      plan: null,
      steps: [],
      currentStepIndex: null,
      pendingConfirm: null,
      error: null,
      notice: null,
      trace: null,
      siteAccess: "needs_permission",
      targetOrigin: "https://example.com",
    };
    expect(BgStateSnapshotSchema.safeParse(base).success).toBe(true);
    expect(BgStateSnapshotSchema.safeParse({ ...base, targetOrigin: null }).success).toBe(true);
    expect(BgStateSnapshotSchema.safeParse({ ...base, targetOrigin: "https://x.test/" + "a".repeat(300) }).success).toBe(false);
    const { targetOrigin: _omit, ...withoutOrigin } = base;
    expect(BgStateSnapshotSchema.safeParse(withoutOrigin).success).toBe(false);
  });

  it("validates DOM snapshot payloads", () => {
    const payload = {
      url: "https://example.com",
      title: "Example",
      viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 0 },
      elements: [
        {
          id: 1,
          role: "button",
          tag: "button",
          label: "Search",
          text: "Search",
          valueMasked: false,
          disabled: false,
          rect: { x: 10, y: 20, width: 80, height: 32 },
        },
      ],
      isDelta: false,
    };
    expect(DomSnapshotPayloadSchema.safeParse(payload).success).toBe(true);
    expect(
      DomSnapshotPayloadSchema.safeParse({
        ...payload,
        elements: [
          { ...payload.elements[0], role: "select", tag: "select", options: ["Design", "Engineering"] },
          { ...payload.elements[0], id: 2, role: "checkbox", tag: "input", type: "checkbox", checked: true },
        ],
      }).success,
    ).toBe(true);
    expect(
      DomSnapshotPayloadSchema.safeParse({
        ...payload,
        elements: [{ ...payload.elements[0], options: ["x".repeat(61)] }],
      }).success,
    ).toBe(false);
    expect(
      DomSnapshotPayloadSchema.safeParse({ ...payload, elements: [{ ...payload.elements[0], value: "secret" }] })
        .success,
    ).toBe(false);
  });
});
