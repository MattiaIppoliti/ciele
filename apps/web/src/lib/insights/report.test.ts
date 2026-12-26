import { beforeEach, describe, expect, it, vi } from "vitest";

const {
  configuredMock,
  overviewMock,
  createDbMock,
  rlsContextMock,
  rlsClientMock,
  visibleMock,
  cache,
  cacheKeys,
} = vi.hoisted(() => ({
  visibleMock: vi.fn(),
  configuredMock: vi.fn(),
  overviewMock: vi.fn(),
  createDbMock: vi.fn(),
  rlsContextMock: vi.fn(),
  rlsClientMock: vi.fn(),
  cache: new Map<string, unknown>(),
  cacheKeys: [] as string[],
}));

vi.mock("@agent-hub/db", () => ({
  createDb: createDbMock,
  isSupabaseConfigured: configuredMock,
}));
vi.mock("@/lib/data", () => ({
  getDb: async () => ({ listAssistantShellSummaries: visibleMock }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseRlsClient: rlsClientMock,
  getSupabaseSessionRlsContext: rlsContextMock,
}));
vi.mock("next/cache", () => ({
  unstable_cache:
    (read: (...args: unknown[]) => Promise<unknown>, keys: string[]) =>
    async (...args: unknown[]) => {
      const key = JSON.stringify([keys, args]);
      cacheKeys.push(key);
      if (!cache.has(key)) cache.set(key, await read(...args));
      return cache.get(key);
    },
}));

import {
  defaultInsightsFilter,
  getInsightsOverviewCached,
  insightsFilterFromSearchParams,
} from "./report";

beforeEach(() => {
  cache.clear();
  cacheKeys.length = 0;
  configuredMock.mockReset();
  overviewMock.mockReset();
  createDbMock.mockReset();
  rlsContextMock.mockReset();
  rlsClientMock.mockReset();
  visibleMock.mockReset();
  visibleMock.mockResolvedValue([{ id: "assistant-1" }, { id: "assistant-2" }]);
  rlsContextMock.mockResolvedValue({
    accessToken: "member-access-token",
    memberId: "member-a",
  });
  rlsClientMock.mockReturnValue({ kind: "rls-client" });
  createDbMock.mockReturnValue({ getInsightsOverview: overviewMock });
});

describe("getInsightsOverviewCached", () => {
  it("shares one cached overview across Members who see the same Assistants", async () => {
    configuredMock.mockReturnValue(true);
    rlsContextMock
      .mockResolvedValueOnce({
        accessToken: "member-a-access-token",
        memberId: "member-a",
      })
      .mockResolvedValueOnce({
        accessToken: "member-b-access-token",
        memberId: "member-b",
      });
    overviewMock.mockResolvedValueOnce({ answerCount: 7 });
    const filters = defaultInsightsFilter(new Date("2026-08-30T12:00:00Z"));

    const first = await getInsightsOverviewCached("org-1", filters);
    const second = await getInsightsOverviewCached("org-1", filters);

    // Both Members read every Assistant, so they compute the same numbers:
    // one cold scan, run as the Member who missed, then a hit.
    expect(first).toEqual({ answerCount: 7 });
    expect(second).toEqual({ answerCount: 7 });
    expect(overviewMock).toHaveBeenCalledTimes(1);
    expect(rlsClientMock).toHaveBeenCalledExactlyOnceWith("member-a-access-token");
    expect(cacheKeys.join("\n")).not.toContain("access-token");
    expect(cacheKeys.join("\n")).not.toContain("member-a");
    expect(cacheKeys.join("\n")).toContain("org-1");
  });

  it("never serves a Member an overview read with another view of the Assistants", async () => {
    configuredMock.mockReturnValue(true);
    const filters = defaultInsightsFilter(new Date("2026-08-30T12:00:00Z"));
    // An Owner reads first, then a Member limited to one Assistant, then the
    // Owner again: neither may be handed the other's numbers.
    visibleMock
      .mockResolvedValueOnce([{ id: "assistant-1" }, { id: "assistant-2" }])
      .mockResolvedValueOnce([{ id: "assistant-2" }])
      .mockResolvedValueOnce([{ id: "assistant-2" }, { id: "assistant-1" }]);
    overviewMock
      .mockResolvedValueOnce({ answerCount: 40 })
      .mockResolvedValueOnce({ answerCount: 3 });

    expect(await getInsightsOverviewCached("org-1", filters)).toEqual({ answerCount: 40 });
    expect(await getInsightsOverviewCached("org-1", filters)).toEqual({ answerCount: 3 });
    expect(await getInsightsOverviewCached("org-1", filters)).toEqual({ answerCount: 40 });
    expect(overviewMock).toHaveBeenCalledTimes(2);
  });

  it("uses the Assistants a page already read instead of reading them again", async () => {
    configuredMock.mockReturnValue(true);
    overviewMock.mockResolvedValue({ answerCount: 1 });
    const filters = defaultInsightsFilter(new Date("2026-08-30T12:00:00Z"));

    await getInsightsOverviewCached("org-1", filters, Promise.resolve([{ id: "assistant-1" }]));

    expect(visibleMock).not.toHaveBeenCalled();
  });

  it("keeps Organizations and filters apart in the key", async () => {
    configuredMock.mockReturnValue(true);
    overviewMock
      .mockResolvedValueOnce({ answerCount: 1 })
      .mockResolvedValueOnce({ answerCount: 2 })
      .mockResolvedValueOnce({ answerCount: 3 });
    const filters = defaultInsightsFilter(new Date("2026-08-30T12:00:00Z"));

    expect(await getInsightsOverviewCached("org-1", filters)).toEqual({
      answerCount: 1,
    });
    expect(await getInsightsOverviewCached("org-2", filters)).toEqual({
      answerCount: 2,
    });
    expect(
      await getInsightsOverviewCached("org-1", { ...filters, aggregate: "weekly" }),
    ).toEqual({ answerCount: 3 });
    expect(overviewMock).toHaveBeenCalledTimes(3);
  });

  it("refuses to read without the authorized member access token", async () => {
    configuredMock.mockReturnValue(true);
    rlsContextMock.mockResolvedValue(null);

    await expect(
      getInsightsOverviewCached(
        "org-1",
        defaultInsightsFilter(new Date("2026-08-30T12:00:00Z")),
      ),
    ).rejects.toThrow("Authenticated session required");
    expect(createDbMock).not.toHaveBeenCalled();
  });
});

describe("insightsFilterFromSearchParams", () => {
  const read = (query: string) => insightsFilterFromSearchParams(new URLSearchParams(query));

  it("swaps an inverted range and refuses a day that does not exist", () => {
    expect(read("from=2026-09-10&to=2026-09-01")).toMatchObject({
      from: "2026-09-01",
      to: "2026-09-10",
    });
    expect(read("from=2026-02-31").from).toBe(defaultInsightsFilter().from);
  });

  it("keeps the typed filters to their legal values", () => {
    expect(read("aggregate=hourly&feedback=maybe&escalation=up")).toMatchObject({
      aggregate: "daily",
      feedback: "",
      escalation: "",
    });
    expect(read("aggregate=weekly&feedback=down&assistantId=a1&channel=web")).toMatchObject({
      aggregate: "weekly",
      feedback: "down",
      assistantId: "a1",
      channel: "web",
    });
  });
});
