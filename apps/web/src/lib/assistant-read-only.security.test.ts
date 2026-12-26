import { beforeEach, describe, expect, it, vi } from "vitest";
import { capabilitiesForLadderRole } from "@agent-hub/core";

/**
 * The Assistant's Flows list and Knowledge page show a control only when the
 * Member's Role on that Assistant includes its Capability (ADR-0028). Both
 * pages used to render every control for every Member, so a read-only Member
 * met "New flow", the enable switches, the drag handles, "Add website", the
 * upload area and Delete, each of which the server then refused.
 *
 * The pages pass `can(access, …)` from `requireAssistantPageAccess`, the same
 * resolver the saves check against. These cases pin the three flags.
 */

const mocks = vi.hoisted(() => ({ session: vi.fn(), grant: vi.fn() }));

vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  // One request per case: no memo to carry a Member from one into the next.
  cache: <T>(fn: T) => fn,
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => {
    throw new Error(`redirect:${path}`);
  },
}));
vi.mock("@/lib/auth", () => ({ getSession: mocks.session }));
vi.mock("@/lib/data", () => ({
  getDb: async () => ({ getMemberAssistantGrant: mocks.grant }),
}));

import { requireAssistantPageAccess } from "@/lib/authz";
import { can } from "@/lib/rbac";

const ORG = { id: "org-1", name: "Org" };
function member(role: "owner" | "admin" | "editor" | "viewer") {
  return {
    userId: "member-a",
    email: "member-a@example.org",
    organization: ORG,
    role,
    roleId: null,
    roleName: role,
    capabilities: capabilitiesForLadderRole(role),
    demo: false,
    organizations: [ORG],
    profile: null,
  };
}

/** The three flags the two pages hand their clients. */
async function controls(assistantId = "assistant-1") {
  const { access } = await requireAssistantPageAccess(assistantId);
  return {
    flowsEdit: can(access, "flows:edit"),
    knowledgeEdit: can(access, "knowledge:edit"),
    knowledgeDelete: can(access, "knowledge:delete"),
  };
}
const NONE = { flowsEdit: false, knowledgeEdit: false, knowledgeDelete: false };
const ALL = { flowsEdit: true, knowledgeEdit: true, knowledgeDelete: true };

beforeEach(() => {
  vi.clearAllMocks();
  mocks.grant.mockResolvedValue({ role: "viewer", scope: "all", override: null });
});

describe("the edit controls on an Assistant's Flows and Knowledge pages", () => {
  it("are hidden from an Organization Viewer", async () => {
    mocks.session.mockResolvedValue(member("viewer"));
    expect(await controls()).toEqual(NONE);
  });

  it("are hidden from an Editor whose Role on this Assistant is Viewer", async () => {
    mocks.session.mockResolvedValue(member("editor"));
    mocks.grant.mockResolvedValue({ role: "editor", scope: "all", override: { role: "viewer" } });
    expect(await controls()).toEqual(NONE);
    expect(mocks.grant).toHaveBeenCalledWith("org-1", "member-a", "assistant-1");
  });

  it("are hidden from an Editor denied on this Assistant, or limited to other Assistants", async () => {
    mocks.session.mockResolvedValue(member("editor"));
    mocks.grant.mockResolvedValue({ role: "editor", scope: "all", override: { role: "denied" } });
    expect(await controls()).toEqual(NONE);
    mocks.grant.mockResolvedValue({ role: "editor", scope: "selected", override: null });
    expect(await controls()).toEqual(NONE);
  });

  it("are shown to a Viewer whose Role on this Assistant is Editor", async () => {
    mocks.session.mockResolvedValue(member("viewer"));
    mocks.grant.mockResolvedValue({ role: "viewer", scope: "selected", override: { role: "editor" } });
    expect(await controls()).toEqual(ALL);
  });

  it("follow a custom Role on the Assistant Capability by Capability", async () => {
    mocks.session.mockResolvedValue(member("viewer"));
    mocks.grant.mockResolvedValue({
      role: "viewer",
      scope: "all",
      override: { role: "editor", capabilities: ["knowledge:view", "knowledge:edit"] },
    });
    // Edit without delete: the page shows rename and re-crawl, not Remove.
    expect(await controls()).toEqual({ flowsEdit: false, knowledgeEdit: true, knowledgeDelete: false });
  });

  it("are shown to an Editor with no Role on the Assistant, and always to an Owner", async () => {
    mocks.session.mockResolvedValue(member("editor"));
    mocks.grant.mockResolvedValue({ role: "editor", scope: "all", override: null });
    expect(await controls()).toEqual(ALL);
    mocks.session.mockResolvedValue(member("owner"));
    mocks.grant.mockResolvedValue({ role: "owner", scope: "selected", override: { role: "denied" } });
    expect(await controls()).toEqual(ALL);
  });
});
