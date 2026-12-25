import { randomUUID } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, expect, it } from "vitest";
import { actingAs, queryAs } from "./acting-as";

let pg: PGlite;
const alice = randomUUID();
const bob = randomUUID();

beforeAll(async () => {
  pg = new PGlite();
  await pg.exec(`
    create role authenticated;
    create table notes (owner uuid);
    alter table notes enable row level security;
    create policy own on notes
      using (owner = current_setting('request.jwt.claim.sub', true)::uuid);
    grant select, insert on notes to authenticated;
  `);
  await pg.query(`insert into notes values ($1), ($2)`, [alice, bob]);
}, 60_000);
afterAll(async () => pg?.close());

const currentRole = async () =>
  (await pg.query<{ role: string }>(`select current_user::text as role`)).rows[0]!.role;

it("meets the policies as the named user", async () => {
  expect((await queryAs(pg, alice, `select owner from notes`)).rows).toEqual([{ owner: alice }]);
  expect((await queryAs(pg, bob, `select owner from notes`)).rows).toEqual([{ owner: bob }]);
});

it("puts the role back, a refused statement included", async () => {
  const before = await currentRole();
  await expect(queryAs(pg, alice, `insert into notes values ($1)`, [bob])).rejects.toThrow(
    /row-level security/
  );
  expect(await currentRole()).toBe(before);
  await expect(
    actingAs(pg, alice, async () => {
      expect(await currentRole()).toBe("authenticated");
      throw new Error("the case failed");
    })
  ).rejects.toThrow("the case failed");
  expect(await currentRole()).toBe(before);
});
