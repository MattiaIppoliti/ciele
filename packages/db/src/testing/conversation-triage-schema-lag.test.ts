import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { Db } from "../types";
import { createSupabaseDb } from "../supabase";
import { createPgliteSupabaseClient } from "./postgrest-shim";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

let pg: PGlite;
let db: Db;
let organizationId: string;
const user = { id: randomUUID(), email: "triage-lag@example.com" };

beforeAll(async () => {
  pg = await createSchemaLoadedPglite({ stopBefore: "20261227140000_conversation_triage.sql" });
  await pg.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,'{}')", [user.id, user.email]);
  await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [user.id]);
  db = createSupabaseDb(createPgliteSupabaseClient(pg, user));
  organizationId = await db.createOrganization("Triage schema lag");
}, 180_000);
afterAll(async () => {
  await pg?.close();
});

it("keeps the Inbox usable one migration behind, and says that the filters are not there", async () => {
  const assistant = await db.createAssistant(organizationId, { title: "A" });
  const { id } = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "v" });
  await db.updateConversationMetadata(id, { flaggedAnswer: true });
  expect((await db.getConversation(id))?.triage).toBeUndefined();
  const page = await db.getInboxPage(organizationId, {});
  expect(page.conversations.map((row) => row.id)).toEqual([id]);
  for (const flaggedAnswer of [undefined, true]) {
    expect(await db.getInboxPage(organizationId, { status: "open", flaggedAnswer })).toMatchObject({
      conversations: [],
      triageAvailable: false,
    });
  }
});
