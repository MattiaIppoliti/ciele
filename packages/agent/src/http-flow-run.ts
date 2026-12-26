import { createHash } from "node:crypto";
import type { Assistant, Flow, FlowAction } from "@agent-hub/core";
import { httpFlowMethods, httpFlowRequestVariables, type HttpFlowRequest } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { applyDetachedEffects, runDetachedFlow } from "./detached-flow";
import { saveFlowRun, startFlowRun } from "./flow-run";
import type { ActionContext, ChatReplyPart, RuntimeEvent } from "./types";

/**
 * Running a Flow that an inbound HTTP request started (#843).
 *
 * Deliberately **not** `streamConversationTurn`. That pipeline exists to answer
 * a person: it persists their words, keeps a transcript, spends an AI budget,
 * recalls memory and streams parts to something that renders them. An inbound
 * request has none of those (no Visitor, no widget, no history), and running
 * it through that path would put a machine-to-machine call into the Inbox and
 * the Insights population, which ADR-0010 is careful to keep for Visitors.
 *
 * What a run leaves behind is one Flow Run (`flow-run.ts`): which steps ran and
 * how each ended, what the caller was told, how long it took. Written after
 * the answer is decided and never on the caller's critical path for
 * correctness: a record that failed to write is logged, not turned into a 500.
 *
 * It is also not `runProactiveFlows`: a nudge has nobody waiting on it, and the
 * whole point here is the caller holding a socket for the answer.
 *
 * So it is a third, small dispatcher: no classification (the URL names the
 * Flow), no model, the request's own facts as template variables, and the
 * `respond` action's part lifted off the end as the reply. Its loop is
 * `detached-flow.ts`, shared with the Flows an internal event starts, and what
 * all of them share is `ACTION_HANDLERS`, which is the thing that must not fork.
 */

/** What the route sends back. */
export interface HttpFlowResult {
  status: number;
  headers: Record<string, string>;
  body: string;
  /** Actions that ran, in order; also what the run record keeps. */
  ran: FlowAction[];
  /** Set when an action threw; the caller still gets an answer. */
  failed: { action: string; message: string } | null;
}

/**
 * The refusals a route can hit before any action runs. Separated from the
 * result because none of them is the Flow's answer: they are reasons it never
 * ran, and a route must not dress them up as one.
 */
export type HttpFlowRefusal =
  | { reason: "not_found" }
  | { reason: "disabled" }
  | { reason: "wrong_trigger" }
  | { reason: "method_not_allowed"; allowed: string[] };

export function refuseHttpFlow(
  flow: Flow | null,
  method: string
): HttpFlowRefusal | null {
  if (!flow) return { reason: "not_found" };
  if ((flow.trigger ?? "message") !== "http_request") return { reason: "wrong_trigger" };
  // Disabled is deliberately distinct from missing: an Editor who turned a Flow
  // off wants to hear that it is off, not that their URL is wrong.
  if (!flow.enabled) return { reason: "disabled" };
  const allowed = httpFlowMethods(flow);
  if (!allowed.includes(method.toUpperCase() as (typeof allowed)[number])) {
    return { reason: "method_not_allowed", allowed };
  }
  return null;
}

/**
 * Dispatch one inbound Flow and collect its answer.
 *
 * A Flow that never reaches a `respond` answers 204: it did its work and said
 * nothing, which is a real thing for a Flow to do and reads better than a 200
 * with an empty body pretending to be an answer.
 *
 * An action that throws does not take the response with it. The Flow's earlier
 * actions have already happened (a record was created, an email went), and
 * the caller needs to be told the request was received and then went wrong,
 * not left to guess from a socket that closed.
 */
export async function runHttpFlow(options: {
  db: Db;
  assistant: Assistant;
  flow: Flow;
  request: HttpFlowRequest;
  /** The Publication the Flow was read from, for the run record. */
  publicationId?: string | null;
  platformPrompt?: string;
  emit?: (event: RuntimeEvent) => void;
  signal?: AbortSignal;
  now?: () => number;
  /** A Flow Test: these run the steps, and nothing is recorded or counted. */
  test?: Pick<ActionContext, "interceptStep" | "connectorRuntime">;
}): Promise<HttpFlowResult> {
  const { db, assistant, flow, request, platformPrompt, emit, signal } = options;
  const now = options.now ?? Date.now;
  const startedAt = now();

  const run = startFlowRun(flow, assistant.id);
  // `workflow.message` is the request body, so a step written against a chat
  // Flow still has something sensible to read.
  const { parts, effects, ran, failed } = await runDetachedFlow({
    db, assistant, flow, trigger: "http_request", message: request.body,
    templateContext: httpFlowRequestVariables(request),
    run, platformPrompt, emit, signal, test: options.test,
  });

  // A test's interceptor has already applied the effects the Member turned on.
  if (!options.test) await applyDetachedEffects(effects, {
    db,
    organizationId: assistant.organizationId,
    flow,
    run,
    emailKey: (index) => emailIdempotencyKey(flow.id, index, request),
  });

  const response = [...parts]
    .reverse()
    .find((part): part is Extract<ChatReplyPart, { type: "http_response" }> =>
      part.type === "http_response"
    );
  const result: HttpFlowResult = response
    ? { status: response.status, headers: response.headers, body: response.body, ran, failed }
    : // 500 when an action threw before the Flow could answer: the caller's
      // request was not completed, and a 204 would say it was.
      { status: failed ? 500 : 204, headers: {}, body: "", ran, failed };

  if (options.test) return result;

  await saveFlowRun(db, run, {
    organizationId: assistant.organizationId,
    trigger: "http_request",
    conversationId: null,
    publicationId: options.publicationId ?? null,
    method: request.method.toUpperCase(),
    status: result.status,
    durationMs: Math.max(0, now() - startedAt),
    ended: result.status >= 500 ? { state: "failed", detail: `The flow answered ${result.status}.` } : undefined,
  });
  try {
    // Counted, never priced (#854): the run record above says what happened,
    // this says how often it happens. A 5xx is our side failing; anything else
    // answered the caller.
    await db.recordUsageEvents([
      {
        organizationId: assistant.organizationId,
        operation: "http_flow_run",
        unit: "invocation",
        status: result.status >= 500 ? "failed" : "succeeded",
        quantity: 1,
        spenders: { flowId: flow.id },
        surface: "http_flow",
        assistantId: assistant.id,
      },
    ]);
  } catch (error) {
    // Best effort: a count that could not be written is logged, never a 500.
    console.error(`[http-flow] run of flow ${flow.id} was not counted:`, error);
  }
  return result;
}

/**
 * The email dedup key for one step of one inbound call.
 *
 * A turn keys its email off the durable claim it is running under. An inbound
 * run has no claim, and the key here embedded `Date.now()`, which made it
 * unique per invocation and so defeated the transport's dedup entirely: the
 * retry every HTTP client makes on a timeout sent the email a second time.
 *
 * The caller's own `Idempotency-Key` is the identity when it sends one, which
 * is the header that already means exactly this and the only thing that can
 * tell a retry from a genuine repeat. Without it the request's content is the
 * best available stand-in — with the cost that two identical calls inside the
 * transport's window collapse to one email, which is why a caller that repeats
 * itself deliberately (a nightly ping) should send the header.
 */
export function emailIdempotencyKey(
  flowId: string,
  actionIndex: number,
  request: HttpFlowRequest
): string {
  const supplied = request.headers["idempotency-key"]?.trim();
  const identity =
    supplied ||
    createHash("sha256")
      .update(
        JSON.stringify({
          method: request.method.toUpperCase(),
          body: request.body,
          query: request.query,
        })
      )
      .digest("hex")
      .slice(0, 32);
  return `http-flow:${flowId}:${actionIndex}:${identity}`.slice(0, 256);
}
