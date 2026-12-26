import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { randomUUID } from "node:crypto";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { normalizeAllowedDomains } from "@agent-hub/core";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * `20261226150000_normalise_allowed_domains` rewrites stored allowed domains
 * to the host names the Widget's origin check compares. Runs the real file
 * against rows seeded after the chain, which is what an upgrade does to an
 * existing database; the file changes only rows that differ, so running it
 * again is the idempotence check.
 */

const MIGRATION = fileURLToPath(
  new URL(
    "../../../../supabase/migrations/20261226150000_normalise_allowed_domains.sql",
    import.meta.url
  )
);

let pg: PGlite;
let orgId: string;

async function seed(id: string, domains: string[]): Promise<void> {
  await pg.query(
    `insert into public.assistants (id, title, organization_id, allowed_domains, updated_at)
     values ($1, $1, $2, $3, '2026-01-01T00:00:00Z')`,
    [id, orgId, domains]
  );
}

async function stored(id: string): Promise<{ domains: string[]; updatedAt: string }> {
  const { rows } = await pg.query<{ allowed_domains: string[]; updated_at: Date }>(
    `select allowed_domains, updated_at from public.assistants where id = $1`,
    [id]
  );
  return { domains: rows[0].allowed_domains, updatedAt: new Date(rows[0].updated_at).toISOString() };
}

const runMigration = () => pg.exec(readFileSync(MIGRATION, "utf8"));

const TYPED = [
  "https://www.School.edu/portal?x=1#top",
  "  campus.org  ",
  "*.Dept.School.edu",
  "http://localhost:3000",
  "user:pw@intranet.school.edu:8443/a",
  "www.school.edu",
  "",
  "127.0.0.1:8080/",
  "last-port.example:65535",
  "no-port.example:",
  "zeros.example:000443",
];

/** One past the last port, and far past it: the application reads no host here. */
const BAD_PORTS = ["example.com:65536", "https://example.com:99999/", "example.com:123456"];

beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
  orgId = randomUUID();
  await pg.query(`insert into public.organizations (id, name) values ($1, 'Domains U')`, [orgId]);
  await seed("as-typed", TYPED);
  await seed("as-clean", ["school.edu", "campus.org"]);
  await seed("as-empty", []);
  await seed("as-blank", ["", "  "]);
  await seed("as-bad-port", BAD_PORTS);
  await seed("as-unreadable", ["my site.com", "bücher.example", "https://School.edu/"]);
  await runMigration();
}, 120_000);

afterAll(async () => {
  await pg?.close();
});

describe("the allowed-domains normalisation", () => {
  it("reduces every readable entry to the host name the application's parser gives", async () => {
    const expected = normalizeAllowedDomains(TYPED);
    expect(expected.invalid).toEqual([]);
    expect((await stored("as-typed")).domains).toEqual(expected.domains);
    expect(expected.domains).toEqual([
      "www.school.edu",
      "campus.org",
      "dept.school.edu",
      "localhost",
      "intranet.school.edu",
      "127.0.0.1",
      "last-port.example",
      "no-port.example",
      "zeros.example",
    ]);
  });

  it("leaves a list that is already host names, and an empty one, untouched", async () => {
    expect((await stored("as-clean")).domains).toEqual(["school.edu", "campus.org"]);
    expect((await stored("as-empty")).domains).toEqual([]);
  });

  it("empties a list of blank entries, which named no website", async () => {
    expect((await stored("as-blank")).domains).toEqual([]);
  });

  it("keeps an entry it cannot read as it was typed, for the application to read or name", async () => {
    expect((await stored("as-unreadable")).domains).toEqual(["my site.com", "bücher.example", "school.edu"]);
  });

  it("keeps an entry with a port that cannot exist, which the application refuses", async () => {
    expect(normalizeAllowedDomains(BAD_PORTS)).toEqual({ domains: [], invalid: BAD_PORTS });
    expect((await stored("as-bad-port")).domains).toEqual(BAD_PORTS);
  });

  it("changes nothing on a second run", async () => {
    const before = await pg.query(`select id, allowed_domains, xmin::text as version from public.assistants order by id`);
    await runMigration();
    const after = await pg.query(`select id, allowed_domains, xmin::text as version from public.assistants order by id`);
    expect(after.rows).toEqual(before.rows);
  });

  it("does not move updated_at", async () => {
    expect((await stored("as-typed")).updatedAt).toBe("2026-01-01T00:00:00.000Z");
  });
});
