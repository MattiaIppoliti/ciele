import { beforeEach, expect, it, vi } from "vitest";
import { OperationError } from "@ciele/ops";

const mocks = vi.hoisted(() => ({ run: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSession: mocks.session }));
vi.mock("@/lib/authz", () => ({ CapabilityRefusedError: class CapabilityRefusedError extends Error {} }));
vi.mock("@/lib/operations", () => ({ runOperation: mocks.run }));
import { CapabilityRefusedError } from "@/lib/authz";
import { POST } from "./route";

const post = () =>
  POST(new Request("http://localhost/api/work/meetings/m1/notes", { method: "POST" }), {
    params: Promise.resolve({ id: "m1" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ organization: { id: "org" }, userId: "member" });
});

it("runs the operation and answers the notes, not the whole record", async () => {
  mocks.run.mockResolvedValue({ id: "m1", createdBy: "u", summary: "They met.", decisions: ["Ship"] });
  const response = await post();
  expect(await response.json()).toEqual({ summary: "They met.", decisions: ["Ship"] });
  expect(mocks.run.mock.calls[0]![0].name).toBe("meetings.notes.write");
  expect(mocks.run.mock.calls[0]![1]).toEqual({ id: "m1" });
});

it("refuses without a session", async () => {
  mocks.session.mockResolvedValue(null);
  expect((await post()).status).toBe(401);
  expect(mocks.run).not.toHaveBeenCalled();
});

it.each([
  [new OperationError("invalid_input", "Add a transcript first."), 400],
  [new OperationError("not_found", "Meeting not found"), 404],
  [new OperationError("conflict", "Try again"), 409],
])("answers a refusal in its own words", async (error, status) => {
  mocks.run.mockRejectedValue(error);
  const response = await post();
  expect(response.status).toBe(status);
  expect(await response.json()).toEqual({ error: error.message });
});

it("answers 403 without the Capability", async () => {
  mocks.run.mockRejectedValue(new CapabilityRefusedError("projects:edit"));
  expect((await post()).status).toBe(403);
});
