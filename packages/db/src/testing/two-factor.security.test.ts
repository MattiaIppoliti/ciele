import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * The sign-in gate (`20261229120000_two_factor_sessions`), asked the way
 * PostgREST asks: one transaction that takes the token's role, sets its claims,
 * runs the pre-request function and only then the statement.
 *
 * pglite has no PostgREST, so what this cannot show is that the setting on the
 * `authenticator` role is read. The self-host stack is where that is checked.
 */

const FILE = "20261229120000_two_factor_sessions.sql";
const MIGRATION = fileURLToPath(new URL(`../../../../supabase/migrations/${FILE}`, import.meta.url));

const GRANT_LIKE_SUPABASE = `
  grant usage on schema public, auth, storage to anon, authenticated, service_role;
  grant select, insert, update, delete on all tables in schema public to anon, authenticated, service_role;
  grant select, insert, update, delete on storage.objects to authenticated;
`;

interface Token {
  user: string;
  session: string | null;
  aal?: "aal1" | "aal2";
}

let pg: PGlite;

async function asRole<Row>(role: string, token: Token | null, sql: string, params: unknown[] = [], gate = true) {
  return pg.transaction(async (tx) => {
    const claims = token
      ? { sub: token.user, role, aal: token.aal ?? "aal1", ...(token.session ? { session_id: token.session } : {}) }
      : { role };
    await tx.query(
      `select set_config('request.jwt.claims', $1, true), set_config('request.jwt.claim.sub', $2, true),
              set_config('request.jwt.claim.role', $3, true)`,
      [JSON.stringify(claims), token?.user ?? "", role]
    );
    await tx.exec(`set local role ${role}`);
    if (gate) await tx.query("select private.check_session()");
    return (await tx.query<Row>(sql, params)).rows;
  });
}

const asMember = <Row>(token: Token, sql: string, params?: unknown[]) => asRole<Row>("authenticated", token, sql, params);

/** The block a request meets, read back the way the app does; null when it passes. */
async function blockOf(token: Token): Promise<string | null> {
  try {
    await asMember(token, "select 1");
    return null;
  } catch (error) {
    const raised = error as { code?: string; message: string; detail?: string };
    expect(raised.code).toBe("PGRST");
    expect(JSON.parse(raised.detail ?? "{}").status).toBe(403);
    return JSON.parse(raised.message).code as string;
  }
}

async function person(): Promise<{ user: string; session: string }> {
  const user = randomUUID();
  await pg.query(`insert into auth.users (id, email) values ($1, $2)`, [user, `${user}@two-factor.edu`]);
  return { user, session: await openSession(user) };
}

async function openSession(user: string, userAgent = "test"): Promise<string> {
  const { rows } = await pg.query<{ id: string }>(
    `insert into auth.sessions (user_id, user_agent) values ($1, $2) returning id`,
    [user, userAgent]
  );
  return rows[0]!.id;
}

async function addApp(user: string, status = "verified"): Promise<void> {
  await pg.query(`insert into auth.mfa_factors (user_id, friendly_name, status) values ($1, 'Phone', $2)`, [user, status]);
}

async function organization(options: { requires: boolean; member?: string }): Promise<string> {
  const { rows } = await pg.query<{ id: string }>(
    `insert into public.organizations (name, require_two_factor) values ($1, $2) returning id`,
    [`Org ${randomUUID().slice(0, 8)}`, options.requires]
  );
  const id = rows[0]!.id;
  if (options.member) {
    await pg.query(
      `insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'viewer')`,
      [id, options.member]
    );
  }
  return id;
}

const count = async (sql: string, params: unknown[]) =>
  Number((await pg.query<{ n: number }>(`select count(*)::int as n from ${sql}`, params)).rows[0]!.n);
const codesOf = (user: string) => count("private.two_factor_recovery_codes where user_id = $1", [user]);
const appsOf = (user: string) => count("auth.mfa_factors where user_id = $1", [user]);
const sessionsOf = (user: string) => count("auth.sessions where user_id = $1", [user]);

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.exec(GRANT_LIKE_SUPABASE);
}, 120_000);

beforeEach(async () => {
  await pg.exec("update public.organizations set require_two_factor = false where require_two_factor");
});

afterAll(async () => {
  await pg?.close();
});

describe("who the gate lets through", () => {
  it("changes nothing for a person with no authenticator app", async () => {
    const me = await person();
    await organization({ requires: false, member: me.user });
    expect(await blockOf(me)).toBeNull();
  });

  it("asks a person with an app for the code, and passes them after it", async () => {
    const me = await person();
    await addApp(me.user);
    expect(await blockOf(me)).toBe("two_factor");
    expect(await blockOf({ ...me, aal: "aal2" })).toBeNull();
  });

  it("does not count an app that was never confirmed", async () => {
    const me = await person();
    await addApp(me.user, "unverified");
    expect(await blockOf(me)).toBeNull();
  });

  it("asks for set up only where the person's own Organization requires it", async () => {
    const me = await person();
    await organization({ requires: true });
    expect(await blockOf(me)).toBeNull();
    // One of several is enough: the rule is per person.
    await organization({ requires: false, member: me.user });
    await organization({ requires: true, member: me.user });
    expect(await blockOf(me)).toBe("two_factor_setup");
    await addApp(me.user);
    expect(await blockOf(me)).toBe("two_factor");
    expect(await blockOf({ ...me, aal: "aal2" })).toBeNull();
  });

  it("covers a platform superuser as soon as any Organization requires it", async () => {
    const me = await person();
    await pg.query(`insert into private.platform_superusers (user_id) values ($1)`, [me.user]);
    expect(await blockOf(me)).toBeNull();
    await organization({ requires: true });
    expect(await blockOf(me)).toBe("two_factor_setup");
  });

  it("refuses a session that ended, one that is missing, and one of somebody else", async () => {
    const me = await person();
    const other = await person();
    expect(await blockOf({ ...me, session: null })).toBe("session_ended");
    expect(await blockOf({ ...me, session: other.session })).toBe("session_ended");
    await pg.query(`delete from auth.sessions where id = $1`, [me.session]);
    expect(await blockOf(me)).toBe("session_ended");
    expect(await blockOf({ ...me, aal: "aal2" })).toBe("session_ended");
  });

  it("never stops a Visitor or the service role", async () => {
    await organization({ requires: true });
    await expect(asRole("anon", null, "select 1")).resolves.toHaveLength(1);
    await expect(asRole("service_role", null, "select 1")).resolves.toHaveLength(1);
  });

  it("refuses Storage, which does not pass through PostgREST, with the policy", async () => {
    const me = await person();
    await pg.exec(`create policy "test read all" on storage.objects for select to authenticated using (true)`);
    try {
      await pg.query(`insert into storage.objects (name) values ('two-factor/file')`);
      const read = (token: Token) =>
        asRole("authenticated", token, `select 1 from storage.objects where name = 'two-factor/file'`, [], false);
      expect(await read(me)).toHaveLength(1);
      await addApp(me.user);
      expect(await read(me)).toHaveLength(0);
      expect(await read({ ...me, aal: "aal2" })).toHaveLength(1);
      expect(await read({ ...me, aal: "aal2", session: randomUUID() })).toHaveLength(0);
    } finally {
      await pg.exec(`drop policy "test read all" on storage.objects`);
    }
  });
});

describe("my_security and end_my_session", () => {
  type Security = {
    sessions: { id: string; current: boolean; userAgent: string }[];
    apps: { name: string }[];
    codesLeft: number;
    requiredBy: string[];
  };
  const mySecurity = async (token: Token) =>
    (await asMember<{ s: Security }>(token, "select public.my_security() as s"))[0]!.s;

  it("lists only the caller's own sessions and marks this one", async () => {
    const me = await person();
    const other = await person();
    const phone = await openSession(me.user, "phone");
    const mine = await mySecurity(me);
    expect(mine.sessions.map((s) => s.id).sort()).toEqual([me.session, phone].sort());
    expect(mine.sessions.filter((s) => s.current).map((s) => s.id)).toEqual([me.session]);
    expect(mine).toMatchObject({ apps: [], codesLeft: 0, requiredBy: [] });
    expect(JSON.stringify(mine)).not.toContain(other.session);
  });

  it("refuses to answer when the gate did not run", async () => {
    const me = await person();
    await expect(asRole("authenticated", me, "select public.my_security()", [], false)).rejects.toThrow(
      "The session gate is not active"
    );
  });

  it("ends one of the caller's own sessions and nobody else's", async () => {
    const me = await person();
    const other = await person();
    const phone = await openSession(me.user);
    const end = async (id: string) =>
      (await asMember<{ ended: boolean }>(me, "select public.end_my_session($1) as ended", [id]))[0]!.ended;
    expect(await end(other.session)).toBe(false);
    expect(await sessionsOf(other.user)).toBe(1);
    expect(await end(phone)).toBe(true);
    expect(await blockOf({ ...me, session: phone })).toBe("session_ended");
    expect(await blockOf(me)).toBeNull();
  });
});

describe("recovery codes", () => {
  const redeem = async (user: string, hash: string, session: string) =>
    (
      await asRole<{ ok: boolean }>("service_role", null, "select public.use_recovery_code($1, $2, $3) as ok", [
        user,
        hash,
        session,
      ])
    )[0]!.ok;
  const store = (user: string, hashes: string[]) =>
    asRole("service_role", null, "select public.replace_recovery_codes($1, $2)", [user, hashes]);

  it("works once, removes the lost apps and signs out every other device", async () => {
    const me = await person();
    const phone = await openSession(me.user);
    await addApp(me.user);
    await store(me.user, ["a", "b", "c"]);

    expect(await redeem(me.user, "wrong", me.session)).toBe(false);
    expect([await codesOf(me.user), await appsOf(me.user)]).toEqual([3, 1]);
    expect(await blockOf(me)).toBe("two_factor");

    expect(await redeem(me.user, "a", me.session)).toBe(true);
    expect([await codesOf(me.user), await appsOf(me.user)]).toEqual([0, 0]);
    expect(await blockOf(me)).toBeNull();
    expect(await blockOf({ ...me, session: phone })).toBe("session_ended");
    expect(await redeem(me.user, "a", me.session)).toBe(false);
  });

  it("gives one winner when the same code is sent twice at once", async () => {
    const me = await person();
    await addApp(me.user);
    await store(me.user, ["a", "b"]);
    const answers = await Promise.all([redeem(me.user, "a", me.session), redeem(me.user, "a", me.session)]);
    expect(answers.sort()).toEqual([false, true]);
  });

  it("does not take another person's code, and new codes replace the old", async () => {
    const me = await person();
    const other = await person();
    await store(me.user, ["a"]);
    expect(await redeem(other.user, "a", other.session)).toBe(false);
    await store(me.user, ["x", "y"]);
    expect(await redeem(me.user, "a", me.session)).toBe(false);
    expect(await codesOf(me.user)).toBe(2);
  });

  it("clears and ends one person only", async () => {
    const me = await person();
    const other = await person();
    await Promise.all([me, other].map((one) => addApp(one.user)));
    await asRole("service_role", null, "select public.clear_two_factor($1)", [me.user]);
    await asRole("service_role", null, "select public.end_user_sessions($1)", [me.user]);
    expect([await appsOf(me.user), await sessionsOf(me.user)]).toEqual([0, 0]);
    expect([await appsOf(other.user), await sessionsOf(other.user)]).toEqual([1, 1]);
  });
});

describe("an Organization's half", () => {
  const reset = async (org: string, user: string) =>
    (
      await asRole<{ r: string }>("service_role", null, "select public.reset_member_two_factor($1, $2) as r", [org, user])
    )[0]!.r;

  it("names who uses it, and counts nobody whose app was never confirmed", async () => {
    const [on, halfway, off] = [await person(), await person(), await person()];
    await addApp(on.user);
    await addApp(on.user);
    await addApp(halfway.user, "unverified");
    const ask = async (users: string[]) =>
      (await asRole<{ u: string[] }>("service_role", null, "select public.two_factor_users($1) as u", [users]))[0]!.u;
    expect(await ask([on.user, halfway.user, off.user])).toEqual([on.user]);
    expect(await ask([])).toEqual([]);
  });

  it("resets a Member: apps, codes and sessions go together", async () => {
    const me = await person();
    const org = await organization({ requires: false, member: me.user });
    await addApp(me.user);
    await pg.query("select public.replace_recovery_codes($1, $2)", [me.user, ["a"]]);
    expect(await reset(org, me.user)).toBe("reset");
    expect([await appsOf(me.user), await codesOf(me.user), await sessionsOf(me.user)]).toEqual([0, 0, 0]);
    // An open tab stops too, at either level.
    expect(await blockOf({ ...me, aal: "aal2" })).toBe("session_ended");
    expect(await reset(org, me.user)).toBe("off");
  });

  it("leaves a Member without an app signed in", async () => {
    const me = await person();
    const org = await organization({ requires: false, member: me.user });
    expect(await reset(org, me.user)).toBe("off");
    expect(await blockOf(me)).toBeNull();
  });

  it("does not weaken an account that opens anything else", async () => {
    const both = await person();
    const org = await organization({ requires: false, member: both.user });
    await organization({ requires: false, member: both.user });
    const superuser = await person();
    await pg.query(`insert into private.platform_superusers (user_id) values ($1)`, [superuser.user]);
    const theirs = await organization({ requires: false, member: superuser.user });
    for (const [where, who] of [[org, both], [theirs, superuser]] as const) {
      await addApp(who.user);
      expect(await reset(where, who.user)).toBe("elsewhere");
      expect([await appsOf(who.user), await sessionsOf(who.user)]).toEqual([1, 1]);
    }
  });

  it("does not reach a person of another Organization", async () => {
    const other = await person();
    await organization({ requires: false, member: other.user });
    await addApp(other.user);
    const mine = await organization({ requires: false });
    await expect(reset(mine, other.user)).rejects.toThrow("Not a Member of this Organization");
    expect([await appsOf(other.user), await sessionsOf(other.user)]).toEqual([1, 1]);
  });
});

describe("what a Member's own token may call", () => {
  const user = randomUUID();
  it.each([
    ["public.two_factor_required_by($1)", [user]],
    ["public.replace_recovery_codes($1, $2)", [user, ["a"]]],
    ["public.use_recovery_code($1, 'a', $1)", [user]],
    ["public.clear_two_factor($1)", [user]],
    ["public.end_user_sessions($1)", [user]],
    ["public.two_factor_users(array[$1]::uuid[])", [user]],
    ["public.reset_member_two_factor($1, $1)", [user]],
    ["private.two_factor_required_by($1)", [user]],
  ])("not %s", async (call, params) => {
    const me = await person();
    await expect(asMember(me, `select ${call}`, params)).rejects.toThrow(/permission denied/);
    await expect(asRole("anon", null, `select ${call}`, params)).rejects.toThrow(/permission denied/);
  });

  it("not the codes themselves, nor the sign-in tables", async () => {
    const me = await person();
    for (const table of ["private.two_factor_recovery_codes", "auth.sessions", "auth.mfa_factors"]) {
      await expect(asMember(me, `select * from ${table}`)).rejects.toThrow(/permission denied/);
    }
    await expect(asRole("anon", null, "select public.my_security()")).rejects.toThrow(/permission denied/);
    await expect(asRole("anon", null, "select public.end_my_session($1)", [me.session])).rejects.toThrow(
      /permission denied/
    );
  });
});

describe("the migration away from the supabase/postgres image", () => {
  it("records the PostgREST setting as a superuser and completes without that right", async () => {
    const bare = await createSchemaLoadedPglite({ stopBefore: FILE });
    try {
      const sql = readFileSync(MIGRATION, "utf8");
      await bare.exec(`create role authenticator login noinherit`);
      await bare.exec(sql);
      const { rows } = await bare.query<{ setconfig: string[] }>(
        `select s.setconfig from pg_db_role_setting s join pg_roles r on r.oid = s.setrole where r.rolname = 'authenticator'`
      );
      expect(rows[0]!.setconfig).toContain("pgrst.db_pre_request=private.check_session");

      // The last block alone, as an admin who is no superuser.
      await bare.exec(`alter role authenticator reset all; create role provider_admin login nosuperuser createrole`);
      await bare.exec(`grant authenticator to provider_admin with admin option`);
      await bare.exec(`set role provider_admin`);
      await bare.exec(sql.slice(sql.lastIndexOf("do $$")));
      await bare.exec(`reset role`);
      const after = await bare.query(
        `select 1 from pg_db_role_setting s join pg_roles r on r.oid = s.setrole where r.rolname = 'authenticator'`
      );
      expect(after.rows).toHaveLength(0);
    } finally {
      await bare.close();
    }
  }, 120_000);
});
