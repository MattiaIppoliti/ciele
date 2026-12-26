import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  OPERATOR_PRESENCE_PATH,
  hasNewAssignment,
  parsePresenceRenewal,
  renewOperatorPresence,
  shouldRefreshSidebar,
  type SidebarCounts,
} from "./operator-presence";

const COUNTS: SidebarCounts = { waiting: 2, alerts: 0, mentions: 1, notifications: 3 };

const answer = (body: unknown, init?: ResponseInit) =>
  vi.fn<typeof fetch>(async () => Response.json(body, init));

describe("parsePresenceRenewal", () => {
  it("reads the route's answer", () => {
    expect(parsePresenceRenewal({ status: "available", notificationIds: ["n1"], counts: COUNTS })).toEqual({
      status: "available",
      notificationIds: ["n1"],
      counts: COUNTS,
    });
    expect(parsePresenceRenewal({ status: "away", notificationIds: [], counts: null })).toEqual({
      status: "away",
      notificationIds: [],
      counts: null,
    });
    // The notice read is best effort on the server: null means "not known".
    expect(parsePresenceRenewal({ status: "available", notificationIds: null })).toEqual({
      status: "available",
      notificationIds: null,
      counts: null,
    });
    // A badge whose read failed is not known; the others still count.
    expect(
      parsePresenceRenewal({ status: "available", notificationIds: [], counts: { waiting: 2, alerts: null } })?.counts
    ).toEqual({ waiting: 2, alerts: null, mentions: null, notifications: null });
  });

  it("refuses anything else", () => {
    for (const body of [null, "available", [], {}, { status: "busy" }, { status: "available", notificationIds: [1] }, { error: "unauthorized" }]) {
      expect(parsePresenceRenewal(body), JSON.stringify(body)).toBeNull();
    }
  });
});

describe("renewOperatorPresence", () => {
  it("posts to the route handler without following a redirect", async () => {
    const request = answer({ status: "available", notificationIds: [] });
    await expect(renewOperatorPresence(undefined, request)).resolves.toEqual({
      status: "available",
      notificationIds: [],
      counts: null,
    });
    expect(request).toHaveBeenCalledWith(
      OPERATOR_PRESENCE_PATH,
      expect.objectContaining({ method: "POST", redirect: "manual", credentials: "same-origin", cache: "no-store" })
    );
  });

  it("answers null, never Away, when the renewal did not happen", async () => {
    await expect(renewOperatorPresence(undefined, answer({ error: "unauthorized" }, { status: 401 }))).resolves.toBeNull();
    await expect(renewOperatorPresence(undefined, answer({ error: "forbidden" }, { status: 403 }))).resolves.toBeNull();
    await expect(renewOperatorPresence(undefined, vi.fn<typeof fetch>(async () => new Response("<html>", { status: 200 })))).resolves.toBeNull();
    await expect(renewOperatorPresence(undefined, vi.fn<typeof fetch>(async () => { throw new TypeError("Failed to fetch"); }))).resolves.toBeNull();
  });
});

describe("hasNewAssignment", () => {
  it("is true only for a notice this tab has not shown", () => {
    expect(hasNewAssignment(new Set(["a"]), ["a"])).toBe(false);
    expect(hasNewAssignment(new Set(["a"]), ["a", "b"])).toBe(true);
    expect(hasNewAssignment(new Set(), [])).toBe(false);
  });
});

describe("shouldRefreshSidebar", () => {
  it("refreshes the shell when a badge is not the number on screen", () => {
    expect(shouldRefreshSidebar({ shown: COUNTS, asked: null, current: { ...COUNTS, waiting: 3 } })).toBe(true);
    expect(shouldRefreshSidebar({ shown: COUNTS, asked: null, current: { ...COUNTS, alerts: 1 } })).toBe(true);
    // A queue that emptied counts as much as one that grew.
    expect(shouldRefreshSidebar({ shown: COUNTS, asked: COUNTS, current: { ...COUNTS, waiting: 0 } })).toBe(true);
  });

  it("leaves the shell alone while nothing moved, or nothing is known", () => {
    expect(shouldRefreshSidebar({ shown: COUNTS, asked: null, current: { ...COUNTS } })).toBe(false);
    expect(shouldRefreshSidebar({ shown: COUNTS, asked: null, current: { ...COUNTS, waiting: null } })).toBe(false);
    expect(shouldRefreshSidebar({ shown: null, asked: null, current: COUNTS })).toBe(false);
    expect(shouldRefreshSidebar({ shown: COUNTS, asked: null, current: null })).toBe(false);
  });

  it("asks once for a badge that does not settle", () => {
    const current = { ...COUNTS, waiting: 5 };
    expect(shouldRefreshSidebar({ shown: COUNTS, asked: current, current })).toBe(false);
    expect(shouldRefreshSidebar({ shown: COUNTS, asked: current, current: { ...current, waiting: 6 } })).toBe(true);
  });
});

/**
 * The shell is mounted on every console page. A Server Action it fires on its
 * own, on mount or on a timer, has its response applied by the router, and one
 * that lands while a page is still streaming a `notFound()` or a `redirect()`
 * crashes the page (React error 310). So what the shell does unprompted goes
 * through a route handler, and an action is left only for what a person does.
 */
describe("the console shell fires no Server Action on its own", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

  it("reads the operator status in the layout and renews it with a fetch", () => {
    const toggle = read("../components/shell/operator-status.tsx");
    expect(toggle).toContain("renewOperatorPresence(");
    // The badges it can no longer re-render as a side effect, it compares.
    expect(toggle).toContain("shouldRefreshSidebar(");
    expect(toggle).not.toMatch(/getOperatorStatusAction|renewOperatorPresenceAction/);
    // The one action left is the click.
    expect(toggle.match(/\b\w+Action\b/g)?.filter((name, index, all) => all.indexOf(name) === index)).toEqual([
      "setOperatorStatusAction",
    ]);
    expect(read("../app/(admin)/layout.tsx")).toContain("getOperatorStatusOp");
  });

  it("loads the thread preferences with a fetch", () => {
    const provider = read("../components/thread-preferences.tsx");
    expect(provider).not.toContain("listThreadPreferencesAction");
    expect(provider).toContain("readThreadPreferences(");
  });

  it("keeps both route handlers behind the session, and the write behind its origin", () => {
    const presence = read("../app/api/operator-presence/route.ts");
    expect(presence).toContain("isSameOriginRequest(");
    expect(presence).toContain("getSession()");
    expect(presence).not.toMatch(/export async function GET/);
    const preferences = read("../app/api/thread-preferences/route.ts");
    expect(preferences).toContain("getSession()");
  });
});
