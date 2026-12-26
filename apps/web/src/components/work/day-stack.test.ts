import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { DAY_CHIP_HEIGHT, DAY_STACK_GAP, WEEK_GRID, spacingPx, stackedCentreDistancePx } from "./day-stack";

/** WCAG 2.5.8: a target under 24px passes when its 24px circle meets no other target's. */
const MINIMUM_PX = 24;

describe("the Calendar's stacked Tasks as pointer targets", () => {
  it("reads a spacing utility at the console's 92% density", () => {
    expect(spacingPx("h-6")).toBeCloseTo(22.08, 2);
    expect(spacingPx("gap-1")).toBeCloseTo(3.68, 2);
    expect(() => spacingPx("gap-px")).toThrow();
  });

  it("is under the minimum size, which is why the spacing has to carry it", () => {
    expect(spacingPx(DAY_CHIP_HEIGHT)).toBeLessThan(MINIMUM_PX);
  });

  it("keeps two chips' centres at least 24px apart", () => {
    expect(stackedCentreDistancePx(DAY_CHIP_HEIGHT, DAY_STACK_GAP)).toBeGreaterThanOrEqual(MINIMUM_PX);
    // What it replaced, a fraction short: the month grid, and the day's list.
    expect(stackedCentreDistancePx(DAY_CHIP_HEIGHT, "gap-0.75")).toBeCloseTo(23, 1);
    expect(stackedCentreDistancePx(DAY_CHIP_HEIGHT, "gap-1")).toBeCloseTo(23.9, 1);
  });

  it("is the gap both of the Calendar's stacks use, and the height its chip has", () => {
    const source = readFileSync(new URL("./task-calendar.tsx", import.meta.url), "utf8");
    expect(source.match(/DAY_STACK_GAP[,)]/g)).toHaveLength(2);
    expect(source).toContain("DAY_CHIP_HEIGHT,");
    // No stack of chips is spaced by hand beside them.
    expect(source).not.toMatch(/flex-col gap-(?:0\.75|1) /);
  });
});

describe("the Calendar's week on a narrow screen", () => {
  it("is a list of days first, and seven columns only from a wide container", () => {
    const base = WEEK_GRID.split(" ").filter((utility) => !utility.includes(":"));
    expect(base).toContain("grid-cols-1");
    expect(WEEK_GRID).toContain("@3xl:grid-cols-7");
    const source = readFileSync(new URL("./task-calendar.tsx", import.meta.url), "utf8");
    expect(source).toMatch(/weekLabel\(day, dates\)\} className=\{cn\([^)]*WEEK_GRID\)/);
  });

  it("scrolls its last day clear of the floating navigation, as the month does", () => {
    const source = readFileSync(new URL("./task-calendar.tsx", import.meta.url), "utf8");
    const grids = source.split("\n").filter((line) => line.includes('role="grid"'));
    expect(grids).toHaveLength(2);
    for (const grid of grids) expect(grid).toContain("touch-scroll-clearance");
  });
});
