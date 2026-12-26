import { getMockDb, type Db } from "@agent-hub/db";
import { isPublicDemo } from "./mode";
import { demoRefusal } from "./refusal";

/** Method names that only read. Anything else is refused, a new method included. */
const READS = /^(get|list|count|find|search|read)[A-Z]/;
/** Ledgers and heartbeats nobody waits for: dropped, so a page view never fails. */
const DROPPED = /^(record|touch|renew|queue|raise)[A-Z]/;
const TABLE_READS = new Set(["count", "list", "get"]);

const refuse = async () => {
  throw demoRefusal();
};
const drop = async () => null;

/** A view of `db` that can read everything and change nothing. */
export function readOnlyDb(db: Db): Db {
  return new Proxy(db, {
    get(target, name, receiver) {
      const value: unknown = Reflect.get(target, name, receiver);
      if (typeof value !== "function" || typeof name !== "string") return value;
      if (name === "table") {
        return (table: Parameters<Db["table"]>[0]) => {
          const accessor = target.table(table);
          return new Proxy(accessor, {
            get(rows, method) {
              const run: unknown = Reflect.get(rows, method);
              if (typeof run !== "function") return run;
              return TABLE_READS.has(String(method)) ? run.bind(rows) : refuse;
            },
          });
        };
      }
      // A read by name that writes when the row is missing.
      if (name === "getOrCreateOrgLibraryCollection") {
        return async (organizationId: string) =>
          (await target.getOrgLibraryCollection(organizationId)) ?? refuse();
      }
      if (READS.test(name)) return value.bind(target);
      return DROPPED.test(name) ? drop : refuse;
    },
  });
}

let publicDemoDb: Db | null = null;

/** The Db of a deployment with no database: read-only when it is the public demo. */
export function getDemoDb(): Db {
  if (!isPublicDemo()) return getMockDb();
  return (publicDemoDb ??= readOnlyDb(getMockDb()));
}
