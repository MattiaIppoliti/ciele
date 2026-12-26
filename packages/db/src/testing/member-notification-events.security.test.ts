import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { NOTIFICATION_EVENTS, collapseNotifications } from "@agent-hub/core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createSupabaseDb } from "../supabase";
import type { Db } from "../types";
import { queryAs } from "./acting-as";
import { createPgliteSupabaseClient } from "./postgrest-shim";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Who hears about what (20261228133000_member_notification_events.sql): the
 * triggers pick the recipients, so they are asserted against the real schema.
 */

const ORG = randomUUID();
const [OWNER, ADMIN, EDITOR, WATCHER, VIEWER] = [randomUUID(), randomUUID(), randomUUID(), randomUUID(), randomUUID()];
const names = new Map<string, string>([[OWNER, "owner"], [ADMIN, "admin"], [EDITOR, "editor"], [WATCHER, "watcher"], [VIEWER, "viewer"]]);
let pg: PGlite;
let db: Db;
const as = <Row = unknown>(user: string, sql: string, params: unknown[] = []) => queryAs<Row>(pg, user, sql, params);
const raise = (sourceKey: string | null = null) =>
  db.raiseAlert(ORG, { type: "system", title: "Broken", detail: "", ...(sourceKey ? { sourceKey } : {}) });

interface Row {
  id: string;
  recipient_id: string;
  event: string;
  in_app: boolean;
  email_due_at: Date | null;
  read_at: Date | null;
}
const notices = async (column: string, id: string) =>
  (await pg.query<Row>(`select * from public.member_notifications where ${column} = $1`, [id])).rows;
const heard = async (column: string, id: string) =>
  (await notices(column, id)).map((row) => `${names.get(row.recipient_id)}:${row.event}`).sort();

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.exec(`
    grant usage on schema public, private, auth to authenticated;
    grant execute on all functions in schema auth to authenticated;
    grant select, insert, update, delete on all tables in schema public to authenticated;
  `);
  db = createSupabaseDb(createPgliteSupabaseClient(pg, { id: OWNER, email: "owner@notice-test.example" }));
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Notice Org')`, [ORG]);
  for (const [id, role] of [[OWNER, "owner"], [ADMIN, "admin"], [EDITOR, "editor"], [WATCHER, "viewer"], [VIEWER, "viewer"]] as const) {
    await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${id}@notice-test.example`]);
    await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [ORG, id, role]);
  }
  const role = await pg.query<{ id: string }>(
    `insert into public.org_roles (organization_id, name, capabilities) values ($1, 'Alert keeper', $2) returning id`,
    [ORG, ["alerts:view", "alerts:edit"]]
  );
  await pg.query(`update public.organization_members set role_id = $1 where user_id = $2`, [role.rows[0]!.id, WATCHER]);
  await pg.query(`insert into public.assistants (id, title, organization_id) values ('nt-asst', 'A', $1)`, [ORG]);
  await pg.query(`insert into public.conversations (id, assistant_id, subject_type, subject_id) values ('nt-conv', 'nt-asst', 'visitor', 'v')`);
  await pg.query(`insert into public.teammates (id, organization_id, name) values ('nt-mate', $1, 'Nora')`, [ORG]);
  await pg.query(`insert into public.teammates (id, organization_id, name, system_kind) values ('nt-ciele', $1, 'Ciele AI', 'ciele_ai')`, [ORG]);
  await pg.query(
    `insert into public.teammate_routines (id, organization_id, teammate_id, instruction, cadence, created_by)
     values ('nt-routine', $1, 'nt-mate', 'Look', 'daily', $2)`,
    [ORG, VIEWER]
  );
}, 180_000);
afterAll(async () => {
  await pg?.close();
});

it("keeps the SQL defaults equal to packages/core", async () => {
  for (const event of NOTIFICATION_EVENTS) {
    const { rows } = await pg.query<{ app: boolean; email: boolean }>(
      `select private.notification_channel($1, $2, $3, 'in_app') as app, private.notification_channel($1, $2, $3, 'email') as email`,
      [ORG, OWNER, event.key]
    );
    expect(rows[0], event.key).toEqual({ app: event.inApp, email: event.email });
  }
});

it("follows a Member's switch, except the locked one, and a daily cadence", async () => {
  await as(EDITOR, `insert into public.notification_preferences (id, organization_id, user_id, email_cadence, channels)
    values ('nt-prefs', $1, $2, 'daily', '{"visitor_waiting":{"in_app":false},"conversation_given":{"in_app":false},"alerts":{"email":"yes"}}')`, [ORG, EDITOR]);
  const insert = async (kind: string) =>
    (await pg.query<Row>(
      `insert into public.member_notifications (id, organization_id, recipient_id, kind, conversation_id) values ($1, $2, $3, $4, 'nt-conv') returning *`,
      [randomUUID(), ORG, EDITOR, kind]
    )).rows[0]!;
  expect(await insert("conversation_assigned")).toMatchObject({ in_app: true, email_due_at: null });
  const given = await insert("conversation_given");
  expect(given.in_app).toBe(false);
  // 02:30 UTC, today or tomorrow.
  expect(given.email_due_at!.toISOString()).toMatch(/T02:30:00\.000Z$/);
  expect(given.email_due_at!.getTime()).toBeGreaterThan(Date.now());
  const job = await pg.query(`select 1 from public.background_jobs where id = $1`, [
    `member-mail:${ORG}:${EDITOR}:day:${given.email_due_at!.toISOString().slice(0, 10)}`,
  ]);
  expect(job.rows).toHaveLength(1);
  await pg.query(`delete from public.notification_preferences where id = 'nt-prefs'`);
});

it("tells whoever may resolve an Alert, once per key and day, and reads it on resolve", async () => {
  const alert = await raise("nt:broken");
  expect(await heard("alert_id", alert.id)).toEqual(["admin:alerts", "editor:alerts", "owner:alerts", "watcher:alerts"]);
  await db.resolveAlert(alert.id, OWNER);
  expect((await notices("alert_id", alert.id)).every((row) => row.read_at)).toBe(true);
  expect(await heard("alert_id", (await raise("nt:broken")).id)).toEqual([]);
});

it("tells a Routine's author under their own event, and nobody twice", async () => {
  expect(await heard("alert_id", (await raise("routine:nt-routine")).id)).toEqual([
    "admin:alerts", "editor:alerts", "owner:alerts", "viewer:routine_failed", "watcher:alerts",
  ]);
});

it("raises the Alert even when its notices fail", async () => {
  await pg.exec(`alter table public.member_notifications add constraint nt_broken check (kind <> 'alert_raised') not valid`);
  try {
    const alert = await raise();
    expect(alert.status).toBe("active");
    expect(await notices("alert_id", alert.id)).toEqual([]);
    expect((await db.resolveAlert(alert.id)).status).toBe("resolved");
  } finally {
    await pg.exec(`alter table public.member_notifications drop constraint nt_broken`);
  }
});

it("asks the requester for an approval, or the Owners and Admins of an unattended one", async () => {
  const ask = async (teammateId: string, requestedBy: string | null) =>
    (await db.table("actionApprovals").insert({
      organizationId: ORG, conversationId: "nt-conv", teammateId, requestedBy, operation: "improvements.create",
      input: {}, label: "Create an improvement", reversibility: null, reason: "unsure", backend: null, calibrated: null,
      confidence: {}, mapVersion: 1, expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    })).id;
  const own = await ask("nt-mate", VIEWER);
  expect(await heard("approval_id", own)).toEqual(["viewer:approval_waiting"]);
  const [row] = await notices("approval_id", own);
  // Ten minutes, for whoever approves it in the chat.
  expect(row!.email_due_at!.getTime()).toBeGreaterThan(Date.now() + 9 * 60_000);
  await db.decideActionApproval(own, { status: "approved", decidedBy: VIEWER, decidedByName: "Vi", decidedAt: new Date().toISOString() } as Parameters<Db["decideActionApproval"]>[1]);
  expect((await notices("approval_id", own))[0]!.read_at).not.toBeNull();
  expect(await heard("approval_id", await ask("nt-mate", null))).toEqual(["admin:approval_waiting", "owner:approval_waiting"]);
  expect(await heard("approval_id", await ask("nt-ciele", VIEWER))).toEqual([]);
});

it("stamps who asked for an export, whatever the row says, and tells them it is ready", async () => {
  await as(EDITOR, `insert into public.export_jobs (id, organization_id, kind, format, params, requested_by)
    values ('nt-export', $1, 'insights_overview', 'csv', '{}', $2)`, [ORG, OWNER]);
  await as(EDITOR, `update public.export_jobs set requested_by = $1 where id = 'nt-export'`, [OWNER]);
  await db.updateExportJob("nt-export", { status: "done", storagePath: "x.csv" });
  expect(await heard("export_job_id", "nt-export")).toEqual(["editor:export_ready"]);
  await db.updateExportJob("nt-export", { status: "done", storagePath: "x.csv" });
  expect(await heard("export_job_id", "nt-export")).toHaveLength(1);
});

it("leaves the email of a scheduled export to its schedule", async () => {
  await pg.query(
    `insert into public.export_schedules (id, organization_id, name, kind, format, cadence, hour, recipient_member_ids)
     values ('nt-schedule', $1, 'Weekly', 'insights_overview', 'csv', '{"kind":"weekly","weekday":1}', 8, $2)`,
    [ORG, [WATCHER]]
  );
  await pg.query(`insert into public.notification_preferences (id, organization_id, user_id, channels) values ('nt-w', $1, $2, '{"export_ready":{"email":true}}')`, [ORG, WATCHER]);
  // Nobody is signed in when a schedule runs.
  await pg.query(`select set_config('request.jwt.claim.sub', '', false)`);
  const job = await db.createExportJob(ORG, { kind: "insights_overview", format: "csv", params: { scheduleId: "nt-schedule" } });
  await db.updateExportJob(job.id, { status: "done", storagePath: "y.csv" });
  expect(await heard("export_job_id", job.id)).toEqual(["watcher:export_ready"]);
  expect((await notices("export_job_id", job.id))[0]!.email_due_at).toBeNull();
});

it("tells the desk's operators about a clock when nobody holds the Conversation, once under overlap", async () => {
  await pg.query(`insert into public.help_desks (id, organization_id, name) values ('nt-desk', $1, 'Desk')`, [ORG]);
  await db.table("helpDeskOperators").insert({ organizationId: ORG, helpDeskId: "nt-desk", memberId: EDITOR, capacity: 3 } as never);
  await db.startResponseTargets([{
    organizationId: ORG, conversationId: "nt-conv", helpDeskId: "nt-desk", kind: "first_reply",
    startedAt: "2026-01-01T10:00:00.000Z", warnAt: "2026-01-01T10:45:00.000Z", dueAt: "2026-01-01T11:00:00.000Z",
  }]);
  const now = "2026-01-01T12:00:00.000Z";
  const raised = await Promise.all([db.raiseResponseTargetNotices(ORG, now), db.raiseResponseTargetNotices(null, now)]);
  // Found late, it says only that.
  expect(raised[0] + raised[1]).toBe(1);
  const { rows } = await pg.query<Row & { kind: string }>(`select * from public.member_notifications where event = 'target_warning'`);
  expect(rows.map((row) => [row.kind, names.get(row.recipient_id)])).toEqual([["response_target_missed", "editor"]]);
  await expect(as(OWNER, `select public.raise_response_target_notices($1, now())`, [ORG])).rejects.toThrow(/permission denied/);
});

it("shows a bulk assignment as one line", async () => {
  for (const id of ["nt-a", "nt-b", "nt-c"]) {
    await pg.query(`insert into public.conversations (id, assistant_id, subject_type, subject_id) values ($1, 'nt-asst', 'visitor', 'v')`, [id]);
  }
  await pg.query(
    `insert into public.member_notifications (id, organization_id, recipient_id, kind, conversation_id, actor_member_id)
     select 'nt-bulk-' || c.id, $1, $2, 'conversation_given', c.id, $3 from public.conversations c where c.id in ('nt-a', 'nt-b', 'nt-c')`,
    [ORG, ADMIN, OWNER]
  );
  const rows = await db.table("memberNotifications").list({ recipientId: ADMIN, kind: "conversation_given" });
  expect(collapseNotifications(rows).map((line) => line.count)).toEqual([3]);
});

it("is written and re-addressed by no Member", async () => {
  await expect(
    as(ADMIN, `insert into public.member_notifications (id, organization_id, recipient_id, kind, conversation_id) values ('nt-forged', $1, $2, 'conversation_given', 'nt-conv')`, [ORG, ADMIN])
  ).rejects.toThrow(/row-level security/);
  for (const change of ["event = 'alerts'", "in_app = false", "email_due_at = null", "conversation_id = 'nt-conv'"]) {
    await expect(as(ADMIN, `update public.member_notifications set ${change} where id = 'nt-bulk-nt-a'`), change).rejects.toThrow(/only changes how/);
  }
  await as(ADMIN, `update public.member_notifications set read_at = now() where id = 'nt-bulk-nt-a'`);
});

it("refuses a kind that points at the wrong thing", async () => {
  await expect(
    pg.query(`insert into public.member_notifications (id, organization_id, recipient_id, kind, conversation_id) values ('nt-x', $1, $2, 'alert_raised', 'nt-conv')`, [ORG, ADMIN])
  ).rejects.toThrow(/target_check/);
});
