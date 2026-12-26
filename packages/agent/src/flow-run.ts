import { flowRunFailure, flowRunState, shortId } from "@agent-hub/core";
import type { Flow, FlowAction, FlowContinuation, FlowRun, FlowRunStep, FlowTrigger } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { redactBearerSecrets } from "./redact";
import { errorMessageOf } from "./telemetry";
import type { ActionContext, ActionEffect, ActionHandler, ActionResult } from "./types";

/**
 * Flow Runs: which steps of a Flow ran, how each one ended and how long it took.
 *
 * The three dispatch loops call `runFlowStep` in place of the handler, so what
 * counts as a failed step is decided once. A step is recorded on a draft that
 * the caller owns, like the usage sink: a turn that throws still has the steps
 * that ran before it. Only `turn.ts` and the HTTP route save a draft, because
 * Eval, Goals and Improvement replay run Flows too and are not real traffic.
 *
 * Every write here is best effort. A lost record never breaks a turn.
 */
export interface FlowRunDraft {
  id: string;
  flowId: string;
  assistantId: string;
  publicationId?: string | null;
  steps: FlowRunStep[];
}

export function startFlowRun(flow: Pick<Flow, "id">, assistantId: string, runId = shortId()): FlowRunDraft {
  return { id: runId, flowId: flow.id, assistantId, steps: [] };
}

/** Closes the step a gate left open: the review was approved, or the callback came. */
const closeWaiting = (steps: readonly FlowRunStep[], state: "succeeded" | "stopped", detail?: string): FlowRunStep[] =>
  steps.map((step) => (step.state === "waiting" ? { ...step, state, detail } : step));

/**
 * What a thrown error may leave on a row that a person without the right to
 * read the Inbox can open: no credential, link, address or Visitor text.
 */
export function thrownDetail(error: unknown, message: string): string {
  let text = redactBearerSecrets(errorMessageOf(error))
    .replace(/\b[a-z][a-z0-9+.-]*:\/\/\S+/gi, "[link]")
    .replace(/[^\s@<>"']+@[^\s@<>"']+/g, "[address]");
  const words = message.trim();
  if (words.length > 3) text = text.split(words).join("[message]");
  return text.slice(0, 300);
}

/** Runs one handler, records its step on the draft, and rethrows what it threw. */
export async function runFlowStep(
  ctx: ActionContext,
  action: FlowAction,
  handler: ActionHandler,
  draft: FlowRunDraft | undefined
): Promise<ActionResult> {
  if (ctx.interceptStep) return ctx.interceptStep(ctx, action, handler);
  if (!draft) return handler(ctx);
  const index = ctx.actionIndex ?? 0;
  const path = String(index);
  const stepId = (ctx.sourceFlow ?? ctx.flow).actionSettings?.steps?.[index]?.id;
  const startedAt = Date.now();
  const record = (step: Pick<FlowRunStep, "state" | "detail">) => {
    draft.steps.push({
      path,
      ...(stepId ? { stepId } : {}),
      type: action,
      state: step.state,
      durationMs: Math.max(0, Date.now() - startedAt),
      ...(step.detail ? { detail: step.detail } : {}),
    });
  };
  try {
    const result = await handler(ctx);
    record(result.step ?? { state: "succeeded" });
    return result.effects
      ? { ...result, effects: result.effects.map((effect) => ({ ...effect, run: { id: draft.id, path } })) }
      : result;
  } catch (error) {
    record(ctx.signal?.aborted
      ? { state: "stopped", detail: "The Visitor left before this step finished." }
      : { state: "failed", detail: thrownDetail(error, ctx.message) });
    throw error;
  }
}

/** The columns that follow from the steps, on a first write and on every later one. */
function runColumns(steps: FlowRunStep[], ended?: RunEnd) {
  const state = flowRunState(steps, ended?.state === "stopped");
  const failure = flowRunFailure(steps);
  // A turn that broke outside its steps, for example while saving the reply.
  const broken = ended?.state === "failed" && state === "succeeded";
  return {
    state: broken ? ("failed" as const) : state,
    steps,
    ran: steps.map((step) => step.type as FlowAction),
    failedAction: failure.failedAction,
    failedMessage: broken ? (ended?.detail ?? "The turn failed before the reply was saved.") : failure.failedMessage,
    durationMs: steps.reduce((total, step) => total + step.durationMs, 0),
    finishedAt: state === "waiting" ? null : new Date().toISOString(),
  };
}

/** How a turn that did not commit ended. */
export interface RunEnd {
  state: "failed" | "stopped";
  /** Why a run failed when none of its steps did. */
  detail?: string;
}

export interface FlowRunMeta {
  organizationId: string;
  trigger: FlowTrigger;
  /** Set for a run an internal event started, and never otherwise: the column is newer than the rest. */
  eventType?: string;
  conversationId: string | null;
  publicationId?: string | null;
  method?: string | null;
  status?: number | null;
  /** The HTTP route measures the whole call; a chat run adds up its steps. */
  durationMs?: number;
  ended?: RunEnd;
}

async function bestEffort(what: string, flowId: string, write: () => Promise<unknown>): Promise<void> {
  try {
    await write();
  } catch (error) {
    console.error(`[flow-run] ${what} of flow ${flowId} was not recorded:`, errorMessageOf(error));
  }
}

/** Writes one finished or paused run. */
export function saveFlowRun(db: Db, draft: FlowRunDraft, meta: FlowRunMeta): Promise<void> {
  return bestEffort("a run", draft.flowId, async () => {
    const table = db.table("httpFlowRuns");
    const { durationMs, ended, ...rest } = meta;
    const columns = runColumns(draft.steps, ended);
    const row = {
      ...rest,
      id: draft.id,
      flowId: draft.flowId,
      assistantId: draft.assistantId,
      publicationId: draft.publicationId ?? meta.publicationId ?? null,
      ...columns,
      durationMs: durationMs ?? columns.durationMs,
    };
    try {
      await table.insert(row);
    } catch (error) {
      // The approval can arrive before this row: the resumed turn then wrote it
      // first, and the steps that led to the gate go in front of its own.
      const later = columns.state === "waiting" ? await table.get(draft.id) : null;
      if (!later) throw error;
      const settled = later.state === "stopped" ? "stopped" as const : "succeeded" as const;
      await table.update(draft.id, runColumns(
        [...closeWaiting(draft.steps, settled), ...(later.steps ?? []).filter((step) => step.type !== GATE_CLOSED)],
        later.state === "stopped" ? { state: "stopped" } : undefined
      ));
    }
  });
}

/**
 * Writes the row before the first step, for a run that must not happen twice:
 * a lost worker leaves it unfinished, and whoever finds it knows. The one write
 * here that throws, because without the row there is nothing to stop a repeat.
 */
export async function beginFlowRun(db: Db, draft: FlowRunDraft, meta: Omit<FlowRunMeta, "durationMs" | "ended">): Promise<void> {
  await db.table("httpFlowRuns").insert({
    ...meta,
    ...runColumns([], { state: "stopped" }),
    id: draft.id,
    flowId: draft.flowId,
    assistantId: draft.assistantId,
    publicationId: meta.publicationId ?? null,
    finishedAt: null,
  });
}

/** Closes the row `beginFlowRun` opened. */
export function finishFlowRun(db: Db, draft: FlowRunDraft, ended?: RunEnd): Promise<void> {
  return bestEffort("the end of a run", draft.flowId, () =>
    db.table("httpFlowRuns").update(draft.id, runColumns(draft.steps, ended))
  );
}

/** Saves every draft a turn collected. */
export async function saveFlowRuns(db: Db, drafts: readonly FlowRunDraft[], meta: FlowRunMeta): Promise<void> {
  await Promise.all(drafts.map((draft) => saveFlowRun(db, draft, meta)));
}

/** Stands in for the gate's own step when the pause was closed before its row existed. */
const GATE_CLOSED = "gate_closed";

/** Continues the row of a run that a gate paused, whatever the turn did next. */
export function resumeFlowRun(db: Db, draft: FlowRunDraft, meta: FlowRunMeta, gateDetail?: string): Promise<void> {
  return bestEffort("a resumed run", draft.flowId, async () => {
    const table = db.table("httpFlowRuns");
    const existing = await table.get(draft.id);
    if (!existing) return saveFlowRun(db, draft, meta);
    // A retried resumption runs the same steps again: its record replaces theirs.
    const again = new Set(draft.steps.map((step) => step.path));
    const before = closeWaiting(existing.steps ?? [], "succeeded", gateDetail).filter((step) => !again.has(step.path));
    await table.update(draft.id, runColumns([...before, ...draft.steps], meta.ended));
  });
}

/** Closes a paused run that will not continue: rejected, expired or switched off. */
export function stopFlowRun(db: Db, continuation: FlowContinuation | null | undefined, detail: string): Promise<void> {
  const runId = continuation?.snapshot.runId;
  if (!continuation || !runId) return Promise.resolve();
  return bestEffort("a stopped run", continuation.flowId, async () => {
    const table = db.table("httpFlowRuns");
    const existing = await table.get(runId);
    if (existing) {
      if (existing.state !== "waiting") return;
      await table.update(runId, runColumns(closeWaiting(existing.steps ?? [], "stopped", detail), { state: "stopped" }));
      return;
    }
    await saveFlowRun(
      db,
      {
        id: runId, flowId: continuation.flowId, assistantId: continuation.assistantId, publicationId: continuation.snapshot.publicationId,
        steps: [{ path: "0", type: GATE_CLOSED, state: "stopped", durationMs: 0, detail }],
      },
      { organizationId: continuation.organizationId, trigger: "message", conversationId: continuation.conversationId, ended: { state: "stopped" } }
    );
  });
}

const EFFECT_FAILURE: Record<ActionEffect["kind"], string> = {
  send_email: "The email could not be sent.",
  create_improvement: "The improvement could not be created.",
  create_task: "The task could not be created. Check that the project is active and that everyone in the organization can see it.",
};

/** The step a delivered or failed effect belongs to, rewritten. */
export function withEffectOutcome(steps: readonly FlowRunStep[], effect: ActionEffect, ok: boolean): FlowRunStep[] {
  return steps.map((step) =>
    step.path !== effect.run?.path || step.type === GATE_CLOSED
      ? step
      : { ...step, state: ok ? "succeeded" : "failed", detail: ok ? undefined : EFFECT_FAILURE[effect.kind] }
  );
}

/**
 * An email or an Improvement is delivered after the run was written. A failure
 * marks its step; a retry that then works clears it.
 */
export function recordEffectOutcome(db: Db, effect: ActionEffect, ok: boolean): Promise<void> {
  const run = effect.run;
  if (!run) return Promise.resolve();
  return bestEffort("an effect", run.id, async () => {
    const table = db.table("httpFlowRuns");
    const existing: FlowRun | null = await table.get(run.id);
    if (!existing) return;
    const { state, steps, failedAction, failedMessage } = runColumns(
      withEffectOutcome(existing.steps ?? [], effect, ok),
      existing.state === "stopped" ? { state: "stopped" } : undefined
    );
    await table.update(run.id, { state, steps, failedAction, failedMessage });
  });
}

