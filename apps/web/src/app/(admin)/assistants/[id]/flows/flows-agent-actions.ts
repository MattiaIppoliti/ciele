"use server";

import {
  adoptFlowsAgentThreadOp,
  listFlowsAgentThreadOp,
  listFlowsOp,
  readFlowsAgentConversationOp,
} from "@ciele/ops";
import { runOperation } from "@/lib/operations";

/**
 * The Flows Agent panel's history reads and thread adoption (#838).
 * The turn itself is the streaming route under `/api/assistants/[id]/flows-agent/chat`.
 */

/** This Member's past conversations with the agent about one canvas. */
export async function flowsAgentThreadAction(assistantId: string, flowId: string | null) {
  return runOperation(listFlowsAgentThreadOp, { assistantId, flowId });
}

/** One past conversation, reopened in the panel. */
export async function flowsAgentConversationAction(
  assistantId: string,
  conversationId: string
) {
  return runOperation(readFlowsAgentConversationOp, { assistantId, conversationId });
}

/**
 * Save on the new-Flow canvas: the thread the Editor held while the Flow was
 * unsaved follows it into the Flow's own panel.
 */
export async function adoptFlowsAgentThreadAction(assistantId: string, flowId: string) {
  return runOperation(adoptFlowsAgentThreadOp, { assistantId, flowId });
}

/** The Flows of one Assistant that a new Flow can be copied from, for the gallery. */
export async function listFlowsToCopyAction(assistantId: string) {
  const flows = await runOperation(listFlowsOp, { assistantId });
  return flows
    .filter((flow) => !flow.builtIn && !flow.isDefault)
    .map(({ id, name, trigger, actions }) => ({ id, name, trigger, actions }));
}
