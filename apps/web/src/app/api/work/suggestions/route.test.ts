import { beforeEach, expect, it, vi } from "vitest";
import { ZodError } from "zod";
import { OperationError } from "@ciele/ops";

const mocks = vi.hoisted(() => ({ run: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSession: mocks.session }));
vi.mock("@/lib/authz", () => ({ CapabilityRefusedError: class CapabilityRefusedError extends Error {} }));
vi.mock("@/lib/operations", () => ({ runOperation: mocks.run }));
import { CapabilityRefusedError } from "@/lib/authz";
import { POST } from "./route";

const post = (body: unknown = { source: "text", text: "Call Ana" }, signal?: AbortSignal) =>
  POST(new Request("http://localhost/api/work/suggestions", { method: "POST", body: JSON.stringify(body), signal }));

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ organization: { id: "org" }, userId: "member" });
});

it("runs the operation with the request's own signal", async () => {
  mocks.run.mockResolvedValue([{ title: "Call Ana" }]);
  expect(await (await post()).json()).toEqual({ suggestions: [{ title: "Call Ana" }] });
  const [operation, input, options] = mocks.run.mock.calls[0]!;
  expect(operation.name).toBe("tasks.suggest");
  expect(input).toEqual({ source: "text", text: "Call Ana" });
  expect(options.signal).toBeInstanceOf(AbortSignal);
});

it("refuses without a session", async () => {
  mocks.session.mockResolvedValue(null);
  expect((await post()).status).toBe(401);
  expect(mocks.run).not.toHaveBeenCalled();
});

it.each([
  [new OperationError("invalid_input", "The daily AI budget is reached. Try again tomorrow."), 400],
  [new OperationError("not_found", "Conversation not found"), 404],
  [new OperationError("conflict", "Could not suggest tasks. Try again."), 409],
])("answers a refusal in its own words", async (error, status) => {
  mocks.run.mockRejectedValue(error);
  const response = await post();
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: error.message });
});

it("answers 403 without the Capability, 400 for bad input and 499 once cancelled", async () => {
  mocks.run.mockRejectedValue(new CapabilityRefusedError("projects:edit"));
  expect((await post()).status).toBe(403);
  mocks.run.mockRejectedValue(new ZodError([]));
  expect((await post(null)).status).toBe(400);
  const controller = new AbortController();
  controller.abort();
  mocks.run.mockRejectedValue(new OperationError("conflict", "Could not suggest tasks. Try again."));
  expect((await post({}, controller.signal)).status).toBe(499);
});
