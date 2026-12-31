import { z } from "zod";
import {
  TRASH_CAPABILITY,
  canEditTeammate,
  memberDisplayName,
  type AssistantRoleOverride,
  type Capability,
  type TrashItem,
  type TrashKind,
} from "@agent-hub/core";
import { TrashRefusal, danglingSourceScopeAlertKey, raiseAlertsForAddedScope, raiseAlertsForAddedSourceScope } from "@agent-hub/db";
import { describeAuditChange } from "./audit";
import { assistantEditors, type MutatedEntity } from "./entities";
import { OperationError, assistantCapabilities, contextAllows, defineOperation, type OperationContext } from "./operation";
import { removeFileObjects } from "./project-files";
import { findTeammate, viewerOf } from "./teammate-access";
import { requireWritableProject } from "./work-access";

/**
 * The Trash (20261230100000_trash.sql): what somebody deleted, for 30 days.
 *
 * Whoever may delete a thing sees it here, and may restore it or delete it for
 * good. The rules are the ones the delete had, asked of the snapshot, because
 * the rows that used to answer are gone. Something the caller may not handle
 * reads as `not_found`, so a name in here never tells them that it existed.
 */

const store = (ctx: OperationContext) => ctx.ports?.trash ?? ctx.db;

/** The delete itself, for the operations that already checked who is asking. Answers the item's id. */
export async function moveToTrash(ctx: OperationContext, kind: TrashKind, id: string): Promise<string> {
  try {
    return await store(ctx).moveToTrash(ctx.organizationId, kind, id, ctx.userId || null);
  } catch (error) {
    if (error instanceof TrashRefusal) throw new OperationError("conflict", error.message);
    throw error;
  }
}

/** The caller's Capability on one Assistant, live or in the Trash. Each Assistant is asked for once. */
function assistantChecker(ctx: OperationContext, items: readonly TrashItem[]) {
  const trashed = new Map(items.filter((item) => item.kind === "assistant").map((item) => [item.entityId, item]));
  const asked = new Map<string, Promise<readonly string[]>>();
  const held = async (assistantId: string): Promise<readonly string[]> => {
    const item = trashed.get(assistantId);
    if (!item) return assistantCapabilities(ctx, assistantId);
    const row = item.access.find((entry) => entry.userId === ctx.userId);
    if (!row) return assistantCapabilities(ctx, assistantId, null);
    const role = row.roleId
      ? (await ctx.db.listOrgRoles(ctx.organizationId)).find((candidate) => candidate.id === row.roleId)
      : undefined;
    const override: AssistantRoleOverride = { role: row.role, capabilities: role?.capabilities ?? null };
    return assistantCapabilities(ctx, assistantId, override);
  };
  return async (assistantId: string, capability: Capability): Promise<boolean> => {
    let capabilities = asked.get(assistantId);
    if (!capabilities) asked.set(assistantId, (capabilities = held(assistantId)));
    return (await capabilities).includes(capability);
  };
}
type AssistantCheck = ReturnType<typeof assistantChecker>;

/**
 * Whether the caller may delete a Source that answers for these Assistants, as
 * `private.can_write_source` says it: the Capability on every one of them, or
 * the Organization's Role when it answers for none.
 */
export async function mayDeleteSource(
  ctx: OperationContext,
  assistantIds: readonly string[],
  check: AssistantCheck = assistantChecker(ctx, [])
): Promise<boolean> {
  if (assistantIds.length === 0) return contextAllows(ctx, "knowledge:delete");
  for (const assistantId of new Set(assistantIds)) {
    if (!(await check(assistantId, "knowledge:delete"))) return false;
  }
  return true;
}

/** Whether the caller could have deleted this item themselves. */
async function mayHandle(ctx: OperationContext, item: TrashItem, check: AssistantCheck): Promise<boolean> {
  const capability = TRASH_CAPABILITY[item.kind];
  switch (item.kind) {
    case "assistant":
      return check(item.entityId, capability);
    case "flow":
      return item.parentId !== null && check(item.parentId, capability);
    case "faq":
    case "source":
      return mayDeleteSource(ctx, item.assistantIds, check);
    case "help_desk":
      return contextAllows(ctx, capability);
    case "project_file":
      if (!contextAllows(ctx, capability) || !item.parentId) return false;
      try {
        await requireWritableProject(ctx, item.parentId, { allowArchived: true });
        return true;
      } catch (error) {
        if (error instanceof OperationError) return false;
        throw error;
      }
    case "teammate": {
      if (!contextAllows(ctx, capability)) return false;
      const teammate = await findTeammate(ctx, item.entityId);
      return !!teammate && canEditTeammate({ ...teammate, deletedAt: null }, viewerOf(ctx));
    }
  }
}

async function requireItem(ctx: OperationContext, id: string): Promise<{ item: TrashItem; items: TrashItem[] }> {
  const items = await store(ctx).listTrash(ctx.organizationId);
  const item = items.find((candidate) => candidate.id === id);
  if (!item || !(await mayHandle(ctx, item, assistantChecker(ctx, items)))) {
    throw new OperationError("not_found", "This is no longer in Trash.");
  }
  return { item, items };
}

export interface TrashEntry {
  id: string;
  kind: TrashKind;
  entityId: string;
  name: string;
  /** The Assistant of a Flow, the Project of a file. */
  parentName: string | null;
  deletedBy: string | null;
  deletedAt: string;
  expiresAt: string;
}

const idSchema = z.object({ id: z.string().min(1) });

export const listTrashOp = defineOperation({
  name: "trash.list",
  // Each item asks for the Capability of its kind.
  capability: "member",
  effect: "read",
  agents: "offered",
  input: z.object({}),
  entities: () => [],
  run: async (ctx): Promise<TrashEntry[]> => {
    const items = await store(ctx).listTrash(ctx.organizationId);
    if (items.length === 0) return [];
    const check = assistantChecker(ctx, items);
    const mine: TrashItem[] = [];
    for (const item of items) if (await mayHandle(ctx, item, check)) mine.push(item);
    const members = new Map((await ctx.db.listMembers(ctx.organizationId)).map((member) => [member.userId, memberDisplayName(member)]));
    const parents = new Map(items.filter((item) => item.kind === "assistant").map((item) => [item.entityId, item.name]));
    if (mine.some((item) => item.kind === "flow")) {
      for (const assistant of await ctx.db.listAssistants(ctx.organizationId)) parents.set(assistant.id, assistant.title);
    }
    for (const item of mine) {
      if (item.kind !== "project_file" || !item.parentId || parents.has(item.parentId)) continue;
      const project = await ctx.db.table("projects").get(item.parentId);
      if (project) parents.set(item.parentId, project.name);
    }
    return mine.map((item) => ({
      id: item.id,
      kind: item.kind,
      entityId: item.entityId,
      name: item.name,
      parentName: item.parentId ? (parents.get(item.parentId) ?? null) : null,
      deletedBy: item.deletedBy ? (members.get(item.deletedBy) ?? null) : null,
      deletedAt: item.deletedAt,
      expiresAt: item.expiresAt,
    }));
  },
});

export interface TrashRestored {
  kind: TrashKind;
  entityId: string;
  name: string;
  parentId: string | null;
  assistantIds: string[];
}

function restoredEntities(item: TrashRestored): MutatedEntity[] {
  switch (item.kind) {
    case "assistant":
      return [{ kind: "assistantList" }, { kind: "assistant", id: item.entityId }, { kind: "knowledgeHub" }];
    case "flow":
      return [{ kind: "flows", assistantId: item.parentId ?? "" }];
    case "help_desk":
      return [{ kind: "helpDeskList" }, { kind: "helpDesk", id: item.entityId }];
    case "faq":
    case "source":
      return [...assistantEditors(item.assistantIds), { kind: "knowledgeHub" }];
    case "project_file":
      return [{ kind: "project", id: item.parentId ?? "" }];
    case "teammate":
      return [{ kind: "teammate", id: item.entityId }, { kind: "teammateList" }];
  }
}

const ORPHANED: Partial<Record<TrashKind, string>> = {
  flow: "The assistant this flow belonged to was deleted for good.",
  project_file: "The project this file belonged to was deleted.",
};

export const restoreFromTrashOp = defineOperation({
  name: "trash.restore",
  capability: "member",
  effect: "write",
  agents: "offered",
  input: idSchema,
  entities: (_input, result: TrashRestored) => [...restoredEntities(result), { kind: "trash" as const }],
  run: async (ctx, { id }): Promise<TrashRestored> => {
    const { item, items } = await requireItem(ctx, id);
    const parent = item.kind === "flow" && items.find((other) => other.kind === "assistant" && other.entityId === item.parentId);
    if (parent) throw new OperationError("conflict", `Restore the assistant "${parent.name}" first.`);
    const outcome = await store(ctx).restoreFromTrash(ctx.organizationId, id);
    if (outcome === "gone") throw new OperationError("not_found", "This is no longer in Trash.");
    if (outcome === "orphaned") {
      throw new OperationError("conflict", ORPHANED[item.kind] ?? "What this belonged to was deleted for good.");
    }
    if (item.kind === "assistant") await ctx.ports?.invalidatePublication?.(item.entityId);
    if (item.kind === "faq" || item.kind === "source") {
      await ctx.db.resolveAlertsByKey(ctx.organizationId, danglingSourceScopeAlertKey(item.entityId));
      if (item.kind === "source") ctx.ports?.wakeReindex?.();
    }
    if (item.kind === "teammate") {
      const teammate = await findTeammate(ctx, item.entityId);
      await raiseAlertsForAddedScope(ctx.db, ctx.organizationId, teammate?.collectionIds ?? []);
      await raiseAlertsForAddedSourceScope(ctx.db, ctx.organizationId, teammate?.sourceIds ?? []);
    }
    describeAuditChange({ target: { label: item.name } });
    return { kind: item.kind, entityId: item.entityId, name: item.name, parentId: item.parentId, assistantIds: item.assistantIds };
  },
});

export const deleteFromTrashOp = defineOperation({
  name: "trash.delete",
  capability: "member",
  effect: "consequential",
  agents: "offered",
  input: idSchema,
  entities: () => [{ kind: "trash" as const }],
  run: async (ctx, { id }): Promise<void> => {
    const { item } = await requireItem(ctx, id);
    await purge(ctx, item.id);
    describeAuditChange({ target: { label: item.name } });
  },
});

/** One item gone for good, its upload included. */
async function purge(ctx: OperationContext, id: string): Promise<void> {
  const { removed, objectPaths } = await store(ctx).purgeTrash({ organizationId: ctx.organizationId, id });
  if (removed === 0) throw new OperationError("not_found", "This is no longer in Trash.");
  const own = objectPaths.filter((path) => path.startsWith(`org/${ctx.organizationId}/`));
  const isWorkFile = (path: string) => path.startsWith(`org/${ctx.organizationId}/projects/`);
  await removeFileObjects(ctx, own.filter(isWorkFile));
  const originals = own.filter((path) => !isWorkFile(path));
  if (originals.length === 0) return;
  try {
    await ctx.ports?.removeKnowledgeOriginals?.(originals);
  } catch (error) {
    // The sweep of stray uploads finds it later.
    console.error("[trash] original removal failed:", error);
  }
}

/** A deleted Project takes the files it had in the Trash: nothing could restore them. */
export async function purgeProjectFiles(ctx: OperationContext, projectId: string): Promise<void> {
  const items = await store(ctx).listTrash(ctx.organizationId);
  for (const item of items) {
    if (item.kind !== "project_file" || item.parentId !== projectId) continue;
    // The Project is gone already, so a failure is left to the nightly sweep.
    await purge(ctx, item.id).catch((error: unknown) => console.error("[trash] file purge failed:", error));
  }
}
