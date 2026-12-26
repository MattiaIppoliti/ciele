import {
  DEFAULT_MAX_SCORE,
  FLOW_EVENT_LABELS,
  eventFlowVariables,
  eventSentence,
  eventSummary,
  flowRunFailure,
  internalEventIssue,
  isFlowEvent,
  type Assistant,
  type BackgroundJob,
  type Flow,
  type FlowEvent,
  type Publication,
} from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { applyDetachedEffects, runDetachedFlow, type DetachedFlowOptions, type DetachedFlowResult } from "./detached-flow";
import { beginFlowRun, finishFlowRun, startFlowRun, thrownDetail, type FlowRunDraft, type RunEnd } from "./flow-run";
import { alertKeys, signalHealth } from "./health";
import { nonRetryable } from "./job-errors";
import type { JobHandler } from "./jobs";
import { errorMessageOf } from "./telemetry";
import { platformAppOrigin } from "./template";

/**
 * Running a Flow that an internal event started.
 *
 * The database queues one job per Flow and event, in the transaction of the
 * event itself. What runs is the Flow of the latest Publication; the live Flow
 * is asked too, so turning it off stops it at once, because nobody watches
 * these runs.
 *
 * A step is never repeated: a Slack message and an API call cannot be taken
 * back. The run row carries the job's id and is written before the first step,
 * so a job that comes back finds it and stops. Only what comes before that row
 * may throw, and so only that is retried.
 */

/** Runs of one Flow in an hour. More are skipped, not delayed: a delayed loop never ends. */
export const EVENT_FLOW_RUNS_PER_HOUR = 100;
const HOUR_MS = 60 * 60_000;

interface ReadyFlow {
  assistant: Assistant;
  flow: Flow;
  publication: Publication;
}

const startsOnEvents = (flow: Flow | null | undefined): flow is Flow => Boolean(flow?.enabled) && flow?.trigger === "internal_event";

/** The published Flow this event starts, or null for the many good reasons not to run. */
async function readyFlow(db: Db, organizationId: string, flowId: string, event: FlowEvent): Promise<ReadyFlow | null> {
  const live = await db.getFlow(flowId);
  if (!startsOnEvents(live)) return null;
  const [assistant, publication] = await Promise.all([db.getAssistant(live.assistantId), db.getLatestPublication(live.assistantId)]);
  if (!publication || assistant?.organizationId !== organizationId) return null;
  const flow = publication.config.flows.find((candidate) => candidate.id === flowId);
  if (!startsOnEvents(flow)) return null;
  const settings = flow.triggerSettings?.internalEvent;
  if (settings?.type !== event.type || internalEventIssue(flow.triggerSettings, flow.actions)) return null;
  return { assistant, flow, publication };
}

/**
 * The event as it is now, or null when it no longer applies. A Visitor may
 * change a rating, so the score is the Conversation's and not the event's.
 */
async function currentEvent(db: Db, event: FlowEvent, flow: Flow): Promise<FlowEvent | null> {
  if (!("conversationId" in event.data)) return event;
  const conversation = await db.getConversation(event.data.conversationId);
  if (!conversation || conversation.subjectType === "member") return null;
  if (event.type !== "conversation.rated") return event;
  const score = conversation.metadata.csatScore;
  if (typeof score !== "number" || score > (flow.triggerSettings?.internalEvent?.maxScore ?? DEFAULT_MAX_SCORE)) return null;
  return { ...event, data: { ...event.data, score } };
}

/** The steps of one event, shared by a real run and a Flow Test. */
export function runEventFlowSteps(
  options: Pick<DetachedFlowOptions, "db" | "assistant" | "flow" | "run" | "signal" | "test"> & { event: FlowEvent }
): Promise<DetachedFlowResult> {
  const { event, ...rest } = options;
  const origin = platformAppOrigin();
  return runDetachedFlow({
    ...rest,
    trigger: "internal_event",
    message: eventSentence(event, origin),
    templateContext: eventFlowVariables(event, origin),
    continueAfterFailure: true,
  });
}

/** Runs the steps and their effects on a row that exists. Never throws. */
async function runRecorded(db: Db, { assistant, flow }: ReadyFlow, event: FlowEvent, run: FlowRunDraft): Promise<RunEnd | undefined> {
  try {
    const { effects } = await runEventFlowSteps({ db, assistant, flow, event, run });
    await applyDetachedEffects(
      // The handlers write for a chat; here the event is the subject.
      effects.map((effect) =>
        effect.kind === "send_email" ? { ...effect, subject: `${FLOW_EVENT_LABELS[event.type]}: ${assistant.title}` }
        : effect.kind === "create_improvement" ? { ...effect, title: `Review: ${eventSummary(event)}` }
        : effect
      ),
      {
        db, organizationId: assistant.organizationId, flow, run,
        messageId: event.type === "feedback.negative" ? event.data.messageId : null,
        conversationId: "conversationId" in event.data ? event.data.conversationId : null,
        emailKey: (index) => `event-flow:${run.id}:${index}`,
      }
    );
    return undefined;
  } catch (error) {
    console.error(`[event-flow] flow ${flow.id} broke outside its steps:`, errorMessageOf(error));
    return { state: "failed", detail: thrownDetail(error, "") };
  }
}

async function signalRun(db: Db, organizationId: string, flow: Pick<Flow, "id" | "name">, failure: string | null): Promise<void> {
  const key = alertKeys.eventFlow(flow.id);
  await signalHealth(
    db,
    organizationId,
    failure === null
      ? { key, healthy: true }
      : { key, healthy: false, alert: { type: "system", title: `Flow failed: ${flow.name}`, detail: `${failure} Open the runs of the flow to see each step.` } },
    "event-flow"
  );
}

export const eventFlowHandler: JobHandler = {
  async perform(record: BackgroundJob, { db }) {
    const { flowId, event } = record.payload;
    if (typeof flowId !== "string" || !isFlowEvent(event) || event.organizationId !== record.organizationId) {
      throw nonRetryable("Invalid event-flow job payload");
    }
    const { organizationId } = record;
    const runs = db.table("httpFlowRuns");

    const started = await runs.get(record.id);
    if (started) {
      // The worker that began it is gone. What it did is not known, so nothing is repeated.
      if (started.finishedAt) return;
      const detail = "The run was interrupted and was not repeated.";
      await finishFlowRun(db, { id: started.id, flowId, assistantId: started.assistantId, steps: started.steps ?? [] }, { state: "failed", detail });
      const flow = await db.getFlow(flowId);
      if (flow) await signalRun(db, organizationId, flow, detail);
      return;
    }

    const ready = await readyFlow(db, organizationId, flowId, event);
    const current = ready && (await currentEvent(db, event, ready.flow));
    if (!ready || !current) return;
    const { flow, assistant, publication } = ready;

    const limitKey = alertKeys.eventFlowLimit(flowId);
    const recent = await runs.list({ flowId }, { limit: EVENT_FLOW_RUNS_PER_HOUR });
    const oldest = recent.length === EVENT_FLOW_RUNS_PER_HOUR ? Math.min(...recent.map((row) => Date.parse(row.createdAt))) : null;
    if (oldest !== null && Date.now() - oldest < HOUR_MS) {
      await signalHealth(db, organizationId, {
        key: limitKey,
        healthy: false,
        alert: {
          type: "system",
          title: `Flow skipped events: ${flow.name}`,
          detail: `This flow ran ${EVENT_FLOW_RUNS_PER_HOUR} times in an hour. Check that it does not start itself.`,
        },
      }, "event-flow");
      return;
    }

    const run = startFlowRun(flow, assistant.id, record.id);
    await beginFlowRun(db, run, {
      organizationId,
      trigger: "internal_event",
      eventType: current.type,
      conversationId: "conversationId" in current.data ? current.data.conversationId : null,
      publicationId: publication.id,
    });

    const ended = await runRecorded(db, ready, current, run);
    await finishFlowRun(db, run, ended);
    const failure = ended?.detail ?? flowRunFailure(run.steps).failedMessage;
    const failed = Boolean(ended) || run.steps.some((step) => step.state === "failed");
    await signalRun(db, organizationId, flow, failed ? (failure ?? "A step failed.") : null);
    await signalHealth(db, organizationId, { key: limitKey, healthy: true }, "event-flow");
    try {
      await db.recordUsageEvents([
        {
          organizationId,
          operation: "http_flow_run",
          unit: "invocation",
          status: failed ? "failed" : "succeeded",
          quantity: 1,
          spenders: { flowId },
          surface: "http_flow",
          assistantId: assistant.id,
        },
      ]);
    } catch (error) {
      console.error(`[event-flow] run of flow ${flowId} was not counted:`, errorMessageOf(error));
    }
  },
};
