"use server";

import {
  OperationError,
  getConversationOp,
  listQuickTextsOp,
  listResponseTargetsOp,
  listWaitingConversationsOp,
  setHelpDeskOperatorsOp,
  setOperatorStatusOp,
  readConversationLiveOp,
  releaseConversationOp,
  replyToConversationOp,
  takeOverConversationOp,
  type ConversationLive,
  type OperatorReply,
  type TakeOverResult,
  type WaitingConversation,
} from "@ciele/ops";
import type { OperatorStatus, QuickText, ResponseTarget } from "@agent-hub/core";
import { resolveQuickText } from "@agent-hub/agent";
import { CapabilityRefusedError } from "@/lib/authz";
import { wakeEventFlows } from "@/lib/event-flows";
import { runOperation } from "@/lib/operations";

/**
 * Human operators in the Inbox (#1082). Each action answers with a result
 * rather than throwing for the expected refusals: "Dana is already answering
 * this conversation" is something the Member should read, not an error page.
 */
export type OperatorActionResult<T> = { ok: true; value: T } | { ok: false; error: string };

async function attempt<T>(run: () => Promise<T>): Promise<OperatorActionResult<T>> {
  try {
    return { ok: true, value: await run() };
  } catch (error) {
    if (error instanceof OperationError || error instanceof CapabilityRefusedError) {
      return { ok: false, error: error.message };
    }
    throw error;
  }
}

export async function takeOverConversationAction(
  conversationId: string
): Promise<OperatorActionResult<TakeOverResult>> {
  const result = await attempt(() => runOperation(takeOverConversationOp, { id: conversationId }));
  if (result.ok) wakeEventFlows();
  return result;
}

export async function replyToConversationAction(
  conversationId: string,
  text: string
): Promise<OperatorActionResult<OperatorReply>> {
  return attempt(() => runOperation(replyToConversationOp, { id: conversationId, text }));
}

export async function releaseConversationAction(
  conversationId: string
): Promise<OperatorActionResult<TakeOverResult>> {
  return attempt(() => runOperation(releaseConversationOp, { id: conversationId }));
}

export async function listWaitingConversationsAction(): Promise<
  OperatorActionResult<WaitingConversation[]>
> {
  return attempt(() => runOperation(listWaitingConversationsOp, {}));
}

/** The most ids one read takes. */
const TARGET_BATCH = 500;

/** The response clocks of the loaded Conversations. */
export async function listResponseTargetsAction(
  conversationIds: string[]
): Promise<OperatorActionResult<ResponseTarget[]>> {
  return attempt(async () => {
    const batches = Array.from({ length: Math.ceil(conversationIds.length / TARGET_BATCH) }, (_, index) =>
      runOperation(listResponseTargetsOp, {
        conversationIds: conversationIds.slice(index * TARGET_BATCH, (index + 1) * TARGET_BATCH),
      })
    );
    return (await Promise.all(batches)).flat();
  });
}

/** The Conversations with a running clock past its due time, for the Late filter. */
export async function listLateConversationIdsAction(): Promise<string[]> {
  const late = await runOperation(listResponseTargetsOp, { late: true });
  return [...new Set(late.map((target) => target.conversationId))];
}

/** Staff a Help Desk's Live operator channel (#1084). */
export async function setHelpDeskOperatorsAction(
  helpDeskId: string,
  operators: Array<{ memberId: string; capacity: number }>
): Promise<OperatorActionResult<number>> {
  return attempt(async () => (await runOperation(setHelpDeskOperatorsOp, { helpDeskId, operators })).length);
}

/**
 * The signed-in Member's own Available/Away switch (#1084). Reading the status
 * and renewing its lease are not actions: the layout reads it with the shell,
 * and the heartbeat is `/api/operator-presence`.
 */
export async function setOperatorStatusAction(
  status: OperatorStatus
): Promise<OperatorActionResult<OperatorStatus>> {
  return attempt(async () => (await runOperation(setOperatorStatusOp, { status })).status);
}

/**
 * The Organization's Quick Texts with their bodies filled from this
 * Conversation (#1085), for the reply box's `/` picker. Read whole on open:
 * the list is small and filtering is instant on the client.
 */
export async function quickTextsForConversationAction(
  conversationId: string
): Promise<OperatorActionResult<Array<Pick<QuickText, "id" | "title" | "folder"> & { text: string }>>> {
  return attempt(async () => {
    const [{ conversation }, quickTexts] = await Promise.all([
      runOperation(getConversationOp, { id: conversationId }),
      runOperation(listQuickTextsOp, {}).catch(() => [] as QuickText[]),
    ]);
    return quickTexts.map((quickText) => ({
      id: quickText.id,
      title: quickText.title,
      folder: quickText.folder,
      text: resolveQuickText(quickText.body, conversation),
    }));
  });
}

export async function readConversationLiveAction(
  conversationId: string,
  after: string
): Promise<OperatorActionResult<ConversationLive>> {
  return attempt(() => runOperation(readConversationLiveOp, { id: conversationId, after }));
}
