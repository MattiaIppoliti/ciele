import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * `stage_source_ingest_job` is SECURITY DEFINER, so its own check is the whole
 * of what stands between a session and a Source's text (20261226160100). It
 * follows `private.can_write_source`: write access on every Assistant the
 * Source answers for, or the Organization-level Capability as before.
 */

const ORG = randomUUID();
const FRONT = "stage-front";
const BACK = "stage-back";
const COLLECTION = "stage-collection";
const OWN = "stage-own"; // answers for FRONT alone
const SHARED = "stage-shared"; // answers for FRONT and BACK
const LIBRARY = "stage-library"; // answers for nothing

const EDITOR = randomUUID(); // Organization Editor
const RAISED = randomUUID(); // Organization Viewer, Editor on FRONT
const VIEWER = randomUUID(); // Organization Viewer, no Role on an Assistant
const DENIED = randomUUID(); // Organization Viewer, denied on FRONT

describe("stage_source_ingest_job as authenticated (supabase)", () => {
  let pg: PGlite;
  let job = 0;

  const stage = (userId: string, sourceId: string, assistantId = FRONT) =>
    queryAs<{ version: number }>(
      pg,
      userId,
      `select public.stage_source_ingest_job($1, $2, $3, $4, 'text', now()) as version`,
      [`stage-job-${++job}`, sourceId, assistantId, COLLECTION]
    );
  const jobsFor = async (sourceId: string) =>
    (await pg.query<{ n: number }>(`select count(*)::int as n from public.background_jobs where source_id = $1`, [sourceId])).rows[0]!.n;

  beforeAll(async () => {
    pg = await createSchemaLoadedPglite();
    await pg.exec(`grant usage on schema public, private, auth to authenticated; grant execute on all functions in schema auth to authenticated;`);
    for (const id of [EDITOR, RAISED, VIEWER, DENIED]) {
      await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${id}@stage.example`]);
    }
    await pg.query(`insert into public.organizations (id, name) values ($1, 'Stage Org')`, [ORG]);
    for (const [user, role] of [[EDITOR, "editor"], [RAISED, "viewer"], [VIEWER, "viewer"], [DENIED, "viewer"]] as const) {
      await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [ORG, user, role]);
    }
    for (const id of [FRONT, BACK]) {
      await pg.query(`insert into public.assistants (id, title, organization_id) values ($1, $1, $2)`, [id, ORG]);
    }
    for (const [user, role] of [[RAISED, "editor"], [DENIED, "denied"]] as const) {
      await pg.query(`insert into public.assistant_access (assistant_id, user_id, role) values ($1, $2, $3)`, [FRONT, user, role]);
    }
    await pg.query(`insert into public.knowledge_collections (id, name, organization_id) values ($1, 'Library', $2)`, [COLLECTION, ORG]);
    for (const id of [OWN, SHARED, LIBRARY]) {
      await pg.query(`insert into public.sources (id, collection_id, name, kind, status) values ($1, $2, $1, 'file', 'ready')`, [id, COLLECTION]);
    }
    await pg.query(
      `insert into public.assistant_sources (assistant_id, source_id) values ($1, $3), ($1, $4), ($2, $4)`,
      [FRONT, BACK, OWN, SHARED]
    );
  }, 120_000);

  afterAll(async () => {
    await pg?.close();
  });

  it("accepts a Member raised to Editor on the only Assistant the Source answers for", async () => {
    await expect(stage(RAISED, OWN)).resolves.toBeTruthy();
    expect(await jobsFor(OWN)).toBe(1);
  });

  it("refuses that Member a Source shared with another Assistant, and one in the Library alone", async () => {
    await expect(stage(RAISED, SHARED)).rejects.toThrow(/Editor role/);
    await expect(stage(RAISED, LIBRARY)).rejects.toThrow();
    expect(await jobsFor(SHARED)).toBe(0);
    expect(await jobsFor(LIBRARY)).toBe(0);
  });

  it("refuses a Viewer and a Member denied on the Assistant", async () => {
    await expect(stage(VIEWER, OWN)).rejects.toThrow(/Editor role/);
    await expect(stage(DENIED, OWN)).rejects.toThrow(/Editor role/);
  });

  it("keeps an Organization Editor's reach", async () => {
    await expect(stage(EDITOR, SHARED)).resolves.toBeTruthy();
    expect(await jobsFor(SHARED)).toBe(1);
  });
});
