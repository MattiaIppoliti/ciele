import type { ConversationTriage } from "@agent-hub/core";
import type { TriageConversationsResult, TriagedConversation } from "@ciele/ops";

/** What a triage call changed across every Assistant it touched. */
export interface TriageOutcome {
  conversations: TriagedConversation[];
  skipped: TriageConversationsResult["skipped"];
  /** Conversations of an Assistant that refused the change, and why. */
  failed: number;
  error: string | null;
}

/** Whether a list row has anything to show about its triage. */
export function hasTriageLine(triage: ConversationTriage | undefined): boolean {
  return Boolean(
    triage && (triage.status || triage.priority !== "none" || triage.labelIds.length || triage.assigneeMemberId)
  );
}

/** Why one Conversation cannot be closed now, for the Member who tried. */
export function closeRefusal(state: "held" | "waiting", holderName: string | null): string {
  return state === "held"
    ? `${holderName ?? "Another Member"} is answering this conversation. It can be closed after they release it.`
    : "The Visitor is waiting for a person. Take the conversation over before you close it.";
}

/** The one line a bulk change answers with. */
export function bulkTriageMessage(outcome: Omit<TriageOutcome, "conversations"> & { updated: number }): string {
  const held = outcome.skipped.filter((row) => row.reason === "held").length;
  const waiting = outcome.skipped.length - held;
  const { updated, failed } = outcome;
  if (!outcome.skipped.length && !failed) {
    return `${updated} ${updated === 1 ? "conversation" : "conversations"} updated`;
  }
  return [
    `${updated} updated.`,
    held ? `${held} ${held === 1 ? "is being answered and stays" : "are being answered and stay"} open.` : "",
    waiting ? `${waiting} ${waiting === 1 ? "is waiting for a person and stays" : "are waiting for a person and stay"} open.` : "",
    failed ? `${failed} could not be changed.` : "",
  ]
    .filter(Boolean)
    .join(" ");
}
