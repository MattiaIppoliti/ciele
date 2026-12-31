import { completeAuditOutcome, inAuditScope, withAuditScope, recordAuditOutcome } from "./audit";
import type {
  ApplicationScopeOption,
  Assistant,
  AssistantAnswer,
  Concept,
  ConceptFrontmatter,
  Conversation,
  ConversationEmail,
  ConversationSummaryResult,
  MeetingNotesResult,
  TaskSuggestionsResult,
  DecisionBooleanAnswer,
  DecisionConfidence,
  DecisionScoreAnswer,
  EmailAddress,
  EvaluationCandidate,
  EvaluationExample,
  EvaluationResult,
  EvaluationStage,
  Improvement,
  Flow,
  FlowInput,
  FlowTestResult,
  FlowTestSample,
  ImprovementPatch,
  ImprovementStatus,
  KnowledgeSearchResult,
  OperatorDraftResult,
  PriorityQuestionId,
  ProviderConnectionProvider,
  ReviewRequest,
  Role,
  SsoConnection,
  CrawlerConnectionProvider,
  TeammateActionCeiling,
  TeammateGrantDomain,
  StoredMessage,
  Task,
  UsageLimitsSnapshot,
} from "@agent-hub/core";
import {
  capabilitiesAllow,
  heldCapabilities,
  effectiveAssistantCapabilities,
  isAssistantLevelCapability,
  type AssistantRoleOverride,
  type Capability,
  type CapabilityRequirement,
  type CapabilityTier,
} from "@agent-hub/core";
import type { Db, DbTableInsert } from "@agent-hub/db";
import { observe } from "@agent-hub/diagnostics";
import type { ZodType } from "zod";
import type { MutatedEntity } from "./entities";
import { remoteExecutorFor, type DbScope } from "./remote";
import { OperationError } from "./errors";

/** One Work Activity entry as an operation records it (#1051): the table's own insert shape. */
export type WorkActivityEntry = DbTableInsert<"workActivity">;

/** One Member Notification as an operation raises it (#1048): the table's own insert shape. */
export type WorkNotificationRow = Extract<
  DbTableInsert<"memberNotifications">,
  { taskId: string } | { kind: "conversation_mentioned" } | { kind: "conversation_given" } | { improvementId: string }
>;

/**
 * The operations layer (#620): the one seam both admin surfaces stand on.
 *
 * An operation is (context, validated input) → result, declaring up front
 * the capability it requires and the entities it mutates. The web app's
 * server actions and the /api/v1 routes both execute the SAME operation;
 * what differs per surface is only how the context is resolved (session +
 * RLS-scoped Db vs API key + org-pinned Db) and what the declarations are
 * turned into (capability → requireMember vs 403; entities → revalidatePath).
 *
 * This package is framework-free on purpose: no next/*, no HTTP shapes,
 * those belong to the callers.
 */

/** Who an operation runs as, resolved by the calling surface. */
export interface OperationContext {
  surface?: "console" | "api" | "mcp" | "teammate";
  /** Cooperative cancellation before admission; started mutations must drain. */
  signal?: AbortSignal;
  organizationId: string;
  /**
   * The acting Member's user id.
   *
   * Not a way to tell a human from a machine: an API-key call carries the
   * key's **creator** (`actorUserId: key.createdBy`), so this is a member id on
   * both paths and is empty only where a surface has nobody to name. An
   * operation that must behave differently for a key needs a different signal,
   * not this one.
   */
  userId: string;
  /** Already-authorized Role, capability was checked by the caller. */
  role: Role;
  /**
   * The caller's Capabilities (ADR-0028): their Role's set, for a key the
   * intersection of the key's Role and its creator's. Absent means the
   * built-in defaults of {@link role}; see `contextAllows`.
   */
  capabilities?: readonly string[];
  /**
   * An API key's own Role's Capabilities, before intersecting with its
   * creator's. Caps what the creator's Role on one Assistant can add.
   */
  delegatedCapabilities?: readonly string[];
  /**
   * The acting Member's email and display name (#841), when the surface knows
   * them. A Human review's assignees are emails, so deciding one needs the
   * actor's; an API key has none and decides only through the admin override.
   */
  actorEmail?: string;
  actorName?: string | null;
  /**
   * The Organization API key this call arrived on, when it arrived on one
   * (#849). **Attribution only**, exactly like `userId` above: the key's Role
   * is already resolved into `role`, so branching on this field would be
   * inventing a second permission system. It exists so credits an operation
   * spends can name the key that asked, and for nothing else.
   */
  apiKeyId?: string | null;
  /**
   * Set when this run is an AI Teammate acting inside a turn (#770).
   *
   * Its presence changes who the operation runs *as*, not who asked. Capability
   * comes from the Teammate's grants and ceiling; `role` above stays the
   * invoking Member's and is no longer the gate, which is why a Viewer can ask
   * a granted Teammate to move a board item and it moves. `userId` also stays
   * the Member's, so every mutation still records the human who asked.
   */
  teammate?: TeammateActor;
  /**
   * Set when a model produces this call's content without acting under a
   * Teammate's grants: Ciele AI, which runs with the Member's own Role. It
   * changes who a knowledge write is **signed** by (`writingActor`) and
   * nothing else, so capability still comes from `role`. Without it, a fix
   * the model accepted would be recorded as reviewed by the Member.
   */
  agentAuthor?: string;
  /**
   * The surface's Db: RLS-scoped (web session) or org-pinned (API key).
   * Operations never construct a Db and never widen what it can reach.
   */
  db: Db;
  /**
   * Which Db the surface resolved, said in a form another process can rebuild:
   * the Member's RLS session or the org-pinned service role. Set by the console
   * and `/api/v1` and nowhere else, and only a context that carries it can be
   * forwarded to the Rust service (`remote.ts`); every other caller keeps
   * running the TypeScript body.
   */
  dbScope?: DbScope;
  /**
   * Host ports for side effects that need more Db surface than the pinned
   * view exposes (job enqueueing, the OKF persist pipeline, crawls). Each
   * caller wires its own implementation over its own Db, the operation is
   * the guard, the port is the effect. Absent ports no-op (or, where the
   * operation cannot succeed without one, raise a clear invalid_input) so
   * the demo/mock deployment stays correct unwired.
   */
  ports?: OperationPorts;
}

/**
 * The acting Teammate, resolved by the calling surface from its row and its
 * grant rows. A plain value rather than the `Teammate` type: the operations
 * layer needs what it may do, not its avatar seed.
 */
export interface TeammateActor {
  id: string;
  /** Shown on the transcript card and in refusals, so the model can say who. */
  name: string;
  ceiling: TeammateActionCeiling;
  /** Domains with a grant row. Absence is refusal; there is no default. */
  grants: readonly TeammateGrantDomain[];
  approvalBypass: boolean;
  /**
   * The Project it is attached to, or null (#771). Carried on the actor rather
   * than passed per call, so the Project-decision tool takes no target: the
   * model names what to write, never where.
   */
  projectId?: string | null;
}

/**
 * What the decision backend answered for one piece of triage evidence (#959).
 * Raw answers, not a verdict: which item to merge into and what priority to
 * give are derivations in `@agent-hub/core`, and keeping them there is what
 * lets the weights and the thresholds be read, tested and changed in one
 * place instead of inside a host.
 */
export interface TriageDecisionAnswers {
  dedup: {
    answers: Readonly<Record<string, DecisionBooleanAnswer>>;
    confidence: DecisionConfidence;
  };
  priority: Readonly<Record<PriorityQuestionId, DecisionScoreAnswer>>;
  /** False under the adapter; the dedup rule then demands a lexical match too. */
  calibrated: boolean;
}

export interface OperationPorts {
  /**
   * Two-factor sign-in lives in Supabase Auth, out of reach of a Member's own
   * session. Absent, the operations that need it refuse.
   */
  twoFactor?: {
    /** Which of these people use it. */
    usedBy(userIds: string[]): Promise<string[]>;
    /**
     * Takes it off a Member, signs them out everywhere and tells them.
     * "elsewhere": their account also opens another Organization, so this one
     * may not weaken it. "off": they do not use it.
     */
    reset(member: { userId: string; email: string }): Promise<"reset" | "elsewhere" | "off">;
  };
  remoteMcp?: {
    discover(input: { url: string; encryptedToken: string | null }): Promise<import("@agent-hub/core").DiscoveredMcpTool[]>;
    refresh(serverId: string): Promise<import("@agent-hub/core").DiscoveredMcpTool[]>;
  };
  /** The host owns DNS-pinned egress policy and the after-response ledger drain. */
  outboundWebhooks?: {
    validateUrl(url: string): Promise<void>;
    wakeDeliveries(): void;
  };
  enqueueImprovementReplay?(validationId: string): Promise<void>;
  /**
   * The host half of the Application Import lifecycle. A port because each of
   * these needs what an operation cannot hold: discovery reads the sealed
   * credential (hidden from the Member's RLS) and may rotate it, and the sync
   * queue and its cancellation live on the system Db's job ledger. Absent, the
   * lifecycle operations refuse rather than store an Import nothing can sync.
   */
  applicationImports?: {
    /** What this Connection can import from right now, per its provider. */
    discoverScopes(connectionId: string): Promise<ApplicationScopeOption[]>;
    enqueueSync(input: { importId: string; organizationId: string }): Promise<void>;
    cancelSync(importId: string, reason: string): Promise<void>;
  };
  /**
   * The Trash, on the host's system Db: no Member reads or writes its table,
   * because a snapshot can hold a sealed secret. The operation has checked who
   * is asking. Absent, it goes through its own Db, which the mock allows.
   */
  trash?: Pick<Db, "moveToTrash" | "listTrash" | "restoreFromTrash" | "purgeTrash">;
  /** Runs the queued `reindex_source` job now rather than at the next tick. */
  wakeReindex?(): void;
  /**
   * The approval gate's writes (#958): the decision's compare-and-set and the
   * claim and settle around running the approved action. The host runs them
   * on its system Db because the table has no member write policy, the same
   * reason `decideReviewRequest` is a port: on the Member's RLS session each
   * would match no row, and an approval would read as already decided.
   * Absent, the operation writes through its own Db, which the mock allows.
   */
  actionApprovalWrites?: Pick<
    Db,
    "decideActionApproval" | "claimActionApprovalRun" | "settleActionApprovalRun"
  >;
  /**
   * Runs an action the approval gate stopped, once a Member has approved it
   * (#958). A port because the action must run on the **org-pinned**
   * service-role Db the Teammate paths use, never on the approving Member's
   * RLS session: a Viewer approving an action a grant allows would otherwise
   * be refused by RLS, which would make a grant able only to narrow and never
   * to widen, the opposite of what #770 settled.
   */
  runApprovedTeammateAction?(input: {
    teammateId: string;
    operation: string;
    input: Record<string, unknown>;
    /** Who the action is attributed to, which is not who approved it. */
    requestedBy: string | null;
  }): Promise<unknown>;
  /** Records a remote tool approval outcome after its execution claim settles. */
  afterActionApprovalDecided?(approval: import("@agent-hub/core").ActionApproval, result?: unknown): Promise<void>;

  /**
   * One Conversation Turn asked by an API key and read back whole
   * (`assistants.ask`). A port because the turn is the runtime's, and it runs
   * on the latest Publication, the way the widget does, so "published" means
   * the same thing on every channel. Null when the Assistant has none. The
   * operation has already checked the Assistant's Organization.
   */
  askAssistant?(input: {
    assistantId: string;
    question: string;
    /** Continued only when it is this key's own; otherwise a new one starts. */
    conversationId: string | null;
  }): Promise<AssistantAnswer | null>;
  /**
   * Knowledge search with no Conversation Turn (`knowledge.search`). A port
   * because retrieval embeds the query and reranks through the runtime, which
   * this package cannot reach, and because the chunk search is not on the
   * org-pinned view. The operation has already checked the Assistant's
   * Organization; the host pins the search to its own. Absent, the operation
   * refuses rather than answering an empty list that looks like "no match".
   */
  findFaqDuplicates?(input: { collectionId: string; question: string }): Promise<import("@agent-hub/core").FaqDuplicate[]>;
  searchKnowledge?(input: {
    query: string;
    /** Null searches the whole Library. */
    assistantId: string | null;
  }): Promise<KnowledgeSearchResult[]>;
  /**
   * Writes the Operator Draft (`inbox.conversations.draft`). A port because
   * the search and the model are the runtime's. The operation has already
   * checked the Organization and that this Member holds the Conversation.
   */
  draftOperatorReply?(input: {
    conversation: Conversation;
    memberId: string;
    started: string | null;
    signal?: AbortSignal;
  }): Promise<OperatorDraftResult>;
  /**
   * Email as Conversations: present only when the deployment is set up for it.
   * Absent, nothing offers the feature and a reply to an email is refused
   * before it is saved. The writes run on the host's system Db, because no
   * Member may write the email tables.
   */
  inboundEmail?: {
    /** The mail domain every Email Address is at. */
    domain: string;
    createAddress(row: Pick<EmailAddress, "organizationId" | "assistantId" | "localPart" | "createdBy">): Promise<EmailAddress>;
    updateAddress(id: string, patch: Partial<Pick<EmailAddress, "localPart" | "enabled">>): Promise<EmailAddress>;
    /** Sends one saved operator message. The same message never leaves twice within a day. */
    send(messageId: string): Promise<ConversationEmail>;
    /** A link that works for an hour, or null once the provider dropped the file. */
    fileUrl(file: { providerEmailId: string; fileId: string }): Promise<string | null>;
  };
  /**
   * Writes the Conversation Summary (`inbox.conversations.summarise`). The
   * operation has already checked the Organization and stores the result.
   */
  summariseConversation?(input: {
    conversationId: string;
    assistantId: string;
    messages: StoredMessage[];
    memberId: string;
  }): Promise<ConversationSummaryResult>;
  /**
   * Proposes Tasks from words somebody wrote (`tasks.suggest`). The operation
   * has already checked who may read them; nothing is stored.
   */
  suggestTasks?(input: {
    source: "conversation" | "project" | "improvement" | "meeting" | "text";
    text: string;
    messages: StoredMessage[];
    conversation: { id: string; assistantId: string } | null;
    /** Set for an Improvement: the masking of the Assistants it was flagged on applies. */
    improvementId?: string;
    existing: string[];
    memberId: string;
    signal?: AbortSignal;
  }): Promise<TaskSuggestionsResult>;
  /**
   * Writes a Meeting's summary and decisions from its whole transcript
   * (`meetings.notes.write`). The operation has already checked the Project
   * and stores the result.
   */
  writeMeetingNotes?(input: {
    title: string;
    metOn: string;
    transcript: string;
    memberId: string;
  }): Promise<MeetingNotesResult>;
  /**
   * The decision backend for the Improvements board (#959). A port because
   * this package speaks core, db and zod only while the model lives in the
   * runtime; **absent means no backend**, and the routine then dedups the way
   * it did before this ticket, on titles alone.
   */
  triageDecisions?(input: {
    evidence: { title: string; question: string; answer: string };
    candidates: readonly { id: string; title: string }[];
    /**
     * The Conversation the evidence came from, so the host can mask its
     * Visitor's words under its Assistant's PII masking guardrail (#1080).
     */
    conversation: { id: string; assistantId: string | null };
  }): Promise<TriageDecisionAnswers | null>;
  /**
   * Grant a system Teammate its one domain at creation (#838). A port because
   * the grant table's RLS is admin-only (#770) while the Flow Canvas is an
   * Editor's surface: the host writes the row with its system Db, and the
   * operation stays the one place that decides *which* row. Absent, the
   * operation inserts through its own Db, which is what the mock and the
   * contract tests exercise.
   */
  grantSystemTeammate?(grant: {
    organizationId: string;
    teammateId: string;
    domain: TeammateGrantDomain;
    grantedBy: string | null;
  }): Promise<void>;
  /**
   * What happens after a Human review closes (#841): approved runs the rest of
   * the Flow, rejected or expired persists the halt message. The host owns it
   * because it is a Conversation Turn: queued on the job ledger in production,
   * run inline for a simulated Preview request so the transcript can show the
   * next message at once. Returns that message when it ran inline.
   */
  afterReviewDecided?(
    review: ReviewRequest
  ): Promise<{ messageId: string; content: unknown[] } | null>;
  /**
   * The decision write itself (#841): a compare-and-set on the pending row,
   * run by the host on its system Db because the table has no member write
   * policy (the assignee rule lives in the operation, and a member policy
   * would let PostgREST bypass it). Absent, the operation writes through its
   * own Db, which the mock allows.
   */
  decideReviewRequest?: Db["decideReviewRequest"];
  /**
   * Deletes uploaded knowledge originals from object storage once their
   * Source row is gone. A port because the bucket is the host's, and best
   * effort by contract: the operation has already deleted the row, so a
   * storage failure is logged, never raised. Absent (the mock), nothing is
   * stored to remove.
   */
  removeKnowledgeOriginals?(paths: string[]): Promise<void>;
  /** Probe a BYOK provider credential before it is persisted. */
  validateProviderApiKey?(
    provider: Exclude<ProviderConnectionProvider, "openai_compatible" | "azure_openai">,
    apiKey: string
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  /**
   * Probe a crawler token before a Crawler Connection stores it, returning the
   * account it belongs to. Absent, the token is stored unverified.
   */
  verifyCrawlerToken?(
    provider: CrawlerConnectionProvider,
    token: string
  ): Promise<{ ok: true; accountId: string } | { ok: false; error: string }>;
  /**
   * Egress check for a tenant-typed OpenAI-compatible base URL: the refusal
   * message, or null when the policy allows it. A port because the policy and
   * its DNS resolution live in the runtime, which this package cannot import.
   * Absent means refuse: an unwired host must not store an unchecked URL.
   */
  checkOpenAiCompatibleBaseUrl?(baseUrl: string): Promise<string | null>;
  /** Validate a stored SSO connection without exposing its sealed secret. */
  validateSsoConnection?(
    connection: SsoConnection
  ): Promise<{ ok: true } | { ok: false; error: string }>;
  /** Defer the OKF pipeline (extract→enrich→chunk→embed) to an Ingestion Job. */
  enqueueIngest?(job: {
    assistantId: string;
    collectionId: string;
    sourceId: string;
    rawText: string;
  }): Promise<void>;
  /** Persist one FAQ Concept through the shared OKF persist path. */
  persistFaq?(args: {
    assistantId: string;
    collectionId: string;
    question: string;
    answer: string;
    provenance: Pick<ConceptFrontmatter, "generated" | "verified" | "sources">;
    /** Disambiguates bundle paths in bulk imports (e.g. "-3"). */
    pathSuffix?: string;
  }): Promise<Concept>;
  /**
   * Re-embed one updated Concept's chunks (the operation already deleted the
   * stale ones). Wired over the surface's Db + the org's Provider Connections.
   */
  reembedConcept?(args: {
    assistantId: string;
    collectionId: string;
    conceptId: string;
    title: string;
    body: string;
  }): Promise<void>;
  /**
   * Summarise one Document's body (#931), for the Details column's card.
   *
   * A port because the operations layer holds no model client, and
   * best-effort by contract: null covers "no Provider Connection" and "the
   * call failed" alike, and the card falls back to an Excerpt either way.
   */
  summariseDocument?(args: {
    title: string;
    body: string;
  }): Promise<{ text: string; by: string } | null>;
  /**
   * Queue memory extraction for one Source's Documents that need it (#933),
   * skipping what is fresh or already queued. Returns how many it queued, so
   * the button can report a number rather than a hope.
   */
  enqueueMemoryExtractions?(args: {
    collectionId: string;
    sourceId: string;
  }): Promise<number>;
  /**
   * Every Assistant a Source answers for, including the ones the caller's own
   * Db does not show: a Member limited to some Assistants reads a shared Source
   * as if it were theirs alone, and that would hand them a write on the others'
   * knowledge. Absent, the Role on one Assistant decides nothing here
   * (`soleSourceAssistant`).
   */
  sourceAssistantIds?(sourceId: string): Promise<string[]>;
  /** Restart a website Source's crawl lifecycle. */
  restartCrawl?(sourceId: string): Promise<void>;
  /** Tell the widget cache a new latest Publication exists (#623). */
  invalidatePublication?(assistantId: string): Promise<void> | void;
  /**
   * The work domain's two system writes (#1051, #1048): the Work Activity log
   * and Member Notifications. A port because neither table has a member write
   * policy, on purpose (an activity entry a client could forge would be worth
   * nothing, and a Member cannot address a notice to somebody else), so the
   * host writes them with its system Db. The database decides the channels and
   * queues the emails. Absent, the operations
   * write through their own Db, which the mock and the contract tests allow.
   */
  workLog?: {
    recordActivity(entries: WorkActivityEntry[]): Promise<void>;
    notify(rows: WorkNotificationRow[]): Promise<void>;
  };
  /**
   * ADR-0027 rule 3's move, on the system Db (#1044): when every Task that
   * resolves an Improvement is Done, the Improvement goes to In Review. A port
   * for two reasons. Improvement writes are Editor-only, and a Member who may
   * complete a Task must still trigger the move; and "every" has to count the
   * linked Tasks in private Projects the caller cannot read. The host binds it
   * to the caller's Organization. Absent (the mock, the contract tests), the
   * operation reads and writes through its own Db.
   */
  improvementSettlement?: {
    read(improvementId: string): Promise<{ improvement: Improvement; linkedTasks: Task[] } | null>;
    setStatus(improvementId: string, status: ImprovementStatus): Promise<void>;
  };
  /**
   * The `work-files` bucket (#1068): removing the objects of deleted files,
   * Tasks and Projects. The rows go by cascade; the objects need the service
   * role. Absent (tests, a host with no object storage), nothing is removed.
   */
  workFiles?: {
    remove(paths: string[]): Promise<void>;
  };
  /**
   * The Members who hold a Capability on one Assistant of the caller's
   * Organization. A port because Assistant access rows are readable only by
   * Admins and by each Member for their own, so the host answers on its system
   * Db. Absent, `membersWhoCan` reads the operation's own Db.
   */
  membersWhoCan?(assistantId: string, capability: Capability): Promise<string[]>;
  /** Fire assignment/closure notifications after an Improvement update (#625). */
  notifyImprovementUpdate?(args: {
    before: Improvement;
    updated: Improvement;
    patch: ImprovementPatch;
    /** Who made the change: they are never told about it. */
    actorId: string | null;
    teammateId: string | null;
  }): Promise<void>;
  /**
   * Tell the other systems to stop before a Conversation with open webhook
   * gates is deleted (#842). The subscription rows cascade with the
   * Conversation, so a delete without this leaves the other system calling an
   * address that no longer resolves. A port because the calls are the
   * runtime's egress; absent, the delete proceeds without them.
   */
  unsubscribeWebhooks?(conversationId: string): Promise<void>;
  unsubscribeAssistantWebhooks?(assistantId: string): Promise<void>;
  /**
   * The organization's plan meters (#853), from whichever edition can answer.
   * A port rather than a Db read: caps are an enterprise concept and this
   * package must stay free of one. Absent (the open-source default) means the
   * deployment is unmetered, which is the honest answer rather than zeroes.
   */
  readUsageLimits?(
    organizationId: string
  ): Promise<UsageLimitsSnapshot | null>;
  /**
   * The runtime half of an Eval run (#992). `prepare` loads what every case
   * shares (Flows, Provider Connections, platform-added model prices) once and
   * answers which candidates this stage may compare; `runCase` runs one
   * synthetic case. A port because the cases need model clients.
   */
  evaluation?: {
    prepare(args: { assistant: Assistant; stage: EvaluationStage }): Promise<{
      allowedCandidates: EvaluationCandidate[];
      runCase(
        example: EvaluationExample,
        candidate: EvaluationCandidate
      ): Promise<EvaluationResult>;
    }>;
  };
  /**
   * Runs one Flow Test (`runFlowTest` in `@agent-hub/agent`). A port because it
   * needs model clients and the Connector runtime. `flows` and `flow` carry the
   * stored credentials; the result carries none.
   */
  flowTest?: (args: {
    assistant: Assistant;
    flows: Flow[];
    flow: FlowInput & { id: string | null };
    sample: FlowTestSample;
    route: boolean;
    execute: string[];
  }) => Promise<FlowTestResult>;
}

/**
 * What an Operation requires (ADR-0028): one Capability from the catalogue in
 * `@agent-hub/core`, or `member` for a Member's own things (notification
 * preferences, favorites, leaving). Checked against the caller's Capability
 * set, never against a rank.
 */
export type OperationCapability = CapabilityRequirement;

/**
 * The old ladder's rung a Capability sits at. Still what the Teammate ceiling,
 * the Developer Panel's minimum-Role badge and RLS compare, because those are
 * tiers by design; nothing else should read it.
 */
export type OperationTier = CapabilityTier;

/** The Assistant an operation acts on, if it acts on exactly one. */
export async function operationAssistantId<In>(
  ctx: OperationContext,
  op: Pick<Operation<In, unknown>, "name" | "assistant">,
  input: In
): Promise<string | null> {
  if (op.assistant) return (await op.assistant(ctx, input)) ?? null;
  const fields = (input && typeof input === "object" ? input : {}) as Record<string, unknown>;
  if (typeof fields.assistantId === "string") return fields.assistantId;
  if (op.name.startsWith("assistants.") && !op.name.startsWith("assistants.access.") && typeof fields.id === "string") {
    return fields.id;
  }
  return null;
}

/**
 * The Capabilities a run is checked against (ADR-0028): the caller's own, and
 * on an Assistant-level operation the ones their Role on that Assistant
 * gives, which may be more or less than their Organization Role's. An API
 * key's `delegatedCapabilities` (its own Role) caps the Assistant half.
 */
export async function operationCapabilities<In>(
  ctx: OperationContext,
  op: Pick<Operation<In, unknown>, "name" | "capability" | "assistant">,
  input: In
): Promise<readonly string[]> {
  const base = heldCapabilities(ctx);
  if (op.capability === "member" || !isAssistantLevelCapability(op.capability) || !ctx.userId || ctx.teammate) return base;
  const assistantId = await operationAssistantId(ctx, op, input);
  if (!assistantId) return base;
  return assistantCapabilities(ctx, assistantId);
}

/**
 * The caller's Capabilities on one Assistant. `override` is their access row
 * when the Assistant is in the Trash and has none to read any more.
 */
export async function assistantCapabilities(
  ctx: OperationContext,
  assistantId: string,
  override?: AssistantRoleOverride | null
): Promise<readonly string[]> {
  const base = heldCapabilities(ctx);
  if (!ctx.userId || ctx.teammate) return base;
  const grant = await ctx.db.getMemberAssistantGrant(ctx.organizationId, ctx.userId, assistantId);
  if (!grant) return base;
  return effectiveAssistantCapabilities({
    base,
    // The Member's own tier, not a key's capped one: an Owner's key still
    // reaches an Assistant an old Denied row names.
    isOwner: ctx.role === "owner" || grant.role === "owner",
    scope: grant.scope,
    override: override === undefined ? grant.override : override,
    ceiling: ctx.delegatedCapabilities ?? null,
  });
}

/** Whether a run may go ahead; the surfaces refuse with their own copy. */
export async function authorizeOperation<In>(
  ctx: OperationContext,
  op: Pick<Operation<In, unknown>, "name" | "capability" | "assistant">,
  input: In
): Promise<{ allowed: boolean; capabilities: readonly string[] }> {
  const capabilities = await operationCapabilities(ctx, op, input);
  return { allowed: capabilitiesAllow(capabilities, op.capability), capabilities };
}

/**
 * Whether the caller may run an operation requiring this. A context without a
 * resolved Capability set (a test, an internal path) stands for its ladder
 * Role's built-in defaults, so the absence of a set never widens anything.
 */
export function contextAllows(ctx: Pick<OperationContext, "role" | "capabilities">, required: OperationCapability): boolean {
  return capabilitiesAllow(heldCapabilities(ctx), required);
}

// Its own module so `remote.ts` can throw one without importing this file.
export { OperationError } from "./errors";

/**
 * What a run does to the Organization, declared by the operation itself so no
 * caller has to guess it from the name.
 *
 * - `read`: changes nothing. Its `entities` is always `[]`.
 * - `write`: changes the Organization's own work in a way a Member can see and
 *   put back (an edit, a new row, a reorder, a toggle).
 * - `consequential`: removes or withdraws something, lifts a protection,
 *   changes who may see or do what, reaches Visitors, or spends real money.
 *   An agent acting for a Member (Ciele AI) stops on the approval card before
 *   every one, and a Teammate's curated catalogue offers none.
 */
export type OperationEffect = "read" | "write" | "consequential";

/**
 * Whether an agent acting for a Member (Ciele AI) may run the operation at all,
 * declared by the operation itself. The Member's Role still decides what is
 * reachable; `withheld` is for what a Role cannot express, and carries why.
 *
 * Required, so a new operation cannot reach an agent because nobody thought of
 * one. Withhold it when it decides a gate an agent was stopped on, takes a
 * credential (the transcript would keep it), speaks as a person, shows a model
 * personal data, or means something only on the screen that calls it. A
 * credential that is only optional input does not need it: the catalogue
 * refuses the call that fills one.
 */
export type OperationAgentAccess = "offered" | { withheld: string };

export interface Operation<In, Out> {
  /** Stable catalogue name, e.g. "assistants.create". */
  name: string;
  capability: OperationCapability;
  effect: OperationEffect;
  agents: OperationAgentAccess;
  /** Parsed by the calling surface before `run`, run() may assume validity. */
  input: ZodType<In>;
  /** What a successful run mutated; [] for reads. */
  entities(input: In, result: Out): MutatedEntity[];
  /**
   * The one Assistant this run acts on, when its input names it by another
   * entity (a Flow, a Conversation). An input field `assistantId`, and `id`
   * on `assistants.*`, are read without one. A Member's Role on that
   * Assistant then decides its Assistant-level Capabilities (ADR-0028).
   */
  assistant?(ctx: OperationContext, input: In): Promise<string | null> | string | null;
  run(ctx: OperationContext, input: In): Promise<Out>;
}

/**
 * Observe every caller through the same interface; callers still authorize.
 * An operation routed to the Rust service runs there instead (`remote.ts`).
 */
export function defineOperation<In, Out>(
  op: Operation<In, Out>
): Operation<In, Out> {
  return {
    ...op,
    run: (ctx, input) => observe({
      name: "operation",
      context: { operation: op.name, organizationId: ctx.organizationId },
    }, async () => {
      const execute = (): Promise<Out> => {
        const remote = remoteExecutorFor(op.name, ctx);
        if (!remote || !ctx.dbScope) return Promise.resolve(op.run(ctx, input));
        return remote({
          operation: op.name,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          role: ctx.role,
          capabilities: heldCapabilities(ctx),
          dbScope: ctx.dbScope,
          actorEmail: ctx.actorEmail,
          input,
          signal: ctx.signal,
        }) as Promise<Out>;
      };
      if (op.effect === "read" || inAuditScope()) return execute();
      const effect = op.effect;
      return withAuditScope(async () => {
        let result: Out;
        try { result = await execute(); }
        catch (error) {
          await recordAuditOutcome(ctx, { operation: op.name, effect, entities: [], outcome: error instanceof OperationError ? error.code : "internal_error" });
          throw error;
        }
        let entities: MutatedEntity[] = [];
        try { entities = op.entities(input, result); } catch { /* The operation succeeded even if a presentation declaration is unavailable. */ }
        try { await completeAuditOutcome(ctx, { operation: op.name, effect, entities, outcome: "ok" }); }
        catch (error) {
          await recordAuditOutcome(ctx, { operation: op.name, effect, entities: [], outcome: error instanceof OperationError ? error.code : "internal_error" });
          throw error;
        }
        return result;
      });
    }),
  };
}
