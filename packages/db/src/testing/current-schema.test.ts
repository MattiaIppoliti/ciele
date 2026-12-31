import { mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, expect, it } from "vitest";
import type { PGlite } from "@electric-sql/pglite";
import { createSchemaLoadedPglite } from "./supabase-contract-harness";

/**
 * Keeps `supabase/current/` true. A function that several migrations rewrite
 * has its text in as many files, and only the last one runs. This writes down
 * what the whole chain leaves, one file per function, and every CHECK that a
 * migration dropped and stated again, so the next rewrite starts from the text
 * that runs and not from an older copy.
 *
 * **When this fails:** a migration changed one of them. Run
 * `UPDATE_CURRENT_SCHEMA=1 pnpm --filter @agent-hub/db exec vitest run src/testing/current-schema.test.ts`
 * and commit the result with the migration.
 */

const SUPABASE = fileURLToPath(new URL("../../../../supabase", import.meta.url));
const CURRENT = join(SUPABASE, "current");

let pg: PGlite;
beforeAll(async () => {
  pg = await createSchemaLoadedPglite();
}, 120_000);
afterAll(async () => {
  await pg?.close();
});

/** The names that more than one migration matches, lower case, `public.` when no schema is written. */
function restated(pattern: RegExp): string[] {
  const files = new Map<string, Set<string>>();
  for (const file of readdirSync(join(SUPABASE, "migrations")).filter((name) => name.endsWith(".sql"))) {
    const sql = readFileSync(join(SUPABASE, "migrations", file), "utf8").replace(/--[^\n]*/g, "");
    for (const match of sql.matchAll(pattern)) {
      const name = match[1]!.replaceAll('"', "").toLowerCase();
      files.set(name, (files.get(name) ?? new Set()).add(file));
    }
  }
  return [...files].filter(([, seen]) => seen.size > 1).map(([name]) => name).sort();
}

async function currentSchema(): Promise<Map<string, string>> {
  const functions = restated(/create\s+(?:or\s+replace\s+)?function\s+([\w."]+)/gi).map((name) =>
    name.includes(".") ? name : `public.${name}`
  );
  const { rows: bodies } = await pg.query<{ name: string; definition: string }>(
    `select n.nspname || '.' || p.proname as name, pg_get_functiondef(p.oid) as definition
       from pg_proc p join pg_namespace n on n.oid = p.pronamespace
      where p.prokind = 'f' and n.nspname || '.' || p.proname = any($1)
      order by 1, pg_get_function_identity_arguments(p.oid)`,
    [functions]
  );
  const { rows: checks } = await pg.query<{ name: string; owner: string; definition: string }>(
    `select conname as name, conrelid::regclass::text as owner, pg_get_constraintdef(oid) as definition
       from pg_constraint where contype = 'c' and conname = any($1) order by 2, 1`,
    [restated(/add\s+constraint\s+([\w"]+)\s+check/gi)]
  );
  const files = new Map<string, string>();
  for (const { name, definition } of bodies) {
    // One file per name: an overload is read beside its siblings.
    files.set(`${name}.sql`, `${files.get(`${name}.sql`) ?? ""}${definition.trimEnd()};\n`);
  }
  files.set(
    "checks.sql",
    checks
      .map(({ name, owner, definition }) =>
        // One value a line, so that adding one is a one-line diff.
        `alter table ${owner} add constraint ${name}\n  ${definition.replace(/, '/g, ",\n    '")};\n`
      )
      .join("\n")
  );
  return files;
}

it("supabase/current holds the text the migrations leave", async () => {
  const expected = await currentSchema();
  if (process.env.UPDATE_CURRENT_SCHEMA === "1") {
    rmSync(CURRENT, { recursive: true, force: true });
    mkdirSync(CURRENT);
    for (const [name, text] of expected) writeFileSync(join(CURRENT, name), text);
  }
  const written = new Map(readdirSync(CURRENT).map((name) => [name, readFileSync(join(CURRENT, name), "utf8")]));
  const stale = [...new Set([...expected.keys(), ...written.keys()])]
    .filter((name) => expected.get(name) !== written.get(name))
    .sort();
  expect(stale, "Run this test with UPDATE_CURRENT_SCHEMA=1 and commit supabase/current").toEqual([]);
});
