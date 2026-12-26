import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * The Trash (20261230100000_trash.sql): nobody but the service role reaches it,
 * and a new child table or insert trigger cannot be forgotten by it.
 */

const ORG = randomUUID();
const OWNER = randomUUID();
let pg: PGlite;

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Trash Org')`, [ORG]);
  await pg.query(`insert into auth.users (id, email) values ($1, 'owner@trash-test.example')`, [OWNER]);
  await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'owner')`, [ORG, OWNER]);
}, 120_000);
afterAll(async () => {
  await pg?.close();
});

/** Rows that go with the delete and do not come back, each with the reason. */
const NOT_KEPT: Record<string, string> = {
  // Records of what happened. They either stay with an empty reference or are history of the deleted thing.
  "ai_usage>assistants": "usage ledger",
  "runtime_events>assistants": "runtime ledger",
  "improvements>assistants": "stays, without its Assistant",
  "assistant_availability_checks>assistants": "health samples, taken again",
  "improvement_validations>assistants": "a check of one answer",
  "improvement_validations>publications": "a check of one answer",
  "flow_trust>assistants": "earned again from new runs",
  "flow_trust_events>assistants": "history of the row above",
  "http_flow_runs>assistants": "run ledger, 30 days",
  "assistant_goal_runs>assistant_goals": "run ledger, the goal itself is kept",
  "compost_claims>assistants": "work in progress",
  "compost_runs>assistants": "work in progress",
  // Conversations are deleted at once and never restored, with all that hangs from them.
  "conversations>assistants": "never restored",
  "contact_conversations>assistants": "goes with its Conversation",
  "email_threads>email_addresses": "goes with its Conversation",
  "flow_continuations>assistants": "a paused run of a Conversation",
  "review_requests>assistants": "a paused run of a Conversation",
  "webhook_subscriptions>assistants": "a paused run of a Conversation",
  "teammates>assistants": "the Flows Agent, created again when the canvas opens",
  "response_targets>help_desks": "stays, without its Help Desk",
  // A Source's derived rows: `reindex_source` makes the text searchable again.
  "application_sources>sources": "application Sources are not kept in the Trash",
  "background_jobs>sources": "work in progress",
  "source_ingest_payloads>sources": "input of a job that has run",
  "knowledge_memories>sources": "extracted again",
  "knowledge_memories>concepts": "extracted again",
  "knowledge_memories>concept_chunks": "extracted again",
  "knowledge_memory_extractions>sources": "extracted again",
  "concept_chunks>concepts": "indexed again; a FAQ keeps them",
  "concept_chunks>sources": "indexed again; a FAQ keeps them",
  "faq_history>sources": "only a FAQ has it, and a FAQ keeps it",
};

/** Insert triggers on the tables a restore writes, checked against a restore. */
const INSERT_TRIGGERS = [
  "assistant_access.assistant_access_stamp",
  "assistant_access.assistant_access_sync_role",
  "assistants.assistants_grant_creator_access",
  "concepts.concepts_assign_generation",
  "flows.flow_business_hours_ref",
  "project_files.guard_project_file_path",
  "publications.outbound_publication_created",
  "publications.publication_business_hours_ref",
  "support_channels.support_channel_business_hours_ref",
];

const KINDS = ["assistant", "flow", "help_desk", "faq", "source", "project_file"];

const manifest = async () =>
  (await pg.query<{ kind: string; tbl: string }>(
    `select k.kind, m.tbl from unnest($1::text[]) k(kind) cross join lateral private.trash_manifest(k.kind) m`, [KINDS]
  )).rows;

describe("the Trash", () => {
  it("is out of reach of a Member, the Owner included", async () => {
    const as = (sql: string, params: unknown[] = []) => queryAs(pg, OWNER, sql, params);
    await expect(as(`select id from public.trash_items`)).rejects.toThrow(/permission denied/);
    await expect(as(`select public.move_to_trash($1, 'flow', 'x', 'y')`, [ORG])).rejects.toThrow(/permission denied/);
    await expect(as(`select public.restore_from_trash($1, 'x')`, [ORG])).rejects.toThrow(/permission denied/);
    await expect(as(`select public.purge_trash('x', $1)`, [ORG])).rejects.toThrow(/permission denied/);
  });

  it("keeps every child table, or says why not", async () => {
    const rows = await manifest();
    const { rows: keys } = await pg.query<{ child: string; parent: string }>(
      `select distinct c.conrelid::regclass::text as child, c.confrelid::regclass::text as parent
       from pg_constraint c where c.contype = 'f' and c.conrelid <> c.confrelid
         and c.confrelid::regclass::text = any($1)`,
      [[...new Set(rows.map((row) => row.tbl))]]
    );
    const keptEverywhere = (child: string, parent: string) =>
      rows.filter((row) => row.tbl === parent).every(({ kind }) => rows.some((row) => row.kind === kind && row.tbl === child));
    const forgotten = keys
      .filter(({ child, parent }) => !keptEverywhere(child, parent))
      .map(({ child, parent }) => `${child}>${parent}`)
      .filter((key) => !(key in NOT_KEPT));
    expect(forgotten, "add the table to private.trash_manifest, or to NOT_KEPT with a reason").toEqual([]);
    const seen = new Set(keys.map(({ child, parent }) => `${child}>${parent}`));
    expect(Object.keys(NOT_KEPT).filter((key) => !seen.has(key))).toEqual([]);
  });

  it("knows every insert trigger a restore runs", async () => {
    const tables = [...new Set((await manifest()).map((row) => row.tbl))];
    const { rows } = await pg.query<{ name: string }>(
      `select tgrelid::regclass::text || '.' || tgname as name from pg_trigger
       where not tgisinternal and tgtype & 4 = 4 and tgrelid::regclass::text = any($1) order by 1`,
      [tables]
    );
    expect(rows.map((row) => row.name), "a restore inserts old rows: check the trigger allows that, then list it").toEqual(INSERT_TRIGGERS);
  });

  it("deletes only what expired, and an expired item cannot come back", async () => {
    await pg.query(`insert into public.assistants (id, title, organization_id) values ('t-old', 'Old', $1), ('t-new', 'New', $1)`, [ORG]);
    for (const id of ["t-old", "t-new"]) {
      await pg.query(`select public.move_to_trash($1, 'assistant', $2, $3)`, [ORG, id, `item-${id}`]);
    }
    await pg.query(`update public.trash_items set expires_at = now() - interval '1 minute' where id = 'item-t-old'`);
    await expect(pg.query(`select public.restore_from_trash($1, 'item-t-old')`, [ORG])).rejects.toThrow("Not in the Trash");
    const { rows } = await pg.query<{ result: { removed: number } }>(`select public.purge_trash() as result`);
    expect(rows[0]?.result).toEqual({ removed: 1, objectPaths: [] });
    expect((await pg.query(`select id from public.trash_items`)).rows).toEqual([{ id: "item-t-new" }]);
    expect((await pg.query(`select 1 from public.assistants where id like 't-%'`)).rows).toEqual([]);
  });

  it("leaves out a Member who left and a Skill that is gone", async () => {
    const leaver = randomUUID();
    await pg.query(`insert into auth.users (id, email) values ($1, 'leaver@trash-test.example')`, [leaver]);
    await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'editor')`, [ORG, leaver]);
    await pg.query(`insert into public.assistants (id, title, organization_id) values ('t-left', 'Left', $1)`, [ORG]);
    await pg.query(`insert into public.assistant_access (assistant_id, user_id, role) values ('t-left', $1, 'editor'), ('t-left', $2, 'admin')`, [leaver, OWNER]);
    await pg.query(`select public.move_to_trash($1, 'assistant', 't-left', 'item-left')`, [ORG]);
    await pg.query(`delete from public.organization_members where user_id = $1`, [leaver]);
    await pg.query(`select public.restore_from_trash($1, 'item-left')`, [ORG]);
    expect((await pg.query(`select user_id from public.assistant_access where assistant_id = 't-left'`)).rows).toEqual([{ user_id: OWNER }]);
  });

  it("says nothing to webhooks when an old Publication comes back", async () => {
    await pg.query(`insert into public.publications (id, assistant_id, version, config) values ('p-left', 't-left', 1, '{}')`);
    const events = async () => (await pg.query<{ n: number }>(`select count(*)::int as n from public.background_jobs where kind = 'deliver_outbound_webhook'`)).rows[0]?.n;
    const before = await events();
    await pg.query(`select public.move_to_trash($1, 'assistant', 't-left', 'item-again')`, [ORG]);
    await pg.query(`select public.restore_from_trash($1, 'item-again')`, [ORG]);
    expect(await events()).toBe(before);
    expect((await pg.query(`select id from public.publications where assistant_id = 't-left'`)).rows).toEqual([{ id: "p-left" }]);
  });
});
