import { beforeEach, expect, it, vi } from "vitest";
import { OperationError } from "@ciele/ops";

const mocks = vi.hoisted(() => ({ run: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSession: mocks.session }));
vi.mock("@/lib/authz", () => ({ CapabilityRefusedError: class CapabilityRefusedError extends Error {} }));
vi.mock("@/lib/operations", () => ({ runOperation: mocks.run }));
import { CapabilityRefusedError } from "@/lib/authz";
import { POST } from "./route";

function post(body: unknown = {}, signal?: AbortSignal) {
  return POST(
    new Request("http://localhost/api/inbox/conversations/c1/draft", {
      method: "POST",
      body: JSON.stringify(body),
      signal,
    }),
    { params: Promise.resolve({ id: "c1" }) }
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ organization: { id: "org" }, userId: "member" });
});

it("runs the operation with the started text and answers its result, refusals included", async () => {
  mocks.run.mockResolvedValue({ ok: false, reason: "busy" });
  const response = await post({ started: "Dear Sam," });
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({ ok: false, reason: "busy" });
  expect(mocks.run.mock.calls[0]![0].name).toBe("inbox.conversations.draft");
  expect(mocks.run.mock.calls[0]![1]).toEqual({ id: "c1", started: "Dear Sam," });
});

it("refuses without a session", async () => {
  mocks.session.mockResolvedValue(null);
  expect((await post()).status).toBe(401);
  expect(mocks.run).not.toHaveBeenCalled();
});

it.each([
  [new CapabilityRefusedError("inbox:operate"), 403],
  [new OperationError("not_found", "Conversation not found"), 404],
  [new OperationError("conflict", "Take the conversation over"), 409],
])("maps a refusal to its status", async (error, status) => {
  mocks.run.mockRejectedValue(error);
  expect((await post()).status).toBe(status);
});

it("passes a cancel on to the operation", async () => {
  const controller = new AbortController();
  mocks.run.mockImplementation(async (_op, _input, { signal }: { signal: AbortSignal }) => {
    expect(signal.aborted).toBe(false);
    controller.abort();
    expect(signal.aborted).toBe(true);
    signal.throwIfAborted();
  });
  expect((await post({}, controller.signal)).status).toBe(499);
});
