import type { LanguageModel } from "ai";
import type { ZodObject, ZodRawShape } from "zod";
import type {
  AiCredentialKind,
  AiUsageStage,
  ApiIntegration,
  ApprovalReviewReason,
  ApprovalSubject,
  ApprovalVerdict,
  Assistant,
  ChainCapReason,
  ChannelMessage,
  ConversationSubject,
  Reversibility,
  Flow,
  FlowAction,
  FlowButtonIcon,
  KnowledgeSearchResult,
  PreflightTraceRecord,
  ReferralCandidate,
  ReviewRequest,
  ReviewRequestInput,
  ReviewStatus,
  SkillSnapshot,
  TeammateActionDomain,
  UsageOperation,
  UsageOperationStatus,
  UsageOperationUnit,
  TurnOutcome,
  UsageProvider,
  TaskPriority,
  WaitUnit,
  WebhookSubscription,
  WebhookSubscriptionInput,
} from "@agent-hub/core";
import type { TurnSession } from "./session";
import type { TemplateContext } from "./template";
import type { ConnectorRuntime } from "./connector-request";
import type { UntrustedEnvelope } from "./untrusted-content";

/**
 * One renderable piece of a bot reply, tagged with the action that produced
 * it. The runtime's client-facing output contract (spec #194): it flows
 * through the RuntimeEvent `part` event and is what Widget, Preview, and
 * Inbox render. Owned here: the data package's engine is routing-only.
 */
export type { ReferralCandidate, TurnOutcome } from "@agent-hub/core";

export type ChatReplyPart =
  /**
   * `fallback` = error/limit copy; `refusal` = the model declined on safety
   * grounds (persisted, queryable marker, never a knowledge gap); `guardrail`
   * = an input guardrail blocked the message and this is its reply.
   */
  | { type: "text"; action: FlowAction | "fallback" | "refusal" | "guardrail"; text: string; generated?: boolean }
  | {
      type: "help_desk";
      action: "suggest_help_desk" | "show_button";
      label: string;
      helpDeskId?: string;
      showIcon?: boolean;
      icon?: FlowButtonIcon;
    }
  | { type: "follow_ups"; action: "follow_up_questions"; questions: string[] }
  /**
   * A timed Wait in a Flow. It says when the Widget should look for the rest.
   * In the Preview nothing waits, so it has no id and no time.
   */
  | {
      type: "wait";
      action: "wait";
      waitId: string | null;
      resumeAt: string | null;
      amount: number;
      unit: WaitUnit;
    }
  /**
   * Tool-call audit trail (#665): the turn's instrumented tool calls,
   * persisted with the assistant message so the Inbox transcript shows how
   * the answer was produced. Appended by the Conversation Turn from the
   * tool-start/tool-end lifecycle events; the widget renders nothing for it
   * (the live Thinking panel is its surface).
   */
  | {
      type: "tool_calls";
      calls: Array<{ tool: string; label: string; ok: boolean; summary?: string }>;
    }
  | {
      type: "button";
      /** `notification` when the button came from a proactive nudge (#544). */
      action: "show_button" | "notification" | "branch";
      label: string;
      buttonType: "external_link" | "send_text" | "faq";
      url?: string;
      text?: string;
      showIcon?: boolean;
      icon?: FlowButtonIcon;
    }
  | {
      type: "iframe";
      action: "iframe";
      url: string;
      title?: string;
      lightbox?: boolean;
      height?: number;
      heightUnit?: "vh" | "px";
    }
  /**
   * A built-in Reply Component (`render-tools.ts`), chosen by
   * the model and filled from its own tool-call arguments.
   *
   * Closed on purpose: `name` selects a component the chat clients already
   * ship, and `props` were validated by that component's zod schema before this
   * part existed. The model never supplies markup, which is what keeps a reply
   * rendering inside an iframe on a third-party page from being an injection
   * surface.
   *
   * `callId` is the tool call that produced it, the same id that call's `tool`
   * step carries in the stored trace, so a persisted component joins to the
   * step that produced it. It is also what lets a live client replace the
   * provisional render it grew from the streamed arguments with this validated
   * part.
   *
   * Nothing grades these props. `verifier.ts` re-reads question, answer and
   * cited Concepts, all text, so a component asserts something no scheduled
   * pass checks; that is why the first catalogue entry renders retrieved rows
   * rather than computed numbers.
   */
  | {
      type: "component";
      action: "search_knowledge";
      name: ReplyComponentName;
      props: Record<string, unknown>;
      callId: string;
      /**
       * Set ONLY by the live client, while the arguments are still streaming,
       * so a half-built component can render as pending. The runtime never
       * emits it and a persisted part never carries it.
       */
      pending?: boolean;
    }
  /**
   * Agentic Search terminal clarify (spec #61 / #156): instead of guessing or
   * dead-ending, the assistant asks one focused question. Emitted when query
   * understanding can't resolve the message into a searchable intent
   * (pre-search) or every pass came back empty/conflicting (post-search).
   * `found` is a short, optional "here's what I *did* surface" list so a
   * dead-end still frames what is known vs. missing. Terminal for the turn's
   * generative work; the anti-loop guardrail emits at most one per turn and
   * never re-clarifies a message already clarified in the conversation.
   */
  | {
      type: "clarify";
      action: "search_knowledge";
      question: string;
      found?: string[];
    }
  /**
   * A proactive nudge from a Flow whose trigger was a client event rather than a
   * Visitor message (#541). Verbatim, like `custom_message`, the runtime never
   * rewrites it, and producing one costs no model call.
   */
  | {
      type: "notification";
      action: "notification";
      /** Optional heading rendered above the content. */
      title?: string;
      content: string;
      /**
       * Set to false when the flow made the nudge one-way: the chat disables its
       * composer and says so, rather than letting the Visitor type into a dead
       * end. Absent means replies are allowed.
       */
      allowReplies?: boolean;
    }
  /**
   * A referral to another AI Teammate (#773): this one has decided the request
   * belongs to a colleague and is saying so, with a summary of the
   * conversation so far for the Member to carry over.
   *
   * Human-mediated by design in 1:1 chat. The card is an offer, not a
   * handover: the target never speaks in this transcript, and nothing happens
   * until the Member clicks. Autonomous agent-to-agent chains are the channels
   * effort's problem, not this one's.
   */
  /**
   * The approval gate (#958): an action a Member has to allow before it runs.
   *
   * The card is the whole stop. The tool did not execute and did not fail; it
   * is waiting, and a Member accepting the card is what runs it. Carries the
   * catalogue's words for the action and the gate's reason, never the action's
   * arguments for ordinary operations. Remote MCP approvals also carry a
   * redacted argument view, rendered as data for the Member to review.
   */
  | {
      type: "action_approval";
      action: "approval_gate";
      approvalId: string;
      arguments?: unknown;
      /** The catalogue's label, e.g. "Create an Improvement". */
      label: string;
      reason: ApprovalReviewReason;
      reversibility: Reversibility | null;
      /** The closed-table sentence the card leads with. */
      title: string;
    }
  | {
      type: "teammate_referral";
      action: "refer_teammate";
      teammateId: string;
      teammateName: string;
      /** Why this colleague, in the referring Teammate's own words. */
      reason: string;
      /** What the target needs to know, so the Member repeats nothing. */
      summary: string;
    }
  /**
   * Simplified thinking (#560): one short, user-facing line per tool phase, in
   * the Visitor's language, saying what the assistant is about to do. Produced
   * by the model as the `progress` argument of the tool call it is about to
   * make, so it costs no extra model call and always describes the phase that
   * actually ran.
   *
   * A part rather than a prefix on the answer text (which is what the reference
   * platform does): same rendering, but still separable afterwards for the
   * transcript, the export and analytics.
   *
   * `action` names the tool phase the line narrated: `search_knowledge` for the
   * knowledge search, otherwise the registry tool name (`queryApi`,
   * `readKnowledgeSource`, …). Parts persisted before the identity was carried
   * (#576) all say `search_knowledge`; rendering never discriminates on it.
   */
  | { type: "progress"; action: string; text: string }
  /**
   * The Human review gate (#841): the turn stopped here and named colleagues
   * were asked. `pending` while the request waits; the closing status once a
   * Member decided or the clock ran out. `simulated` on a Preview / Teammate
   * turn, where nothing was sent and the transcript decides inline.
   */
  | {
      type: "human_review";
      action: "human_review";
      reviewId: string;
      title: string;
      status: ReviewStatus;
      decidedByName?: string | null;
      simulated: boolean;
    }
  /**
   * The open callback gate (#842), for the transcript: which system was asked,
   * and when the wait runs out. The card is written once, when the gate opens;
   * how it closed arrives as the continuation's own parts.
   */
  | {
      type: "webhook";
      action: "http_webhook";
      subscriptionId: string;
      subscribeUrl: string;
      expiresAt: string;
      simulated: boolean;
    }
  /**
   * The answer to an inbound HTTP request (#843). Not a chat part in any real
   * sense: it exists because the action pipeline speaks in parts, and the
   * route lifts the status, headers and body off this one. Never rendered.
   */
  | {
      type: "http_response";
      action: "respond";
      status: number;
      headers: Record<string, string>;
      body: string;
    }
  | {
      type: "sources";
      action: "search_knowledge";
      sources: Array<{
        /** Concept behind the citation, lets the verifier re-fetch content. */
        conceptId?: string;
        conceptTitle: string;
        collectionName: string;
        sourceName: string | null;
        /** Original page/document URL, the chip links out when present. */
        url?: string | null;
        /** The citation's Source id, when it has one (PRD #726). */
        sourceId?: string | null;
        /**
         * Direct access (PRD #726): the answering assistant may hand the
         * visitor the original file, the widget renders an open affordance.
         */
        directAccess?: boolean;
      }>;
    };

/**
 * A **Reply Component** (the term is fixed in `context.md`): one name per
 * component the chat clients ship. Adding one is a component, a zod schema and
 * a spec in `render-tools.ts`, never a free-text string the model made up.
 */
export type ReplyComponentName = "table" | "records_table" | "filter_table" | "study_exercise";

/**
 * Which knowledge-scope tier a search pass targets (Agentic Search #155).
 * - `collection` (default): the anchored Knowledge Collection only.
 * - `assistant`: assistant-wide knowledge; drops the collection filter.
 * When no Collection is anchored the two tiers coincide.
 */
export type SearchScope = "collection" | "assistant";

/**
 * RAG search over the assistant's knowledge; null-embedding falls back to
 * lexical. The optional `scope` selects the retrieval tier: absent/`collection`
 * keeps the turn's anchored Knowledge Collection filter, `assistant` widens to
 * assistant-wide knowledge (the reformulation scope-tier widen, #155). The
 * search implementation already treats a null collection as assistant-wide.
 */
export type KnowledgeSearcher = (
  query: string,
  options?: { scope?: SearchScope }
) => Promise<KnowledgeSearchResult[]>;

/**
 * One knowledge document read whole, for the windowed `readKnowledgeSource`
 * tool (spec #559). A search returns the matching *chunk*; this is the document
 * that chunk came from, so the model can walk it by character range instead of
 * being handed a chunk cut off mid-answer with no way to ask for more.
 */
export interface KnowledgeDocument {
  id: string;
  title: string;
  /** The Source the document belongs to, for the reader's own citation line. */
  sourceName: string | null;
  text: string;
}

/**
 * A Thinking Step, owned by the domain package because it is persisted with the
 * answer it explains (ADR-0019); re-exported here so the wire contract reads in
 * one place. {@link StepStage} comes with it for the legacy `kind: "step"` rows
 * traces persisted before the phase machine was retired still hold (#560).
 */
export type { StepStage, TurnStep } from "@agent-hub/core";

/** Wire events streamed to the chat client (ndjson). */
export type RuntimeEvent =
  | { type: "turn"; conversationId: string }
  | { type: "flow"; flowId: string | null; flowName: string; isDefault: boolean }
  /**
   * A runtime diagnostic worth telling an operator about: the flow that matched,
   * a provider fallback, an API response that would not parse. `detail` is an
   * optional expandable annotation ("Model: gpt-4o-mini").
   *
   * Replaces the retired `step` event (#560). A notice states a fact the runtime
   * observed; the phase labels it replaced ("Deciding what to do…") only
   * described where the loop was, which the tool lifecycle now shows directly.
   */
  | {
      type: "notice";
      label: string;
      detail?: string;
      /**
       * The operator tier, the same two-tier rule `tool-end` uses: what an
       * admin needs (an upstream status line, a provider's own error) and a
       * Visitor must not read. `publicRuntimeEvent` drops it on the way to a
       * client; the folded trace the Inbox renders keeps it. Anything put in
       * `label` or `detail` reaches an anonymous Visitor's Thinking panel.
       */
      operatorDetail?: string;
    }
  /**
   * Tool-invocation lifecycle start. `callId` pairs it with its `tool-end`;
   * `input` is the model-supplied arguments, already safe to show (query
   * strings, URLs, never secrets, which live server-side only).
   */
  | {
      type: "tool-start";
      callId: string;
      tool: string;
      label: string;
      input?: Record<string, unknown>;
      /**
       * Which agent-loop iteration this call spent (#558). Absent when the turn
       * runs without a budget (the deterministic no-model path).
       */
      iteration?: number;
      /**
       * The turn's whole iteration budget, so a consumer can show
       * `iteration N/M` instead of a bare count (#574). Carried with the
       * iteration rather than assumed, because the budget is per-turn state.
       */
      iterationLimit?: number;
    }
  /**
   * Tool-invocation lifecycle end. `summary` is a short human-readable
   * outcome ("3 concepts found"); `ok: false` marks a tool error the model
   * was told about (the turn itself continues).
   */
  | {
      type: "tool-end";
      callId: string;
      tool: string;
      ok: boolean;
      summary?: string;
      /**
       * Structured outcome for tools whose result reads as labelled rows rather
       * than a one-line summary (an API call's endpoint/method/status/response).
       * Safe to show ANY audience, the anonymous Visitor included: this is the
       * tier that goes on the wire.
       */
      result?: Record<string, unknown>;
      /**
       * The same outcome, undiminished, for the operator surfaces only (the
       * stored trace and the Inbox card). Carries what `result` withholds: an
       * upstream response body, an absolute request URL. `turn.ts` strips this
       * before the event is serialized to a chat client, so it must never be
       * the only copy of something a surface needs.
       */
      operatorResult?: Record<string, unknown>;
      durationMs: number;
    }
  /**
   * A live slice of the reasoning the model is writing right now (#584). The
   * fold accumulates deltas into a `running` thought step so the Thinking
   * panel streams the reasoning as it is generated, the way the answer text
   * streams, the terminal `thought` event then finalizes that step.
   */
  | { type: "thought-delta"; delta: string }
  /**
   * Model reasoning that preceded a tool call, whole and authoritative. It
   * finalizes the running thought step its deltas built (or appends one when
   * none streamed, stored traces and older streams carry only this event),
   * this is what turns "text… then a search" into a visible thought.
   */
  | { type: "thought"; text: string }
  /**
   * The model has begun writing a render-only tool's arguments. Those arguments
   * ARE the component's props, so a live client opens a provisional render here
   * and grows it from the deltas that follow; `name` is what it renders,
   * `tool` keeps the pairing with the `tool-start`/`tool-end` lifecycle.
   *
   * This cannot be folded into `tool-start`: that event is emitted by the
   * tool's execute, and execute does not run until the arguments are complete.
   * These two are the only events that precede it for a given call.
   */
  | {
      type: "tool-input-start";
      callId: string;
      tool: string;
      name: ReplyComponentName;
    }
  /**
   * A slice of the JSON text of a render-only tool's arguments: the analogue of
   * `text-delta` and `thought-delta` for props, and the shape AG-UI's
   * `TOOL_CALL_ARGS` carries. Raw text rather than a re-serialized partial
   * object, so wire cost stays linear in the payload instead of quadratic in
   * the number of deltas; `parsePartialJson` turns the accumulation into props
   * on the client.
   *
   * **Never guaranteed.** Some providers stream tool arguments only behind a
   * flag (Google wants `streamFunctionCallArguments`), so a turn may go
   * straight from `tool-input-start` to the finished `part`. Progressive
   * rendering is the enhancement; the component appearing whole is the floor.
   */
  | { type: "tool-input-delta"; callId: string; delta: string }
  | { type: "part"; part: ChatReplyPart }
  | { type: "text-start"; action: string }
  | { type: "text-delta"; delta: string }
  | { type: "text-end" }
  | {
      type: "done";
      conversationId: string;
      messageId: string | null;
      /** Why the turn ended (`TurnOutcome`, success outcomes only). */
      outcome: TurnOutcome;
    }
  /**
   * The message was saved and started no turn because a person is answering
   * this Conversation (`held`) or the Visitor is waiting for one (`waiting`),
   * #1082/#1083. The client listens for the person's reply from here.
   */
  | {
      type: "operator";
      state: "held" | "waiting";
      operatorName: string | null;
      userMessageId: string;
    }
  | {
      type: "error";
      message: string;
      /**
       * Set only when the turn failed for capacity rather than for a fault:
       * `rate_limited` is the provider refusing after the jittered retries
       * (`rate-limit-retry.ts`), `busy` is this deployment's own concurrency
       * budget staying full for the whole queue wait (`turn-concurrency.ts`).
       * `throttled` never comes from the runtime: it is the widget route's
       * per-caller 429, which the client renders through the same path.
       * A client may say "try again in a few seconds" for these and only these.
       */
      code?: TurnOverloadCode;
      /** How long the client should wait before retrying, when `code` is set. */
      retryAfterMs?: number;
    };

export type TurnOverloadCode = "rate_limited" | "busy" | "throttled";

/**
 * The channel stream's own events (#778), beside the turn events of whoever is
 * speaking.
 *
 * Here rather than in `channel-turn.ts` because the wire format is what the
 * browser reads, and `client.ts` may only publish types from a module that
 * pulls in nothing server-side.
 */
export type ChannelEvent =
  /** A Teammate is about to take a turn: open a bubble for it. */
  | { type: "channel-speaker"; teammateId: string; teammateName: string }
  /** A durable channel message: a reply, or a chain-cap marker. */
  | { type: "channel-message"; message: ChannelMessage }
  | {
      type: "channel-end";
      chainId: string;
      /** Teammate turns this call ran. */
      turns: number;
      /** Which cap stopped the fan-out, if one did. */
      capped: ChainCapReason | null;
    };

/**
 * Who a turn verifiably speaks for (#667/#668/#669, ADR-0020): resolved
 * server-side from the session or the sealed SSO gate cookie, never from
 * request bodies or model output. The tool-registration policy reads it to
 * decide which tool variants exist in the turn.
 */
export interface ToolSubject {
  type: ConversationSubject;
  /** The verified OIDC subject when type === "sso"; never client-supplied. */
  subjectId: string | null;
  /** The verified identity-claim value, when the SSO connection opted in. */
  claimValue: string | null;
}

/** Mid-conversation long-term memory recall (#664), pre-scoped to the turn's subject. */
export type MemorySearcher = (query: string) => Promise<Array<{ text: string }>>;

export interface HistoryMessage {
  /** Persisted identity for transports that reconcile message snapshots. */
  id?: string;
  role: "user" | "assistant";
  text: string;
  /**
   * Set when this turn put a question to the Visitor but its text cannot show
   * it, a clarification is persisted as a `clarify` part with no text part, so
   * it flattens to "". Read by the courtesy detector, which must not treat the
   * Visitor's `ok` answer as small talk (#566). The model prompts ignore it.
   */
  askedQuestion?: boolean;
  /** Approved remote output, fenced with the current turn nonce before model use. */
  mcpResults?: { handle: string; serverTool: string; body: string }[];
}

/**
 * A side effect a Flow Action *requests*, applied by the caller AFTER the
 * assistant turn is persisted, so it can link to the saved message id and
 * only fire on a committed turn. Handlers stay pure: they describe the effect,
 * they never perform it. See docs/ARCHITECTURE.md §5.1.
 */
export type ActionEffect = (
  | { kind: "create_improvement"; title: string }
  | { kind: "create_task"; projectId: string; title: string; description: string; priority: TaskPriority }
  | {
      kind: "send_email";
      to: string;
      subject: string;
      body: string;
      replyTo?: string;
    }
) & {
  /** The Flow Run step that asked for it, so a failed delivery marks that step. */
  run?: { id: string; path: string };
};

/** Everything a Flow Action handler needs; the engine builds one per turn. */
/**
 * One action an AI Teammate may take this turn (#770), as a port.
 *
 * The runtime deliberately does not know that operations exist: it is handed a
 * name, a schema and something to call, and the host, which owns the grants,
 * the operations layer and the Db, decides what that list contains. That keeps
 * `@agent-hub/agent` framework-free and keeps the capability decision in the
 * one place that can enforce it.
 */
export interface TeammateActionTool {
  /** Remote MCP definitions retain their original JSON Schema. */
  jsonInputSchema?: Record<string, unknown>;
  /** Redacted view used only by the trace and approval card. */
  traceInput?(input: Record<string, unknown>): unknown;
  /** The operation's catalogue name, e.g. `improvements.update`. */
  operation: string;
  /** The grant that put it on the list, or `memory` for the ungated writes. */
  domain: TeammateActionDomain;
  /** Short human-readable phrase for the Thinking panel ("Move an improvement"). */
  label: string;
  /** What the model is told this does. */
  description: string;
  inputSchema: ZodObject<ZodRawShape>;
  /**
   * The approval gate (#958): asked before the action runs, and returns the
   * card when it must wait for a human instead. Bound by the host, which is
   * what holds the decision backend and the row; absent means no gate, which
   * is what a deployment with no decision backend and a self-host get. The
   * curated by-name exclusion of destructive operations is unchanged and sits
   * above this: the gate judges what was offered, it does not widen the offer.
   */
  guard?(input: Record<string, unknown>): Promise<ChatReplyPart | null>;
  /**
   * True when this call must wait for the Member whatever the gate would say:
   * Ciele AI's destructive platform operations. Deterministic on purpose, and
   * independent of whether a decision backend is configured, because "delete
   * only after I confirm" is a promise the product makes, not a judgement.
   */
  alwaysConfirm?(input: Record<string, unknown>): boolean;
  /**
   * The label for one call, when the tool stands for many actions (Ciele AI's
   * `platform.run`): what the approval card and row name instead of `label`.
   * Still the catalogue's words about the action, never its arguments.
   */
  labelFor?(input: Record<string, unknown>): string;
  /**
   * The turn never passes `confirmed`: a call `alwaysConfirm` marks is stopped
   * by the gate before it gets here. The approval replay passes it once the
   * Member said yes, and a tool that promises to wait refuses without it.
   */
  run(
    input: Record<string, unknown>,
    options?: { confirmed?: boolean; signal?: AbortSignal; sessionId?: string }
  ): Promise<TeammateActionOutcome>;
}

/** What running one returned, plus what it says it touched. */
export interface TeammateActionOutcome {
  /** Only approval persistence consumes this bounded response; never a model payload. */
  retainedMcpResult?: { body: string; serverTool: string };
  /**
   * The entities the operation declared it mutated, `kind` plus the id when the
   * kind carries one. Empty for a read. The transcript card names these, which
   * is what makes the transcript the audit trail (#767, story 17).
   */
  entities: readonly { kind: string; id?: string }[];
  result: unknown;
  /**
   * What the host surface should receive alongside the transcript card (#838):
   * a Flows Agent's draft patch or proposed Flow, which the canvas applies
   * client-side. Carried on the tool-end event's `result`, never in the model's
   * view of the outcome, so the model sees the same summary either way.
   */
  payload?: Record<string, unknown>;
}

/**
 * The Human review action's port (#841): raise a request for the Conversation
 * this turn belongs to. Bound by the host to the turn's Db; simulated on the
 * operator surfaces, where the row exists but nobody is notified.
 */
export interface ReviewRuntime {
  simulated: boolean;
  conversationId: string;
  create(
    input: Omit<
      ReviewRequestInput,
      "organizationId" | "assistantId" | "conversationId" | "simulated"
    >,
    checkpoint?: import("./flow-continuation").GateCheckpointInput
  ): Promise<ReviewRequest>;
}

/**
 * The HTTP webhook action's port (#842): open a callback gate for the
 * Conversation this turn belongs to. Bound by the host to the turn's Db.
 *
 * `callbackUrl` is on the port rather than computed in the action because it
 * is minted from a signing key the runtime holds, and the action's job is to
 * put it in the subscribe request, not to know how it is signed.
 */
export interface WebhookRuntime {
  simulated: boolean;
  conversationId: string;
  create(
    input: Omit<
      WebhookSubscriptionInput,
      "organizationId" | "assistantId" | "conversationId" | "simulated"
    >,
    checkpoint?: import("./flow-continuation").GateCheckpointInput
  ): Promise<WebhookSubscription>;
  /**
   * Store the unsubscribe call once the subscribe reply is in hand: the id the
   * other system returned is what the unsubscribe URL usually needs, and it
   * is not known until then.
   */
  configureUnsubscribe(
    subscriptionId: string,
    call: { method: string; url: string; body: string | null }
  ): Promise<WebhookSubscription>;
  /** Close a gate whose subscribe request never landed. */
  fail(subscriptionId: string): Promise<void>;
  callbackUrl(subscription: Pick<WebhookSubscription, "id" | "expiresAt">): string;
}

/** Pauses a Flow in the Conversation of this turn: until `resumeAt`, or for the Visitor's choice without one. */
export interface WaitRuntime {
  open(checkpoint: import("./flow-continuation").GateCheckpointInput & { resumeAt?: string }): Promise<{ id: string }>;
}

export interface ActionContext {
  /** The Flow Run being recorded; absent when nothing records this run. */
  runId?: string;
  /** Runs a step in place of its handler: how a Flow Test describes an effect instead of causing it. */
  interceptStep?: (ctx: ActionContext, action: import("@agent-hub/core").FlowAction, handler: ActionHandler) => Promise<ActionResult>;
  checkContinuation?: () => Promise<void>;
  chooseStudyFormat?: (formats: import("@agent-hub/core").StudyFormat[], topic: string) => Promise<import("@agent-hub/core").StudyFormat>;
  /** Stable key rooted in the durable turn claim, unique to this action slot. */
  idempotencyKey?: string;
  /** Position of the running action in the Flow; the review gate stores it as its cursor. */
  actionIndex?: number;
  /** The Path each Branch of this run took; a gate saves it with its checkpoint. */
  takenPaths?: import("@agent-hub/core").TakenPaths;
  /** What a Branch on business hours reads: the live calendars, and the clock of a Flow Test. */
  branchClock?: Pick<import("@agent-hub/core").FlowRoutingContext, "businessHours" | "now">;
  reviewRuntime?: ReviewRuntime;
  webhookRuntime?: WebhookRuntime;
  waitRuntime?: WaitRuntime;
  /**
   * Counts a non-model operation (#854): an outbound API request, an email.
   * Priced at zero, so nothing reads it back except the Usage breakdown; it
   * exists so a Flow firing a thousand outbound calls an hour is visible.
   *
   * Optional and isolated like every other accounting call: unwired, and on any
   * failure, the action still happened.
   */
  /**
   * The approval gate (#958), bound by the engine over the turn's connections.
   *
   * Resolves to `null` when **no decision backend is configured**, which is
   * not the same as a backend that failed: a deployment that never had a key
   * has not opted into this feature and must behave as it did before, while a
   * key that stopped working returns a `review` verdict, because an outage
   * must not become an approval.
   */
  judgeAction?: (subject: ApprovalSubject) => Promise<ApprovalVerdict | null>;
  countOperation?: (event: {
    operation: UsageOperation;
    unit: UsageOperationUnit;
    status: UsageOperationStatus;
  }) => void;
  assistant: Assistant;
  /**
   * The immutable platform (Ciele) system-prompt layer, always composed
   * ABOVE the assistant's own answeringStyle (see lib/platform.ts).
   */
  platformPrompt: string;
  /**
   * An AI Teammate's persona layer (#768): its name, its title and its Standing
   * Role, which replace the "you are an assistant on a website" identity lines
   * a public Assistant gets. Absent on Assistant turns.
   */
  persona?: string;
  /** Canonical complete Flow for durable gate checkpoints; flow is the active step projection. */
  sourceFlow?: Flow;
  flow: Flow;
  message: string;
  history: HistoryMessage[];
  /**
   * Active Knowledge Collection anchor for this conversation, or null when the
   * turn is assistant-wide. A live retrieval signal (see the #53 audit): it
   * both scopes `searchKnowledge` upstream and is stated to the Agentic Search
   * model as retrieval context. Undefined in contexts that don't set it.
   */
  collectionId?: string | null;
  /**
   * Resolved template-variable catalog for this turn (see template.ts), shared
   * by every action that interpolates `{{…}}` tokens (Button text today).
   */
  templateContext?: TemplateContext;
  /** Null in the deterministic fallback; generative handlers require a model. */
  chatModel: LanguageModel | null;
  /**
   * The cheap/fast classifier-tier model (see CLASSIFIER_MODEL in models.ts),
   * for light generation where latency dominates quality, follow-up chips
   * render after the answer is already on screen, so every millisecond here is
   * pure perceived lag. Null or absent falls back to `chatModel`.
   */
  fastModel?: LanguageModel | null;
  searchKnowledge?: KnowledgeSearcher;
  /**
   * Reads one knowledge document whole, for the windowed `readKnowledgeSource`
   * tool. Absent leaves that tool unregistered (spec #559).
   */
  readKnowledgeDocument?: (id: string) => Promise<KnowledgeDocument | null>;
  /**
   * The Assistant's API catalogue integration, credential still sealed. Absent
   * or empty leaves the three catalogue tools unregistered (spec #559).
   */
  apiIntegration?: ApiIntegration | null;
  /**
   * What this AI Teammate was granted permission to do (#770), already
   * filtered by the host against its grant rows and its ceiling. An empty list
   * is the normal state, and it registers no action tools at all.
   */
  teammateActions?: readonly TeammateActionTool[];
  /**
   * An AI Teammate's three memory documents, already rendered and capped
   * (#771). Empty on an Assistant turn and on a Teammate whose layers are all
   * empty, which is the same thing to the prompt: nothing is injected.
   */
  memoryDocuments?: readonly string[];
  /** Third-party text for this turn (#857), fenced as untrusted by the search action. */
  untrustedContext?: readonly UntrustedEnvelope[];
  /**
   * The colleagues this Teammate may refer to (#773). Empty leaves the
   * referral tool unregistered; the model is then never told it exists.
   */
  referralCandidates?: readonly ReferralCandidate[];
  /** Persistent cross-turn session state (see session.ts). */
  session: TurnSession;
  /**
   * Whether an earlier turn in THIS conversation already asked the Visitor to
   * clarify. The anti-loop guarantee (#558): the terminal tool coerces a second
   * clarification request into a best-effort answer, because asking twice is a
   * loop and reads as refusing to try.
   */
  alreadyClarified?: boolean;
  /** Skills attached to the assistant, layered into the system prompt. */
  skills: SkillSnapshot[];
  /**
   * Long-term memories recalled for the turn's SSO subject (#664), layered
   * into the system prompt as the "Long-term memory" block. Absent when the
   * org toggle is off, the subject is anonymous, or nothing was relevant.
   */
  longTermMemory?: string[];
  /**
   * Mid-conversation long-term memory recall for the `searchMemories` tool
   * (#664). Present only under the same gate as `longTermMemory`, its
   * presence is what registers the tool.
   */
  searchMemories?: MemorySearcher;
  /**
   * What the Connector action needs from the host (#839): the Application
   * Connection row and the two writes a call may make. Absent leaves the
   * action reporting "not configured" rather than reaching for a Db it lacks.
   */
  connectorRuntime?: ConnectorRuntime;
  /**
   * Who the turn verifiably speaks for (#667/#668): the registration
   * policy, not the model, reads this to decide which tool variants
   * exist in the turn (ADR-0020).
   */
  toolSubject?: ToolSubject;
  /**
   * Reply parts already produced earlier in this same turn, the same array
   * the engine accumulates into, so a later action can ground itself in what
   * an earlier one produced (e.g. follow_up_questions reading the answer
   * search_knowledge just gave).
   */
  priorParts: ChatReplyPart[];
  emit: (event: RuntimeEvent) => void;
  signal?: AbortSignal;
  /**
   * Reports one model call's token totals for the AI usage ledger. Pre-bound
   * by the engine with the turn's resolved provider/model and the `generate`
   * stage, handlers only pass numbers. Optional so pure handlers and tests
   * that never touch the model don't need it.
   */
  recordUsage?: (usage: UsageTotals) => void;
  /**
   * Like `recordUsage`, but pre-bound with the classifier-tier provider/model
   * identity, so a handler that ran on `fastModel` meters the model that
   * actually answered. Present exactly when `fastModel` is.
   */
  recordFastUsage?: (usage: {
    inputTokens: number;
    outputTokens: number;
  }) => void;
  /**
   * True on the admin Preview surface, where provider internals (raw finish
   * reasons, error details) may be shown as diagnostics. Widget visitors
   * never see them.
   */
  previewSurface?: boolean;
  /**
   * Lazily recommends the best-matching help desk id for escalation chips
   * ("AI recommended help desk", see help-desk-recommend.ts). Cached per
   * turn; null (or absent) renders the generic desk menu.
   */
  recommendHelpDesk?: () => Promise<string | null>;
}

/**
 * What a handler returns: reply parts (already streamed via `emit`, returned
 * so the engine can persist them), deferred effects, and whether to halt the
 * remaining actions in the flow (e.g. handover).
 */
export interface ActionResult {
  parts: ChatReplyPart[];
  effects?: ActionEffect[];
  halt?: boolean;
  /**
   * How the step ended when it did not simply succeed and did not throw: most
   * failures are answered with a polite sentence and return normally. `detail`
   * is a fixed sentence or a code, never Visitor text, a body, a URL or an
   * address (`FlowRunStep.detail`).
   */
  step?: { state: "succeeded" | "failed" | "skipped" | "waiting"; detail?: string };
  /** The Path a Branch chose; the dispatch loops skip the steps of the others. */
  path?: { id: string; label: string };
  /** Handover target Assistant id, the turn continues there (one hop). */
  handoverTo?: string;
  /**
   * How a generative action ended, when it ended other than with a plain
   * answer (a clarify, a refusal, a truncation, an insufficient search). The
   * first one in a Flow becomes the turn's outcome.
   */
  ending?: TurnOutcome;
  /**
   * Template variables this action contributes to the turn's context for
   * *later* actions to interpolate (e.g. api_request JSON-path extractions,
   * `{{variableName}}`). The engine merges these into `templateContext` after
   * the action runs; extracted keys take precedence over the built-in catalog.
   */
  templatePatch?: Record<string, string>;
}

/** The Flow Action handler interface, one Adapter per action (see actions.ts). */
export type ActionHandler = (ctx: ActionContext) => Promise<ActionResult>;

/**
 * Tokens served from, and written to, the provider's prompt cache. Present
 * only when the provider reported cache activity, so a turn on a provider
 * with no cache (or a test mock) keeps the two-field shape it always had.
 * Both are already counted inside `inputTokens`; they say how much of the
 * input was cheap, not how much more there was.
 */
export interface CacheTokens {
  cacheReadTokens?: number;
  cacheWriteTokens?: number;
}

export type UsageTotals = { inputTokens: number; outputTokens: number } & CacheTokens;

/**
 * One metered model call: stage + the provider/model that actually ran (post
 * cross-provider fallback) + token totals. Collected per turn by the engine
 * and persisted post-commit by the Conversation Turn (AI usage ledger).
 */
export interface UsageEvent extends CacheTokens {
  stage: AiUsageStage;
  /** Who ran: a text provider, or `typesafe` for a Jev decision (#950). */
  provider: UsageProvider;
  modelId: string;
  /** Which credential answered (platform-funded vs BYOK etc.). */
  credentialKind: AiCredentialKind;
  inputTokens: number;
  outputTokens: number;
}

export interface RunResult {
  parts: ChatReplyPart[];
  effects: ActionEffect[];
  flowId: string | null;
  flowName: string;
  /** Model-call usage collected this turn, in call order. */
  usage: UsageEvent[];
  /**
   * The shadow pre-flight's record (#952), when one ran. The Conversation Turn
   * puts it on the stored trace; nothing in the runtime reads it, which is what
   * "routing nothing" means here.
   */
  preflight?: PreflightTraceRecord;
  /**
   * Set when a handover action ran with a target: the Conversation Turn
   * continues this same message inside the target Assistant's Publication
   * (one hop only, the continuation's own handovers are ignored).
   */
  handoverTo?: string | null;
  /**
   * How the answering action ended, when it was not a plain answer (see
   * `ActionResult.ending`). Absent means `answered`.
   */
  outcome?: TurnOutcome;
}
