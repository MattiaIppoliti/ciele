"use client";

import { useState } from "react";
import type { ConversationTriagePatch, InboxConversation } from "@agent-hub/core";
import { NO_TRIAGE } from "@agent-hub/core";
import type { TriageOptions, TriagedConversation } from "@ciele/ops";
import { Button } from "@agent-hub/ui";
import { triageConversationsAction } from "@/app/(admin)/inbox/triage-actions";
import { AssigneePicker, LabelsPicker, PriorityPicker } from "@/components/work/task-pickers";
import { PillButton } from "@/components/work/work-ui";
import { bulkTriageMessage } from "@/lib/inbox/triage";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";
import { TriageDirectory, useTriageOptions } from "./triage-directory";
import { ConversationStatusPicker } from "./triage-status-picker";

/** What can be done to the ticked rows of the Inbox list. */
export function TriageBulkBar({
  selected,
  options: initial,
  onOptions,
  onChanged,
  onClear,
  currentUserId,
  canCreateLabels,
}: {
  selected: InboxConversation[];
  options: TriageOptions;
  onOptions: (options: TriageOptions) => void;
  onChanged: (rows: Pick<TriagedConversation, "id" | "triage">[]) => void;
  onClear: () => void;
  currentUserId: string;
  canCreateLabels: boolean;
}) {
  const rows = selected.flatMap(({ id, assistantId }) => (assistantId ? [{ id, assistantId }] : []));
  const { options, ready, reload } = useTriageOptions(rows.map((row) => row.assistantId), initial, onOptions);
  const [busy, setBusy] = useState(false);
  const triages = selected.map((row) => row.triage ?? NO_TRIAGE);
  /** The value every ticked row shares, or undefined. */
  const shared = <T,>(read: (triage: (typeof triages)[number]) => T): T | undefined => {
    const first = triages.length ? read(triages[0]!) : undefined;
    return triages.every((triage) => read(triage) === first) ? first : undefined;
  };
  const commonLabels = (triages[0]?.labelIds ?? []).filter((id) => triages.every((triage) => triage.labelIds.includes(id)));

  async function change(patch: ConversationTriagePatch) {
    const before = new Map(selected.map((row) => [row.id, row.triage?.status ?? null]));
    setBusy(true);
    const result = await attempt(() => triageConversationsAction(rows, patch));
    setBusy(false);
    if (!result.ok) return void toast.error(result.error);
    const { conversations, ...rest } = result.value;
    onChanged(conversations);
    const message = bulkTriageMessage({ ...rest, updated: conversations.length });
    if (patch.status !== "closed" || !conversations.length) return void toast.success(message);
    toast.undo(message, async () => {
      for (const status of ["open", null] as const) {
        const back = conversations.filter((row) => before.get(row.id) === status);
        if (!back.length) continue;
        const undone = await attempt(() => triageConversationsAction(back, { status }));
        if (!undone.ok) return undone;
        onChanged(undone.value.conversations);
      }
    });
  }

  const setLabels = (next: string[]) => {
    const addLabelIds = next.filter((id) => !commonLabels.includes(id));
    const removeLabelIds = commonLabels.filter((id) => !next.includes(id));
    void change({ ...(addLabelIds.length ? { addLabelIds } : {}), ...(removeLabelIds.length ? { removeLabelIds } : {}) });
    if (addLabelIds.some((id) => !options.labels.some((label) => label.id === id))) reload();
  };

  const off = busy || rows.length === 0;
  return (
    <TriageDirectory options={options} viewerId={currentUserId} canCreateLabels={canCreateLabels}>
      <div
        role="group"
        aria-label="Change the selected conversations"
        aria-busy={busy}
        className="bg-background sticky top-0 z-10 shrink-0 border-b px-3 py-2"
      >
        <p role="status" className="px-1.5 text-sm font-medium">
          {rows.length} {rows.length === 1 ? "conversation" : "conversations"} selected
        </p>
        <div className="mt-1 flex flex-wrap items-center gap-0.5">
          <ConversationStatusPicker
            value={shared((triage) => triage.status)}
            onChange={(status) => void change({ status })}
            disabled={off}
            trigger={<PillButton>Status</PillButton>}
          />
          <PriorityPicker
            // A mixed selection ticks nothing: "No priority" is a value here too.
            value={shared((triage) => triage.priority) as Parameters<typeof PriorityPicker>[0]["value"]}
            onChange={(priority) => void change({ priority })}
            disabled={off}
            trigger={<PillButton>Priority</PillButton>}
          />
          <AssigneePicker
            value={shared((triage) => triage.assigneeMemberId) as string | null}
            onChange={(assigneeId) => void change({ assigneeId })}
            disabled={off || !ready}
            trigger={<PillButton>Assignee</PillButton>}
          />
          <LabelsPicker value={commonLabels} onChange={setLabels} disabled={off} trigger={<PillButton>Add label</PillButton>} />
          <Button variant="ghost" size="sm" type="button" className="ml-auto" disabled={off} onClick={onClear}>
            Clear
          </Button>
        </div>
      </div>
    </TriageDirectory>
  );
}
