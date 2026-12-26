import { describe, expect, it } from "vitest";
import type { ResponseTarget } from "@agent-hub/core";
import { newestTarget, responseTargetChip, responseTargetSummary } from "./response-target";

const NOW = Date.parse("2026-12-26T12:00:00.000Z");
const at = (minutes: number) => new Date(NOW + minutes * 60_000).toISOString();
const dateTime = (iso: string) => iso.slice(0, 16);

function target(over: Partial<ResponseTarget> = {}): ResponseTarget {
  return {
    id: "t",
    organizationId: "o",
    conversationId: "c",
    helpDeskId: "d",
    kind: "first_reply",
    startedAt: at(-10),
    warnAt: at(5),
    dueAt: at(12),
    doneAt: null,
    ...over,
  };
}

describe("responseTargetChip", () => {
  const chip = (over: Partial<ResponseTarget>) => responseTargetChip(target(over), NOW, dateTime);

  it("counts down, warns, then says how late it is", () => {
    expect(chip({})).toEqual({ text: "Reply in 12 min", tone: "gray" });
    expect(chip({ kind: "solve", warnAt: at(-1), dueAt: at(125) })).toEqual({ text: "Solve in 2 h 5 min", tone: "amber" });
    expect(chip({ warnAt: at(-9), dueAt: at(-4) })).toEqual({ text: "Reply late by 4 min", tone: "red" });
    expect(chip({ warnAt: at(-1), dueAt: at(0) })).toEqual({ text: "Reply in less than a minute", tone: "amber" });
    expect(chip({ dueAt: at(24 * 60) }).text).toBe("Reply in 24 h");
  });

  it("names the date, or the days late, past one day", () => {
    expect(chip({ dueAt: at(24 * 60 + 1) }).text).toBe("Reply by 2026-12-27T12:01");
    expect(chip({ warnAt: at(-9999), dueAt: at(-24 * 60 - 1) }).text).toBe("Reply late by 1 day");
    expect(chip({ warnAt: at(-9999), dueAt: at(-50 * 60) }).text).toBe("Reply late by 2 days");
  });
});

describe("responseTargetSummary", () => {
  it("has one sentence for each outcome", () => {
    const summary = (over: Partial<ResponseTarget>) => responseTargetSummary(target(over), NOW, dateTime);
    expect(summary({})).toBe("Due 2026-12-26T12:12");
    expect(summary({ warnAt: at(-1) })).toBe("Due 2026-12-26T12:12");
    expect(summary({ dueAt: at(-5) })).toBe("Not done, due 2026-12-26T11:55");
    expect(summary({ doneAt: at(-3) })).toBe("On time, 2026-12-26T11:57");
    expect(summary({ dueAt: at(-5), doneAt: at(-3) })).toBe("Late, 2026-12-26T11:57");
  });
});

describe("newestTarget", () => {
  it("picks the last started clock of the kind", () => {
    const rows = [target({ id: "old", startedAt: at(-60) }), target({ id: "new" }), target({ id: "solve", kind: "solve", startedAt: at(-1) })];
    expect(newestTarget(rows, "first_reply")?.id).toBe("new");
    expect(newestTarget(rows.slice(0, 2), "solve")).toBeNull();
  });
});
