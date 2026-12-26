import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createSupabaseDb } from "../supabase";
import { queryAs } from "./acting-as";
import { createPgliteSupabaseClient } from "./postgrest-shim";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Who reads a response clock (20261227150000_response_targets.sql), asked as
 * `authenticated` the way PostgREST asks: whoever reads its Conversation, and
 * nobody writes one.
 */

const [ORG, OTHER_ORG] = [randomUUID(), randomUUID()];
const [OWNER, EDITOR, LIMITED, OUTSIDER] = [randomUUID(), randomUUID(), randomUUID(), randomUUID()];
let pg: PGlite;
const as = <Row = unknown>(user: string, sql: string, params: unknown[] = []) => queryAs<Row>(pg, user, sql, params);

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.exec(`
    grant usage on schema public to authenticated;
    grant usage on schema private to authenticated;
    grant select, insert, update, delete on all tables in schema public to authenticated;
  `);
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Targets Org'), ($2, 'Other Org')`, [ORG, OTHER_ORG]);
  for (const [id, org, role] of [[OWNER, ORG, "owner"], [EDITOR, ORG, "editor"], [LIMITED, ORG, "editor"], [OUTSIDER, OTHER_ORG, "owner"]] as const) {
    await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${id}@target-test.example`]);
    await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [org, id, role]);
  }
  await pg.query(`update public.organization_members set assistant_scope = 'selected' where user_id = $1`, [LIMITED]);
  await pg.query(`insert into public.assistants (id, title, organization_id) values ('rt-asst', 'A', $1)`, [ORG]);
  await pg.query(`insert into public.conversations (id, assistant_id, subject_type, subject_id) values ('rt-conv', 'rt-asst', 'visitor', 'v')`);
  await pg.query(`insert into public.help_desks (id, organization_id, name) values ('rt-desk', $1, 'Desk')`, [ORG]);
  await pg.query(`insert into public.business_hours (id, organization_id, name, timezone, hours) values ('rt-own', $1, 'Own', 'UTC', '{}'), ('rt-foreign', $2, 'Foreign', 'UTC', '{}')`, [ORG, OTHER_ORG]);
  await pg.query(
    `insert into public.response_targets (id, organization_id, conversation_id, help_desk_id, kind, started_at, warn_at, due_at)
     values ('rt-1', $1, 'rt-conv', 'rt-desk', 'first_reply', now(), now(), now())`,
    [ORG]
  );
}, 180_000);
afterAll(async () => {
  await pg?.close();
});

it("is read by whoever reads the Conversation", async () => {
  const seen = async (user: string) => (await as(user, `select id from public.response_targets`)).rows.length;
  expect(await seen(EDITOR)).toBe(1);
  expect(await seen(LIMITED)).toBe(0);
  expect(await seen(OUTSIDER)).toBe(0);
});

it("is written by no Member", async () => {
  await expect(
    as(EDITOR, `insert into public.response_targets (id, organization_id, conversation_id, kind, started_at, warn_at, due_at) values ('rt-2', $1, 'rt-conv', 'solve', now(), now(), now())`, [ORG])
  ).rejects.toThrow(/row-level security/);
  expect((await as(EDITOR, `update public.response_targets set due_at = now() + interval '1 day' returning id`)).rows).toEqual([]);
  expect((await as(EDITOR, `delete from public.response_targets returning id`)).rows).toEqual([]);
});

it("ends with the first operator message", async () => {
  await pg.query(`insert into public.messages (id, conversation_id, role, content) values ('rt-msg', 'rt-conv', 'operator', '[]')`);
  expect((await pg.query(`select 1 from public.response_targets where id = 'rt-1' and done_at is not null`)).rows).toHaveLength(1);
});

it("refuses the schedule of another Organization, and still lets an Organization go", async () => {
  const use = (hours: string) => as(EDITOR, `update public.help_desks set target_business_hours_id = $1 where id = 'rt-desk'`, [hours]);
  await expect(use("rt-foreign")).rejects.toThrow(/help_desks_target_hours_fk/);
  await use("rt-own");
  await pg.query(`delete from public.organizations where id = $1`, [ORG]);
  expect((await pg.query(`select id from public.response_targets`)).rows).toEqual([]);
});

it("leaves a Help Desk usable, with no target settings, one migration behind", async () => {
  const old = await createSchemaLoadedPglite({ stopBefore: "20261227150000_response_targets.sql" });
  try {
    const user = { id: randomUUID(), email: "target-lag@example.com" };
    await old.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,'{}')", [user.id, user.email]);
    await old.query("select set_config('request.jwt.claim.sub',$1,false)", [user.id]);
    const db = createSupabaseDb(createPgliteSupabaseClient(old, user));
    const organizationId = await db.createOrganization("Target lag");
    const desk = await db.createHelpDesk(organizationId, { name: "Desk" });
    expect(desk.firstReplyTargetMinutes).toBeUndefined();
    expect((await db.updateHelpDesk(desk.id, { name: "Renamed" })).name).toBe("Renamed");
  } finally {
    await old.close();
  }
}, 180_000);

it("reads as no clocks while the API does not know the table", async () => {
  // The answer PostgREST gives for a table missing from its schema cache.
  const answer = { data: null, error: { code: "PGRST205", message: "Could not find the table 'public.response_targets' in the schema cache" } };
  const query: object = new Proxy({}, {
    get: (_, key) => (key === "then" ? (done: (value: unknown) => void) => done(answer) : () => query),
  });
  const db = createSupabaseDb({ from: () => query } as never);
  expect(await db.listResponseTargets("org", { conversationIds: ["any"] })).toEqual([]);
  expect(await db.listResponseTargets("org", { lateAt: new Date().toISOString(), limit: 5 })).toEqual([]);
});
