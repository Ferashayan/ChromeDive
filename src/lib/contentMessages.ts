import { z } from "zod";

/**
 * Content-script message contract — the minimal subset of the Zod schemas
 * that the runtime-injected content script actually validates.
 *
 * `entrypoints/content.ts` is bundled as a single-file IIFE; importing from
 * `@lib/schema` dragged in every schema in that module (AgentPlan,
 * BgStateSnapshot, Settings, `z.toJSONSchema`, ...). Keeping the
 * background -> content contract here lets the content bundle include only
 * the schemas it uses. `@lib/schema` re-exports all of these so every other
 * consumer and test sees the exact same objects and validation semantics.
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
  targetId: z.number().int().positive().nullable(),
  text: z.string().max(400).nullable(),
  riskLevel: RiskLevelSchema,
  instructionAr: z.string().min(1).max(180),
  instructionEn: z.string().min(1).max(180),
});
export type ActionStep = z.infer<typeof ActionStepSchema>;

/* -------------------------------------------------------------------------- */
/*  Message contracts (validated on EVERY boundary)                           */
/* -------------------------------------------------------------------------- */

/** Background -> Content script (via browser.tabs.sendMessage) */
export const BgToContentMessageSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("PING") }),
  z.strictObject({ type: z.literal("EXTRACT_DOM"), requestId: z.string().max(64) }),
  z.strictObject({
    type: z.literal("RESOLVE_TARGET"),
    requestId: z.string().max(64),
    targetId: z.number().int().positive(),
  }),
  z.strictObject({
    type: z.literal("SHOW_STEP"),
    stepIndex: z.number().int().nonnegative(),
    totalSteps: z.number().int().positive(),
    step: ActionStepSchema,
    mode: AgentModeSchema,
    tone: OverlayToneSchema,
    targetId: z.number().int().positive().nullable(),
  }),
  z.strictObject({
    type: z.literal("EXECUTE_ACTION"),
    stepIndex: z.number().int().nonnegative(),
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
    state: z.string().max(32),
    mode: AgentModeSchema,
    language: z.enum(["ar", "en"]),
    sentenceEn: z.string().max(240),
    sentenceAr: z.string().max(240),
    pending: z.boolean(),
  }),
  z.strictObject({
    type: z.literal("VOICE_UPDATE"),
    listening: z.boolean(),
    transcript: z.string().max(400),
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
