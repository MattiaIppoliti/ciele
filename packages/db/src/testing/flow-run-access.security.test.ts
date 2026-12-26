import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Flow Runs (20261228130000_flow_runs.sql), asked as `authenticated` the way
 * PostgREST asks. Reading follows `flows:view` on the Assistant, never
 * membership, and nobody but the runtime writes.
 */

const ORG = randomUUID();
const OTHER_ORG = randomUUID();
const OWNER = randomUUID();
const EDITOR = randomUUID();
const LIMITED = randomUUID();
const NO_FLOWS = randomUUID();
const OUTSIDER = randomUUID();
const INBOX_ROLE = randomUUID();

let pg: PGlite;
const readable = async (user: string) =>
  (await queryAs<{ id: string }>(pg, user, `select id from public.http_flow_runs`)).rows.length;

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.exec(`
    grant usage on schema public to authenticated;
    grant usage on schema private to authenticated;
    grant select, insert, update, delete on all tables in schema public to authenticated;
  `);
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Runs Org'), ($2, 'Other Org')`, [ORG, OTHER_ORG]);
  for (const [id, org, role] of [
    [OWNER, ORG, "owner"],
    [EDITOR, ORG, "editor"],
    [LIMITED, ORG, "editor"],
    [NO_FLOWS, ORG, "viewer"],
    [OUTSIDER, OTHER_ORG, "owner"],
  ] as const) {
    await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${id}@runs-test.example`]);
    await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [org, id, role]);
  }
  await pg.query(
    `insert into public.org_roles (id, organization_id, name, capabilities, tier)
     values ($2, $1, 'Inbox only', array['inbox:view'], 'viewer')`,
    [ORG, INBOX_ROLE]
  );
  await pg.query(`update public.organization_members set role_id = $2 where user_id = $1`, [NO_FLOWS, INBOX_ROLE]);
  await pg.query(`update public.organization_members set assistant_scope = 'selected' where user_id = $1`, [LIMITED]);
  await pg.query(`insert into public.assistants (id, title, organization_id) values ('run-asst', 'A', $1)`, [ORG]);
  await pg.query(
    `insert into public.http_flow_runs (id, organization_id, assistant_id, flow_id, trigger) values ('run-1', $1, 'run-asst', 'f', 'message')`,
    [ORG]
  );
}, 180_000);

afterAll(async () => {
  await pg?.close();
});

it("shows runs to a Role with flows:view on that Assistant, and to nobody else", async () => {
  for (const user of [OWNER, EDITOR]) expect(await readable(user)).toBe(1);
  for (const user of [LIMITED, NO_FLOWS, OUTSIDER]) expect(await readable(user)).toBe(0);
});

it("lets no Member write, change or delete a run, or call the sweep", async () => {
  await expect(
    queryAs(pg, OWNER, `insert into public.http_flow_runs (id, organization_id, assistant_id, flow_id) values ('forged', $1, 'run-asst', 'f')`, [ORG])
  ).rejects.toThrow(/row-level security/);
  await queryAs(pg, OWNER, `update public.http_flow_runs set state = 'failed'`);
  await queryAs(pg, OWNER, `delete from public.http_flow_runs`);
  const { rows } = await pg.query<{ state: string }>(`select state from public.http_flow_runs`);
  expect(rows).toEqual([{ state: "succeeded" }]);
  await expect(queryAs(pg, OWNER, `select public.purge_expired_flow_runs(now(), 10)`)).rejects.toThrow(/permission denied/);
});
