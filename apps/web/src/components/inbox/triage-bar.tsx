"use client";

import { useState } from "react";
import type { ConversationOperator, ConversationTriage, ConversationTriagePatch } from "@agent-hub/core";
import { CONVERSATION_STATUS_LABELS, TASK_PRIORITY_LABELS, effectiveOperatorState } from "@agent-hub/core";
import type { TriageOptions, TriagedConversation } from "@ciele/ops";
import { Button } from "@agent-hub/ui";
import { releaseConversationAction } from "@/app/(admin)/inbox/operator-actions";
import { triageConversationsAction } from "@/app/(admin)/inbox/triage-actions";
import { AssigneePicker, LabelsPicker, PriorityPicker } from "@/components/work/task-pickers";
import { PriorityIcon } from "@/components/work/work-icons";
import { LabelChip, PillButton, WorkAvatar } from "@/components/work/work-ui";
import { closeRefusal } from "@/lib/inbox/triage";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";
import { TriageDirectory, useTriageOptions } from "./triage-directory";
import { ConversationStatusPicker } from "./triage-status-picker";

const FAILED = "Could not save the change. Try again.";

/**
 * Status, priority, assignee and Labels of the open Conversation, under the
 * Visitor's name. Mount it keyed by Conversation.
 */
export function TriageBar({
  conversation,
  triage,
  operator,
  options: initial,
  onOptions,
  onChanged,
  currentUserId,
  canEdit,
  canCreateLabels,
}: {
  conversation: { id: string; assistantId: string };
  triage: ConversationTriage;
  /** Who answers it, as the panel below last read it. */
  operator: ConversationOperator | null;
  options: TriageOptions;
  onOptions: (options: TriageOptions) => void;
  onChanged: (rows: Pick<TriagedConversation, "id" | "triage">[]) => void;
  currentUserId: string;
  /** The Organization Role's answer, until the one for this Assistant arrives. */
  canEdit: boolean;
  canCreateLabels: boolean;
}) {
  const { options, ready, reload } = useTriageOptions([conversation.assistantId], initial, onOptions);
  const [busy, setBusy] = useState(false);
  const editable = ready ? options.editableAssistantIds.includes(conversation.assistantId) : canEdit;
  const assignee = options.people.find((person) => person.userId === triage.assigneeMemberId) ?? null;
  const labels = triage.labelIds.flatMap((id) => options.labels.find((label) => label.id === id) ?? []);
  const state = effectiveOperatorState(operator, new Date());
  const mine = state === "held" && operator?.memberId === currentUserId;

  async function save(patch: ConversationTriagePatch): Promise<{ ok: boolean; error?: string }> {
    const result = await attempt(() => triageConversationsAction([conversation], patch));
    if (!result.ok) return { ok: false, error: result.error };
    const skipped = result.value.skipped[0];
    if (skipped) return { ok: false, error: closeRefusal(skipped.reason, skipped.holderName) };
    onChanged(result.value.conversations);
    return { ok: true };
  }

  async function change(patch: ConversationTriagePatch) {
    setBusy(true);
    // Shown at once, and put back when the save fails.
    const { status, priority, assigneeId, addLabelIds, removeLabelIds } = patch;
    onChanged([
      {
        id: conversation.id,
        triage: {
          ...triage,
          ...(status !== undefined ? { status } : {}),
          ...(priority ? { priority } : {}),
          ...(assigneeId !== undefined ? { assigneeMemberId: assigneeId } : {}),
          labelIds: [...triage.labelIds, ...(addLabelIds ?? [])].filter((id) => !removeLabelIds?.includes(id)),
        },
      },
    ]);
    const result = await save(patch);
    setBusy(false);
    if (result.ok) return true;
    onChanged([{ id: conversation.id, triage }]);
    toast.error(result.error ?? FAILED);
    return false;
  }

  async function close() {
    if (state === "waiting" || (state === "held" && !mine)) {
      toast.error(closeRefusal(state, operator?.memberName ?? null));
      return;
    }
    const before = triage.status;
    if (mine) {
      setBusy(true);
      const released = await attempt(() => releaseConversationAction(conversation.id));
      setBusy(false);
      if (!released.ok) return void toast.error(released.error);
    }
    if (!(await change({ status: "closed" }))) return;
    toast.undo("Conversation closed", () => save({ status: before }));
  }

  const setStatus = (status: ConversationTriage["status"]) => {
    if (status === triage.status) return;
    void (status === "closed" ? close() : change({ status }));
  };

  const setLabels = (next: string[]) => {
    const addLabelIds = next.filter((id) => !triage.labelIds.includes(id));
    const removeLabelIds = triage.labelIds.filter((id) => !next.includes(id));
    void change({ ...(addLabelIds.length ? { addLabelIds } : {}), ...(removeLabelIds.length ? { removeLabelIds } : {}) });
    if (addLabelIds.some((id) => !options.labels.some((label) => label.id === id))) reload();
  };

  const statusText = triage.status ? CONVERSATION_STATUS_LABELS[triage.status] : "No status";
  const priority = (
    <>
      <PriorityIcon priority={triage.priority} className="size-3.5" /> {TASK_PRIORITY_LABELS[triage.priority]}
    </>
  );
  const person = (
    <>
      <WorkAvatar person={assignee} size="xs" />
      <span className="truncate">{assignee?.name ?? "Unassigned"}</span>
    </>
  );
  const chips = labels.map((label) => <LabelChip key={label.id} name={label.name} color={label.color} />);

  if (!editable) {
    return (
      <div role="group" aria-label="Triage" className="text-muted-foreground flex flex-wrap items-center gap-x-4 gap-y-1.5 text-sm">
        <span>{statusText}</span>
        <span className="inline-flex items-center gap-1.5">{priority}</span>
        <span className="inline-flex min-w-0 items-center gap-1.5">{person}</span>
        {chips}
      </div>
    );
  }

  return (
    <TriageDirectory options={options} viewerId={currentUserId} canCreateLabels={canCreateLabels}>
      <div role="group" aria-label="Triage" aria-busy={busy} className="flex flex-wrap items-center gap-1">
        <ConversationStatusPicker
          value={triage.status}
          onChange={setStatus}
          disabled={busy}
          trigger={
            <PillButton muted={!triage.status} aria-label={`Status: ${statusText}`}>
              {statusText}
            </PillButton>
          }
        />
        <PriorityPicker
          value={triage.priority}
          onChange={(next) => next !== triage.priority && void change({ priority: next })}
          disabled={busy}
          trigger={
            <PillButton muted={triage.priority === "none"} aria-label={`Priority: ${TASK_PRIORITY_LABELS[triage.priority]}`}>
              {priority}
            </PillButton>
          }
        />
        <AssigneePicker
          value={triage.assigneeMemberId}
          onChange={(next) => next !== triage.assigneeMemberId && void change({ assigneeId: next })}
          disabled={busy || !ready}
          trigger={
            <PillButton muted={!assignee} aria-label={`Assignee: ${assignee?.name ?? "Unassigned"}`}>
              {person}
            </PillButton>
          }
        />
        <LabelsPicker
          value={triage.labelIds}
          onChange={setLabels}
          disabled={busy}
          trigger={
            <PillButton
              muted={!labels.length}
              className="h-auto min-h-7 flex-wrap py-1"
              aria-label={labels.length ? `Labels: ${labels.map((label) => label.name).join(", ")}` : "Add label"}
            >
              {labels.length ? chips : "Add label"}
            </PillButton>
          }
        />
        {triage.status && (
          <Button
            variant="outline"
            size="sm"
            type="button"
            className="ml-auto"
            disabled={busy}
            onClick={() => (triage.status === "open" ? void close() : void change({ status: "open" }))}
          >
            {triage.status === "closed" ? "Reopen" : mine ? "Release and close" : "Close"}
          </Button>
        )}
      </div>
    </TriageDirectory>
  );
}
