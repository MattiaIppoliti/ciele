import type { Conversation, StoredMessage, StoredTurnTrace } from "@agent-hub/core";
import { effectiveOperatorState, waitExpiresAt, waitTimedOut } from "@agent-hub/core";

/**
 * What the Widget needs to know about who answers its Conversation (#1082,
 * #1083), and the poll cadence that follows from it. Pure, so the "an idle
 * Widget makes no extra requests" rule is tested here rather than in a
 * component vitest cannot load.
 */
export interface WidgetLiveState {
  state: "ai" | "waiting" | "held";
  /** The Member answering, when held. */
  operatorName: string | null;
  /** When an unanswered wait hands back to the AI, when waiting. */
  waitExpiresAt: string | null;
  /** A wait ran out with nobody taking over: tell the Visitor and offer the desk's other channels. */
  waitTimedOut: boolean;
  /** The desk the wait came from, so the Widget can offer its other channels. */
  helpDeskId: string | null;
}

export function widgetLiveState(conversation: Conversation | null, now: Date): WidgetLiveState {
  const operator = conversation?.operator;
  const state = effectiveOperatorState(operator, now);
  return {
    state,
    operatorName: state === "held" ? operator?.memberName ?? null : null,
    waitExpiresAt: state === "waiting" ? waitExpiresAt(operator)?.toISOString() ?? null : null,
    waitTimedOut: waitTimedOut(operator, now),
    helpDeskId: operator?.waitingHelpDeskId ?? null,
  };
}

/**
 * The part of a trace the Widget's Thinking panel renders. An allow-list, so a
 * record added beside `steps` later (as the pre-flight, guardrail and PII
 * masking ones were) stays with the Organization until someone adds it here.
 */
function widgetTrace(trace: StoredTurnTrace | null): StoredTurnTrace | null {
  if (!trace || trace.steps.length === 0) return null;
  const { steps, searchCount, truncated, iteration, iterationLimit } = trace;
  return { steps, searchCount, truncated, iteration, iterationLimit };
}

/**
 * A stored message as a Visitor may see it: the operator's Member id is an
 * internal identifier, so only the display name leaves, and the trace is cut
 * to what the Widget shows.
 */
export function widgetMessage(message: StoredMessage): StoredMessage {
  const visible = { ...message, trace: widgetTrace(message.trace) };
  delete visible.authorMemberId;
  return visible;
}

/** Milliseconds between polls while a person is answering or awaited. */
export const LIVE_POLL_MS = 3_000;

/**
 * How long after the Visitor's last message the Widget keeps a slow check
 * going while the AI answers, so a Member who takes a live Conversation over
 * reaches a Visitor who is still there. After this the Widget is idle and
 * makes no requests at all.
 */
export const LIVE_LINGER_MS = 5 * 60_000;
export const LIVE_LINGER_POLL_MS = 15_000;

/** What the request id of a turn that goes on after a timed Wait starts with (`wait-runtime.ts`). */
export const WAIT_TURN_PREFIX = "wait-";
/** How long after a Wait is over the Widget keeps the fast check going. */
const WAIT_FAST_MS = 60_000;

interface ChatRow { role: string; parts?: readonly { type: string }[]; resumedWait?: string }
const isTimedWait = (part: { type: string }): part is { type: "wait"; waitId: string; resumeAt: string } =>
  part.type === "wait" && "waitId" in part && "resumeAt" in part && Boolean(part.waitId && part.resumeAt);

/** When the timed Waits of a chat are over, without those the Flow already went on after. */
export function openWaits(messages: readonly ChatRow[]): string[] {
  const resumed = new Set(messages.map((message) => message.resumedWait));
  return messages.flatMap((message) =>
    (message.parts ?? []).flatMap((part) => (isTimedWait(part) && !resumed.has(part.waitId) ? [part.resumeAt] : []))
  );
}

/**
 * The delay before the next check for one Wait. A check at or after its time is
 * what makes the Flow go on. Null once nothing came for a few minutes: the
 * Flow was stopped, or the scheduled job runs it.
 */
function waitPollDelay(resumeAt: string, now: number): number | null {
  const late = now - Date.parse(resumeAt);
  if (late < 0) return -late;
  if (late < WAIT_FAST_MS) return LIVE_POLL_MS;
  return late < LIVE_LINGER_MS ? LIVE_LINGER_POLL_MS : null;
}

/** Whether an open timed Wait of this Conversation is over, so its job can run now. */
export function flowWaitDue(conversation: Conversation | null, now: Date): boolean {
  const pending = conversation?.metadata.pendingWait;
  return pending?.until === "time" && Boolean(pending.resumeAt) && Date.parse(pending.resumeAt!) <= now.getTime();
}

/**
 * The delay before the next poll, or null for none. Held or waiting: poll
 * every few seconds. Answered by the AI: a slow check only while the Visitor
 * was active in the last few minutes, and one when a timed Wait is over.
 */
export function nextLivePollDelay(input: {
  state: WidgetLiveState["state"] | null;
  lastVisitorMessageAt: number | null;
  now: number;
  /** When the open Waits are over (`openWaits`). */
  waits?: readonly string[];
}): number | null {
  if (input.state === "held" || input.state === "waiting") return LIVE_POLL_MS;
  const lingers = input.lastVisitorMessageAt !== null && input.now - input.lastVisitorMessageAt < LIVE_LINGER_MS;
  const delays = [
    ...(lingers ? [LIVE_LINGER_POLL_MS] : []),
    ...(input.waits ?? []).map((resumeAt) => waitPollDelay(resumeAt, input.now)).filter((delay) => delay !== null),
  ];
  return delays.length > 0 ? Math.min(...delays) : null;
}

/** Appends messages the client has not seen, by id, keeping server order. */
export function mergeById<T extends { id: string }>(seen: readonly T[], incoming: readonly T[]): T[] {
  const ids = new Set(seen.map((message) => message.id));
  return [...seen, ...incoming.filter((message) => !ids.has(message.id))];
}
