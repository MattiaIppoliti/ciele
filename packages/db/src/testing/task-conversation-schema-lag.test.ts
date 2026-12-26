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
const user = { id: randomUUID(), email: "tasks-lag@example.com" };

beforeAll(async () => {
  pg = await createSchemaLoadedPglite({ stopBefore: "20261229140000_task_conversation.sql" });
  await pg.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,'{}')", [user.id, user.email]);
  await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [user.id]);
  db = createSupabaseDb(createPgliteSupabaseClient(pg, user));
  organizationId = await db.createOrganization("Tasks schema lag");
}, 180_000);
afterAll(async () => {
  await pg?.close();
});

it("still creates a Task one migration behind, without its Conversation", async () => {
  const project = await db.table("projects").insert({ organizationId, name: "Web", key: "WEB", createdBy: user.id });
  for (const conversationId of [undefined, "c-1"]) {
    const task = await db.table("tasks").insert({
      organizationId, projectId: project.id, seq: await db.nextTaskSeq(project.id), title: "Call back", rank: "V", conversationId,
    });
    expect(task).toMatchObject({ title: "Call back" });
    expect(task.conversationId ?? null).toBeNull();
  }
});
