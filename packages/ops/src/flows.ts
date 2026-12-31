import { z } from "zod";
import { requireBusinessHours } from "./business-hours";
import type { Flow, FlowCondition, FlowAction, FlowActionSettings, FlowRun, FlowTrigger, FlowTriggerSettings } from "@agent-hub/core";
import {
  FLOW_EVENT_LABELS,
  FLOW_EVENT_TYPES,
  OUTBOUND_WEBHOOK_EVENTS,
  internalEventIssue,
  isProactiveTrigger,
  actionAllowedForTrigger,
  branchCalendarIds,
  flowPathIssue,
  flowForActionStep,
  flowStepEffect,
  flowTriggerKind,
  mergeFlowSecrets,
  redactFlowSecrets,
  redactFlowsSecrets,
  withReviewBeforeConnectorWriteSteps,
} from "@agent-hub/core";
import {
  FLOW_ACTIONS_WITH_SETTINGS,
  FLOW_CONDITION_KINDS,
  flowActionSchema,
  flowConditionLogicSchema,
  flowInputSchema,
  flowPatchSchema,
  flowTriggerSchema,
} from "./flow-schema";
import type { OperationContext } from "./operation";
import { OperationError, defineOperation } from "./operation";
import { moveToTrash } from "./trash";
import { requireAssistant } from "./assistants";

export { flowInputSchema, flowPatchSchema, flowTriggerSchema } from "./flow-schema";

/**
 * The Flows domain (#621). The router configuration (trigger settings,
 * conditions, action settings) is validated structurally by `flow-schema.ts`
 * (#837), and the trigger/action pairing rule below is the invariant that must
 * hold no matter which surface stored the flow.
 */

/**
 * The trigger/action pairing rule (#541), enforced where it can't be
 * bypassed: a stale client or a direct API call must not store a proactive
 * flow that runs generative actions, or a message flow that answers with an
 * unprompted notification.
 */
export function assertTriggerActions(
  trigger: FlowTrigger,
  actions: FlowAction[] | undefined
) {
  const invalid = (actions ?? []).find(
    (action) => !actionAllowedForTrigger(action, trigger)
  );
  if (invalid) {
    throw new OperationError(
      "invalid_input",
      `The "${invalid}" action cannot run on the "${trigger}" trigger.`
    );
  }
}

/** The action list is authoritative; instance settings cannot add hidden actions. */
function assertActionSteps(actions: FlowAction[] | undefined, settings: FlowActionSettings | undefined) {
  if (!settings?.steps) return;
  if (
    settings.steps.length !== (actions ?? []).length ||
    settings.steps.some((step, index) => step.action !== actions?.[index])
  ) {
    throw new OperationError("invalid_input", "Action steps must match the Flow actions in order.");
  }
}

/** A Branch every surface refuses for the same reason, and the calendars its rules read. */
async function assertFlowPaths(
  ctx: OperationContext,
  trigger: FlowTrigger,
  flow: { actions?: FlowAction[]; actionSettings?: FlowActionSettings }
) {
  const checked = { actions: flow.actions ?? [], actionSettings: flow.actionSettings ?? {}, customMessage: "" };
  const issue = flowPathIssue(checked, trigger);
  if (issue) throw new OperationError("invalid_input", issue);
  for (const id of new Set(branchCalendarIds(checked))) await requireBusinessHours(ctx, id);
}

/** The event is chosen, and the Flow cannot start itself. */
function assertInternalEvent(trigger: FlowTrigger, settings: FlowTriggerSettings | undefined, actions: readonly FlowAction[] | undefined) {
  const issue = trigger === "internal_event" ? internalEventIssue(settings, actions ?? []) : null;
  if (issue) throw new OperationError("invalid_input", issue);
}

async function assertFlowConditions(ctx: OperationContext, trigger: FlowTrigger, conditions: readonly FlowCondition[]) {
  if (isProactiveTrigger(trigger) && conditions.length) throw new OperationError("invalid_input", "Proactive Flows cannot have conditions");
  if (flowTriggerKind(trigger) === "event" && conditions.length) throw new OperationError("invalid_input", "A Flow started by an event cannot have conditions");
  for (const condition of conditions) if (condition.kind === "schedule" && condition.mode === "business_hours") await requireBusinessHours(ctx, condition.businessHoursId);
}

/** Flow id → Flow whose Assistant belongs to the caller's org, or not_found. */
async function requireFlow(ctx: OperationContext, id: string): Promise<Flow> {
  const flow = await ctx.db.getFlow(id);
  if (!flow) throw new OperationError("not_found", "Flow not found");
  await requireAssistant(ctx, flow.assistantId);
  return flow;
}

/**
 * What a Flow may contain, served rather than guessed.
 *
 * The Flow Builder knows the catalogue because it renders it, and the Flows
 * Agent is handed it in its prompt. Every other author, a script against
 * `/api/v1`, an MCP client, had to infer it from a rejection. `flow-schema.ts`
 * at least produces rejections now; this is the half that lets a caller get it
 * right the first time.
 *
 * Derived from the schemas rather than restated: `.options` on the same zod
 * enums the endpoint validates with, so the catalogue cannot describe a Flow
 * the create call would refuse. That is also why the trigger/action pairing is
 * computed through `actionAllowedForTrigger` instead of being written out, the
 * rule has three branches now (message, proactive, http) and a second copy of
 * it would be wrong within a release.
 *
 * Reads no Db and touches no Organization. `member`, because describing the
 * router to somebody who cannot list a Flow is pointless.
 */
export const flowCatalogOp = defineOperation({
  name: "flows.catalog",
  capability: "flows:view",
  effect: "read",
  agents: "offered",
  input: z.object({}),
  entities: () => [],
  run: async () => ({
    triggers: flowTriggerSchema.options.map((trigger) => ({
      trigger,
      kind: flowTriggerKind(trigger),
      allowedActions: flowActionSchema.options.filter((action) =>
        actionAllowedForTrigger(action, trigger)
      ),
    })),
    actions: [...flowActionSchema.options],
    /** What `triggerSettings.internalEvent.type` may be, and the `{{event.*}}` values each one carries. */
    events: FLOW_EVENT_TYPES.map((type) => ({
      type,
      label: FLOW_EVENT_LABELS[type],
      fields: Object.keys(OUTBOUND_WEBHOOK_EVENTS[type]),
    })),
    conditionKinds: [...FLOW_CONDITION_KINDS],
    conditionLogic: [...flowConditionLogicSchema.options],
    /** The actions that carry configuration under `actionSettings`. */
    actionsWithSettings: [...FLOW_ACTIONS_WITH_SETTINGS],
    notes: [
      "url and schedule conditions are hard gates applied before intent classification; conversation_context is few-shot context for the classifier.",
      "actionSettings is keyed by action name. Its optional steps array carries independent settings for each action instance, in the same order as actions.",
      "A branch step chooses one of its settings.branch.paths, or \"else\" (Otherwise). The steps of a path follow the branch directly in actionSettings.steps, each with path: { branchId, pathId }; a step without path runs whatever was chosen.",
      "internal_event runs in the background for something that happens in the product: no Visitor, no conditions. It needs triggerSettings.internalEvent.type, and it starts once the assistant is published.",
      "Objects are loose: unknown keys pass through rather than being stripped, so an older client patching one field cannot drop a newer build's key.",
      "Field-by-field shapes are in GET /api/v1/openapi.json under POST /assistants/{id}/flows.",
    ],
  }),
});

export const listFlowsOp = defineOperation({
  name: "flows.list",
  capability: "flows:view",
  effect: "read",
  agents: "offered",
  input: z.object({ assistantId: z.string().min(1) }),
  entities: () => [],
  run: async (ctx, { assistantId }) => {
    await requireAssistant(ctx, assistantId);
    return redactFlowsSecrets(await ctx.db.listFlows(assistantId));
  },
});

export const getFlowOp = defineOperation({
  name: "flows.get",
  capability: "flows:view",
  assistant: async (ctx, input) => (await ctx.db.getFlow((input as { id: string }).id))?.assistantId ?? null,
  effect: "read",
  agents: "offered",
  input: z.object({ id: z.string().min(1) }),
  entities: () => [],
  run: async (ctx, { id }) => redactFlowSecrets(await requireFlow(ctx, id)),
});

export const createFlowOp = defineOperation({
  name: "flows.create",
  capability: "flows:edit",
  effect: "write",
  agents: "offered",
  input: z.object({ assistantId: z.string().min(1), input: flowInputSchema }),
  entities: ({ assistantId }) => [{ kind: "flows" as const, assistantId }],
  run: async (ctx, { assistantId, input }) => {
    await requireAssistant(ctx, assistantId);
    await assertFlowConditions(ctx, input.trigger ?? "message", input.conditions ?? []);
    assertTriggerActions(input.trigger ?? "message", input.actions);
    assertActionSteps(input.actions, input.actionSettings);
    await assertFlowPaths(ctx, input.trigger ?? "message", input);
    assertInternalEvent(input.trigger ?? "message", input.triggerSettings, input.actions);
    const normalized = input.actionSettings === undefined ? input : {
      ...input,
      actionSettings: mergeFlowSecrets(input.actionSettings, {}),
    };
    return redactFlowSecrets(await ctx.db.createFlow(assistantId, normalized));
  },
});

export const updateFlowOp = defineOperation({
  name: "flows.update",
  capability: "flows:edit",
  assistant: async (ctx, input) => (await ctx.db.getFlow((input as { id: string }).id))?.assistantId ?? null,
  effect: "write",
  agents: "offered",
  input: z.object({ id: z.string().min(1), patch: flowPatchSchema }),
  entities: (_input, result: Flow) => [
    { kind: "flows" as const, assistantId: result.assistantId },
  ],
  run: async (ctx, { id, patch }) => {
    const stored = await requireFlow(ctx, id);
    await assertFlowConditions(ctx, patch.trigger ?? stored.trigger ?? "message", patch.conditions ?? stored.conditions);
    assertActionSteps(patch.actions ?? stored.actions, patch.actionSettings ?? stored.actionSettings);
    // A patch may move the trigger, the actions, or only one of the two,
    // the rule applies to the pair that will be stored.
    if (patch.trigger !== undefined || patch.actions !== undefined) {
      assertTriggerActions(
        patch.trigger ?? stored.trigger ?? "message",
        patch.actions ?? stored.actions
      );
    }
    if (patch.trigger !== undefined || patch.actions !== undefined || patch.actionSettings !== undefined) {
      await assertFlowPaths(ctx, patch.trigger ?? stored.trigger ?? "message", {
        actions: patch.actions ?? stored.actions,
        actionSettings: patch.actionSettings ?? stored.actionSettings,
      });
    }
    assertInternalEvent(
      patch.trigger ?? stored.trigger ?? "message",
      patch.triggerSettings ?? stored.triggerSettings,
      patch.actions ?? stored.actions
    );
    // `stored` came back redacted-free from the Db, but the *caller's* copy did
    // not: reads project the api_request credentials out, so an editor that
    // round-trips the settings blob sends them back blank. Restore them rather
    // than letting a save erase a credential the caller was never given.
    const merged =
      patch.actionSettings === undefined
        ? patch
        : {
            ...patch,
            actionSettings: mergeFlowSecrets(
              patch.actionSettings,
              stored.actionSettings
            ),
          };
    return redactFlowSecrets(await ctx.db.updateFlow(id, merged));
  },
});

export const deleteFlowOp = defineOperation({
  name: "flows.delete",
  capability: "flows:delete",
  assistant: async (ctx, input) => (await ctx.db.getFlow((input as { id: string }).id))?.assistantId ?? null,
  effect: "consequential",
  agents: "offered",
  input: z.object({ id: z.string().min(1) }),
  entities: (_input, result: Flow & { trashId: string }) => [
    { kind: "flows" as const, assistantId: result.assistantId },
    { kind: "trash" as const },
  ],
  run: async (ctx, { id }) => {
    const flow = await requireFlow(ctx, id);
    // Default behavior is the locked catch-all: the editor never offers
    // deleting it, so the API must refuse too, not rely on UI absence.
    if (flow.isDefault) {
      throw new OperationError("conflict", "Default behavior cannot be deleted");
    }
    return { ...flow, trashId: await moveToTrash(ctx, "flow", id) };
  },
});

/**
 * The Flows Agent's two tools (#838). Neither writes a row.
 *
 * `flows.draft` validates a change to the **open** Flow and hands it back: the
 * canvas applies it to the Editor's unsaved draft, where it enters the Undo
 * history like a manual edit, and Save stays the Editor's act. `flows.propose`
 * validates a whole new Flow and hands it back as a proposal card; the Editor
 * creates it with one click, or does not. Both run the same structural schema
 * and the same trigger/action pairing rule the save path enforces, so what the
 * agent drafts is always something the runtime could run.
 */
export const draftFlowOp = defineOperation({
  name: "flows.draft",
  capability: "flows:edit",
  effect: "read",
  agents: "offered",
  input: z.object({
    /** One sentence for the transcript: what changed and why. */
    summary: z.string().min(1).max(500),
    /**
     * The open flow's trigger when the patch keeps it. The op never sees the
     * draft, so the pairing rule needs the model to say which trigger the
     * actions will run on; the canvas re-checks on apply regardless.
     */
    currentTrigger: flowTriggerSchema.optional(),
    patch: flowPatchSchema,
  }),
  entities: () => [],
  run: async (ctx, { summary, currentTrigger, patch: raw }) => {
    // Enabling is the Editor's switch on the list, never part of a draft.
    const { enabled: _enabled, ...patch } = raw;
    if (patch.conditions !== undefined && patch.trigger === undefined && currentTrigger === undefined) throw new OperationError("invalid_input", "Pass currentTrigger when drafting conditions without changing the trigger");
    await assertFlowConditions(ctx, patch.trigger ?? currentTrigger ?? "message", patch.conditions ?? []);
    if (patch.actions !== undefined) assertActionSteps(patch.actions, patch.actionSettings);
    if (patch.trigger !== undefined || patch.actions !== undefined) {
      assertTriggerActions(patch.trigger ?? currentTrigger ?? "message", patch.actions);
    }
    // The open draft holds the Paths and this operation never sees it, so a
    // patch that rewrites a chain with a Branch has to say where each step goes.
    if (patch.actions?.includes("branch") && !patch.actionSettings?.steps) {
      throw new OperationError("invalid_input", "A flow with a branch needs actionSettings.steps, with the path of each step.");
    }
    if (patch.actions !== undefined) await assertFlowPaths(ctx, patch.trigger ?? currentTrigger ?? "message", patch);
    // Human review before a Connector write (#841) is a rule the draft passes
    // through, not a sentence the model may forget. Applied only when the
    // patch carries the actions: a patch to settings alone leaves order alone.
    // Only a message Flow can hold the gate, so the rule steps aside elsewhere.
    const trigger = patch.trigger ?? currentTrigger ?? "message";
    // The open draft holds what the patch leaves out, so only a pair this
    // operation can see whole is judged here. The canvas and Save judge the rest.
    if (patch.triggerSettings !== undefined || patch.trigger === "internal_event") {
      assertInternalEvent(trigger, patch.triggerSettings, patch.actions);
    }
    const gate = patch.actions && flowTriggerKind(trigger) === "message"
      ? withReviewBeforeConnectorWriteSteps(patch.actions, patch.actionSettings)
      : undefined;
    const gated = gate ? {
      ...patch,
      actions: gate.actions,
      ...(gate.actionSettings === undefined ? {} : { actionSettings: gate.actionSettings }),
    } : patch;
    return { applied: "draft" as const, summary, patch: gated };
  },
});

export const proposeFlowOp = defineOperation({
  name: "flows.propose",
  capability: "flows:edit",
  effect: "read",
  agents: "offered",
  input: z.object({
    assistantId: z.string().min(1),
    /** Why this belongs in its own Flow rather than the open one. */
    rationale: z.string().min(1).max(1000),
    flow: flowInputSchema,
  }),
  entities: () => [],
  run: async (ctx, { assistantId, rationale, flow }) => {
    await requireAssistant(ctx, assistantId);
    await assertFlowConditions(ctx, flow.trigger ?? "message", flow.conditions ?? []);
    assertTriggerActions(flow.trigger ?? "message", flow.actions);
    assertActionSteps(flow.actions, flow.actionSettings);
    await assertFlowPaths(ctx, flow.trigger ?? "message", flow);
    assertInternalEvent(flow.trigger ?? "message", flow.triggerSettings, flow.actions);
    const gate = flow.actions && flowTriggerKind(flow.trigger ?? "message") === "message"
      ? withReviewBeforeConnectorWriteSteps(flow.actions, flow.actionSettings)
      : undefined;
    const proposal = gate ? {
      ...flow,
      actions: gate.actions,
      ...(gate.actionSettings === undefined ? {} : { actionSettings: gate.actionSettings }),
    } : flow;
    return { proposal, rationale, assistantId };
  },
});

/**
 * The latest runs of one Flow, newest first: what started each one, how it
 * ended and which step failed. The name dates from when only HTTP requests were
 * recorded (#843) and is kept for the clients that call it. A run carries no
 * Visitor text, which is why this needs `flows:view` and not the Inbox.
 */
export const listHttpFlowRunsOp = defineOperation({
  name: "flows.http.runs",
  capability: "flows:view",
  assistant: async (ctx, input) => (await ctx.db.getFlow((input as { flowId: string }).flowId))?.assistantId ?? null,
  effect: "read",
  agents: "offered",
  input: z.object({
    flowId: z.string().min(1),
    limit: z.number().int().min(1).max(100).default(20),
    offset: z.number().int().min(0).default(0),
    state: z.enum(["succeeded", "failed", "waiting", "stopped"]).optional(),
  }),
  entities: () => [],
  run: async (ctx, { flowId, limit, offset, state }): Promise<FlowRun[]> => {
    await requireFlow(ctx, flowId);
    const rows = await ctx.db.table("httpFlowRuns").list({ flowId, ...(state ? { state } : {}) }, { limit, offset });
    // Rows read before 20261228130000 lands lack its columns.
    return rows.map((run) => ({
      ...run,
      trigger: run.trigger ?? "http_request",
      eventType: run.eventType ?? null,
      state: run.state ?? "succeeded",
      steps: run.steps ?? [],
      conversationId: run.conversationId ?? null,
      finishedAt: run.finishedAt ?? run.createdAt,
    }));
  },
});

/** One bounded text a Member types in. */
const sampleText = (max: number) => z.string().max(max);
const samplePairs = z.record(z.string().max(200), sampleText(4000)).refine((pairs) => Object.keys(pairs).length <= 50, "Up to 50 values");

/**
 * Runs the Flow on screen, saved or not (`flow-test.ts` in the agent package).
 * Every step with an effect is described unless its path is in `execute`, and
 * only an effectful step may be named there. Console only: a Member should be
 * in front of something that can send an email.
 */
export const testFlowOp = defineOperation({
  name: "flows.test",
  capability: "flows:edit",
  assistant: async (_ctx, input) => (input as { assistantId: string }).assistantId,
  effect: "consequential",
  agents: { withheld: "A test can send an email or create a case, so a person starts it from the builder." },
  input: z.object({
    assistantId: z.string().min(1),
    flowId: z.string().min(1).nullable(),
    flow: flowInputSchema,
    sample: z.object({
      message: sampleText(4000).optional(),
      url: sampleText(2000).optional(),
      now: z.string().datetime().optional(),
      seconds: z.number().min(0).max(86_400).optional(),
      request: z.object({
        method: sampleText(10), body: sampleText(100_000), query: samplePairs, headers: samplePairs,
      }).optional(),
    }),
    /** False runs the steps without asking whether this Flow would win. */
    route: z.boolean(),
    execute: z.array(z.string().max(20)).max(20),
  }),
  entities: () => [],
  run: async (ctx, { assistantId, flowId, flow, sample, route, execute }) => {
    const assistant = await requireAssistant(ctx, assistantId);
    if (!ctx.ports?.flowTest) throw new OperationError("invalid_input", "Flow tests are not available here.");
    const trigger = flow.trigger ?? "message";
    await assertFlowConditions(ctx, trigger, flow.conditions ?? []);
    assertTriggerActions(trigger, flow.actions);
    assertActionSteps(flow.actions, flow.actionSettings);
    assertInternalEvent(trigger, flow.triggerSettings, flow.actions);
    const flows = await ctx.db.listFlows(assistantId);
    const stored = flowId === null ? null : flows.find((candidate) => candidate.id === flowId);
    if (stored === undefined) throw new OperationError("not_found", "Flow not found");
    // The builder holds a redacted copy: without this a step that was turned
    // on would call out with no credential.
    const actionSettings = mergeFlowSecrets(flow.actionSettings ?? {}, stored?.actionSettings) ?? {};
    const draft = { ...flow, actionSettings, actions: flow.actions ?? [] };
    for (const path of execute) {
      const action = /^\d+$/.test(path) ? draft.actions[Number(path)] : undefined;
      const settings = flowForActionStep(draft as Flow, Number(path)).actionSettings;
      if (!action || flowStepEffect(action, settings) !== "write") {
        throw new OperationError("invalid_input", "Only an action with an effect can be turned on in a test.");
      }
    }
    return ctx.ports.flowTest({ assistant, flows, flow: { ...draft, id: flowId }, sample, route, execute });
  },
});

export const reorderFlowsOp = defineOperation({
  name: "flows.reorder",
  capability: "flows:edit",
  effect: "write",
  agents: "offered",
  input: z.object({
    assistantId: z.string().min(1),
    orderedIds: z.array(z.string().min(1)).max(500),
  }),
  entities: ({ assistantId }) => [{ kind: "flows" as const, assistantId }],
  run: async (ctx, { assistantId, orderedIds }) => {
    await requireAssistant(ctx, assistantId);
    await ctx.db.reorderFlows(assistantId, orderedIds);
    // Redacted like every other read here: the ops layer is the seam that
    // decides this, so a caller never has to know which op it went through.
    return redactFlowsSecrets(await ctx.db.listFlows(assistantId));
  },
});
