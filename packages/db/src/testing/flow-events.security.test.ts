import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { FLOW_EVENT_TYPES, OUTBOUND_WEBHOOK_EVENTS } from "@agent-hub/core";
import { afterAll, beforeAll, expect, it } from "vitest";
import { queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/** What 20261228150000_flow_events.sql promises beyond the shared contract. */

const ORG = randomUUID();
const OWNER = randomUUID();
let pg: PGlite;

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.exec("grant usage on schema public, private to authenticated");
  await pg.query("insert into public.organizations (id, name) values ($1, 'Event Org')", [ORG]);
  await pg.query("insert into auth.users (id, email, raw_user_meta_data) values ($1, 'owner@event-test.example', '{}')", [OWNER]);
  await pg.query("insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'owner')", [ORG, OWNER]);
  await pg.query("insert into public.assistants (id, title, organization_id) values ('ev-asst', 'A', $1)", [ORG]);
  await pg.query("insert into public.conversations (id, assistant_id, subject_type, subject_id) values ('ev-conv', 'ev-asst', 'visitor', 'v')");
  await pg.query("insert into public.help_desks (id, organization_id, name) values ('ev-desk', $1, 'Desk')", [ORG]);
}, 180_000);
afterAll(async () => {
  await pg?.close();
});

const literals = (sql: string) => [...new Set([...sql.matchAll(/'([a-z_]+\.[a-z_]+)'/g)].map((match) => match[1]))].sort();

it("keeps the event lists in SQL equal to packages/core", async () => {
  const { rows } = await pg.query<{ definition: string }>(
    "select prosrc as definition from pg_proc where proname = 'queue_event_flows'"
  );
  const guard = /not in \(([^)]+)\)/.exec(rows[0]!.definition)![1]!;
  expect(literals(guard)).toEqual([...FLOW_EVENT_TYPES].sort());
  const check = await pg.query<{ definition: string }>(
    "select pg_get_constraintdef(oid) as definition from pg_constraint where conname = 'outbound_webhook_subscriptions_known_events'"
  );
  expect(literals(check.rows[0]!.definition)).toEqual(Object.keys(OUTBOUND_WEBHOOK_EVENTS).sort());
  const left = await pg.query(
    "select 1 from pg_constraint where conrelid = 'public.outbound_webhook_subscriptions'::regclass and contype = 'c' and pg_get_constraintdef(oid) like '%conversation.escalated%'"
  );
  expect(left.rows).toHaveLength(1);
});

it("lets no Member start a Flow with an event of their own", async () => {
  for (const call of ["private.queue_event_flows('{}'::jsonb)", `private.emit_outbound_webhook_event('${ORG}', 'improvement.created', '{}'::jsonb)`]) {
    await expect(queryAs(pg, OWNER, `select ${call}`)).rejects.toThrow(/permission denied/i);
  }
});

it("saves the escalation when the queue is broken", async () => {
  await pg.query(
    "insert into public.flows (id, assistant_id, name, trigger_kind, enabled) values ('ev-flow', 'ev-asst', 'F', 'internal_event', true)"
  );
  await pg.exec("alter table public.background_jobs add constraint broken_for_test check (kind <> 'run_event_flow') not valid");
  try {
    await pg.query(
      `update public.conversations set metadata = '{"escalated": true, "escalationHelpDeskId": "ev-desk"}' where id = 'ev-conv'`
    );
    const { rows } = await pg.query<{ escalated: string }>("select metadata ->> 'escalated' as escalated from public.conversations where id = 'ev-conv'");
    expect(rows).toEqual([{ escalated: "true" }]);
    expect((await pg.query("select 1 from public.background_jobs where kind = 'run_event_flow'")).rows).toEqual([]);
  } finally {
    await pg.exec("alter table public.background_jobs drop constraint broken_for_test");
  }
});
