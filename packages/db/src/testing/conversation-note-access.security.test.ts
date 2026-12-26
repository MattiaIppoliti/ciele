import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Internal Notes (20261227130000_conversation_notes.sql), asked as
 * `authenticated` the way PostgREST asks. Reading follows `inbox:view` and
 * writing `inbox:triage` on the Conversation's Assistant, never membership.
 */

const ORG = randomUUID();
const OTHER_ORG = randomUUID();
const OWNER = randomUUID();
const AUTHOR = randomUUID();
const COLLEAGUE = randomUUID();
const VIEWER = randomUUID();
const DENIED = randomUUID();
const LIMITED = randomUUID();
const DATA_VIEWER = randomUUID();
const OUTSIDER = randomUUID();

let pg: PGlite;
const as = <Row = unknown>(user: string, sql: string, params: unknown[] = []) => queryAs<Row>(pg, user, sql, params);
/** A write the triggers read as the system's: `queryAs` leaves its caller's claim behind. */
const asSystem = async (sql: string, params: unknown[] = []) => {
  await pg.query(`select set_config('request.jwt.claim.sub', '', false)`);
  return pg.query(sql, params);
};
const insert = (author: string, conversation = "note-conv", org = ORG): [string, unknown[]] => [
    `insert into public.conversation_notes (id, organization_id, conversation_id, author_member_id, body, mentions)
     values ($1, $2, $3, $4, $5, $6) returning mentions`,
    [randomUUID(), org, conversation, author, `hi @[Col](member:${COLLEAGUE})`, `{${OUTSIDER}}`],
  ];
const readable = async (user: string) =>
  (await as<{ id: string }>(user, `select id from public.conversation_notes where id = 'note-1'`)).rows.length;

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.exec(`
    grant usage on schema public to authenticated;
    grant usage on schema private to authenticated;
    grant select, insert, update, delete on all tables in schema public to authenticated;
  `);
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Notes Org'), ($2, 'Other Org')`, [ORG, OTHER_ORG]);
  for (const [id, org, role] of [
    [OWNER, ORG, "owner"],
    [AUTHOR, ORG, "editor"],
    [COLLEAGUE, ORG, "editor"],
    [VIEWER, ORG, "viewer"],
    [DENIED, ORG, "editor"],
    [LIMITED, ORG, "editor"],
    [DATA_VIEWER, ORG, "viewer"],
    [OUTSIDER, OTHER_ORG, "owner"],
  ] as const) {
    await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${id}@notes-test.example`]);
    await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [org, id, role]);
  }
  await pg.query(
    `update public.organization_members set role_id = (select id from public.org_roles where organization_id = $1 and key = 'data_viewer')
     where user_id = $2`,
    [ORG, DATA_VIEWER]
  );
  await pg.query(`update public.organization_members set assistant_scope = 'selected' where user_id = $1`, [LIMITED]);
  await pg.query(`insert into public.assistants (id, title, organization_id) values ('note-asst', 'A', $1)`, [ORG]);
  await pg.query(`insert into public.assistant_access (assistant_id, user_id, role) values ('note-asst', $1, 'denied')`, [DENIED]);
  await pg.query(`insert into public.teammates (id, organization_id, name, owner_id) values ('note-mate', $1, 'Iris', $2)`, [ORG, AUTHOR]);
  await pg.query(
    `insert into public.conversations (id, assistant_id, teammate_id, subject_type, subject_id) values
      ('note-conv', 'note-asst', null, 'visitor', 'v1'),
      ('note-conv-2', 'note-asst', null, 'visitor', 'v2'),
      ('note-mate-conv', null, 'note-mate', 'member', $1)`,
    [AUTHOR]
  );
  await pg.query(
    `insert into public.conversation_notes (id, organization_id, conversation_id, author_member_id, body) values ('note-1', $1, 'note-conv', $2, 'original')`,
    [ORG, AUTHOR]
  );
});

afterAll(async () => {
  await pg?.close();
});

describe("reading notes", () => {
  it("follows inbox:view on the Assistant", async () => {
    for (const user of [AUTHOR, COLLEAGUE, VIEWER]) expect(await readable(user)).toBe(1);
    for (const user of [DENIED, LIMITED, DATA_VIEWER, OUTSIDER]) expect(await readable(user)).toBe(0);
  });

  it("gives a limited Member the notes of an Assistant they are given", async () => {
    await asSystem(`insert into public.assistant_access (assistant_id, user_id, role) values ('note-asst', $1, 'viewer')`, [LIMITED]);
    expect(await readable(LIMITED)).toBe(1);
    await asSystem(`delete from public.assistant_access where user_id = $1`, [LIMITED]);
  });

  it("shows a deleted note to its author alone", async () => {
    await as(AUTHOR, `update public.conversation_notes set deleted_at = now() where id = 'note-1'`);
    expect([await readable(AUTHOR), await readable(COLLEAGUE)]).toEqual([1, 0]);
    await as(AUTHOR, `update public.conversation_notes set deleted_at = null where id = 'note-1'`);
  });
});

describe("writing notes", () => {
  it("takes one from a Member who may triage, with the body's own mentions", async () => {
    expect((await as<{ mentions: string[] }>(VIEWER, ...insert(VIEWER))).rows[0]!.mentions).toEqual([COLLEAGUE]);
  });

  it("refuses a colleague's name, a hidden Assistant, a Teammate thread and another Organization", async () => {
    for (const [user, args] of [
      [COLLEAGUE, insert(AUTHOR)],
      [DENIED, insert(DENIED)],
      [LIMITED, insert(LIMITED)],
      [DATA_VIEWER, insert(DATA_VIEWER)],
      [AUTHOR, insert(AUTHOR, "note-mate-conv")],
      [OUTSIDER, insert(OUTSIDER)],
      [OUTSIDER, insert(OUTSIDER, "note-conv", OTHER_ORG)],
    ] as [string, [string, unknown[]]][]) {
      await expect(as(user, ...args)).rejects.toThrow(/row-level security/);
    }
  });

  it("lets nobody but the author change one, and nobody remove one", async () => {
    expect((await as(COLLEAGUE, `update public.conversation_notes set body = 'x' where id = 'note-1' returning id`)).rows).toEqual([]);
    expect((await as(AUTHOR, `delete from public.conversation_notes where id = 'note-1' returning id`)).rows).toEqual([]);
    expect((await as(AUTHOR, `update public.conversation_notes set body = 'mine' where id = 'note-1' returning id`)).rows).toHaveLength(1);
  });

  it("freezes the Conversation, the author and the time", async () => {
    for (const change of [`conversation_id = 'note-conv-2'`, `created_at = now() + interval '1 year'`]) {
      await expect(as(AUTHOR, `update public.conversation_notes set ${change} where id = 'note-1'`)).rejects.toThrow(/never change/);
    }
    await expect(
      as(AUTHOR, `update public.conversation_notes set author_member_id = $1 where id = 'note-1'`, [COLLEAGUE])
    ).rejects.toThrow();
  });

  it("preserves notes under legal hold and still takes new ones", async () => {
    await asSystem(`update public.conversations set legal_hold = true where id = 'note-conv'`);
    try {
      for (const change of [`body = 'x'`, `deleted_at = now()`]) {
        await expect(as(AUTHOR, `update public.conversation_notes set ${change} where id = 'note-1'`)).rejects.toThrow(/legal hold/);
      }
      expect((await as(AUTHOR, ...insert(AUTHOR))).rows).toHaveLength(1);
    } finally {
      await asSystem(`update public.conversations set legal_hold = false where id = 'note-conv'`);
    }
  });

  it("keeps the note when its author's account goes", async () => {
    const gone = randomUUID();
    await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, 'gone@notes-test.example', '{}')`, [gone]);
    await pg.query(
      `insert into public.conversation_notes (id, organization_id, conversation_id, author_member_id, body) values ('note-gone', $1, 'note-conv', $2, 'stay')`,
      [ORG, gone]
    );
    await pg.query(`delete from auth.users where id = $1`, [gone]);
    expect((await pg.query(`select author_member_id, body from public.conversation_notes where id = 'note-gone'`)).rows).toEqual([
      { author_member_id: null, body: "stay" },
    ]);
  });
});

describe("mention notifications", () => {
  const notice = `insert into public.member_notifications (id, organization_id, recipient_id, kind, conversation_id, note_id)
    values ($1, $2, $3, $4, $5, $6)`;

  it("are the system's to write, and keep their Conversation and note", async () => {
    const row = ["notice-1", ORG, COLLEAGUE, "conversation_mentioned", "note-conv", "note-1"];
    await expect(as(COLLEAGUE, notice, row)).rejects.toThrow(/row-level security/);
    await pg.query(notice, row);
    await as(COLLEAGUE, `update public.member_notifications set read_at = now() where id = 'notice-1'`);
    for (const change of [`conversation_id = 'note-conv-2'`, `note_id = null`]) {
      await expect(as(COLLEAGUE, `update public.member_notifications set ${change} where id = 'notice-1'`)).rejects.toThrow(/only changes how/);
    }
  });

  it("need a note, and only they carry one", async () => {
    await expect(pg.query(notice, ["notice-2", ORG, COLLEAGUE, "conversation_mentioned", "note-conv", null])).rejects.toThrow(/target_check/);
    await expect(pg.query(notice, ["notice-3", ORG, COLLEAGUE, "conversation_assigned", "note-conv", "note-1"])).rejects.toThrow(/target_check/);
  });
});

it("leaves both sweeps to the service role", async () => {
  await expect(as(AUTHOR, `select public.purge_deleted_conversation_notes(now())`)).rejects.toThrow(/permission denied/);
  await expect(as(AUTHOR, `select public.delete_expired_messages($1, now())`, [ORG])).rejects.toThrow(/permission denied/);
});
