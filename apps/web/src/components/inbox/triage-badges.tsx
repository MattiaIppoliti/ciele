"use client";

import { CONVERSATION_STATUS_LABELS, type ConversationTriage } from "@agent-hub/core";
import type { TriageOptions } from "@ciele/ops";
import { PriorityIcon } from "@/components/work/work-icons";
import { LabelChip, WorkAvatar } from "@/components/work/work-ui";

/** A list row's one line about its triage: status, priority, two Labels, assignee. */
export function TriageBadges({ triage, options }: { triage: ConversationTriage; options: TriageOptions }) {
  const labels = triage.labelIds.flatMap((id) => options.labels.find((label) => label.id === id) ?? []);
  const assignee = options.people.find((person) => person.userId === triage.assigneeMemberId);
  return (
    <span className="mt-1 flex h-5 items-center gap-1.5 overflow-hidden text-xs">
      {triage.status && (
        <span className="text-muted-foreground shrink-0 font-medium">{CONVERSATION_STATUS_LABELS[triage.status]}</span>
      )}
      {triage.priority !== "none" && <PriorityIcon priority={triage.priority} className="size-3.5" />}
      {labels.slice(0, 2).map((label) => (
        <LabelChip key={label.id} name={label.name} color={label.color} />
      ))}
      {labels.length > 2 && <span className="text-muted-foreground shrink-0">+{labels.length - 2}</span>}
      {assignee && (
        <span className="ml-auto shrink-0 pr-0.5" title={assignee.name}>
          <WorkAvatar person={assignee} />
        </span>
      )}
    </span>
  );
}
