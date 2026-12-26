import { TRASH_DAYS, shortId, type TrashItem, type TrashKind } from "@agent-hub/core";
import type { MockStore } from "./mock";

/**
 * The demo store's half of `20261230100000_trash.sql`: which rows each kind
 * keeps, and what a restore leaves out because its target is gone. The rows are
 * held by reference in the item, never handed to a caller.
 */
export interface MockTrashItem extends TrashItem {
  objectPath: string | null;
  rows: { map: keyof MockStore; key: string; value: unknown }[];
}

type Row = Record<string, unknown>;

/** The maps of `private.trash_manifest`, root first, with the column that holds the id. */
const MANIFEST: Record<Exclude<TrashKind, "teammate">, [keyof MockStore, (row: Row, key: string, id: string) => boolean][]> = {
  assistant: [
    ["assistants", (_row, key, id) => key === id],
    ["flows", (row, _key, id) => row.assistantId === id],
    ["publications", (row, _key, id) => row.assistantId === id],
    ["assistantSkills", (_row, key, id) => key === id],
    ["goals", (row, _key, id) => row.assistantId === id],
    ["assistantAccess", (row, _key, id) => row.assistantId === id],
    ["apiIntegrations", (_row, key, id) => key === id],
    ["assistantSources", (row, _key, id) => row.assistantId === id],
    ["emailAddresses", (row, _key, id) => row.assistantId === id],
  ],
  flow: [["flows", (_row, key, id) => key === id]],
  help_desk: [
    ["helpDesks", (_row, key, id) => key === id],
    ["supportChannels", (row, _key, id) => row.helpDeskId === id],
    ["helpDeskOperators", (row, _key, id) => row.helpDeskId === id],
    ["escalationTickets", (row, _key, id) => row.helpDeskId === id],
  ],
  faq: [
    ["sources", (row, key, id) => key === id && row.kind === "faq"],
    ["concepts", (row, _key, id) => row.sourceId === id],
    ["chunks", (row, _key, id) => row.sourceId === id],
    ["assistantSources", (row, _key, id) => row.sourceId === id],
    ["faqHistory", (row, _key, id) => row.sourceId === id],
  ],
  source: [
    ["sources", (row, key, id) => key === id && row.kind !== "faq" && row.kind !== "application"],
    ["concepts", (row, _key, id) => row.sourceId === id],
    ["assistantSources", (row, _key, id) => row.sourceId === id],
  ],
  project_file: [["projectFiles", (_row, key, id) => key === id]],
};

const mapOf = (store: MockStore, name: keyof MockStore) => store[name] as Map<string, unknown>;

function organizationOf(store: MockStore, kind: TrashKind, root: Row): unknown {
  if (kind === "flow") return store.assistants.get(String(root.assistantId))?.organizationId;
  if (kind === "faq" || kind === "source") return store.collections.get(String(root.collectionId))?.organizationId;
  return root.organizationId;
}

/** The snapshot of one thing, or null when it is not this Organization's to delete. */
export function snapshotForTrash(
  store: MockStore,
  organizationId: string,
  kind: TrashKind,
  id: string,
  memberId: string | null
): MockTrashItem | null {
  const manifest = kind === "teammate" ? [] : MANIFEST[kind];
  const rows = manifest.flatMap(([map, belongs]) =>
    [...mapOf(store, map)]
      .filter(([key, value]) => belongs(value as Row, key, id))
      .map(([key, value]) => ({ map, key, value }))
  );
  const teammate = kind === "teammate" ? store.teammates.get(id) : undefined;
  const live = teammate && !teammate.deletedAt && teammate.systemKind !== "ciele_ai" ? teammate : undefined;
  const root = (kind === "teammate" ? live : rows.find((row) => row.map === manifest[0]![0])?.value) as Row | undefined;
  if (!root || organizationOf(store, kind, root) !== organizationId) return null;
  const now = Date.now();
  const valuesOf = (map: keyof MockStore) => rows.filter((row) => row.map === map).map((row) => row.value as Row);
  return {
    id: shortId(),
    organizationId,
    kind,
    entityId: id,
    name: String((kind === "assistant" ? root.title : root.name) ?? ""),
    parentId: kind === "flow" ? String(root.assistantId) : kind === "project_file" ? String(root.projectId) : null,
    access: valuesOf("assistantAccess").map((row) => ({
      userId: String(row.userId),
      role: row.role as TrashItem["access"][number]["role"],
      roleId: (row.roleId as string | null | undefined) ?? null,
    })),
    assistantIds:
      kind === "faq" || kind === "source" ? valuesOf("assistantSources").map((row) => String(row.assistantId)) : [],
    deletedBy: memberId,
    deletedAt: new Date(now).toISOString(),
    expiresAt: new Date(now + TRASH_DAYS * 86_400_000).toISOString(),
    objectPath: ((root.originalObjectPath ?? root.storagePath) as string | null | undefined) ?? null,
    rows,
  };
}

/** Puts the rows back, without the ones whose target is gone. False when the root's is. */
export function restoreMockTrash(store: MockStore, item: MockTrashItem): boolean {
  if (item.kind === "teammate") {
    const teammate = store.teammates.get(item.entityId);
    if (!teammate) return false;
    store.teammates.set(item.entityId, { ...teammate, deletedAt: null, updatedAt: new Date().toISOString() });
    return true;
  }
  const gone = (map: keyof MockStore, id: unknown) => typeof id === "string" && !mapOf(store, map).has(id);
  for (const [index, { map, key, value }] of item.rows.entries()) {
    let row = value as Row;
    if (
      (map === "flows" && gone("assistants", row.assistantId)) ||
      (map === "sources" && gone("collections", row.collectionId)) ||
      (map === "projectFiles" && gone("projects", row.projectId))
    ) {
      if (index === 0) return false;
      continue;
    }
    if (map === "assistantSources" && (gone("assistants", row.assistantId) || gone("sources", row.sourceId))) continue;
    if (map === "assistantAccess" && gone("members", row.userId)) continue;
    if (map === "helpDeskOperators" && gone("members", row.memberId)) continue;
    if (map === "emailAddresses" && [...store.emailAddresses.values()].some((other) => other.localPart === row.localPart)) continue;
    if (map === "assistantSkills") {
      row = (value as string[]).filter((skillId) => store.skills.has(skillId)) as unknown as Row;
    }
    if (map === "assistants" || map === "flows") {
      row = { ...row, continuationEpoch: (Number(row.continuationEpoch) || 0) + 1 };
    }
    if (map === "projectFiles") {
      const task = store.tasks.get(String(row.taskId));
      if (task?.projectId !== row.projectId) row = { ...row, taskId: null };
    }
    if (map === "sources" && row.status === "processing") {
      row = { ...row, status: "error", error: "It was deleted before it was ready. Refresh it, or add it again." };
    }
    if (map === "escalationTickets" && gone("conversations", row.conversationId)) row = { ...row, conversationId: null };
    mapOf(store, map).set(key, row);
  }
  if (item.kind === "assistant") store.gateAdmissionClosed.delete(`assistant:${item.entityId}`);
  return true;
}
