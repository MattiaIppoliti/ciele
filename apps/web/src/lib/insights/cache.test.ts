import { describe, expect, it, vi } from "vitest";

vi.mock("next/cache", () => ({ revalidateTag: vi.fn() }));
vi.mock("@/lib/data", () => ({
  getDb: async () => ({
    listAssistantShellSummaries: async () => [{ id: "assistant-2" }, { id: "assistant-1" }],
  }),
}));

import { insightsViewerKey, readInsightsViewerKey } from "./cache";

describe("insightsViewerKey", () => {
  it("is the same for the same Assistants in any order", () => {
    expect(insightsViewerKey(["a", "b", "c"])).toBe(insightsViewerKey(["c", "a", "b", "a"]));
  });

  it("differs when a Member sees fewer Assistants, or none", () => {
    const everyone = insightsViewerKey(["a", "b"]);
    expect(insightsViewerKey(["a"])).not.toBe(everyone);
    expect(insightsViewerKey([])).not.toBe(everyone);
    expect(insightsViewerKey([])).not.toBe(insightsViewerKey(["a"]));
  });

  it("does not run two ids together", () => {
    expect(insightsViewerKey(["ab", "c"])).not.toBe(insightsViewerKey(["a", "bc"]));
  });

  it("stays short however many Assistants there are", () => {
    const many = Array.from({ length: 500 }, (_, index) => `assistant-${index}`);
    expect(insightsViewerKey(many)).toHaveLength(32);
  });
});

describe("readInsightsViewerKey", () => {
  it("reads the Member's own Assistants when the caller has none at hand", async () => {
    expect(await readInsightsViewerKey("org-1")).toBe(
      insightsViewerKey(["assistant-1", "assistant-2"]),
    );
  });

  it("uses the Assistants the caller passes", async () => {
    expect(await readInsightsViewerKey("org-1", Promise.resolve([{ id: "x" }]))).toBe(
      insightsViewerKey(["x"]),
    );
  });
});
