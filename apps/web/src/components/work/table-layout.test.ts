import { describe, expect, it } from "vitest";
import {
  MAX_TABLE_COLUMN_WIDTH,
  MIN_TABLE_COLUMN_WIDTH,
  moveColumn,
  readColumnLayout,
  readColumnWidths,
  stepColumnWidth,
  writeColumnLayout,
  writeColumnWidths,
} from "./table-layout";

const columns = ["status", "priority", "due", "start"] as const;

describe("column layout", () => {
  it("starts from the default order and hidden set", () => {
    const layout = readColumnLayout([], columns, ["start"]);
    expect(layout.order).toEqual(columns);
    expect([...layout.hidden]).toEqual(["start"]);
  });

  it("round-trips order and visibility through one list", () => {
    const layout = readColumnLayout(["due", "-status", "priority", "start"], columns, ["start"]);
    expect(layout.order).toEqual(["due", "status", "priority", "start"]);
    expect([...layout.hidden]).toEqual(["status"]);
    expect(writeColumnLayout(layout)).toEqual(["due", "-status", "priority", "start"]);
  });

  it("drops a removed column and appends an added one with its default", () => {
    const layout = readColumnLayout(["gone", "due", "status"], columns, ["start"]);
    expect(layout.order).toEqual(["due", "status", "priority", "start"]);
    expect([...layout.hidden]).toEqual(["start"]);
  });
});

describe("moveColumn", () => {
  it("moves one place among the visible columns, past hidden ones", () => {
    expect(moveColumn(columns, "due", -1)).toEqual(["status", "due", "priority", "start"]);
    expect(moveColumn(columns, "status", 1, ["status", "due"])).toEqual(["priority", "due", "status", "start"]);
  });

  it("stays put at either end", () => {
    expect(moveColumn(columns, "status", -1)).toEqual(columns);
    expect(moveColumn(columns, "start", 1)).toEqual(columns);
  });
});

describe("column widths", () => {
  it("keeps known columns inside the bounds", () => {
    expect(readColumnWidths(["status=140", "due=10", "gone=200", "start=x", "priority=120.4"], columns)).toEqual({
      status: 140,
      priority: 120,
    });
    expect(writeColumnWidths({ status: 140.2 })).toEqual(["status=140"]);
  });
});

describe("resizing a column from the keyboard", () => {
  it("narrows on Left, widens on Right, and ignores every other key", () => {
    expect(stepColumnWidth(140, "ArrowRight")).toBe(156);
    expect(stepColumnWidth(140, "ArrowLeft")).toBe(124);
    expect(stepColumnWidth(140, "Enter")).toBeNull();
    expect(stepColumnWidth(140, "ArrowUp")).toBeNull();
  });

  it("stays inside the widths a stored value may have", () => {
    expect(stepColumnWidth(MIN_TABLE_COLUMN_WIDTH + 4, "ArrowLeft")).toBe(MIN_TABLE_COLUMN_WIDTH);
    expect(stepColumnWidth(MAX_TABLE_COLUMN_WIDTH - 4, "ArrowRight")).toBe(MAX_TABLE_COLUMN_WIDTH);
    // What it returns is a width `readColumnWidths` reads back.
    const next = stepColumnWidth(MAX_TABLE_COLUMN_WIDTH, "ArrowRight")!;
    expect(readColumnWidths(writeColumnWidths({ status: next }), ["status"])).toEqual({ status: next });
  });
});
