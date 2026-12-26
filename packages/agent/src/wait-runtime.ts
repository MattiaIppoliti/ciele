import { chosenBranchPath, flowActionSteps, flowForActionStep, suppressesTurn, waitStopsOnMessage } from "@agent-hub/core";
import type { Conversation, Flow, FlowContinuation } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { continuationStopReason, restoreContinuationCredentials, type GateCheckpointFactory } from "./flow-continuation";
import { stopFlowRun } from "./flow-run";
import type { JobHandler } from "./jobs";
import { runContinuationTurn } from "./resume-gate-turn";
import type { WaitRuntime } from "./types";

/**
 * Waits in a Flow: the pauses that nobody outside the Conversation settles.
 * They use the checkpoint of the two gates (`flow-continuation.ts`) but have no
 * row of their own, so `settleFlowWait` is what makes one go on exactly once.
 */

const waitKey = (waitId: string) => `wait:${waitId}`;

/** The port the steps call, bound to the turn's system Db like the gates. */
export function dbWaitRuntime(db: Db, conversationId: string, checkpoint: GateCheckpointFactory): WaitRuntime {
  return {
    async open({ resumeAt, ...input }) {
      const continuation = { ...checkpoint("wait", input), resumeAt: resumeAt ?? null };
      const { organizationId, assistantId, flowId, gateId: id } = continuation;
      await db.openFlowGate({ kind: "wait", gate: { organizationId, assistantId, conversationId, flowId }, continuation });
      if ((await db.readFlowContinuation(continuation.id)).continuation?.stoppedAt) {
        throw new Error("This Flow was stopped before the pause.");
      }
      await db.updateConversationMetadata(conversationId, {
        pendingWait: resumeAt ? { id, until: "time", resumeAt } : { id, until: "choice" },
      });
      return { id };
    },
  };
}

/** Takes the marker off the Conversation, unless a later wait has replaced it. */
export async function clearPendingWait(db: Db, conversationId: string, waitId: string): Promise<void> {
  const fresh = await db.getConversation(conversationId);
  if (fresh?.metadata.pendingWait?.id === waitId) await db.updateConversationMetadata(conversationId, { pendingWait: null });
}

/** A Flow that goes on after a wait, from its frozen configuration. */
export interface ResumedWait {
  waitId: string;
  /** The Path the Visitor chose, and the Branch it belongs to. */
  choice?: { branchId: string; pathId: string; label: string };
}

/**
 * What the Visitor's message does to an open choice. The label of a Path
 * continues the Flow in this turn. Any other text closes the choice and is
 * answered like every message, which is what null says.
 *
 * The first message settles it. A retry of the same request finds its own id
 * on the row and goes on, so a request that is sent twice runs one Path once.
 */
export async function settleVisitorChoice(
  db: Db,
  conversation: Conversation,
  message: string,
  requestId: string
): Promise<{ continuation: FlowContinuation; flow: Flow; resume: ResumedWait } | null> {
  const pending = conversation.metadata.pendingWait;
  if (pending?.until !== "choice") return null;
  const id = waitKey(pending.id);
  const { continuation } = await db.readFlowContinuation(id);
  // The request that asked, sent again, is not an answer.
  if (!continuation || continuation.originRequestId === requestId) return null;
  const { snapshot } = continuation;
  const actionIndex = snapshot.actionIndex ?? -1;
  const branch = flowActionSteps(snapshot.flow)[actionIndex];
  const path = branch && chosenBranchPath(flowForActionStep(snapshot.flow, actionIndex).actionSettings.branch, message);
  const live = path
    ? await Promise.all([db.getAssistant(continuation.assistantId), db.listFlows(continuation.assistantId)])
    : null;
  const liveFlow = live?.[1].find((flow) => flow.id === continuation.flowId);
  const stopped = live ? continuationStopReason(continuation, live[0], liveFlow) : "The Visitor wrote something else.";
  const outcome = stopped || !path ? "stopped" : `path:${path.id}`;

  if (!(await db.settleFlowWait(id, { outcome, settledBy: requestId }))) {
    const settled = (await db.readFlowContinuation(id)).continuation;
    if (settled?.settledBy !== requestId || settled.outcome !== outcome) return null;
  }
  if (stopped || !path || !branch || !liveFlow) {
    await stopFlowRun(db, continuation, stopped ?? "This Flow was stopped.");
    await clearPendingWait(db, conversation.id, pending.id);
    return null;
  }
  return {
    continuation,
    flow: restoreContinuationCredentials(snapshot.flow, liveFlow),
    resume: { waitId: pending.id, choice: { branchId: branch.id, pathId: path.id, label: path.label } },
  };
}

const stopsOnMessage = ({ snapshot }: FlowContinuation): boolean =>
  waitStopsOnMessage(flowForActionStep(snapshot.flow, snapshot.actionIndex ?? -1).actionSettings.wait);

const VISITOR_WROTE = "The Visitor wrote again.";

/** Ends an open timed Wait when the Visitor writes, unless its step says to go on. */
export async function stopWaitOnMessage(db: Db, conversation: Conversation, requestId: string): Promise<void> {
  const pending = conversation.metadata.pendingWait;
  if (pending?.until !== "time") return;
  const { continuation } = await db.readFlowContinuation(waitKey(pending.id));
  if (!continuation || continuation.originRequestId === requestId || !stopsOnMessage(continuation)) return;
  if (!(await db.settleFlowWait(continuation.id, { outcome: "stopped", settledBy: requestId }))) return;
  await stopFlowRun(db, continuation, VISITOR_WROTE);
  await clearPendingWait(db, conversation.id, pending.id);
}

/** The request id of the turn that a timed Wait continues in. The Widget reads the prefix. */
const waitTurnId = (waitId: string) => `wait-${waitId}`;

async function closeWait(db: Db, continuation: FlowContinuation, detail: string): Promise<void> {
  await db.settleFlowWait(continuation.id, { outcome: "stopped", settledBy: waitTurnId(continuation.gateId) });
  await stopFlowRun(db, continuation, detail);
  await clearPendingWait(db, continuation.conversationId, continuation.gateId);
}

/**
 * Goes on with a Flow whose timed Wait is over, or ends it without a message.
 * The reasons to end are read right before the turn starts, so what happens in
 * that last moment does not stop it.
 *
 * Settled before it runs: a second drain finds another name on the row, and a
 * retry of this job finds its own.
 */
async function resumeFlowWait(db: Db, waitId: string): Promise<void> {
  const { continuation, originStatus } = await db.readFlowContinuation(waitKey(waitId));
  if (!continuation?.resumeAt) return;
  const turnId = waitTurnId(waitId);
  if (continuation.settledAt && continuation.settledBy !== turnId) return;
  if (originStatus === "running") throw new Error("The original Conversation Turn is still running");
  if (!continuation.stoppedAt && Date.parse(continuation.resumeAt) > Date.now()) throw new Error("This wait is not over yet");
  const [conversation, assistant, flows, since] = await Promise.all([
    db.getConversation(continuation.conversationId),
    db.getAssistant(continuation.assistantId),
    db.listFlows(continuation.assistantId),
    db.listMessagesSince(continuation.conversationId, continuation.createdAt),
  ]);
  if (!conversation) return;
  const liveFlow = flows.find((flow) => flow.id === continuation.flowId);
  const stopped =
    continuationStopReason(continuation, assistant, liveFlow) ??
    (originStatus !== "completed" ? "The original Conversation Turn did not complete." : null) ??
    (suppressesTurn(conversation.operator, new Date()) ? "A person took over the conversation." : null) ??
    (stopsOnMessage(continuation) && since.some((message) => message.role === "user" && message.requestId !== continuation.originRequestId) ? VISITOR_WROTE : null);
  if (stopped || !liveFlow || continuation.outcome === "stopped") {
    return closeWait(db, continuation, stopped ?? "This Flow was stopped.");
  }
  if (!continuation.settledAt && !(await db.settleFlowWait(continuation.id, { outcome: "resumed", settledBy: turnId }))) {
    throw new Error("This wait was settled by someone else");
  }
  await runContinuationTurn({ db, conversation, checkpoint: continuation, liveFlow, turnId, resume: { resumeWait: { waitId } } });
}

/** The durable job behind a timed Wait, queued for the moment it is over. */
export const resumeFlowWaitHandler: JobHandler = {
  async perform(record, { db }) {
    await resumeFlowWait(db, (record.payload as { waitId: string }).waitId);
  },
  async onTerminalFailure(record, { db }) {
    const { continuation } = await db.readFlowContinuation(waitKey((record.payload as { waitId: string }).waitId));
    if (continuation && (!continuation.settledAt || continuation.settledBy === waitTurnId(continuation.gateId))) {
      await closeWait(db, continuation, "The Flow could not go on after the wait.");
    }
  },
};
