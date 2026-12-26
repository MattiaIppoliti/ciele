import type { OutboundWebhookEventType } from "./outbound-webhooks";
import type { FlowAction, FlowTriggerSettings } from "./types";

/**
 * Flows that start from something that happens in the product.
 *
 * The events are the outbound webhook ones, so there is one catalogue and one
 * payload. Only the rules live here, because the Flow Builder loads this file
 * with its first bytes; what an event says is in `flow-event-text.ts`. The
 * database holds the same list in `private.queue_event_flows`, and
 * `flow-events.security.test.ts` in packages/db holds the two together.
 */
export const FLOW_EVENT_TYPES = [
  "conversation.escalated",
  "conversation.rated",
  "feedback.negative",
  "conversation.closed",
  "conversation.assigned",
  "response_target.missed",
  "improvement.created",
  "knowledge.sync_failed",
] as const satisfies readonly OutboundWebhookEventType[];

export type FlowEventType = (typeof FLOW_EVENT_TYPES)[number];

/** The highest score that counts as low when a Flow does not say. */
export const DEFAULT_MAX_SCORE = 2;

export function isFlowEventType(value: unknown): value is FlowEventType {
  return FLOW_EVENT_TYPES.some((type) => type === value);
}

/**
 * What stops a Flow with this trigger from running, or null. Asked when it is
 * saved, drafted, published and run.
 *
 * The loop rule is the one edge that would close a circle: of the actions this
 * trigger may run, only Improvement causes an event a Flow can start from. An
 * action added later that causes one has to be added here.
 */
export function internalEventIssue(
  settings: FlowTriggerSettings | undefined,
  actions: readonly FlowAction[]
): string | null {
  const type = settings?.internalEvent?.type;
  if (!isFlowEventType(type)) return "Choose the event that starts this flow";
  if (type === "improvement.created" && actions.includes("improvement")) {
    return "This flow would start itself. Remove the Improvement action.";
  }
  return null;
}
