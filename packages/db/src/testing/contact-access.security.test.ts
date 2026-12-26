import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Contacts (20261228160000_contacts.sql), asked as `authenticated` the way
 * PostgREST asks. A Contact is read through the Conversations its reader may
 * open, written in two columns, and merged or erased only by somebody who may
 * open every Assistant.
 */

const ORG = randomUUID();
const OTHER_ORG = randomUUID();
const OWNER = randomUUID();
const ADMIN = randomUUID();
const EDITOR = randomUUID();
const VIEWER = randomUUID();
const DENIED = randomUUID();
const LIMITED = randomUUID();
const LIMITED_ADMIN = randomUUID();
const DATA_VIEWER = randomUUID();
const OUTSIDER = randomUUID();
const EVERYBODY = [OWNER, ADMIN, EDITOR, VIEWER, DENIED, LIMITED, LIMITED_ADMIN, DATA_VIEWER, OUTSIDER];

let pg: PGlite;
let ada: string;
let bo: string;
const as = <Row = unknown>(user: string, sql: string, params: unknown[] = []) => queryAs<Row>(pg, user, sql, params);
/** A write the triggers read as the system's: `queryAs` leaves its caller's claim behind. */
const asSystem = async <Row = unknown>(sql: string, params: unknown[] = []) => {
  await pg.query(`select set_config('request.jwt.claim.sub', '', false)`);
  return pg.query<Row>(sql, params);
};
const contactOf = async (conversation: string) =>
  (await asSystem<{ contact_id: string }>(`select contact_id from public.contact_conversations where conversation_id = $1`, [conversation])).rows[0]?.contact_id;
const page = async (user: string, org = ORG) =>
  (await as<{ id: string; conversation_count: number; last_seen_at: Date }>(user, `select * from public.get_contacts_page($1)`, [org])).rows;
const summary = async (user: string, id: string) =>
  (await as<{ s: Record<string, unknown> | null }>(user, `select public.get_contact_summary($1) as s`, [id])).rows[0]?.s ?? null;

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.exec(`
    grant usage on schema public to authenticated;
    grant usage on schema private to authenticated;
    grant select on public.conversations, public.messages, public.assistants, public.escalation_tickets, public.teammates to authenticated;
  `);
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Contacts Org'), ($2, 'Other Org')`, [ORG, OTHER_ORG]);
  for (const [id, org, role] of [
    [OWNER, ORG, "owner"],
    [ADMIN, ORG, "admin"],
    [EDITOR, ORG, "editor"],
    [VIEWER, ORG, "viewer"],
    [DENIED, ORG, "admin"],
    [LIMITED, ORG, "editor"],
    [LIMITED_ADMIN, ORG, "admin"],
    [DATA_VIEWER, ORG, "viewer"],
    [OUTSIDER, OTHER_ORG, "owner"],
  ] as const) {
    await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${id}@contact-test.example`]);
    await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [org, id, role]);
  }
  await pg.query(
    `update public.organization_members set role_id = (select id from public.org_roles where organization_id = $1 and key = 'data_viewer')
     where user_id = $2`,
    [ORG, DATA_VIEWER]
  );
  await pg.query(`update public.organization_members set assistant_scope = 'selected' where user_id = any($1)`, [[LIMITED, LIMITED_ADMIN]]);
  await pg.query(`insert into public.assistants (id, title, organization_id) values ('c-one', 'One', $1), ('c-two', 'Two', $1)`, [ORG]);
  await pg.query(`insert into public.assistant_access (assistant_id, user_id, role) values
    ('c-one', $1, 'viewer'), ('c-one', $2, 'admin'), ('c-two', $2, 'admin'), ('c-one', $3, 'denied'), ('c-two', $3, 'denied')`,
    [LIMITED, LIMITED_ADMIN, DENIED]);
  // Ada has a Conversation on each Assistant, Bo one the limited Member cannot open.
  await pg.query(`insert into public.conversations (id, assistant_id, subject_type, subject_id, created_at, metadata) values
    ('ada-1', 'c-one', 'sso', 'sub-ada', '2026-01-01', '{"userEmail":"Ada@x.example","csatScore":4}'),
    ('ada-2', 'c-two', 'sso', 'sub-ada', '2026-02-01', '{"csatScore":2,"escalated":true}'),
    ('bo-1', 'c-two', 'sso', 'sub-bo', '2026-03-01', '{}'),
    ('anon', 'c-one', 'visitor', 'v1', '2026-03-01', '{}')`);
  ada = (await contactOf("ada-1"))!;
  bo = (await contactOf("bo-1"))!;
  await pg.query(`insert into public.contact_notes (id, organization_id, contact_id, author_member_id, body) values ('n-ada', $1, $2, $3, 'original')`, [ORG, ada, EDITOR]);
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

describe("reading contacts", () => {
  it("shows every Contact to somebody who may open every Assistant", async () => {
    for (const user of [OWNER, ADMIN, EDITOR, VIEWER]) {
      expect((await page(user)).map((row) => [row.id, row.conversation_count])).toEqual([[bo, 1], [ada, 2]]);
      expect(await summary(user, ada)).toMatchObject({ conversation_count: 2, rating_average: 3, escalated_count: 1, sees_every_assistant: true });
    }
  });

  it("shows a limited Member the people of their Assistants, counted there only", async () => {
    const rows = await page(LIMITED);
    expect(rows.map((row) => [row.id, row.conversation_count])).toEqual([[ada, 1]]);
    expect(new Date(rows[0]!.last_seen_at).toISOString()).toBe("2026-01-01T00:00:00.000Z");
    expect(await summary(LIMITED, ada)).toMatchObject({
      conversation_count: 1, rating_average: 4, rating_count: 1, escalated_count: 0, sees_every_assistant: false,
    });
    expect(await summary(LIMITED, bo)).toBeNull();
    expect((await as(LIMITED, `select 1 from public.contact_identities where contact_id = $1`, [bo])).rows).toEqual([]);
  });

  it("shows nothing to a denied Member, a Data Viewer or another Organization", async () => {
    for (const user of [DENIED, DATA_VIEWER, OUTSIDER]) {
      expect(await page(user)).toEqual([]);
      expect(await summary(user, ada)).toBeNull();
      for (const table of ["contacts", "contact_identities", "contact_conversations", "contact_notes"]) {
        expect((await as(user, `select 1 from public.${table}`)).rows).toEqual([]);
      }
    }
  });
});

describe("writing contacts", () => {
  it("lets a Member who triages change the name and the fields, and nothing else", async () => {
    expect((await as(LIMITED, `update public.contacts set name = 'Ada', updated_at = now() where id = $1 returning id`, [ada])).rows).toHaveLength(1);
    for (const user of [DENIED, DATA_VIEWER, OUTSIDER]) {
      expect((await as(user, `update public.contacts set name = 'x' where id = $1 returning id`, [ada])).rows).toEqual([]);
    }
    expect((await as(LIMITED, `update public.contacts set name = 'x' where id = $1 returning id`, [bo])).rows).toEqual([]);
    for (const statement of [
      `update public.contacts set email = 'x@x.example' where id = '${ada}'`,
      `update public.contacts set organization_id = '${OTHER_ORG}' where id = '${ada}'`,
      `delete from public.contacts where id = '${ada}'`,
      `insert into public.contacts (organization_id) values ('${ORG}')`,
      `update public.contact_conversations set contact_id = '${bo}'`,
      `delete from public.contact_conversations`,
      `insert into public.contact_identities values ('${ORG}', 'email', 'x@x.example', '${ada}', true)`,
      `select public.identify_conversation_contact('anon', 'x@x.example')`,
      `select public.delete_expired_contacts('${ORG}', now())`,
    ]) {
      await expect(as(OWNER, statement), statement).rejects.toThrow(/permission denied/);
    }
  });

  it("keeps a note its author's, on a Contact they can see", async () => {
    const insert = (author: string, contact = ada, org = ORG): [string, unknown[]] => [
      `insert into public.contact_notes (id, organization_id, contact_id, author_member_id, body) values ($1, $2, $3, $4, 'hi') returning id`,
      [randomUUID(), org, contact, author],
    ];
    expect((await as(VIEWER, ...insert(VIEWER))).rows).toHaveLength(1);
    for (const [user, args] of [
      [EDITOR, insert(VIEWER)],
      [LIMITED, insert(LIMITED, bo)],
      [DENIED, insert(DENIED)],
      [DATA_VIEWER, insert(DATA_VIEWER)],
      [OUTSIDER, insert(OUTSIDER)],
    ] as [string, [string, unknown[]]][]) {
      await expect(as(user, ...args)).rejects.toThrow(/row-level security/);
    }
    for (const user of [OWNER, VIEWER]) {
      expect((await as(user, `update public.contact_notes set body = 'x' where id = 'n-ada' returning id`)).rows).toEqual([]);
      expect((await as(user, `delete from public.contact_notes where id = 'n-ada' returning id`)).rows).toEqual([]);
    }
    expect((await as(EDITOR, `update public.contact_notes set body = 'mine', edited_at = now() where id = 'n-ada' returning id`)).rows).toHaveLength(1);
    await expect(as(EDITOR, `update public.contact_notes set contact_id = '${bo}' where id = 'n-ada'`)).rejects.toThrow(/permission denied/);
  });
});

describe("merging and erasing", () => {
  it("needs the Capability and every Assistant", async () => {
    // Given every Assistant there is today, a limited Admin still is not given tomorrow's.
    for (const user of EVERYBODY.filter((id) => id !== OWNER && id !== ADMIN)) {
      for (const call of [`merge_contacts('${ada}', '${bo}')`, `erase_contact('${ada}')`, `preview_contact_erasure('${ada}')`]) {
        await expect(as(user, `select public.${call}`), call).rejects.toThrow(/every assistant/);
      }
    }
    expect((await as<{ p: unknown }>(ADMIN, `select public.preview_contact_erasure($1) as p`, [bo])).rows[0]!.p).toMatchObject({ conversations: 1, held: 0 });
    await as(ADMIN, `select public.erase_contact($1)`, [bo]);
    expect((await asSystem(`select 1 from public.conversations where id = 'bo-1'`)).rows).toEqual([]);
  });

  it("refuses to merge across Organizations", async () => {
    const foreign = (await asSystem<{ id: string }>(`insert into public.contacts (organization_id) values ($1) returning id`, [OTHER_ORG])).rows[0]!.id;
    await expect(as(OWNER, `select public.merge_contacts($1, $2)`, [ada, foreign])).rejects.toThrow(/not found/);
    await expect(as(OWNER, `select public.erase_contact($1)`, [foreign])).rejects.toThrow(/every assistant/);
  });
});

describe("making contacts", () => {
  it("never stops a chat when the link fails", async () => {
    await pg.exec(`alter table public.contact_conversations add constraint break_links check (conversation_id <> 'broken')`);
    await asSystem(`insert into public.conversations (id, assistant_id, subject_type, subject_id) values ('broken', 'c-one', 'sso', 'sub-broken')`);
    expect((await asSystem(`select 1 from public.conversations where id = 'broken'`)).rows).toHaveLength(1);
    expect(await contactOf("broken")).toBeUndefined();
  });
});

describe("the migration", () => {
  it("links the sign-ins already there and gives Owner and Admin the Capability", async () => {
    const old = await createSchemaLoadedPglite({ stopBefore: "20261228160000_contacts.sql" });
    try {
      await old.query(`insert into public.organizations (id, name) values ($1, 'Old Org'), ($2, 'Untouched')`, [ORG, OTHER_ORG]);
      await old.query(`insert into public.assistants (id, title, organization_id) values ('old', 'Old', $1)`, [ORG]);
      await old.query(`update public.org_roles set capabilities = '{inbox:view}' where organization_id = $1 and key = 'admin'`, [ORG]);
      await old.query(`insert into public.conversations (id, assistant_id, subject_type, subject_id, created_at) values
        ('o1', 'old', 'sso', 's', '2026-01-01'), ('o2', 'old', 'sso', 's', '2026-01-02'), ('o3', 'old', 'visitor', 'v', '2026-01-02')`);
      await old.query(`insert into public.messages (id, conversation_id, role, content, created_at) values ('m', 'o1', 'user', '[]', '2026-01-05')`);
      await old.exec(readFileSync(fileURLToPath(new URL("../../../../supabase/migrations/20261228160000_contacts.sql", import.meta.url)), "utf8"));
      const links = (await old.query<{ contact_id: string; last: string }>(
        `select contact_id, to_char(last_seen_at, 'YYYY-MM-DD') as last from public.contact_conversations order by conversation_id`
      )).rows;
      expect(links.map((row) => row.last)).toEqual(["2026-01-05", "2026-01-02"]);
      expect(links[0]!.contact_id).toBe(links[1]!.contact_id);
      expect((await old.query(`select to_char(created_at, 'YYYY-MM-DD') as c, to_char(updated_at, 'YYYY-MM-DD') as u from public.contacts`)).rows)
        .toEqual([{ c: "2026-01-01", u: "2026-01-05" }]);
      const holders = async (org: string) => (await old.query<{ key: string }>(
        `select key from public.org_roles where organization_id = $1 and 'contacts:erase' = any(capabilities) order by key`, [org]
      )).rows.map((row) => row.key);
      // An Admin Role somebody edited stays as they left it.
      expect(await holders(ORG)).toEqual(["owner"]);
      expect(await holders(OTHER_ORG)).toEqual(["admin", "owner"]);
    } finally {
      await old.close();
    }
  }, 120_000);
});
