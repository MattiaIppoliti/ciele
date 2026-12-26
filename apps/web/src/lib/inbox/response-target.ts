import { responseTargetState, type ResponseTarget } from "@agent-hub/core";

const DAY_MS = 24 * 60 * 60_000;

/** "4 min", "2 h", "2 h 5 min"; whole minutes, rounded down. */
function span(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 1) return "less than a minute";
  if (minutes < 60) return `${minutes} min`;
  const rest = minutes % 60;
  return `${Math.floor(minutes / 60)} h${rest ? ` ${rest} min` : ""}`;
}

/**
 * What a running clock says in a list. The time is the real time to the due
 * moment, closed hours included. A target more than a day away reads as a date.
 */
export function responseTargetChip(
  target: Pick<ResponseTarget, "kind" | "warnAt" | "dueAt" | "doneAt">,
  now: number,
  dateTime: (iso: string) => string
): { text: string; tone: "gray" | "amber" | "red" } {
  const verb = target.kind === "first_reply" ? "Reply" : "Solve";
  const state = responseTargetState(target, new Date(now));
  const left = Date.parse(target.dueAt) - now;
  const far = Math.abs(left) > DAY_MS;
  if (state === "late") {
    // Days, not the date: a date and time does not fit the Inbox list.
    const days = Math.floor(-left / DAY_MS);
    return { text: `${verb} late by ${far ? `${days} ${days === 1 ? "day" : "days"}` : span(-left)}`, tone: "red" };
  }
  return {
    text: far ? `${verb} by ${dateTime(target.dueAt)}` : `${verb} in ${span(left)}`,
    tone: state === "due_soon" ? "amber" : "gray",
  };
}

/** One value in the details rail. */
export function responseTargetSummary(
  target: Pick<ResponseTarget, "warnAt" | "dueAt" | "doneAt">,
  now: number,
  dateTime: (iso: string) => string
): string {
  switch (responseTargetState(target, new Date(now))) {
    case "on_time":
      return `On time, ${dateTime(target.doneAt!)}`;
    case "missed":
      return `Late, ${dateTime(target.doneAt!)}`;
    case "late":
      return `Not done, due ${dateTime(target.dueAt)}`;
    default:
      return `Due ${dateTime(target.dueAt)}`;
  }
}

/** The clock of one kind that started last. */
export function newestTarget(targets: readonly ResponseTarget[], kind: ResponseTarget["kind"]): ResponseTarget | null {
  return targets
    .filter((target) => target.kind === kind)
    .reduce<ResponseTarget | null>(
      (newest, target) => (newest && Date.parse(newest.startedAt) >= Date.parse(target.startedAt) ? newest : target),
      null
    );
}
