import { expect, it, vi } from "vitest";

const h = vi.hoisted(() => ({ getAssistant: vi.fn(), leaveIfBlocked: vi.fn() }));
vi.mock("@/lib/data", () => ({ getDb: async () => ({ getAssistant: h.getAssistant }) }));
vi.mock("@/lib/authz", () => ({ leaveIfBlocked: h.leaveIfBlocked }));

import { getAssistantCached } from "./get-assistant";

it("sends a signed-out device to sign in, not to the error page", async () => {
  h.getAssistant.mockRejectedValue({ code: "session_ended" });
  h.leaveIfBlocked.mockRejectedValue(new Error("REDIRECT /auth/ended"));
  await expect(getAssistantCached("a")).rejects.toThrow("REDIRECT /auth/ended");
});

it("keeps any other failure a failure", async () => {
  h.leaveIfBlocked.mockClear();
  h.getAssistant.mockRejectedValue(new Error("down"));
  await expect(getAssistantCached("b")).rejects.toThrow("down");
  expect(h.leaveIfBlocked).not.toHaveBeenCalled();
});
