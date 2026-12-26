import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { actingAs, queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Who may accept, read and renew an invitation
 * (`20261226140050_invite_expiry_and_email_binding`):
 *
 * - an invitation expires 7 days after it was sent, and an expired one is
 *   accepted by nobody;
 * - an invitation that names an address is accepted only by the account whose
 *   email is that address, an Admin Role included;
 * - sending it again renews it, for whoever could have created it and nobody
 *   else, and that is the only way its expiry moves;
 * - the holder of a link reads what the link says, and no id of anything.
 *
 * The contract suite connects as a superuser and never reaches a grant or a
 * policy, so every case here asks as `authenticated` (or `anon`) with the
 * caller's id in the JWT claim, the way PostgREST reaches these functions.
 */

const MIGRATION = "20261226140050_invite_expiry_and_email_binding.sql";

const GRANT_LIKE_SUPABASE = `
  grant usage on schema public to anon, authenticated;
  grant usage on schema private to anon, authenticated;
  grant select, insert, update, delete
    on all tables in schema public to anon, authenticated;
`;

const WEEK_MS = 7 * 24 * 60 * 60 * 1000;

let pg: PGlite;
let orgA: string;
let orgB: string;
const users = {
  owner: "",
  admin: "",
  editor: "",
  viewer: "",
  adminB: "",
  invited: "",
  stranger: "",
};

async function signUp(email: string): Promise<string> {
  const id = randomUUID();
  await pg.query(
    `insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`,
    [id, email]
  );
  return id;
}

async function seedMember(email: string, org: string, role: string): Promise<string> {
  const id = await signUp(email);
  await pg.query(
    `insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`,
    [org, id, role]
  );
  return id;
}

/** Inserts an invitation as the superuser; `expired` puts its expiry in the past. */
async function seedInvite(opts: {
  org?: string;
  email?: string;
  role?: string;
  expired?: boolean;
}): Promise<{ id: string; token: string }> {
  const token = `tok-${randomUUID()}`;
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.organization_invites (organization_id, email, role, token)
     values ($1, $2, $3, $4) returning id`,
    [opts.org ?? orgA, opts.email ?? "", opts.role ?? "viewer", token]
  );
  const id = rows[0]!.id;
  if (opts.expired) {
    await pg.query(
      `update public.organization_invites set expires_at = now() - interval '1 minute' where id = $1`,
      [id]
    );
  }
  return { id, token };
}

const accept = (userId: string, token: string) =>
  queryAs<{ org: string }>(pg, userId, `select public.accept_invite($1) as org`, [token]);

const renew = async (userId: string, inviteId: string) =>
  (await queryAs<{ renewed: string | null }>(pg, userId, `select public.renew_invite($1) as renewed`, [inviteId]))
    .rows[0]!.renewed;

async function membership(userId: string, org = orgA): Promise<string | null> {
  const { rows } = await pg.query<{ role: string }>(
    `select role::text from public.organization_members where organization_id = $1 and user_id = $2`,
    [org, userId]
  );
  return rows[0]?.role ?? null;
}

async function inviteRow(id: string) {
  const { rows } = await pg.query<{ expires_at: string; accepted_at: string | null; token: string; role: string; email: string }>(
    `select expires_at, accepted_at, token, role::text, email from public.organization_invites where id = $1`,
    [id]
  );
  return rows[0]!;
}

async function asAnon<T>(work: () => Promise<T>): Promise<T> {
  await pg.query(`select set_config('request.jwt.claim.sub', '', false)`);
  await pg.exec("set role anon");
  try {
    return await work();
  } finally {
    await pg.exec("reset role");
  }
}

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  orgA = randomUUID();
  orgB = randomUUID();
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Invite U'), ($2, 'Other U')`, [
    orgA,
    orgB,
  ]);
  users.owner = await seedMember("owner@invite-test.edu", orgA, "owner");
  users.admin = await seedMember("admin@invite-test.edu", orgA, "admin");
  users.editor = await seedMember("editor@invite-test.edu", orgA, "editor");
  users.viewer = await seedMember("viewer@invite-test.edu", orgA, "viewer");
  users.adminB = await seedMember("admin@other-test.edu", orgB, "admin");
  users.invited = await signUp("Ada.Invited@invite-test.edu");
  users.stranger = await signUp("stranger@invite-test.edu");
  await pg.exec(GRANT_LIKE_SUPABASE);
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

describe("an invitation's window", () => {
  it("gives a new invitation 7 days when the insert names no expiry", async () => {
    const before = Date.now();
    const { id } = await seedInvite({ email: "window@invite-test.edu" });
    const expires = new Date((await inviteRow(id)).expires_at).getTime();
    expect(expires).toBeGreaterThanOrEqual(before + WEEK_MS - 60_000);
    expect(expires).toBeLessThanOrEqual(Date.now() + WEEK_MS + 60_000);
  });

  it("refuses an expired invitation, to the invited account as to anyone", async () => {
    const invite = await seedInvite({ email: "ada.invited@invite-test.edu", role: "admin", expired: true });
    await expect(accept(users.invited, invite.token)).rejects.toThrow(/has expired/);
    await expect(accept(users.stranger, invite.token)).rejects.toThrow(/has expired/);
    expect(await membership(users.invited)).toBeNull();
    expect((await inviteRow(invite.id)).accepted_at).toBeNull();
  });

  it("refuses an expired link that names no address", async () => {
    const link = await seedInvite({ expired: true });
    await expect(accept(users.stranger, link.token)).rejects.toThrow(/has expired/);
    expect(await membership(users.stranger)).toBeNull();
  });
});

describe("the invited address", () => {
  it("refuses an account with another email, for an Admin Role too, and leaves the invitation pending", async () => {
    const invite = await seedInvite({ email: "ada.invited@invite-test.edu", role: "admin" });
    await expect(accept(users.stranger, invite.token)).rejects.toThrow(/another email address/);
    // A Member of the Organization holding the link is not the invited person either.
    await expect(accept(users.viewer, invite.token)).rejects.toThrow(/another email address/);
    expect(await membership(users.stranger)).toBeNull();
    expect(await membership(users.viewer)).toBe("viewer");
    expect((await inviteRow(invite.id)).accepted_at).toBeNull();

    // The invited account takes it, whatever the case either address was typed in.
    const { rows } = await accept(users.invited, invite.token);
    expect(rows[0]!.org).toBe(orgA);
    expect(await membership(users.invited)).toBe("admin");
    expect((await inviteRow(invite.id)).accepted_at).not.toBeNull();
  });

  it("is used once", async () => {
    const invite = await seedInvite({ email: "stranger@invite-test.edu" });
    await accept(users.stranger, invite.token);
    await expect(accept(users.stranger, invite.token)).rejects.toThrow(/not valid or was already used/);
    await pg.query(`delete from public.organization_members where organization_id = $1 and user_id = $2`, [
      orgA,
      users.stranger,
    ]);
  });

  it("lets any signed-in account take a link that names no address", async () => {
    const link = await seedInvite({ role: "viewer" });
    await accept(users.stranger, link.token);
    expect(await membership(users.stranger)).toBe("viewer");
    await pg.query(`delete from public.organization_members where organization_id = $1 and user_id = $2`, [
      orgA,
      users.stranger,
    ]);
  });

  it("refuses a caller with no session", async () => {
    const link = await seedInvite({});
    await expect(asAnon(() => pg.query(`select public.accept_invite($1)`, [link.token]))).rejects.toThrow(
      /permission denied/
    );
  });
});

describe("sending an invitation again", () => {
  it("renews an expired invitation for an Admin and an Owner, keeping its link, Role and address", async () => {
    for (const who of ["admin", "owner"] as const) {
      const invite = await seedInvite({ email: "renew@invite-test.edu", role: "editor", expired: true });
      const before = await inviteRow(invite.id);
      const renewed = await renew(users[who], invite.id);
      expect(renewed).not.toBeNull();
      const after = await inviteRow(invite.id);
      expect(new Date(after.expires_at).getTime()).toBeGreaterThan(Date.now() + WEEK_MS - 60_000);
      expect({ token: after.token, role: after.role, email: after.email }).toEqual({
        token: before.token,
        role: before.role,
        email: before.email,
      });
    }
  });

  it("makes an expired invitation acceptable again, by the invited account only", async () => {
    const invite = await seedInvite({ email: "stranger@invite-test.edu", expired: true });
    await expect(accept(users.stranger, invite.token)).rejects.toThrow(/has expired/);
    await renew(users.admin, invite.id);
    await expect(accept(users.invited, invite.token)).rejects.toThrow(/another email address/);
    await accept(users.stranger, invite.token);
    expect(await membership(users.stranger)).toBe("viewer");
    await pg.query(`delete from public.organization_members where organization_id = $1 and user_id = $2`, [
      orgA,
      users.stranger,
    ]);
  });

  it("refuses an Editor, a Viewer, a stranger and another Organization's Admin", async () => {
    const invite = await seedInvite({ email: "kept@invite-test.edu", expired: true });
    const before = (await inviteRow(invite.id)).expires_at;
    for (const who of ["editor", "viewer", "stranger", "adminB"] as const) {
      expect(await renew(users[who], invite.id)).toBeNull();
    }
    expect((await inviteRow(invite.id)).expires_at).toEqual(before);
  });

  it("refuses an Admin an Owner invitation: nobody renews a Role they could not hand on", async () => {
    const invite = await seedInvite({ email: "boss@invite-test.edu", role: "owner", expired: true });
    expect(await renew(users.admin, invite.id)).toBeNull();
    expect(await renew(users.owner, invite.id)).not.toBeNull();
  });

  it("never brings an accepted invitation back", async () => {
    const invite = await seedInvite({ email: "stranger@invite-test.edu" });
    await accept(users.stranger, invite.token);
    expect(await renew(users.owner, invite.id)).toBeNull();
    await pg.query(`delete from public.organization_members where organization_id = $1 and user_id = $2`, [
      orgA,
      users.stranger,
    ]);
  });

  it("is the only way the expiry moves: a Member's own update reaches no row", async () => {
    const invite = await seedInvite({ email: "fixed@invite-test.edu", expired: true });
    for (const who of ["owner", "admin"] as const) {
      const { rows } = await actingAs(pg, users[who], () =>
        pg.query(
          `update public.organization_invites
             set expires_at = now() + interval '10 years', email = 'mine@invite-test.edu'
           where id = $1 returning id`,
          [invite.id]
        )
      );
      expect(rows).toHaveLength(0);
    }
    const after = await inviteRow(invite.id);
    expect(after.email).toBe("fixed@invite-test.edu");
    expect(new Date(after.expires_at).getTime()).toBeLessThan(Date.now());
  });

  it("refuses a caller with no session", async () => {
    const invite = await seedInvite({ expired: true });
    await expect(asAnon(() => pg.query(`select public.renew_invite($1)`, [invite.id]))).rejects.toThrow(
      /permission denied/
    );
  });
});

describe("reading an invitation by its link", () => {
  it("tells a signed-out holder what the link says and no id of anything", async () => {
    const invite = await seedInvite({ email: "preview@invite-test.edu", role: "editor" });
    const { rows } = await asAnon(() =>
      pg.query<{ preview: Record<string, unknown> }>(`select public.invite_preview($1) as preview`, [invite.token])
    );
    const preview = rows[0]!.preview;
    expect(Object.keys(preview).sort()).toEqual(["email", "expired", "expires_at", "organization_name", "role_name"]);
    expect(preview).toMatchObject({
      organization_name: "Invite U",
      email: "preview@invite-test.edu",
      role_name: "Editor",
      expired: false,
    });
    expect(JSON.stringify(preview)).not.toContain(orgA);
    expect(JSON.stringify(preview)).not.toContain(invite.id);
  });

  it("says when the invitation has expired", async () => {
    const invite = await seedInvite({ email: "late@invite-test.edu", expired: true });
    const { rows } = await asAnon(() =>
      pg.query<{ preview: { expired: boolean } }>(`select public.invite_preview($1) as preview`, [invite.token])
    );
    expect(rows[0]!.preview.expired).toBe(true);
  });

  it("answers null for an unknown token and for a used one alike", async () => {
    const used = await seedInvite({});
    await accept(users.stranger, used.token);
    await pg.query(`delete from public.organization_members where organization_id = $1 and user_id = $2`, [
      orgA,
      users.stranger,
    ]);
    for (const token of ["no-such-token", used.token]) {
      const { rows } = await asAnon(() =>
        pg.query<{ preview: unknown }>(`select public.invite_preview($1) as preview`, [token])
      );
      expect(rows[0]!.preview).toBeNull();
    }
  });

  it("does not open the table: a signed-out caller, an Editor and a stranger still read no invitation row", async () => {
    await seedInvite({ email: "hidden@invite-test.edu" });
    // With the table grant Supabase gives anon, the read policy itself refuses:
    // its helper is not executable without a session.
    await expect(asAnon(() => pg.query(`select token from public.organization_invites`))).rejects.toThrow(
      /permission denied/
    );
    for (const who of ["editor", "stranger", "adminB"] as const) {
      const { rows } = await queryAs(pg, users[who], `select token from public.organization_invites where organization_id = $1`, [orgA]);
      expect(rows).toHaveLength(0);
    }
  });
});

describe("invitations that were pending before the rule", () => {
  let legacy: PGlite;

  afterAll(async () => {
    await legacy?.close();
  });

  it("get 7 days from the migration, however old they are, and stay acceptable", async () => {
    legacy = await createSchemaLoadedPglite({ stopBefore: MIGRATION });
    const org = randomUUID();
    await legacy.query(`insert into public.organizations (id, name) values ($1, 'Legacy U')`, [org]);
    const accepter = randomUUID();
    await legacy.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'old@legacy-test.edu', '{}')`, [
      accepter,
    ]);
    await legacy.query(
      `insert into public.organization_invites (organization_id, email, role, token, created_at, accepted_at, accepted_by)
       values ($1, 'old@legacy-test.edu', 'viewer', 'tok-old-pending', now() - interval '400 days', null, null),
              ($1, '', 'viewer', 'tok-old-used', now() - interval '400 days', now() - interval '399 days', $2)`,
      [org, accepter]
    );

    const before = Date.now();
    await legacy.exec(
      readFileSync(fileURLToPath(new URL(`../../../../supabase/migrations/${MIGRATION}`, import.meta.url)), "utf8")
    );

    const { rows } = await legacy.query<{ token: string; expires_at: string }>(
      `select token, expires_at from public.organization_invites where organization_id = $1 order by token`,
      [org]
    );
    const pending = new Date(rows.find((row) => row.token === "tok-old-pending")!.expires_at).getTime();
    expect(pending).toBeGreaterThanOrEqual(before + WEEK_MS - 60_000);
    expect(pending).toBeLessThanOrEqual(Date.now() + WEEK_MS + 60_000);
    // History only needs a value; it is never read as "still open".
    expect(rows.find((row) => row.token === "tok-old-used")!.expires_at).toBeTruthy();

    await legacy.query(`select set_config('request.jwt.claim.sub', $1, false)`, [accepter]);
    const accepted = await legacy.query<{ org: string }>(`select public.accept_invite('tok-old-pending') as org`);
    expect(accepted.rows[0]!.org).toBe(org);
  }, 120_000);
});
