import { describe, expect, it } from "vitest";
import { formatPickerDate, validDateDay } from "./date-picker";
import { datesFor } from "@/lib/date-format";

const dates = datesFor("dmy-text");

describe("date picker boundaries", () => {
  it("rejects impossible dates instead of silently constraining the selected day", () => {
    for (const text of ["30/02/2026", "29/02/2100", "31/04/2026", "00/12/2026", "12/13/2026", "12/12/0000"]) {
      expect(dates.parseInput(text)).toBeNull();
    }
    expect(dates.parseInput("29/02/2000")).toBe("2000-02-29");
    expect(dates.parseInput(" 4/9/2026 ")).toBe("2026-09-04");
  });
  it("keeps the same calendar day when formatting ISO values", () => {
    expect(formatPickerDate("2026-09-04", dates)).toBe("4 Sep 2026");
    expect(validDateDay("2026-9-4")).toBe(false);
    expect(validDateDay("2026-02-30")).toBe(false);
    expect(formatPickerDate("", dates)).toBe("Pick a date");
  });
});
