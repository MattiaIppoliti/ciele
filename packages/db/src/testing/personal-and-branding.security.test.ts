import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/** The shape checks on three jsonb columns a Member can write over PostgREST. */

let pg: PGlite;
const orgId = randomUUID();
const userId = randomUUID();

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Brand Org')`, [orgId]);
  await pg.query(`insert into auth.users (id, email) values ($1, 'ada@example.test')`, [userId]);
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

it("holds a sidebar to a small object, or none", async () => {
  const set = (value: string | null) => pg.query(`update public.profiles set sidebar_preferences = $1::jsonb where id = $2`, [value, userId]);
  await expect(set('{"hidden":["inbox"]}')).resolves.toBeTruthy();
  await expect(set(null)).resolves.toBeTruthy();
  await expect(set('["inbox"]')).rejects.toThrow(/profiles_sidebar_preferences_shape/);
  await expect(set(JSON.stringify({ hidden: ["x".repeat(5000)] }))).rejects.toThrow(/profiles_sidebar_preferences_shape/);
});

it("holds a Dashboard to a small object, or none, on the person's own row", async () => {
  const other = randomUUID();
  await pg.query(`insert into auth.users (id, email) values ($1, 'bob@example.test')`, [other]);
  const set = (value: string | null) => pg.query(`update public.profiles set dashboard_preferences = $1::jsonb where id = $2`, [value, userId]);
  await expect(set('{"cards":[{"id":"alerts","size":"small"}]}')).resolves.toBeTruthy();
  await expect(set(null)).resolves.toBeTruthy();
  await expect(set('["alerts"]')).rejects.toThrow(/profiles_dashboard_preferences_shape/);
  await expect(set(JSON.stringify({ cards: ["x".repeat(5000)] }))).rejects.toThrow(/profiles_dashboard_preferences_shape/);

  await pg.exec(`grant usage on schema public, private to authenticated; grant select, update on public.profiles to authenticated; grant select on public.organization_members to authenticated;`);
  await pg.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId]);
  await pg.exec(`set role authenticated`);
  try {
    const mine = await pg.query(`update public.profiles set dashboard_preferences = '{"cards":[]}' where id = $1 returning id`, [userId]);
    expect(mine.rows).toHaveLength(1);
    const theirs = await pg.query(`update public.profiles set dashboard_preferences = '{"cards":[]}' where id = $1 returning id`, [other]);
    expect(theirs.rows).toHaveLength(0);
  } finally {
    await pg.exec(`reset role`);
  }
});

it("starts every Organization without branding, and holds it to an object", async () => {
  const { rows } = await pg.query<{ branding: unknown }>(`select branding from public.organizations where id = $1`, [orgId]);
  expect(rows[0]?.branding).toEqual({});
  await expect(pg.query(`update public.organizations set branding = '"x"'::jsonb where id = $1`, [orgId])).rejects.toThrow(/organizations_branding_object/);
});

it("lets only who may edit the Organization change its branding", async () => {
  const viewer = randomUUID();
  const owner = randomUUID();
  await pg.query(`insert into auth.users (id, email) values ($1, 'viewer@example.test'), ($2, 'owner@example.test')`, [viewer, owner]);
  await pg.query(`insert into public.organization_members (organization_id, user_id, role) values ($1, $2, 'viewer'), ($1, $3, 'owner')`, [orgId, viewer, owner]);
  await pg.exec(`grant usage on schema public, private to authenticated; grant select, update on public.organizations to authenticated; grant select on public.organization_members to authenticated;`);
  const updateAs = async (id: string) => {
    await pg.query(`select set_config('request.jwt.claim.sub', $1, false)`, [id]);
    await pg.exec(`set role authenticated`);
    try {
      return (await pg.query(`update public.organizations set branding = '{"enabled":true}'::jsonb where id = $1 returning id`, [orgId])).rows.length;
    } finally {
      await pg.exec(`reset role`);
    }
  };
  expect(await updateAs(viewer)).toBe(0);
  expect(await updateAs(owner)).toBe(1);
});
