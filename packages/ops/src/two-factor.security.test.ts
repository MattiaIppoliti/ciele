import { describe, expect, it, vi } from "vitest";
import type { Member, Role } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import type { OperationContext, OperationPorts } from "./operation";
import {
  getTwoFactorRequirementOp,
  organizationPatchSchema,
  resetMemberTwoFactorOp,
  setTwoFactorRequirementOp,
} from "./organization";

/** Who may change how other people sign in. What a reset does to an account is
 * asked of the database, in packages/db/src/testing/two-factor.security.test.ts. */

const member = (userId: string, role: Role): Member =>
  ({ userId, role, email: `${userId}@example.edu`, firstName: "Ada", lastName: userId }) as unknown as Member;

function world(outcome: "reset" | "elsewhere" | "off" = "reset", users: string[] = ["admin-1"]) {
  const members = [member("owner-1", "owner"), member("admin-1", "admin"), member("viewer-1", "viewer")];
  const audit = vi.fn();
  const updateOrganization = vi.fn(async (_id: string, patch: object) => ({ id: "org-1", name: "Acme", ...patch }));
  const port = {
    usedBy: vi.fn(async (ids: string[]) => ids.filter((id) => users.includes(id))),
    reset: vi.fn(async () => outcome),
  };
  const ctx = (over: Partial<OperationContext> = {}): OperationContext =>
    ({
      organizationId: "org-1",
      userId: "admin-1",
      role: "admin" as Role,
      db: { listMembers: async () => members, updateOrganization, recordAuditEntry: audit } as unknown as Db,
      ports: { twoFactor: port } as OperationPorts,
      ...over,
    }) as OperationContext;
  return { ctx, port, updateOrganization, audit };
}

describe("resetting a colleague's second factor", () => {
  it("resets a Member and names them in the audit log", async () => {
    const { ctx, port, audit } = world();
    await resetMemberTwoFactorOp.run(ctx(), { userId: "viewer-1" });
    expect(port.reset).toHaveBeenCalledWith({ userId: "viewer-1", email: "viewer-1@example.edu" });
    expect(audit).toHaveBeenCalledTimes(1);
    expect(JSON.stringify(audit.mock.calls[0])).toContain("viewer-1@example.edu");
  });

  it("refuses oneself, an Owner asked by an Admin, and somebody who is no Member", async () => {
    const { ctx, port } = world();
    await expect(resetMemberTwoFactorOp.run(ctx(), { userId: "admin-1" })).rejects.toThrow("cannot reset your own");
    await expect(resetMemberTwoFactorOp.run(ctx(), { userId: "owner-1" })).rejects.toThrow("Only owners");
    await expect(resetMemberTwoFactorOp.run(ctx(), { userId: "stranger" })).rejects.toThrow("Member not found");
    expect(port.reset).not.toHaveBeenCalled();
  });

  it("belongs to who manages members, and the requirement to who edits the Organization", () => {
    expect(resetMemberTwoFactorOp.capability).toBe("members:manage");
    expect(setTwoFactorRequirementOp.capability).toBe("organization:edit");
    expect(getTwoFactorRequirementOp.capability).toBe("organization:edit");
  });

  it("says why nothing was reset", async () => {
    await expect(resetMemberTwoFactorOp.run(world("elsewhere").ctx(), { userId: "viewer-1" })).rejects.toThrow(
      "Ada viewer-1 belongs to more than one organization. They need a recovery code."
    );
    await expect(resetMemberTwoFactorOp.run(world("off").ctx(), { userId: "viewer-1" })).rejects.toThrow(
      "does not use two-factor sign-in"
    );
  });
});

describe("requiring a second factor", () => {
  it("counts who will be asked to set it up", async () => {
    await expect(getTwoFactorRequirementOp.run(world().ctx(), {})).resolves.toEqual({ usedByMe: true, withoutIt: 2 });
  });

  it("is refused to somebody who does not use it, and turning it off is not", async () => {
    const { ctx, updateOrganization } = world("reset", []);
    await expect(setTwoFactorRequirementOp.run(ctx(), { required: true })).rejects.toThrow("for yourself first");
    expect(updateOrganization).not.toHaveBeenCalled();
    await setTwoFactorRequirementOp.run(ctx(), { required: false });
    expect(updateOrganization).toHaveBeenCalledWith("org-1", { requireTwoFactor: false });
  });

  it("turns on for somebody who uses it", async () => {
    const { ctx, updateOrganization } = world();
    await setTwoFactorRequirementOp.run(ctx(), { required: true });
    expect(updateOrganization).toHaveBeenCalledWith("org-1", { requireTwoFactor: true });
  });

  it("cannot be changed by the operation an API key may call", () => {
    expect(organizationPatchSchema.parse({ name: "Acme", requireTwoFactor: false })).toEqual({ name: "Acme" });
  });
});

it("refuses without the port instead of guessing", async () => {
  const { ctx, updateOrganization } = world();
  const bare = ctx({ ports: {} as OperationPorts });
  await expect(resetMemberTwoFactorOp.run(bare, { userId: "viewer-1" })).rejects.toThrow("not available");
  await expect(getTwoFactorRequirementOp.run(bare, {})).rejects.toThrow("not available");
  await expect(setTwoFactorRequirementOp.run(bare, { required: true })).rejects.toThrow("not available");
  expect(updateOrganization).not.toHaveBeenCalled();
});
