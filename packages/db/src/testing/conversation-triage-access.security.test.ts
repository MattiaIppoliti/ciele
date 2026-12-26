import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Who may sort a Conversation (20261227140000_conversation_triage.sql), asked
 * as `authenticated` the way PostgREST asks. The update policy on conversations
 * lets every Member write a row, so the rule on these columns is the trigger's.
 */

const ORG = randomUUID();
const OTHER_ORG = randomUUID();
const OWNER = randomUUID();
const EDITOR = randomUUID();
const COLLEAGUE = randomUUID();
const VIEWER = randomUUID();
const DENIED = randomUUID();
const LIMITED = randomUUID();
const DATA_VIEWER = randomUUID();
const OPERATOR = randomUUID();
const OUTSIDER = randomUUID();

let pg: PGlite;
const as = <Row = unknown>(user: string, sql: string, params: unknown[] = []) => queryAs<Row>(pg, user, sql, params);
/** A write the triggers read as the system's: `queryAs` leaves its caller's claim behind. */
const asSystem = async <Row = unknown>(sql: string, params: unknown[] = []) => {
  await pg.query(`select set_config('request.jwt.claim.sub', '', false)`);
  return pg.query<Row>(sql, params);
};
const triage = (user: string, patch: object, ids = ["tri-conv"]) =>
  as<{ id: string }>(user, `select id from public.triage_conversations($1, $2::jsonb, $3)`, [ids, JSON.stringify(patch), OUTSIDER]);
const row = async (id = "tri-conv") =>
  (await asSystem<Record<string, unknown>>(`select * from public.conversations where id = $1`, [id])).rows[0]!;

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.exec(`
    grant usage on schema public to authenticated;
    grant usage on schema private to authenticated;
    grant select, insert, update, delete on all tables in schema public to authenticated;
  `);
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Triage Org'), ($2, 'Other Org')`, [ORG, OTHER_ORG]);
  for (const [id, org, role] of [
    [OWNER, ORG, "owner"],
    [EDITOR, ORG, "editor"],
    [COLLEAGUE, ORG, "editor"],
    [VIEWER, ORG, "viewer"],
    [DENIED, ORG, "editor"],
    [LIMITED, ORG, "editor"],
    [DATA_VIEWER, ORG, "viewer"],
    [OPERATOR, ORG, "editor"],
    [OUTSIDER, OTHER_ORG, "owner"],
  ] as const) {
    await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${id}@triage-test.example`]);
    await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [org, id, role]);
  }
  await pg.query(
    `update public.organization_members set role_id = (select id from public.org_roles where organization_id = $1 and key = 'data_viewer') where user_id = $2`,
    [ORG, DATA_VIEWER]
  );
  // A custom Role that answers Visitors and may not sort.
  const custom = await pg.query<{ id: string }>(
    `insert into public.org_roles (organization_id, name, tier, capabilities)
     values ($1, 'Answers only', 'editor', array['inbox:view', 'inbox:operate']) returning id`,
    [ORG]
  );
  await pg.query(`update public.organization_members set role_id = $1 where user_id = $2`, [custom.rows[0]!.id, OPERATOR]);
  await pg.query(`update public.organization_members set assistant_scope = 'selected' where user_id = $1`, [LIMITED]);
  await pg.query(`insert into public.assistants (id, title, organization_id) values ('tri-asst', 'A', $1), ('tri-foreign', 'F', $2)`, [ORG, OTHER_ORG]);
  await pg.query(`insert into public.assistant_access (assistant_id, user_id, role) values ('tri-asst', $1, 'denied')`, [DENIED]);
  await pg.query(`insert into public.task_labels (id, organization_id, name) values ('tri-label', $1, 'Refund'), ('tri-foreign-label', $2, 'Refund')`, [ORG, OTHER_ORG]);
  await pg.query(`insert into public.teammates (id, organization_id, name, owner_id) values ('tri-mate', $1, 'Iris', $2)`, [ORG, EDITOR]);
});

beforeEach(async () => {
  await asSystem(`delete from public.conversations`);
  await asSystem(
    `insert into public.conversations (id, assistant_id, teammate_id, subject_type, subject_id) values
      ('tri-conv', 'tri-asst', null, 'visitor', 'v1'), ('tri-other', 'tri-foreign', null, 'visitor', 'v2'),
      ('tri-mate-conv', null, 'tri-mate', 'member', $1)`,
    [EDITOR]
  );
});

afterAll(async () => {
  await pg?.close();
});

describe("who may sort", () => {
  it("is whoever holds inbox:triage on the Assistant", async () => {
    for (const user of [OWNER, EDITOR, VIEWER]) {
      expect((await triage(user, { priority: "high" })).rows).toHaveLength(1);
      await triage(user, { priority: "none" });
    }
    // Hidden Assistants match no row; a Role without the Capability is refused.
    for (const user of [DENIED, LIMITED, OUTSIDER]) expect((await triage(user, { priority: "high" })).rows).toEqual([]);
    for (const user of [DATA_VIEWER, OPERATOR]) {
      await expect(triage(user, { priority: "high" })).rejects.toThrow(/cannot triage/);
      await expect(as(user, `update public.conversations set triage_status = 'closed' where id = 'tri-conv'`)).rejects.toThrow(/cannot triage/);
    }
    expect(await row()).toMatchObject({ triage_priority: "none", triage_status: null });
  });

  it("lets inbox:operate alone take a Conversation over, which opens and assigns it", async () => {
    await as(
      OPERATOR,
      `update public.conversations set operator_state = 'held', operator_member_id = $1, operator_name = 'Op' where id = 'tri-conv'`,
      [OPERATOR]
    );
    expect(await row()).toMatchObject({ triage_status: "open", triage_assignee_id: OPERATOR, triage_assigned_by: OPERATOR });
    // Held: a close leaves it out, whoever asks.
    expect((await triage(EDITOR, { status: "closed" })).rows).toEqual([]);
  });

  it("keeps a Teammate's internal chat and a new row without any", async () => {
    await as(EDITOR, `update public.conversations set triage_status = 'open' where id = 'tri-mate-conv'`);
    expect((await row("tri-mate-conv")).triage_status).toBeNull();
    await asSystem(
      `insert into public.conversations (id, assistant_id, subject_type, subject_id, triage_status, triage_priority) values ('tri-new', 'tri-asst', 'visitor', 'v3', 'closed', 'high')`
    );
    expect(await row("tri-new")).toMatchObject({ triage_status: null, triage_priority: "none" });
  });
});

describe("what a caller may write", () => {
  it("refuses a Label or an assignee of another Organization", async () => {
    await expect(triage(EDITOR, { addLabelIds: ["tri-foreign-label"] })).rejects.toThrow(/label does not belong/);
    await expect(triage(EDITOR, { assigneeId: OUTSIDER })).rejects.toThrow(/not a member/);
    expect((await triage(EDITOR, { addLabelIds: ["tri-label"], assigneeId: COLLEAGUE })).rows).toHaveLength(1);
  });

  it("writes the times and the assigner itself", async () => {
    await as(
      EDITOR,
      `update public.conversations set triage_status = 'open', triage_opened_at = '2000-01-01', triage_assignee_id = $1,
         triage_assigned_at = '2000-01-01', triage_assigned_by = $2 where id = 'tri-conv'`,
      [COLLEAGUE, COLLEAGUE]
    );
    const written = await row();
    expect(written.triage_assigned_by).toBe(EDITOR);
    expect((written.triage_opened_at as Date).getFullYear()).toBeGreaterThan(2000);
    expect((written.triage_assigned_at as Date).getFullYear()).toBeGreaterThan(2000);
    await as(EDITOR, `update public.conversations set triage_opened_at = '2000-01-01', triage_assigned_by = $1 where id = 'tri-conv'`, [COLLEAGUE]);
    expect(await row()).toMatchObject({ triage_opened_at: written.triage_opened_at, triage_assigned_by: EDITOR });
  });

  it("moves neither the list nor the retention clock", async () => {
    await asSystem(`update public.conversations set updated_at = '2026-01-01' where id = 'tri-conv'`);
    await triage(EDITOR, { status: "open", priority: "high" });
    expect((await row()).updated_at).toEqual(new Date("2026-01-01"));
  });
});

describe("what happens by itself", () => {
  it("reopens on a Visitor message whoever inserts it, and on no other", async () => {
    await triage(EDITOR, { status: "closed" });
    for (const role of ["assistant", "system", "operator"]) {
      await asSystem(`insert into public.messages (id, conversation_id, role, content) values ($1, 'tri-conv', $2, '[]')`, [randomUUID(), role]);
      expect((await row()).triage_status).toBe("closed");
    }
    await asSystem(`insert into public.messages (id, conversation_id, role, content) values ($1, 'tri-conv', 'user', '[]')`, [randomUUID()]);
    expect((await row()).triage_status).toBe("open");
  });

  it("unassigns a Member who leaves and drops a deleted Label", async () => {
    await triage(EDITOR, { addLabelIds: ["tri-label"], assigneeId: COLLEAGUE });
    await asSystem(`delete from public.organization_members where user_id = $1`, [COLLEAGUE]);
    await asSystem(`delete from public.task_labels where id = 'tri-label'`);
    expect(await row()).toMatchObject({ triage_status: "open", triage_assignee_id: null, triage_assigned_at: null, triage_label_ids: [] });
  });

  it("survives the deletion of the account that assigned it", async () => {
    await triage(EDITOR, { assigneeId: VIEWER });
    await asSystem(`delete from auth.users where id = $1`, [EDITOR]);
    expect(await row()).toMatchObject({ triage_assignee_id: VIEWER, triage_assigned_by: null });
  });
});

it("is closed to anonymous callers", async () => {
  const { rows } = await pg.query<{ ok: boolean }>(
    `select has_function_privilege('anon', 'public.triage_conversations(text[], jsonb, uuid)', 'execute') as ok`
  );
  expect(rows[0]!.ok).toBe(false);
});
