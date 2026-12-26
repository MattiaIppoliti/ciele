"use client";

import { useId, useReducer, useState, useTransition } from "react";
import { GripVertical } from "lucide-react";
import type { DashboardCardSize, DashboardPreferences } from "@agent-hub/core";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Label,
} from "@agent-hub/ui";
import { updateProfileAction } from "@/app/actions";
import type { NavAccess } from "@/components/shell/nav";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { SortableHandle, SortableItem, SortableList } from "@/components/ui/sortable-list";
import { Switch } from "@/components/ui/switch";
import { useUnsavedChanges } from "@/components/ui/use-unsaved-changes";
import { actionErrorMessage } from "@/lib/action-error";
import { toast } from "@/lib/toast";
import {
  DASHBOARD_SIZES,
  allowedCards,
  dashboardDraft,
  dashboardReducer,
  sameDashboard,
  tidyDashboard,
  type DashboardAction,
  type DashboardCardSpec,
} from "./dashboard-cards";

const ROW = "flex min-h-14 items-center gap-2 py-2 pr-1";

/** The name, the size and the switch, the same for a card that is on and one that is off. */
function CardFields({ card, size, dispatch }: {
  card: DashboardCardSpec;
  /** Null while the card is off. */
  size: DashboardCardSize | null;
  dispatch: (action: DashboardAction) => void;
}) {
  const id = useId();
  return (
    <>
      <div className="min-w-0 flex-1">
        <Label htmlFor={id} className="leading-5">{card.title}</Label>
        <p className="text-muted-foreground text-xs">{card.description}</p>
      </div>
      <Select
        value={size ?? card.defaultSize}
        disabled={size === null}
        onValueChange={(value) => dispatch({ type: "size", id: card.id, size: value as DashboardCardSize })}
      >
        <SelectTrigger aria-label={`Size of ${card.title}`} className="w-28 shrink-0">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {DASHBOARD_SIZES.map((option) => (
            <SelectItem key={option.value} value={option.value}>{option.label}</SelectItem>
          ))}
        </SelectContent>
      </Select>
      <Switch
        id={id}
        checked={size !== null}
        onCheckedChange={(on) => dispatch({ type: "toggle", id: card.id, on })}
      />
    </>
  );
}

export function CustomizeDialog({ saved, access, onClose }: {
  saved: DashboardPreferences | null;
  access: NavAccess;
  onClose: () => void;
}) {
  const hintId = useId();
  const [initial] = useState(() => dashboardDraft(saved, access));
  const [draft, dispatch] = useReducer(dashboardReducer, initial);
  const [moved, setMoved] = useState("");
  const [saving, startTransition] = useTransition();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const { leave } = useUnsavedChanges({
    dirty: !sameDashboard(draft, initial, access),
    saving,
    confirmDelete,
    description: "The changes to your dashboard are not saved yet.",
  });
  const close = () => {
    if (!saving) leave(onClose);
  };

  const cards = allowedCards(access);
  const shown = draft.shown.flatMap(({ id, size }) => {
    const card = cards.find((candidate) => candidate.id === id);
    return card ? [{ card, size }] : [];
  });
  const others = cards.filter((card) => !draft.shown.some((entry) => entry.id === card.id));

  function move(index: number, delta: -1 | 1) {
    const target = index + delta;
    if (target < 0 || target >= shown.length) return;
    const { card } = shown[index]!;
    dispatch({ type: "move", id: card.id, delta });
    setMoved(`${card.title} moved to position ${target + 1} of ${shown.length}`);
  }

  function save() {
    startTransition(async () => {
      try {
        await updateProfileAction({ dashboardPreferences: tidyDashboard(draft, access) });
        toast.success("Dashboard saved");
        onClose();
      } catch (error) {
        toast.error(actionErrorMessage(error, "Could not save the dashboard. Try again."));
      }
    });
  }

  return (
    <>
      <Dialog open onOpenChange={(open) => !open && close()}>
        <DialogContent className="sm:max-w-xl">
          <DialogHeader>
            <DialogTitle>Customize dashboard</DialogTitle>
            <DialogDescription>Only you see this layout. Your role decides which cards are listed.</DialogDescription>
          </DialogHeader>
          <DialogBody>
            <p className="sr-only" aria-live="polite">{moved}</p>
            <p id={hintId} className="sr-only">Use the up and down arrow keys to move.</p>
            <SortableList
              values={shown.map(({ card }) => card.id)}
              onReorder={(order) => dispatch({ type: "reorder", order })}
              className="divide-alpha-medium divide-y"
            >
              {shown.map(({ card, size }, index) => (
                <SortableItem key={card.id} value={card.id}>
                  <div className={ROW}>
                    <SortableHandle
                      aria-label={`Move ${card.title}`}
                      aria-describedby={hintId}
                      onKeyDown={(event) => {
                        if (event.key !== "ArrowUp" && event.key !== "ArrowDown") return;
                        event.preventDefault();
                        move(index, event.key === "ArrowUp" ? -1 : 1);
                      }}
                      className="press-control text-muted-foreground/60 hover:text-foreground focus-visible:ring-ring flex h-8 w-7 shrink-0 touch-none items-center justify-center rounded-md transition-colors outline-none select-none focus-visible:ring-2 md:cursor-grab"
                    >
                      <GripVertical className="size-4" />
                    </SortableHandle>
                    <CardFields card={card} size={size} dispatch={dispatch} />
                  </div>
                </SortableItem>
              ))}
            </SortableList>
            {others.length > 0 && (
              <ul aria-label="Cards that are off" className="border-alpha-medium divide-alpha-medium mt-0! divide-y border-t">
                {others.map((card) => (
                  <li key={card.id} className={`${ROW} pl-9`}>
                    <CardFields card={card} size={null} dispatch={dispatch} />
                  </li>
                ))}
              </ul>
            )}
          </DialogBody>
          <DialogFooter>
            <Button
              variant="ghost"
              className="sm:mr-auto"
              disabled={saving || tidyDashboard(draft, access) === null}
              onClick={() => dispatch({ type: "reset", access })}
            >
              Reset to default
            </Button>
            <Button variant="ghost" disabled={saving} onClick={close}>Cancel</Button>
            <Button loading={saving} onClick={save}>Save</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
      {confirmDeleteModal}
    </>
  );
}
