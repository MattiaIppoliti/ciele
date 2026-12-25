import type { PGlite, Results } from "@electric-sql/pglite";

/**
 * Asking the schema-loaded Postgres the way PostgREST does: as the
 * `authenticated` role, with the caller's id in the JWT claim.
 *
 * The harness connects as a superuser, which bypasses every policy, so a test
 * about access has to step down to `authenticated` first. The role is always
 * put back, a refused statement included: a leaked role would make the next
 * case fail, or worse pass, for a reason that is not its own.
 *
 * Supabase grants table and schema privileges out of band, so the migrations
 * never do. A test grants what it needs before it asks, or it meets
 * "permission denied" and never reaches a policy.
 */
export async function actingAs<T>(
  pg: PGlite,
  userId: string,
  work: () => Promise<T>
): Promise<T> {
  await pg.query(`select set_config('request.jwt.claim.sub', $1, false)`, [userId]);
  await pg.exec("set role authenticated");
  try {
    return await work();
  } finally {
    await pg.exec("reset role");
  }
}

/** One statement as `userId`. */
export function queryAs<Row = unknown>(
  pg: PGlite,
  userId: string,
  sql: string,
  params: unknown[] = []
): Promise<Results<Row>> {
  return actingAs(pg, userId, () => pg.query<Row>(sql, params));
}
