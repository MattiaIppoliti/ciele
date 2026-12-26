/**
 * Response targets: how fast a Help Desk's team should write to, and finish
 * with, a Visitor who asked for a person in the chat. A target becomes a stored
 * clock with its due time when the wait starts; whether it is late is derived
 * from `now` when it is read, so no job runs.
 */
import { addOpenMinutes } from "./business-hours";
import type { BusinessHoursCalendar, ResponseTarget } from "./types";

/** The longest target, in counted minutes: 168 hours. Check constraints say the same. */
export const MAX_RESPONSE_TARGET_MINUTES = 10_080;

/** The part of the counted time after which a clock warns. */
const WARN_SHARE = 0.75;

/** The two moments of one clock; null when the schedule does not open enough within a year. */
export function responseTargetDue(
  start: Date,
  minutes: number,
  schedule: Pick<BusinessHoursCalendar, "timezone" | "hours" | "holidays"> | null
): { warnAt: Date; dueAt: Date } | null {
  const add = (from: Date, counted: number) =>
    schedule ? addOpenMinutes(schedule, from, counted) : new Date(from.getTime() + counted * 60_000);
  const warnAt = add(start, minutes * WARN_SHARE);
  const dueAt = warnAt && add(warnAt, minutes * (1 - WARN_SHARE));
  return warnAt && dueAt ? { warnAt, dueAt } : null;
}

/** `late` is still running past its due time; `missed` ended after it. */
export type ResponseTargetState = "running" | "due_soon" | "late" | "on_time" | "missed";

export function responseTargetState(
  target: Pick<ResponseTarget, "warnAt" | "dueAt" | "doneAt">,
  now: Date
): ResponseTargetState {
  const due = Date.parse(target.dueAt);
  if (target.doneAt) return Date.parse(target.doneAt) <= due ? "on_time" : "missed";
  if (due < now.getTime()) return "late";
  return Date.parse(target.warnAt) <= now.getTime() ? "due_soon" : "running";
}

/** The running clock that is due first, or null when none runs. */
export function mostUrgentTarget<T extends Pick<ResponseTarget, "dueAt" | "doneAt">>(targets: readonly T[]): T | null {
  return targets.reduce<T | null>(
    (first, target) =>
      target.doneAt || (first && Date.parse(first.dueAt) <= Date.parse(target.dueAt)) ? first : target,
    null
  );
}
