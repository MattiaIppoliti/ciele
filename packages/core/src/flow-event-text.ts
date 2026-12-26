import { isFlowEventType, type FlowEventType } from "./flow-events";
import { OUTBOUND_WEBHOOK_EXAMPLES, isOutboundWebhookEvent, type OutboundWebhookEvent } from "./outbound-webhooks";

/** What an internal event says to a person and to the steps of a Flow. */
export type FlowEvent = Extract<OutboundWebhookEvent, { type: FlowEventType }>;

export const FLOW_EVENT_LABELS: Record<FlowEventType, string> = {
  "conversation.escalated": "A conversation is escalated",
  "conversation.rated": "A visitor gives a low rating",
  "feedback.negative": "An answer gets a thumbs down",
  "conversation.closed": "A conversation is closed",
  "conversation.assigned": "A conversation is assigned",
  "response_target.missed": "A response target is missed",
  "improvement.created": "An improvement is created",
  "knowledge.sync_failed": "A knowledge sync fails",
};

export function isFlowEvent(value: unknown): value is FlowEvent {
  return isOutboundWebhookEvent(value) && isFlowEventType(value.type);
}

/** The event a Flow Test runs with. */
export function exampleFlowEvent(type: FlowEventType, organizationId: string, now: Date): FlowEvent {
  return {
    id: "event-example",
    type,
    createdAt: now.toISOString(),
    organizationId,
    data: OUTBOUND_WEBHOOK_EXAMPLES[type],
  } as FlowEvent;
}

/** The page of the console the event is about. */
function eventPath(event: FlowEvent): string {
  switch (event.type) {
    case "improvement.created":
      return `/improvements/${encodeURIComponent(event.data.id)}`;
    case "knowledge.sync_failed":
      // The Alert says why a Source failed; an Import has a page of its own.
      return event.data.importId ? `/library/imports/${encodeURIComponent(event.data.importId)}` : "/alerts";
    case "feedback.negative":
      return `/inbox?conversation=${encodeURIComponent(event.data.conversationId)}`;
    default:
      return event.data.inboxUrl;
  }
}

function eventUrl(event: FlowEvent, origin: string): string {
  const path = eventPath(event);
  return path.startsWith("/") ? `${origin.replace(/\/+$/, "")}${path}` : path;
}

/** What happened, without the link. Never Visitor text. */
export function eventSummary(event: FlowEvent): string {
  switch (event.type) {
    case "conversation.escalated":
      return `A Visitor asked for a person in ${event.data.assistantName}, help desk ${event.data.helpDeskName}.`;
    case "conversation.rated":
      return `Low rating, ${event.data.score} of 5, in ${event.data.assistantName}.`;
    case "feedback.negative":
      return "An answer got a thumbs down.";
    case "conversation.closed":
      return `A conversation in ${event.data.assistantName} was closed.`;
    case "conversation.assigned":
      return `A conversation in ${event.data.assistantName} was assigned to ${event.data.assigneeName}.`;
    case "response_target.missed":
      return `${event.data.target === "solve" ? "The solve time" : "The first reply time"} was missed in ${event.data.assistantName}${event.data.helpDeskName ? `, help desk ${event.data.helpDeskName}` : ""}.`;
    case "improvement.created":
      return `New improvement: ${event.data.title}.`;
    case "knowledge.sync_failed":
      return `Knowledge sync failed: ${event.data.name}.`;
  }
}

/** `{{workflow.message}}` of a run: what happened, and where to look. */
export function eventSentence(event: FlowEvent, origin: string): string {
  return `${eventSummary(event)} ${eventUrl(event, origin)}`;
}

/** The `event.*` template variables. A field the event left empty reads as an empty text. */
export function eventFlowVariables(event: FlowEvent, origin: string): Record<string, string> {
  const url = eventUrl(event, origin);
  return {
    ...Object.fromEntries(Object.entries(event.data).map(([key, value]) => [`event.${key}`, value === null ? "" : String(value)])),
    "event.type": event.type,
    "event.createdAt": event.createdAt,
    "event.url": url,
    ...("conversationId" in event.data ? { "event.inboxUrl": url } : {}),
  };
}
