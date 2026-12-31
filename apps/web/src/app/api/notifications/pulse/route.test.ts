import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  getSession: vi.fn(),
  raise: vi.fn(),
  runOperation: vi.fn(),
  wakeMemberMail: vi.fn(),
  wakeEventFlows: vi.fn(),
}));

vi.mock("@/lib/auth", () => ({ getSession: mocks.getSession }));
vi.mock("@/lib/widget-db", () => ({ getWidgetDb: () => ({ raiseResponseTargetNotices: mocks.raise }) }));
vi.mock("@/lib/operations", () => ({ runOperation: mocks.runOperation }));
vi.mock("@/lib/member-mail", () => ({ wakeMemberMail: mocks.wakeMemberMail }));
vi.mock("@/lib/event-flows", () => ({ wakeEventFlows: mocks.wakeEventFlows }));

import { GET } from "./route";

describe("GET /api/notifications/pulse", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.getSession.mockResolvedValue({ userId: "u", organization: { id: "org-1" } });
    mocks.raise.mockResolvedValue(0);
    mocks.runOperation.mockResolvedValue({ newestId: "n1" });
  });

  it("answers the newest id, after raising this Organization's target notices only", async () => {
    const response = await GET(new Request("http://localhost/api/notifications/pulse"));
    expect(await response.json()).toEqual({ newestId: "n1" });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(mocks.raise).toHaveBeenCalledWith("org-1", expect.any(String));
    expect(mocks.wakeMemberMail).not.toHaveBeenCalled();
    expect(mocks.wakeEventFlows).not.toHaveBeenCalled();
    mocks.raise.mockResolvedValue(2);
    await GET(new Request("http://localhost/api/notifications/pulse"));
    expect(mocks.wakeMemberMail).toHaveBeenCalledOnce();
    expect(mocks.wakeEventFlows).toHaveBeenCalledOnce();
  });

  it("still answers when the notices could not be raised", async () => {
    mocks.raise.mockRejectedValue(new Error("down"));
    expect((await GET(new Request("http://localhost/api/notifications/pulse"))).status).toBe(200);
  });

  it("refuses a request without a session", async () => {
    mocks.getSession.mockResolvedValue(null);
    expect((await GET(new Request("http://localhost/api/notifications/pulse"))).status).toBe(401);
    expect(mocks.raise).not.toHaveBeenCalled();
  });
});
