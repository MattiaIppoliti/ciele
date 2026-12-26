import { beforeEach, describe, expect, it, vi } from "vitest";
import { builtinRoleDefaults, capabilitiesForLadderRole, type Role } from "@agent-hub/core";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";
import {
  authorizeOperation,
  deleteSourceOp,
  deleteSourcesOp,
  recrawlSourceOp,
  renameSourceOp,
  restoreFaqVersionOp,
  updateOrgFaqOp,
  type OperationContext,
} from "./index";

/**
 * The operations that change one Source resolve the Assistant from the Source
 * (`soleSourceAssistant`), for /api/v1, the CLI, MCP and Ciele AI as for the
 * console: a Role on one Assistant reaches only a Source that answers for it
 * alone.
 */

const db = getMockDb();
const links = new Map<string, string[]>();
const grant = vi.fn();

function context(role: Role, overrides: Partial<OperationContext> = {}): OperationContext {
  return {
    organizationId: DEMO_ORG.id, userId: "member-a", actorEmail: "member-a@example.org", actorName: null, role,
    capabilities: capabilitiesForLadderRole(role),
    db: new Proxy(db, {
      get: (target, property, receiver) => {
        if (property === "getMemberAssistantGrant") return grant;
        if (property === "getSource") return async (id: string) => (links.has(id) ? { id } : null);
        return Reflect.get(target, property, receiver);
      },
    }),
    ports: { sourceAssistantIds: async (id) => links.get(id) ?? [] },
    ...overrides,
  };
}

const operations = (sourceId: string) => [
  ["delete", (ctx: OperationContext) => authorizeOperation(ctx, deleteSourceOp, { id: sourceId })],
  ["delete many", (ctx: OperationContext) => authorizeOperation(ctx, deleteSourcesOp, { ids: [sourceId, "own"] })],
  ["re-crawl", (ctx: OperationContext) => authorizeOperation(ctx, recrawlSourceOp, { id: sourceId })],
  ["edit FAQ", (ctx: OperationContext) => authorizeOperation(ctx, updateOrgFaqOp, { sourceId, question: "Q", answer: "A" })],
  ["restore FAQ", (ctx: OperationContext) => authorizeOperation(ctx, restoreFaqVersionOp, { sourceId, versionId: "v1" })],
  // The caller names the Assistant they edit; the Source still decides.
  ["rename", (ctx: OperationContext) => authorizeOperation(ctx, renameSourceOp, { sourceId, name: "New", assistantId: "mine" })],
] as const;

beforeEach(() => {
  links.clear();
  links.set("own", ["mine"]).set("shared", ["mine", "other"]).set("library", []).set("theirs", ["other"]);
  grant.mockImplementation(async (_org: string, _user: string, assistantId: string) => ({
    role: "viewer", scope: "all", override: assistantId === "mine" ? { role: "editor", capabilities: null } : null,
  }));
});

describe("a Role on one Assistant and the operations on one Source", () => {
  it("allows a raised Member the Source that answers for that Assistant alone", async () => {
    for (const [name, authorize] of operations("own")) {
      expect((await authorize(context("viewer"))).allowed, name).toBe(true);
    }
  });

  it("refuses them a shared Source, a Library one, another Assistant's, and one they cannot read", async () => {
    for (const sourceId of ["shared", "library", "theirs", "missing"]) {
      for (const [name, authorize] of operations(sourceId)) {
        expect((await authorize(context("viewer"))).allowed, `${name} ${sourceId}`).toBe(false);
      }
    }
  });

  it("refuses when the host cannot say which Assistants are linked", async () => {
    for (const [name, authorize] of operations("own")) {
      expect((await authorize(context("viewer", { ports: {} }))).allowed, name).toBe(false);
    }
  });

  it("refuses a denied Member, and a key whose own Role is lower", async () => {
    const denied = async () => ({ role: "editor", scope: "all", override: { role: "denied", capabilities: null } });
    for (const [name, authorize] of operations("own")) {
      expect((await authorize(context("viewer", { delegatedCapabilities: builtinRoleDefaults("viewer") }))).allowed, name).toBe(false);
      const usual = grant.getMockImplementation()!;
      grant.mockImplementation(denied);
      expect((await authorize(context("editor"))).allowed, name).toBe(false);
      grant.mockImplementation(usual);
    }
  });

  it("keeps a shared Source for the Organization Editor", async () => {
    for (const [name, authorize] of operations("shared")) {
      expect((await authorize(context("editor"))).allowed, name).toBe(true);
    }
  });
});
