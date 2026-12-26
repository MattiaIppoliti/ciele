import {
  basicInteractionFlow,
  branchSettingsIssue,
  CONNECTOR_PROVIDER_LABELS,
  connectorAction,
  connectorOutputVariable,
  connectorParamValue,
  connectorSettingsIssue,
  DEFAULT_REVIEW_WAITING_MESSAGE,
  DEFAULT_WEBHOOK_WAITING_MESSAGE,
  DEFAULT_MAX_SCORE,
  exampleFlowEvent,
  explainFlowConditions,
  flowStepEffect,
  httpWebhookSettingsIssue,
  humanReviewSettingsIssue,
  isProactiveTrigger,
  flowKeywordMatches,
  messageFlowCandidates,
  normalizeAssignees,
  proactiveFlowCandidates,
  shortId,
  waitLabel,
  waitSettingsIssue,
  type Assistant,
  type Flow,
  type FlowRoutingContext,
  type FlowTestResult,
  type FlowTestSample,
  type FlowTestStep,
  type ProviderConnection,
} from "@agent-hub/core";
import { raiseImprovement, type Db } from "@agent-hub/db";
import { choiceParts } from "./actions";
import { resolveLockedUrl, sampleContext } from "./api-request";
import type { ConnectorRuntime } from "./connector-request";
import { deliverTask } from "./detached-flow";
import { sendEmail } from "./email";
import { runAssistantChat, runProactiveFlows } from "./engine";
import { runEventFlowSteps } from "./event-flow-run";
import { startFlowRun, thrownDetail } from "./flow-run";
import { getRuntimeHost } from "./host";
import { refuseHttpFlow, runHttpFlow } from "./http-flow-run";
import { liveBusinessHours } from "./live-business-hours";
import { resolveAssistantChatModel } from "./models";
import { turnPiiMasking, withPiiMasking } from "./pii-masking";
import { preflightFaqReader } from "./preflight-shadow";
import { buildKnowledgeSearcher } from "./retrieval";
import { createTurnSession } from "./session";
import { admitAiSpend, CONVERSATION_SPEND_CAPACITY, spendConnectionKinds } from "./spend-admission";
import { resolveTemplate, type TemplateContext } from "./template";
import type { ActionContext, ActionResult, ChatReplyPart, UsageEvent } from "./types";

/**
 * Flow Test: runs a Flow as it is in the builder, unsaved edits included, and
 * says what each step did or would do.
 *
 * It goes through the three real runners, so routing and answers are the ones a
 * Visitor would get. The one difference is `interceptStep`: a step with an
 * effect is described, not run, unless its path is in `execute`. A gate is
 * never opened: the test goes on as if it was approved or answered. Nothing is
 * persisted: no Conversation, no Flow Run, no Insights event. Model calls are
 * metered like the Preview's.
 *
 * Input guardrails run in `turn.ts`, before any Flow, and are not part of a test.
 */

const TIME_LIMIT_MS = 60_000;
const MASK = "••••";
/** The id a Flow that was never saved has during its test. */
const UNSAVED_FLOW_ID = "unsaved-flow";

export interface FlowTestOptions {
  db: Db;
  /** Files the Improvement a Member turned on: a Role may test without reaching the tracker. */
  systemDb: Db;
  assistant: Assistant;
  /** The Assistant's stored Flows, credentials included. */
  flows: Flow[];
  /** The Flow on screen; `id` null for one that was never saved. */
  draft: Partial<Omit<Flow, "id">> & Pick<Flow, "name"> & { id: string | null };
  sample: FlowTestSample;
  /** False runs the steps without asking whether this Flow would win. */
  route: boolean;
  /** Paths of the effectful steps the Member turned on. */
  execute: ReadonlySet<string>;
  /** The Organization's Provider Connections. */
  connections: ProviderConnection[];
  connectorRuntime?: ConnectorRuntime;
  signal?: AbortSignal;
}

/** The Assistant's Flows with the draft in its real list position, switched on. */
function flowsWithDraft(options: FlowTestOptions): { flow: Flow; flows: Flow[] } {
  const { assistant, draft, flows } = options;
  const stored = flows.find((flow) => flow.id === draft.id);
  // A new Flow is added last, before the Default behavior.
  const last = Math.max(-1, ...flows.filter((flow) => !flow.isDefault).map((flow) => flow.position));
  const flow: Flow = {
    ...(stored ?? {
      builtIn: false, isDefault: false, position: last + 1, description: "", trigger: "message", triggerSettings: {},
      conditionLogic: "any", conditions: [], actions: [], actionSettings: {}, customMessage: "",
    }),
    ...draft,
    id: stored?.id ?? UNSAVED_FLOW_ID,
    assistantId: assistant.id,
    enabled: true,
  };
  return { flow, flows: stored ? flows.map((other) => (other === stored ? flow : other)) : [...flows, flow] };
}

type StepOutcome = Pick<FlowTestStep, "state" | "detail" | "request"> & { result: ActionResult };

/** `«name»`, the stand-in for a value that a step which did not run would have produced. */
const samples = (names: readonly string[]): Record<string, string> =>
  Object.fromEntries(names.map((name) => [name, `«${name}»`]));

/** The call an API request step makes, safe to show. */
function describeRequest(ctx: ActionContext, templates: TemplateContext): FlowTestStep["request"] | null {
  const settings = ctx.flow.actionSettings.api_request;
  if (!settings?.url) return null;
  const { url } = resolveLockedUrl(settings.url, templates);
  if (!url) return null;
  for (const param of settings.queryParams ?? []) if (param.name.trim()) url.searchParams.set(param.name, "");
  const query = [...new Set(url.searchParams.keys())].map((name) => `${name}=${MASK}`).join("&");
  const method = settings.method ?? "POST";
  const headers = (settings.headers ?? []).filter((header) => header.name.trim()).map((header) => header.name);
  if (settings.auth && settings.auth.type !== "none") {
    headers.push(settings.auth.type === "api_key" ? settings.auth.header || "API key" : "Authorization");
  }
  return {
    line: `${method} ${url.origin}${url.pathname}${query ? `?${query}` : ""}`,
    ...(headers.length ? { headers: headers.map((name) => `${name}: ${MASK}`) } : {}),
    ...(method !== "GET" && settings.bodyTemplate?.trim()
      ? { body: resolveTemplate(settings.bodyTemplate, templates, "json-string") }
      : {}),
  };
}

const NEEDS_SETUP = "Skipped, needs setup.";

/**
 * What an effectful step or a gate would do. The reply is the one a Visitor
 * reads when it works, and later steps get sample values.
 */
async function describeStep(ctx: ActionContext, action: string, db: Db): Promise<StepOutcome> {
  const settings = ctx.flow.actionSettings;
  const templates = { ...(ctx.templateContext ?? {}), "workflow.message": ctx.templateContext?.["workflow.message"] ?? ctx.message };
  const text = (value: string): ActionResult => ({
    parts: [{ type: "text", action: action as "custom_message", text: resolveTemplate(value, templates) }],
  });
  const skipped: StepOutcome = { state: "skipped", detail: NEEDS_SETUP, result: { parts: [] } };

  switch (action) {
    case "api_request": {
      const api = settings.api_request;
      if (!api?.url) return skipped;
      const request = describeRequest(ctx, templates);
      if (!request) return { state: "failed", detail: "The endpoint URL is not valid.", result: { parts: [] } };
      return {
        state: "would_run",
        detail: `Would send ${request.line.split("?")[0]}.`,
        request,
        result: {
          ...text("Your request was submitted successfully."),
          templatePatch: samples((api.jsonPaths ?? []).map((rule) => rule.variable.trim()).filter(Boolean)),
        },
      };
    }
    case "connector": {
      const connector = connectorAction(settings.connector?.action);
      if (!connector) return skipped;
      return {
        state: "would_run",
        detail: `Would run “${connector.title}” in ${CONNECTOR_PROVIDER_LABELS[connector.provider]}.`,
        request: describeConnector(ctx, templates),
        result: {
          ...text(settings.connector?.successMessage?.trim() || "Your request was submitted successfully."),
          templatePatch: {
            ...samples(connector.outputs.map((output) => connectorOutputVariable(output.name))),
            [connectorOutputVariable("ok")]: "true",
          },
        },
      };
    }
    case "human_review": {
      const review = settings.human_review;
      if (humanReviewSettingsIssue(review)) return skipped;
      const people = normalizeAssignees(review?.assignees).length;
      return {
        state: "would_run",
        detail: `Would ask ${people} ${people === 1 ? "person" : "people"} to review. The test goes on as if it was approved.`,
        result: {
          ...text(review?.waitingMessage?.trim() || DEFAULT_REVIEW_WAITING_MESSAGE),
          templatePatch: {
            ...samples(["review.decidedBy", "review.decidedAt", ...(review?.inputs ?? []).map((field) => `review.${field.id}`)]),
            "review.title": resolveTemplate(review?.title ?? "", templates),
            "review.status": "approved",
            "review.approved": "true",
          },
        },
      };
    }
    case "http_webhook": {
      const webhook = settings.http_webhook;
      if (httpWebhookSettingsIssue(webhook)) return skipped;
      return {
        state: "would_run",
        detail: "Would subscribe and wait for a callback. The test goes on as if it was answered.",
        result: {
          ...text(webhook?.waitingMessage?.trim() || DEFAULT_WEBHOOK_WAITING_MESSAGE),
          templatePatch: {
            ...samples(["webhook.body", "webhook.receivedAt", ...(webhook?.jsonPaths ?? []).map((rule) => rule.variable.trim()).filter(Boolean)]),
            "webhook.status": "received",
            "webhook.received": "true",
          },
        },
      };
    }
    case "wait": {
      const wait = settings.wait;
      if (!wait || waitSettingsIssue(wait)) return skipped;
      const { amount, unit } = wait;
      return {
        state: "would_run",
        detail: `Would wait ${waitLabel(wait)}. The test goes on at once.`,
        result: { parts: [{ type: "wait", action: "wait", waitId: null, resumeAt: null, amount, unit }] },
      };
    }
    case "branch": {
      const choice = settings.branch;
      if (!choice || branchSettingsIssue(choice)) return skipped;
      return {
        state: "would_run",
        detail: "Would ask the Visitor to choose a path. The test ends here.",
        result: { parts: choiceParts(choice), halt: true },
      };
    }
    default: {
      // Handover.
      const targetId = settings.handover?.assistantId?.trim();
      if (!targetId) return skipped;
      const target = await db.getAssistant(targetId);
      const name = target?.organizationId === ctx.assistant.organizationId ? target.title : "an assistant that no longer exists";
      return {
        state: "would_run",
        detail: `Would hand over to ${name}. The test ends here.`,
        result: { ...text("I'm handing this conversation over to a more specialized assistant."), halt: true },
      };
    }
  }
}

function describeConnector(ctx: ActionContext, templates: TemplateContext): FlowTestStep["request"] {
  const settings = ctx.flow.actionSettings.connector;
  const connector = connectorAction(settings?.action);
  if (!connector) return undefined;
  const fields = connector.fields.map((field) => ({
    name: field.label,
    value: resolveTemplate(connectorParamValue(connector, settings?.params, field.name), templates),
  }));
  return { line: connector.title, fields: fields.filter((field) => field.value) };
}

/** The interceptor every runner calls in place of a step's handler. */
function testStepRunner(
  options: Pick<FlowTestOptions, "db" | "systemDb" | "assistant" | "execute">,
  steps: FlowTestStep[]
): NonNullable<ActionContext["interceptStep"]> {
  const { db, systemDb, assistant, execute } = options;
  const testId = shortId();
  return async (ctx, action, handler) => {
    const path = String(ctx.actionIndex ?? 0);
    const startedAt = Date.now();
    const record = ({ state, detail, request }: Omit<StepOutcome, "result">) =>
      steps.push({
        path, type: action, state, durationMs: Math.max(0, Date.now() - startedAt),
        ...(detail ? { detail } : {}),
        ...(request ? { request } : {}),
      });
    const settings = ctx.flow.actionSettings;
    const effect = flowStepEffect(action, settings);
    const real = effect === "none" || effect === "read" || (effect === "write" && execute.has(path));

    if (action === "connector" && connectorSettingsIssue(settings.connector)) {
      record({ state: "skipped", detail: NEEDS_SETUP });
      return { parts: [] };
    }
    // These two ask for a deferred effect and cause none themselves.
    const deferred = action === "send_email" || action === "improvement" || action === "create_task";
    if (!real && !deferred) {
      const { result, ...step } = await describeStep(ctx, action, db);
      record(step);
      for (const part of result.parts) ctx.emit({ type: "part", part });
      return result;
    }

    const templates = ctx.templateContext ?? {};
    const request =
      action === "api_request" ? (describeRequest(ctx, templates) ?? undefined)
      : action === "connector" ? describeConnector(ctx, templates)
      : undefined;
    try {
      const { effects = [], ...result } = await handler(ctx);
      let detail = result.step?.detail;
      let state: FlowTestStep["state"] =
        result.step?.state === "failed" ? "failed" : result.step && result.step.state !== "succeeded" ? "skipped" : "done";
      if (state === "skipped") detail = NEEDS_SETUP;
      if (state === "done" && deferred && !real) {
        state = "would_run";
        const task = effects.find((wanted) => wanted.kind === "create_task");
        detail = action === "send_email" ? `Would send an email to ${settings.send_email?.to?.trim()}.`
          : task ? `Would create the task “${task.title}”.`
          : "Would create an improvement.";
      }
      if (state === "done" && action === "search_knowledge") {
        detail = "Tools and the API integration do not run in a test.";
      }
      if (real && deferred) {
        for (const wanted of effects) {
          if (wanted.kind === "send_email") {
            const delivery = await sendEmail(wanted, { idempotencyKey: `flow-test:${testId}:${path}` });
            if (!delivery.delivered) throw new Error("The email could not be sent.");
          } else if (wanted.kind === "create_task") {
            await deliverTask(wanted, assistant.organizationId);
          } else {
            await raiseImprovement(systemDb, assistant.organizationId, {
              title: wanted.title, source: "flow_action", assistantId: assistant.id, messageId: null,
            });
          }
        }
      }
      record({ state, detail, request });
      return result;
    } catch (error) {
      record({ state: "failed", detail: thrownDetail(error, ctx.message), request });
      throw error;
    }
  };
}

export async function runFlowTest(options: FlowTestOptions): Promise<FlowTestResult> {
  const { db, sample, connections, route } = options;
  // The builder shows what a published Assistant does, without the parts of it
  // that act on their own: tools and the API integration.
  const { studyMode, evaluationModels } = options.assistant.tools;
  const assistant: Assistant = {
    ...options.assistant,
    tools: { builtIns: { searchKnowledge: true }, ...(studyMode ? { studyMode } : {}), ...(evaluationModels ? { evaluationModels } : {}) },
  };
  const { flow, flows } = flowsWithDraft(options);
  const trigger = flow.trigger ?? "message";
  const timeout = AbortSignal.timeout(TIME_LIMIT_MS);
  const signal = options.signal ? AbortSignal.any([options.signal, timeout]) : timeout;
  const steps: FlowTestStep[] = [];
  const interceptStep = testStepRunner(options, steps);
  const at = sample.now ? new Date(sample.now) : new Date();
  const routing: FlowRoutingContext = {
    url: sample.url?.trim() || undefined,
    now: Number.isNaN(at.getTime()) ? new Date() : at,
    businessHours: await liveBusinessHours(db, assistant.organizationId, flows),
  };
  const conditions = explainFlowConditions(flow, routing);
  const answer = (
    routed: FlowTestResult["routing"],
    rest: Partial<Pick<FlowTestResult, "conditions" | "reply" | "response" | "keywordRouting">> = {}
  ): FlowTestResult => ({ routing: routed, conditions, steps, reply: [], response: null, keywordRouting: false, ...rest });
  const templateContext: TemplateContext = {
    ...sampleContext(),
    "workflow.message": sample.message ?? "",
    ...(routing.url ? { "conversation.metadata.launch_url": routing.url } : {}),
  };
  const direct = { outcome: "direct" } as const;

  if (trigger === "internal_event") {
    const { type, maxScore = DEFAULT_MAX_SCORE } = flow.triggerSettings?.internalEvent ?? {};
    if (!type) throw new Error("Choose the event that starts this flow.");
    const example = exampleFlowEvent(type, assistant.organizationId, new Date());
    // A rating that starts this Flow, whatever its limit.
    const event = example.type === "conversation.rated" ? { ...example, data: { ...example.data, score: maxScore } } : example;
    await runEventFlowSteps({
      db, assistant, flow, event, run: startFlowRun(flow, assistant.id), signal,
      test: { interceptStep, ...(options.connectorRuntime ? { connectorRuntime: options.connectorRuntime } : {}) },
    });
    return answer(route ? { outcome: "matched" } : direct);
  }

  if (trigger === "http_request") {
    const request = sample.request ?? { method: "POST", body: "", query: {}, headers: {} };
    if (route && refuseHttpFlow(flow, request.method)) return answer({ outcome: "not_matched" });
    const { status, headers, body } = await runHttpFlow({
      db, assistant, flow, request, signal,
      test: { interceptStep, ...(options.connectorRuntime ? { connectorRuntime: options.connectorRuntime } : {}) },
    });
    return answer(route ? { outcome: "matched" } : direct, { response: { status, headers, body } });
  }

  const session = createTurnSession(`flow-test-${shortId()}`, {});
  if (isProactiveTrigger(trigger)) {
    const fires = proactiveFlowCandidates([flow], trigger, { ...routing, elapsedSeconds: sample.seconds });
    if (route && fires.length === 0) return answer({ outcome: "not_matched" });
    const { parts } = await runProactiveFlows({ assistant, flows: [flow], templateContext, session, emit: () => {}, signal, interceptStep });
    return answer(route ? { outcome: "matched" } : direct, { reply: parts });
  }

  const message = sample.message ?? "";
  const resolved = resolveAssistantChatModel(assistant, connections);
  const keywordRouting = !resolved;
  const admission = resolved
    ? await admitAiSpend({
        db,
        organizationId: assistant.organizationId,
        connectionKinds: spendConnectionKinds(resolved.credentialKind),
        capacity: CONVERSATION_SPEND_CAPACITY,
      })
    : null;
  const usage: UsageEvent[] = [];
  let matches: string[] | null = null;
  try {
    if (admission?.blocked) throw new Error(admission.blocked.detail);
    const selected = assistant.helpDeskSettings?.selectedIds ?? [];
    const desks = selected.length
      ? (await db.listHelpDesks(assistant.organizationId))
          .filter((desk) => selected.includes(desk.id))
          .map((desk) => ({ id: desk.id, name: desk.name, description: desk.description ?? "" }))
      : [];
    const platformPrompt = await getRuntimeHost().getPlatformSystemPrompt();
    const masking = turnPiiMasking(assistant.guardrails, [], message);
    let result: { parts: ChatReplyPart[]; flowId: string | null; flowName: string };
    try {
      result = await withPiiMasking(masking?.masker ?? null, () =>
        runAssistantChat({
          assistant, platformPrompt, flows, connections, message, history: [], templateContext, routing, session, signal,
          emit: () => {},
          usageSink: usage,
          connectorRuntime: options.connectorRuntime,
          escalationDesks: assistant.helpDeskSettings?.aiRecommended ? desks : [],
          loadPreflightCatalogue: async () => ({ faqs: await db.listAssistantFaqOptions(assistant.id).catch(() => []), desks }),
          readPreflightFaq: preflightFaqReader(db),
          searchKnowledge: buildKnowledgeSearcher({
            db, connections, assistant, collectionId: null, conversationId: null, usage: { surface: "preview" },
          }),
          test: { flowId: flow.id, route, interceptStep, onMatches: (ids) => { matches = ids; } },
        })
      );
    } catch (error) {
      // A step that failed is the answer to the test; anything else is not.
      if (!steps.some((step) => step.state === "failed")) throw error;
      result = { parts: [], flowId: flow.id, flowName: flow.name };
    }
    if (signal.aborted) throw new Error("The test took too long and was stopped.");

    // Without the classifier's list, a Flow is asked about on its own.
    const eligible = flow.isDefault || messageFlowCandidates([flow], routing).length > 0;
    const listed = matches as string[] | null;
    const alone = keywordRouting && !flow.isDefault ? flowKeywordMatches(message, flow) : null;
    const chosen = !eligible ? null : listed ? listed.includes(flow.id) : alone;
    const judged = conditions.map((condition) =>
      condition.reason !== "classifier" || !route || chosen === null
        ? condition
        : { id: condition.id, kind: condition.kind, verdict: chosen ? ("matched" as const) : ("not_matched" as const) }
    );
    const won = result.flowId === flow.id;
    const early = result.flowId === null
      ? result.flowName !== "No flow"
      : !won && basicInteractionFlow(message, flows, { ...routing, history: [] })?.id === result.flowId;
    const by = result.flowName;
    return answer(
      !route ? direct
      : won ? { outcome: "matched" }
      : early ? { outcome: "before_flows", by }
      : chosen ? { outcome: "outranked", by }
      : { outcome: "not_matched", ...(result.flowId ? { by } : {}) },
      { conditions: judged, reply: won ? result.parts : [], keywordRouting }
    );
  } finally {
    try {
      await admission?.settle(
        usage.map((event) => ({
          ...event, organizationId: assistant.organizationId, assistantId: assistant.id, surface: "preview" as const,
        }))
      );
    } finally {
      await admission?.release();
    }
  }
}
