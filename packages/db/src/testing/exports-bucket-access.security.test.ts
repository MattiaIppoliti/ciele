import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { queryAs } from "./acting-as";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Export files are read by the server alone (20261226160000). A Member's own
 * session used to reach every file of the Organization in Storage, whatever the
 * Role, past the download route's Capability check and its ledger.
 */

const ORG = randomUUID();
const OWNER = randomUUID();
const VIEWER = randomUUID();
const EXPORT_FILE = `org/${ORG}/exports/${randomUUID()}.csv`;

describe("analytics-exports bucket (supabase)", () => {
  let pg: PGlite;

  const objectsSeenBy = async (userId: string, bucket: string) =>
    (await queryAs<{ name: string }>(pg, userId, `select name from storage.objects where bucket_id = $1`, [bucket]))
      .rows.map((row) => row.name);

  beforeAll(async () => {
    pg = await createSchemaLoadedPglite();
    // What Supabase grants out of band, so a refusal below is a policy's.
    await pg.exec(`
      grant usage on schema public, private, auth, storage to authenticated;
      grant execute on all functions in schema auth, storage to authenticated;
      grant select on all tables in schema public to authenticated;
      grant select, insert, update, delete on all tables in schema storage to authenticated;
    `);
    for (const id of [OWNER, VIEWER]) {
      await pg.query(`insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')`, [id, `${id}@exports.example`]);
    }
    await pg.query(`insert into public.organizations (id, name) values ($1, 'Exports Org')`, [ORG]);
    for (const [user, role] of [[OWNER, "owner"], [VIEWER, "viewer"]] as const) {
      await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, $3)`, [ORG, user, role]);
    }
    await pg.query(`insert into storage.objects (bucket_id, name) values ('analytics-exports', $1)`, [EXPORT_FILE]);
  });

  afterAll(async () => {
    await pg?.close();
  });

  it("shows no export file to a Member's own session, an Owner's included", async () => {
    expect(await objectsSeenBy(VIEWER, "analytics-exports")).toEqual([]);
    expect(await objectsSeenBy(OWNER, "analytics-exports")).toEqual([]);
  });

  it("refuses a Member who writes or removes an export file", async () => {
    await expect(
      queryAs(pg, OWNER, `insert into storage.objects (bucket_id, name) values ('analytics-exports', $1)`, [EXPORT_FILE])
    ).rejects.toThrow(/row-level security/);
    await queryAs(pg, OWNER, `delete from storage.objects where bucket_id = 'analytics-exports'`);
    // The server, which RLS does not hold, still finds the file.
    const { rows } = await pg.query<{ name: string }>(`select name from storage.objects where bucket_id = 'analytics-exports'`);
    expect(rows.map((row) => row.name)).toEqual([EXPORT_FILE]);
  });
});
