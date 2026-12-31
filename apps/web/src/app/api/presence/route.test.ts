import { beforeEach, describe, expect, it, vi } from "vitest";
import { OperationError } from "@ciele/ops";

const getSession = vi.fn();
const runOperation = vi.fn();
vi.mock("@/lib/auth", () => ({ getSession: () => getSession() }));
vi.mock("@/lib/authz", () => ({ CapabilityRefusedError: class CapabilityRefusedError extends Error {} }));
vi.mock("@/lib/operations", () => ({ 
  // The real one refuses input the operation does not know, with a ZodError.
  runOperation: async (op: { name: string; input: { parse(value: unknown): unknown } }, input: unknown) =>
    runOperation(op.name, op.input.parse(input)),
}));

const { POST } = await import("./route");

const SAME_ORIGIN = { host: "ciele.test", origin: "https://ciele.test", "sec-fetch-site": "same-origin" };
const beat = (body: unknown, headers: Record<string, string> = SAME_ORIGIN) =>
  POST(new Request("https://ciele.test/api/presence", { method: "POST", headers, body: JSON.stringify(body) }));
const TARGET = { kind: "conversation", id: "c1" };

describe("POST /api/presence", () => {
  beforeEach(() => {
    getSession.mockReset().mockResolvedValue({ userId: "u1", organization: { id: "org1" } });
    runOperation.mockReset().mockResolvedValue([{ userId: "u2", name: "Ada", writing: null }]);
  });

  it("answers who else is here, and is never cached", async () => {
    const response = await beat({ ...TARGET, writing: "note" });
    expect(await response.json()).toEqual({ others: [{ userId: "u2", name: "Ada", writing: null }] });
    expect(response.headers.get("cache-control")).toContain("no-store");
    expect(runOperation).toHaveBeenCalledWith("presence.touch", { ...TARGET, writing: "note" });
  });

  it("passes a leave on", async () => {
    runOperation.mockResolvedValue([]);
    expect((await beat({ ...TARGET, leave: true })).status).toBe(200);
    expect(runOperation).toHaveBeenCalledWith("presence.touch", { ...TARGET, leave: true });
  });

  it("refuses another site, a signed-out caller and a body it does not know", async () => {
    expect((await beat(TARGET, { ...SAME_ORIGIN, origin: "https://evil.test", "sec-fetch-site": "cross-site" })).status).toBe(403);
    expect((await beat({ kind: "flow", id: "f1" })).status).toBe(400);
    getSession.mockResolvedValue(null);
    expect((await beat(TARGET)).status).toBe(401);
    expect(runOperation).not.toHaveBeenCalled();
  });

  it("answers 404 for a Conversation the Member cannot open", async () => {
    runOperation.mockRejectedValue(new OperationError("not_found", "Conversation not found"));
    expect((await beat(TARGET)).status).toBe(404);
  });
});
