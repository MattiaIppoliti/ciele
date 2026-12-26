import type { FlowTaskInput } from "@agent-hub/agent";
import { isOrganizationProject } from "@agent-hub/core";
import { createOrgPinnedDb } from "@agent-hub/db";
import { createTaskOp } from "@ciele/ops";
import { webOperationPorts } from "@/lib/op-ports";
import { getServiceRoleDb } from "@/lib/service-db";

/**
 * The Create task step of a Flow, for the runtime's `createFlowTask` port.
 *
 * Nobody is signed in: the empty `userId` records no author, and `editor` is
 * the least a Task needs. So the Project is checked here, on every run and not
 * only at Publish: a Project made private or archived later gets no more Tasks.
 */
export async function createFlowTask({ organizationId, projectId, title, description, priority, conversationId }: FlowTaskInput): Promise<void> {
  const serviceDb = getServiceRoleDb();
  const db = createOrgPinnedDb(serviceDb, organizationId);
  if (!isOrganizationProject(await db.table("projects").get(projectId), organizationId)) {
    throw new Error("The project is not active or not visible to the organization");
  }
  await createTaskOp.run(
    { organizationId, userId: "", role: "editor", db, ports: webOperationPorts(serviceDb, { organizationId }) },
    { projectId, title, description, priority, conversationId }
  );
}
