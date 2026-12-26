import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { DATE_FORMATS, datesFor, monthYear, parseDateFormat } from "./date-format";

const AT = "2026-07-03T07:44:00.000Z";

describe("date formats", () => {
  it.each([
    ["dmy-text", "3 Jul 2026", "3 Jul", "3 Jul 2026 07:44"],
    ["mdy-text", "Jul 3, 2026", "Jul 3", "Jul 3, 2026 07:44"],
    ["dmy", "03/07/2026", "03/07", "03/07/2026 07:44"],
    ["mdy", "07/03/2026", "07/03", "07/03/2026 07:44"],
    ["iso", "2026-07-03", "07-03", "2026-07-03 07:44"],
  ] as const)("writes %s", (format, day, shortDay, dateTime) => {
    const dates = datesFor(format);
    expect([dates.day(AT), dates.shortDay(AT), dates.dateTime(AT)]).toEqual([day, shortDay, dateTime]);
    expect(dates.day(Date.parse(AT))).toBe(day);
    expect(dates.toInput("")).toBe("");
    for (const value of ["2026-04-03", "2026-12-31", "2028-02-29"]) {
      expect(dates.parseInput(dates.toInput(value))).toBe(value);
    }
  });

  it("reads the same typed text by the format on screen", () => {
    expect(datesFor("dmy").parseInput("03/04/2026")).toBe("2026-04-03");
    expect(datesFor("mdy").parseInput("03/04/2026")).toBe("2026-03-04");
    expect(datesFor("mdy").parseInput("26/12/2026")).toBeNull();
    expect(datesFor("dmy").parseInput("30/02/2026")).toBeNull();
    expect(datesFor("iso").parseInput("2026-02-30")).toBeNull();
    expect(datesFor("iso").parseInput("26/12/2026")).toBeNull();
  });

  it("keeps a bare day still, and reads an instant in the zone asked for", () => {
    const dates = datesFor("iso");
    expect(dates.day("2026-12-31", "local")).toBe("2026-12-31");
    expect(dates.day("2026-12-31T23:30:00.000Z")).toBe("2026-12-31");
    expect(dates.dateTime(new Date(2026, 11, 31, 23, 30), "local")).toBe("2026-12-31 23:30");
  });

  it("answers nothing for an unreadable instant, and the default for an unknown choice", () => {
    for (const format of DATE_FORMATS) expect(datesFor(format).day("soon")).toBe("");
    expect(parseDateFormat("tomorrow")).toBe("dmy-text");
    expect(parseDateFormat(undefined)).toBe("dmy-text");
    expect(monthYear("2026-09-01")).toBe("Sep 2026");
  });
});

it("writes every console date through this module", () => {
  const src = fileURLToPath(new URL("..", import.meta.url));
  const allowed = [
    // Public pages, the widget, and screen-reader or time-only text.
    /^components\/(home|marketing|widget|auth)\//,
    /^app\/(?!\(admin\))/,
    /^components\/charts\/arc\//,
    /^components\/ui\/date-picker-panel\.tsx$/,
    /^components\/teammates\/teammate-computer\.tsx$/,
    /^components\/work\/notifications-view\.tsx$/,
  ];
  const offenders = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => /^(components|app)\/.*\.tsx?$/.test(file) && !/\.test\./.test(file))
    .filter((file) => !allowed.some((rule) => rule.test(file)))
    .filter((file) => /toLocaleDateString|Intl\.DateTimeFormat\([^)]*\bday\b|new Date\([^)]*\)\.toLocaleString/.test(readFileSync(join(src, file), "utf8")));
  expect(offenders).toEqual([]);
});
