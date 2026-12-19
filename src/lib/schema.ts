import { z } from "zod";
import {
  ActionStepSchema,
  ActionStepTypeSchema,
  AgentModeSchema,
  BgToContentMessageSchema,
  OverlayToneSchema,
  RiskLevelSchema,
  parseBgToContent,
} from "./contentMessages";
import type {
  ActionStep,
  ActionStepType,
  AgentMode,
  BgToContentMessage,
  OverlayTone,
  RiskLevel,
} from "./contentMessages";

// Re-export the content-script contract subset so existing consumers keep
// importing everything from `@lib/schema` (same objects, same semantics).
export {
  ActionStepSchema,
  ActionStepTypeSchema,
  AgentModeSchema,
  BgToContentMessageSchema,
  OverlayToneSchema,
  RiskLevelSchema,
  parseBgToContent,
};
export type {
  ActionStep,
  ActionStepType,
  AgentMode,
  BgToContentMessage,
  OverlayTone,
  RiskLevel,
};

/* -------------------------------------------------------------------------- */
/*  Core enums                                                                */
/* -------------------------------------------------------------------------- */

export const ElementRoleSchema = z.enum([
  "button",
  "link",
  "input",
  "textarea",
  "select",
  "checkbox",
  "radio",
  "other",
]);
export type ElementRole = z.infer<typeof ElementRoleSchema>;

/* -------------------------------------------------------------------------- */
/*  DOM snapshot                                                              */
/* -------------------------------------------------------------------------- */

export const RectSchema = z.strictObject({
  x: z.number(),
  y: z.number(),
  width: z.number().nonnegative(),
  height: z.number().nonnegative(),
});
export type Rect = z.infer<typeof RectSchema>;

export const DomElementSnapshotSchema = z.strictObject({
  id: z.number().int().positive(),
  role: ElementRoleSchema,
  tag: z.string().max(24),
  type: z.string().max(32).optional(),
  label: z.string().max(120),
  text: z.string().max(120),
  placeholder: z.string().max(120).optional(),
  /** True when the element is a sensitive field whose value is redacted. */
  valueMasked: z.boolean(),
  disabled: z.boolean(),
  autocomplete: z.string().max(64).optional(),
  /** Option labels for <select> elements (never values of sensitive fields). */
  options: z.array(z.string().max(60)).max(16).optional(),
  /** Current checked state for checkboxes / radios (and aria-checked roles). */
  checked: z.boolean().optional(),
  /** Currently selected option label for <select>. */
  selectedOption: z.string().max(60).optional(),
  /** Nearest enclosing section/form heading or legend, for disambiguation. */
  context: z.string().max(60).optional(),
  /** True when the element sits inside an open dialog / modal container. */
  inDialog: z.boolean().optional(),
  /** Whether the element's rect intersects the viewport at snapshot time. */
  inViewport: z.boolean().optional(),
  /**
   * Optional element geometry. The extractor no longer emits it (only
   * `inViewport` is derived from it; the background never reads rects, and
   * omitting them shrinks every EXTRACT_DOM payload by ~20%). Kept optional so
   * older payloads and test fixtures that still carry `rect` stay valid.
   */
  rect: RectSchema.optional(),
});
export type DomElementSnapshot = z.infer<typeof DomElementSnapshotSchema>;

export const DomSnapshotPayloadSchema = z.strictObject({
  url: z.string().max(2048),
  title: z.string().max(300),
  viewport: z.strictObject({
    width: z.number().nonnegative(),
    height: z.number().nonnegative(),
    scrollX: z.number(),
    scrollY: z.number(),
  }),
  elements: z.array(DomElementSnapshotSchema).max(120),
  isDelta: z.boolean(),
  removedIds: z.array(z.number().int().positive()).optional(),
  /** Monotonic snapshot generation; bumped on every full snapshot / emitted delta. */
  snapshotGen: z.number().int().nonnegative().optional(),
});
export type DomSnapshotPayload = z.infer<typeof DomSnapshotPayloadSchema>;

/* -------------------------------------------------------------------------- */
/*  Element metadata (used by the deterministic safety gate)                  */
/* -------------------------------------------------------------------------- */

export const ElementMetaSchema = z.strictObject({
  role: ElementRoleSchema,
  tag: z.string().max(24),
  type: z.string().max(32).optional(),
  label: z.string().max(200),
  text: z.string().max(200),
  name: z.string().max(120).optional(),
  id: z.string().max(120).optional(),
  placeholder: z.string().max(200).optional(),
  ariaLabel: z.string().max(200).optional(),
  title: z.string().max(200).optional(),
  autocomplete: z.string().max(64).optional(),
  // Round-25: visible text rendered by CSS ::before / ::after content (not in
  // innerText). Lets the Safety Gate see labels painted purely by CSS.
  pseudo: z.string().max(200).optional(),
  disabled: z.boolean(),
  hidden: z.boolean(),
});
export type ElementMeta = z.infer<typeof ElementMetaSchema>;

/* -------------------------------------------------------------------------- */
/*  Agent plan — the ONLY shape the LLM is allowed to return                  */
/* -------------------------------------------------------------------------- */

/** Hard cap on plan length (including the mandatory trailing "done" step). */
export const MAX_PLAN_STEPS = 8;

export const AgentPlanSchema = z.strictObject({
  // `steps` is declared FIRST on purpose: the exported JSON Schema property
  // order biases the model to emit the steps array before `mode`/`summary`,
  // so the first step's JSON completes sooner in the SSE stream and streaming
  // early-act can start executing it earlier.
  steps: z.array(ActionStepSchema).min(1).max(MAX_PLAN_STEPS),
  mode: AgentModeSchema,
  summary: z.string().min(1).max(200),
});
export type AgentPlan = z.infer<typeof AgentPlanSchema>;

/* -------------------------------------------------------------------------- */
/*  Safety gate decision                                                      */
/* -------------------------------------------------------------------------- */

export const SafetyDecisionSchema = z.strictObject({
  decision: z.enum(["allow", "require_confirm", "block"]),
  reasonCode: z.string().min(1).max(64),
  reasonAr: z.string().min(1).max(240),
  reasonEn: z.string().min(1).max(240),
});
export type SafetyDecision = z.infer<typeof SafetyDecisionSchema>;

/* -------------------------------------------------------------------------- */
/*  JSON Schema export for Fireworks structured outputs                       */
/* -------------------------------------------------------------------------- */

type JsonRecord = Record<string, unknown>;

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/**
 * Recursively harden a JSON Schema for strict structured-output enforcement:
 * every object gets `additionalProperties: false` and `required` listing all
 * of its properties (OpenAI/Fireworks strict mode requirement).
 */
function enforceStrictObjects(node: unknown): void {
  if (Array.isArray(node)) {
    for (const item of node) enforceStrictObjects(item);
    return;
  }
  if (!isRecord(node)) return;
  for (const value of Object.values(node)) enforceStrictObjects(value);
  const props = node.properties;
  if (isRecord(props)) {
    node.additionalProperties = false;
    node.required = Object.keys(props);
  }
}

/**
 * Returns a Fireworks-compatible JSON Schema for `AgentPlanSchema`.
 * Uses Zod v4's native `z.toJSONSchema()` (draft-07 target — widest provider
 * compatibility), then enforces `additionalProperties: false` + full
 * `required` arrays on every object. No external `$ref` is emitted because
 * the schema is inlined by Zod's generator.
 */
export function getAgentPlanJsonSchema(): JsonRecord {
  const raw = z.toJSONSchema(AgentPlanSchema, {
    target: "draft-7",
    io: "output",
  }) as JsonRecord;
  // Drop `$schema` meta key; Fireworks/OpenAI reject or ignore it inconsistently.
  const cloned = structuredClone(raw);
  delete cloned.$schema;
  enforceStrictObjects(cloned);
  return cloned;
}

/* -------------------------------------------------------------------------- */
/*  Background state machine contracts                                        */
/* -------------------------------------------------------------------------- */

export const AgentStateSchema = z.enum([
  "IDLE",
  "PERCEIVING",
  "PLANNING",
  "AWAITING_CONFIRM",
  "EXECUTING",
  "VERIFYING",
  "DONE",
  "ERROR",
]);
export type AgentState = z.infer<typeof AgentStateSchema>;

export const StepStatusSchema = z.enum([
  "pending",
  "running",
  "awaiting_confirm",
  "done",
  "skipped",
  "blocked",
  "error",
]);
export type StepStatus = z.infer<typeof StepStatusSchema>;

export const StepRuntimeSchema = z.strictObject({
  index: z.number().int().nonnegative(),
  status: StepStatusSchema,
  reasonCode: z.string().max(64).nullable(),
});
export type StepRuntime = z.infer<typeof StepRuntimeSchema>;

export const PendingConfirmSchema = z.strictObject({
  stepIndex: z.number().int().nonnegative(),
  step: ActionStepSchema,
  decision: SafetyDecisionSchema,
  targetLabel: z.string().max(200),
  /** Origin (e.g. "https://example.com") of the tab this plan is acting on, if http(s). */
  targetOrigin: z.string().max(300).nullable(),
  /** Exact value that will be typed for a `type` step; null for other step types. */
  typedValue: z.string().max(400).nullable(),
});
export type PendingConfirm = z.infer<typeof PendingConfirmSchema>;

export const ErrorInfoSchema = z.strictObject({
  code: z.string().max(64),
  messageEn: z.string().max(400),
  messageAr: z.string().max(400),
});
export type ErrorInfo = z.infer<typeof ErrorInfoSchema>;

export const NoticeSchema = z.strictObject({
  code: z.string().max(64),
  messageEn: z.string().max(300),
  messageAr: z.string().max(300),
});
export type Notice = z.infer<typeof NoticeSchema>;

export const TraceSchema = z.strictObject({
  rawPlanJson: z.string().nullable(),
  elementCount: z.number().int().nonnegative(),
  latencyMs: z.number().nullable(),
  model: z.string().nullable(),
  usedVisionFallback: z.boolean(),
  demo: z.boolean(),
  /** Token usage reported by Fireworks (null in Demo Mock / when unavailable). */
  promptTokens: z.number().int().nonnegative().nullable(),
  completionTokens: z.number().int().nonnegative().nullable(),
  /**
   * Per-phase timing breakdown (ms). `latencyMs` is the PLAN phase (model call;
   * 0 on a plan-cache hit). All three are nullable for older/partial traces.
   */
  perceiveMs: z.number().int().nonnegative().nullable(),
  executeMs: z.number().int().nonnegative().nullable(),
  verifyMs: z.number().int().nonnegative().nullable(),
  /** Streaming early-act: ms from plan request to the first step starting (null when not early). */
  firstActionMs: z.number().int().nonnegative().nullable().optional(),
  /** True when the plan came from the (memory/session) plan cache — latencyMs is 0. */
  cacheHit: z.boolean().optional(),
  /**
   * True when the first live reply was schema-invalid and the one-shot repair
   * succeeded (`PlanResult.repaired`). Omitted for fresh non-repaired plans and
   * cache hits (the cache entry does not carry the flag).
   */
  repaired: z.boolean().optional(),
});
export type Trace = z.infer<typeof TraceSchema>;

export const SiteAccessSchema = z.enum(["granted", "needs_permission", "restricted"]);
export type SiteAccess = z.infer<typeof SiteAccessSchema>;

export const BgStateSnapshotSchema = z.strictObject({
  tabId: z.number().int().nullable(),
  state: AgentStateSchema,
  mode: AgentModeSchema,
  plan: AgentPlanSchema.nullable(),
  steps: z.array(StepRuntimeSchema),
  currentStepIndex: z.number().int().nullable(),
  pendingConfirm: PendingConfirmSchema.nullable(),
  error: ErrorInfoSchema.nullable(),
  notice: NoticeSchema.nullable(),
  trace: TraceSchema.nullable(),
  siteAccess: SiteAccessSchema,
  /** Origin (e.g. "https://example.com") of the tab the current/last run targeted, if http(s). */
  targetOrigin: z.string().max(300).nullable(),
});
export type BgStateSnapshot = z.infer<typeof BgStateSnapshotSchema>;

/* -------------------------------------------------------------------------- */
/*  Settings (stored ONLY in chrome.storage.local)                            */
/* -------------------------------------------------------------------------- */

export const LanguageSchema = z.enum(["ar", "en"]);
export type Language = z.infer<typeof LanguageSchema>;

/**
 * Speech-recognition language. "auto" follows the UI language (today's
 * behavior: ar → ar-SA, en → en-US); explicit tags override recognition.lang
 * and the on-device availability probe without changing the UI language.
 */
export const VoiceLanguageSchema = z.enum(["auto", "en-US", "ar-SA"]);
export type VoiceLanguage = z.infer<typeof VoiceLanguageSchema>;

export const SettingsSchema = z.strictObject({
  apiKey: z.string().max(512),
  /**
   * Optional override for the Fireworks chat-completions endpoint (local mock
   * server or proxy). Empty = the real Fireworks endpoint. Only `https://…`
   * or `http://127.0.0.1…` / `http://localhost…` URLs are accepted by
   * `resolveFireworksEndpoint`; anything else falls back to the default.
   */
  apiBaseUrl: z.string().max(300),
  model: z.string().min(1).max(160),
  visionFallback: z.boolean(),
  demoMode: z.boolean(),
  language: LanguageSchema,
  voiceLanguage: VoiceLanguageSchema,
  /** Require on-device speech recognition (no audio to Google); never fall back to cloud. */
  onDeviceOnly: z.boolean(),
  /** Hands-free voice: auto-run the plan when the user stops dictating (tap mic again / release PTT). */
  voiceAutoRun: z.boolean(),
  /** Live voice: run the plan on a short pause while speaking, and keep listening after each run. */
  voicePauseAct: z.boolean(),
});
export type Settings = z.infer<typeof SettingsSchema>;

export const SETTINGS_STORAGE_KEY = "chromedive_settings" as const;

export const DEFAULT_MODEL = "accounts/fireworks/models/deepseek-v4p1-flash";
export const VISION_MODEL = "accounts/fireworks/models/glm-5p3-flash";
export const MODEL_OPTIONS = [
  { id: DEFAULT_MODEL, label: "DeepSeek V4.1 Flash (text, fast)" },
  { id: VISION_MODEL, label: "GLM 5.3 Flash (vision-capable)" },
] as const;

export const DEFAULT_SETTINGS: Settings = {
  apiKey: "",
  apiBaseUrl: "",
  model: DEFAULT_MODEL,
  visionFallback: false,
  demoMode: true,
  language: "en",
  voiceLanguage: "auto",
  onDeviceOnly: false,
  voiceAutoRun: true,
  voicePauseAct: true,
};

/* -------------------------------------------------------------------------- */
/*  Message contracts (validated on EVERY boundary)                           */
/* -------------------------------------------------------------------------- */

/** Side Panel -> Background */
export const SidepanelToBgMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("RUN_PROMPT"),
    prompt: z.string().min(1).max(1000),
    mode: AgentModeSchema,
  }),
  z.strictObject({ type: z.literal("APPROVE_STEP") }),
  z.strictObject({ type: z.literal("SKIP_STEP") }),
  z.strictObject({ type: z.literal("CANCEL_PLAN") }),
  z.strictObject({ type: z.literal("GET_STATE") }),
  z.strictObject({
    type: z.literal("HIGHLIGHT_STEP"),
    stepIndex: z.number().int().nonnegative(),
  }),
  z.strictObject({ type: z.literal("CLEAR_OVERLAY") }),
  z.strictObject({ type: z.literal("CHECK_SITE_ACCESS") }),
  z.strictObject({ type: z.literal("CLEAR_PLAN_CACHE") }),
  /**
   * Speculative prep: attach the content script to the active tab before the
   * user submits (sent on prompt focus / while dictating). Never acts, never
   * reads the DOM — it only moves the injection cost off the submit path.
   */
  z.strictObject({ type: z.literal("PREWARM") }),
]);
export type SidepanelToBgMessage = z.infer<typeof SidepanelToBgMessageSchema>;

/** Background -> Content script contract lives in `contentMessages.ts` (re-exported above). */

/** Content script -> Background (runtime.sendMessage) */
export const ContentToBgMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("PONG") }),
  z.strictObject({
    type: z.literal("DOM_SNAPSHOT"),
    requestId: z.string().max(64),
    payload: DomSnapshotPayloadSchema,
  }),
  z.strictObject({
    type: z.literal("DOM_DELTA"),
    payload: DomSnapshotPayloadSchema,
  }),
  z.strictObject({
    type: z.literal("ACTION_RESULT"),
    stepIndex: z.number().int().nonnegative(),
    ok: z.boolean(),
    error: z.string().max(200).nullable(),
  }),
  z.strictObject({
    type: z.literal("WIDGET_ACTION"),
    action: z.enum(["toggle_voice", "approve", "skip", "cancel", "open_panel", "hide"]),
  }),
]);
export type ContentToBgMessage = z.infer<typeof ContentToBgMessageSchema>;

/** Background -> Side Panel (runtime.sendMessage broadcast) */
export const BgToSidepanelMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({
    type: z.literal("STATE_SNAPSHOT"),
    state: BgStateSnapshotSchema,
  }),
]);
export type BgToSidepanelMessage = z.infer<typeof BgToSidepanelMessageSchema>;

/* -------------------------------------------------------------------------- */
/*  Safe parse helpers                                                        */
/* -------------------------------------------------------------------------- */

export function parseSidepanelToBg(input: unknown): SidepanelToBgMessage | null {
  const result = SidepanelToBgMessageSchema.safeParse(input);
  return result.success ? result.data : null;
}

export function parseContentToBg(input: unknown): ContentToBgMessage | null {
  const result = ContentToBgMessageSchema.safeParse(input);
  return result.success ? result.data : null;
}

export function parseBgToSidepanel(input: unknown): BgToSidepanelMessage | null {
  const result = BgToSidepanelMessageSchema.safeParse(input);
  return result.success ? result.data : null;
}

export function parseAgentPlan(input: unknown): AgentPlan | null {
  const result = AgentPlanSchema.safeParse(input);
  return result.success ? result.data : null;
}

function pickField<T>(schema: z.ZodType<T>, value: unknown, fallback: T): T {
  const result = schema.safeParse(value);
  return result.success ? result.data : fallback;
}

/**
 * Tolerant settings loader: each field is validated and merged over defaults
 * independently, so a partial or outdated stored object (e.g. after an update
 * adds a new field) never discards the user's saved API key.
 */
export function parseSettings(input: unknown): Settings {
  const source: Record<string, unknown> =
    typeof input === "object" && input !== null && !Array.isArray(input)
      ? (input as Record<string, unknown>)
      : {};
  return {
    apiKey: pickField(z.string().max(512), source.apiKey, DEFAULT_SETTINGS.apiKey),
    apiBaseUrl: pickField(z.string().max(300), source.apiBaseUrl, DEFAULT_SETTINGS.apiBaseUrl),
    model: pickField(z.string().min(1).max(160), source.model, DEFAULT_SETTINGS.model),
    visionFallback: pickField(z.boolean(), source.visionFallback, DEFAULT_SETTINGS.visionFallback),
    demoMode: pickField(z.boolean(), source.demoMode, DEFAULT_SETTINGS.demoMode),
    language: pickField(LanguageSchema, source.language, DEFAULT_SETTINGS.language),
    voiceLanguage: pickField(
      VoiceLanguageSchema,
      source.voiceLanguage,
      DEFAULT_SETTINGS.voiceLanguage,
    ),
    onDeviceOnly: pickField(z.boolean(), source.onDeviceOnly, DEFAULT_SETTINGS.onDeviceOnly),
    voiceAutoRun: pickField(z.boolean(), source.voiceAutoRun, DEFAULT_SETTINGS.voiceAutoRun),
    voicePauseAct: pickField(z.boolean(), source.voicePauseAct, DEFAULT_SETTINGS.voicePauseAct),
  };
}
