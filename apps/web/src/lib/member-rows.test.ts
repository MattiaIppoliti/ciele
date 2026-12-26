import { describe, expect, it } from "vitest";
import { builtinRoleDefaults, type Invite, type Member } from "@agent-hub/core";
import {
  assignableRoleChoices,
  buildMemberRows,
  canManageRow,
  type MemberRow,
} from "./member-rows";

function member(overrides: Partial<Member> & { userId: string }): Member {
  return {
    email: `${overrides.userId}@example.edu`,
    role: "viewer",
    username: null,
    firstName: null,
    lastName: null,
    avatarUrl: null,
    createdAt: "2026-01-01T00:00:00.000Z",
    ...overrides,
  };
}

function invite(overrides: Partial<Invite> & { id: string }): Invite {
  return {
    organizationId: "org",
    email: "invited@example.edu",
    role: "editor",
    token: "tok",
    createdAt: "2026-02-01T00:00:00.000Z",
    ...overrides,
  };
}

function row(overrides: Partial<MemberRow> = {}): MemberRow {
  return {
    id: "member:u1",
    kind: "member",
    subjectId: "u1",
    name: "Ada",
    email: "ada@example.edu",
    role: "editor",
    roleId: "role-editor",
    roleName: "Editor",
    status: "active",
    expiry: null,
    since: "2026-01-01T00:00:00.000Z",
    isSelf: false,
    avatarUrl: null,
    ...overrides,
  };
}

describe("buildMemberRows", () => {
  it("prefers the profile name, then username, then the email local-part", () => {
    const rows = buildMemberRows(
      [
        member({ userId: "u1", firstName: "Ada", lastName: "Lovelace" }),
        member({ userId: "u2", username: "grace" }),
        member({ userId: "u3", email: "alan@example.edu" }),
      ],
      [],
      "u1"
    );
    expect(rows.map((r) => r.name).sort()).toEqual([
      "Ada Lovelace",
      "alan",
      "grace",
    ]);
  });

  it("falls back to the user id when there is no profile and no email", () => {
    const [only] = buildMemberRows([member({ userId: "u9", email: "" })], [], "x");
    expect(only.name).toBe("u9");
  });

  it("orders members owner-first then by name, invites last", () => {
    const rows = buildMemberRows(
      [
        member({ userId: "u1", firstName: "Zoe", role: "viewer" }),
        member({ userId: "u2", firstName: "Ada", role: "owner" }),
        member({ userId: "u3", firstName: "Bob", role: "viewer" }),
      ],
      [invite({ id: "i1" })],
      "u1"
    );
    expect(rows.map((r) => r.name)).toEqual([
      "Ada",
      "Bob",
      "Zoe",
      "invited@example.edu",
    ]);
    expect(rows.at(-1)).toMatchObject({ kind: "invite", status: "pending" });
  });

  it("marks the signed-in member and keys rows by kind", () => {
    const rows = buildMemberRows(
      [member({ userId: "u1" }), member({ userId: "u2" })],
      [invite({ id: "i1" })],
      "u2"
    );
    expect(rows.filter((r) => r.isSelf).map((r) => r.subjectId)).toEqual(["u2"]);
    expect(rows.map((r) => r.id)).toContain("invite:i1");
  });

  it("says when an invitation expires, and that it has", () => {
    const now = new Date("2026-02-05T00:00:00.000Z");
    const rows = buildMemberRows(
      [member({ userId: "u1" })],
      [
        invite({ id: "open", expiresAt: "2026-02-08T00:00:00.000Z" }),
        invite({ id: "late", email: "late@example.edu", expiresAt: "2026-02-04T23:59:59.000Z" }),
        // Read from a schema one migration behind: nothing expires yet.
        invite({ id: "old", email: "old@example.edu" }),
      ],
      "u1",
      now
    );
    expect(rows.map((r) => [r.subjectId, r.status, r.expiry])).toEqual([
      ["u1", "active", null],
      ["open", "pending", "Expires in 3 days"],
      ["late", "expired", "Expired"],
      ["old", "pending", null],
    ]);
  });

  it("labels a link-only invite instead of showing a blank name", () => {
    const [only] = buildMemberRows([], [invite({ id: "i1", email: "" })], "u1");
    expect(only.name).toBe("Anyone with the link");
    expect(only.email).toBe("");
  });
});

describe("canManageRow", () => {
  const owner = { canManageMembers: true, canManageOwners: true };
  const admin = { canManageMembers: true, canManageOwners: false };
  const editor = { canManageMembers: false, canManageOwners: false };

  it("lets an admin manage everyone below the owner tier", () => {
    expect(canManageRow(row({ role: "admin" }), admin)).toBe(true);
    expect(canManageRow(row({ role: "owner" }), admin)).toBe(false);
  });

  it("lets an owner manage owners too", () => {
    expect(canManageRow(row({ role: "owner" }), owner)).toBe(true);
  });

  it("never lets anyone manage their own row", () => {
    expect(canManageRow(row({ isSelf: true }), owner)).toBe(false);
  });

  it("gives a viewer/editor no row actions at all", () => {
    expect(canManageRow(row(), editor)).toBe(false);
  });
});

describe("assignableRoleChoices", () => {
  const choice = (key: string | null, capabilities: readonly string[], organizationLevel = true) => ({
    id: `role-${key ?? "custom"}`,
    name: key ?? "Custom",
    key,
    tier: "viewer" as const,
    capabilities,
    organizationLevel,
    assistantLevel: true,
    memberDefault: false,
    assistantDefault: false,
  });
  const roles = [
    choice("owner", []),
    choice("admin", builtinRoleDefaults("admin")),
    choice("viewer", builtinRoleDefaults("viewer")),
    choice(null, ["inbox:view"], false),
  ];

  it("withholds Owner, and any Role above the caller's Capabilities, from a non-Owner", () => {
    const offered = assignableRoleChoices(roles, { canManageOwners: false, capabilities: builtinRoleDefaults("editor") });
    expect(offered.map((role) => role.key)).toEqual(["viewer"]);
  });

  it("offers an Owner everything held Organization-wide", () => {
    const offered = assignableRoleChoices(roles, { canManageOwners: true, capabilities: [] });
    expect(offered.map((role) => role.key)).toEqual(["owner", "admin", "viewer"]);
  });
});
