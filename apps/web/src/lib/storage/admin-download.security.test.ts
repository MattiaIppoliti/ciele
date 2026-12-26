import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { capabilitiesForLadderRole } from "@agent-hub/core";

/**
 * Each admin download names the Capability its object needs (ADR-0028). An
 * Insights export used to ride the knowledge check, `knowledge:edit`, so the
 * Viewer or Data Viewer who could request an export could never download it,
 * while an Editor with no Insights could. A knowledge original keeps
 * `knowledge:edit`, and an audit log export is `audit:view`.
 */

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  listExportJobs: vi.fn(),
  getSource: vi.fn(),
  record: vi.fn(),
  deliver: vi.fn(),
  visible: vi.fn(),
  organizationAssistants: vi.fn(),
  grant: vi.fn(),
}));

vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("@/lib/auth", () => ({ getSession: mocks.session }));
vi.mock("@/lib/data", () => ({
  getDb: async () => ({
    listExportJobs: mocks.listExportJobs,
    getSource: mocks.getSource,
    recordObjectAccess: mocks.record,
    listAssistantShellSummaries: mocks.visible,
  }),
}));
vi.mock("@agent-hub/db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agent-hub/db")>()),
  isSupabaseConfigured: () => true,
}));
vi.mock("@/lib/supabase/service", () => ({
  isSupabaseServiceConfigured: () => true,
  createSupabaseServiceClient: () => ({}),
}));
vi.mock("@/lib/service-db", () => ({
  getServiceRoleDb: () => ({
    recordObjectAccess: mocks.record,
    listAssistantShellSummaries: mocks.organizationAssistants,
    getMemberAssistantGrant: mocks.grant,
  }),
}));
vi.mock("@/lib/storage/deliver-object", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/storage/deliver-object")>()),
  deliverObject: mocks.deliver,
}));

import { LIMITED_EXPORTS_MESSAGE } from "@/lib/insights/export-access";
import { GET as downloadExport } from "@/app/api/insights/exports/[jobId]/route";
import { GET as downloadOriginal } from "@/app/api/knowledge/originals/[sourceId]/route";

const ORG = { id: "org-1", name: "Org" };
function session(capabilities: readonly string[], role: "viewer" | "owner" = "viewer") {
  return {
    userId: "member-a",
    email: "member-a@example.org",
    organization: ORG,
    role,
    roleId: null,
    roleName: "Custom",
    capabilities: [...capabilities],
    demo: false,
    organizations: [ORG],
    profile: null,
  };
}
const dataViewer = () => session(["assistants:view", "insights:view"]);
const viewer = () => session(capabilitiesForLadderRole("viewer"));
/** An Editor's Capabilities with Insights taken out: knowledge yes, numbers no. */
const editorWithoutInsights = () =>
  session(capabilitiesForLadderRole("editor").filter((capability) => capability !== "insights:view"));

const askExport = () =>
  downloadExport(new NextRequest("http://localhost/api/insights/exports/job-1"), {
    params: Promise.resolve({ jobId: "job-1" }),
  });
const askOriginal = () =>
  downloadOriginal(new NextRequest("http://localhost/api/knowledge/originals/source-1"), {
    params: Promise.resolve({ sourceId: "source-1" }),
  });

beforeEach(() => {
  vi.clearAllMocks();
  mocks.listExportJobs.mockResolvedValue([
    { id: "job-1", kind: "insights_overview", status: "done", storagePath: "org-1/weekly.csv" },
  ]);
  mocks.getSource.mockResolvedValue({ name: "handbook.pdf", originalObjectPath: "org-1/handbook.pdf" });
  mocks.deliver.mockResolvedValue(new Response("bytes", { status: 200 }));
  mocks.visible.mockResolvedValue([{ id: "assistant-1" }]);
  mocks.organizationAssistants.mockResolvedValue([{ id: "assistant-1" }]);
  mocks.grant.mockResolvedValue({ role: "viewer", scope: "all", override: null });
});

describe("an Insights export download", () => {
  it("is delivered to a Data Viewer, who holds insights:view and no knowledge:edit", async () => {
    mocks.session.mockResolvedValue(dataViewer());
    expect((await askExport()).status).toBe(200);
    expect(mocks.deliver).toHaveBeenCalledWith(
      expect.objectContaining({ bucket: "analytics-exports", path: "org-1/weekly.csv", objectKind: "analytics_export" })
    );
  });

  it("is delivered to a Viewer", async () => {
    mocks.session.mockResolvedValue(viewer());
    expect((await askExport()).status).toBe(200);
  });

  it("is refused, with a ledger row, to a Member who can edit knowledge but not view Insights", async () => {
    mocks.session.mockResolvedValue(editorWithoutInsights());
    expect((await askExport()).status).toBe(403);
    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(mocks.record).toHaveBeenCalledWith(
      expect.objectContaining({ objectKind: "analytics_export", result: "refused", actorId: "member-a" })
    );
  });

  it("answers another Organization's job id as not found", async () => {
    mocks.session.mockResolvedValue(dataViewer());
    mocks.listExportJobs.mockResolvedValue([]);
    expect((await askExport()).status).toBe(404);
    expect(mocks.listExportJobs).toHaveBeenCalledWith("org-1");
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});

describe("an Insights export download by a Member limited to some Assistants", () => {
  it("is refused in a clear sentence, with a ledger row", async () => {
    mocks.session.mockResolvedValue(dataViewer());
    mocks.organizationAssistants.mockResolvedValue([{ id: "assistant-1" }, { id: "assistant-2" }]);
    const denied = await askExport();
    expect(denied.status).toBe(403);
    expect(await denied.text()).toBe(LIMITED_EXPORTS_MESSAGE);

    mocks.organizationAssistants.mockResolvedValue([{ id: "assistant-1" }]);
    mocks.grant.mockResolvedValue({ role: "viewer", scope: "selected", override: { role: "viewer" } });
    expect((await askExport()).status).toBe(403);

    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(mocks.record).toHaveBeenCalledTimes(2);
    expect(mocks.record).toHaveBeenCalledWith(expect.objectContaining({ result: "refused", actorId: "member-a" }));
  });

  it("is delivered to an Owner, who is never limited", async () => {
    mocks.session.mockResolvedValue(session(capabilitiesForLadderRole("owner"), "owner"));
    mocks.grant.mockResolvedValue({ role: "owner", scope: "selected", override: null });
    mocks.organizationAssistants.mockResolvedValue([{ id: "assistant-1" }, { id: "assistant-2" }]);
    expect((await askExport()).status).toBe(200);
  });
});

describe("an audit log export download", () => {
  beforeEach(() =>
    mocks.listExportJobs.mockResolvedValue([{ id: "job-1", kind: "audit_log", status: "done", storagePath: "org-1/audit.csv" }])
  );

  it("is delivered on audit:view alone, an Assistant limit included", async () => {
    mocks.session.mockResolvedValue(session(["audit:view"]));
    mocks.grant.mockResolvedValue({ role: "viewer", scope: "selected", override: null });
    expect((await askExport()).status).toBe(200);
  });

  it("is refused to a Role with Insights and no audit log", async () => {
    mocks.session.mockResolvedValue(dataViewer());
    expect((await askExport()).status).toBe(403);
    expect(mocks.deliver).not.toHaveBeenCalled();
  });
});

describe("a knowledge original download", () => {
  it("still needs knowledge:edit: a Data Viewer and a Viewer are refused with a ledger row", async () => {
    for (const member of [dataViewer(), viewer()]) {
      mocks.session.mockResolvedValue(member);
      expect((await askOriginal()).status).toBe(403);
    }
    expect(mocks.deliver).not.toHaveBeenCalled();
    expect(mocks.record).toHaveBeenCalledWith(
      expect.objectContaining({ objectKind: "knowledge_original", result: "refused" })
    );
  });

  it("is delivered to a Member who can edit knowledge", async () => {
    mocks.session.mockResolvedValue(editorWithoutInsights());
    expect((await askOriginal()).status).toBe(200);
  });
});
