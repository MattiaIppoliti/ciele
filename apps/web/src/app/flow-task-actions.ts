"use server";

import { isOrganizationProject } from "@agent-hub/core";
import { listProjectsOp } from "@ciele/ops";
import { runOperation } from "@/lib/operations";

/** The Projects a Flow may add a Task to: active, and visible to the whole Organization. */
export async function listFlowTaskProjectsAction(): Promise<{ id: string; name: string }[]> {
  const projects = await runOperation(listProjectsOp, { includeArchived: false });
  return projects
    .filter((project) => isOrganizationProject(project, project.organizationId))
    .map(({ id, name }) => ({ id, name }));
}
