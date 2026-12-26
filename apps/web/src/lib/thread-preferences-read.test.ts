import { describe, expect, it, vi } from "vitest";
import { THREAD_PREFERENCES_PATH, readThreadPreferences } from "./thread-preferences-read";

const row = {
  id: "p1",
  organizationId: "o1",
  userId: "u1",
  conversationId: "c1",
  channelId: null,
  action: "archive",
  createdAt: "2026-01-01T00:00:00.000Z",
};

describe("readThreadPreferences", () => {
  it("reads the Member's rows from the route handler", async () => {
    const request = vi.fn<typeof fetch>(async () => Response.json({ preferences: [row] }));
    await expect(readThreadPreferences(undefined, request)).resolves.toEqual([row]);
    expect(request).toHaveBeenCalledWith(THREAD_PREFERENCES_PATH, expect.objectContaining({ redirect: "manual", cache: "no-store" }));
    expect(request.mock.calls[0]?.[1]?.method).toBeUndefined();
  });

  it("throws when the read did not happen, so the provider can say so", async () => {
    await expect(readThreadPreferences(undefined, vi.fn<typeof fetch>(async () => Response.json({ error: "unauthorized" }, { status: 401 })))).rejects.toThrow("401");
    await expect(readThreadPreferences(undefined, vi.fn<typeof fetch>(async () => Response.json({ preferences: [{ id: 1 }] })))).rejects.toThrow("unknown shape");
    await expect(readThreadPreferences(undefined, vi.fn<typeof fetch>(async () => Response.json([])))).rejects.toThrow("unknown shape");
  });
});
