import { beforeEach, describe, expect, it, vi } from "vitest";
import { capabilitiesForLadderRole } from "@agent-hub/core";

/**
 * The Exports page lists two kinds of file. Insights numbers need
 * `insights:view` and no Assistant limit; the audit log needs `audit:view`. A
 * row carries the export's name, so the list itself follows the same rule as
 * the download, and what the Member may not have is not in the payload.
 */

const mocks = vi.hoisted(() => ({
  member: vi.fn(),
  view: vi.fn(),
  schedules: vi.fn(),
  listMembers: vi.fn(),
}));

vi.mock("@/lib/authz", () => ({ requirePageMember: mocks.member, requireMember: vi.fn() }));
vi.mock("@/lib/insights/assistant-view", () => ({ readInsightsAssistantView: mocks.view }));
vi.mock("@/lib/insights/report", () => ({ defaultInsightsFilter: () => ({}) }));
vi.mock("@/lib/operations", () => ({ runOperation: mocks.schedules }));
vi.mock("@/components/insights/exports-client", () => ({ ExportsClient: () => null }));

import { LIMITED_EXPORTS_MESSAGE } from "@/lib/insights/export-access";
import ExportsPage from "./page";

const job = (id: string, kind: string) => ({
  id, kind, status: "done", storagePath: `org/${id}.csv`, format: "csv", error: "", params: { name: id },
  createdAt: "2026-12-01T00:00:00Z", updatedAt: "2026-12-01T00:00:00Z",
});

async function render(capabilities: readonly string[], role: "owner" | "viewer" = "viewer") {
  mocks.member.mockResolvedValue({
    db: {
      listExportJobs: async () => [job("numbers", "insights_overview"), job("audit", "audit_log")],
      listMembers: mocks.listMembers,
    },
    organizationId: "org-1",
    session: { userId: "member-a" },
    role,
    capabilities,
    reads: { assistants: async () => [{ id: "a1", title: "One" }], assistantShellSummaries: async () => [{ id: "a1" }] },
  });
  const element = await ExportsPage();
  return element?.props as { rows: { id: string }[]; insights: unknown; refusal: string | null } | undefined;
}
const ids = (props: { rows: { id: string }[] } | undefined) => props?.rows.map((row) => row.id);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.view.mockResolvedValue({ assistantIds: ["a1"], limited: false });
  mocks.schedules.mockResolvedValue({ available: true, items: [] });
  mocks.listMembers.mockResolvedValue([{ userId: "member-a", email: "member-a@example.org" }]);
});

describe("the Exports page", () => {
  it("lists Insights exports, and no audit log export, for a Viewer", async () => {
    const props = await render(capabilitiesForLadderRole("viewer"));
    expect(ids(props)).toEqual(["numbers"]);
    expect(props?.insights).not.toBeNull();
    expect(props?.refusal).toBeNull();
  });

  it("lists both for an Owner", async () => {
    expect(ids(await render(capabilitiesForLadderRole("owner"), "owner"))).toEqual(["numbers", "audit"]);
  });

  it("tells a Member limited to some Assistants why, and offers no control", async () => {
    mocks.view.mockResolvedValue({ assistantIds: ["a1"], limited: true });
    const props = await render(["insights:view", "exports:schedule"]);
    expect(props).toMatchObject({ rows: [], insights: null, refusal: LIMITED_EXPORTS_MESSAGE });
    expect(mocks.schedules).not.toHaveBeenCalled();
    expect(mocks.listMembers).not.toHaveBeenCalled();
  });

  it("lists the audit log exports alone for a Role with no Insights", async () => {
    const props = await render(["audit:view"]);
    expect(ids(props)).toEqual(["audit"]);
    expect(props).toMatchObject({ insights: null, refusal: null });
    expect(mocks.schedules).not.toHaveBeenCalled();
  });

  it("renders nothing without either Capability", async () => {
    expect(await render(["assistants:view"])).toBeUndefined();
  });
});
