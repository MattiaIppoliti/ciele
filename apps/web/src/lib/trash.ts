import type { TrashKind } from "@agent-hub/core";
import { restoreFromTrashAction } from "@/app/actions";
import { toast } from "@/lib/toast";

/**
 * The toast after a delete: what went, with Undo when the Trash kept it. An
 * application Source is deleted for good, so a selection can hold a null.
 */
export function toastTrashed(what: string, trashIds: readonly (string | null)[]): void {
  const ids = trashIds.filter((id): id is string => id !== null);
  if (ids.length === 0) toast.success(`${what} deleted`);
  else toast.undo(`${what} moved to Trash`, () => restoreFromTrashAction(ids));
}

/** Where a restored thing opens. */
export function restoredHref(item: { kind: TrashKind; entityId: string; parentId: string | null }): string {
  switch (item.kind) {
    case "assistant":
      return `/assistants/${item.entityId}`;
    case "flow":
      return `/assistants/${item.parentId}/flows/${item.entityId}`;
    case "help_desk":
      return `/help-desks/${item.entityId}`;
    case "faq":
      return "/library/faqs";
    case "source":
      return `/library/files/${item.entityId}`;
    case "project_file":
      return `/projects/${item.parentId}/files`;
    case "teammate":
      return `/teammates/${item.entityId}`;
  }
}
