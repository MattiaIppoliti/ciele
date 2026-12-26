import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { createSupabaseDb } from "../supabase";
import type { Db } from "../types";
import { createPgliteSupabaseClient } from "./postgrest-shim";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

let pg: PGlite;
let db: Db;
let organizationId: string;
const user = { id: randomUUID(), email: "starters-lag@example.com" };

beforeAll(async () => {
  pg = await createSchemaLoadedPglite({ stopBefore: "20261230110000_teammate_starters.sql" });
  await pg.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,'{}')", [user.id, user.email]);
  await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [user.id]);
  db = createSupabaseDb(createPgliteSupabaseClient(pg, user));
  organizationId = await db.createOrganization("Starters schema lag");
}, 180_000);
afterAll(async () => {
  await pg?.close();
});

// The retry must keep `action_ceiling`: this database already has that column
// under its current name, so falling straight back to the old one would fail.
it("still creates a Teammate one migration behind, without its Starters", async () => {
  for (const starters of [undefined, ["What is late?"]]) {
    const teammate = await db.table("teammates").insert({ organizationId, ownerId: user.id, name: "Sam", starters });
    expect(teammate).toMatchObject({ name: "Sam", actionCeiling: "edit" });
    expect(teammate.starters ?? null).toBeNull();
  }
});
