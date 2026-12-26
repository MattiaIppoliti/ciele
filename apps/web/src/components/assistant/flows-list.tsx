"use client";

import { RollInText } from "@/components/motion/roll-in-text";

import dynamic from "next/dynamic";
import { useId, useRef, useState, useTransition } from "react";
import { IntentLink } from "@/components/ui/intent-link";
import { studyModeFlow, type Flow, type FlowTrust, type StudyModeSettings } from "@agent-hub/core";
import {
  Eye,
  GripVertical,
  History,
  Lock,
  Pencil,
  Plus,
  GraduationCap,
  Settings,
} from "lucide-react";
import { toast } from "@/lib/toast";
import { reorderFlowsAction, updateFlowAction } from "@/app/actions";
import { AnimatedIcon } from "@/components/ui/animated-icon";
import { SlotPortal, TOP_BAR_SLOT } from "@/components/shell/slot-portal";
import { isRedirectError } from "@/components/ui/confirm-delete-modal";
import { Badge } from "@agent-hub/ui";
import { Button } from "@agent-hub/ui";
import { Card } from "@agent-hub/ui";
import { Hint } from "@agent-hub/ui";
import { Switch } from "@/components/ui/motion-switch";
import {
  SortableHandle,
  SortableItem,
  SortableList,
} from "@/components/ui/sortable-list";
import { FLOW_TRIGGER_LABELS } from "@/lib/flow-actions";
import { ActionChips } from "@/components/assistant/flow-action-chips";
import { TrustBadge } from "@/components/assistant/trust-badge";
import { moveOrderedId } from "@/lib/list-order";

// Loaded when first opened: it carries the template catalogue.
const NewFlowDialog = dynamic(() =>
  import("@/components/assistant/new-flow-dialog").then((m) => m.NewFlowDialog)
);

export function FlowsList({
  assistantId,
  flows,
  trust,
  studyMode,
  canEdit,
  assistants,
}: {
  assistantId: string;
  flows: Flow[];
  /** Materialized trust rows for this assistant's flows (may be empty). */
  trust: FlowTrust[];
  studyMode?: StudyModeSettings;
  /**
   * `flows:edit` on this Assistant. Without it the list is read-only: no New
   * flow, no drag handle, a disabled switch, and the pencil opens the builder
   * to look, which is how the builder itself treats the same Member.
   */
  canEdit: boolean;
  /** The Assistants a Flow can be copied from, this one included. */
  assistants: { id: string; title: string }[];
}) {
  // `null` until the gallery is first opened, so its code is not fetched before.
  const [galleryOpen, setGalleryOpen] = useState<boolean | null>(null);
  const studyFlow = studyModeFlow({ id: assistantId, tools: { studyMode } });
  const [isPending, startTransition] = useTransition();
  const propOrderable = flows.filter((f) => !f.isDefault);
  const [orderedIds, setOrderedIds] = useState(() =>
    propOrderable.map((flow) => flow.id)
  );
  const orderedIdsRef = useRef(orderedIds);
  const dragStartOrderRef = useRef<string[] | null>(null);
  const persistInFlightRef = useRef(false);
  const byId = new Map(propOrderable.map((flow) => [flow.id, flow]));
  const orderable = [
    ...orderedIds
      .map((id) => byId.get(id))
      .filter((flow): flow is Flow => Boolean(flow)),
    ...propOrderable.filter((flow) => !orderedIds.includes(flow.id)),
  ];
  const [draggedId, setDraggedId] = useState<string | null>(null);
  const [reorderAnnouncement, setReorderAnnouncement] = useState("");
  const defaultFlow = flows.find((f) => f.isDefault);
  const handleHintId = useId();

  function setOrder(next: string[]) {
    orderedIdsRef.current = next;
    setOrderedIds(next);
  }

  function persistOrder(next: string[], previous: string[]) {
    if (persistInFlightRef.current || !canEdit) return;
    persistInFlightRef.current = true;
    setOrder(next);
    startTransition(async () => {
      try {
        await reorderFlowsAction(assistantId, next);
        toast.success("Flow priority updated");
      } catch {
        setOrder(previous);
        toast.error("Could not update flow priority");
      } finally {
        persistInFlightRef.current = false;
      }
    });
  }

  function move(index: number, delta: -1 | 1) {
    if (isPending || persistInFlightRef.current) return;
    const target = index + delta;
    if (target < 0 || target >= orderable.length) return;
    const previous = orderable.map((flow) => flow.id);
    const next = moveOrderedId(previous, previous[index]!, previous[target]!);
    setReorderAnnouncement(
      `${orderable[index]!.name} moved to position ${target + 1} of ${orderable.length}`
    );
    persistOrder(next, previous);
  }

  function beginDrag(flowId: string) {
    dragStartOrderRef.current = [...orderedIdsRef.current];
    setDraggedId(flowId);
  }

  function finishDrag() {
    const previous = dragStartOrderRef.current;
    dragStartOrderRef.current = null;
    setDraggedId(null);
    if (!previous) return;
    const next = orderedIdsRef.current;
    if (next.join("|") !== previous.join("|")) persistOrder(next, previous);
  }

  function toggle(flow: Flow, enabled: boolean) {
    if (isPending || !canEdit) return;
    startTransition(async () => {
      try {
        await updateFlowAction(flow.id, { enabled });
        toast.success(`"${flow.name}" ${enabled ? "enabled" : "disabled"}`);
      } catch (error) {
        if (isRedirectError(error)) throw error;
        toast.error(`Could not ${enabled ? "enable" : "disable"} "${flow.name}"`);
      }
    });
  }

  return (
    <div aria-busy={isPending} className={isPending ? "pointer-events-none opacity-70" : ""}>
      <p className="sr-only" aria-live="polite">{reorderAnnouncement}</p>
      <p id={handleHintId} className="sr-only">
        Use the up and down arrow keys to move.
      </p>
      {/* The page's one committing action, in the top bar beside the
          breadcrumb it belongs to (as Help Desks' "Add help desk" is). */}
      {canEdit && (
        <SlotPortal id={TOP_BAR_SLOT}>
          <Button
            size="sm"
            type="button"
            onClick={() => setGalleryOpen(true)}
          >
            <AnimatedIcon icon={Plus} size={16} /> New flow
          </Button>
        </SlotPortal>
      )}
      {galleryOpen !== null && (
        <NewFlowDialog
          open={galleryOpen}
          onOpenChange={setGalleryOpen}
          assistantId={assistantId}
          assistants={assistants}
        />
      )}

      <div className="mt-8 space-y-4">
        {studyFlow && (
          <Card size="sm" className="flex-row items-center gap-3 p-4">
            <GraduationCap className="size-5 shrink-0 text-muted-foreground" />
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <h2 className="text-base font-semibold"><RollInText text={studyFlow.name} /></h2>
                <Badge variant="outline" className="rounded-md"><GraduationCap className="size-3.5" /> Enter study mode</Badge>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">Interactive exercises. Enabled and managed in Tools &amp; Skills.</p>
            </div>
            <Hint label="Configure Study Mode in Tools & Skills">
              <Button variant="ghost" size="icon" aria-label="Configure Study Mode in Tools & Skills" nativeButton={false} render={<IntentLink href={`/assistants/${assistantId}/tools#study-mode`} />}>
                <Settings className="size-4" />
              </Button>
            </Hint>
          </Card>
        )}
        <SortableList
          values={orderedIds}
          onReorder={setOrder}
          className="space-y-4"
        >
          {orderable.map((flow, i) => (
            <SortableItem
              key={flow.id}
              value={flow.id}
              onDragStart={() => beginDrag(flow.id)}
              onDragEnd={finishDrag}
            >
              <Card
                size="sm"
                className={`flex-row gap-3 p-4 transition-[background-color,box-shadow,opacity] ${
                  draggedId === flow.id
                    ? "bg-muted/50 ring-primary/50 ring-2"
                    : draggedId
                      ? "ring-primary/20"
                      : ""
                }`}
              >
                {canEdit && (
                <Hint label="Drag to change priority">
                  <SortableHandle
                    aria-label={`Drag ${flow.name} to change its priority`}
                    aria-describedby={handleHintId}
                    // aria-disabled, not disabled: disabling the focused handle
                    // mid-save would drop focus after every arrow-key move.
                    // `move` already refuses while a save is in flight.
                    aria-disabled={isPending || undefined}
                    onKeyDown={(event) => {
                      if (event.key === "ArrowUp") {
                        event.preventDefault();
                        move(i, -1);
                      }
                      if (event.key === "ArrowDown") {
                        event.preventDefault();
                        move(i, 1);
                      }
                    }}
                    className="text-muted-foreground/60 hover:text-foreground mt-0.5 flex h-9 w-7 shrink-0 touch-none select-none items-center justify-center rounded-md outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring data-[dragging=true]:cursor-grabbing md:cursor-grab"
                    data-dragging={draggedId === flow.id}
                  >
                    <GripVertical className="size-5" />
                  </SortableHandle>
                </Hint>
                )}
                <div className="min-w-0 flex-1">
              {/* The name and its badges are a wrapping run, not a fixed row:
                  on a phone the trigger and trust badges drop to a second line
                  instead of pushing out past the card's edge. */}
              <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
                <h2 className="min-w-0 text-base font-semibold break-words"><RollInText text={flow.name} /></h2>
                {flow.builtIn && (
                  <Badge
                    variant="outline"
                    className="text-muted-foreground rounded-full"
                  >
                    Built-in
                  </Badge>
                )}
                {/* Which event starts the flow, so a proactive nudge is
                    distinguishable from an answer without opening it (#548). */}
                {!flow.isDefault && (
                  <Badge
                    variant="outline"
                    className="text-muted-foreground rounded-full"
                  >
                    <RollInText text={FLOW_TRIGGER_LABELS[flow.trigger ?? "message"]} />
                  </Badge>
                )}
                {(() => {
                  const flowTrust = trust.find((t) => t.flowId === flow.id);
                  return flowTrust ? <TrustBadge trust={flowTrust} /> : null;
                })()}
              </div>
              <p className="text-muted-foreground mt-1 truncate text-sm">
                {flow.description}
              </p>
              <ActionChips actions={flow.actions} />
                </div>
                <div className="flex shrink-0 items-center gap-1.5">
              <Hint label="Runs">
                <Button
                  variant="ghost"
                  size="icon"
                  aria-label={`Runs of ${flow.name}`}
                  render={<IntentLink href={`/assistants/${assistantId}/flows/${flow.id}/runs`} />}
                  nativeButton={false}
                >
                  <History className="size-4" />
                </Button>
              </Hint>
              <Hint label={canEdit ? "Edit flow" : "View flow"}>
                <Button
                  variant="ghost"
                  size="icon-sm"
                  aria-label={canEdit ? "Edit flow" : "View flow"}
                  render={
                    <IntentLink href={`/assistants/${assistantId}/flows/${flow.id}`} />
                  }
                  nativeButton={false}
                >
                  {canEdit ? <Pencil className="size-4" /> : <Eye className="size-4" />}
                </Button>
              </Hint>
              <Switch
                checked={flow.enabled}
                onCheckedChange={(checked) => toggle(flow, checked)}
                aria-label={`Toggle ${flow.name}`}
                aria-disabled={isPending || undefined}
                disabled={!canEdit}
              />
                </div>
              </Card>
            </SortableItem>
          ))}
        </SortableList>

        {canEdit && (
          <Button variant="secondary" type="button" onClick={() => setGalleryOpen(true)}

            className="flex w-full"
          >
            <AnimatedIcon icon={Plus} size={16} /> Create new flow
          </Button>
        )}

        {defaultFlow && (
          <Card size="sm" className="mt-8 flex-row gap-3 p-4">
            <AnimatedIcon
              icon={Lock}
              size={20}
              iconClassName="text-muted-foreground/70"
              className="mt-1 shrink-0"
            />
            <div className="min-w-0 flex-1">
              <div className="flex items-center gap-2">
                <h2 className="min-w-0 text-base font-semibold break-words"><RollInText text={defaultFlow.name} /></h2>
                <Badge
                  variant="outline"
                  className="text-muted-foreground rounded-full"
                >
                  Always last
                </Badge>
              </div>
              <p className="text-muted-foreground mt-1 text-sm">
                {defaultFlow.description}
              </p>
              <ActionChips actions={defaultFlow.actions} />
            </div>
            <Hint label="Runs">
              <Button
                variant="ghost"
                size="icon"
                aria-label="Runs of the default behavior"
                className="shrink-0"
                render={<IntentLink href={`/assistants/${assistantId}/flows/${defaultFlow.id}/runs`} />}
                nativeButton={false}
              >
                <History className="size-4" />
              </Button>
            </Hint>
            <Hint label={canEdit ? "Edit default behavior" : "View default behavior"}>
              <Button
                variant="ghost"
                size="icon-sm"
                aria-label={canEdit ? "Edit default behavior" : "View default behavior"}
                render={
                  <IntentLink
                    href={`/assistants/${assistantId}/flows/${defaultFlow.id}`}
                  />
                }
                nativeButton={false}
              >
                {canEdit ? <Pencil className="size-4" /> : <Eye className="size-4" />}
              </Button>
            </Hint>
          </Card>
        )}
      </div>
    </div>
  );
}
