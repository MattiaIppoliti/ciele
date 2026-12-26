import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createSupabaseDb } from "../supabase";
import { queryAs } from "./acting-as";
import { createPgliteSupabaseClient } from "./postgrest-shim";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Presence (20261230140000_member_presence.sql), asked as `authenticated`.
 * A Member sees and is seen only where they can open the thing itself.
 */

const ORG = randomUUID();
const OTHER_ORG = randomUUID();
const OWNER = randomUUID();
const ADA = randomUUID();
const BO = randomUUID();
const DENIED = randomUUID();
const LIMITED = randomUUID();
const DATA_VIEWER = randomUUID();
const OUTSIDER = randomUUID();
const STAFF = randomUUID();

let pg: PGlite;
type Beat = { kind?: string; id?: string; writing?: string | null; leave?: boolean; org?: string };
const beat = async (user: string, { kind = "conversation", id = "p-conv", writing = null, leave = false, org = ORG }: Beat = {}) =>
  (
    await queryAs<{ member_id: string; writing: string | null }>(
      pg,
      user,
      `select * from public.touch_member_presence($1, $2, $3, $4, $5)`,
      [org, kind, id, writing, leave]
    )
  ).rows;
const age = (user: string, column: "seen_at" | "writing_at", seconds: number) =>
  pg.query(`update public.member_presence set ${column} = now() - make_interval(secs => $2) where member_id = $1`, [user, seconds]);
const rowsOf = async (user: string) =>
  (await pg.query(`select 1 from public.member_presence where member_id = $1`, [user])).rows.length;

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  // The harness is a superuser, so the grants the migration makes are what
  // this asks about: only the schemas are opened here.
  await pg.exec(`grant usage on schema public to authenticated; grant usage on schema private to authenticated;`);
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Presence Org'), ($2, 'Other Org')`, [ORG, OTHER_ORG]);
  for (const [id, org, role] of [
    [OWNER, ORG, "owner"],
    [ADA, ORG, "editor"],
    [BO, ORG, "viewer"],
    [DENIED, ORG, "editor"],
    [LIMITED, ORG, "editor"],
    [DATA_VIEWER, ORG, "viewer"],
    [OUTSIDER, OTHER_ORG, "owner"],
    [STAFF, null, null],
  ] as const) {
    await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${id}@presence-test.example`]);
    if (org) await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [org, id, role]);
  }
  await pg.query(`insert into private.platform_superusers (user_id) values ($1)`, [STAFF]);
  await pg.query(
    `update public.organization_members set role_id = (select id from public.org_roles where organization_id = $1 and key = 'data_viewer') where user_id = $2`,
    [ORG, DATA_VIEWER]
  );
  await pg.query(`update public.organization_members set assistant_scope = 'selected' where user_id = $1`, [LIMITED]);
  await pg.query(`insert into public.assistants (id, title, organization_id) values ('p-asst', 'A', $1)`, [ORG]);
  await pg.query(`insert into public.assistant_access (assistant_id, user_id, role) values ('p-asst', $1, 'denied')`, [DENIED]);
  await pg.query(`insert into public.conversations (id, assistant_id, subject_type, subject_id) values ('p-conv', 'p-asst', 'visitor', 'v')`);
  await pg.query(`insert into public.flows (id, assistant_id, name) values ('p-flow', 'p-asst', 'F')`);
  await pg.query(
    `insert into public.projects (id, organization_id, name, key, visibility) values ('p-open', $1, 'Open', 'OPN', 'organization'), ('p-private', $1, 'Private', 'PRV', 'private')`,
    [ORG]
  );
  await pg.query(`insert into public.project_members (id, organization_id, project_id, user_id) values ('p-seat', $1, 'p-private', $2)`, [ORG, ADA]);
  await pg.query(
    `insert into public.tasks (id, organization_id, project_id, title, seq, rank) values ('p-task', $1, 'p-private', 'T', 1, 'a0')`,
    [ORG]
  );
}, 180_000);
afterAll(async () => {
  await pg?.close();
});
beforeEach(async () => {
  await pg.exec("delete from public.member_presence; update public.profiles set presence_visible = true");
});

describe("a Conversation", () => {
  it("shows two colleagues to each other, and never the caller", async () => {
    expect(await beat(ADA)).toEqual([]);
    expect(await beat(BO, { writing: "note" })).toEqual([{ member_id: ADA, writing: null }]);
    expect(await beat(ADA)).toEqual([{ member_id: BO, writing: "note" }]);
  });

  it("refuses everyone who cannot open it, and records nothing", async () => {
    await beat(ADA);
    for (const user of [DENIED, LIMITED, DATA_VIEWER, OUTSIDER, STAFF]) {
      await expect(beat(user)).rejects.toMatchObject({ code: "42501" });
      expect(await rowsOf(user)).toBe(0);
    }
    // Another Organization's name does not help, and neither does an unknown kind.
    await expect(beat(OUTSIDER, { org: OTHER_ORG })).rejects.toMatchObject({ code: "42501" });
    await expect(beat(ADA, { kind: "teammate" })).rejects.toMatchObject({ code: "42501" });
  });

  it("refuses platform staff who are not Members, whom the helpers let in", async () => {
    const { rows } = await queryAs<{ ok: boolean }>(pg, STAFF, `select private.has_assistant_capability('p-asst', 'inbox:view') as ok`);
    expect(rows).toEqual([{ ok: true }]);
    await expect(beat(STAFF)).rejects.toMatchObject({ code: "42501" });
  });
});

it("follows flows:view, and a private Project's seats", async () => {
  expect(await beat(ADA, { kind: "flow", id: "p-flow" })).toEqual([]);
  await expect(beat(DENIED, { kind: "flow", id: "p-flow" })).rejects.toMatchObject({ code: "42501" });
  expect(await beat(DENIED, { kind: "project", id: "p-open" })).toEqual([]);
  for (const [kind, id] of [["project", "p-private"], ["task", "p-task"]] as const) {
    expect(await beat(ADA, { kind, id })).toEqual([]);
    expect(await beat(OWNER, { kind, id })).toEqual([{ member_id: ADA, writing: null }]);
    await expect(beat(DENIED, { kind, id })).rejects.toMatchObject({ code: "42501" });
  }
});

describe("the current moment", () => {
  it("forgets writing after 25 seconds and the person after 90", async () => {
    await beat(ADA, { writing: "reply" });
    await age(ADA, "writing_at", 20);
    expect(await beat(BO)).toEqual([{ member_id: ADA, writing: "reply" }]);
    // A beat with nothing to say leaves the writing of another tab alone.
    await beat(ADA);
    expect(await beat(BO)).toEqual([{ member_id: ADA, writing: "reply" }]);
    await age(ADA, "writing_at", 26);
    expect(await beat(BO)).toEqual([{ member_id: ADA, writing: null }]);
    await age(ADA, "seen_at", 91);
    expect(await beat(BO)).toEqual([]);
  });

  it("drops the caller's own row on leave, and their stale rows on the next beat", async () => {
    await beat(ADA);
    await beat(BO, { leave: true });
    expect(await rowsOf(ADA)).toBe(1);
    await beat(ADA, { leave: true });
    expect(await rowsOf(ADA)).toBe(0);
    await beat(ADA);
    await age(ADA, "seen_at", 91);
    await beat(ADA, { kind: "flow", id: "p-flow" });
    expect(await rowsOf(ADA)).toBe(1);
  });

  it("keeps no row a day later", async () => {
    await beat(ADA);
    await beat(BO);
    await age(ADA, "seen_at", 25 * 3600);
    await pg.query(`select public.sweep_runtime_ledgers()`);
    expect([await rowsOf(ADA), await rowsOf(BO)]).toEqual([0, 1]);
  });

  it("goes with the membership", async () => {
    await beat(DENIED, { kind: "project", id: "p-open" });
    await pg.query(`select set_config('request.jwt.claim.sub', '', false)`);
    await pg.query(`delete from public.organization_members where user_id = $1`, [DENIED]);
    expect(await rowsOf(DENIED)).toBe(0);
  });
});

it("hides a person at once, and answers them nobody", async () => {
  await beat(ADA);
  await beat(BO);
  await pg.query(`update public.profiles set presence_visible = false where id = $1`, [ADA]);
  expect(await beat(BO)).toEqual([]);
  expect(await beat(ADA)).toEqual([]);
  expect(await rowsOf(ADA)).toBe(0);
});

it("opens the table to nobody", async () => {
  await beat(ADA);
  for (const sql of [`select * from public.member_presence`, `delete from public.member_presence`]) {
    await expect(queryAs(pg, ADA, sql)).rejects.toThrow(/permission denied/);
  }
  await expect(queryAs(pg, ADA, `select private.can_see_presence($1, 'conversation', 'p-conv')`, [ORG])).rejects.toThrow(/permission denied/);
});

it("answers through the adapter, and saves the switch", async () => {
  const db = createSupabaseDb(createPgliteSupabaseClient(pg, { id: ADA, email: "ada@presence-test.example" }));
  await beat(BO, { writing: "note" });
  await pg.query(`select set_config('request.jwt.claim.sub', $1, false)`, [ADA]);
  const input = { organizationId: ORG, memberId: BO, kind: "conversation" as const, id: "p-conv" };
  // `memberId` is not believed: the beat is the signed-in Member's.
  expect(await db.touchMemberPresence(input)).toEqual([{ memberId: BO, writing: "note" }]);
  expect(await db.touchMemberPresence({ ...input, id: "missing" })).toBeNull();
  expect((await db.getProfile())?.presenceVisible).toBe(true);
  expect((await db.updateProfile({ presenceVisible: false })).presenceVisible).toBe(false);
});
