import type { Conversation, Flow, FlowContinuation, ReviewRequest, WebhookSubscription } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { stopFlowRun } from "./flow-run";
import { continuationStopReason, restoreContinuationCredentials } from "./flow-continuation";
import type { ConversationTurnInput } from "./turn";

/** Runs the rest of a frozen Flow as a turn of its own, for its side effects: nobody reads the stream. */
export async function runContinuationTurn({
  db, conversation, checkpoint, liveFlow, turnId, resume, simulated = false,
}: {
  db: Db;
  conversation: Conversation;
  checkpoint: FlowContinuation;
  liveFlow: Flow;
  turnId: string;
  resume: Pick<ConversationTurnInput, "resumeReview" | "resumeWebhook" | "resumeWait">;
  simulated?: boolean;
}): Promise<void> {
  const { snapshot, organizationId } = checkpoint;
  const connections = await db.listProviderConnections(organizationId);
  const { streamConversationTurn } = await import("./turn");
  const stream = await streamConversationTurn({
    db,
    assistant: snapshot.assistant,
    flows: [restoreContinuationCredentials(snapshot.flow, liveFlow)],
    skills: snapshot.skills,
    publicationId: snapshot.publicationId ?? undefined,
    continuation: checkpoint,
    connections,
    organizationId,
    subjectType: conversation.subjectType,
    subjectId: conversation.subjectId,
    conversationId: conversation.id,
    message: snapshot.message,
    turnId,
    ...resume,
    metadata: conversation.metadata,
    // Simulated gates retain the operator surface's diagnostics and connectors.
    keyResolution: simulated ? { surface: "preview" } : undefined,
    signal: new AbortController().signal,
  });
  const output = await new Response(stream).text();
  const events = output.trim().split("\n").filter(Boolean).map(line => JSON.parse(line) as { type: string });
  if (!events.some(event => event.type === "done")) throw new Error("Flow continuation did not commit");
}

/** Continue a settled gate; return false when its Assistant no longer exists. */
export async function resumeGateTurn({
  db, conversation, gate,
}: {
  db: Db;
  conversation: Conversation;
  gate:
    | { kind: "review"; request: ReviewRequest }
    | { kind: "webhook"; request: WebhookSubscription };
}): Promise<boolean> {
  const { request } = gate;
  const admitted = await db.readFlowContinuation(`${gate.kind}:${request.id}`);
  const checkpoint = admitted.continuation;
  if (checkpoint && admitted.originStatus === "running") throw new Error("The original Conversation Turn is still running");
  const [assistant, flows] = await Promise.all([
    db.getAssistant(request.assistantId),
    db.listFlows(request.assistantId),
  ]);
  const liveFlow = flows.find(flow => flow.id === request.flowId);
  const reason = !checkpoint ? "This pending request predates saved Flow continuations. Start a new request to continue."
    : continuationStopReason(checkpoint, assistant, liveFlow)
      ?? (admitted.originStatus !== "completed" ? "The original Conversation Turn did not complete." : null);
  if (reason || !assistant || !checkpoint) {
    await db.appendMessage({ conversationId: conversation.id, requestId: `${gate.kind}-${request.id}-stopped`, role: "assistant", flowId: request.flowId, content: [{ type: "text", action: gate.kind === "review" ? "human_review" : "http_webhook", text: reason ?? "This Flow was stopped." }] });
    await stopFlowRun(db, checkpoint, reason ?? "This Flow was stopped.");
    return true;
  }
  await runContinuationTurn({
    db, conversation, checkpoint, liveFlow: liveFlow!,
    turnId: `${gate.kind}-${request.id}`,
    resume: gate.kind === "review" ? { resumeReview: gate.request } : { resumeWebhook: gate.request },
    simulated: request.simulated,
  });
  return true;
}
