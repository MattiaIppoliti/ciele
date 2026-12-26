import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * The rule against personal mail domains at sign-up, after
 * `20261226140100_signup_invited_addresses.sql`: a pending invitation that
 * has not expired vouches for its own address and no other, and `*` in the
 * exception list opens an install on purpose. Runs the real migrations.
 */

let pg: PGlite;
const ORG = randomUUID();

const signUp = (email: string) =>
  pg.query(
    "insert into auth.users (id, email, raw_user_meta_data) values ($1, $2, '{}')",
    [randomUUID(), email]
  );

const invite = (email: string, expires: string, accepted = false) =>
  pg.query(
    `insert into public.organization_invites
       (organization_id, email, role, token, expires_at, accepted_at)
     values ($1, $2, 'viewer', $3, now() + $4::interval, $5)`,
    [ORG, email, randomUUID(), expires, accepted ? new Date().toISOString() : null]
  );

const BLOCKED = /company or institution email/;

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.query(
    "insert into public.organizations (id, name) values ($1, 'Signup Invited')",
    [ORG]
  );
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

describe("sign-up with a personal address", () => {
  it("is refused with no invitation and no exception", async () => {
    await expect(signUp("nobody@gmail.com")).rejects.toThrow(BLOCKED);
  });

  it("is accepted for the address a pending invitation names, whatever its case", async () => {
    await invite("Invited@Gmail.com", "7 days");
    await expect(signUp("invited@gmail.com")).resolves.toBeTruthy();
  });

  it("needs the invitation only at sign-up: the account outlives it", async () => {
    // Accepted on purpose, and what the migration's comment says.
    await invite("revoked@gmail.com", "7 days");
    await signUp("revoked@gmail.com");
    await pg.query("delete from public.organization_invites where email = 'revoked@gmail.com'");
    const { rows } = await pg.query("select 1 from auth.users where email = 'revoked@gmail.com'");
    expect(rows).toHaveLength(1);
  });

  it("is refused for every other address on the same domain", async () => {
    await expect(signUp("neighbour@gmail.com")).rejects.toThrow(BLOCKED);
  });

  it("is refused once the invitation has expired", async () => {
    await invite("late@gmail.com", "-1 minute");
    await expect(signUp("late@gmail.com")).rejects.toThrow(BLOCKED);
  });

  it("is refused once the invitation was accepted", async () => {
    await invite("used@gmail.com", "7 days", true);
    await expect(signUp("used@gmail.com")).rejects.toThrow(BLOCKED);
  });

  it("is not opened by a link that names no address", async () => {
    await invite("", "7 days");
    await expect(signUp("anyone@outlook.com")).rejects.toThrow(BLOCKED);
  });

  it("is accepted for every address once the operator lists *", async () => {
    await pg.query("insert into private.signup_email_exceptions (email) values ('*')");
    await expect(signUp("operator@gmail.com")).resolves.toBeTruthy();
    await pg.query("delete from private.signup_email_exceptions where email = '*'");
    await expect(signUp("after@gmail.com")).rejects.toThrow(BLOCKED);
  });

  it("still cannot be called as a function by a signed-in or anonymous caller", async () => {
    const { rows } = await pg.query<{ anon: boolean; authenticated: boolean }>(
      `select has_function_privilege('anon', 'public.reject_consumer_email_domains()', 'execute') as anon,
              has_function_privilege('authenticated', 'public.reject_consumer_email_domains()', 'execute') as authenticated`
    );
    expect(rows[0]).toEqual({ anon: false, authenticated: false });
  });
});
