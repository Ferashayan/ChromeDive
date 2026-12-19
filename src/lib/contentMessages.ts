import * as z from "zod/mini";

/**
 * Content-script message contract — the minimal subset of the Zod schemas
 * that the runtime-injected content script actually validates.
 *
 * `entrypoints/content.ts` is bundled as a single-file IIFE that Chrome must
 * fetch/compile/evaluate on every fresh-tab injection, so its size is latency.
 * Importing from `@lib/schema` dragged in every schema in that module
 * (AgentPlan, BgStateSnapshot, Settings, `z.toJSONSchema`, ...). Keeping the
 * background -> content contract here lets the content bundle include only the
 * schemas it uses.
 *
 * Arch note (r25): this module uses `zod/mini` (same Zod v4 core validation
 * semantics and the same `toJSONSchema` output, ~1/10 of the bundle size).
 * `@lib/schema` re-exports these schemas and composes them with standard `zod`
 * schemas (`z.array(ActionStepSchema)`, `z.toJSONSchema(AgentPlanSchema)`),
 * which works because both share the same core schema representation.
 * `tests/schema.test.ts` keeps the differential accept/reject checks.
 */

/* -------------------------------------------------------------------------- */
/*  Core enums                                                                */
/* -------------------------------------------------------------------------- */

export const AgentModeSchema = z.enum(["guide", "act"]);
export type AgentMode = z.infer<typeof AgentModeSchema>;

export const RiskLevelSchema = z.enum(["low", "medium", "high"]);
export type RiskLevel = z.infer<typeof RiskLevelSchema>;

export const ActionStepTypeSchema = z.enum([
  "highlight",
  "click",
  "type",
  "scroll",
  "ask_confirm",
  "done",
]);
export type ActionStepType = z.infer<typeof ActionStepTypeSchema>;

export const OverlayToneSchema = z.enum(["guide", "act", "confirm"]);
export type OverlayTone = z.infer<typeof OverlayToneSchema>;

/* -------------------------------------------------------------------------- */
/*  Action step (the only plan fragment the content script receives)          */
/* -------------------------------------------------------------------------- */

export const ActionStepSchema = z.strictObject({
  // Field order is deliberate: the Safety Gate + executor read `type`,
  // `targetId`, `text` and `riskLevel`; `instructionAr`/`instructionEn` are
  // display-only. The exported JSON Schema preserves this order, so a model
  // emits the safety-relevant fields first and streaming early-act can start a
  // step before its (long) instruction strings finish streaming.
  type: ActionStepTypeSchema,
  targetId: z.nullable(z.int().check(z.gt(0))),
  text: z.nullable(z.string().check(z.maxLength(400))),
  riskLevel: RiskLevelSchema,
  instructionAr: z.string().check(z.minLength(1), z.maxLength(180)),
  instructionEn: z.string().check(z.minLength(1), z.maxLength(180)),
});
export type ActionStep = z.infer<typeof ActionStepSchema>;

/* -------------------------------------------------------------------------- */
/*  Message contracts (validated on EVERY boundary)                           */
/* -------------------------------------------------------------------------- */

const RequestIdSchema = z.string().check(z.maxLength(64));
const PositiveIntSchema = z.int().check(z.gt(0));
const StepIndexSchema = z.int().check(z.gte(0));

/** Background -> Content script (via browser.tabs.sendMessage) */
export const BgToContentMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("PING") }),
  z.strictObject({ type: z.literal("EXTRACT_DOM"), requestId: RequestIdSchema }),
  z.strictObject({
    type: z.literal("RESOLVE_TARGET"),
    requestId: RequestIdSchema,
    targetId: PositiveIntSchema,
  }),
  z.strictObject({
    type: z.literal("SHOW_STEP"),
    stepIndex: StepIndexSchema,
    totalSteps: PositiveIntSchema,
    step: ActionStepSchema,
    mode: AgentModeSchema,
    tone: OverlayToneSchema,
    targetId: z.nullable(PositiveIntSchema),
  }),
  z.strictObject({
    type: z.literal("EXECUTE_ACTION"),
    stepIndex: StepIndexSchema,
    step: ActionStepSchema,
    mode: AgentModeSchema,
  }),
  z.strictObject({ type: z.literal("CLEAR_OVERLAY") }),
  z.strictObject({ type: z.literal("SET_DELTA_TRACKING"), enabled: z.boolean() }),
  /** Floating on-page widget (Skydive-style orb + status sentence). */
  z.strictObject({ type: z.literal("SHOW_WIDGET") }),
  z.strictObject({ type: z.literal("HIDE_WIDGET") }),
  z.strictObject({
    type: z.literal("STATE_UPDATE"),
    state: z.string().check(z.maxLength(32)),
    mode: AgentModeSchema,
    language: z.enum(["ar", "en"]),
    sentenceEn: z.string().check(z.maxLength(240)),
    sentenceAr: z.string().check(z.maxLength(240)),
    pending: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("VOICE_UPDATE"),
    listening: z.boolean(),
    transcript: z.string().check(z.maxLength(400)),
  }),
]);
export type BgToContentMessage = z.infer<typeof BgToContentMessageSchema>;

/* -------------------------------------------------------------------------- */
/*  Safe parse helpers                                                        */
/* -------------------------------------------------------------------------- */

export function parseBgToContent(input: unknown): BgToContentMessage | null {
  const result = BgToContentMessageSchema.safeParse(input);
  return result.success ? result.data : null;
}
