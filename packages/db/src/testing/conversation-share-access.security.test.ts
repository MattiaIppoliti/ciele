import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Shared Chats (20261230120000_conversation_shares.sql), asked as
 * `authenticated` the way PostgREST asks. A link shows a colleague the words of
 * a chat and leaves 20260929120100_teammate_conversation_privacy.sql as it was.
 */

const ORG = randomUUID();
const OTHER_ORG = randomUUID();
const ADA = randomUUID();
const ADMIN = randomUUID();
const VIEWER = randomUUID();
const LIMITED = randomUUID();
const DATA_VIEWER = randomUUID();
const OUTSIDER = randomUUID();
const PEOPLE = [ADA, ADMIN, VIEWER, LIMITED, DATA_VIEWER, OUTSIDER];

let pg: PGlite;
let link: string;
const as = <Row = unknown>(user: string, sql: string, params: unknown[] = []) => queryAs<Row>(pg, user, sql, params);
const insert = (user: string, conversation = "sh-conv", org = ORG, owner = user) =>
  as<{ id: string; shared_through: Date }>(
    user,
    `insert into public.conversation_shares (organization_id, conversation_id, member_id, shared_through)
     values ($1, $2, $3, '2099-01-01') returning id, shared_through`,
    [org, conversation, owner]
  );
interface Read {
  messages: { id: string; content: Record<string, unknown>[]; omitted: boolean }[];
}
const read = async (user: string, id = link) =>
  (await as<{ chat: Read | null }>(user, `select public.read_shared_chat($1) as chat`, [id])).rows[0]!.chat;
const newMessage = (id: string, role: string, content: unknown[], at: string) =>
  pg.query(
    `insert into public.messages (id, conversation_id, role, content, created_at, trace) values ($1, 'sh-conv', $2, $3, $4, '{"steps":["secret-trace"]}')`,
    [id, role, JSON.stringify(content), at]
  );

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.exec(`
    grant usage on schema public to authenticated, anon;
    grant usage on schema private to authenticated;
    grant select, insert, update, delete on all tables in schema public to authenticated;
  `);
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Share Org'), ($2, 'Other Org')`, [ORG, OTHER_ORG]);
  for (const [id, org, role] of [
    [ADA, ORG, "editor"], [ADMIN, ORG, "owner"], [VIEWER, ORG, "viewer"],
    [LIMITED, ORG, "viewer"], [DATA_VIEWER, ORG, "viewer"], [OUTSIDER, OTHER_ORG, "owner"],
  ] as const) {
    await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${id}@share-test.example`]);
    await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [org, id, role]);
  }
  await pg.query(
    `update public.organization_members set role_id = (select id from public.org_roles where organization_id = $1 and key = 'data_viewer') where user_id = $2`,
    [ORG, DATA_VIEWER]
  );
  await pg.query(`update public.organization_members set assistant_scope = 'selected' where user_id = $1`, [LIMITED]);
  await pg.query(
    `insert into public.teammates (id, organization_id, name, owner_id, visibility, system_kind) values
      ('sh-mate', $1, 'Iris', $2, 'org', null), ('sh-private', $1, 'Mine', $2, 'private', null)`,
    [ORG, ADA]
  );
  await pg.query(
    `insert into public.conversations (id, teammate_id, subject_type, subject_id, title, metadata) values
      ('sh-conv', 'sh-mate', 'member', $1, 'Plans', '{"referralSummary":"secret-metadata"}'),
      ('sh-private-conv', 'sh-private', 'member', $1, 'Private', '{}'),
      ('sh-colleague', 'sh-mate', 'member', $2, 'Theirs', '{}')`,
    [ADA, VIEWER]
  );
  await pg.query(`insert into public.assistants (id, title, organization_id) values ('sh-asst', 'Hidden', $1)`, [ORG]);
  await pg.query(`insert into public.knowledge_collections (id, organization_id, name) values ('sh-kc', $1, 'K')`, [ORG]);
  await pg.query(`insert into public.sources (id, collection_id, name, kind) values ('sh-src', 'sh-kc', 'Hidden file', 'text'), ('sh-old', 'sh-kc', 'Older', 'text')`);
  await pg.query(`insert into public.assistant_sources (assistant_id, source_id) values ('sh-asst', 'sh-src'), ('sh-asst', 'sh-old')`);
  await pg.query(`insert into public.concepts (id, collection_id, source_id, path, body) values ('sh-concept', 'sh-kc', 'sh-old', 'old.md', 'x')`);
  await newMessage("sh-m1", "user", [{ type: "text", text: "Which plan?" }], "2026-01-01T10:00:00Z");
  await newMessage("sh-m2", "assistant", [
    { type: "text", text: "The first." },
    { type: "action_approval", approvalId: "a", arguments: { note: "secret-argument" } },
    { type: "sources", sources: [{ sourceId: "sh-src", conceptTitle: "Hidden" }, { conceptId: "sh-concept", conceptTitle: "Old" }, { conceptTitle: "Open" }] },
  ], "2026-01-01T10:00:05Z");
  await pg.query(`insert into public.messages (id, conversation_id, role, content) values ('sh-c1', 'sh-colleague', 'user', '[]'), ('sh-p1', 'sh-private-conv', 'user', '[]')`);
  link = (await insert(ADA)).rows[0]!.id;
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

describe("the share row", () => {
  it("is made by the chat's own Member alone, for a Teammate everybody sees", async () => {
    for (const [user, conversation, org, owner] of [
      [VIEWER, "sh-conv", ORG, VIEWER],
      [ADMIN, "sh-conv", ORG, ADMIN],
      [ADMIN, "sh-conv", ORG, ADA],
      [ADA, "sh-colleague", ORG, ADA],
      [ADA, "sh-private-conv", ORG, ADA],
      [OUTSIDER, "sh-conv", OTHER_ORG, OUTSIDER],
      [ADA, "sh-conv", OTHER_ORG, ADA],
    ] as const) {
      await expect(insert(user, conversation, org, owner)).rejects.toThrow(/row-level security/);
    }
  });

  it("never takes the bound from the caller", async () => {
    const through = async () =>
      (await as<{ at: string }>(ADA, `select to_char(shared_through at time zone 'utc', 'YYYY-MM-DD HH24:MI:SS') as at from public.conversation_shares where id = $1`, [link])).rows[0]!.at;
    expect(await through()).toBe("2026-01-01 10:00:05");
    await as(ADA, `update public.conversation_shares set shared_through = '2099-01-01' where id = $1`, [link]);
    expect(await through()).toBe("2026-01-01 10:00:05");
  });

  it("keeps its link, its chat and its owner", async () => {
    for (const change of [`id = gen_random_uuid()`, `created_at = now() + interval '1 year'`]) {
      await expect(as(ADA, `update public.conversation_shares set ${change} where id = $1`, [link])).rejects.toThrow(/keeps its link/);
    }
    await expect(as(ADA, `update public.conversation_shares set member_id = $2 where id = $1`, [link, VIEWER])).rejects.toThrow();
  });

  it("is out of a colleague's reach, the Owner of the Organization included", async () => {
    for (const user of PEOPLE.filter((id) => id !== ADA)) {
      expect((await as(user, `select id from public.conversation_shares`)).rows).toEqual([]);
      expect((await as(user, `update public.conversation_shares set updated_at = now() returning id`)).rows).toEqual([]);
      expect((await as(user, `delete from public.conversation_shares returning id`)).rows).toEqual([]);
    }
  });
});

describe("what the link shows", () => {
  it("opens for a colleague and stays shut for everybody else", async () => {
    for (const user of [ADA, ADMIN, VIEWER, LIMITED]) expect((await read(user))?.messages.map((m) => m.id)).toEqual(["sh-m1", "sh-m2"]);
    for (const user of [DATA_VIEWER, OUTSIDER, randomUUID()]) expect(await read(user)).toBeNull();
    await pg.exec("set role anon");
    try {
      await expect(pg.query(`select public.read_shared_chat($1)`, [link])).rejects.toThrow(/permission denied/);
      await expect(pg.query(`select * from public.conversation_shares`)).rejects.toThrow(/permission denied/);
    } finally {
      await pg.exec("reset role");
    }
  });

  it("leaves the chat itself private", async () => {
    for (const user of [ADMIN, VIEWER]) {
      expect((await as(user, `select id from public.conversations where id = 'sh-conv'`)).rows).toEqual([]);
      expect((await as(user, `select id from public.messages where conversation_id = 'sh-conv'`)).rows).toEqual([]);
      await expect(
        as(user, `insert into public.messages (id, conversation_id, role, content) values ($1, 'sh-conv', 'user', '[]')`, [randomUUID()])
      ).rejects.toThrow(/row-level security/);
    }
  });

  it("carries no trace, metadata or approval, and says a card is missing", async () => {
    const chat = await read(VIEWER);
    expect(JSON.stringify(chat)).not.toContain("secret-");
    expect(chat!.messages.map((message) => message.omitted)).toEqual([false, true]);
  });

  it("names only the Sources the reader may open", async () => {
    const titles = async (user: string) =>
      ((await read(user))!.messages[1]!.content.find((part) => part.type === "sources")!.sources as { conceptTitle: string }[]).map((source) => source.conceptTitle);
    expect(await titles(VIEWER)).toEqual(["Hidden", "Old", "Open"]);
    expect(await titles(LIMITED)).toEqual(["Open"]);
  });

  it("stops at the bound until the owner moves it, and follows a deletion", async () => {
    await newMessage("sh-m3", "user", [{ type: "text", text: "Between us" }], "2026-01-02T10:00:00Z");
    expect((await read(VIEWER))?.messages).toHaveLength(2);
    await as(ADA, `update public.conversation_shares set updated_at = now() where id = $1`, [link]);
    expect((await read(VIEWER))?.messages).toHaveLength(3);
    await pg.query(`delete from public.messages where id = 'sh-m3'`);
    expect((await read(VIEWER))?.messages).toHaveLength(2);
  });

  it("closes while the Teammate is private, and can still be stopped", async () => {
    await pg.query(`update public.teammates set visibility = 'private' where id = 'sh-mate'`);
    try {
      for (const user of [ADA, VIEWER]) expect(await read(user)).toBeNull();
      expect((await as(ADA, `update public.conversation_shares set updated_at = now() where id = $1 returning id`, [link])).rows).toEqual([]);
      expect((await as(ADA, `delete from public.conversation_shares where id = $1 returning id`, [link])).rows).toHaveLength(1);
    } finally {
      await pg.query(`update public.teammates set visibility = 'org' where id = 'sh-mate'`);
    }
    expect(await read(VIEWER)).toBeNull();
    link = (await insert(ADA)).rows[0]!.id;
  });

  it("dies for good when its owner leaves", async () => {
    // The system's writes: `queryAs` leaves its caller's claim behind.
    const asSystem = () => pg.query(`select set_config('request.jwt.claim.sub', '', false)`);
    await asSystem();
    await pg.query(`delete from public.organization_members where user_id = $1`, [ADA]);
    expect(await read(VIEWER)).toBeNull();
    await asSystem();
    await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'editor')`, [ORG, ADA]);
    expect(await read(VIEWER)).toBeNull();
    expect((await as(ADA, `select id from public.conversation_shares`)).rows).toEqual([]);
  });
});
