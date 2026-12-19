import { afterEach, describe, expect, it, vi } from "vitest";
import {
  buildDialogContext,
  buildTableContext,
  columnLetter,
  describedByLabel,
  dialogContextFor,
  detectRole,
  dialogNameFor,
  extractElementMeta,
  hashSnapshotSignatures,
  iconTextFromAlts,
  includeTableCaption,
  inputButtonText,
  memoizedHasInteractiveAncestor,
  mergeContextWithHint,
  pickImplicitFieldLabel,
  pickLabelSource,
  pickNearbyContext,
  pseudoContentText,
  scoreRect,
  shouldSkipHiddenAncestor,
  tableContextForCell,
  type AncestorVisibilityDescriptor,
  type LabelSourceDescriptor,
} from "@lib/domExtractor";
import { DomSnapshotPayloadSchema, type DomElementSnapshot } from "@lib/schema";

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

  it("only repeats the table caption when the scope has multiple tables", () => {
    expect(includeTableCaption(0)).toBe(false);
    expect(includeTableCaption(1)).toBe(false);
    expect(includeTableCaption(2)).toBe(true);
    expect(includeTableCaption(5)).toBe(true);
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

describe("pickLabelSource (shared label priority)", () => {
  const full: Required<Omit<LabelSourceDescriptor, "maxLength">> = {
    ariaLabel: "aria-label",
    labelledBy: "labelled-by",
    labelText: "label",
    text: "text",
    title: "title",
    placeholder: "placeholder",
    implicitLabel: "implicit",
    name: "name",
    describedBy: "described-by",
    id: "id",
  };
  const order: readonly (keyof typeof full)[] = [
    "ariaLabel",
    "labelledBy",
    "labelText",
    "text",
    "title",
    "placeholder",
    "implicitLabel",
    "name",
    "describedBy",
    "id",
  ];

  it("follows the documented priority order", () => {
    const remaining: LabelSourceDescriptor = { ...full };
    for (const key of order) {
      expect(pickLabelSource(remaining)).toBe(full[key]);
      delete remaining[key];
    }
    expect(pickLabelSource(remaining)).toBe("");
  });

  it("skips missing, empty and whitespace-only sources", () => {
    expect(
      pickLabelSource({
        ariaLabel: "   ",
        labelledBy: "",
        labelText: "\n\t",
        text: "Save changes",
        title: "Title",
      }),
    ).toBe("Save changes");
    expect(pickLabelSource({ ariaLabel: undefined, text: "  Save   changes " })).toBe(
      "Save changes",
    );
    expect(pickLabelSource({})).toBe("");
  });

  it("collapses whitespace and truncates to maxLength", () => {
    expect(pickLabelSource({ ariaLabel: "  Delete\n  all  ", maxLength: 120 })).toBe(
      "Delete all",
    );
    const long = pickLabelSource({ text: "x".repeat(200), maxLength: 120 });
    expect(long.length).toBe(120);
    expect(long.endsWith("…")).toBe(true);
    expect(pickLabelSource({ text: "y".repeat(200) }).length).toBe(200);
  });

  it("implicit adjacent text beats name/describedby/id but loses to real labels", () => {
    expect(
      pickLabelSource({ implicitLabel: "Invoice number", name: "field_3", id: "input-3" }),
    ).toBe("Invoice number");
    expect(pickLabelSource({ implicitLabel: "Invoice number", placeholder: "Type here" })).toBe(
      "Type here",
    );
    expect(pickLabelSource({ implicitLabel: "Invoice number", labelText: "Full name" })).toBe(
      "Full name",
    );
  });
});

describe("iconTextFromAlts (icon-only control text)", () => {
  it("returns the first non-empty icon alternative", () => {
    expect(iconTextFromAlts(["", "   ", "Edit draft"])).toBe("Edit draft");
    expect(iconTextFromAlts(["Copy invoice number"])).toBe("Copy invoice number");
  });

  it("skips non-string and empty input", () => {
    expect(iconTextFromAlts([null, undefined, "   "])).toBe("");
    expect(iconTextFromAlts([])).toBe("");
  });

  it("collapses whitespace and caps at 120 characters", () => {
    expect(iconTextFromAlts(["  Delete\n  draft  "])).toBe("Delete draft");
    const long = iconTextFromAlts(["x".repeat(200)]);
    expect(long.length).toBe(120);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("inputButtonText (input[type=submit|button|reset|image] labels)", () => {
  it("uses the authored value for submit/button/reset inputs", () => {
    expect(inputButtonText("submit", "Search")).toBe("Search");
    expect(inputButtonText("BUTTON", "  Delete   all ")).toBe("Delete all");
    expect(inputButtonText("reset", "Clear")).toBe("Clear");
  });

  it("uses alt for image buttons and ignores text-field types", () => {
    expect(inputButtonText("image", "", "Submit order")).toBe("Submit order");
    expect(inputButtonText("text", "typed value")).toBe("");
    expect(inputButtonText("email", "a@b.c")).toBe("");
    expect(inputButtonText("submit", "")).toBe("");
  });
});

describe("detectRole (input button types)", () => {
  const fakeInput = (attrs: Record<string, string>): HTMLElement =>
    ({
      tagName: "INPUT",
      getAttribute: (name: string) => attrs[name] ?? null,
      hasAttribute: (name: string) => name in attrs,
    }) as unknown as HTMLElement;

  it("classifies submit/button/reset/image inputs as buttons, not text fields", () => {
    expect(detectRole(fakeInput({ type: "submit" }))).toBe("button");
    expect(detectRole(fakeInput({ type: "button" }))).toBe("button");
    expect(detectRole(fakeInput({ type: "reset" }))).toBe("button");
    expect(detectRole(fakeInput({ type: "image" }))).toBe("button");
    expect(detectRole(fakeInput({ type: "text" }))).toBe("input");
    expect(detectRole(fakeInput({}))).toBe("input");
  });
});

describe("pickImplicitFieldLabel (adjacent visible text for unlabeled fields)", () => {
  it("prefers the parent's own leading text, then the nearest preceding sibling", () => {
    expect(pickImplicitFieldLabel(["Invoice number"], "")).toBe("Invoice number");
    expect(pickImplicitFieldLabel([], "Notes")).toBe("Notes");
    expect(pickImplicitFieldLabel(["Vendor email"], "Invoice number")).toBe("Invoice number");
  });

  it("skips empty sources and caps at 60 characters", () => {
    expect(pickImplicitFieldLabel(["   ", "", null], "  ")).toBe("");
    const long = pickImplicitFieldLabel([], "x".repeat(100));
    expect(long.length).toBe(60);
    expect(long.endsWith("…")).toBe(true);
  });
});

describe("mergeContextWithHint (section context + aria-describedby hint)", () => {
  it("appends the hint when it adds information", () => {
    expect(mergeContextWithHint("Invoices", "Download invoice 204")).toBe(
      "Invoices · Download invoice 204",
    );
    expect(mergeContextWithHint("Invoice details", "Format: digits only")).toBe(
      "Invoice details · Format: digits only",
    );
  });

  it("returns the hint alone when there is no context, and the context alone when the hint is empty", () => {
    expect(mergeContextWithHint("", "Archive invoice 204")).toBe("Archive invoice 204");
    expect(mergeContextWithHint("Payments", "")).toBe("Payments");
  });

  it("does not duplicate a hint already contained in the context (or vice versa)", () => {
    expect(mergeContextWithHint("Archive invoice 204", "Archive invoice 204")).toBe(
      "Archive invoice 204",
    );
    expect(mergeContextWithHint("Invoices · Archive invoice 204", "Archive invoice 204")).toBe(
      "Invoices · Archive invoice 204",
    );
    expect(mergeContextWithHint("Archive", "Archive invoice 204")).toBe("Archive invoice 204");
  });

  it("caps the combined context at 60 characters", () => {
    const merged = mergeContextWithHint("x".repeat(40), "y".repeat(40));
    expect(merged.length).toBe(60);
    expect(merged.endsWith("…")).toBe(true);
  });
});

describe("pickNearbyContext (section/context priority)", () => {
  it("prefers a real heading or legend over any aria-label", () => {
    expect(pickNearbyContext({ headingTexts: ["Payments"], otherAriaLabels: ["Pay now"] })).toBe(
      "Payments",
    );
    expect(pickNearbyContext({ headingTexts: [""], containerAriaLabel: "Billing" })).toBe(
      "Billing",
    );
  });

  it("falls back to the container's own aria-label before other descendants'", () => {
    expect(
      pickNearbyContext({
        headingTexts: [],
        containerAriaLabel: "Account",
        otherAriaLabels: ["Review account summary"],
      }),
    ).toBe("Account");
    expect(pickNearbyContext({ otherAriaLabels: ["Select message from Amina"] })).toBe(
      "Select message from Amina",
    );
  });

  it("returns empty when every source is empty", () => {
    expect(pickNearbyContext({})).toBe("");
    expect(pickNearbyContext({ headingTexts: ["  "], containerAriaLabel: "" })).toBe("");
  });

  it("caps context at 60 characters", () => {
    const ctx = pickNearbyContext({ headingTexts: ["x".repeat(100)] });
    expect(ctx.length).toBe(60);
    expect(ctx.endsWith("…")).toBe(true);
  });
});

describe("extractElementMeta (label parity with snapshot)", () => {
  class FakeDocument {
    private readonly byId: Map<string, { innerText: string }>;
    constructor(byId: Record<string, string>) {
      this.byId = new Map(Object.entries(byId).map(([key, value]) => [key, { innerText: value }]));
    }
    getElementById(id: string): { innerText: string } | null {
      return this.byId.get(id) ?? null;
    }
  }

  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubGlobals(): void {
    vi.stubGlobal("Document", FakeDocument);
    vi.stubGlobal("window", {
      getComputedStyle: () => ({
        display: "block",
        visibility: "visible",
        opacity: "1",
        pointerEvents: "auto",
      }),
    });
  }

  function fakeElement(
    attrs: Record<string, string>,
    opts: { id?: string; text?: string; labels?: { innerText: string }[]; root?: FakeDocument } = {},
  ): HTMLElement {
    const root = opts.root ?? new FakeDocument({});
    return {
      tagName: "BUTTON",
      id: opts.id ?? "",
      labels: opts.labels,
      innerText: opts.text ?? "",
      textContent: opts.text ?? "",
      hidden: false,
      parentElement: null,
      getAttribute: (name: string) => attrs[name] ?? null,
      hasAttribute: (name: string) => name in attrs,
      getBoundingClientRect: () => ({ width: 80, height: 24 }),
      getRootNode: () => root,
    } as unknown as HTMLElement;
  }

  it("resolves aria-labelledby for label and meta.ariaLabel when aria-label is absent", () => {
    stubGlobals();
    const root = new FakeDocument({ "lbl-1": "Delete  all", "lbl-2": "items" });
    const meta = extractElementMeta(
      fakeElement({ "aria-labelledby": "lbl-1 lbl-2", "aria-describedby": "desc-1" }, { root }),
    );
    expect(meta.label).toBe("Delete all items");
    expect(meta.ariaLabel).toBe("Delete all items");
  });

  it("keeps aria-label primary and surfaces the title attribute", () => {
    stubGlobals();
    const meta = extractElementMeta(
      fakeElement({ "aria-label": "Archive message", title: "Archive now" }),
    );
    expect(meta.label).toBe("Archive message");
    expect(meta.ariaLabel).toBe("Archive message");
    expect(meta.title).toBe("Archive now");
  });

  it("falls back through <label>, name and aria-describedby like the snapshot", () => {
    stubGlobals();
    const root = new FakeDocument({ "help-1": "Press to submit order" });
    expect(extractElementMeta(fakeElement({}, { labels: [{ innerText: "Email address" }] })).label).toBe(
      "Email address",
    );
    expect(extractElementMeta(fakeElement({ name: "submit_order", "aria-describedby": "help-1" }, { root })).label).toBe(
      "submit_order",
    );
    expect(extractElementMeta(fakeElement({ "aria-describedby": "help-1" }, { root })).label).toBe(
      "Press to submit order",
    );
  });
});

describe("pseudoContentText + aria-describedby gate metadata (round 25)", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function stubPseudo(contentByPseudo: Record<string, string>): void {
    vi.stubGlobal("Document", LocalDocument);
    vi.stubGlobal("window", {
      getComputedStyle: (_el: unknown, pseudo?: string) => ({
        display: "block",
        visibility: "visible",
        opacity: "1",
        pointerEvents: "auto",
        content: contentByPseudo[pseudo ?? ""] ?? "none",
      }),
    });
  }

  class LocalDocument {
    private readonly byId: Map<string, { innerText: string }>;
    constructor(byId: Record<string, string>) {
      this.byId = new Map(Object.entries(byId).map(([key, value]) => [key, { innerText: value }]));
    }
    getElementById(id: string): { innerText: string } | null {
      return this.byId.get(id) ?? null;
    }
  }

  function fakeElement(
    attrs: Record<string, string>,
    opts: { id?: string; text?: string; root?: LocalDocument } = {},
  ): HTMLElement {
    const root = opts.root ?? new LocalDocument({});
    return {
      tagName: "BUTTON",
      id: opts.id ?? "",
      innerText: opts.text ?? "",
      textContent: opts.text ?? "",
      hidden: false,
      parentElement: null,
      getAttribute: (name: string) => attrs[name] ?? null,
      hasAttribute: (name: string) => name in attrs,
      getBoundingClientRect: () => ({ width: 80, height: 24 }),
      getRootNode: () => root,
    } as unknown as HTMLElement;
  }

  it("extracts quoted ::before / ::after CSS content and ignores non-string content", () => {
    stubPseudo({ "::before": '"Delete account"' });
    expect(pseudoContentText({} as HTMLElement)).toBe("Delete account");

    stubPseudo({ "::before": '"Delete" " account"', "::after": "' now'" });
    expect(pseudoContentText({} as HTMLElement)).toBe("Delete account now");

    stubPseudo({ "::before": '"Say \\"hi\\""' });
    expect(pseudoContentText({} as HTMLElement)).toBe('Say "hi"');

    stubPseudo({ "::before": "none", "::after": "normal" });
    expect(pseudoContentText({} as HTMLElement)).toBe("");

    stubPseudo({ "::before": "url(icon.png)", "::after": "counter(item)" });
    expect(pseudoContentText({} as HTMLElement)).toBe("");
  });

  it("extractElementMeta surfaces pseudo content on the element meta", () => {
    stubPseudo({ "::before": '"Delete account"' });
    const meta = extractElementMeta(fakeElement({ id: "x" }, { id: "x" }));
    expect(meta.pseudo).toBe("Delete account");
  });

  it("extractElementMeta surfaces aria-describedby as ariaLabel when no aria-label/labelledby exists", () => {
    stubPseudo({});
    const root = new LocalDocument({ "desc-1": "Delete account permanently" });
    const meta = extractElementMeta(
      fakeElement({ "aria-describedby": "desc-1" }, { text: "Continue", root }),
    );
    expect(meta.label).toBe("Continue");
    expect(meta.ariaLabel).toBe("Delete account permanently");
  });
});

describe("dialog context helpers", () => {
  it("prefixes 'Dialog: <name>' when there is no existing context", () => {
    expect(buildDialogContext("Checkout", "")).toBe("Dialog: Checkout");
    expect(buildDialogContext("  Checkout ", "")).toBe("Dialog: Checkout");
    expect(buildDialogContext("Checkout")).toBe("Dialog: Checkout");
  });

  it("returns the existing context unchanged when there is no dialog name", () => {
    expect(buildDialogContext("", "")).toBe("");
    expect(buildDialogContext("", "Shipping address")).toBe("Shipping address");
    expect(dialogContextFor("", "Shipping address")).toBe("Shipping address");
  });

  it("prefixes when the existing context is just the dialog name", () => {
    expect(buildDialogContext("Checkout", "Checkout")).toBe("Dialog: Checkout");
    expect(buildDialogContext("checkout", " Checkout ")).toBe("Dialog: Checkout");
  });

  it("keeps an already-prefixed context as-is", () => {
    expect(buildDialogContext("Checkout", "Dialog: Checkout")).toBe("Dialog: Checkout");
    expect(buildDialogContext("Other", "dialog: Previously opened")).toBe("dialog: Previously opened");
  });

  it("combines dialog name with a plain existing context when it fits", () => {
    expect(buildDialogContext("Checkout", "Shipping address")).toBe(
      "Dialog: Checkout · Shipping address",
    );
    expect(dialogContextFor("Checkout", "Shipping address")).toBe(
      "Dialog: Checkout · Shipping address",
    );
  });

  it("prefers a more specific existing context over losing information", () => {
    // An existing context that already names the dialog is prefixed if it fits.
    expect(buildDialogContext("SheetDive", "SheetDive · Row 2 · B — Total ($)")).toBe(
      "Dialog: SheetDive · Row 2 · B — Total ($)",
    );
    // A different composite (table/section) context is never truncated by a prefix.
    expect(buildDialogContext("Expense review", "SheetDive · Row 2 · B — Total ($)")).toBe(
      "SheetDive · Row 2 · B — Total ($)",
    );
    // A combined context that would exceed 60 chars keeps the specific one.
    const longSpecific = "Shipping ".repeat(7).trim();
    expect(buildDialogContext("Checkout", longSpecific)).toBe(longSpecific.slice(0, 59) + "…");
  });

  it("never exceeds 60 characters", () => {
    expect(buildDialogContext("A".repeat(80), "").length).toBeLessThanOrEqual(60);
    expect(buildDialogContext("Checkout", "A".repeat(80)).length).toBeLessThanOrEqual(60);
  });

  it("dialogContextFor is the no-name passthrough of buildDialogContext", () => {
    expect(dialogContextFor("Checkout")).toBe(buildDialogContext("Checkout"));
    expect(dialogContextFor("Checkout", "Shipping address")).toBe(
      buildDialogContext("Checkout", "Shipping address"),
    );
  });
});

describe("dialogNameFor (accessible dialog name)", () => {
  function fakeDialog(
    attrs: Record<string, string>,
    headingText = "",
  ): Element {
    return {
      getAttribute: (name: string) => attrs[name] ?? null,
      querySelector: (selector: string) =>
        selector.includes("h1") && headingText ? { innerText: headingText } : null,
      getRootNode: () => null,
    } as unknown as Element;
  }

  it("prefers aria-label over a heading and title", () => {
    expect(dialogNameFor(fakeDialog({ "aria-label": "Confirm  purchase " }, "Heading"))).toBe(
      "Confirm purchase",
    );
    expect(dialogNameFor(fakeDialog({ title: "Tooltip" }, "Heading"))).toBe("Heading");
    expect(dialogNameFor(fakeDialog({ title: " Tooltip " }))).toBe("Tooltip");
    expect(dialogNameFor(fakeDialog({}))).toBe("");
  });

  it("caps the name at 60 characters", () => {
    const name = dialogNameFor(fakeDialog({ "aria-label": "A".repeat(120) }));
    expect(name.length).toBeLessThanOrEqual(60);
    expect(name.endsWith("…")).toBe(true);
  });
});

describe("hashSnapshotSignatures (no-visible-change detection)", () => {
  const base: DomElementSnapshot = {
    id: 1,
    role: "checkbox",
    tag: "input",
    type: "checkbox",
    label: "Accept terms",
    text: "",
    valueMasked: true,
    disabled: false,
    checked: false,
    rect: { x: 10, y: 20, width: 16, height: 16 },
  };
  const select: DomElementSnapshot = {
    id: 2,
    role: "select",
    tag: "select",
    label: "Category",
    text: "",
    valueMasked: true,
    disabled: false,
    options: ["Food", "Travel"],
    selectedOption: "Food",
    rect: { x: 10, y: 50, width: 120, height: 24 },
  };
  const button: DomElementSnapshot = {
    id: 3,
    role: "button",
    tag: "button",
    label: "Save",
    text: "Save",
    valueMasked: false,
    disabled: false,
    rect: { x: 10, y: 90, width: 80, height: 32 },
  };
  const snaps = (): DomElementSnapshot[] => [base, select, button];

  it("returns the same hash for identical snapshots (ids and geometry ignored)", () => {
    const a = hashSnapshotSignatures(snaps());
    const b = hashSnapshotSignatures(snaps());
    expect(a).toBe(b);
    // Geometry / id changes alone must not count as a visible change.
    const moved = snaps().map((s, i) => ({
      ...s,
      id: s.id + 100 + i,
      ...(s.rect ? { rect: { ...s.rect, x: s.rect.x + 40, y: s.rect.y + 40 } } : {}),
    }));
    expect(hashSnapshotSignatures(moved)).toBe(a);
  });

  it("changes the hash when checked state changes", () => {
    const toggled = snaps();
    toggled[0] = { ...base, checked: true };
    expect(hashSnapshotSignatures(toggled)).not.toBe(hashSnapshotSignatures(snaps()));
  });

  it("changes the hash when options or selectedOption change", () => {
    const withOption = snaps();
    withOption[1] = { ...select, options: ["Food", "Travel", "Other"] };
    expect(hashSnapshotSignatures(withOption)).not.toBe(hashSnapshotSignatures(snaps()));
    const withSelection = snaps();
    withSelection[1] = { ...select, selectedOption: "Travel" };
    expect(hashSnapshotSignatures(withSelection)).not.toBe(hashSnapshotSignatures(snaps()));
  });

  it("changes the hash when disabled or label changes", () => {
    const disabled = snaps();
    disabled[2] = { ...button, disabled: true };
    expect(hashSnapshotSignatures(disabled)).not.toBe(hashSnapshotSignatures(snaps()));
    const relabeled = snaps();
    relabeled[2] = { ...button, label: "Saved", text: "Saved" };
    expect(hashSnapshotSignatures(relabeled)).not.toBe(hashSnapshotSignatures(snaps()));
  });

  it("changes the hash when an element enters or leaves a dialog", () => {
    const inDialog = snaps();
    inDialog[2] = { ...button, inDialog: true };
    expect(hashSnapshotSignatures(inDialog)).not.toBe(hashSnapshotSignatures(snaps()));
    const explicitFalse = snaps();
    explicitFalse[2] = { ...button, inDialog: false };
    expect(hashSnapshotSignatures(explicitFalse)).toBe(hashSnapshotSignatures(snaps()));
  });

  it("changes the hash when the element count changes", () => {
    const fewer = snaps().slice(0, 2);
    expect(hashSnapshotSignatures(fewer)).not.toBe(hashSnapshotSignatures(snaps()));
    expect(hashSnapshotSignatures([])).toBe(hashSnapshotSignatures([]));
  });

  it("is deterministic and fixed-width hex", () => {
    const h = hashSnapshotSignatures(snaps());
    expect(h).toMatch(/^[0-9a-f]{16}$/);
    expect(hashSnapshotSignatures(snaps())).toBe(h);
  });
});

describe("scoreRect (snapshot ranking from a measured rect)", () => {
  it("ranks in-viewport elements before offscreen ones", () => {
    const inView = { left: 100, top: 100, right: 200, bottom: 130, width: 100, height: 30 };
    const offscreen = { left: 100, top: 5000, right: 200, bottom: 5030, width: 100, height: 30 };
    expect(scoreRect(inView, 1280, 720)).toBeLessThan(1000);
    expect(scoreRect(offscreen, 1280, 720)).toBeGreaterThanOrEqual(1000);
    expect(scoreRect(inView, 1280, 720)).toBeLessThan(scoreRect(offscreen, 1280, 720));
  });

  it("prefers elements closer to the viewport centre among in-viewport elements", () => {
    const centre = { left: 600, top: 320, right: 680, bottom: 400, width: 80, height: 80 };
    const corner = { left: 0, top: 0, right: 80, bottom: 30, width: 80, height: 30 };
    expect(scoreRect(centre, 1280, 720)).toBeLessThan(scoreRect(corner, 1280, 720));
  });

  it("treats edge-touching rects as intersecting and normalises distance by viewport size", () => {
    const edge = { left: -50, top: 10, right: 10, bottom: 40, width: 60, height: 30 };
    expect(scoreRect(edge, 1280, 720)).toBeLessThan(1000);
    const far = { left: 1280, top: 720, right: 1380, bottom: 750, width: 100, height: 30 };
    expect(scoreRect(far, 1280, 720)).toBeGreaterThanOrEqual(1000);
    // Distance component is in [0, ~1]; offscreen adds exactly 1000.
    expect(scoreRect(far, 1280, 720)).toBeLessThan(1001.5);
  });
});

describe("memoizedHasInteractiveAncestor", () => {
  type Node = { id: string; parent: Node | null };
  const node = (id: string, parent: Node | null): Node => ({ id, parent });

  it("walks composed ancestors and detects an interactive one", () => {
    const root = node("root", null);
    const form = node("form", root);
    const button = node("button", form);
    const span = node("span", button);
    const interactive = new Set([button]);
    const cache = new Map<Node, boolean>();
    const isInteractive = (n: Node) => interactive.has(n);
    const parentOf = (n: Node) => n.parent;
    expect(memoizedHasInteractiveAncestor(span, isInteractive, parentOf, cache)).toBe(true);
    expect(memoizedHasInteractiveAncestor(button, isInteractive, parentOf, cache)).toBe(false);
    expect(memoizedHasInteractiveAncestor(form, isInteractive, parentOf, cache)).toBe(false);
  });

  it("reuses cached ancestor results across siblings without caching the interactive node itself", () => {
    const root = node("root", null);
    const wrapper = node("wrapper", root);
    const button = node("button", wrapper);
    const interactive = new Set([button]);
    const cache = new Map<Node, boolean>();
    let parentCalls = 0;
    const isInteractive = (n: Node) => interactive.has(n);
    const parentOf = (n: Node) => {
      parentCalls += 1;
      return n.parent;
    };
    const a = node("a", button);
    const b = node("b", button);
    const c = node("c", button);
    expect(memoizedHasInteractiveAncestor(a, isInteractive, parentOf, cache)).toBe(true);
    const callsAfterFirst = parentCalls;
    expect(memoizedHasInteractiveAncestor(b, isInteractive, parentOf, cache)).toBe(true);
    expect(memoizedHasInteractiveAncestor(c, isInteractive, parentOf, cache)).toBe(true);
    // Each sibling walks exactly one parent step; the chain above is not re-walked.
    expect(parentCalls - callsAfterFirst).toBe(2);
    // The interactive button itself is never reported as having an interactive ancestor.
    expect(memoizedHasInteractiveAncestor(button, isInteractive, parentOf, cache)).toBe(false);
  });

  it("returns false for roots with no ancestors", () => {
    const root = node("root", null);
    expect(
      memoizedHasInteractiveAncestor(root, () => true, (n) => n.parent, new Map()),
    ).toBe(false);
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

  it("accepts elements with or without rect (rect is optional / no longer emitted)", () => {
    const element = {
      id: 1,
      role: "button",
      tag: "button",
      label: "Save",
      text: "Save",
      valueMasked: false,
      disabled: false,
    };
    expect(
      DomSnapshotPayloadSchema.safeParse({ ...payload, elements: [element] }).success,
    ).toBe(true);
    expect(
      DomSnapshotPayloadSchema.safeParse({
        ...payload,
        elements: [{ ...element, rect: { x: 0, y: 0, width: 10, height: 10 } }],
      }).success,
    ).toBe(true);
  });
});
