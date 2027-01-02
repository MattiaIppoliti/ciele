"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { RotateCcw, Trash2 } from "lucide-react";
import { TRASH_KINDS, TRASH_KIND_LABELS, trashDaysLeft } from "@agent-hub/core";
import type { TrashEntry } from "@ciele/ops";
import { deleteFromTrashAction, restoreFromTrashAction } from "@/app/actions";
import { useDates } from "@/components/date-format-provider";
import { RollInText } from "@/components/motion/roll-in-text";
import { Table, type TableColumn } from "@/components/motion/table";
import { AnimatedIcon } from "@/components/ui/animated-icon";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { EmptyState } from "@/components/ui/empty-state";
import { actionErrorMessage } from "@/lib/action-error";
import { toast } from "@/lib/toast";
import { restoredHref } from "@/lib/trash";
import { Badge, Button, Hint } from "@agent-hub/ui";

/** Settings → Trash. `now` comes from the server, so both renders count the same days. */
export function TrashClient({ items, now }: { items: TrashEntry[]; now: string }) {
  const dates = useDates();
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();

  async function restore(item: TrashEntry) {
    const [restored] = await restoreFromTrashAction([item.id]);
    toast.show({
      message: `${item.name} restored`,
      state: "success",
      action: restored && { label: "Open", run: () => router.push(restoredHref(restored)) },
    });
  }

  function handleRestore(item: TrashEntry) {
    // Restoring an Assistant reaches Visitors, so it asks first.
    if (item.kind === "assistant") {
      confirmDelete({
        title: <>Restore &ldquo;{item.name}&rdquo;?</>,
        description:
          "Its published widget goes live again on every page that still has the embed code. Its conversations are not restored.",
        confirmLabel: "Restore assistant",
        onConfirm: () => restore(item),
      });
      return;
    }
    startTransition(async () => {
      try {
        await restore(item);
      } catch (error) {
        toast.error(actionErrorMessage(error, "Could not restore it"));
      }
    });
  }

  function handleDelete(item: TrashEntry) {
    confirmDelete({
      title: <>Delete &ldquo;{item.name}&rdquo; for good?</>,
      description: "You can't restore it after this.",
      confirmLabel: "Delete for good",
      onConfirm: async () => {
        await deleteFromTrashAction(item.id);
        toast.success("Deleted for good");
      },
    });
  }

  const daysLeft = (item: TrashEntry) => {
    const days = trashDaysLeft(item.expiresAt, new Date(now));
    return `${days} ${days === 1 ? "day" : "days"}`;
  };

  const columns: TableColumn<TrashEntry>[] = [
    {
      key: "name",
      header: "Name",
      accessor: (item) => item.name,
      sortable: true,
      width: "30%",
      cell: (item) => (
        <div className="min-w-0">
          <p className="truncate font-medium"><RollInText text={item.name} /></p>
          {item.parentName && <p className="text-muted-foreground truncate text-xs">in {item.parentName}</p>}
        </div>
      ),
    },
    {
      key: "kind",
      header: "Type",
      filterOptions: TRASH_KINDS.filter((kind) => items.some((item) => item.kind === kind)).map((kind) => ({
        value: kind,
        label: TRASH_KIND_LABELS[kind],
      })),
      filterLabel: "Type",
      filterAnyLabel: "All types",
      accessor: (item) => item.kind,
      sortable: true,
      width: "13%",
      cell: (item) => <Badge variant="outline">{TRASH_KIND_LABELS[item.kind]}</Badge>,
    },
    {
      key: "deletedBy",
      header: "Deleted by",
      accessor: (item) => item.deletedBy ?? "",
      sortable: true,
      width: "17%",
      hideBelowSm: true,
      cell: (item) => <span className="text-muted-foreground truncate">{item.deletedBy ?? "Unknown"}</span>,
    },
    {
      key: "deleted",
      header: "Deleted",
      accessor: (item) => item.deletedAt,
      sortable: true,
      width: "14%",
      hideBelowSm: true,
      cell: (item) => <span className="text-muted-foreground">{dates.day(item.deletedAt)}</span>,
    },
    {
      key: "expires",
      header: "Deletes in",
      accessor: (item) => item.expiresAt,
      sortable: true,
      width: "11%",
      hideBelowSm: true,
      cell: (item) => <span className="text-muted-foreground tabular-nums">{daysLeft(item)}</span>,
    },
    {
      key: "actions",
      header: "Actions",
      align: "right",
      width: "15%",
      cell: (item) => (
        <div className="flex items-center justify-end gap-1">
          <Hint label="Restore">
            <Button variant="ghost" size="icon" disabled={isPending} aria-label={`Restore ${item.name}`} onClick={() => handleRestore(item)}>
              <AnimatedIcon icon={RotateCcw} size={16} />
            </Button>
          </Hint>
          <Hint label="Delete for good">
            <Button variant="ghost" size="icon" aria-label={`Delete ${item.name} for good`} onClick={() => handleDelete(item)}>
              <AnimatedIcon icon={Trash2} size={16} />
            </Button>
          </Hint>
        </div>
      ),
    },
  ];

  return (
    <div className="mt-6">
      <Table
        title="Trash"
        data={items}
        columns={columns}
        getRowId={(item) => item.id}
        emptyState={<EmptyState size="sm" title="Trash is empty." description="Things you delete show here for 30 days." />}
        noun="item"
        rowMenu={(item) => ({
          title: item.name,
          actions: [
            { label: "Restore", icon: RotateCcw, onSelect: () => handleRestore(item) },
            { label: "Delete for good", icon: Trash2, destructive: true, onSelect: () => handleDelete(item) },
          ],
        })}
      />
      {confirmDeleteModal}
    </div>
  );
}
