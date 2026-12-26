import { answerModerationRules } from "./answer-moderation";
import { liveBusinessHours } from "./live-business-hours";
import { approvedMcpResults } from "./remote-mcp-results";
import { remoteMcpActions } from "./remote-mcp-tools";
import { componentPartText } from "./component-text";
import { admitFlowContinuations } from "./flow-continuation";
import { clearPendingWait, dbWaitRuntime, settleVisitorChoice, stopWaitOnMessage, type ResumedWait } from "./wait-runtime";
import { gradeStudyAnswer, studySubmissionSchema } from "./study-exercise";
import type {
  Assistant,
  ConversationMetadata,
  ConversationSubject,
  Flow,
  FlowTrigger,
  PreflightTraceRecord,
  ProactiveTriggerContext,
  Provider,
  ProviderConnection,
  ReviewRequest,
  SkillSnapshot,
  StoredMessage,
  Conversation,
  StoredTurnTrace,
  Teammate,
  TrustTier,
  TurnTrigger,
  FlowAction,
  UsageOperation,
  UsageOperationStatus,
  UsageOperationUnit,
  UsageSurface,
  WebhookSubscription,
} from "@agent-hub/core";
import {
  attachmentContextSection,
  flowForActionStep,
  type ChatAttachment,
  foldPreflightSignals,
  messageText,
  needsVisitorDeliveryHistory,
  notificationDelivery,
  openedConversationId,
  proactiveFlowCandidates,
  reviewTemplateVariables,
  standingContextSections,
  streamGuardrails,
  suppressesTurn,
  effectiveOperatorState,
  teammateRuntimeAssistant,
  type GuardrailTraceEntry,
} from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { reportError } from "@agent-hub/diagnostics";

import type {
  ChatReplyPart,
  ActionEffect,
  HistoryMessage,
  KnowledgeSearcher,
  MemorySearcher,
  ReferralCandidate,
  RuntimeEvent,
  TeammateActionTool,
  TurnOutcome,
  UsageEvent,
} from "./types";
import {
  gateTeammateActions,
} from "./approval-gate";
import { resolveDecisionModel } from "./decision-model";
import { runInputGuardrails, suppressPart, suppressingEmit } from "./guardrails";
import { preflightFaqReader } from "./preflight-shadow";
import { piiMaskingTrace, seedOutbound, turnPiiMasking, withPiiMasking } from "./pii-masking";
import { contactLabel, faqAnswerParts } from "./actions";
import type { UntrustedEnvelope } from "./untrusted-content";
import { summarizeTurnUsage, turnUsageAttribution } from "./usage";
import { recordRuntimeEvent, errorClassOf } from "./telemetry";
import {
  fitHistory,
  historySummarySection,
  HISTORY_BUDGET_CHARS,
  readHistorySummary,
  TEAMMATE_HISTORY_FETCH_LIMIT,
} from "./conversation-history";
import { embedText } from "./embeddings";
import { buildKnowledgeSearcher } from "./retrieval";
import { runAssistantChat, runProactiveFlows } from "./engine";
import { applyEffects, drainTurnEffects } from "./effects";
import { resumeFlowRun, saveFlowRuns, type FlowRunDraft, type RunEnd } from "./flow-run";
import { buildTemplateContext, platformAppOrigin } from "./template";
import { dbReviewRuntime, reviewPart } from "./review-runtime";
import { dbWebhookRuntime, webhookResumeVariables } from "./webhook-runtime";
import { createTurnSession } from "./session";
import {
  enqueueAgentMemoryJob,
  enqueueAnswerModerationJob,
  enqueueConversationSummaryJob,
  enqueueMemoryPromotionJob,
} from "./jobs";
import { MEMORY_RECALL_LIMIT } from "./memories";
import { prepareTraceForStorage } from "./trace";
import { createTurnObserver } from "./turn-observer";
import {
  executeTeammateAnswer,
  teammateMemorySections,
  type TeammateAnswerOutcome,
  type TeammateAnswerTurn,
} from "./teammate-answer";
import { recordProviderHealth } from "./health";
import { createDocumentReaderFactory } from "./knowledge-document-reader";
import {
  handoverTarget,
  mergeHandoverContinuation,
  runHandoverContinuation,
} from "./handover";
import {
  getEnterpriseCapabilities,
  type ActivationState,
} from "./ee";
import {
  admitAiSpend,
  CONVERSATION_SPEND_CAPACITY,
} from "./spend-admission";
import {
  isOperatorSurface,
  resolveAssistantChatModel,
  type KeyResolution,
  type ProviderCredential,
} from "./models";
import { capacityRefusalOf } from "./rate-limit-retry";
import {
  admitTurnConcurrency,
  turnConcurrencyLimits,
  turnConcurrencyScopes,
  turnOverloadOf,
  TurnBusyError,
} from "./turn-concurrency";
import { dbConnectorRuntime } from "./connector-request";
import type { EscalationDeskCandidate } from "./help-desk-recommend";
import { getRuntimeHost } from "./host";
import { TurnClock, activeTurnClock, timedDb, timedWait, withTurnClock } from "./turn-clock";

/**
 * Conversation Turn (see context.md): one user message and everything the
 * runtime does to answer it, get-or-create the Conversation, persist the
 * user message, route through the flow engine, persist the assistant reply
 * with its flow markers, apply deferred effects, and stream ndjson
 * RuntimeEvents to the client.
 *
 * Both chat entrypoints are thin adapters over this seam: the Widget runs a
 * Publication snapshot for a Visitor, Preview runs live config for a Member.
 * The wire format (one JSON RuntimeEvent per line) lives only here.
 */
interface ConversationTurnBaseInput {
  /** Data access, already scoped by the caller (session db or widget db). */
  db: Db;
  /** Trusted server DB for cross-request leases, budgets, and outbox delivery. */
  systemDb?: Db;
  /**
   * The actions this Teammate was granted (#770), resolved by the host from its
   * grant rows and its ceiling. Each becomes a turn tool with a transcript
   * card; an empty list (the default, and the state of every ungranted
   * Teammate) registers nothing, and the turn can only talk.
   */
  teammateActions?: readonly TeammateActionTool[];
  /**
   * The colleagues this Teammate may refer the Member to (#773), resolved by
   * the host against the **Member's** visibility rather than the Teammate's:
   * a card naming something they cannot open is a dead end, and one naming a
   * private Teammate would disclose it. Empty registers no referral tool.
   */
  referralCandidates?: readonly ReferralCandidate[];
  /**
   * Standing context the host surface supplies for this one turn (#838): the
   * Flow Canvas hands the Flows Agent the open draft and the Assistant's
   * catalogue here. Rides the memory-document channel, above the transcript
   * and below the persona, so it is neither faked into a message nor stored.
   */
  standingContext?: readonly string[];
  /**
   * Files attached to this message, already read into text by the host's
   * intake. They become a standing-context section of their own, fenced as the
   * asker's material rather than as instructions (`attachmentContextSection`),
   * and they are what tells the courtesy short-circuit to stand down: someone
   * who sent a file did not send a greeting, whatever they typed beside it.
   */
  attachments?: readonly ChatAttachment[];
  /**
   * Third-party text for this one turn (#857): a Slack channel transcript.
   * Unlike `standingContext` it is nobody the organization vouches for, so it
   * rides the turn's untrusted-content fence beside retrieved material rather
   * than the memory-document channel.
   */
  untrustedContext?: readonly UntrustedEnvelope[];
  /** Attached Skills, a Publication snapshot (widget) or live rows (preview). */
  skills?: SkillSnapshot[];
  connections: ProviderConnection[];
  organizationId: string;
  /**
   * Who is speaking: a Visitor (widget), a Member (preview), or an SSO-signed
   * end-user ("sso", the widget gate verified them, #662).
   */
  subjectType: ConversationSubject;
  subjectId: string;
  /**
   * Verified SSO identity for "sso"-subject turns (#662): threaded from the
   * sealed gate cookie, never client- or model-supplied. Downstream per-user
   * capabilities (long-term memory, user-scoped records) key on it,
   * always together with the Organization, never on the subject alone.
   */
  verifiedIdentity?: {
    subjectId: string;
    claim?: { name: string; value: string };
  };
  /**
   * Conversation to continue. Reused only when it belongs to the same
   * subject and assistant; otherwise a fresh Conversation is started.
   */
  conversationId?: string | null;
  /** Knowledge Collection anchor, applied when a Conversation is created. */
  collectionId?: string | null;
  message: string;
  /** A checked response to a server-owned study exercise; never model input. */
  studyAnswer?: unknown;
  /** Stable client-generated id used to claim/replay this logical turn. */
  turnId?: string;
  /**
   * Set when the message came from an FAQ quick reply: the turn answers with
   * the matching FAQ Concept's curated body verbatim (no model call), cited
   * to the Concept. An unmatched question falls through to the normal flow.
   */
  faqQuestion?: boolean;
  /** Session context stored on a newly-created Conversation. */
  metadata?: ConversationMetadata;
  signal: AbortSignal;
  /**
   * Surface context for provider resolution. Omit for published widget traffic.
   * The two internal surfaces name themselves (`preview`, `teammate`) and carry
   * the invoking Member, which is what lets that Member's own paired device run
   * their own turn and nobody else's (ADR-0007 as amended by #769). Hosted
   * subscription Provider Connections stay retired.
   */
  keyResolution?: KeyResolution;
  /**
   * What this turn's credits are attributed to, beyond what the turn can work
   * out for itself (#849).
   *
   * The turn already knows the Assistant or Teammate, the Member (from
   * `keyResolution`) and the Flow that answered, and derives its surface from
   * the subject. What it cannot know is that it is being run *by* something:
   * an unattended Routine looks exactly like a Member's Teammate chat from in
   * here, and the two must not be indistinguishable in the ledger.
   */
  usageAttribution?: {
    surface?: UsageSurface;
    routineId?: string | null;
    apiKeyId?: string | null;
  };
  /**
   * The event that started this turn (#541). Absent or `"message"` is the
   * Visitor-message turn every existing caller runs. A proactive trigger
   * (`chat_open`, and later `page_load` / `time_on_page`) selects its flows by
   * the trigger instead of Intent Classification, persists no user message, and
   * calls no model, `message` is ignored and may be empty.
   */
  trigger?: FlowTrigger;
  /**
   * What the fired event knows about itself, today the dwell the client reports
   * for `time_on_page`. Re-checked against each flow's configured threshold, so a
   * short or replayed report cannot make a nudge fire early.
   */
  triggerContext?: ProactiveTriggerContext;
  /**
   * Continue this Conversation after a decided Human review (#841). A
   * system-initiated turn: no user message is persisted, the named Flow runs
   * from the action after the gate, and the reply is the next assistant
   * message. Pass a stable `turnId` so a retried job replays instead of
   * answering twice.
   */
  resumeReview?: ReviewRequest;
  /**
   * Continue this Conversation after a settled callback gate (#842). The same
   * system-initiated turn as `resumeReview`, and the same rules: no user
   * message is persisted, the named Flow runs from the action after the gate,
   * and a stable `turnId` makes a retried job replay instead of answering
   * twice. Only one of the two is ever set.
   */
  resumeWebhook?: WebhookSubscription;
  /**
   * Continue a Flow after a wait (`wait-runtime.ts`). After the Visitor's
   * choice this is the Visitor's own turn, so their message is saved. After a
   * timed wait nobody wrote, and the rules of `resumeReview` hold.
   */
  resumeWait?: ResumedWait;
  /**
   * What started this turn, for its timings (#1112), when the turn cannot tell
   * for itself: a Slack mention or an API caller holding the socket. A resumed
   * gate, a Routine and a proactive trigger are derived; absent is `live`.
   */
  turnTrigger?: TurnTrigger;
}

/** A turn answered by an Assistant: a Publication snapshot or live rows. */
export interface AssistantTurnInput extends ConversationTurnBaseInput {
  /** Server-resolved Publication identity, never supplied by the client. */
  publicationId?: string;
  /** Protected checkpoint supplied only by gate resumption. */
  continuation?: import("@agent-hub/core").FlowContinuation;
  /** Config the turn runs on. */
  assistant: Assistant;
  teammate?: undefined;
  /** Flows to route on. */
  flows: Flow[];
}

/**
 * A turn answered by an AI Teammate instead of an Assistant (#768).
 *
 * It brings three things the Assistant path does not have: the persona prompt
 * layer, a Knowledge Scope of Collections in place of an Assistant's linked
 * Sources, and a Conversation owned by the Teammate. Everything else, the
 * model resolution, the agent loop, the citations, is the same code, which is
 * the point: the product has one chat runtime, not two.
 *
 * No `flows` field: a Teammate has none, the runtime supplies its built-in
 * default. Making the field unassignable here is what stops a caller from
 * handing a Teammate an org's flows by accident.
 */
export interface TeammateTurnInput extends ConversationTurnBaseInput {
  teammate: Teammate;
  assistant?: undefined;
  flows?: undefined;
}

/**
 * One of the two turn kinds, exactly. The union (rather than two optional
 * fields and a runtime throw) makes "an Assistant or a Teammate, never both,
 * never neither" a fact the compiler checks at every call site.
 */
export type ConversationTurnInput = AssistantTurnInput | TeammateTurnInput;

/** Response headers matching the stream framing below. */
export const NDJSON_HEADERS = {
  "Content-Type": "application/x-ndjson; charset=utf-8",
  "Cache-Control": "no-cache",
} as const;

export const RECENT_HISTORY_LIMIT = 12;

/** A long thread's rolling summary as standing context, when it has one. */
function historySummaryOf(sessionState: Record<string, unknown>): string[] {
  const summary = readHistorySummary(sessionState);
  return summary ? [historySummarySection(summary.text)] : [];
}

/**
 * Live turn-time trust read for a routed flow (flow trust ledger). Trust is
 * earned, never presumed from absence of data: a flow with no materialized row
 * yet has earned nothing, so it reads as `watch` (its generative answers always
 * offer human escalation) until it accrues graded history. Only an infrastructure
 * read *error* stays fail-open (`null` → the engine changes nothing), absence of
 * history must never silently grant more autonomy than a measured flow would.
 */
export function readFlowTrustTier(
  db: Db,
  assistantId: string,
  flowId: string
): Promise<TrustTier | null> {
  return db
    .getFlowTrust(assistantId, flowId)
    .then((trust) => trust?.tier ?? "watch")
    .catch(() => null);
}

/**
 * Which credential kind this turn's chat model would run on, the same
 * resolution the engine performs, done up front so the plan-cap gate (#442)
 * knows whether the turn is platform-funded. Null means no model resolves
 * (the deterministic no-model path): nothing is funded, nothing to gate.
 */
export function turnConnectionKind(
  assistant: Assistant,
  connections: ProviderConnection[],
  keyResolution: KeyResolution = {}
): "platform" | "byok" | null {
  return connectionKindOf(turnModelIdentity(assistant, connections, keyResolution));
}

/**
 * The provider and credential this turn's chat model resolves to: what the
 * spend gate reads as platform-or-BYOK, and what the concurrency admission
 * reads to pick its scopes (`turn-concurrency.ts`).
 */
function turnModelIdentity(
  assistant: Assistant,
  connections: ProviderConnection[],
  keyResolution: KeyResolution = {}
): { provider: Provider; credentialKind: ProviderCredential["kind"] } | null {
  const resolved = resolveAssistantChatModel(assistant, connections, keyResolution);
  return resolved
    ? { provider: resolved.provider, credentialKind: resolved.credentialKind }
    : null;
}

function connectionKindOf(
  identity: { credentialKind: ProviderCredential["kind"] } | null
): "platform" | "byok" | null {
  if (!identity) return null;
  return identity.credentialKind === "platform" ? "platform" : "byok";
}

/** A turn that decided there is nothing to say: no db writes, no wire events. */
function silentTurn(): ReadableStream<Uint8Array> {
  return new ReadableStream({
    start(controller) {
      controller.close();
    },
  });
}

/**
 * A Visitor message on a Conversation a person is answering, or waiting for
 * (#1082, #1083): saved for the Inbox, and nothing else. The stream tells the
 * client who it is talking to, so the Widget can say so and start listening
 * for the person's reply. Idempotent on the request id like a normal turn.
 */
async function operatorHeldTurn(
  db: Db,
  conversation: Conversation,
  requestId: string,
  message: string
): Promise<ReadableStream<Uint8Array>> {
  const saved = await db.appendMessage({
    conversationId: conversation.id,
    requestId,
    role: "user",
    content: [{ type: "text", text: message }],
  });
  const state = effectiveOperatorState(conversation.operator, new Date());
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      const emit = (event: RuntimeEvent) =>
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      emit({ type: "turn", conversationId: conversation.id });
      emit({
        type: "operator",
        state: state === "held" ? "held" : "waiting",
        operatorName: state === "held" ? conversation.operator?.memberName ?? null : null,
        userMessageId: saved.id,
      });
      emit({ type: "done", conversationId: conversation.id, messageId: null, outcome: "operator" });
      controller.close();
    },
  });
}

function replayConversationTurn(
  conversationId: string,
  message: StoredMessage | null,
  running = false
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    start(controller) {
      const emit = (event: RuntimeEvent) =>
        controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
      emit({ type: "turn", conversationId });
      if (running) {
        emit({
          type: "error",
          message: "This message is already being processed. Retry shortly.",
        });
      } else if (!message) {
        emit({ type: "error", message: "The completed response could not be loaded." });
      } else {
        emit({
          type: "flow",
          flowId: message.flowId,
          flowName: message.flowName ?? "Completed turn",
          isDefault: false,
        });
        for (const part of message.content as ChatReplyPart[]) {
          if (part.type !== "tool_calls") emit({ type: "part", part });
        }
        emit({ type: "done", conversationId, messageId: message.id, outcome: "replayed" });
      }
      controller.close();
    },
  });
}

/**
 * Commits only this turn's session mutations through the Conversation version
 * fence. A conflict reloads the fence and retries the same database-side merge;
 * after repeated contention, the turn succeeds but emits an operational error
 * rather than overwriting a newer state snapshot.
 */
async function persistSessionPatch(
  db: Db,
  conversationId: string,
  initialVersion: number,
  patch: Record<string, unknown>
): Promise<void> {
  let expectedVersion = initialVersion;
  for (let attempt = 0; attempt < 5; attempt += 1) {
    if (
      await db.mergeConversationSessionState({
        id: conversationId,
        expectedVersion,
        patch,
      })
    ) {
      return;
    }
    const latest = await db.getConversation(conversationId);
    if (!latest) throw new Error("Conversation disappeared during session update");
    expectedVersion = latest.sessionVersion;
  }
  throw new Error("Session update remained contended after 5 retries");
}

/**
 * The proactive half of the Conversation Turn (#541): a client event fired, so
 * the trigger selects the flows instead of Intent Classification.
 *
 * Three things make it cheaper than a message turn, and all three are load-bearing:
 * it resolves **no model** (a Notification is verbatim, so the turn is free and
 * meters nothing), it persists **no user message** (nobody spoke), and it touches
 * the database **only once it knows something will be delivered**, otherwise every
 * page view on a site with no proactive flows would mint a Conversation.
 *
 * The spend-based gates (daily budget, plan cap) do not apply to a turn that spends
 * nothing. Activation does: an organization that is not yet a customer should not be
 * messaging visitors unprompted.
 */
async function streamProactiveTurn(
  input: AssistantTurnInput & { trigger: FlowTrigger }
): Promise<ReadableStream<Uint8Array>> {
  const { db, assistant, subjectType, subjectId, signal, trigger } = input;
  const turnStart = Date.now();
  const surface =
    input.keyResolution?.surface === "preview" ? "preview" : "widget";

  const candidates = proactiveFlowCandidates(input.flows, trigger, {
    // The same objective facts the message funnel gates on (spec #550): the page
    // the event was reported from, and the clock. A proactive flow has no
    // conditions today, so this only matters if one is ever stored, better to
    // bind it than to ignore it on this funnel alone.
    url: input.metadata?.launchUrl,
    now: new Date(),
    ...(input.triggerContext ?? {}),
  });
  if (candidates.length === 0) return silentTurn();

  let activation: ActivationState = { state: "active" };
  try {
    activation = await getEnterpriseCapabilities().activation.getActivation(
      input.organizationId
    );
  } catch (error) {
    reportError("runtime.spend.activation", error, { organizationId: input.organizationId, assistantId: assistant.id });
  }
  if (activation.state === "pending") return silentTurn();

  let conversation = input.conversationId
    ? await db.getConversation(input.conversationId)
    : null;
  if (
    conversation &&
    (conversation.subjectType !== subjectType ||
      conversation.subjectId !== subjectId ||
      conversation.assistantId !== assistant.id)
  ) {
    conversation = null;
  }
  // A person is answering, or the Visitor is waiting for one (#1082, #1083):
  // a proactive nudge from the AI would talk over them.
  if (conversation && suppressesTurn(conversation.operator, new Date())) {
    return silentTurn();
  }

  // The "once per Visitor" rule spans Conversations, so it needs the Visitor's
  // other session states. Read only when a candidate actually asks for it, and
  // fail narrow: if the read fails, that rule behaves like once-per-session
  // rather than delivering again.
  let visitorStates: Array<Record<string, unknown>> = [];
  if (surface !== "preview" && needsVisitorDeliveryHistory(candidates)) {
    try {
      const others = await db.listConversations(
        assistant.id,
        subjectType,
        subjectId
      );
      visitorStates = others
        .filter((other) => other.id !== conversation?.id)
        .map((other) => other.sessionState ?? {});
    } catch (error) {
      console.error("[runtime] visitor delivery history read failed:", error);
    }
  }

  // The delivery rule is the server's decision, so a reopen loop or a replayed
  // event report re-asks it and gets the same answer. Each surviving flow's patch
  // folds into the working state, so two nudges on one trigger both get recorded.
  let workingState: Record<string, unknown> = conversation?.sessionState ?? {};
  const statePatches: Record<string, unknown> = {};
  const deliverable: Flow[] = [];
  for (const flow of candidates) {
    // Preview is a demo surface, not a Visitor session (#545): an admin who hits
    // Refresh expects to see the nudge again, so the delivery rule, which exists
    // to protect a real Visitor from repetition, does not apply there.
    if (surface === "preview") {
      deliverable.push(flow);
      continue;
    }
    const decision = notificationDelivery(flow, {
      sessionState: workingState,
      visitorStates,
    });
    if (!decision.deliver) continue;
    deliverable.push(flow);
    if (decision.sessionPatch) {
      workingState = { ...workingState, ...decision.sessionPatch };
      Object.assign(statePatches, decision.sessionPatch);
    }
  }
  if (deliverable.length === 0) return silentTurn();

  if (!conversation) {
    conversation = await db.createConversation({
      assistantId: assistant.id,
      subjectType,
      subjectId,
      collectionId: input.collectionId ?? null,
      title: deliverable[0].name.slice(0, 80),
      metadata: input.metadata,
    });
  }

  const conversationId = conversation.id;
  const session = createTurnSession(conversationId, conversation.sessionState);
  const platformPrompt = await getRuntimeHost().getPlatformSystemPrompt();
  const encoder = new TextEncoder();

  return new ReadableStream({
    async start(controller) {
      const emit = (event: RuntimeEvent) => {
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      emit({ type: "turn", conversationId });
      // Preview is not real traffic, so it leaves no Flow Run.
      const flowRuns: FlowRunDraft[] = [];
      const saveRuns = (ended?: RunEnd) =>
        saveFlowRuns(input.systemDb ?? db, flowRuns, {
          organizationId: input.organizationId,
          trigger,
          conversationId,
          publicationId: input.publicationId ?? null,
          ended,
        });
      try {
        const result = await runProactiveFlows({
          runSink: surface === "preview" ? undefined : flowRuns,
          assistant,
          platformPrompt,
          flows: deliverable,
          templateContext: buildTemplateContext({
            user: {
              name: conversation.metadata.userName,
              email: conversation.metadata.userEmail,
              id: conversation.subjectId,
            },
            message: "",
            history: [],
            metadata: conversation.metadata,
            conversationId,
            appOrigin: platformAppOrigin(),
          }),
          session,
          skills: input.skills,
          emit,
          signal,
          keyResolution: input.keyResolution,
        });
        if (signal.aborted) {
          throw new DOMException("Conversation turn aborted", "AbortError");
        }
        // A flow that produced nothing was never delivered, so its delivery must
        // not be recorded either, the Visitor can still receive it later.
        if (result.parts.length === 0) {
          await saveRuns();
          return;
        }
        const saved = await db.appendMessage({
          conversationId,
          role: "assistant",
          content: result.parts,
          flowId: result.flowId,
          flowName: result.flowName,
        });
        for (const [key, value] of Object.entries(statePatches)) {
          session.set(key, value);
        }
        if (session.dirty) {
          try {
            await persistSessionPatch(
              db,
              conversationId,
              conversation.sessionVersion,
              session.patch()
            );
          } catch (error) {
            console.error("[runtime] session-state persist failed:", error);
          }
        }
        await saveRuns();
        if (result.effects.length > 0) {
          await applyEffects(result.effects, {
            db,
            organizationId: input.organizationId,
            conversationId,
            messageId: saved.id,
          });
        }
        emit({ type: "done", conversationId, messageId: saved.id, outcome: "notification" });

        await recordRuntimeEvent(db, {
          organizationId: input.organizationId,
          assistantId: assistant.id,
          conversationId,
          messageId: saved.id,
          kind: "chat_turn",
          status: "succeeded",
          outcome: "notification",
          surface,
          flowId: result.flowId,
          flowName: result.flowName,
          durationMs: Date.now() - turnStart,
          inputTokens: 0,
          outputTokens: 0,
        });
      } catch (error) {
        const message = error instanceof Error ? error.message : "Unknown error";
        if (!signal.aborted) emit({ type: "error", message });
        await saveRuns({ state: signal.aborted ? "stopped" : "failed" });
        await recordRuntimeEvent(db, {
          organizationId: input.organizationId,
          assistantId: assistant.id,
          conversationId,
          kind: "chat_turn",
          status: "failed",
          outcome: signal.aborted ? "aborted" : "failed",
          surface,
          durationMs: Date.now() - turnStart,
          errorClass: errorClassOf(error),
        });
      } finally {
        controller.close();
      }
    },
  });
}

/**
 * What kind of turn this is, decided once.
 *
 * Both kinds run the same engine over the same `Assistant`-shaped config, and
 * they differ in about a dozen small ways: which column owns the Conversation,
 * which surface the telemetry names, whether a persona layer exists, whether
 * flows come from the org or from one built-in, whether knowledge is searched
 * at all. Written as `teammate ? x : y` at each of those points, the shape of
 * the difference was invisible and every new one was another ternary in a
 * thousand-line function; three of them had already drifted into subtly
 * different conditions.
 *
 * So every pure decision about *kind* is taken here, and the body reads a
 * named flag rather than asking which row it holds. The places that still
 * touch `teammate` need the row itself, not a decision about it: the memory
 * layers want its id, the Teammate answer module wants the whole persona, and
 * the Agent-layer distiller is keyed on it.
 */
interface TurnSubject {
  /** The runtime config, whichever row it came from. */
  assistant: Assistant;
  /** The Teammate, when this is a Teammate turn (#768). */
  teammate: Teammate | null;
  /** Telemetry's name for where this turn happened (ADR-0011). */
  surface: "teammate" | "preview" | "widget";
  /**
   * Which Assistant the telemetry and usage rows point at. Null on a Teammate
   * turn: `assistant.id` is the Teammate's there, and writing it into a column
   * that references `assistants` is a dangling reference, not an attribution.
   */
  attributedAssistantId: string | null;
  /** Exactly one owner column for a new Conversation (#768). */
  conversationOwner: { teammateId: string } | { assistantId: string };
  /**
   * The configured Flows for an Assistant. An AI Teammate's implicit Flow is
   * owned by the shared answer module and this list stays empty.
   */
  flows: Flow[];
  /**
   * Whether the API catalogue triad (#559) can be registered. An integration
   * belongs to an Assistant, and a Teammate is not one.
   */
  hasApiCatalogue: boolean;
  /**
   * Whether the windowed document reader is registered. It checks tenancy
   * through the Assistant's linked Sources, which a Teammate turn has no
   * equivalent of yet, so a Teammate cites what it searched and reads no
   * further.
   */
  readsKnowledgeDocuments: boolean;
  /**
   * Whether per-flow trust tiers are graded. A Teammate's implicit flow has no
   * ledger and no escalation ramp to offer.
   */
  gradesFlowTrust: boolean;
  /**
   * Whether a page-load, dwell or chat-open event can deliver anything.
   * Nothing fires those inside the console, and a Teammate turn carries no
   * flows to select a Notification from.
   */
  firesProactiveTriggers: boolean;
  /**
   * Whether the turn builds the Assistant's knowledge searcher. A Teammate
   * searches its own Knowledge Scope inside the Teammate answer module, and an
   * empty scope must leave the tool unregistered rather than always empty
   * (#768).
   */
  searchesAssistantKnowledge: boolean;
  /** Whether a Study Mode answer can be graded: an Assistant setting (#556). */
  offersStudyMode: boolean;
  /**
   * Whether Flow actions can open the Human review gate (#841) or the
   * callback gate (#842). Both are Flow actions, and a Teammate has no Flows.
   */
  runsFlowGates: boolean;
  /** Whether a handover action continues inside its target Assistant (#314). */
  continuesHandover: boolean;
}

function resolveTurnSubject(input: ConversationTurnInput): TurnSubject {
  if (input.teammate) {
    const teammate = input.teammate;
    return {
      // One config shape for both kinds of turn: a Teammate projects onto it
      // (`teammateRuntimeAssistant`), an Assistant already is it.
      assistant: teammateRuntimeAssistant(teammate),
      teammate,
      surface: "teammate",
      attributedAssistantId: null,
      conversationOwner: { teammateId: teammate.id },
      flows: [],
      hasApiCatalogue: false,
      readsKnowledgeDocuments: false,
      gradesFlowTrust: false,
      firesProactiveTriggers: false,
      searchesAssistantKnowledge: false,
      offersStudyMode: false,
      runsFlowGates: false,
      continuesHandover: false,
    };
  }
  const assistant = input.assistant;
  return {
    assistant,
    teammate: null,
    // Internal chat is its own surface, so telemetry can tell staff usage from
    // a Visitor's and from an admin testing in the Preview (#768).
    surface: input.keyResolution?.surface === "preview" ? "preview" : "widget",
    attributedAssistantId: assistant.id,
    conversationOwner: { assistantId: assistant.id },
    flows: input.flows,
    // Grounding is an ADR-0002 invariant for an Assistant.
    hasApiCatalogue: true,
    readsKnowledgeDocuments: true,
    gradesFlowTrust: true,
    firesProactiveTriggers: true,
    searchesAssistantKnowledge: true,
    offersStudyMode: assistant.tools.studyMode?.enabled === true,
    runsFlowGates: true,
    continuesHandover: true,
  };
}

/** Whether this Conversation belongs to the thing answering this turn. */
function ownsConversation(
  subject: TurnSubject,
  conversation: { assistantId?: string | null; teammateId?: string | null }
): boolean {
  return subject.teammate
    ? conversation.teammateId === subject.teammate.id
    : conversation.assistantId === subject.assistant.id;
}

/**
 * Replay only durable background gate outcomes, never the previous live answer.
 * A trailing assistant role alone says nothing about whether the Visitor saw it.
 * Gate jobs reserve review-/webhook- request IDs and persist no user message.
 * An ordinary turn is paired with a user message of the same request ID.
 * Audit calls and proactive notifications remain persistence-only/already seen.
 */
export function replayableTrailingParts(stored: readonly StoredMessage[]): ChatReplyPart[] {
  const parts: ChatReplyPart[] = [];
  const userRequests = new Set(stored.filter((message) => message.role === "user").map((message) => message.requestId));
  for (let i = stored.length - 1; i >= 0; i -= 1) {
    const message = stored[i]!;
    if (message.role !== "assistant") break;
    if (!message.requestId || !/^(review|webhook)-/.test(message.requestId) || userRequests.has(message.requestId)) continue;
    parts.unshift(
      ...(message.content as ChatReplyPart[]).filter(
        (part) =>
          part.type !== "tool_calls" &&
          !("action" in part && part.action === "notification")
      )
    );
  }
  return parts;
}

/**
 * Every Conversation Turn runs under a turn clock (#1112, `turn-clock.ts`):
 * its `Db` handles are timed, every model call reports to it, and the
 * `chat_turn` event carries the summary. The clock stays live for the process
 * `overlap` count until the returned stream ends, because a turn's work
 * outlives the call that hands its stream back.
 */
export async function streamConversationTurn(
  input: ConversationTurnInput
): Promise<ReadableStream<Uint8Array>> {
  const clock = new TurnClock();
  clock.trigger = turnTriggerOf(input);
  let settle: () => void = () => {};
  const settled = new Promise<void>((resolve) => {
    settle = resolve;
  });
  // A Visitor who closes the tab ends the turn through its signal. A stream
  // nobody reads and nobody aborts settles at `MAX_LIVE_MS` instead.
  input.signal.addEventListener("abort", () => settle(), { once: true });
  const timedInput: ConversationTurnInput = {
    ...input,
    db: timedDb(input.db),
    ...(input.systemDb ? { systemDb: timedDb(input.systemDb) } : {}),
  };
  try {
    const stream = await withTurnClock(
      clock,
      () => streamClockedTurn(timedInput),
      { settled }
    );
    return stream.pipeThrough(
      new TransformStream<Uint8Array, Uint8Array>({
        flush: settle,
        cancel: settle,
      } as Transformer<Uint8Array, Uint8Array>)
    );
  } catch (error) {
    settle();
    throw error;
  }
}

/** A turn that continues a paused Flow by itself: there are no Visitor words to save or to answer. */
function nobodyWrote(input: ConversationTurnInput): boolean {
  return Boolean(input.resumeReview || input.resumeWebhook || (input.resumeWait && !input.resumeWait.choice));
}

/**
 * What started this turn, for the `trigger` its timings carry (#1112). The
 * unattended kinds the turn can see for itself win over what the caller says.
 */
function turnTriggerOf(input: ConversationTurnInput): TurnTrigger {
  if (nobodyWrote(input)) return "resume";
  if (input.usageAttribution?.surface === "routine") return "routine";
  if (input.trigger && input.trigger !== "message") return "proactive";
  return input.turnTrigger ?? "live";
}

async function streamClockedTurn(
  input: ConversationTurnInput
): Promise<ReadableStream<Uint8Array>> {
  const { db, message, subjectType, subjectId, signal } = input;
  const systemDb = input.systemDb ?? db;
  const subject = resolveTurnSubject(input);
  const { assistant, teammate, attributedAssistantId } = subject;

  // What this turn did that was not a model call (#854), collected as it goes
  // and written once at the end.
  const operationCounts: {
    operation: UsageOperation;
    unit: UsageOperationUnit;
    status: UsageOperationStatus;
  }[] = [];

  // Where this turn's credits go (#849). The rules live in one pure function,
  // which is where their tests are.
  const { surface: usageSurface, spenders: usageSpenders } =
    turnUsageAttribution({
      subjectSurface: subject.surface,
      teammateId: teammate?.id ?? null,
      memberId: input.keyResolution?.memberId ?? null,
      declared: input.usageAttribution,
    });

  // A proactive trigger takes the same seam but a different path: no
  // classification, no model, no user message (#541).
  const trigger = input.trigger ?? "message";
  if (trigger !== "message") {
    // The flag decides; the `teammate` test only narrows the union for the
    // compiler, and never disagrees with it.
    if (!subject.firesProactiveTriggers || input.teammate) return silentTurn();
    return streamProactiveTurn({ ...input, trigger });
  }

  // Runtime telemetry (ADR-0011): one `chat_turn` event per turn, attributed
  // to org/assistant/conversation and stamped with latency, tokens, tool
  // calls, and error outcome. Written post-commit and fire-safe, so the sink
  // never breaks or slows a user-visible turn.
  const turnStart = Date.now();
  const surface = subject.surface;
  const suppliedTurnId = input.turnId?.trim();
  if (suppliedTurnId && !/^[A-Za-z0-9_-]{1,100}$/.test(suppliedTurnId)) {
    throw new Error("Invalid turn id");
  }
  const studySubmission = studySubmissionSchema.safeParse(input.studyAnswer);
  const requestId = studySubmission.success
    ? `study_${studySubmission.data.exerciseId}_${studySubmission.data.questionId}`
    : suppliedTurnId || crypto.randomUUID();

  const turnModel = teammate?.runtimeConfig?.harness.kind === "ag_ui" ? null : turnModelIdentity(
    assistant,
    input.connections,
    input.keyResolution
  );
  const connectionKind = connectionKindOf(turnModel);
  // Long-term memory applies only to SSO-signed subjects (#664); derived up
  // front so the toggle read can join the parallel gate wave below.
  const memorySubjectId =
    subjectType === "sso" && input.verifiedIdentity
      ? input.verifiedIdentity.subjectId
      : null;

  // The pre-stream gates and static config reads have no data dependencies on
  // each other, so they run as ONE parallel wave, every await removed here is
  // wall-clock the Visitor spends staring at a closed stream. Each member
  // keeps its own fail-open semantics:
  //
  // - Budget (notify mode only raises/resolves the Alert; block mode answers
  //   with a fixed unavailable reply below, the exchange still persists, a
  //   Visitor is never silently dropped).
  // - Plan-cap gate (#442): whether platform-funded traffic may still run this
  //   month. OSS default allows everything; BYOK turns are never blocked.
  // - Organization activation (#444): whether this org may run at all, applies
  //   to BYOK too (a pending organization is not yet a customer). Self-hosted
  //   deployments never see it.
  // - The API catalogue integration (spec #559): the toolset has to know
  //   whether an integration exists before the model runs; a read failure
  //   leaves the catalogue tools unregistered rather than failing the turn.
  // - The org memory toggle (#664), read only for SSO subjects; fails open to
  //   "off", memory problems must never take the assistant down.
  const [loadedConversation, apiIntegration, platformPrompt, memoryEnabled] =
    await Promise.all([
    input.conversationId
      ? db.getConversation(input.conversationId)
      : Promise.resolve(null),
    // The API catalogue is an Assistant integration (spec #559); a Teammate
    // has none, so the tools stay unregistered rather than querying for an id
    // that belongs to a different table.
    subject.hasApiCatalogue
      ? db
          .getApiIntegration(assistant.id)
          // Backstop for a row planted across tenants: an integration whose
          // Organization is not the Assistant's own is never used.
          .then((found) =>
            found && found.organizationId === assistant.organizationId
              ? found
              : null
          )
          .catch(() => null)
      : Promise.resolve(null),
    // The immutable platform (Ciele) prompt layer, same for every org.
    getRuntimeHost().getPlatformSystemPrompt(),
    memorySubjectId
      ? db.getMemoryEnabled(input.organizationId).catch(() => false)
      : Promise.resolve(false),
    ]);

  let conversation = loadedConversation;
  if (
    conversation &&
    (conversation.subjectType !== subjectType ||
      conversation.subjectId !== subjectId ||
      !ownsConversation(subject, conversation))
  ) {
    conversation = null;
  }
  if (!conversation) {
    const ownerId = teammate?.id ?? assistant.id;
    conversation = await db.createConversation({
      ...(input.turnId ? { id: openedConversationId(ownerId, requestId) } : {}),
      // Exactly one owner (#768): the Teammate, or the Assistant.
      ...subject.conversationOwner,
      subjectType,
      subjectId,
      collectionId: input.collectionId ?? null,
      title: message.slice(0, 80) || "Conversation",
      metadata: input.metadata,
    });
  }
  if (
    conversation.subjectType !== subjectType ||
    conversation.subjectId !== subjectId ||
    !ownsConversation(subject, conversation)
  ) {
    throw new Error("Stable turn id collided with an inaccessible conversation");
  }

  // A Member holds this Conversation, or the Visitor is waiting for one
  // (#1082, #1083): the Visitor's words are saved for the person to read and
  // nothing else runs, no Flow routing, no model call. Checked before the
  // turn claim, so a turn already streaming when the takeover landed is not
  // affected and finishes normally. A resumed gate is the AI finishing work
  // it already started, so it is not held back.
  if (
    !nobodyWrote(input) &&
    suppressesTurn(conversation.operator, new Date())
  ) {
    return operatorHeldTurn(db, conversation, requestId, message);
  }

  // A Flow asked the Visitor to choose a Path. Their label runs the frozen Flow
  // in this turn; anything else closes the choice and is answered as usual.
  if (subject.runsFlowGates && !input.resumeWait && !nobodyWrote(input) && conversation.metadata.pendingWait?.until === "choice" && !studySubmission.success) {
    const chosen = await settleVisitorChoice(systemDb, conversation, message, requestId);
    if (chosen && input.assistant) {
      const { snapshot } = chosen.continuation;
      return streamClockedTurn({
        ...input,
        assistant: snapshot.assistant,
        flows: [chosen.flow],
        skills: snapshot.skills,
        publicationId: snapshot.publicationId ?? undefined,
        conversationId: conversation.id,
        turnId: requestId,
        faqQuestion: undefined,
        continuation: chosen.continuation,
        resumeWait: chosen.resume,
      });
    }
    conversation = { ...conversation, metadata: { ...conversation.metadata, pendingWait: null } };
  }

  if (subject.runsFlowGates && !nobodyWrote(input)) await stopWaitOnMessage(systemDb, conversation, requestId);

  const claimNow = new Date();
  const turnClaim = await systemDb.claimConversationTurn({
    conversationId: conversation.id,
    requestId,
    workerId: crypto.randomUUID(),
    now: claimNow.toISOString(),
    staleBefore: new Date(claimNow.getTime() - 10 * 60_000).toISOString(),
  });
  if (turnClaim.status === "running") {
    return replayConversationTurn(conversation.id, null, true);
  }
  if (turnClaim.status === "completed") {
    const completed = turnClaim.assistantMessageId
      ? await db.getMessage(turnClaim.assistantMessageId)
      : null;
    return replayConversationTurn(conversation.id, completed);
  }
  const turnLeaseToken = turnClaim.leaseToken;

  const collectionId = input.collectionId ?? conversation.collectionId ?? null;
  // The one retrieval port: embedding, hybrid search and the rerank stage
  // (ADR-0025) live behind buildKnowledgeSearcher, the same factory every
  // other retrieval caller uses.
  const searchKnowledge: KnowledgeSearcher | undefined = !subject.searchesAssistantKnowledge
    ? undefined
    : buildKnowledgeSearcher({
        db,
        connections: input.connections,
        assistant,
        collectionId,
        conversationId: conversation.id,
        waitForIndexing: subject.offersStudyMode,
        usage: { spenders: usageSpenders, surface: usageSurface },
      });

  // A Teammate thread runs for weeks: it reads further back, and the budget
  // (not the count) decides what the turn carries (conversation-history.ts).
  const stored = await db.listRecentMessages(
    conversation.id,
    teammate ? TEAMMATE_HISTORY_FETCH_LIMIT : RECENT_HISTORY_LIMIT
  );
  // PII masking (#1078): active for every model call below, the first-turn
  // memory recall and everything inside the stream. Seeded from what the
  // Visitor wrote, so their values carry the first placeholders. A Teammate
  // turn has no guardrails, so `input.assistant` is the whole test.
  const piiMasking = turnPiiMasking(input.assistant?.guardrails, stored, message, input.attachments);
  const piiMasker = piiMasking?.masker ?? null;

  // Long-term memory (#664): the org toggle was read in the gate wave above;
  // the searcher exists only for enabled SSO subjects.
  let searchMemories: MemorySearcher | undefined;
  let longTermMemory: string[] | undefined;
  if (memoryEnabled && memorySubjectId) {
    searchMemories = async (query: string) => {
      const embedding = await embedText(query, input.connections, {
        db: systemDb,
        organizationId: input.organizationId,
        assistantId: attributedAssistantId,
        conversationId: conversation!.id,
        spenders: usageSpenders,
        surface: usageSurface,
      });
      return db.searchMemories({
        organizationId: input.organizationId,
        subjectId: memorySubjectId,
      }, {
        embedding,
        text: query,
        limit: MEMORY_RECALL_LIMIT,
      });
    };
  }
  /**
   * The windowed knowledge reader (spec #559): a search returns the matching
   * chunk, this returns the whole document behind it so the model can walk it
   * by character range. The widget's Db is service-role (it bypasses RLS by
   * design), so the tenancy check on a model-supplied id is what keeps a
   * Visitor's turn inside its own Assistant, see
   * knowledge-document-reader.ts.
   */
  const documentReaderFor = createDocumentReaderFactory(db);
  const readKnowledgeDocument = subject.readsKnowledgeDocuments
    ? documentReaderFor(assistant.id)
    : undefined;

  /**
   * The three memory layers (#771), read fresh each turn like the rest of a
   * Teammate's configuration: an edit in settings lands on the next message,
   * and so does a Project being archived.
   *
   * All three reads are best-effort. Memory is an enrichment, and a turn that
   * answers without it is worse than one that answers with it but far better
   * than one that fails; the same fail-open rule long-term memory already has.
   */
  const memoryDocuments = teammate
    ? // A referral's summary is standing context for this conversation, not a
      // message: it is neither the Member's words nor this Teammate's, so it
      // rides the same channel as the memory layers rather than being faked
      // into the transcript as something somebody said (#773).
      standingContextSections(
        await teammateMemorySections(db, {
          teammate,
          memberId: subjectId,
        }).catch((error) => {
          console.error("[runtime] memory-document read failed:", error);
          return [] as string[];
        }),
        conversation.metadata
      )
        .concat(historySummaryOf(conversation.sessionState))
        .concat(input.standingContext ?? [])
    : input.standingContext;

  // Attached files ride the same channel, ahead of whatever the surface
  // supplied: a turn that was given a document is usually about the document.
  const attachmentSection = attachmentContextSection(input.attachments ?? []);
  const standing = attachmentSection
    ? [attachmentSection, ...(memoryDocuments ?? [])]
    : memoryDocuments;

  // Tau-style session: the conversation's persistent state bag, exposed to
  // tools for this turn and written back below only if something changed.
  const session = createTurnSession(conversation.id, conversation.sessionState);
  const clarifyQuestion = (content: readonly unknown[]): string | null => {
    for (const part of content) {
      const p = part as { type?: string; question?: string };
      if (p?.type === "clarify") return p.question ?? "";
    }
    return null;
  };
  // A clarification is persisted as a `clarify` part with no text part, so
  // `messageText` flattens it to "", which would hand the model an empty
  // assistant turn and hide from the courtesy detector that a question was
  // asked (#566). Recovered here rather than by widening `messageText`, whose
  // "text parts only" contract every other consumer relies on.
  // An operator's reply is part of what the Visitor was told, so the model
  // sees it as an earlier answer, labelled as a person's; a system line
  // ("Dana joined") is about the Conversation, not part of it (#1082).
  const fullHistory: HistoryMessage[] = stored.flatMap((m): HistoryMessage[] => {
    if (m.role === "system") return [];
    if (m.role === "operator") {
      return [{ id: m.id, role: "assistant", text: `[${m.authorName ?? "Support"}, a person on the support team]: ${messageText(m.content)}` }];
    }
    return [historyEntry(m as StoredMessage & { role: "user" | "assistant" })];
  });
  function historyEntry(m: StoredMessage & { role: "user" | "assistant" }): HistoryMessage {
    const exercises = (m.content as ChatReplyPart[]).flatMap(part =>
      part.type === "component" && part.name === "study_exercise" ? [componentPartText(part)] : []
    );
    const text = [messageText(m.content), ...exercises].filter(Boolean).join("\n\n");
    if (text || m.role !== "assistant") return { id: m.id, role: m.role, text, ...(m.role === "assistant" ? { mcpResults: approvedMcpResults(m.content) } : {}) };
    const question = clarifyQuestion(m.content);
    return question === null
      ? { id: m.id, role: m.role, text }
      : { id: m.id, role: m.role, text: question, askedQuestion: true };
  }
  // Newest first until the character budget is spent, so one pasted document
  // cannot push the rest of the thread out (conversation-history.ts).
  const history = fitHistory(fullHistory, HISTORY_BUDGET_CHARS).kept;
  // The anti-loop guarantee (#558): a clarify part is persisted in a prior
  // assistant message's content parts, so no schema is needed to know this
  // conversation already asked the Visitor to rephrase. Asking twice is a loop
  // and reads as the assistant refusing to try, so the terminal tool coerces a
  // second request into a best-effort answer.
  const alreadyClarified = stored.some(
    (m) =>
      m.role === "assistant" &&
      m.content.some((p) => (p as { type?: string }).type === "clarify")
  );

  // The user-message persist and the first-turn memory recall (the top-k
  // memories relevant to the opening message become the "Long-term memory"
  // prompt block; later turns rely on the searchMemories tool) are
  // independent, one wave, not two awaits.
  const [savedUserMessage] = await Promise.all([
    // A resumed turn has no Visitor words to persist (#841, #842).
    nobodyWrote(input)
      ? Promise.resolve()
      : db.appendMessage({
          conversationId: conversation.id,
          requestId,
          role: "user",
          content: [{ type: "text", text: message }],
        }),
    withPiiMasking(piiMasker, async () => {
      if (!searchMemories || stored.length !== 0) return;
      try {
        const recalled = await searchMemories(message);
        if (recalled.length > 0) longTermMemory = recalled.map((r) => r.text);
        // Facts about this Visitor from earlier conversations (#1079).
        seedOutbound(longTermMemory, "visitor");
      } catch (error) {
        console.error("[runtime] long-term memory recall failed:", error);
      }
    }),
  ]);

  const spendAdmission = await admitAiSpend({
    db: systemDb,
    organizationId: input.organizationId,
    connectionKinds: connectionKind ? [connectionKind] : [],
    capacity: CONVERSATION_SPEND_CAPACITY,
  });

  const conversationId = conversation.id;
  const encoder = new TextEncoder();
  // `start` runs inside the constructor, so everything the turn does from here
  // on inherits the masking scope.
  return withPiiMasking(piiMasker, () => new ReadableStream({
    async start(controller) {
      // Set while trailing parts from an earlier turn are replayed below:
      // they are already written, so they are not this turn's first token.
      let replaying = false;
      const forward = (event: RuntimeEvent) => {
        if (!replaying && (event.type === "text-delta" || event.type === "part")) {
          activeTurnClock()?.markFirstToken();
        }
        controller.enqueue(encoder.encode(JSON.stringify(event) + "\n"));
      };
      const observer = createTurnObserver(forward);
      // Stream guardrails rewrite text on its way to the observer, so the
      // wire, the trace and the saved message all see the same words.
      const streamRules = streamGuardrails(input.assistant?.guardrails);
      const emit = suppressingEmit(observer.emit, streamRules);
      emit({ type: "turn", conversationId });
      // A Human review closed while the Visitor was away (#841): the outcome
      // was persisted as an assistant message after their last one, and this
      // live transcript never saw it. Replay those parts at the top of this
      // turn's stream, emitted only, never persisted twice; the Visitor's new
      // message is what makes them no longer trailing next time.
      if (!nobodyWrote(input)) {
        replaying = true;
        try {
          for (const part of replayableTrailingParts(stored)) emit({ type: "part", part });
        } finally {
          replaying = false;
        }
      }
      /**
       * The one terminal-turn ritual, persist the assistant message, run any
       * post-persist bookkeeping, emit `done`, record the `chat_turn`
       * telemetry. Every successful path (budget-block, FAQ quick reply,
       * normal completion) ends here, so the persistence/telemetry contract
       * has a single home.
       */
      // The input guardrails that did not simply pass (set below, read by
      // finishTurn), so every path that persists carries them.
      let guardrailTrace: GuardrailTraceEntry[] = [];
      const finishTurn = async (turn: {
        parts: ChatReplyPart[];
        flowId: string | null;
        flowName: string;
        /** Why the turn ended; on the `done` event and the telemetry row. */
        outcome: TurnOutcome;
        effects?: ActionEffect[];
        /** The shadow pre-flight's record (#952), when one ran this turn. */
        preflight?: PreflightTraceRecord;
        /** Extra telemetry fields (usage, toolCalls, flowId) beyond the base. */
        telemetry?: Partial<Parameters<typeof recordRuntimeEvent>[1]>;
        /** A shared Teammate lifecycle already folded these public events. */
        observation?: {
          trace: StoredTurnTrace | null;
          partsAreAudited: boolean;
        };
        /** Shared lifecycle owns the Teammate telemetry payload. */
        recordTelemetry?: (messageId: string) => Promise<void>;
        /** Bookkeeping between persist and `done` (usage ledger, session, effects). */
        afterPersist?: (messageId: string) => Promise<void>;
      }): Promise<void> => {
        // The audit part is persistence-only: never emitted on the wire (the
        // live Thinking panel already streamed each call).
        const parts = (
          turn.observation?.partsAreAudited ? turn.parts : observer.partsWithAudit(turn.parts)
        ).map((part) => suppressPart(part, streamRules));
        const observedTrace =
          turn.observation?.trace ?? prepareTraceForStorage(observer.trace);
        // A turn that did no agentic work stores a null trace, and a Flow whose
        // response is one verbatim Message is exactly that. Dropping the
        // pre-flight record on those turns would hand #953 a population made
        // only of turns that searched, which is the bias the shadow exists to
        // avoid, so the record makes an otherwise empty trace rather than
        // going missing. Safe on every screen the Visitor sees: a finished
        // trace with no steps renders nothing at all (`thinking-panel.tsx`
        // returns null for it), so a shadowed turn still looks exactly like an
        // unshadowed one.
        const withPreflight = turn.preflight
          ? { ...(observedTrace ?? { steps: [], searchCount: 0 }), preflight: turn.preflight }
          : observedTrace;
        // Guardrail hits make a trace the same way, and for the same reason:
        // a turn a guardrail blocked did no agentic work, and the record of
        // which one fired must not go missing with the empty trace. Masking
        // counts too: a blocked message was still masked for the moderation
        // or topic check that blocked it.
        const piiTrace = piiMaskingTrace(piiMasking);
        const storedTrace =
          guardrailTrace.length > 0 || piiTrace
            ? {
                ...(withPreflight ?? { steps: [], searchCount: 0 }),
                ...(guardrailTrace.length > 0 ? { guardrails: guardrailTrace } : {}),
                ...(piiTrace ? { piiMasking: piiTrace } : {}),
              }
            : withPreflight;

        // The Conversation's running pre-flight signals (#956), folded from
        // this turn's record. Written beside the trace rather than from it,
        // because the trace is per turn and these three are properties of the
        // whole conversation: the language somebody wrote in, whether they
        // ever asked for a person, and how calm it ended.
        //
        // Isolated like every other accounting write: a failure here must not
        // fail a turn that already answered.
        if (turn.preflight && !turn.preflight.failure) {
          try {
            await db.updateConversationMetadata(conversationId, {
              preflight: foldPreflightSignals(
                conversation.metadata.preflight,
                turn.preflight
              ),
            });
          } catch {
            // The Insights cards lose one turn, the Visitor loses nothing.
          }
        }
        // Make private exercise keys durable before acknowledging a visible card.
        const studyPatch = Object.fromEntries(Object.entries(session.patch()).filter(([key]) => key.startsWith("study:")));
        if (Object.keys(studyPatch).length) await persistSessionPatch(db, conversationId, conversation.sessionVersion, studyPatch);
        const saved = turnLeaseToken
          ? await systemDb.commitConversationTurn({
              conversationId,
              requestId,
              leaseToken: turnLeaseToken,
              content: parts,
              flowId: turn.flowId,
              flowName: turn.flowName,
              // Null for a turn that did no agentic work (a verbatim message, a
              // proactive Notification, a pre-engine gate), see trace.ts.
              trace: storedTrace,
              deferredEffects: turn.effects,
              now: new Date().toISOString(),
            })
          : await db.appendMessage({
              conversationId,
              role: "assistant",
              content: parts,
              flowId: turn.flowId,
              flowName: turn.flowName,
              trace: storedTrace,
            });
        if (!saved) {
          throw new Error("Conversation turn lease was superseded before commit");
        }
        emit({ type: "done", conversationId, messageId: saved.id, outcome: turn.outcome });
        const moderationRules = answerModerationRules(input.assistant?.guardrails);
        const generated = parts.some(part => (part.type === "text" && part.generated === true) || part.type === "clarify");
        if (!input.teammate && moderationRules.length && generated) {
          await enqueueAnswerModerationJob(input.organizationId, saved.id, moderationRules, { db: systemDb }).catch(error => reportError("moderation.enqueue", error, { conversationId, assistantId: attributedAssistantId ?? undefined }));
        }
        await turn.afterPersist?.(saved.id);
        if (turnLeaseToken) {
          await drainTurnEffects(systemDb, { messageId: saved.id }).catch((error) =>
            console.error("[effects] deferred drain failed:", error)
          );
        } else if (turn.effects && turn.effects.length > 0) {
          await applyEffects(turn.effects, {
            db,
            organizationId: input.organizationId,
            conversationId,
            messageId: saved.id,
          });
        }
        if (turn.recordTelemetry) {
          await turn.recordTelemetry(saved.id);
        } else {
          await recordRuntimeEvent(systemDb, {
            organizationId: input.organizationId,
            assistantId: attributedAssistantId,
            conversationId,
            messageId: saved.id,
            kind: "chat_turn",
            status: "succeeded",
            outcome: turn.outcome,
            surface,
            flowName: turn.flowName,
            durationMs: Date.now() - turnStart,
            ...turn.telemetry,
          });
        }
      };
      /**
       * A pre-engine gate's fixed reply: skip every model call, answer with
       * neutral copy plus the escalation offer, and persist the exchange like
       * any turn, a Visitor is never silently dropped.
       */
      const gatedReply = async (
        flowName: string,
        text: string,
        outcome: TurnOutcome
      ) => {
        emit({ type: "flow", flowId: null, flowName, isDefault: false });
        const textPart: ChatReplyPart = { type: "text", action: "fallback", text };
        const helpPart: ChatReplyPart = {
          type: "help_desk",
          action: "suggest_help_desk",
          label: contactLabel(assistant),
        };
        emit({ type: "part", part: textPart });
        emit({ type: "part", part: helpPart });
        await finishTurn({ parts: [textPart, helpPart], flowId: null, flowName, outcome });
      };
      let teammateFailureRecorded = false;
      let releaseConcurrency: (() => Promise<void>) | null = null;
      // Every model call this turn has already paid for, in call order. The
      // success path settles it against the persisted message; a turn that
      // throws or whose client disconnects settles it with no message, so a
      // Visitor who leaves mid-answer never spends off the ledger or past the
      // budget gate, which reads that ledger.
      const spentUsage: UsageEvent[] = [];
      const spentGateUsage: UsageEvent[] = [];
      let spentTeammateRows:
        | ((messageId: string | null) => Parameters<typeof spendAdmission.settle>[0])
        | null = null;
      let usageSettled = false;
      // Real runs of a published Flow only: a Preview or a Teammate has none.
      const recordsRuns = !teammate && surface !== "preview";
      const flowRuns: FlowRunDraft[] = [];
      let runsSaved = false;
      const saveRuns = async (ended?: RunEnd) => {
        if (runsSaved) return;
        runsSaved = true;
        const meta = {
          organizationId: input.organizationId,
          trigger: "message" as const,
          conversationId,
          publicationId: (input.teammate ? null : input.publicationId) ?? null,
          ended,
        };
        // A resumed turn goes on with the row its gate paused; a Flow it then
        // hands over to is a run of its own.
        const [resumed, ...rest] =
          input.resumeReview || input.resumeWebhook || input.resumeWait ? flowRuns : [];
        if (resumed) {
          const choice = input.resumeWait?.choice;
          await resumeFlowRun(systemDb, resumed, meta, choice && `Path taken: ${choice.label}`);
        }
        await saveFlowRuns(systemDb, resumed ? rest : flowRuns, meta);
      };
      const usageRow = (u: UsageEvent, messageId: string | null, spenders: typeof usageSpenders) => ({
        organizationId: input.organizationId,
        assistantId: attributedAssistantId,
        conversationId,
        messageId,
        stage: u.stage,
        provider: u.provider,
        modelId: u.modelId,
        credentialKind: u.credentialKind,
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        cacheReadTokens: u.cacheReadTokens,
        cacheWriteTokens: u.cacheWriteTokens,
        spenders,
        surface: usageSurface,
      });
      try {
        if (input.studyAnswer !== undefined) {
          // Study answers do not start a Flow continuation.
          if (!subject.offersStudyMode) throw new Error("Study mode is disabled.");
          const exercise = gradeStudyAnswer(session, input.studyAnswer, await db.listMessages(conversationId));
          emit({ type: "part", part: exercise });
          await finishTurn({ parts: [exercise], flowId: null, flowName: "Study Mode", outcome: "study" });
          return;
        }
        if (spendAdmission.blocked?.reason === "budget") {
          // Hard daily-budget ceiling.
          await gatedReply(
            "Budget limit",
            "The assistant has reached its daily usage limit and will be back soon. For anything urgent, please contact support.",
            "budget_limit"
          );
          return;
        }
        if (spendAdmission.blocked?.reason === "activation") {
          // No model call, no credential handed out, the organization is not
          // active yet. Everything they configured is untouched; activating
          // them makes the same assistant answer.
          await gatedReply("Pending activation", spendAdmission.blocked.detail, "pending_activation");
          return;
        }
        if (spendAdmission.blocked?.reason === "usage") {
          // Plan cap reached (#442): platform-funded traffic pauses with a
          // graceful reply; the enterprise capability wrote the admin-facing
          // upgrade prompt as an Alert.
          await gatedReply("Usage limit", spendAdmission.blocked.detail, "usage_limit");
          return;
        }
        // FAQ quick reply: answer with the curated FAQ body verbatim, no
        // model call, cited to the Concept, persisted like any turn. An
        // unmatched (deleted/renamed) FAQ falls through to the normal flow.
        if (input.faqQuestion) {
          const match = await db
            .findFaqConcept(assistant.id, message)
            .catch(() => null);
          if (match) {
            emit({ type: "flow", flowId: null, flowName: "FAQ", isDefault: false });
            const [textPart, sourcesPart] = faqAnswerParts(match.concept.id, {
              body: match.concept.body,
              title: match.concept.frontmatter.title ?? match.concept.path,
              collectionName: match.collectionName,
              url: match.concept.frontmatter.resource ?? null,
            });
            emit({ type: "part", part: textPart });
            emit({ type: "part", part: sourcesPart });
            await finishTurn({
              parts: [textPart, sourcesPart],
              flowId: null,
              flowName: "FAQ",
              outcome: "faq",
            });
            return;
          }
        }
        // Input guardrails (guardrails.ts): the Assistant's own checks on the
        // Visitor's message, before any Flow routes it and before the turn
        // queues for a slot, so a blocked message never waits for one. The
        // FAQ quick reply above is exempt on purpose: its text is the
        // curated question on a button the admin wrote, not the Visitor's.
        // A Teammate turn has no guardrails; its subject Assistant is
        // synthetic, so this reads the input's own Assistant.
        if (input.assistant?.guardrails?.length) {
          const guarded = await runInputGuardrails(input.assistant.guardrails, message, {
            connections: input.connections,
            keyResolution: input.keyResolution,
            decisionModel: resolveDecisionModel(
              assistant.modelProvider,
              input.connections,
              input.keyResolution ?? {}
            ),
            signal,
            recordUsage: (event) => spentGateUsage.push(event),
          });
          guardrailTrace = guarded.checks.filter((check) => check.type === "moderation" || check.outcome !== "pass");
          if (guarded.blocked) {
            const flowName = `Guardrail: ${guarded.blocked.name}`;
            emit({ type: "flow", flowId: null, flowName, isDefault: false });
            const textPart: ChatReplyPart = {
              type: "text",
              action: "guardrail",
              text: guarded.blocked.message,
            };
            emit({ type: "part", part: textPart });
            await finishTurn({
              parts: [textPart],
              flowId: null,
              flowName,
              outcome: "guardrail",
              afterPersist: async (messageId) => {
                // A topic check is spend of the turn that ran it, blocked or not.
                usageSettled = true;
                const rows = spentGateUsage.map((u) => usageRow(u, messageId, usageSpenders));
                if (rows.length > 0) await spendAdmission.settle(rows);
              },
            });
            return;
          }
        }
        // Concurrency admission (`turn-concurrency.ts`): the first model call
        // is below, so this is where a turn takes its slot. After every gate
        // that answers without a model (budget, activation, study, FAQ), so a
        // verbatim reply never waits behind a queue it does not need. A full
        // queue throws into the catch, which reports `busy` on the wire and
        // fails the turn claim, so the same turn id can be retried.
        if (turnModel) {
          const limits = turnConcurrencyLimits();
          const slot = await timedWait("queue", () => admitTurnConcurrency({
            db: systemDb,
            scopes: turnConcurrencyScopes(
              { organizationId: input.organizationId, ...turnModel },
              limits
            ),
            maxWaitMs: limits.queueWaitMs,
            signal,
          }));
          if (slot.status === "busy") throw new TurnBusyError(slot.retryAfterMs);
          releaseConcurrency = slot.release;
        }
        // "AI recommended help desk" candidates: resolved live (desk
        // descriptions are org data, never snapshotted into Publications);
        // any failure degrades to the generic escalation menu.
        const listSelectedDesks = async (
          selected: readonly string[]
        ): Promise<EscalationDeskCandidate[]> =>
          (await db.listHelpDesks(input.organizationId))
            .filter((desk) => selected.includes(desk.id))
            .map((desk) => ({
              id: desk.id,
              name: desk.name,
              description: desk.description ?? "",
            }));
        let escalationDesks: EscalationDeskCandidate[] = [];
        if (assistant.helpDeskSettings?.aiRecommended) {
          const selected = assistant.helpDeskSettings.selectedIds ?? [];
          if (selected.length > 0) {
            try {
              escalationDesks = await listSelectedDesks(selected);
            } catch {
              escalationDesks = [];
            }
          }
        }
        const gateCheckpoint = subject.runsFlowGates && input.assistant
          ? await admitFlowContinuations({ db: systemDb, assistant, skills: input.skills ?? [], publicationId: input.publicationId, originRequestId: requestId, conversationId })
          : undefined;
        // What the gate's own decisions cost. Collected here rather than in
        // the engine's `usageEvents` because the gate runs inside a tool call,
        // which is past the point the engine hands that array out.
        const gateUsage = spentGateUsage;
        // The approval gate (#958). Bound here rather than where the actions
        // are built, because this is what holds the decision backend, the Db
        // and the Teammate's Standing Role all at once; the host hands over a
        // catalogue and never learns a gate exists.
        //
        // An action is gated whether or not the Teammate has approval bypass:
        // the bypass skips a colleague's approval, never the safety check,
        // which is what "chooses a path and never destroys information" means
        // for an actor that can act.
        const assistantMcpActions = teammate ? [] : await remoteMcpActions({
          db: systemDb, organizationId: input.organizationId, selections: assistant.tools.remoteMcp ?? [], assistantId: assistant.id,
        });
        const gatedTeammateActions = gateTeammateActions({
          db: systemDb, organizationId: input.organizationId,
          actions: input.teammateActions ?? [], teammate,
          target: { conversationId }, requestedBy: input.keyResolution?.memberId ?? null,
          resolved: resolveDecisionModel(assistant.modelProvider, input.connections, input.keyResolution ?? {}),
          signal, recordUsage: event => gateUsage.push(event),
        });

        const turnOperationKey = `conversation-turn/${conversationId}/${requestId}`;
        // A resumed Flow carries what its API request, connector and callback
        // steps returned, which later actions may hand a model (#1079).
        const resumeFrom = resumeCursor(input, input.flows ?? []);
        seedOutbound(resumeFrom?.templatePatch, "tool");
        const admittedContinuation = "continuation" in input ? input.continuation : undefined;
        const businessHours = await liveBusinessHours(systemDb, input.organizationId, input.flows ?? []);
        const answerTurn = {
          effectKeyPrefix: turnOperationKey,
          platformPrompt,
          message,
          userMessageId: savedUserMessage?.id,
          history,
          templateContext: buildTemplateContext({
            user: {
              name: conversation.metadata.userName,
              email: conversation.metadata.userEmail,
              id: conversation.subjectId,
            },
            message,
            history,
            metadata: conversation.metadata,
            conversationId,
            appOrigin: platformAppOrigin(),
          }),
          // Objective Flow Conditions are gated against the page the
          // Conversation was launched from (spec #550): captured once at
          // launch, so mid-conversation navigation is not re-evaluated.
          routing: {
            url: conversation.metadata.launchUrl,
            now: new Date(),
            businessHours,
          },
          // The browser locale captured at launch: the fallback for the
          // pre-flight's fixed Thinking line when the message's own language
          // could not be told (#953).
          visitorLocale: conversation.metadata.language ?? null,
          readPreflightFaq: preflightFaqReader(db),
          readKnowledgeDocument,
          apiIntegration,
          teammateActions: [...gatedTeammateActions, ...assistantMcpActions],
          memoryDocuments: standing,
          hasAttachments: attachmentSection !== null,
          untrustedContext: input.untrustedContext,
          referralCandidates: input.referralCandidates,
          collectionId,
          session,
          alreadyClarified,
          skills: input.skills,
          longTermMemory,
          searchMemories,
          // Connector actions (#839) read the Connection live and may mark it
          // for reauthorization; a personal Connection is allowed only on the
          // operator surfaces, the same line ADR-0007 draws for provider keys.
          connectorRuntime: dbConnectorRuntime(db, assistant.organizationId, {
            allowPersonal: isOperatorSurface(input.keyResolution ?? {}),
            memberId: input.keyResolution?.memberId ?? null,
          }),
          // The Human review gate (#841): raises its request against this
          // Conversation; simulated on the operator surfaces, where nobody is
          // notified and the transcript decides inline.
          // Bound to the system Db: the review table has no member insert
          // policy, the runtime is its only writer.
          reviewRuntime: !subject.runsFlowGates
            ? undefined
            : dbReviewRuntime(systemDb, {
                conversation,
                assistant,
                simulated: isOperatorSurface(input.keyResolution ?? {}),
                checkpoint: gateCheckpoint,
              }),
          webhookRuntime: !subject.runsFlowGates
            ? undefined
            : dbWebhookRuntime(systemDb, {
                conversation,
                assistant,
                simulated: isOperatorSurface(input.keyResolution ?? {}),
                checkpoint: gateCheckpoint,
              }),
          waitRuntime: gateCheckpoint && dbWaitRuntime(systemDb, conversationId, gateCheckpoint),
          // Non-model operations (#854): collected here and written with the
          // rest of the turn's accounting, so one insert covers the turn rather
          // than one per outbound call.
          countOperation: (event) => operationCounts.push(event),
          resumeFrom,
          checkContinuation: admittedContinuation ? async () => {
            const admitted = await systemDb.readFlowContinuation(admittedContinuation.id);
            if (!admitted.continuation || admitted.continuation.stoppedAt) throw new Error("This Flow continuation was stopped.");
          } : undefined,
          // Tool policy input (#667): the verified subject type and
          // claim decide which tool variants exist, never the model.
          toolSubject: {
            type: subjectType,
            subjectId: input.verifiedIdentity?.subjectId ?? null,
            claimValue: input.verifiedIdentity?.claim?.value ?? null,
          },
          escalationDesks,
          // The shadow pre-flight's database half (#952), read only when the
          // engine is actually about to ask. The desks are the Assistant's
          // *selected* ones, not the ones the "AI recommended help desk"
          // toggle admits: the pre-flight asks which desk fits, and gating that
          // question on a feature the Organization may not have turned on would
          // make the shadow's escalation data a sample of the toggle instead of
          // a sample of the traffic. `escalationDesks` is reused when that
          // toggle already paid for the same read.
          loadPreflightCatalogue: async () => {
            const selected = assistant.helpDeskSettings?.selectedIds ?? [];
            const [faqs, desks] = await Promise.all([
              db.listAssistantFaqOptions(assistant.id).catch(() => []).then((options) => {
                // The FAQ questions the pre-flight weighs are knowledge (#1079).
                seedOutbound(options, "knowledge");
                return options;
              }),
              escalationDesks.length > 0 || selected.length === 0
                ? Promise.resolve(escalationDesks)
                : listSelectedDesks(selected).catch(() => []),
            ]);
            return { faqs, desks };
          },
          emit,
          signal,
          keyResolution: input.keyResolution,
          onProviderHealth: (event) =>
            recordProviderHealth({
              db,
              organizationId: input.organizationId,
              assistantTitle: assistant.title,
              event,
            }),
          // Live tier read (never snapshotted): missing row → watch (earned
          // nothing yet), read error → fail-open. A Teammate's implicit flow
          // has no ledger and no escalation ramp to offer, so it is not graded.
          getFlowTrust: subject.gradesFlowTrust
            ? (flowId) => readFlowTrustTier(db, assistant.id, flowId)
            : undefined,
        } satisfies TeammateAnswerTurn;
        let teammateExecution: Extract<
          TeammateAnswerOutcome,
          { ok: true }
        > | null = null;
        let result: Awaited<ReturnType<typeof runAssistantChat>>;
        if (teammate) {
          const outcome = await executeTeammateAnswer({
              db,
              systemDb,
              organizationId: input.organizationId,
              teammate,
              connections: input.connections,
              conversationId,
              turn: answerTurn,
              forward,
              telemetry: {
                assistantId: attributedAssistantId,
                conversationId,
                surface: "teammate",
                startedAt: turnStart,
              },
              attribution: {
                surface: usageSurface,
                memberId: usageSpenders.memberId,
                routineId: usageSpenders.routineId,
              },
            });
          spentTeammateRows = outcome.usageRows;
          if (!outcome.ok) {
            await outcome.recordFailed();
            teammateFailureRecorded = true;
            throw outcome.error;
          }
          teammateExecution = outcome;
          result = outcome.result;
        } else {
          result = await runAssistantChat({
              ...answerTurn,
              assistant,
              flows: subject.flows,
              connections: input.connections,
              searchKnowledge,
              usageSink: spentUsage,
              runSink: recordsRuns ? flowRuns : undefined,
            });
        }
        if (signal.aborted) {
          throw new DOMException("Conversation turn aborted", "AbortError");
        }
        // A resumed review turn opens with the gate's closed card (#841), so
        // the transcript, the widget and the Inbox all show how it closed.
        if (input.resumeReview) {
          const closed = reviewPart(input.resumeReview);
          emit({ type: "part", part: closed });
          result = { ...result, parts: [closed, ...result.parts] };
        }
        // Handover continuation (#314): the same message, run once more
        // inside the target Assistant's Publication. One hop, same
        // Organization only, and any failure keeps the acknowledgement
        // already streamed (handover.ts).
        const handoverTo = subject.continuesHandover
          ? handoverTarget(result, assistant.id)
          : null;
        if (handoverTo) {
          const continuation = await runHandoverContinuation({
            db,
            connections: input.connections,
            platformPrompt,
            targetId: handoverTo,
            organizationId: input.organizationId,
            message,
            history,
            conversationId,
            launchUrl: conversation.metadata.launchUrl,
            session,
            alreadyClarified,
            readKnowledgeDocumentFor: documentReaderFor,
            emit,
            signal,
            keyResolution: input.keyResolution,
            effectKeyPrefix: turnOperationKey,
            usageSink: spentUsage,
            runSink: recordsRuns ? flowRuns : undefined,
          });
          if (continuation) {
            result = mergeHandoverContinuation(result, continuation);
          }
        }
        const usage = summarizeTurnUsage(result.usage);
        await finishTurn({
          parts: teammateExecution?.parts ?? result.parts,
          flowId: result.flowId,
          flowName: result.flowName,
          outcome:
            result.outcome ??
            (handoverTarget(result, assistant.id) ? "handed_over" : "answered"),
          effects: result.effects,
          preflight: result.preflight,
          observation: teammateExecution
            ? { trace: teammateExecution.trace, partsAreAudited: true }
            : undefined,
          recordTelemetry: teammateExecution
            ? (messageId) => teammateExecution.recordSucceeded(messageId)
            : undefined,
          telemetry: {
            provider: usage.provider,
            modelId: usage.modelId,
            flowId: result.flowId,
            inputTokens: usage.inputTokens,
            outputTokens: usage.outputTokens,
            toolCalls: teammateExecution?.toolCalls ?? observer.toolCalls,
          },
          afterPersist: async (messageId) => {
            await saveRuns();
            if (input.resumeWait) await clearPendingWait(systemDb, conversationId, input.resumeWait.waitId);
            // AI usage ledger, written post-commit and isolated like session
            // state: losing accounting must never break the chat.
            // The Flow that answered is on the row too (#849): a Flow whose
            // Search knowledge action runs an agent loop costs a multiple of
            // one that replies verbatim, and that is worth being able to see.
            const toRow = (u: UsageEvent) =>
              usageRow(u, messageId, { ...usageSpenders, flowId: result.flowId });
            // A gate decision is spend of the turn that made it (#848), so it
            // settles with the turn's own rows rather than on its own.
            const gateUsageRows = gateUsage.map(toRow);
            const usageRows = teammateExecution
              ? [...teammateExecution.usageRows(messageId), ...gateUsageRows]
              : spentUsage.map(toRow).concat(gateUsageRows);
            usageSettled = true;
            await spendAdmission.settle(usageRows);
            // Counted, never priced, and isolated like every other accounting
            // write: losing the count must not lose the work.
            if (operationCounts.length > 0) {
              try {
                await systemDb.recordUsageEvents(
                  operationCounts.map((event) => ({
                    ...event,
                    organizationId: input.organizationId,
                    quantity: 1,
                    spenders: usageSpenders,
                    surface: usageSurface,
                    assistantId: attributedAssistantId,
                    conversationId,
                  }))
                );
              } catch (error) {
                reportError("runtime.usage_events.persist", error, {
                  organizationId: input.organizationId, assistantId: attributedAssistantId ?? undefined,
                  conversationId, count: operationCounts.length,
                });
              }
            }
            if (session.dirty) {
              // Persist after the reply so a failed turn never half-writes
              // state; isolated like effects, losing a memory must not break
              // the chat.
              try {
                await persistSessionPatch(
                  db,
                  conversationId,
                  conversation.sessionVersion,
                  session.patch()
                );
              } catch (error) {
                console.error("[runtime] session-state persist failed:", error);
              }
            }
            // Memory promotion (#664): enqueue the durable extraction job,
            // due once the conversation goes quiet, background only, so a
            // failure to enqueue never breaks the chat.
            if (memoryEnabled && memorySubjectId) {
              try {
                await enqueueMemoryPromotionJob(
                  {
                    conversationId,
                    organizationId: input.organizationId,
                  },
                  { db: systemDb }
                );
              } catch (error) {
                console.error("[runtime] memory-promotion enqueue failed:", error);
              }
            }
            // The Agent layer (#771): what this Teammate learned about doing
            // its job. Unconditional on a Teammate turn, because the decision
            // about whether anything was worth keeping belongs to the
            // distiller, which usually says no. Same durable-row-first shape,
            // and a failure to enqueue never breaks the chat.
            if (teammate) {
              try {
                await enqueueAgentMemoryJob(
                  {
                    organizationId: input.organizationId,
                    teammateId: teammate.id,
                    conversationId,
                  },
                  { db: systemDb }
                );
              } catch (error) {
                console.error("[runtime] agent-memory enqueue failed:", error);
              }
              // The thread has outgrown what a turn shows, by count or by
              // budget: fold what left it into the rolling summary. The
              // handler no-ops until enough is new.
              if (
                stored.length >= TEAMMATE_HISTORY_FETCH_LIMIT ||
                history.length < fullHistory.length
              ) {
                try {
                  await enqueueConversationSummaryJob(
                    { organizationId: input.organizationId, conversationId },
                    { db: systemDb }
                  );
                } catch (error) {
                  console.error("[runtime] history-summary enqueue failed:", error);
                }
              }
            }
          },
        });
      } catch (error) {
        const message =
          error instanceof Error ? error.message : "Unknown error";
        if (!signal.aborted) {
          // A capacity failure says so, with a wait, so the client can tell
          // "busy, try again" from "broken" (`TurnOverloadCode`).
          const overload = turnOverloadOf(error, capacityRefusalOf);
          emit({ type: "error", message: isOperatorSurface(input.keyResolution ?? {}) ? message : "I could not finish this answer. Please try again.", ...(overload ?? {}) });
        }
        if (turnLeaseToken) {
          await systemDb
            .failConversationTurn({
              conversationId,
              requestId,
              leaseToken: turnLeaseToken,
              error: errorClassOf(error),
              now: new Date().toISOString(),
            })
            .catch(() => false);
        }
        await saveRuns({ state: signal.aborted ? "stopped" : "failed" });
        // Failures are never silent: the error outcome is recorded even when a
        // client-aborted turn suppresses the wire error event.
        if (!teammateFailureRecorded) {
          await recordRuntimeEvent(systemDb, {
            organizationId: input.organizationId,
            assistantId: attributedAssistantId,
            conversationId,
            kind: "chat_turn",
            status: "failed",
            outcome: signal.aborted
              ? "aborted"
              : (turnOverloadOf(error, capacityRefusalOf)?.code ?? "failed"),
            surface,
            durationMs: Date.now() - turnStart,
            toolCalls: observer.toolCalls,
            ...summarizeTurnUsage(spentUsage),
            errorClass: errorClassOf(error),
          });
        }
        if (!usageSettled) {
          usageSettled = true;
          const toRow = (u: UsageEvent) => usageRow(u, null, usageSpenders);
          const rows = [
            ...(spentTeammateRows ? spentTeammateRows(null) : spentUsage.map(toRow)),
            ...spentGateUsage.map(toRow),
          ];
          if (rows.length > 0) {
            try {
              await spendAdmission.settle(rows);
            } catch (settleError) {
              reportError("runtime.spend.settle", settleError, {
                organizationId: input.organizationId, assistantId: attributedAssistantId ?? undefined,
                conversationId, count: rows.length,
              });
            }
          }
        }
      } finally {
        await releaseConcurrency?.();
        await spendAdmission.release();
        controller.close();
      }
    },
  }));
}

/**
 * Where a resumed turn picks the Flow back up (#841, #842).
 *
 * Two gates, one cursor. Both stop a Flow mid-chain and both continue from the
 * action after the one that stopped it, so they share the engine's resume seam
 * rather than each teaching it about themselves. The `action` is part of the
 * cursor because the engine re-checks it against the live Flow: an index into
 * a chain that was edited during the wait would otherwise run whatever now
 * sits in that slot.
 */
function resumeCursor(
  input: { resumeReview?: ReviewRequest; resumeWebhook?: WebhookSubscription; resumeWait?: ResumedWait; continuation?: import("@agent-hub/core").FlowContinuation },
  flows: Flow[]
): { flowId: string; actionIndex: number; action: FlowAction; templatePatch: Record<string, string>; paths?: Record<string, string>; runId?: string } | undefined {
  if (input.resumeReview) {
    return {
      flowId: input.resumeReview.flowId,
      actionIndex: input.resumeReview.actionIndex,
      action: "human_review",
      templatePatch: { ...input.continuation?.snapshot.variables, ...reviewTemplateVariables(input.resumeReview) },
      paths: input.continuation?.snapshot.paths,
      runId: input.continuation?.snapshot.runId,
    };
  }
  if (input.resumeWebhook) {
    const flow = flows.find((flow) => flow.id === input.resumeWebhook!.flowId);
    const settings = flow ? flowForActionStep(flow, input.resumeWebhook.actionIndex).actionSettings.http_webhook : undefined;
    return {
      flowId: input.resumeWebhook.flowId,
      actionIndex: input.resumeWebhook.actionIndex,
      action: "http_webhook",
      templatePatch: { ...input.continuation?.snapshot.variables, ...webhookResumeVariables(input.resumeWebhook, settings) },
      paths: input.continuation?.snapshot.paths,
      runId: input.continuation?.snapshot.runId,
    };
  }
  if (input.resumeWait && input.continuation) {
    const { choice } = input.resumeWait;
    const { flowId, snapshot } = input.continuation;
    return {
      flowId,
      actionIndex: snapshot.actionIndex ?? -1,
      action: choice ? "branch" : "wait",
      templatePatch: snapshot.variables,
      paths: { ...snapshot.paths, ...(choice && { [choice.branchId]: choice.pathId }) },
      runId: snapshot.runId,
    };
  }
  return undefined;
}
