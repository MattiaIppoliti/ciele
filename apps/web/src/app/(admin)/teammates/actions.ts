"use server";

import type {
  ConversationShare,
  FeedbackReactionId,
  MemoryDocument,
  RoutineCadence,
  Teammate,
  TeammateActionCeiling,
  TeammateGrantDomain,
  TeammatePatch,
  TeammateRuntimeConfig,
  TeammateRoutine,
  TeammateRoutinePatch,
} from "@agent-hub/core";
import {
  createChatShareOp,
  createRoutineOp,
  configureTeammateRuntimeOp,
  deleteChatShareOp,
  deleteRoutineOp,
  deleteTeammateOp,
  getTeammateMemoryOp,
  provisionTeammateOp,
  hideTeammateOp,
  readTeammateConversationOp,
  refreshChatShareOp,
  setTeammateMessageFeedbackOp,
  setTeammateGrantsOp,
  decideActionApprovalOp,
  startReferralOp,
  unhideTeammateOp,
  updateRoutineOp,
  updateTeammateOp,
  writeTeammateMemoryOp,
  type MemoryDocumentView,
  type ProvisionedTeammate,
  type TeammateGovernance,
} from "@ciele/ops";
import { runOperation } from "@/lib/operations";

/**
 * Teammates mutations (#768). Thin adapters: the behaviour, the ownership rule
 * and the revalidation targets all come from the operation, so the /api/v1 twin
 * of any of these would do exactly the same thing.
 */

/**
 * The create form's one write: the Teammate, then its grants, then its
 * Routines. A step that did not run comes back in `partial`, so the form can
 * leave for Configure instead of creating a second Teammate on a retry.
 */
export async function provisionTeammateAction(
  input: Parameters<typeof provisionTeammateOp.run>[1]
): Promise<Pick<ProvisionedTeammate, "teammate" | "partial">> {
  const { teammate, partial } = await runOperation(provisionTeammateOp, input);
  return { teammate, partial };
}

export async function updateTeammateAction(
  id: string,
  patch: TeammatePatch
): Promise<Teammate> {
  return runOperation(updateTeammateOp, { id, patch });
}

export async function configureTeammateRuntimeAction(id: string, config: TeammateRuntimeConfig): Promise<Teammate> {
  return runOperation(configureTeammateRuntimeOp, { id, config });
}

export async function deleteTeammateAction(id: string): Promise<string> {
  return (await runOperation(deleteTeammateOp, { id })).trashId;
}

/**
 * Keep a Teammate off your own roster (#767, story 10).
 *
 * Deliberately not next to `deleteTeammateAction` in anybody's mind: deleting
 * retires the Teammate for the whole Organization, this shortens one list. The
 * operation's capability is `member` for that reason.
 */
export async function hideTeammateAction(id: string): Promise<void> {
  await runOperation(hideTeammateOp, { id });
}

export async function unhideTeammateAction(id: string): Promise<void> {
  await runOperation(unhideTeammateOp, { id });
}

/**
 * What this Teammate may do (#770).
 *
 * A separate action from `updateTeammateAction` because it is a separate
 * decision with a separate capability: the operation declares `manageMembers`,
 * so `runOperation` refuses an Editor here while still letting them rename the
 * Teammate through the action above.
 */
export async function setTeammateGrantsAction(
  id: string,
  governance: {
    domains: TeammateGrantDomain[];
    ceiling: TeammateActionCeiling;
    approvalBypass: boolean;
  }
): Promise<TeammateGovernance> {
  return runOperation(setTeammateGrantsOp, { id, ...governance });
}

/**
 * What this Teammate has learned, as of now (#771, story 21).
 *
 * The Configure dialog reads this on open instead of taking it from the page's
 * props. The Teammate appends to the same document on its own, from the job
 * ledger at the end of a conversation, and nothing on an open page re-renders
 * when it does; a prop is therefore only as fresh as the last time the router
 * fetched the page, and saving the editor would put that back over the
 * Teammate's write. `member` capability, because reading a colleague's notes
 * is not editing them.
 */
export async function readTeammateMemoryAction(
  id: string
): Promise<MemoryDocumentView> {
  return runOperation(getTeammateMemoryOp, { id });
}

/**
 * Correct what a Teammate learned (#771, story 21).
 *
 * `edit` capability plus the ownership rule the persona takes, because a wrong
 * learning is fixed by whoever maintains the Teammate. The Teammate's own
 * appends do not come through here; they run from the job ledger.
 */
export async function writeTeammateMemoryAction(
  id: string,
  body: string,
  note = "",
  /** The version the editor loaded; a newer one refuses the save. */
  expectedUpdatedAt?: string | null
): Promise<MemoryDocument> {
  return runOperation(writeTeammateMemoryOp, { id, body, note, expectedUpdatedAt });
}

/**
 * Routines (#772): standing instructions the Teammate carries out unattended.
 *
 * `edit` capability plus the Teammate's own ownership rule, enforced in the
 * operation. Giving an agent something to do while nobody is watching is not a
 * different kind of decision from configuring what it is.
 */
export async function createRoutineAction(input: {
  teammateId: string;
  instruction: string;
  cadence: RoutineCadence;
  hour: number;
}): Promise<TeammateRoutine> {
  return runOperation(createRoutineOp, input);
}

export async function updateRoutineAction(
  id: string,
  patch: TeammateRoutinePatch
): Promise<TeammateRoutine> {
  return runOperation(updateRoutineOp, { id, patch });
}

export async function deleteRoutineAction(id: string): Promise<void> {
  await runOperation(deleteRoutineOp, { id });
}

/** One past conversation with this Teammate, reopened in the chat. */
export async function readTeammateConversationAction(
  id: string,
  conversationId: string
) {
  return runOperation(readTeammateConversationOp, { id, conversationId });
}

/**
 * Decides an action the approval gate stopped (#958). Approving runs the
 * action the row carries, with the arguments a Member read on the card; the
 * operation re-reads the grants first, so an approval is never a way to run
 * something that is no longer granted.
 */
export async function decideActionApprovalAction(input: {
  id: string;
  decision: "approved" | "rejected";
}): Promise<{ ran: boolean }> {
  const result = await runOperation(decideActionApprovalOp, input);
  return { ran: result.ran };
}

/**
 * Accept a referral (#773): open a conversation with the colleague another
 * Teammate suggested, carrying the summary it wrote.
 *
 * The click is what makes this happen; nothing runs until a person decides.
 * Both conversations record the link, so a handoff is a fact in the data
 * rather than a coincidence of timing between two threads.
 */
export async function startReferredConversationAction(input: {
  originConversationId: string;
  teammateId: string;
  summary: string;
}): Promise<{ conversationId: string }> {
  return runOperation(startReferralOp, input);
}

export async function setTeammateMessageFeedbackAction(
  id: string,
  messageId: string,
  reaction: FeedbackReactionId | null,
) {
  return runOperation(setTeammateMessageFeedbackOp, { id, messageId, reaction });
}

/** Which of the Member's own chats, and with which Teammate. */
interface ChatRef {
  id: string;
  conversationId: string;
}

/** The chat's link, made on the first call and the same one after that. */
export async function createChatShareAction(chat: ChatRef): Promise<ConversationShare> {
  return runOperation(createChatShareOp, chat);
}

/** Adds the messages written since the chat was shared. */
export async function refreshChatShareAction(chat: ChatRef): Promise<ConversationShare> {
  return runOperation(refreshChatShareOp, chat);
}

export async function deleteChatShareAction(chat: ChatRef): Promise<void> {
  await runOperation(deleteChatShareOp, chat);
}
