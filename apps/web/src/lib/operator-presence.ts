import type { OperatorStatus } from "@agent-hub/core";

/**
 * The operator presence heartbeat, as the console shell sends it (#1084).
 *
 * A plain request to a route handler, not a Server Action. The shell is on
 * every console page, and a Server Action's response is applied by the
 * router: one that landed while a page behind its `loading.tsx` was still
 * streaming a `notFound()` or a `redirect()` made the router throw, and the
 * Member got "This page couldn't load" in place of the 404. A `fetch` never
 * enters the router, so nothing the shell does on its own can meet a
 * navigation in flight.
 */
export const OPERATOR_PRESENCE_PATH = "/api/operator-presence";

/**
 * The sidebar badges an operator follows while they are Available. Null for a
 * count that could not be read.
 */
export interface SidebarCounts {
  waiting: number | null;
  alerts: number | null;
  mentions: number | null;
  notifications: number | null;
}

const SIDEBAR_COUNTS = ["waiting", "alerts", "mentions", "notifications"] as const satisfies readonly (keyof SidebarCounts)[];

function parseSidebarCounts(value: unknown): SidebarCounts | null {
  if (!value || typeof value !== "object") return null;
  const read = (key: keyof SidebarCounts) => {
    const count = (value as Record<string, unknown>)[key];
    return typeof count === "number" ? count : null;
  };
  return { waiting: read("waiting"), alerts: read("alerts"), mentions: read("mentions"), notifications: read("notifications") };
}

/** Do two readings of the badges differ? A count that is not known never does. */
export function sidebarCountsDiffer(a: SidebarCounts | null, b: SidebarCounts | null): boolean {
  if (!a || !b) return false;
  return SIDEBAR_COUNTS.some((key) => a[key] !== null && b[key] !== null && a[key] !== b[key]);
}

/**
 * Whether the shell is refreshed for the counts a renewal answered: only when
 * they are not the ones on screen. `asked` is what the last refresh was for,
 * so a badge that will not settle on the answer (its own read failed) costs
 * one refresh and not one at every heartbeat.
 */
export function shouldRefreshSidebar(input: {
  shown: SidebarCounts | null;
  asked: SidebarCounts | null;
  current: SidebarCounts | null;
}): boolean {
  if (!sidebarCountsDiffer(input.shown, input.current)) return false;
  return input.asked === null || sidebarCountsDiffer(input.asked, input.current);
}

/** What one renewal answers. */
export interface PresenceRenewal {
  /** `away` once the lease lapsed or the Member chose Away somewhere else. */
  status: OperatorStatus;
  /** Unread assignment notices, or null when that read failed. */
  notificationIds: string[] | null;
  /** The sidebar badges now, or null when they were not read. */
  counts: SidebarCounts | null;
}

/** The route's answer, or null for anything that is not one. */
export function parsePresenceRenewal(body: unknown): PresenceRenewal | null {
  if (!body || typeof body !== "object") return null;
  const { status, notificationIds, ...rest } = body as Record<string, unknown>;
  if (status !== "available" && status !== "away") return null;
  const counts = parseSidebarCounts(rest.counts);
  if (notificationIds === null || notificationIds === undefined) return { status, notificationIds: null, counts };
  if (!Array.isArray(notificationIds) || !notificationIds.every((id) => typeof id === "string")) return null;
  return { status, notificationIds, counts };
}

/**
 * Renew the Available lease. Null means the renewal did not happen (offline,
 * signed out, refused, a deploy in progress): the caller shows that it is
 * reconnecting and tries again, and never reads a failure as Away.
 */
export async function renewOperatorPresence(
  signal?: AbortSignal,
  request: typeof fetch = fetch
): Promise<PresenceRenewal | null> {
  try {
    const response = await request(OPERATOR_PRESENCE_PATH, {
      method: "POST",
      credentials: "same-origin",
      cache: "no-store",
      // A signed-out request is redirected to the sign-in page. Following it
      // would read that page as an answer.
      redirect: "manual",
      signal,
    });
    if (!response.ok) return null;
    return parsePresenceRenewal(await response.json());
  } catch {
    return null;
  }
}

/** Has an assignment notice arrived that this tab has not shown yet? */
export function hasNewAssignment(seen: ReadonlySet<string>, notificationIds: readonly string[]): boolean {
  return notificationIds.some((id) => !seen.has(id));
}
