/**
 * The status, priority, Labels and assignee of a Conversation: the rules the
 * database applies by itself (`private.guard_conversation_triage`), as one pure
 * function the demo adapter runs over the same writes.
 */
import type { Conversation, ConversationStatus, ConversationTriage } from "./types";

/** The most Labels one Conversation carries; a check constraint says the same. */
export const MAX_CONVERSATION_LABELS = 20;

export const CONVERSATION_STATUS_LABELS: Record<ConversationStatus, string> = {
  open: "Open",
  closed: "Closed",
};

/** A Conversation nobody has sorted: the Assistant handles it. */
export const NO_TRIAGE: ConversationTriage = {
  status: null,
  openedAt: null,
  closedAt: null,
  priority: "none",
  labelIds: [],
  assigneeMemberId: null,
  assignedAt: null,
  assignedBy: null,
};

type Triaged = Pick<Conversation, "assistantId" | "metadata" | "operator" | "triage">;

/**
 * The triage a write leaves behind. A person has something to do when the
 * Visitor escalates or starts to wait, when a Member takes the Conversation
 * over, and when it is assigned while it has no status. The times are always
 * derived here, never taken from the caller.
 */
export function settleConversationTriage(before: Triaged, after: Triaged, now: string): ConversationTriage {
  const old = before.triage ?? NO_TRIAGE;
  if (after.assistantId === null) return NO_TRIAGE;
  const next: ConversationTriage = { ...(after.triage ?? NO_TRIAGE) };
  const waits =
    after.operator?.state === "waiting" &&
    (before.operator?.state !== "waiting" || after.operator.waitingSince !== before.operator.waitingSince);
  const taken = after.operator?.state === "held" && before.operator?.state !== "held";
  const escalates =
    after.metadata.escalated === true &&
    (before.metadata.escalated !== true || after.metadata.escalatedAt !== before.metadata.escalatedAt);
  const assigned =
    next.status === null && next.assigneeMemberId !== null && next.assigneeMemberId !== old.assigneeMemberId;
  if (waits || taken || escalates || assigned) next.status = "open";
  if (taken) next.assigneeMemberId ??= after.operator?.memberId ?? null;

  const moved = next.status !== old.status;
  next.openedAt = moved ? (next.status === "open" ? now : null) : old.openedAt;
  next.closedAt = moved ? (next.status === "closed" ? now : null) : old.closedAt;
  const reassigned = next.assigneeMemberId !== old.assigneeMemberId;
  next.assignedAt = reassigned ? (next.assigneeMemberId ? now : null) : old.assignedAt;
  next.assignedBy = reassigned
    ? next.assigneeMemberId
      ? (next.assignedBy ?? (taken ? next.assigneeMemberId : null))
      : null
    : old.assignedBy;
  return next;
}
