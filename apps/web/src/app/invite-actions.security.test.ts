import { beforeEach, describe, expect, it, vi } from "vitest";
import { CAPABILITIES, isInviteExpired, type Invite } from "@agent-hub/core";
import { DEMO_ORG, getMockDb, type Db } from "@agent-hub/db";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("@/lib/authz", () => ({ requireMember: vi.fn(), requireSession: vi.fn() }));

import { requireMember } from "@/lib/authz";
import { createInvitesAction } from "./actions";

const EMAIL = "ada@invited.example";

describe("inviting an address whose invitation expired", () => {
  let db: Db;
  const role: Record<string, string> = {};
  const pending = async () => (await db.listInvites(DEMO_ORG.id)).filter((item) => item.email === EMAIL);

  beforeEach(async () => {
    db = getMockDb();
    for (const item of await db.listOrgRoles(DEMO_ORG.id)) role[item.name] = item.id;
    for (const item of await pending()) await db.revokeInvite(item.id);
    vi.mocked(requireMember).mockResolvedValue({
      db,
      session: { organization: DEMO_ORG, userId: "u-owner", email: "owner@demo.example", role: "owner" },
      capabilities: CAPABILITIES,
    } as never);
  });

  async function expiredInvite(roleId: string): Promise<Invite> {
    const invite = await db.createInvite(DEMO_ORG.id, roleId, EMAIL);
    // The mock hands out its own rows, so this is the stored expiry.
    invite.expiresAt = "2020-01-01T00:00:00.000Z";
    return { ...invite };
  }

  it("grants the Role just picked, and the old link stops working", async () => {
    const stale = await expiredInvite(role.Admin!);

    const outcome = await createInvitesAction(role.Viewer!, "Ada@Invited.example");

    expect(outcome.failed).toEqual([]);
    expect(outcome.renewed).toEqual([]);
    expect(outcome.created).toHaveLength(1);
    const left = await pending();
    expect(left).toHaveLength(1);
    expect(left[0]).toMatchObject({ roleId: role.Viewer, role: "viewer" });
    expect(left[0]!.token).not.toBe(stale.token);
    expect(isInviteExpired(left[0]!, new Date())).toBe(false);
  });

  it("sends the same link again when the Role is the same", async () => {
    const stale = await expiredInvite(role.Viewer!);

    const outcome = await createInvitesAction(role.Viewer!, EMAIL);

    expect(outcome.created).toEqual([]);
    expect(outcome.renewed).toHaveLength(1);
    const left = await pending();
    expect(left.map((item) => item.token)).toEqual([stale.token]);
    expect(isInviteExpired(left[0]!, new Date())).toBe(false);
  });

  it("keeps the address for a retry when the new Role is refused", async () => {
    await expiredInvite(role.Viewer!);
    vi.mocked(requireMember).mockResolvedValue({
      db,
      session: { organization: DEMO_ORG, userId: "u-admin", email: "admin@demo.example", role: "admin" },
      capabilities: CAPABILITIES,
    } as never);

    const outcome = await createInvitesAction(role.Owner!, EMAIL);

    expect(outcome.created).toEqual([]);
    expect(outcome.failed).toEqual([{ email: EMAIL, message: expect.stringMatching(/Only owners/) }]);
  });
});
