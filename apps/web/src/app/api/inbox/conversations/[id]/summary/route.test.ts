import { beforeEach, expect, it, vi } from "vitest";
import { OperationError } from "@ciele/ops";

const mocks = vi.hoisted(() => ({ run: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSession: mocks.session }));
vi.mock("@/lib/authz", () => ({ CapabilityRefusedError: class CapabilityRefusedError extends Error {} }));
vi.mock("@/lib/operations", () => ({ runOperation: mocks.run }));
import { CapabilityRefusedError } from "@/lib/authz";
import { POST } from "./route";

const post = () =>
  POST(new Request("http://localhost/api/inbox/conversations/c1/summary", { method: "POST" }), {
    params: Promise.resolve({ id: "c1" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ organization: { id: "org" }, userId: "member" });
});

it("runs the operation and answers the summary", async () => {
  mocks.run.mockResolvedValue({ wants: "A refund" });
  const response = await post();
  expect(await response.json()).toEqual({ summary: { wants: "A refund" } });
  expect(mocks.run.mock.calls[0]![0].name).toBe("inbox.conversations.summarise");
  expect(mocks.run.mock.calls[0]![1]).toEqual({ id: "c1" });
});

it("refuses without a session", async () => {
  mocks.session.mockResolvedValue(null);
  expect((await post()).status).toBe(401);
  expect(mocks.run).not.toHaveBeenCalled();
});

it.each([
  [new OperationError("invalid_input", "Too short"), 400],
  [new OperationError("not_found", "Conversation not found"), 404],
  [new OperationError("conflict", "Try again"), 409],
])("answers a refusal in its own words", async (error, status) => {
  mocks.run.mockRejectedValue(error);
  const response = await post();
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: error.message });
});

it("answers 403 without the Capability", async () => {
  mocks.run.mockRejectedValue(new CapabilityRefusedError("inbox:triage"));
  expect((await post()).status).toBe(403);
});
