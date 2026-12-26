import { describe, expect, it } from "vitest";
import { addOpenMinutes } from "./business-hours";
import { defaultChannelAvailability } from "./defaults";
import { mostUrgentTarget, responseTargetDue, responseTargetState } from "./response-targets";
import type { BusinessHours, WeekDay } from "./types";

const schedule = (days: Partial<Record<WeekDay, [number, number][]>>, timezone = "UTC"): BusinessHours => ({
  id: "office", organizationId: "org", name: "Office", timezone, isDefault: true, holidays: [], createdAt: "", updatedAt: "",
  hours: {
    ...Object.fromEntries(Object.entries(defaultChannelAvailability().hours).map(([day, value]) => [day, { ...value, enabled: false }])),
    ...Object.fromEntries(Object.entries(days).map(([day, ranges]) => [day, {
      enabled: true,
      ranges: ranges.map(([opensHour, closesHour], id) => ({ id: String(id), opensHour, opensMinute: 0, closesHour, closesMinute: 0 })),
    }])),
  } as BusinessHours["hours"],
});
const nineToFive: [number, number][] = [[9, 17]];
const week = { monday: nineToFive, tuesday: nineToFive, wednesday: nineToFive, thursday: nineToFive, friday: nineToFive };
const add = (hours: BusinessHours, start: string, minutes: number) => addOpenMinutes(hours, new Date(start), minutes)?.toISOString();

describe("adding open minutes", () => {
  it("counts within a day, over a break, a night and a weekend", () => {
    const office = schedule(week);
    // 2026-07-10 is a Friday.
    expect(add(office, "2026-07-10T10:00:30.000Z", 30)).toBe("2026-07-10T10:30:30.000Z");
    expect(add(office, "2026-07-10T16:50:00.000Z", 10)).toBe("2026-07-10T17:00:00.000Z");
    expect(add(office, "2026-07-10T16:50:00.000Z", 30)).toBe("2026-07-13T09:20:00.000Z");
    expect(add(office, "2026-07-11T12:00:00.000Z", 60)).toBe("2026-07-13T10:00:00.000Z");
    expect(add(schedule({ friday: [[9, 12], [14, 17]] }), "2026-07-10T11:30:00.000Z", 60)).toBe("2026-07-10T14:30:00.000Z");
  });

  it("carries an overnight range past midnight, and stops for a Holiday", () => {
    const night = schedule({ monday: [[22, 2]] });
    expect(add(night, "2026-07-06T23:00:00.000Z", 120)).toBe("2026-07-07T01:00:00.000Z");
    night.holidays = [{ id: "h", name: "Closed", startDate: "2026-07-07", endDate: "2026-07-07", yearly: false }];
    expect(add(night, "2026-07-06T23:00:00.000Z", 120)).toBe("2026-07-13T23:00:00.000Z");
  });

  it("counts real minutes over both clock changes", () => {
    // Rome skips 02:00 to 03:00 on 29 March and repeats it on 25 October.
    const sunday = schedule({ sunday: [[1, 5]] }, "Europe/Rome");
    expect(add(sunday, "2026-03-29T00:00:00.000Z", 120)).toBe("2026-03-29T02:00:00.000Z");
    expect(add(sunday, "2026-03-29T00:00:00.000Z", 240)).toBe("2026-04-05T00:00:00.000Z");
    expect(add(sunday, "2026-10-24T23:00:00.000Z", 300)).toBe("2026-10-25T04:00:00.000Z");
    const allDay = schedule({ sunday: [[0, 23]], monday: [[0, 1]] }, "Europe/Rome");
    expect(add(allDay, "2026-03-28T23:00:00.000Z", 22 * 60 + 30)).toBe("2026-03-29T22:30:00.000Z");
  });

  it("is null when it never opens, is over a year away, or cannot be read", () => {
    expect(addOpenMinutes(schedule({}), new Date("2026-07-10T10:00:00Z"), 1)).toBeNull();
    const closed = schedule(week);
    closed.holidays = [{ id: "h", name: "Away", startDate: "2026-07-01", endDate: "2027-08-01", yearly: false }];
    expect(addOpenMinutes(closed, new Date("2026-07-10T10:00:00Z"), 1)).toBeNull();
    expect(addOpenMinutes({ ...schedule(week), timezone: "Nowhere/Here" }, new Date(), 1)).toBeNull();
    expect(addOpenMinutes(schedule(week), new Date(NaN), 1)).toBeNull();
  });

  it("stays quick for the longest target on a narrow schedule", () => {
    const started = performance.now();
    addOpenMinutes(schedule({ monday: nineToFive }, "Europe/Rome"), new Date("2026-07-10T10:00:00Z"), 10_080);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

describe("a response target", () => {
  it("warns at three quarters of the counted time", () => {
    const start = new Date("2026-07-10T16:50:00.000Z");
    expect(responseTargetDue(start, 60, null)).toEqual({ warnAt: new Date("2026-07-10T17:35:00Z"), dueAt: new Date("2026-07-10T17:50:00Z") });
    expect(responseTargetDue(start, 40, schedule(week))).toEqual({ warnAt: new Date("2026-07-13T09:20:00Z"), dueAt: new Date("2026-07-13T09:30:00Z") });
    expect(responseTargetDue(start, 40, schedule({}))).toBeNull();
  });

  it("is late only after its due time, and on time up to it", () => {
    const row = { warnAt: "2026-07-10T10:45:00Z", dueAt: "2026-07-10T11:00:00Z", doneAt: null };
    const at = (time: string) => responseTargetState(row, new Date(`2026-07-10T${time}Z`));
    expect(at("10:44:59")).toBe("running");
    expect(at("10:45:00")).toBe("due_soon");
    expect(at("11:00:00")).toBe("due_soon");
    expect(at("11:00:01")).toBe("late");
    const done = (doneAt: string) => responseTargetState({ ...row, doneAt }, new Date("2027-01-01T00:00:00Z"));
    // The database writes offsets, the console writes Z.
    expect(done("2026-07-10T11:00:00+00:00")).toBe("on_time");
    expect(done("2026-07-10T11:00:01+00:00")).toBe("missed");
  });

  it("shows the running clock that is due first", () => {
    const row = (dueAt: string, doneAt: string | null = null) => ({ dueAt, doneAt });
    const [first, second] = [row("2026-07-10T11:00:00Z"), row("2026-07-10T12:00:00Z")];
    expect(mostUrgentTarget([second, first, row("2026-07-10T09:00:00Z", "2026-07-10T08:00:00Z")])).toBe(first);
    expect(mostUrgentTarget([row("2026-07-10T09:00:00Z", "2026-07-10T08:00:00Z")])).toBeNull();
  });
});
