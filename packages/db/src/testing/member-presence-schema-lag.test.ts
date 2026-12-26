import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db } from "../types";
import { createSupabaseDb } from "../supabase";
import { createPgliteSupabaseClient } from "./postgrest-shim";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

let pg: PGlite;
let db: Db;
const user = { id: randomUUID(), email: "presence-lag@example.com" };

beforeAll(async () => {
  pg = await createSchemaLoadedPglite({ stopBefore: "20261230140000_member_presence.sql" });
  await pg.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,'{}')", [user.id, user.email]);
  await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [user.id]);
  db = createSupabaseDb(createPgliteSupabaseClient(pg, user));
}, 180_000);
afterAll(async () => {
  await pg?.close();
});

it("shows nobody one migration behind, reads everyone as visible and still saves a name", async () => {
  const organizationId = await db.createOrganization("Presence schema lag");
  expect(await db.touchMemberPresence({ organizationId, memberId: user.id, kind: "conversation", id: "c" })).toEqual([]);
  expect((await db.getProfile())?.presenceVisible).toBe(true);
  expect((await db.updateProfile({ firstName: "Ada" })).firstName).toBe("Ada");
});
