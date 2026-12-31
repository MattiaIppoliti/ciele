import { beforeEach, describe, expect, it, vi } from "vitest";
import { capabilitiesForLadderRole } from "@agent-hub/core";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";

/**
 * Insights needs `insights:view` on the server (ADR-0028). The console hides
 * the pages from a Role without it, but the routes the pages fetch from, the
 * page loaders and the export actions used to ask only for a signed-in Member,
 * so the numbers were one request away. Each case here is a Member whose Role
 * is a real one with that single Capability taken out.
 */

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  overview: vi.fn(),
  facts: vi.fn(),
  moderation: vi.fn(),
  targets: vi.fn(),
  availability: vi.fn(),
  visible: vi.fn(),
  listAssistants: vi.fn(),
  createExportJob: vi.fn(),
  getExportJob: vi.fn(),
  requeueExportJob: vi.fn(),
  expire: vi.fn(),
  drain: vi.fn(),
  organizationAssistants: vi.fn(),
  grant: vi.fn(),
}));

vi.mock("next/cache", () => ({
  revalidatePath: vi.fn(),
  revalidateTag: mocks.expire,
  unstable_cache: (read: () => Promise<unknown>) => read,
}));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("@/lib/auth", () => ({ getSession: mocks.session }));
vi.mock("@/lib/data", () => ({
  getDb: async () =>
    // The real demo store under the reads these cases watch, so the export
    // actions run their real operation and audit path.
    new Proxy(getMockDb(), {
      get(target, property, receiver) {
        const watched: Record<string, unknown> = {
          getOrgDashboardFacts: mocks.facts,
          getModerationCounts: mocks.moderation,
          listPublishedAvailabilityTargets: mocks.targets,
          getAssistantAvailability: mocks.availability,
          listAssistantShellSummaries: mocks.visible,
          listAssistants: mocks.listAssistants,
          createExportJob: mocks.createExportJob,
          getExportJob: mocks.getExportJob,
          requeueExportJob: mocks.requeueExportJob,
        };
        return typeof property === "string" && property in watched
          ? watched[property]
          : Reflect.get(target, property, receiver);
      },
    }),
}));
// The Organization's own list and the Member's Assistant scope, which the
// Member's session cannot read.
vi.mock("@/lib/service-db", () => ({
  getServiceRoleDb: () =>
    new Proxy(getMockDb(), {
      get: (target, property, receiver) =>
        property === "listAssistantShellSummaries" ? mocks.organizationAssistants
          : property === "getMemberAssistantGrant" ? mocks.grant
            : Reflect.get(target, property, receiver),
    }),
}));
vi.mock("@/lib/insights/report", () => ({
  getInsightsOverviewCached: mocks.overview,
  insightsFilterFromSearchParams: () => ({}),
  defaultInsightsFilter: () => ({}),
}));
vi.mock("@/lib/exports/drain", () => ({ drainDueExportJobs: mocks.drain }));

import { DELETE as expireOverview, GET as readOverview } from "@/app/api/insights/route";
import { GET as readDashboard } from "@/app/api/insights/dashboard/route";
import { GET as readAvailability } from "@/app/api/insights/availability/route";
import { requestInsightsExportAction, retryExportJobAction } from "@/app/(admin)/insights/exports/actions";
import {
  createExportScheduleAction,
  deleteExportScheduleAction,
  pauseExportScheduleAction,
} from "@/app/(admin)/insights/exports/schedule-actions";
import { LIMITED_EXPORTS_MESSAGE } from "./export-access";
import { loadFindDetails } from "@/app/find-actions";
import { expireFindCaches } from "@/lib/find-cache";
import { NextRequest } from "next/server";
import { requireInsightsPageMember } from "./access";
import { loadDashboardPage } from "./dashboard";

const VIEWER = capabilitiesForLadderRole("viewer");

function session(capabilities: readonly string[], role: "owner" | "admin" | "editor" | "viewer" = "viewer") {
  return {
    userId: "member-a",
    email: "member-a@example.org",
    organization: DEMO_ORG,
    role,
    roleId: null,
    roleName: "Custom",
    capabilities: [...capabilities],
    demo: false,
    organizations: [DEMO_ORG],
    profile: null,
  };
}
/** A custom Role: everything a Viewer has, without Insights. */
const withoutInsights = () => session(VIEWER.filter((capability) => capability !== "insights:view"));
/** Reads the audit log and nothing of Insights. */
const auditor = () => session(["assistants:view", "audit:view"]);
/** The built-in Data Viewer: Assistants and Insights, nothing else. */
const dataViewer = () => session(["assistants:view", "insights:view"]);

const request = (path: string) => new NextRequest(`http://localhost${path}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.overview.mockResolvedValue({ stats: { total: 12 } });
  mocks.facts.mockResolvedValue({ usage: [], turns: [], verdicts: [], conversations: [] });
  mocks.moderation.mockResolvedValue(null);
  mocks.targets.mockResolvedValue([{ id: "assistant-1", organizationId: DEMO_ORG.id, title: "One" }]);
  mocks.availability.mockResolvedValue([]);
  mocks.visible.mockResolvedValue([{ id: "assistant-1" }]);
  mocks.listAssistants.mockResolvedValue([{ id: "assistant-1", title: "One" }]);
  mocks.createExportJob.mockResolvedValue({ id: "job-1" });
  mocks.getExportJob.mockResolvedValue({ id: "job-1", organizationId: DEMO_ORG.id });
  mocks.requeueExportJob.mockResolvedValue(undefined);
  mocks.drain.mockResolvedValue(undefined);
  mocks.organizationAssistants.mockResolvedValue([{ id: "assistant-1" }]);
  mocks.grant.mockResolvedValue({ role: "viewer", scope: "all", override: null });
});

describe("the built-in Roles hold insights:view as the catalogue defines it", () => {
  it("a Viewer holds it, so enforcing it changes nothing for the built-ins", () => {
    expect(VIEWER).toContain("insights:view");
  });
});

describe("Insights routes", () => {
  const routes = [
    { name: "GET /api/insights", call: () => readOverview(request("/api/insights")), read: mocks.overview, ok: 200 },
    { name: "DELETE /api/insights", call: () => expireOverview(request("/api/insights")), read: mocks.expire, ok: 204 },
    { name: "GET /api/insights/dashboard", call: () => readDashboard(request("/api/insights/dashboard")), read: mocks.facts, ok: 200 },
    {
      name: "GET /api/insights/availability",
      call: () => readAvailability(request("/api/insights/availability")),
      read: mocks.availability,
      ok: 200,
    },
  ];

  for (const route of routes) {
    describe(route.name, () => {
      it("answers 401 without a session", async () => {
        mocks.session.mockResolvedValue(null);
        expect((await route.call()).status).toBe(401);
        expect(route.read).not.toHaveBeenCalled();
      });

      it("answers 403 to a Member whose Role has no insights:view, and reads nothing", async () => {
        mocks.session.mockResolvedValue(withoutInsights());
        const response = await route.call();
        expect(response.status).toBe(403);
        expect(await response.json()).toEqual({ error: "forbidden" });
        expect(route.read).not.toHaveBeenCalled();
      });

      it("answers a Data Viewer", async () => {
        mocks.session.mockResolvedValue(dataViewer());
        expect((await route.call()).status).toBe(route.ok);
        expect(route.read).toHaveBeenCalled();
      });
    });
  }

  it("narrows availability to the Assistants the Member can read", async () => {
    mocks.session.mockResolvedValue(dataViewer());
    mocks.targets.mockResolvedValue([
      { id: "assistant-1", organizationId: DEMO_ORG.id, title: "One" },
      { id: "assistant-2", organizationId: DEMO_ORG.id, title: "Two" },
    ]);
    mocks.availability.mockResolvedValue([
      { assistantId: "assistant-1", day: "2026-10-01", status: "up", issue: null, checks: 4, lastCheckedAt: "2026-10-01T10:00:00Z" },
      { assistantId: "assistant-2", day: "2026-10-01", status: "down", issue: "timeout", checks: 2, lastCheckedAt: "2026-10-01T10:00:00Z" },
    ]);
    mocks.visible.mockResolvedValue([{ id: "assistant-1" }]);

    const body = await (await readAvailability(request("/api/insights/availability"))).json();

    expect(body.assistants.map((assistant: { id: string }) => assistant.id)).toEqual(["assistant-1"]);
    expect(body.facts.map((fact: { assistantId: string }) => fact.assistantId)).toEqual(["assistant-1"]);
  });
});

describe("Insights page loaders", () => {
  it("hand a page nothing when the Role has no insights:view", async () => {
    mocks.session.mockResolvedValue(withoutInsights());
    expect(await requireInsightsPageMember()).toBeNull();
  });

  it("hand a Data Viewer the page context", async () => {
    mocks.session.mockResolvedValue(dataViewer());
    expect((await requireInsightsPageMember())?.organizationId).toBe(DEMO_ORG.id);
  });
});

describe("the Costs and Observability loader", () => {
  it("reads no facts for a Member whose Role has no insights:view", async () => {
    mocks.session.mockResolvedValue(withoutInsights());
    expect(await loadDashboardPage(Promise.resolve({}))).toBeNull();
    expect(mocks.facts).not.toHaveBeenCalled();
    expect(mocks.listAssistants).not.toHaveBeenCalled();
  });
});

describe("Insights export actions", () => {
  const input = { name: "Weekly", kind: "insights_overview" as const, format: "csv" as const, filters: {} };

  it("refuse to queue an export without insights:view", async () => {
    mocks.session.mockResolvedValue(withoutInsights());
    await expect(requestInsightsExportAction(input)).rejects.toThrow(/View Insights/);
    expect(mocks.createExportJob).not.toHaveBeenCalled();
  });

  it("refuse to retry an export without insights:view", async () => {
    mocks.session.mockResolvedValue(withoutInsights());
    await expect(retryExportJobAction("job-1")).rejects.toThrow(/View Insights/);
    expect(mocks.requeueExportJob).not.toHaveBeenCalled();
  });

  it("queue and retry for a Data Viewer", async () => {
    mocks.session.mockResolvedValue(dataViewer());
    expect(await requestInsightsExportAction(input)).toEqual({ ok: true });
    expect(mocks.createExportJob).toHaveBeenCalledWith(DEMO_ORG.id, expect.objectContaining({ kind: "insights_overview", format: "csv" }));
    await retryExportJobAction("job-1");
    expect(mocks.requeueExportJob).toHaveBeenCalledWith("job-1");
  });
});

/**
 * An export file is built from the whole Organization on the service role. A
 * Member limited to some Assistants reads narrowed numbers on the pages, so the
 * file must not hand them the rest.
 */
describe("Insights exports for a Member limited to some Assistants", () => {
  const input = { name: "Weekly", kind: "insights_overview" as const, format: "csv" as const, filters: {} };
  const schedule = {
    name: "Weekly", kind: "insights_overview", format: "csv", filters: {},
    cadence: { kind: "weekly", weekday: 1 }, hour: 8, recipientMemberIds: ["member-a"],
  };
  const limits = [
    ["denied on one Assistant", () => mocks.organizationAssistants.mockResolvedValue([{ id: "assistant-1" }, { id: "assistant-2" }])],
    ["limited to selected Assistants", () => mocks.grant.mockResolvedValue({ role: "viewer", scope: "selected", override: null })],
  ] as const;

  for (const [name, limit] of limits) {
    it(`are refused in a clear sentence: ${name}`, async () => {
      mocks.session.mockResolvedValue(session(capabilitiesForLadderRole("editor"), "editor"));
      limit();
      const refused = { ok: false, error: LIMITED_EXPORTS_MESSAGE };
      expect(await requestInsightsExportAction(input)).toEqual(refused);
      // Filtering to one Assistant, readable or not, changes nothing.
      expect(await requestInsightsExportAction({ ...input, filters: { assistantId: "assistant-2" } })).toEqual(refused);
      expect(await createExportScheduleAction(schedule)).toEqual(refused);
      await expect(retryExportJobAction("job-1")).rejects.toThrow(LIMITED_EXPORTS_MESSAGE);
      await expect(pauseExportScheduleAction("schedule-1", true)).rejects.toThrow(LIMITED_EXPORTS_MESSAGE);
      await expect(deleteExportScheduleAction("schedule-1")).rejects.toThrow(LIMITED_EXPORTS_MESSAGE);
      expect(mocks.createExportJob).not.toHaveBeenCalled();
      expect(mocks.requeueExportJob).not.toHaveBeenCalled();
    });
  }

  it("never limit an Owner, whatever the scope row says", async () => {
    mocks.session.mockResolvedValue(session(capabilitiesForLadderRole("owner"), "owner"));
    mocks.organizationAssistants.mockResolvedValue([{ id: "assistant-1" }, { id: "assistant-2" }]);
    mocks.grant.mockResolvedValue({ role: "owner", scope: "selected", override: null });
    expect(await requestInsightsExportAction(input)).toEqual({ ok: true });
    await retryExportJobAction("job-1");
    expect(mocks.requeueExportJob).toHaveBeenCalledWith("job-1");
  });
});

describe("audit log export jobs ride audit:view, not insights:view", () => {
  beforeEach(() => mocks.getExportJob.mockResolvedValue({ id: "job-1", organizationId: DEMO_ORG.id, kind: "audit_log" }));

  it("are retried by a Role with the audit log and no Insights, Assistant limit or not", async () => {
    mocks.session.mockResolvedValue(auditor());
    mocks.grant.mockResolvedValue({ role: "viewer", scope: "selected", override: null });
    await retryExportJobAction("job-1");
    expect(mocks.requeueExportJob).toHaveBeenCalledWith("job-1");
  });

  it("are refused to a Data Viewer, and an Insights job is refused to an auditor", async () => {
    mocks.session.mockResolvedValue(dataViewer());
    await expect(retryExportJobAction("job-1")).rejects.toThrow(/View the audit log/);
    mocks.session.mockResolvedValue(auditor());
    mocks.getExportJob.mockResolvedValue({ id: "job-1", organizationId: DEMO_ORG.id, kind: "insights_overview" });
    await expect(retryExportJobAction("job-1")).rejects.toThrow(/View Insights/);
    expect(mocks.requeueExportJob).not.toHaveBeenCalled();
  });
});

describe("the Find palette's Insights preview", () => {
  const ask = () => loadFindDetails([{ key: "page:/insights", href: "/insights" }]);
  // The palette keeps a page's numbers for 30 s per Member; each case asks fresh.
  beforeEach(() => expireFindCaches(DEMO_ORG.id));

  it("reads no overview for a Member whose Role has no insights:view", async () => {
    mocks.session.mockResolvedValue(withoutInsights());
    expect((await ask())["page:/insights"] ?? null).toBeNull();
    expect(mocks.overview).not.toHaveBeenCalled();
  });

  it("reads the overview for a Data Viewer", async () => {
    mocks.session.mockResolvedValue(dataViewer());
    await ask();
    expect(mocks.overview).toHaveBeenCalled();
  });
});
