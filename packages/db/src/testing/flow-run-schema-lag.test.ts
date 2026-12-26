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
const user = { id: randomUUID(), email: "runs-lag@example.com" };

beforeAll(async () => {
  pg = await createSchemaLoadedPglite({ stopBefore: "20261228130000_flow_runs.sql" });
  await pg.query("insert into auth.users(id,email,raw_user_meta_data) values ($1,$2,'{}')", [user.id, user.email]);
  await pg.query("select set_config('request.jwt.claim.sub',$1,false)", [user.id]);
  db = createSupabaseDb(createPgliteSupabaseClient(pg, user));
  organizationId = await db.createOrganization("Runs schema lag");
}, 180_000);
afterAll(async () => {
  await pg?.close();
});

it("still records an HTTP run one migration behind, and sweeps nothing", async () => {
  const assistant = await db.createAssistant(organizationId, { title: "A" });
  await db.table("httpFlowRuns").insert({
    organizationId, assistantId: assistant.id, flowId: "f", publicationId: null, trigger: "http_request", state: "failed",
    steps: [{ path: "0", type: "api_request", state: "failed", durationMs: 1 }], conversationId: null,
    finishedAt: new Date().toISOString(), method: "POST", status: 500, ran: ["api_request"],
    failedAction: "api_request", failedMessage: "The server answered 500.", durationMs: 1,
  });
  expect(await db.table("httpFlowRuns").list({ flowId: "f" })).toMatchObject([{ method: "POST", status: 500, failedAction: "api_request" }]);
  expect(await db.purgeExpiredFlowRuns(new Date().toISOString())).toBe(0);
});
