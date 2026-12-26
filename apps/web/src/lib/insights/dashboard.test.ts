import { beforeEach, describe, expect, it, vi } from "vitest";

const { factsMock, visibleMock, cache } = vi.hoisted(() => ({
  factsMock: vi.fn(),
  visibleMock: vi.fn(),
  cache: new Map<string, unknown>(),
}));

vi.mock("@agent-hub/db", () => ({
  createDb: () => ({ getOrgDashboardFacts: factsMock, getModerationCounts: async () => null }),
  isSupabaseConfigured: () => true,
}));
vi.mock("@/lib/authz", () => ({ requirePageMember: vi.fn() }));
// An Owner is never limited to some Assistants, so these cases never read the
// Organization's list; `assistant-view.security.test.ts` covers the Members
// who are.
vi.mock("@/lib/service-db", () => ({ getServiceRoleDb: vi.fn() }));
vi.mock("@/lib/supabase/service", () => ({ isSupabaseServiceConfigured: () => true }));
vi.mock("@/lib/data", () => ({
  getDb: async () => ({ listAssistantShellSummaries: visibleMock }),
}));
vi.mock("@/lib/supabase/server", () => ({
  createSupabaseRlsClient: () => ({ kind: "rls-client" }),
  getSupabaseSessionRlsContext: async () => ({ accessToken: "member-access-token", memberId: "member-a" }),
}));
vi.mock("next/cache", () => ({
  revalidateTag: vi.fn(),
  unstable_cache: (read: () => Promise<unknown>, keys: string[]) => async () => {
    const key = JSON.stringify(keys);
    if (!cache.has(key)) cache.set(key, await read());
    return cache.get(key);
  },
}));

import { getUsageDashboardCached } from "./dashboard";
import { defaultDashboardFilter } from "./dashboard-filter";

beforeEach(() => {
  cache.clear();
  factsMock.mockReset();
  factsMock.mockResolvedValue({ usage: [], turns: [], verdicts: [], conversations: [] });
  visibleMock.mockReset();
});

describe("getUsageDashboardCached", () => {
  const filter = defaultDashboardFilter(new Date("2026-08-30T12:00:00Z"));
  const owner = { organizationId: "org-1", userId: "member-a", role: "owner" as const };

  it("shares one read across Members who see the same Assistants", async () => {
    visibleMock
      .mockResolvedValueOnce([{ id: "assistant-1" }, { id: "assistant-2" }])
      .mockResolvedValueOnce([{ id: "assistant-2" }, { id: "assistant-1" }]);

    await getUsageDashboardCached(owner, filter);
    await getUsageDashboardCached(owner, filter);

    expect(factsMock).toHaveBeenCalledTimes(1);
  });

  it("never serves a Member a dashboard read with another view of the Assistants", async () => {
    // The facts run as the Member, so a Member limited to one Assistant must
    // miss the entry an Owner filled, and the Owner must miss theirs.
    visibleMock.mockResolvedValueOnce([{ id: "assistant-1" }, { id: "assistant-2" }]);

    await getUsageDashboardCached(owner, filter);
    await getUsageDashboardCached(owner, filter, Promise.resolve([{ id: "assistant-2" }]));
    expect(factsMock).toHaveBeenCalledTimes(2);

    await getUsageDashboardCached(owner, filter, Promise.resolve([{ id: "assistant-2" }, { id: "assistant-1" }]));
    expect(factsMock).toHaveBeenCalledTimes(2);
  });
});
