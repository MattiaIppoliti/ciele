import type { WaitSettings, WaitUnit } from "./types";

/** The timed Wait of a Flow: how long it may be, and when it is over. */

export const MAX_FLOW_WAITS = 3;
export const WAIT_UNITS = ["minutes", "hours", "days"] as const satisfies readonly WaitUnit[];
export const DEFAULT_WAIT: WaitSettings = { amount: 10, unit: "minutes" };

const MINUTE_MS = 60_000;
const UNIT_MS: Record<WaitUnit, number> = { minutes: MINUTE_MS, hours: 60 * MINUTE_MS, days: 24 * 60 * MINUTE_MS };
const MAX_WAIT_MS = 7 * UNIT_MS.days;

function waitDurationMs(settings: WaitSettings | undefined): number | null {
  const ms = (settings?.amount ?? Number.NaN) * (UNIT_MS[settings?.unit as WaitUnit] ?? Number.NaN);
  return Number.isInteger(settings?.amount) && ms >= MINUTE_MS && ms <= MAX_WAIT_MS ? ms : null;
}

/** What stops a Wait from running, or null. */
export function waitSettingsIssue(settings: WaitSettings | undefined): string | null {
  return waitDurationMs(settings) === null ? "A wait must be between 1 minute and 7 days." : null;
}

/** When a Wait that starts now is over, or null when its settings are not valid. */
export function waitResumeAt(settings: WaitSettings | undefined, now: Date): string | null {
  const ms = waitDurationMs(settings);
  return ms === null ? null : new Date(now.getTime() + ms).toISOString();
}

export function waitStopsOnMessage(settings: WaitSettings | undefined): boolean {
  return settings?.stopIfVisitorWrites !== false;
}

/** "1 minute", "3 days". */
export function waitLabel({ amount, unit }: Pick<WaitSettings, "amount" | "unit">): string {
  return `${amount} ${amount === 1 ? unit.slice(0, -1) : unit}`;
}
