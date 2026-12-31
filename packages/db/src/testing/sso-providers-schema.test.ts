import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/** `20261230150000_sso_oidc_providers` replaces the provider check by name. */

let pg: PGlite;

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

const connect = async (provider: string) => {
  const orgId = randomUUID();
  await pg.query(`insert into public.organizations (id, name) values ($1, 'SSO Org')`, [orgId]);
  return pg.query(`insert into public.sso_connections (organization_id, provider) values ($1, $2)`, [orgId, provider]);
};

describe("the sign-in provider check", () => {
  it.each(["entra", "okta", "auth0", "google", "clerk", "oidc", "workos"])("accepts %s", async (provider) => {
    await expect(connect(provider)).resolves.toBeTruthy();
  });

  it("refuses a provider nobody declared", async () => {
    await expect(connect("saml")).rejects.toThrow(/sso_connections_provider_check/);
  });
});
