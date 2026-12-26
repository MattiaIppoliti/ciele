"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, Trash2, Unlink } from "lucide-react";
import { Ellipsis } from "lucide-react";
import type { Source } from "@agent-hub/core";
import { Button } from "@agent-hub/ui";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import {
  deleteOrgSourceAction,
  recrawlSourceAction,
  unlinkSourceAction,
} from "@/app/actions";
import { actionErrorMessage } from "@/lib/action-error";
import { RESTORABLE } from "@/lib/knowledge-hub";
import { toast } from "@/lib/toast";
import { toastTrashed } from "@/lib/trash";
import { RollInText } from "@/components/motion/roll-in-text";

/**
 * The Source's actions, at the top right of its Documents route (#927): the
 * ones the Library row and the Assistant editor already offer, moved to where
 * the reader now is. Editors only; the page renders nothing here for a Viewer.
 *
 * Every item runs the operation the Library runs. Removing the Source leaves
 * the reader on a page about a row that no longer exists, so both removals
 * navigate back to where the breadcrumb points once the server confirms.
 */
export function SourceHeaderMenu({
  source,
  assistantId,
  afterRemoveHref,
}: {
  source: Source;
  /** Inside the Assistant editor: unlink is the gentler removal, offered first. */
  assistantId?: string;
  afterRemoveHref: string;
}) {
  const router = useRouter();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const canRecrawl = source.kind === "website";
  /** Held until the server answers, so a second click cannot queue a second crawl. */
  const [recrawling, setRecrawling] = useState(false);

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="outline"
              size="icon"
              aria-label="Source actions"
              title="Source actions"
            />
          }
        >
          <Ellipsis className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {canRecrawl && (
            <DropdownMenuItem
              disabled={recrawling}
              onSelect={async () => {
                if (recrawling) return;
                setRecrawling(true);
                try {
                  await recrawlSourceAction(source.id);
                  toast.success("Re-crawl started.");
                  router.refresh();
                } catch (error) {
                  toast.error(actionErrorMessage(error, "Re-crawl failed"));
                } finally {
                  setRecrawling(false);
                }
              }}
            >
              <RefreshCw className="size-4" />
              <RollInText text={recrawling ? "Starting re-crawl…" : "Re-crawl now"} />
            </DropdownMenuItem>
          )}
          {assistantId && (
            <DropdownMenuItem
              onSelect={() =>
                confirmDelete({
                  title: <>Remove &ldquo;{source.name}&rdquo; from this assistant?</>,
                  description:
                    "It stays in the Library and keeps answering for any other assistant linked to it.",
                  confirmLabel: "Remove from this assistant",
                  onConfirm: async () => {
                    await unlinkSourceAction(assistantId, source.id);
                    toast.success("Removed.");
                    router.push(afterRemoveHref);
                  },
                })
              }
            >
              <Unlink className="size-4" />
              Remove from this assistant
            </DropdownMenuItem>
          )}
          {(canRecrawl || assistantId) && <DropdownMenuSeparator />}
          <DropdownMenuItem
            variant="destructive"
            onSelect={() =>
              confirmDelete({
                title: <>Delete &ldquo;{source.name}&rdquo;?</>,
                description:
                  `This removes it for every linked assistant at once, with its Documents and their memories.${source.kind === "application" ? "" : ` ${RESTORABLE}`}`,
                onConfirm: async () => {
                  toastTrashed("Source", [await deleteOrgSourceAction(source.id)]);
                  router.push(afterRemoveHref);
                },
              })
            }
          >
            <Trash2 className="size-4" />
            Delete
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {confirmDeleteModal}
    </>
  );
}
