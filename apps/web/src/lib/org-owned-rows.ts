import type { Db } from "@agent-hub/db";

/**
 * Rows of one Organization, read on the system Db.
 *
 * The operation ports run on a Db that bypasses RLS, so nothing below them
 * stops a row of another Organization. This module is that check: it is bound
 * to one Organization, and a foreign row reads exactly like a missing one. A
 * port that starts from here never holds a row it has to compare by hand.
 */
export interface OrgOwnedRows {
  /** The row a read answers, or null when it is missing or another Organization's. */
  row<Row extends { organizationId: string }>(
    read: (system: Db) => Promise<Row | null>
  ): Promise<Row | null>;
  /** The rows of a batch that are this Organization's. */
  only<Row extends { organizationId: string }>(rows: readonly Row[]): Row[];
  /** The stored files under this Organization's prefix, `org/{organizationId}/`. */
  paths(paths: readonly string[]): string[];
  /** For a value the caller already holds: throws, naming the port, when it is foreign or missing. */
  assert(port: string, value: { organizationId: string } | null): void;
}

export function orgOwnedRows(organizationId: string, systemDb: () => Db): OrgOwnedRows {
  const owned = (row: { organizationId: string }) => row.organizationId === organizationId;
  return {
    async row(read) {
      const found = await read(systemDb());
      return found && owned(found) ? found : null;
    },
    only: (rows) => rows.filter(owned),
    paths: (paths) => paths.filter((path) => path.startsWith(`org/${organizationId}/`)),
    assert(port, value) {
      if (!value || !owned(value)) throw new Error(`${port}: organization mismatch`);
    },
  };
}
