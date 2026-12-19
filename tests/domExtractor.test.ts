import { describe, expect, it } from "vitest";
import {
  buildTableContext,
  columnLetter,
  describedByLabel,
  shouldSkipHiddenAncestor,
  tableContextForCell,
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

describe("table context helpers", () => {
  it("joins non-empty parts with a middle dot and drops duplicates", () => {
    expect(buildTableContext("SheetDive", "Row 2", "B — Total ($)")).toBe(
      "SheetDive · Row 2 · B — Total ($)",
    );
    expect(buildTableContext("", "Row 2", "B — Total ($)")).toBe("Row 2 · B — Total ($)");
    expect(buildTableContext("SheetDive", "SheetDive", "  ")).toBe("SheetDive");
    expect(buildTableContext("", "", "")).toBe("");
    expect(buildTableContext(" SheetDive ", " Row 2 ", " B ")).toBe("SheetDive · Row 2 · B");
  });

  it("caps context at 60 characters", () => {
    const long = buildTableContext("A".repeat(40), "B".repeat(40), "C".repeat(40));
    expect(long.length).toBeLessThanOrEqual(60);
    expect(long.endsWith("…")).toBe(true);
  });

  it("maps 1-based column indices to spreadsheet letters", () => {
    expect(columnLetter(1)).toBe("A");
    expect(columnLetter(2)).toBe("B");
    expect(columnLetter(26)).toBe("Z");
    expect(columnLetter(27)).toBe("AA");
    expect(columnLetter(52)).toBe("AZ");
    expect(columnLetter(53)).toBe("BA");
    expect(columnLetter(0)).toBe("");
    expect(columnLetter(-3)).toBe("");
    expect(columnLetter(Number.NaN)).toBe("");
  });

  it("builds cell context from caption, row header and column header", () => {
    expect(
      tableContextForCell({
        caption: "SheetDive",
        rowLabel: "2",
        columnHeader: "B — Total ($)",
        columnIndex: 3,
      }),
    ).toBe("SheetDive · Row 2 · B — Total ($)");
  });

  it("formats numeric row headers as 'Row N' and keeps text row headers as-is", () => {
    expect(tableContextForCell({ rowLabel: "12", columnHeader: "Item" })).toBe("Row 12 · Item");
    expect(tableContextForCell({ rowLabel: "Q1", columnHeader: "Revenue" })).toBe("Q1 · Revenue");
    expect(tableContextForCell({ rowIndex: 4, columnHeader: "Total" })).toBe("Row 4 · Total");
  });

  it("falls back to the cell label, then to 'Column <letter>'", () => {
    expect(tableContextForCell({ rowLabel: "2", cellLabel: "Cell B2" })).toBe("Row 2 · Cell B2");
    expect(tableContextForCell({ rowIndex: 2, columnIndex: 2 })).toBe("Row 2 · Column B");
    expect(tableContextForCell({ columnIndex: 27 })).toBe("Column AA");
    expect(tableContextForCell({})).toBe("");
  });

  it("never exceeds 60 characters for long header text", () => {
    const ctx = tableContextForCell({
      caption: "Quarterly Budget — SheetDive",
      rowLabel: "2026",
      columnHeader: "Total expenses after adjustments and taxes",
    });
    expect(ctx.length).toBeLessThanOrEqual(60);
  });
});

describe("describedByLabel (aria-describedby fallback)", () => {
  it("joins referenced texts, skipping empty or missing targets", () => {
    expect(describedByLabel(["Enter the amount", null, undefined, "  in USD  "])).toBe(
      "Enter the amount in USD",
    );
    expect(describedByLabel([])).toBe("");
    expect(describedByLabel(["", "   "])).toBe("");
  });

  it("collapses whitespace and caps at 120 characters", () => {
    const label = describedByLabel(["Format:\n  digits only", "e.g. 1200"]);
    expect(label).toBe("Format: digits only e.g. 1200");
    const long = describedByLabel(["x".repeat(200)]);
    expect(long.length).toBe(120);
    expect(long.endsWith("…")).toBe(true);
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
