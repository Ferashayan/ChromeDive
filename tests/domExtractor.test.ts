import { describe, expect, it } from "vitest";
import {
  shouldSkipHiddenAncestor,
  type AncestorVisibilityDescriptor,
} from "@lib/domExtractor";
import { DomSnapshotPayloadSchema } from "@lib/schema";

const visible: AncestorVisibilityDescriptor = {
  ariaHidden: false,
  inert: false,
  opacityZero: false,
  visibility: "visible",
};

describe("shouldSkipHiddenAncestor (ancestor visibility)", () => {
  it("keeps elements with no ancestors or only visible ancestors", () => {
    expect(shouldSkipHiddenAncestor([])).toBe(false);
    expect(shouldSkipHiddenAncestor([visible, { ...visible }])).toBe(false);
  });

  it("skips elements under aria-hidden='true'", () => {
    expect(shouldSkipHiddenAncestor([visible, { ...visible, ariaHidden: true }])).toBe(true);
  });

  it("skips elements under an inert ancestor", () => {
    expect(shouldSkipHiddenAncestor([{ ...visible, inert: true }])).toBe(true);
  });

  it("skips elements under an opacity:0 ancestor (opacity is multiplicative)", () => {
    expect(shouldSkipHiddenAncestor([visible, { ...visible, opacityZero: true }])).toBe(true);
  });

  it("skips elements under visibility hidden or collapse ancestors", () => {
    expect(shouldSkipHiddenAncestor([{ ...visible, visibility: "hidden" }])).toBe(true);
    expect(shouldSkipHiddenAncestor([visible, { ...visible, visibility: "collapse" }])).toBe(true);
    expect(shouldSkipHiddenAncestor([{ ...visible, visibility: "inherit" }])).toBe(false);
  });

  it("does not treat offscreen/positioned ancestors as hidden", () => {
    // Only the listed traits hide descendants; geometry is handled elsewhere.
    expect(shouldSkipHiddenAncestor([{ ...visible }, { ...visible }])).toBe(false);
  });
});

describe("DomSnapshotPayloadSchema snapshotGen", () => {
  const payload = {
    url: "https://example.com",
    title: "Example",
    viewport: { width: 1280, height: 720, scrollX: 0, scrollY: 0 },
    elements: [],
    isDelta: false,
  };

  it("accepts payloads with and without snapshotGen", () => {
    expect(DomSnapshotPayloadSchema.safeParse(payload).success).toBe(true);
    expect(DomSnapshotPayloadSchema.safeParse({ ...payload, snapshotGen: 0 }).success).toBe(true);
    expect(DomSnapshotPayloadSchema.safeParse({ ...payload, snapshotGen: 7 }).success).toBe(true);
  });

  it("rejects negative or non-integer snapshotGen", () => {
    expect(DomSnapshotPayloadSchema.safeParse({ ...payload, snapshotGen: -1 }).success).toBe(false);
    expect(DomSnapshotPayloadSchema.safeParse({ ...payload, snapshotGen: 1.5 }).success).toBe(false);
    expect(DomSnapshotPayloadSchema.safeParse({ ...payload, snapshotGen: "2" }).success).toBe(false);
  });
});
