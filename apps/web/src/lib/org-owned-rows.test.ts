import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_ORG, getMockDb, resetMockDb, type Db } from "@agent-hub/db";

const system: Db = getMockDb();
vi.mock("server-only", () => ({}));
vi.mock("@/lib/service-db", () => ({ getServiceRoleDb: () => system }));
vi.mock("next/server", () => ({ after: vi.fn() }));

import { webOperationPorts } from "./op-ports";
import { orgOwnedRows } from "./org-owned-rows";

const FOREIGN = "org-elsewhere";

beforeEach(() => {
  resetMockDb();
  vi.restoreAllMocks();
});

describe("orgOwnedRows", () => {
  const own = orgOwnedRows("org-a", () => system);
  const mine = { id: "1", organizationId: "org-a" };
  const theirs = { id: "2", organizationId: "org-b" };

  it("reads a foreign row exactly like a missing one", async () => {
    expect(await own.row(async () => mine)).toBe(mine);
    expect(await own.row(async () => theirs)).toBeNull();
    expect(await own.row(async () => null)).toBeNull();
  });

  it("keeps only this Organization's rows and file paths", () => {
    expect(own.only([mine, theirs])).toEqual([mine]);
    expect(own.paths(["org/org-a/x", "org/org-b/x", "org/org-ab/x", "x/org/org-a/y"])).toEqual([
      "org/org-a/x",
    ]);
  });

  it("names the port that was handed a foreign or missing value", () => {
    expect(() => own.assert("port", mine)).not.toThrow();
    expect(() => own.assert("port", theirs)).toThrow("port: organization mismatch");
    expect(() => own.assert("port", null)).toThrow("port: organization mismatch");
  });
});

/** Every port that touches the system Db, called for a row it does not own. */
describe("the operation ports, on another Organization's rows", () => {
  const portsFor = (organizationId: string) =>
    webOperationPorts(system, { organizationId, actorEmail: "" });

  it("neither reads nor moves a foreign Improvement", async () => {
    const improvement = await system.createImprovement(DEMO_ORG.id, { title: "Ours" });
    const foreign = portsFor(FOREIGN).improvementSettlement!;
    expect(await foreign.read(improvement.id)).toBeNull();
    await foreign.setStatus(improvement.id, "in_review");
    expect((await system.getImprovement(improvement.id))?.status).toBe(improvement.status);

    const ours = portsFor(DEMO_ORG.id).improvementSettlement!;
    expect((await ours.read(improvement.id))?.improvement.id).toBe(improvement.id);
    await ours.setStatus(improvement.id, "in_review");
    expect((await system.getImprovement(improvement.id))?.status).toBe("in_review");
  });

  it("does not run an approved action for a foreign Teammate", async () => {
    const teammate = await system
      .table("teammates")
      .insert({ organizationId: DEMO_ORG.id, name: "Colleague" } as never);
    const call = { teammateId: teammate.id, operation: "improvements.list", input: {}, requestedBy: null };
    await expect(portsFor(FOREIGN).runApprovedTeammateAction!(call)).rejects.toThrow(
      "That colleague no longer exists"
    );
    // The same call from its own Organization gets past the ownership check.
    await expect(portsFor(DEMO_ORG.id).runApprovedTeammateAction!(call)).rejects.toThrow(
      "no longer granted"
    );
  });

  it("refuses a foreign Application Connection, MCP server and grant", async () => {
    const ports = portsFor(FOREIGN);
    vi.spyOn(system, "getApplicationConnection").mockResolvedValue({
      organizationId: DEMO_ORG.id,
    } as never);
    await expect(ports.applicationImports!.discoverScopes("c")).rejects.toThrow("not found");
    await expect(ports.remoteMcp!.refresh("missing")).rejects.toThrow("MCP server not found");
    await expect(
      ports.grantSystemTeammate!({ organizationId: DEMO_ORG.id } as never)
    ).rejects.toThrow("grantSystemTeammate: organization mismatch");
  });
});
