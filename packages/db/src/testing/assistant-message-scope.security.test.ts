import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Messages, ticket submissions and Visitor memories of an Assistant the caller
 * may not open (20261231100000_assistant_scoped_reads.sql), asked as PostgREST
 * asks. A refused read or write is zero rows, so the cases count rows.
 */

const ORG = randomUUID();
const OTHER_ORG = randomUUID();
const OWNER = randomUUID();
const EDITOR = randomUUID();
const VIEWER = randomUUID();
/** Limited to the Assistant `open`. */
const LIMITED = randomUUID();
/** Every Assistant but `closed`, by a denied override. */
const DENIED = randomUUID();
/** Limited, with no Assistant at all. */
const NOWHERE = randomUUID();
const OUTSIDER = randomUUID();

let pg: PGlite;

const as = <Row = unknown>(user: string, sql: string, params: unknown[] = []) => queryAs<Row>(pg, user, sql, params);
const ids = async (user: string, table: "conversations" | "messages" | "escalation_tickets" | "memories") =>
  (await as<{ id: string }>(user, `select id from public.${table} order by id`)).rows.map((row) => row.id);
/** `queryAs` leaves its caller's claim behind; the triggers read it. */
const asSystem = async <Row = unknown>(sql: string, params: unknown[] = []) => {
  await pg.query(`select set_config('request.jwt.claim.sub', '', false)`);
  return pg.query<Row>(sql, params);
};

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.exec(`
    grant usage on schema public to authenticated;
    grant usage on schema private to authenticated;
    grant select, insert, update, delete on all tables in schema public to authenticated;
  `);
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Scoped Org'), ($2, 'Other Org')`, [ORG, OTHER_ORG]);
  for (const [id, org, role] of [
    [OWNER, ORG, "owner"],
    [EDITOR, ORG, "editor"],
    [VIEWER, ORG, "viewer"],
    [LIMITED, ORG, "editor"],
    [DENIED, ORG, "editor"],
    [NOWHERE, ORG, "editor"],
    [OUTSIDER, OTHER_ORG, "owner"],
  ] as const) {
    await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${id}@scoped-test.example`]);
    await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [org, id, role]);
  }
  await pg.query(`update public.organization_members set assistant_scope = 'selected' where user_id in ($1, $2)`, [LIMITED, NOWHERE]);
  await pg.query(`insert into public.assistants (id, title, organization_id) values ('open', 'Open', $1), ('closed', 'Closed', $1)`, [ORG]);
  await pg.query(
    `insert into public.assistant_access (assistant_id, user_id, role) values ('open', $1, 'editor'), ('closed', $2, 'denied')`,
    [LIMITED, DENIED]
  );
  await pg.query(`insert into public.teammates (id, organization_id, name, owner_id) values ('mate', $1, 'Iris', $2)`, [ORG, LIMITED]);
  await pg.query(
    `insert into public.conversations (id, assistant_id, teammate_id, subject_type, subject_id) values
      ('c-closed', 'closed', null, 'sso', 'visitor-1'),
      ('c-mate', null, 'mate', 'member', $1),
      ('c-open', 'open', null, 'sso', 'visitor-1')`,
    [LIMITED]
  );
  await pg.query(
    `insert into public.messages (id, conversation_id, role, content) values
      ('m-closed', 'c-closed', 'assistant', '[{"type":"text","text":"secret"}]'),
      ('m-mate', 'c-mate', 'user', '[]'),
      ('m-open', 'c-open', 'assistant', '[]')`
  );
  await pg.query(`insert into public.help_desks (id, organization_id, name) values ('desk', $1, 'IT')`, [ORG]);
  await pg.query(`insert into public.support_channels (id, help_desk_id, kind, name) values ('chan', 'desk', 'ticket', 'Ticket')`);
  await pg.query(
    `insert into public.escalation_tickets (id, organization_id, idempotency_key, help_desk_id, channel_id, conversation_id, provider) values
      ('t-closed', $1, 'k1', 'desk', 'chan', 'c-closed', 'salesforce'),
      ('t-gone', $1, 'k2', 'desk', 'chan', null, 'salesforce'),
      ('t-open', $1, 'k3', 'desk', 'chan', 'c-open', 'salesforce')`,
    [ORG]
  );
  await seedMemories();
});

/** One fact per Assistant, and one whose Conversation is gone. */
const seedMemories = () =>
  asSystem(
    `insert into public.memories (id, organization_id, subject_id, text, conversation_id) values
      ('f-closed', $1, 'visitor-1', 'from closed', 'c-closed'),
      ('f-gone', $1, 'visitor-1', 'from nowhere', null),
      ('f-open', $1, 'visitor-1', 'from open', 'c-open')`,
    [ORG]
  );

afterAll(async () => {
  await pg?.close();
});

describe("reading what an Assistant's Conversations hold", () => {
  it("gives everything to a Member who reaches every Assistant", async () => {
    for (const user of [OWNER, EDITOR, VIEWER]) {
      expect(await ids(user, "messages")).toEqual(["m-closed", "m-open"]);
      expect(await ids(user, "escalation_tickets")).toEqual(["t-closed", "t-gone", "t-open"]);
      expect(await ids(user, "memories")).toEqual(["f-closed", "f-gone", "f-open"]);
    }
  });

  it("gives a limited Member the Assistants they were given, and their own Teammate chat", async () => {
    expect(await ids(LIMITED, "messages")).toEqual(["m-mate", "m-open"]);
    expect(await ids(LIMITED, "escalation_tickets")).toEqual(["t-open"]);
    expect(await ids(LIMITED, "memories")).toEqual(["f-open"]);
  });

  it("keeps a denied Assistant's rows from the Member who was denied it", async () => {
    expect(await ids(DENIED, "messages")).toEqual(["m-open"]);
    expect(await ids(DENIED, "escalation_tickets")).toEqual(["t-open"]);
    expect(await ids(DENIED, "memories")).toEqual(["f-open"]);
  });

  it("gives nothing to a Member with no Assistant, or of another Organization", async () => {
    for (const user of [NOWHERE, OUTSIDER]) {
      for (const table of ["messages", "escalation_tickets", "memories"] as const) expect(await ids(user, table)).toEqual([]);
    }
  });

  it("shows the messages of exactly the Conversations the caller can read", async () => {
    for (const user of [OWNER, EDITOR, VIEWER, LIMITED, DENIED, NOWHERE, OUTSIDER]) {
      const messages = (await ids(user, "messages")).map((id) => id.replace("m-", "c-"));
      expect(messages).toEqual(await ids(user, "conversations"));
    }
  });

  it("follows a change of access at once", async () => {
    await asSystem(`insert into public.assistant_access (assistant_id, user_id, role) values ('closed', $1, 'viewer')`, [LIMITED]);
    expect(await ids(LIMITED, "messages")).toEqual(["m-closed", "m-mate", "m-open"]);
    // Given both Assistants one by one is still not "every Assistant".
    expect(await ids(LIMITED, "memories")).toEqual(["f-closed", "f-open"]);
    await asSystem(`delete from public.assistant_access where assistant_id = 'closed' and user_id = $1`, [LIMITED]);
    expect(await ids(LIMITED, "messages")).toEqual(["m-mate", "m-open"]);
  });
});

describe("writing into them", () => {
  const say = (conversation: string): [string, unknown[]] => [
    `insert into public.messages (id, conversation_id, role, content) values ($1, $2, 'user', '[]')`,
    [randomUUID(), conversation],
  ];

  it("takes a Member's message only where they may read", async () => {
    await expect(as(LIMITED, ...say("c-closed"))).rejects.toThrow(/row-level security/);
    await as(LIMITED, ...say("c-open"));
    await asSystem(`delete from public.messages where role = 'user' and conversation_id = 'c-open'`);
  });

  it("refuses deleting one memory of a hidden Assistant", async () => {
    const gone = await as(LIMITED, `delete from public.memories where id = 'f-closed' returning id`);
    expect(gone.rows).toHaveLength(0);
  });
});

describe("wiping what is remembered about a Visitor", () => {
  const wipe = (user: string, org = ORG) => as(user, `select public.erase_subject_memories($1, 'visitor-1')`, [org]);
  const left = async () =>
    (await asSystem<{ n: number }>(`select count(*)::int as n from public.memories where subject_id = 'visitor-1'`)).rows[0]!.n;

  it("is refused below memories:edit and from another Organization", async () => {
    await expect(wipe(VIEWER)).rejects.toThrow();
    await expect(wipe(OUTSIDER)).rejects.toThrow();
    expect(await left()).toBe(3);
  });

  it("takes every memory, those the caller cannot read included", async () => {
    await wipe(LIMITED);
    expect(await left()).toBe(0);
  });

  it("still works for the service role", async () => {
    await asSystem(`delete from public.memory_erasure_watermarks`);
    await seedMemories();
    await asSystem(`select public.erase_subject_memories($1, 'visitor-1')`, [ORG]);
    expect(await left()).toBe(0);
  });
});
