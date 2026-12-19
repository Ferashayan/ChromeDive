import { describe, expect, it } from "vitest";
import {
  ActionStepSchema,
  BgToContentMessageSchema,
  parseBgToContent,
} from "../src/lib/contentMessages";
import { getAgentPlanJsonSchema } from "../src/lib/schema";

/**
 * The content-script message contract is defined with `zod/mini` (same Zod v4
 * core validation, ~1/10 of the bundle size in the injected content script).
 * These tests pin the exact accept/reject semantics the content script relies
 * on, so a schema edit cannot silently loosen a boundary.
 */

const step = {
  type: "click",
  targetId: 3,
  text: null,
  instructionAr: "اضغط",
  instructionEn: "Click the button",
  riskLevel: "low",
};

describe("contentMessages — zod/mini contract semantics", () => {
  it("accepts every background→content message type and round-trips it", () => {
    const valid = [
      { type: "PING" },
      { type: "EXTRACT_DOM", requestId: "r1" },
      { type: "RESOLVE_TARGET", requestId: "r2", targetId: 1 },
      { type: "SHOW_STEP", stepIndex: 0, totalSteps: 3, step, mode: "act", tone: "confirm", targetId: 3 },
      { type: "EXECUTE_ACTION", stepIndex: 2, step, mode: "guide" },
      { type: "CLEAR_OVERLAY" },
      { type: "SET_DELTA_TRACKING", enabled: true },
      { type: "SHOW_WIDGET" },
      { type: "HIDE_WIDGET" },
      {
        type: "STATE_UPDATE",
        state: "EXECUTING",
        mode: "act",
        language: "ar",
        sentenceEn: "Working…",
        sentenceAr: "جارٍ التنفيذ…",
        pending: false,
      },
      { type: "VOICE_UPDATE", listening: true, transcript: "open the page" },
    ];
    for (const msg of valid) {
      expect(BgToContentMessageSchema.safeParse(msg).success, JSON.stringify(msg)).toBe(true);
      const parsed = parseBgToContent(msg);
      expect(parsed).toEqual(msg);
    }
  });

  it("rejects unknown types, missing fields and extra (strict) keys", () => {
    expect(parseBgToContent(null)).toBeNull();
    expect(parseBgToContent("PING")).toBeNull();
    expect(parseBgToContent({ type: "NOPE" })).toBeNull();
    expect(parseBgToContent({ type: "PING", extra: true })).toBeNull();
    expect(parseBgToContent({ type: "EXTRACT_DOM" })).toBeNull();
    expect(parseBgToContent({ type: "EXTRACT_DOM", requestId: "r", extra: 1 })).toBeNull();
    expect(parseBgToContent({ type: "EXECUTE_ACTION", stepIndex: 0, step, mode: "act", extra: 1 })).toBeNull();
    expect(parseBgToContent({ type: "EXECUTE_ACTION", stepIndex: 0, step: { ...step, extra: 1 }, mode: "act" })).toBeNull();
    expect(parseBgToContent({ type: "SET_DELTA_TRACKING", enabled: "true" })).toBeNull();
  });

  it("enforces ActionStep bounds exactly like the previous standard-zod schema", () => {
    const ok = (over: Record<string, unknown>) => ActionStepSchema.safeParse({ ...step, ...over }).success;
    // targetId: integer > 0 or null
    expect(ok({ targetId: null })).toBe(true);
    expect(ok({ targetId: 1 })).toBe(true);
    expect(ok({ targetId: 0 })).toBe(false);
    expect(ok({ targetId: -1 })).toBe(false);
    expect(ok({ targetId: 1.5 })).toBe(false);
    expect(ok({ targetId: Number.NaN })).toBe(false);
    expect(ok({ targetId: Number.POSITIVE_INFINITY })).toBe(false);
    expect(ok({ targetId: 2 ** 53 })).toBe(false);
    expect(ok({ targetId: "3" })).toBe(false);
    // text: string ≤ 400 or null
    expect(ok({ text: "x".repeat(400) })).toBe(true);
    expect(ok({ text: "x".repeat(401) })).toBe(false);
    expect(ok({ text: null })).toBe(true);
    expect(ok({ text: 5 })).toBe(false);
    // instructions: 1..180 chars
    expect(ok({ instructionEn: "" })).toBe(false);
    expect(ok({ instructionAr: "" })).toBe(false);
    expect(ok({ instructionEn: "x".repeat(180) })).toBe(true);
    expect(ok({ instructionEn: "x".repeat(181) })).toBe(false);
    // enums
    expect(ok({ type: "hover" })).toBe(false);
    expect(ok({ riskLevel: "critical" })).toBe(false);
  });

  it("enforces integer/index/string-length bounds on message envelopes", () => {
    const exec = (over: Record<string, unknown>) =>
      BgToContentMessageSchema.safeParse({ type: "EXECUTE_ACTION", stepIndex: 0, step, mode: "act", ...over }).success;
    expect(exec({ stepIndex: -1 })).toBe(false);
    expect(exec({ stepIndex: 1.5 })).toBe(false);
    expect(exec({ mode: "auto" })).toBe(false);
    expect(
      BgToContentMessageSchema.safeParse({ type: "SHOW_STEP", stepIndex: 0, totalSteps: 0, step, mode: "act", tone: "act", targetId: null }).success,
    ).toBe(false);
    expect(
      BgToContentMessageSchema.safeParse({ type: "RESOLVE_TARGET", requestId: "x".repeat(65), targetId: 1 }).success,
    ).toBe(false);
    expect(
      BgToContentMessageSchema.safeParse({ type: "VOICE_UPDATE", listening: false, transcript: "x".repeat(401) }).success,
    ).toBe(false);
    expect(
      BgToContentMessageSchema.safeParse({ type: "VOICE_UPDATE", listening: false, transcript: "x".repeat(400) }).success,
    ).toBe(true);
  });

  it("AgentPlan JSON Schema keeps the ActionStep shape and property order", () => {
    const schema = getAgentPlanJsonSchema() as {
      properties: Record<string, { items?: { properties: Record<string, unknown>; additionalProperties?: boolean; required?: string[] } }>;
      required?: string[];
    };
    expect(Object.keys(schema.properties)).toEqual(["steps", "mode", "summary"]);
    const items = schema.properties.steps?.items;
    expect(items?.additionalProperties).toBe(false);
    // Field *order* inside ActionStep is intentionally not pinned here (the
    // early-act lane reorders gate-relevant fields first); the set must match.
    const fields = ["type", "targetId", "text", "instructionAr", "instructionEn", "riskLevel"];
    expect([...(items?.required ?? [])].sort()).toEqual([...fields].sort());
    expect(Object.keys(items?.properties ?? {}).sort()).toEqual([...fields].sort());
  });
});
