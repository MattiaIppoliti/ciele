import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DashboardFacts } from "@agent-hub/core";

/**
 * A Member limited to some Assistants reads Costs and Observability for those
 * Assistants only. The ledgers behind the two pages are readable by every
 * Member of the Organization, so the database does not narrow them: these
 * tests pin the narrowing the app does instead, and that the five-minute cache
 * never hands one Member's view to another.
 */

const { factsMock, visibleMock, organizationMock, grantMock, serviceConfigured, cache } = vi.hoisted(() => ({
  factsMock: vi.fn(),
  visibleMock: vi.fn(),
  organizationMock: vi.fn(),
  grantMock: vi.fn(),
  serviceConfigured: vi.fn(() => true),
  cache: new Map<string, unknown>(),
}));

vi.mock("@agent-hub/db", () => ({
  createDb: () => ({ getOrgDashboardFacts: factsMock, getModerationCounts: async () => null }),
  // The pinned view is what the app reads the Organization's list through.
  createOrgPinnedDb: (_inner: unknown, organizationId: string) => ({
    listAssistantShellSummaries: (asked: string) => organizationMock(organizationId, asked),
    getMemberAssistantGrant: grantMock,
  }),
  isSupabaseConfigured: () => true,
}));
vi.mock("@/lib/authz", () => ({ requirePageMember: vi.fn() }));
vi.mock("@/lib/data", () => ({
  getDb: async () => ({ listAssistantShellSummaries: visibleMock }),
}));
vi.mock("@/lib/service-db", () => ({ getServiceRoleDb: () => ({ kind: "service" }) }));
vi.mock("@/lib/supabase/service", () => ({ isSupabaseServiceConfigured: serviceConfigured }));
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

import {
  limitDashboardFacts,
  readInsightsAssistantView,
  resolveInsightsAssistantView,
} from "./assistant-view";
import { getUsageDashboardCached } from "./dashboard";

const DAY = "2026-08-30";
const filter = { from: DAY, to: DAY, surface: "" as const, assistantId: "" };

const usage = (assistantId: string | null, surface: "widget" | "teammate" | "ingestion", calls: number) => ({
  day: DAY,
  surface,
  stage: "generate" as const,
  provider: "openai",
  modelId: "gpt-4o-mini",
  assistantId,
  calls,
  inputTokens: calls * 100,
  outputTokens: calls * 10,
});
const turn = (assistantId: string | null, surface: "widget" | "teammate", turns: number) => ({
  day: DAY,
  surface,
  assistantId,
  status: "succeeded" as const,
  flowName: assistantId ? `flow of ${assistantId}` : null,
  errorClass: null,
  latencyBucket: 2,
  turns,
  durationMs: turns * 900,
  toolCalls: 0,
});

/** The whole Organization: two Assistants, Teammate chat and ingestion. */
const FACTS: DashboardFacts = {
  usage: [
    usage("assistant-1", "widget", 3),
    usage("assistant-2", "widget", 40),
    usage(null, "teammate", 500),
    usage(null, "ingestion", 6000),
  ],
  turns: [turn("assistant-1", "widget", 3), turn("assistant-2", "widget", 40), turn(null, "teammate", 500)],
  verdicts: [
    { day: DAY, assistantId: "assistant-1", verdict: "pass", count: 2 },
    { day: DAY, assistantId: "assistant-2", verdict: "fail", count: 30 },
  ],
  conversations: [
    { day: DAY, assistantId: "assistant-1", escalated: false, conversations: 3 },
    { day: DAY, assistantId: "assistant-2", escalated: true, conversations: 40 },
  ],
};

const member = (role: "owner" | "admin" | "editor" | "viewer") => ({
  organizationId: "org-1",
  userId: "member-a",
  role,
});

beforeEach(() => {
  cache.clear();
  factsMock.mockReset();
  factsMock.mockResolvedValue(FACTS);
  visibleMock.mockReset();
  visibleMock.mockResolvedValue([{ id: "assistant-1" }, { id: "assistant-2" }]);
  organizationMock.mockReset();
  organizationMock.mockResolvedValue([{ id: "assistant-1" }, { id: "assistant-2" }]);
  grantMock.mockReset();
  grantMock.mockResolvedValue({ role: "viewer", scope: "all", override: null });
  serviceConfigured.mockReset();
  serviceConfigured.mockReturnValue(true);
});

describe("resolveInsightsAssistantView", () => {
  const all = ["assistant-1", "assistant-2"];

  it("never limits an Owner", () => {
    expect(
      resolveInsightsAssistantView({ role: "owner", scope: null, visibleAssistantIds: all, organizationAssistantIds: null }).limited,
    ).toBe(false);
  });

  it("does not limit a Member who reads every Assistant of the Organization", () => {
    expect(
      resolveInsightsAssistantView({ role: "viewer", scope: "all", visibleAssistantIds: all, organizationAssistantIds: all }).limited,
    ).toBe(false);
  });

  it("limits a Member denied on one Assistant", () => {
    expect(
      resolveInsightsAssistantView({
        role: "admin",
        scope: "all",
        visibleAssistantIds: ["assistant-1"],
        organizationAssistantIds: all,
      }),
    ).toEqual({ assistantIds: ["assistant-1"], limited: true });
  });

  it("limits a Member whose Assistant scope is selected, even with a row on every Assistant", () => {
    expect(
      resolveInsightsAssistantView({ role: "editor", scope: "selected", visibleAssistantIds: all, organizationAssistantIds: all }).limited,
    ).toBe(true);
  });

  it("fails closed when the Organization's list could not be read", () => {
    expect(
      resolveInsightsAssistantView({ role: "admin", scope: "all", visibleAssistantIds: all, organizationAssistantIds: null }).limited,
    ).toBe(true);
  });
});

describe("limitDashboardFacts", () => {
  it("leaves an unlimited Member's facts alone", () => {
    expect(limitDashboardFacts(FACTS, { assistantIds: ["assistant-1"], limited: false })).toBe(FACTS);
  });

  it("keeps only the rows of an Assistant a limited Member can read", () => {
    const facts = limitDashboardFacts(FACTS, { assistantIds: ["assistant-1"], limited: true });
    expect(facts.usage).toEqual([usage("assistant-1", "widget", 3)]);
    expect(facts.turns).toEqual([turn("assistant-1", "widget", 3)]);
    expect(facts.verdicts.map((row) => row.assistantId)).toEqual(["assistant-1"]);
    expect(facts.conversations.map((row) => row.assistantId)).toEqual(["assistant-1"]);
  });

  it("drops the rows that belong to no Assistant for a limited Member", () => {
    const facts = limitDashboardFacts(FACTS, { assistantIds: ["assistant-1", "assistant-2"], limited: true });
    expect(facts.usage.some((row) => row.assistantId === null)).toBe(false);
    expect(facts.turns.some((row) => row.assistantId === null)).toBe(false);
  });

  it("gives a limited Member with no Assistant nothing", () => {
    expect(limitDashboardFacts(FACTS, { assistantIds: [], limited: true })).toEqual({
      usage: [],
      turns: [],
      verdicts: [],
      conversations: [],
    });
  });
});

describe("readInsightsAssistantView", () => {
  it("compares the Member's own Assistants with the Organization's, pinned to the Organization", async () => {
    visibleMock.mockResolvedValue([{ id: "assistant-1" }]);
    expect(await readInsightsAssistantView(member("admin"))).toEqual({ assistantIds: ["assistant-1"], limited: true });
    expect(visibleMock).toHaveBeenCalledWith("org-1");
    expect(organizationMock).toHaveBeenCalledWith("org-1", "org-1");
    expect(grantMock).toHaveBeenCalledWith("org-1", "member-a", "");
  });

  it("reads the Member's Assistant scope", async () => {
    grantMock.mockResolvedValue({ role: "editor", scope: "selected", override: null });
    expect((await readInsightsAssistantView(member("editor"))).limited).toBe(true);
  });

  it("does not read the Organization's list for an Owner", async () => {
    expect((await readInsightsAssistantView(member("owner"))).limited).toBe(false);
    expect(organizationMock).not.toHaveBeenCalled();
    expect(grantMock).not.toHaveBeenCalled();
  });

  it("fails closed without the service role", async () => {
    serviceConfigured.mockReturnValue(false);
    expect((await readInsightsAssistantView(member("admin"))).limited).toBe(true);
    expect(organizationMock).not.toHaveBeenCalled();
  });
});

describe("getUsageDashboardCached for a limited Member", () => {
  it("counts the whole Organization for a Member who reads every Assistant", async () => {
    const view = await getUsageDashboardCached(member("viewer"), filter);
    expect(view.limited).toBe(false);
    expect(view.dashboard.totals.calls).toBe(6543);
    expect(view.dashboard.totals.turns).toBe(543);
  });

  it("counts only the Assistants a limited Member can read", async () => {
    visibleMock.mockResolvedValue([{ id: "assistant-1" }]);

    const view = await getUsageDashboardCached(member("admin"), filter);

    expect(view.limited).toBe(true);
    // Spend and tokens: assistant-1's three calls, not the other 6,540.
    expect(view.dashboard.totals.calls).toBe(3);
    expect(view.dashboard.totals.inputTokens).toBe(300);
    expect(view.dashboard.totals.outputTokens).toBe(30);
    // Latency and reliability: assistant-1's three turns.
    expect(view.dashboard.totals.turns).toBe(3);
    expect(view.dashboard.totals.passes).toBe(2);
    expect(view.dashboard.totals.fails).toBe(0);
    expect(view.dashboard.totals.conversations).toBe(3);
    // Nothing of Teammate chat or ingestion, on any card.
    // The pivot always lists the three surfaces; the other two carry nothing.
    expect(view.dashboard.surfaces.map((row) => [row.surface, row.calls])).toEqual([
      ["assistants", 3],
      ["teammates", 0],
      ["internal", 0],
    ]);
    expect(view.dashboard.models.reduce((sum, row) => sum + row.calls, 0)).toBe(3);
    expect(view.dashboard.flows.series.map((flow) => flow.name)).toEqual(["flow of assistant-1"]);
  });

  it("does not answer a filter that names an Assistant the Member cannot read", async () => {
    visibleMock.mockResolvedValue([{ id: "assistant-1" }]);

    const view = await getUsageDashboardCached(member("admin"), { ...filter, assistantId: "assistant-2" });

    expect(view.dashboard.totals.calls).toBe(0);
    expect(view.dashboard.totals.turns).toBe(0);
    expect(view.dashboard.totals.conversations).toBe(0);
  });

  it("never serves a limited Member the entry an unlimited Member filled", async () => {
    // Both read the same two Assistants; only one is limited to them.
    const unlimited = await getUsageDashboardCached(member("viewer"), filter);
    grantMock.mockResolvedValue({ role: "viewer", scope: "selected", override: null });
    const limited = await getUsageDashboardCached(member("viewer"), filter);

    expect(factsMock).toHaveBeenCalledTimes(2);
    expect(unlimited.dashboard.totals.calls).toBe(6543);
    expect(limited.dashboard.totals.calls).toBe(43);
  });
});
