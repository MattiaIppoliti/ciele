import type { Capability } from "./capabilities";
import type { AssistantAccessRole } from "./types";

/**
 * The Trash: what a person deleted by mistake can come back for 30 days.
 *
 * A delete moves the rows into one table as a snapshot and really deletes them
 * (`20261230100000_trash.sql`), so nothing that reads an Assistant, a Flow or a
 * Source has to know about it. This module is the vocabulary: which kinds there
 * are, how long they stay and which Capability covers each.
 */
export const TRASH_KINDS = [
  "assistant",
  "flow",
  "help_desk",
  "faq",
  "source",
  "project_file",
  "teammate",
] as const;
export type TrashKind = (typeof TRASH_KINDS)[number];

/** How long an item stays. The column default in the migration says the same. */
export const TRASH_DAYS = 30;

/** Whoever may delete a kind sees, restores and purges it. */
export const TRASH_CAPABILITY = {
  assistant: "assistants:delete",
  flow: "flows:delete",
  help_desk: "helpDesks:edit",
  faq: "knowledge:delete",
  source: "knowledge:delete",
  project_file: "projects:edit",
  teammate: "teammates:edit",
} as const satisfies Record<TrashKind, Capability>;

export const TRASH_KIND_LABELS: Record<TrashKind, string> = {
  assistant: "Assistant",
  flow: "Flow",
  help_desk: "Help desk",
  faq: "FAQ",
  source: "Knowledge source",
  project_file: "Project file",
  teammate: "Teammate",
};

/** One Member's Role on an Assistant, as it was when the Assistant was deleted. */
export interface TrashedAccess {
  userId: string;
  role: AssistantAccessRole;
  roleId: string | null;
}

/** One thing in the Trash. The snapshot itself never leaves the database. */
export interface TrashItem {
  id: string;
  organizationId: string;
  kind: TrashKind;
  /** The id the thing had, and gets back. */
  entityId: string;
  name: string;
  /** A Flow's Assistant, a file's Project. */
  parentId: string | null;
  /** A trashed Assistant's access rows. Read only to authorize. */
  access: TrashedAccess[];
  /** The Assistants a FAQ or a Source answered for. */
  assistantIds: string[];
  deletedBy: string | null;
  deletedAt: string;
  expiresAt: string;
}

/** Whole days until an item is deleted for good, at least 1 while it is still there. */
export function trashDaysLeft(expiresAt: string, now: Date = new Date()): number {
  return Math.max(1, Math.ceil((Date.parse(expiresAt) - now.getTime()) / 86_400_000));
}
