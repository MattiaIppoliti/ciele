import { describe, expect, it } from "vitest";
import { parseActivity } from "./footer-github-popup";

const day = { date: "2026-12-01", count: 3, level: 2 };

describe("parseActivity", () => {
  it("reads the days and drops what it does not use", () => {
    expect(parseActivity({ total: { lastYear: 3 }, contributions: [{ ...day, extra: 1 }] })).toEqual([day]);
  });

  it.each([
    ["no answer", null],
    ["no days", {}],
    ["a day that is not one", { contributions: [null] }],
    ["a date in another form", { contributions: [{ ...day, date: "1 December" }] }],
    ["a negative count", { contributions: [{ ...day, count: -1 }] }],
    ["a level off the scale", { contributions: [{ ...day, level: 5 }] }],
  ])("refuses %s", (_name, data) => {
    expect(() => parseActivity(data)).toThrow("GitHub activity unavailable");
  });
});
