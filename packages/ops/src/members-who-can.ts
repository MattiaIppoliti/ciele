import type { Capability } from "@agent-hub/core";
import { listMembersWhoCan } from "@agent-hub/db";
import type { OperationContext } from "./operation";

export { listMembersWhoCan };

/** {@link listMembersWhoCan} from inside an operation, on the host's system Db. */
export function membersWhoCan(
  ctx: OperationContext,
  assistantId: string,
  capability: Capability
): Promise<string[]> {
  return ctx.ports?.membersWhoCan
    ? ctx.ports.membersWhoCan(assistantId, capability)
    : listMembersWhoCan(ctx.db, ctx.organizationId, assistantId, capability);
}
