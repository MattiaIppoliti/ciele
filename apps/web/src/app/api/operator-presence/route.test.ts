import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const getSession = vi.fn();
const runOperation = vi.fn();
vi.mock("@/lib/auth", () => ({ getSession: () => getSession() }));
vi.mock("@/lib/authz", () => ({ CapabilityRefusedError: class CapabilityRefusedError extends Error {} }));
vi.mock("@/lib/data", () => ({ getDb: async () => ({ countActiveAlerts: async () => 4 }) }));
vi.mock("@/lib/operations", () => ({ runOperation: (op: { name: string }, input: unknown) => runOperation(op.name, input) }));

const { CapabilityRefusedError } = await import("@/lib/authz");
const { POST } = await import("./route");

const SAME_ORIGIN = { host: "ciele.test", origin: "https://ciele.test", "sec-fetch-site": "same-origin" };
const heartbeat = (headers: Record<string, string> = SAME_ORIGIN) =>
  POST(new NextRequest("https://ciele.test/api/operator-presence", { method: "POST", headers }));

describe("POST /api/operator-presence", () => {
  beforeEach(() => {
    getSession.mockReset().mockResolvedValue({ userId: "u1", organization: { id: "org1" } });
    runOperation.mockReset().mockImplementation(async (name: string) => {
      switch (name) {
        case "notifications.list":
          return [{ id: "n1" }];
        case "notifications.unreadCount":
          return 3;
        case "inbox.conversations.waiting":
          return [{}, {}];
        case "channels.mentions":
          return [{}];
        default:
          return { status: "available" };
      }
    });
  });

  it("refuses another origin and a caller who is not signed in", async () => {
    expect((await heartbeat({ ...SAME_ORIGIN, origin: "https://evil.test", "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect(runOperation).not.toHaveBeenCalled();
    getSession.mockResolvedValue(null);
    expect((await heartbeat()).status).toBe(401);
    expect(runOperation).not.toHaveBeenCalled();
  });

  it("refuses a Member who may not answer Visitors", async () => {
    runOperation.mockRejectedValue(new (CapabilityRefusedError as unknown as new (message: string) => Error)("no"));
    expect((await heartbeat()).status).toBe(403);
  });

  it("renews the lease and answers the notices and the sidebar counts", async () => {
    const response = await heartbeat();
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(await response.json()).toEqual({
      status: "available",
      notificationIds: ["n1"],
      counts: { waiting: 2, alerts: 4, mentions: 1, notifications: 3 },
    });
  });

  it("answers what it could read when a badge could not be", async () => {
    const renewed = runOperation.getMockImplementation()!;
    runOperation.mockImplementation(async (name: string, input: unknown) => {
      if (name === "channels.mentions") throw new Error("schema lag");
      return renewed(name, input);
    });
    expect((await (await heartbeat()).json()).counts).toEqual({ waiting: 2, alerts: 4, mentions: null, notifications: 3 });
  });

  it("reads no badge once the lease lapsed", async () => {
    runOperation.mockResolvedValue({ status: "away" });
    expect(await (await heartbeat()).json()).toEqual({ status: "away", notificationIds: [], counts: null });
    expect(runOperation).toHaveBeenCalledTimes(1);
  });
});
