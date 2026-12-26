import {
  actionAllowedForTrigger,
  flowActionSteps,
  flowForActionStep,
  stepRuns,
  type Assistant,
  type Flow,
  type FlowAction,
  type FlowTrigger,
  type TakenPaths,
} from "@agent-hub/core";
import { raiseImprovement, type Db } from "@agent-hub/db";
import { ACTION_HANDLERS } from "./actions";
import { dbConnectorRuntime } from "./connector-request";
import { sendEmail } from "./email";
import { runFlowStep, withEffectOutcome, type FlowRunDraft } from "./flow-run";
import { getRuntimeHost } from "./host";
import { liveBusinessHours } from "./live-business-hours";
import { createTurnSession } from "./session";
import type { ActionContext, ActionEffect, ChatReplyPart, RuntimeEvent } from "./types";

/**
 * A Flow with no Conversation behind it: an inbound HTTP call (#843) or an
 * internal event. Both run the same steps in the same way, so the loop is here
 * once; who started the run, and who hears about it, is the caller's.
 */
export interface DetachedFlowOptions {
  db: Db;
  assistant: Assistant;
  flow: Flow;
  trigger: FlowTrigger;
  /** `{{workflow.message}}`: there is no Visitor, so the caller says what stands in for one. */
  message: string;
  templateContext: Record<string, string>;
  run: FlowRunDraft;
  /** An HTTP caller waits for one answer; an event run has more steps worth doing. */
  continueAfterFailure?: boolean;
  platformPrompt?: string;
  emit?: (event: RuntimeEvent) => void;
  signal?: AbortSignal;
  /** A Flow Test: these run the steps, and nothing is recorded or counted. */
  test?: Pick<ActionContext, "interceptStep" | "connectorRuntime">;
}

export interface DetachedFlowResult {
  parts: ChatReplyPart[];
  effects: ActionEffect[];
  /** Actions that ran, in order. */
  ran: FlowAction[];
  /** The first action that threw. */
  failed: { action: string; message: string } | null;
}

export async function runDetachedFlow(options: DetachedFlowOptions): Promise<DetachedFlowResult> {
  const { db, assistant, flow, trigger, message, run, platformPrompt = "", signal } = options;
  const result: DetachedFlowResult = { parts: [], effects: [], ran: [], failed: null };

  const ctx: ActionContext = {
    assistant,
    platformPrompt,
    flow,
    message,
    history: [],
    templateContext: {
      ...options.templateContext,
      "workflow.message": message,
      "workflow.name": flow.name,
    },
    // No model, which is also why a run writes nothing to the usage ledger
    // today (#849): with no chat model and no knowledge searcher, a Search
    // knowledge action degrades to its no-model text and neither generates nor
    // embeds. The `http_flow` usage surface exists for the day that changes;
    // whatever gains a model here attributes to it and to `flow.id`.
    chatModel: null,
    // No Conversation, so no session state to carry: a run is stateless by
    // construction, and the empty session is what says so.
    session: createTurnSession("", {}),
    skills: [],
    priorParts: result.parts,
    emit: options.emit ?? (() => {}),
    signal,
    previewSurface: false,
    // Connector actions (#839) run under the Organization's own Connections,
    // never a Member's: there is no Member here. Same line the widget draws.
    connectorRuntime: dbConnectorRuntime(db, assistant.organizationId, {
      allowPersonal: false,
      memberId: null,
    }),
    branchClock: { businessHours: await liveBusinessHours(db, assistant.organizationId, [flow]) },
    ...options.test,
  };
  const steps = flowActionSteps(flow);
  const taken: TakenPaths = {};

  for (const [actionIndex, action] of flow.actions.entries()) {
    if (signal?.aborted) break;
    // The save-time gate is the first of two; this is the second. A Flow whose
    // trigger changed after it was written must not run an action that trigger
    // never allowed.
    if (!actionAllowedForTrigger(action, trigger) || !stepRuns(steps[actionIndex], taken)) continue;
    const handler = ACTION_HANDLERS[action];
    if (!handler) continue;
    ctx.sourceFlow = flow;
    ctx.flow = flowForActionStep(flow, actionIndex);
    ctx.actionIndex = actionIndex;
    result.ran.push(action);
    try {
      const step = await runFlowStep(ctx, action, handler, run);
      result.parts.push(...step.parts);
      if (step.path) taken[steps[actionIndex]!.id] = step.path.id;
      if (step.effects) result.effects.push(...step.effects);
      if (step.templatePatch) {
        ctx.templateContext = { ...ctx.templateContext, ...step.templatePatch };
      }
      if (step.halt) break;
    } catch (error) {
      result.failed ??= { action, message: error instanceof Error ? error.message : String(error) };
      if (!options.continueAfterFailure) break;
    }
  }
  return result;
}

/** Hands a Task to the host, which owns Projects and who may see them. */
export async function deliverTask(effect: Extract<ActionEffect, { kind: "create_task" }>, organizationId: string, conversationId?: string | null): Promise<void> {
  const { createFlowTask } = getRuntimeHost();
  if (!createFlowTask) throw new Error("Tasks are not available here.");
  const { projectId, title, description, priority } = effect;
  await createFlowTask({ organizationId, projectId, title, description, priority, ...(conversationId ? { conversationId } : {}) });
}

/**
 * The deferred effects, applied without a Conversation. The effect-only
 * handlers (`improvement`, `create_task`, `send_email`) say what should happen and leave the
 * doing to the turn that persisted the message. There is no such turn here, so
 * they are applied now, each on its own: one failing never takes the others.
 */
export async function applyDetachedEffects(
  effects: ActionEffect[],
  ctx: {
    db: Db;
    organizationId: string;
    flow: Pick<Flow, "id" | "name" | "assistantId">;
    run: FlowRunDraft;
    /** The answer an Improvement is about, when the run has one. */
    messageId?: string | null;
    /** The Conversation a Task links back to, when the run has one. */
    conversationId?: string | null;
    emailKey: (index: number) => string;
  }
): Promise<void> {
  for (const [index, effect] of effects.entries()) {
    try {
      if (effect.kind === "create_improvement") {
        await raiseImprovement(ctx.db, ctx.organizationId, {
          title: effect.title,
          source: "flow_action",
          assistantId: ctx.flow.assistantId,
          messageId: ctx.messageId ?? null,
        });
      } else if (effect.kind === "create_task") {
        await deliverTask(effect, ctx.organizationId, ctx.conversationId);
      } else {
        const delivery = await sendEmail(effect, { idempotencyKey: ctx.emailKey(index) });
        if (!delivery.delivered) throw new Error(`Email ${delivery.reason}`);
      }
    } catch (error) {
      console.error(`[detached-flow] ${effect.kind} failed for flow ${ctx.flow.id}:`, error);
      ctx.run.steps = withEffectOutcome(ctx.run.steps, effect, false);
    }
  }
}
