import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Email as Conversations (20261228170000_inbound_email.sql), asked as
 * `authenticated`. Unlike the other suites this one keeps the migration's own
 * grants, because those are what stop a Member from writing.
 */

const ORG = randomUUID();
const OTHER_ORG = randomUUID();
const OWNER = randomUUID();
const EDITOR = randomUUID();
const LIMITED = randomUUID();
const DATA_VIEWER = randomUUID();
const OUTSIDER = randomUUID();

let pg: PGlite;
const count = async (user: string, table: string) =>
  (await queryAs(pg, user, `select id from public.${table}`)).rows.length;

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.exec(`
    grant usage on schema public to authenticated;
    grant usage on schema private to authenticated;
    grant select on public.conversations, public.assistants, public.organization_members, public.org_roles, public.teammates to authenticated;
  `);
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Mail Org'), ($2, 'Other Org')`, [ORG, OTHER_ORG]);
  for (const [id, org, role] of [
    [OWNER, ORG, "owner"],
    [EDITOR, ORG, "editor"],
    [LIMITED, ORG, "editor"],
    [DATA_VIEWER, ORG, "viewer"],
    [OUTSIDER, OTHER_ORG, "owner"],
  ] as const) {
    await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${id}@mail-test.example`]);
    await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [org, id, role]);
  }
  await pg.query(
    `update public.organization_members set role_id = (select id from public.org_roles where organization_id = $1 and key = 'data_viewer') where user_id = $2`,
    [ORG, DATA_VIEWER]
  );
  await pg.query(`update public.organization_members set assistant_scope = 'selected' where user_id = $1`, [LIMITED]);
  await pg.query(`insert into public.assistants (id, title, organization_id) values ('mail-a', 'A', $1), ('mail-b', 'B', $2)`, [ORG, OTHER_ORG]);
  await pg.query(
    `insert into public.email_addresses (id, organization_id, assistant_id, local_part) values ('addr-a', $1, 'mail-a', 'acme-aaaaaa'), ('addr-b', $2, 'mail-b', 'other-bbbbbb')`,
    [ORG, OTHER_ORG]
  );
  await pg.query(
    `insert into public.conversations (id, assistant_id, subject_type, subject_id, metadata) values
      ('mail-conv', 'mail-a', 'visitor', 's', '{"origin":"email"}'), ('chat-conv', 'mail-a', 'visitor', 's2', '{}')`
  );
  await pg.query(
    `insert into public.email_threads (id, organization_id, address_id, reply_token, correspondent) values ('mail-conv', $1, 'addr-a', 'tok', 'ada@example.com')`,
    [ORG]
  );
  await pg.query(`insert into public.messages (id, conversation_id, role, content) values ('mail-msg', 'mail-conv', 'user', '[]'), ('chat-msg', 'chat-conv', 'user', '[]')`);
  await pg.query(
    `insert into public.email_messages (id, organization_id, conversation_id, address_id, correspondent, direction, status, provider_email_id)
     values ('mail-msg', $1, 'mail-conv', 'addr-a', 'ada@example.com', 'in', 'received', 're_1')`,
    [ORG]
  );
});

afterAll(async () => {
  await pg?.close();
});

describe("reading", () => {
  it("follows inbox:view and assistants:view on the Assistant", async () => {
    expect([await count(EDITOR, "email_messages"), await count(EDITOR, "email_addresses")]).toEqual([1, 1]);
    for (const user of [LIMITED, DATA_VIEWER, OUTSIDER]) expect(await count(user, "email_messages")).toBe(0);
    expect(await count(LIMITED, "email_addresses")).toBe(0);
    expect((await queryAs<{ id: string }>(pg, OUTSIDER, `select id from public.email_addresses`)).rows).toEqual([{ id: "addr-b" }]);
  });

  it("shows nobody a reply token", async () => {
    await expect(count(EDITOR, "email_threads")).rejects.toThrow(/permission denied/);
  });
});

it("lets no Member write", async () => {
  for (const sql of [
    `insert into public.email_addresses (id, organization_id, assistant_id, local_part) values ('x', '${ORG}', 'mail-a', 'billing-1')`,
    `update public.email_addresses set local_part = 'billing-1'`,
    `update public.email_messages set status = 'sent'`,
    `delete from public.email_messages`,
    `insert into public.email_threads (id, organization_id, address_id, reply_token, correspondent) values ('chat-conv', '${ORG}', 'addr-a', 't2', 'a@b.co')`,
  ]) {
    await expect(queryAs(pg, EDITOR, sql), sql).rejects.toThrow(/permission denied/);
  }
});

it("keeps address, Conversation and message in one Organization", async () => {
  const thread = (org: string, address: string) =>
    pg.query(`insert into public.email_threads (id, organization_id, address_id, reply_token, correspondent) values ('chat-conv', $1, $2, 't3', 'a@b.co')`, [org, address]);
  await expect(thread(ORG, "addr-b")).rejects.toThrow(/different assistants/);
  await expect(thread(OTHER_ORG, "addr-b")).rejects.toThrow(/different assistants/);
  await expect(
    pg.query(
      `insert into public.email_messages (id, organization_id, conversation_id, address_id, correspondent, direction, status)
       values ('chat-msg', $1, 'mail-conv', 'addr-a', 'a@b.co', 'in', 'received')`,
      [ORG]
    )
  ).rejects.toThrow(/another conversation/);
});

it("opens an email with no status and leaves a chat to the Assistant", async () => {
  const { rows } = await pg.query(`select id, triage_status from public.conversations where assistant_id = 'mail-a' order by id`);
  expect(rows).toEqual([
    { id: "chat-conv", triage_status: null },
    { id: "mail-conv", triage_status: "open" },
  ]);
});

it("leaves email out of the dashboard's conversations", async () => {
  const { rows } = await pg.query<{ conversations: string }>(
    `select conversations from public.org_dashboard_conversations($1, now() - interval '1 day', now() + interval '1 day')`,
    [ORG]
  );
  expect(rows.map((row) => Number(row.conversations))).toEqual([1]);
});

it("goes with the Conversation", async () => {
  await pg.query(`delete from public.conversations where id = 'mail-conv'`);
  expect((await pg.query(`select id from public.email_messages`)).rows).toEqual([]);
});
