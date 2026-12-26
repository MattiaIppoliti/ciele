import { beforeEach, expect, it, vi } from "vitest";
import { OperationError } from "@ciele/ops";

const mocks = vi.hoisted(() => ({ run: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSession: mocks.session }));
vi.mock("@/lib/authz", () => ({ CapabilityRefusedError: class CapabilityRefusedError extends Error {} }));
vi.mock("@/lib/operations", () => ({ runOperation: mocks.run }));
import { CapabilityRefusedError } from "@/lib/authz";
import { GET } from "./route";

const get = () =>
  GET(new Request("http://localhost/api/inbox/emails/m1/files/f1"), {
    params: Promise.resolve({ messageId: "m1", fileId: "f1" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.session.mockResolvedValue({ organization: { id: "org" }, userId: "member" });
});

it("sends the browser to a fresh link, through the operation", async () => {
  mocks.run.mockResolvedValue({ url: "https://files.test/a" });
  const response = await get();
  expect(response.status).toBe(302);
  expect(response.headers.get("location")).toBe("https://files.test/a");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(mocks.run.mock.calls[0]![0].name).toBe("inbox.conversations.emailFile");
  expect(mocks.run.mock.calls[0]![1]).toEqual({ messageId: "m1", fileId: "f1" });
});

it("says when the provider dropped the file, and refuses anybody else", async () => {
  mocks.run.mockResolvedValue({ url: null });
  const gone = await get();
  expect(gone.status).toBe(404);
  expect(await gone.text()).toMatch(/kept for 30 days/);
  mocks.run.mockRejectedValue(new CapabilityRefusedError("inbox:view"));
  expect((await get()).status).toBe(403);
  mocks.run.mockRejectedValue(new OperationError("not_found", "File not found"));
  expect((await get()).status).toBe(404);
  mocks.session.mockResolvedValue(null);
  expect((await get()).status).toBe(401);
});
