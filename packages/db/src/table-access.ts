import type {
  AssistantGoal,
  ImprovementValidation,
  CookieConsentRecord,
  EvaluationDataset,
  EvaluationRun,
  GoalExpectations,
  LocalConnectorDevice,
  LocalConnectorPairing,
  LocalInferenceJob,
  ConversationNote,
  MemberNotification,
  NotificationPreferences,
  WorkMemberNotification,
  Project,
  ProjectInput,
  ProjectMember,
  ProjectMilestone,
  ProjectPatch,
  SavedView,
  Task,
  MeetingTranscript,
  ProjectFile,
  ProjectMeeting,
  TaskComment,
  TaskCommentReaction,
  TaskDependency,
  TaskInput,
  TaskLabel,
  TaskLabelLink,
  TaskPatch,
  WorkActivity,
  WorkFavorite,
  ActionApproval,
  ActionApprovalInput,
  ActionApprovalPatch,
  ReviewRequest,
  ReviewRequestInput,
  ReviewRequestPatch,
  WebhookSubscription,
  WebhookSubscriptionInput,
  WebhookSubscriptionPatch,
  FlowRun,
  FlowRunInput,
  FlowRunPatch,
  KnowledgeMemory,
  Skill,
  Teammate,
  TeammateChannel,
  TeammateChannelInput,
  TeammateChannelParticipant,
  TeammateChannelParticipantInput,
  TeammateChannelPatch,
  TeammateGovernancePatch,
  TeammateGrant,
  TeammateGrantDomain,
  TeammateInput,
  TeammatePatch,
  TeammateRosterHidden,
  TeammateRoutine,
  TeammateRoutineInput,
  TeammateRoutinePatch,
} from "@agent-hub/core";
import { shortId } from "@agent-hub/core";

/**
 * Generic typed table access: ADR-0016 stage 1.
 *
 * `Db.table(name)` is the seam the ~125 one-per-table CRUD passthroughs
 * migrate onto (stages 3–4). A table qualifies for this map only when its
 * column mapping is mechanical (camelCase field ↔ snake_case column, values
 * passed through verbatim) and its writes carry no semantics beyond
 * insert/patch/delete. Anything else, leases, counters, dedup, sealed
 * credentials, derived JSON, stays a named behavioural method on `Db`.
 *
 * Adding a table costs one `DbTableMap` entry + one `DB_TABLE_SPECS` row
 * (plus a store binding in the mock), not three hand-written methods.
 */
export interface DbTableMap {
  improvementValidations: {
    row: ImprovementValidation;
    insert: Omit<ImprovementValidation, "id" | "createdAt">;
    update: Partial<Pick<ImprovementValidation, "status" | "detail" | "results" | "completedAt">>;
  };
  exportSchedules: { row: import("@agent-hub/core").ExportSchedule; insert: import("@agent-hub/core").ExportScheduleInput; update: import("@agent-hub/core").ExportSchedulePatch };
  faqHistory: { row: import("@agent-hub/core").FaqHistoryEntry; insert: never; update: never };
  businessHours: { row: import("@agent-hub/core").BusinessHours; insert: never; update: never };
  mcpServerConnections: {
    row: import("@agent-hub/core").McpServerConnection;
    insert: never;
    update: Partial<Pick<import("@agent-hub/core").McpServerConnection, "name">>;
  };
  /** Public configuration only: signing secrets have a separate service-only store. */
  outboundWebhookSubscriptions: {
    row: import("@agent-hub/core").OutboundWebhookSubscription;
    insert: never;
    update: Partial<Pick<import("@agent-hub/core").OutboundWebhookSubscription, "name" | "url" | "eventTypes" | "paused">>;
  };
  webhookDeliveries: {
    row: import("@agent-hub/core").WebhookDelivery;
    insert: never;
    update: never;
  };
  /** Saved replies for the Inbox reply box (#1085). */
  quickTexts: {
    row: import("@agent-hub/core").QuickText;
    insert: Pick<import("@agent-hub/core").QuickText, "organizationId" | "title" | "body"> &
      Partial<Pick<import("@agent-hub/core").QuickText, "folder" | "createdBy">>;
    update: Partial<Pick<import("@agent-hub/core").QuickText, "title" | "body" | "folder">>;
  };
  /** Who staffs a Help Desk's Live operator channel (#1084). */
  helpDeskOperators: {
    row: import("@agent-hub/core").HelpDeskOperator;
    insert: Pick<import("@agent-hub/core").HelpDeskOperator, "organizationId" | "helpDeskId" | "memberId"> &
      Partial<Pick<import("@agent-hub/core").HelpDeskOperator, "capacity">>;
    update: Partial<Pick<import("@agent-hub/core").HelpDeskOperator, "capacity">>;
  };
  /** An operator's own Available/Away status (#1084). */
  operatorPresence: {
    row: import("@agent-hub/core").OperatorPresence;
    insert: Pick<import("@agent-hub/core").OperatorPresence, "organizationId" | "memberId" | "status">;
    update: Partial<Pick<import("@agent-hub/core").OperatorPresence, "status">>;
  };
  threadPreferences: {
    row: import("@agent-hub/core").ThreadPreference;
    insert: Omit<import("@agent-hub/core").ThreadPreference, "id" | "createdAt">;
    update: never;
  };
  /** A Member's links to their own chats; the database sets how far each one reaches. */
  conversationShares: {
    row: import("@agent-hub/core").ConversationShare;
    insert: Pick<import("@agent-hub/core").ConversationShare, "organizationId" | "conversationId" | "memberId">;
    /** An empty patch is "share the newer messages": any update moves the bound. */
    update: Partial<Pick<import("@agent-hub/core").ConversationShare, "updatedAt">>;
  };
  flowContinuations: {
    row: import("@agent-hub/core").FlowContinuation;
    insert: Omit<import("@agent-hub/core").FlowContinuation, "createdAt" | "updatedAt" | "stoppedAt" | "stopReason">;
    update: Partial<Pick<import("@agent-hub/core").FlowContinuation, "stoppedAt" | "stopReason">>;
  };
  evaluationDatasets: {
    row: EvaluationDataset;
    insert: Pick<EvaluationDataset, "organizationId" | "name" | "examples">;
    update: Pick<EvaluationDataset, "name" | "examples">;
  };
  evaluationRuns: {
    row: EvaluationRun;
    insert: Pick<EvaluationRun, "organizationId" | "assistantId" | "assistantName" | "assistantModel" | "datasetId" | "datasetName" | "examples" | "stage" | "candidates">;
    update: Partial<Pick<EvaluationRun, "status" | "results" | "error">>;
  };
  /**
   * Append-only consent evidence. `update` and `delete` exist on the accessor
   * because every mapped table shares the five operations, but nothing should
   * call them here, rewriting an audit log destroys the thing that makes it
   * evidence. A withdrawal is a new row, so `update` is deliberately `never`.
   */
  cookieConsentRecords: {
    row: CookieConsentRecord;
    insert: {
      consentId: string;
      revision: number;
      acceptedCategories: string[];
      rejectedCategories: string[];
      acceptType: string;
      action: string;
      consentedAt?: string | null;
      pageUrl?: string;
      userAgent?: string;
    };
    update: never;
  };
  skills: {
    row: Skill;
    insert: {
      organizationId: string;
      name: string;
      prompt: string;
      description?: string;
      starter?: string;
    };
    update: Partial<Pick<Skill, "name" | "description" | "prompt" | "starter">>;
  };
  /**
   * AI Teammates (#768). Mechanical by construction: the persona and the
   * Knowledge Scope are plain columns, and a soft delete is a patch on
   * `deletedAt`, so nothing here needs a behavioural method. The rules about
   * who may write which patch live in the operations layer, not in the seam.
   */
  teammates: {
    row: Teammate;
    insert: TeammateInput;
    update: TeammatePatch | TeammateGovernancePatch;
  };
  /**
   * Projects (#771). Mechanical: three plain columns and a flag, and archiving
   * is a patch on one of them. What is *not* here is the Project's document,
   * which lives in `memory_documents` with the other two layers, because a
   * document with history and a size cap is not a mechanical column.
   */
  projects: {
    row: Project;
    insert: ProjectInput;
    update: ProjectPatch;
  };
  /**
   * The work domain (map #1039, ticket #1061). Every table is mechanical: the
   * rules (who may write, the nesting and dependency invariants, ordering,
   * recurrence, notifications) live in the operations layer and in core, and
   * the one behavioural write, allocating a Task's number, is `nextTaskSeq`.
   */
  projectMembers: {
    row: ProjectMember;
    insert: Pick<ProjectMember, "organizationId" | "projectId" | "userId"> &
      Partial<Pick<ProjectMember, "addedBy">>;
    update: never;
  };
  projectMilestones: {
    row: ProjectMilestone;
    insert: Pick<ProjectMilestone, "organizationId" | "projectId" | "name" | "date">;
    update: Partial<Pick<ProjectMilestone, "name" | "date">>;
  };
  tasks: {
    row: Task;
    insert: TaskInput;
    update: TaskPatch;
  };
  taskDependencies: {
    row: TaskDependency;
    insert: Pick<TaskDependency, "organizationId" | "projectId" | "taskId" | "blockedById">;
    update: never;
  };
  taskLabels: {
    row: TaskLabel;
    insert: Pick<TaskLabel, "organizationId" | "name"> & Partial<Pick<TaskLabel, "color">>;
    update: Partial<Pick<TaskLabel, "name" | "color">>;
  };
  taskLabelLinks: {
    row: TaskLabelLink;
    insert: Pick<TaskLabelLink, "organizationId" | "projectId" | "taskId" | "labelId">;
    update: never;
  };
  savedViews: {
    row: SavedView;
    insert: Pick<SavedView, "organizationId" | "projectId" | "name" | "layout" | "query"> &
      Partial<Pick<SavedView, "createdBy">>;
    update: Partial<Pick<SavedView, "name" | "layout" | "query">>;
  };
  workFavorites: {
    row: WorkFavorite;
    insert: Pick<WorkFavorite, "organizationId" | "userId"> &
      Partial<Pick<WorkFavorite, "projectId" | "taskId">>;
    update: never;
  };
  projectFiles: {
    row: ProjectFile;
    insert: Pick<ProjectFile, "organizationId" | "projectId" | "name" | "storagePath" | "sizeBytes"> &
      Partial<Pick<ProjectFile, "taskId" | "contentType" | "uploadedBy">>;
    update: Partial<Pick<ProjectFile, "name">>;
  };
  /** A Meeting's transcript is a table of its own, so a list never loads it. */
  projectMeetings: {
    row: ProjectMeeting;
    insert: Pick<ProjectMeeting, "organizationId" | "projectId" | "title" | "metOn"> &
      Partial<Pick<ProjectMeeting, "attendeeIds" | "guests" | "summary" | "decisions" | "notesModel" | "createdBy">>;
    update: Partial<
      Pick<ProjectMeeting, "title" | "metOn" | "attendeeIds" | "guests" | "summary" | "decisions" | "notesModel">
    >;
  };
  meetingTranscripts: {
    row: MeetingTranscript;
    insert: Pick<MeetingTranscript, "organizationId" | "projectId" | "meetingId" | "body">;
    /** `createdAt` moves with the body: a replaced transcript starts its retention window again. */
    update: Pick<MeetingTranscript, "body" | "createdAt">;
  };
  taskComments: {
    row: TaskComment;
    insert: Pick<TaskComment, "organizationId" | "projectId" | "taskId" | "body" | "mentions"> &
      Partial<Pick<TaskComment, "authorMemberId" | "authorTeammateId">>;
    update: Partial<Pick<TaskComment, "body" | "mentions" | "editedAt" | "deletedAt">>;
  };
  /**
   * Internal Notes on a Conversation. Adding one moves neither the
   * Conversation's `updatedAt`, its retention clock, nor its message count.
   */
  conversationNotes: {
    row: ConversationNote;
    insert: Pick<ConversationNote, "organizationId" | "conversationId" | "authorMemberId" | "body" | "mentions">;
    update: Partial<Pick<ConversationNote, "body" | "mentions" | "editedAt" | "deletedAt">>;
  };
  /** The database makes a Contact and links it; a Member edits its name and fields. */
  contacts: {
    row: import("@agent-hub/core").Contact;
    insert: never;
    update: Partial<Pick<import("@agent-hub/core").Contact, "name" | "fields">>;
  };
  contactNotes: {
    row: import("@agent-hub/core").ContactNote;
    insert: Pick<import("@agent-hub/core").ContactNote, "organizationId" | "contactId" | "body"> & { authorMemberId: string };
    update: Partial<Pick<import("@agent-hub/core").ContactNote, "body" | "editedAt">>;
  };
  /**
   * Which Contact a Conversation belongs to. Keyed by the Conversation and with
   * no `id` or `createdAt`, so read it with `list`, an `orderBy` and a `limit`.
   */
  contactConversations: {
    row: import("@agent-hub/core").ContactConversation;
    insert: never;
    update: never;
  };
  emailAddresses: {
    row: import("@agent-hub/core").EmailAddress;
    insert: Pick<import("@agent-hub/core").EmailAddress, "organizationId" | "assistantId" | "localPart"> &
      Partial<Pick<import("@agent-hub/core").EmailAddress, "enabled" | "createdBy">>;
    update: Partial<Pick<import("@agent-hub/core").EmailAddress, "localPart" | "enabled">>;
  };
  /** Keyed by the Conversation's id. Written and read by the system Db alone. */
  emailThreads: {
    row: import("@agent-hub/core").EmailThread;
    insert: Omit<import("@agent-hub/core").EmailThread, "createdAt">;
    update: never;
  };
  /** Keyed by the message's id. Members read, the system Db writes. */
  emailMessages: {
    row: import("@agent-hub/core").ConversationEmail;
    insert: Pick<
      import("@agent-hub/core").ConversationEmail,
      "id" | "organizationId" | "conversationId" | "addressId" | "correspondent" | "direction" | "status"
    > &
      Partial<import("@agent-hub/core").ConversationEmail>;
    update: Partial<Pick<import("@agent-hub/core").ConversationEmail, "status" | "providerEmailId" | "rfcMessageId">>;
  };
  taskCommentReactions: {
    row: TaskCommentReaction;
    insert: Pick<TaskCommentReaction, "organizationId" | "projectId" | "commentId" | "userId" | "emoji">;
    update: never;
  };
  /** Append-only: `update` is `never`, a history is not rewritten. */
  workActivity: {
    row: WorkActivity;
    insert: Pick<WorkActivity, "organizationId" | "projectId" | "verb"> &
      Partial<Pick<WorkActivity, "taskId" | "actorMemberId" | "actorTeammateId" | "data">>;
    update: never;
  };
  memberNotifications: {
    row: MemberNotification;
    insert: (Pick<WorkMemberNotification, "organizationId" | "recipientId" | "kind" | "projectId" | "taskId"> |
      { organizationId: string; recipientId: string; kind: "conversation_assigned"; conversationId: string; projectId: null; taskId: null } |
      { organizationId: string; recipientId: string; kind: "conversation_given"; conversationId: string; projectId: null; taskId: null } |
      { organizationId: string; recipientId: string; kind: "conversation_mentioned"; conversationId: string; noteId: string; projectId: null; taskId: null } |
      { organizationId: string; recipientId: string; kind: "improvement_assigned" | "improvement_closed"; improvementId: string; projectId: null; taskId: null }) &
      Partial<Pick<MemberNotification, "commentId" | "actorMemberId" | "actorTeammateId">>;
    update: Partial<Pick<MemberNotification, "readAt" | "archivedAt" | "snoozedUntil">>;
  };
  notificationPreferences: {
    row: NotificationPreferences;
    insert: Pick<NotificationPreferences, "organizationId" | "userId"> &
      Partial<Pick<NotificationPreferences, "channels" | "emailCadence">>;
    update: Partial<Pick<NotificationPreferences, "channels" | "emailCadence">>;
  };
  /**
   * Routines (#772). The CRUD half is mechanical; what is NOT here is claiming
   * a due routine and recording its outcome, because both carry semantics the
   * generic accessor has no way to express (a compare-and-set lease, and a
   * write that must not clobber a concurrent edit to the instruction).
   */
  teammateRoutines: {
    row: TeammateRoutine;
    insert: TeammateRoutineInput;
    update: TeammateRoutinePatch;
  };
  /**
   * Teammate action grants (#770). The row *is* the grant, so the table has no
   * mutable state at all: `update` is `never`, and revoking is a delete. That
   * makes it mechanical in the strictest sense, two ids and a closed-vocabulary
   * string, which is exactly what this accessor is for.
   */
  teammateGrants: {
    row: TeammateGrant;
    insert: {
      organizationId: string;
      teammateId: string;
      domain: TeammateGrantDomain;
      grantedBy?: string | null;
    };
    update: never;
  };
  /**
   * Per-Member roster hiding (#767, story 10). Same shape as a grant row and
   * for the same reason: the row is the fact, so there is nothing to update and
   * unhiding is a delete.
   */
  teammateRosterHidden: {
    row: TeammateRosterHidden;
    insert: {
      organizationId: string;
      teammateId: string;
      userId: string;
    };
    update: never;
  };
  /**
   * Teammate channels (#778). Mechanical: a name, a bound Project and a
   * creator. What is NOT here is the transcript, because appending to it has
   * semantics the generic accessor cannot express (a strictly increasing
   * per-channel order, so two messages written in the same millisecond still
   * read back in the order they were written).
   */
  teammateChannels: {
    row: TeammateChannel;
    insert: TeammateChannelInput;
    update: TeammateChannelPatch;
  };
  /**
   * A seat in a channel: a Member or a Teammate, never both. The only mutable
   * column is a Member's own read marker, which is why `update` is that one
   * field and nothing else, adding somebody is an insert and removing them is a
   * delete.
   */
  teammateChannelParticipants: {
    row: TeammateChannelParticipant;
    insert: TeammateChannelParticipantInput;
    update: Partial<Pick<TeammateChannelParticipant, "lastReadAt">>;
  };
  localConnectorPairings: {
    row: LocalConnectorPairing;
    insert: {
      organizationId: string;
      userId: string;
      codeHash: string;
      origin: string;
      expiresAt: string;
    };
    update: Partial<Pick<LocalConnectorPairing, "usedAt">>;
  };
  localConnectorDevices: {
    row: LocalConnectorDevice;
    insert: {
      organizationId: string;
      userId: string;
      tokenHash: string;
      origin: string;
      providers?: string[];
    };
    update: Partial<
      Pick<LocalConnectorDevice, "providers" | "lastSeenAt" | "revokedAt">
    >;
  };
  localInferenceJobs: {
    row: LocalInferenceJob;
    insert: {
      deviceId: string;
      organizationId: string;
      userId: string;
      provider: string;
      modelId: string;
      invocation: Record<string, unknown>;
      expiresAt: string;
    };
    update: Partial<
      Pick<
        LocalInferenceJob,
        "status" | "result" | "error" | "claimedAt" | "completedAt"
      >
    >;
  };
  /**
   * Standing goals have mechanical list/update/delete semantics. Creation
   * stays behind `createAssistantGoal`, which enforces the per-Assistant cap;
   * its final insert still uses this accessor so row defaults cannot drift.
   */
  assistantGoals: {
    row: AssistantGoal;
    insert: {
      organizationId: string;
      assistantId: string;
      question: string;
      expectations: GoalExpectations;
    };
    update: Partial<Pick<AssistantGoal, "question" | "expectations" | "status">>;
  };
  /**
   * Human review requests (#841). Created by the runtime, closed once by the
   * decide operation or the expiry sweep; the state machine lives in core.
   */
  reviewRequests: {
    row: ReviewRequest;
    insert: ReviewRequestInput;
    update: ReviewRequestPatch;
  };
  /**
   * Actions the approval gate stopped (#958). Created by the runtime, closed
   * once by the approve operation or the expiry sweep; the verdict that
   * stopped the action lives in core, and the row carries what it takes to run
   * the action a Member approved.
   */
  actionApprovals: {
    row: ActionApproval;
    insert: ActionApprovalInput;
    update: ActionApprovalPatch;
  };
  /**
   * Awaited webhook callbacks (#842). Created by the runtime, closed once by
   * the first callback or the expiry sweep; the state machine lives in core.
   */
  webhookSubscriptions: {
    row: WebhookSubscription;
    insert: WebhookSubscriptionInput;
    update: WebhookSubscriptionPatch;
  };
  /**
   * Flow Runs (#843, then every trigger): one row per real run, written by the
   * runtime after the answer. Updated only when a paused run goes on. The table
   * keeps the name it had while only HTTP requests wrote to it.
   */
  httpFlowRuns: {
    row: FlowRun;
    insert: FlowRunInput;
    update: FlowRunPatch;
  };
  /**
   * Knowledge memories (#926). Mechanical in both directions, which is why it
   * is here and not three hand-written methods: the read is
   * `list({ sourceId, documentPath, forgottenAt: null })`, and forget and
   * restore are the same patch with the fields set and cleared. What those
   * three mean is the operations layer's to say, not the seam's.
   */
  knowledgeMemories: {
    row: KnowledgeMemory;
    insert: Pick<
      KnowledgeMemory,
      | "organizationId"
      | "collectionId"
      | "sourceId"
      | "documentPath"
      | "text"
      // OKF `generated` is required, not defaulted: a row whose provenance the
      // database invented is a provenance lie (ADR-0002's non-backfill rule).
      | "generatedBy"
      | "generatedAt"
    > &
      Partial<
        Pick<KnowledgeMemory, "conceptId" | "chunkId" | "quote" | "sourceCount">
      >;
    update: Partial<
      Pick<
        KnowledgeMemory,
        | "forgottenAt"
        | "forgetReason"
        | "forgottenBy"
        | "sourceCount"
        | "conceptId"
        | "chunkId"
        | "text"
        | "quote"
      >
    >;
  };
}

export type DbTableName = keyof DbTableMap;
export type DbTableRow<K extends DbTableName> = DbTableMap[K]["row"];
export type DbTableInsert<K extends DbTableName> = DbTableMap[K]["insert"];
export type DbTableUpdate<K extends DbTableName> = DbTableMap[K]["update"];

export interface DbTableListOptions<K extends DbTableName> {
  /** Field to order by (domain name; defaults to the table spec's order). */
  orderBy?: Extract<keyof DbTableRow<K>, string>;
  ascending?: boolean;
  limit?: number;
  offset?: number;
}

/**
 * The operations every mapped table shares. Filters and patches are
 * expressed in domain field names; `null` filter values match SQL NULL.
 * `update` rejects when the id doesn't exist; `delete` of a missing id is a
 * no-op (both adapters, pinned by the contract suite).
 */
export interface DbTableAccessor<K extends DbTableName> {
  /** Count matching rows without transferring their potentially large bodies. */
  count(filter?: Partial<DbTableRow<K>>): Promise<number>;
  list(
    filter?: Partial<DbTableRow<K>>,
    options?: DbTableListOptions<K>
  ): Promise<DbTableRow<K>[]>;
  get(id: string): Promise<DbTableRow<K> | null>;
  insert(values: DbTableInsert<K>): Promise<DbTableRow<K>>;
  update(id: string, patch: DbTableUpdate<K>): Promise<DbTableRow<K>>;
  delete(id: string): Promise<void>;
}

/** Adapter-shared, per-table facts. Both adapters read the same spec so
 * defaults and ordering can't drift. */
export interface DbTableSpec<K extends DbTableName> {
  /** Postgres table name. */
  table: string;
  /** Primary-key shape: public short id vs. uuid column (both client-generated). */
  id: "shortId" | "uuid";
  /** Values merged under `insert` input (identical across adapters). */
  defaults: Partial<DbTableRow<K>>;
  /** Default list direction; lists order by `createdAt` unless told otherwise. */
  ascending: boolean;
  /** Whether `update` stamps `updatedAt` (tables with an updated_at column). */
  touchesUpdatedAt: boolean;
  /**
   * Fields whose column was renamed, with the column's old name: a write that
   * hits a database one migration behind is retried under the old name.
   */
  renamedColumns?: Record<string, string>;
  /**
   * Fields of the newest migration that a row is still worth keeping without:
   * an insert that hits a database one migration behind is retried without them.
   */
  lateFields?: readonly string[];
}

export const DB_TABLE_SPECS: { [K in DbTableName]: DbTableSpec<K> } = {
  faqHistory: { table: "faq_history", id: "shortId", defaults: {}, ascending: false, touchesUpdatedAt: false },
  businessHours: { table: "business_hours", id: "shortId", defaults: {}, ascending: true, touchesUpdatedAt: true },
  mcpServerConnections: { table: "mcp_server_connections", id: "shortId", defaults: {}, ascending: true, touchesUpdatedAt: true },
  outboundWebhookSubscriptions: {
    table: "outbound_webhook_subscriptions", id: "shortId", defaults: {},
    ascending: false, touchesUpdatedAt: true,
  },
  webhookDeliveries: {
    table: "webhook_deliveries", id: "shortId", defaults: {},
    ascending: false, touchesUpdatedAt: false,
  },
  quickTexts: {
    table: "quick_texts", id: "shortId", defaults: { folder: null, createdBy: null },
    ascending: true, touchesUpdatedAt: true,
  },
  helpDeskOperators: {
    table: "help_desk_operators", id: "shortId", defaults: { capacity: 3 },
    ascending: true, touchesUpdatedAt: true,
  },
  operatorPresence: {
    table: "operator_presence", id: "shortId", defaults: {},
    ascending: true, touchesUpdatedAt: true,
  },
  threadPreferences: {
    table: "thread_preferences", id: "shortId", defaults: {},
    ascending: true, touchesUpdatedAt: false,
  },
  conversationShares: {
    table: "conversation_shares", id: "uuid", defaults: {},
    ascending: true, touchesUpdatedAt: true,
  },
  evaluationDatasets: {
    table: "evaluation_datasets",
    id: "shortId",
    defaults: {},
    ascending: false,
    touchesUpdatedAt: true,
  },
  evaluationRuns: {
    table: "evaluation_runs",
    id: "shortId",
    defaults: { status: "running", results: [], error: null },
    ascending: false,
    touchesUpdatedAt: true,
  },
  cookieConsentRecords: {
    table: "cookie_consent_records",
    id: "uuid",
    defaults: {
      acceptedCategories: [],
      rejectedCategories: [],
      consentedAt: null,
      pageUrl: "",
      userAgent: "",
    },
    // Newest first: the question asked of this table is always "what is the
    // latest decision", not "what was the first".
    ascending: false,
    touchesUpdatedAt: false,
  },
  skills: {
    table: "skills",
    id: "shortId",
    defaults: { description: "", starter: "" },
    ascending: true,
    touchesUpdatedAt: true,
  },
  teammates: {
    table: "teammates",
    id: "shortId",
    defaults: {
      title: "",
      roleDescription: "",
      avatarSeed: "",
      visibility: "org",
      collectionIds: [],
      sourceIds: [],
      editorIds: [],
      modelProvider: "anthropic",
      modelId: "claude-opus-4-8",
      actionCeiling: "edit",
      approvalBypass: false,
      projectId: null,
      systemKind: null,
      assistantId: null,
      starters: null,
      deletedAt: null,
    },
    ascending: true,
    touchesUpdatedAt: true,
    lateFields: ["starters"],
    // The Action Ceiling's column was capability_ceiling until 20261104150000.
    renamedColumns: { actionCeiling: "capability_ceiling" },
  },
  projects: {
    table: "projects",
    id: "shortId",
    defaults: {
      description: "",
      archived: false,
      createdBy: null,
      status: "active",
      leadId: null,
      startDate: null,
      dueDate: null,
      color: "gray",
      icon: "folder",
      visibility: "organization",
    },
    ascending: true,
    touchesUpdatedAt: true,
  },
  projectMembers: {
    table: "project_members",
    id: "shortId",
    defaults: { addedBy: null },
    ascending: true,
    touchesUpdatedAt: false,
  },
  projectMilestones: {
    table: "project_milestones",
    id: "shortId",
    defaults: {},
    ascending: true,
    touchesUpdatedAt: true,
  },
  tasks: {
    table: "tasks",
    id: "shortId",
    defaults: {
      parentId: null,
      description: "",
      status: "to_do",
      priority: "none",
      assigneeMemberId: null,
      assigneeTeammateId: null,
      startDate: null,
      dueDate: null,
      estimateMinutes: null,
      recurrence: null,
      improvementId: null,
      conversationId: null,
      meetingId: null,
      completedAt: null,
      archivedAt: null,
      createdBy: null,
    },
    ascending: true,
    touchesUpdatedAt: true,
    // 20261229140000_task_conversation.sql, 20261230130000_project_meetings.sql
    lateFields: ["conversationId", "meetingId"],
  },
  taskDependencies: {
    table: "task_dependencies",
    id: "shortId",
    defaults: {},
    ascending: true,
    touchesUpdatedAt: false,
  },
  taskLabels: {
    table: "task_labels",
    id: "shortId",
    defaults: { color: "gray" },
    ascending: true,
    touchesUpdatedAt: true,
  },
  taskLabelLinks: {
    table: "task_label_links",
    id: "shortId",
    defaults: {},
    ascending: true,
    touchesUpdatedAt: false,
  },
  savedViews: {
    table: "saved_views",
    id: "shortId",
    defaults: { createdBy: null },
    ascending: true,
    touchesUpdatedAt: true,
  },
  workFavorites: {
    table: "work_favorites",
    id: "shortId",
    defaults: { projectId: null, taskId: null },
    ascending: true,
    touchesUpdatedAt: false,
  },
  projectFiles: {
    table: "project_files",
    id: "shortId",
    defaults: { taskId: null, contentType: "application/octet-stream", uploadedBy: null },
    // Newest first: the Files view and the drawer lead with what just arrived.
    ascending: false,
    touchesUpdatedAt: true,
  },
  projectMeetings: {
    table: "project_meetings",
    id: "shortId",
    defaults: { attendeeIds: [], guests: "", summary: "", decisions: [], notesModel: null, createdBy: null },
    ascending: false,
    touchesUpdatedAt: true,
  },
  meetingTranscripts: {
    table: "meeting_transcripts",
    id: "shortId",
    defaults: {},
    ascending: false,
    touchesUpdatedAt: false,
  },
  taskComments: {
    table: "task_comments",
    id: "shortId",
    defaults: {
      authorMemberId: null,
      authorTeammateId: null,
      mentions: [],
      editedAt: null,
      deletedAt: null,
    },
    // Oldest first: a comment thread reads top to bottom.
    ascending: true,
    touchesUpdatedAt: false,
  },
  conversationNotes: {
    table: "conversation_notes",
    id: "shortId",
    defaults: { mentions: [], editedAt: null, deletedAt: null },
    // Oldest first, like a comment thread.
    ascending: true,
    touchesUpdatedAt: false,
  },
  contacts: { table: "contacts", id: "shortId", defaults: {}, ascending: false, touchesUpdatedAt: true },
  // An insert may only name the columns its grant lists.
  contactNotes: { table: "contact_notes", id: "shortId", defaults: { editedAt: null }, ascending: false, touchesUpdatedAt: false },
  contactConversations: { table: "contact_conversations", id: "shortId", defaults: {}, ascending: false, touchesUpdatedAt: false },
  emailAddresses: {
    table: "email_addresses",
    id: "shortId",
    defaults: { enabled: true, createdBy: null },
    ascending: true,
    touchesUpdatedAt: true,
  },
  emailThreads: { table: "email_threads", id: "shortId", defaults: {}, ascending: false, touchesUpdatedAt: false },
  emailMessages: {
    table: "email_messages",
    id: "shortId",
    defaults: {
      sender: null,
      providerEmailId: null,
      rfcMessageId: null,
      quotedText: null,
      automatic: false,
      attachments: [],
      authentication: null,
    },
    ascending: true,
    touchesUpdatedAt: false,
  },
  taskCommentReactions: {
    table: "task_comment_reactions",
    id: "shortId",
    defaults: {},
    ascending: true,
    touchesUpdatedAt: false,
  },
  workActivity: {
    table: "work_activity",
    id: "shortId",
    defaults: { taskId: null, actorMemberId: null, actorTeammateId: null, data: {} },
    // Newest first: an activity feed reads from what just happened.
    ascending: false,
    touchesUpdatedAt: false,
  },
  memberNotifications: {
    table: "member_notifications",
    id: "shortId",
    defaults: { commentId: null, actorMemberId: null, actorTeammateId: null, readAt: null, archivedAt: null, snoozedUntil: null },
    ascending: false,
    touchesUpdatedAt: false,
  },
  notificationPreferences: {
    table: "notification_preferences",
    id: "shortId",
    defaults: { emailAssigned: true, emailMentioned: true },
    ascending: true,
    touchesUpdatedAt: true,
  },
  exportSchedules: { table: "export_schedules", id: "shortId", defaults: { enabled: true, createdBy: null, lastSlotAt: null }, ascending: true, touchesUpdatedAt: true },
  teammateRoutines: {
    table: "teammate_routines",
    id: "shortId",
    defaults: {
      hour: 8,
      enabled: true,
      createdBy: null,
      lastRunAt: null,
      lastStatus: null,
      lastDetail: "",
    },
    ascending: true,
    touchesUpdatedAt: true,
  },
  teammateGrants: {
    table: "teammate_grants",
    id: "shortId",
    defaults: { grantedBy: null },
    // Oldest first: the grants list reads as the order an admin built it in.
    ascending: true,
    touchesUpdatedAt: false,
  },
  teammateRosterHidden: {
    table: "teammate_roster_hidden",
    id: "shortId",
    defaults: {},
    ascending: true,
    touchesUpdatedAt: false,
  },
  teammateChannels: {
    table: "teammate_channels",
    id: "shortId",
    defaults: { projectId: null, createdBy: null },
    ascending: true,
    touchesUpdatedAt: true,
  },
  teammateChannelParticipants: {
    table: "teammate_channel_participants",
    id: "shortId",
    defaults: {
      userId: null,
      teammateId: null,
      addedBy: null,
      lastReadAt: null,
    },
    // Oldest first: the roster reads as the order the channel was built in.
    ascending: true,
    touchesUpdatedAt: false,
  },
  localConnectorPairings: {
    table: "local_connector_pairings",
    id: "uuid",
    defaults: { usedAt: null },
    ascending: true,
    touchesUpdatedAt: false,
  },
  localConnectorDevices: {
    table: "local_connector_devices",
    id: "uuid",
    defaults: { providers: [], lastSeenAt: null, revokedAt: null },
    ascending: true,
    touchesUpdatedAt: false,
  },
  localInferenceJobs: {
    table: "local_inference_jobs",
    id: "uuid",
    defaults: {
      status: "pending",
      result: null,
      error: null,
      claimedAt: null,
      completedAt: null,
    },
    ascending: true,
    touchesUpdatedAt: false,
  },
  improvementValidations: {
    table: "improvement_validations", id: "shortId", defaults: {}, ascending: false, touchesUpdatedAt: false,
  },
  assistantGoals: {
    table: "assistant_goals",
    id: "shortId",
    defaults: {
      status: "active",
      lastRunAt: null,
      lastResult: null,
      lastDetail: null,
    },
    ascending: true,
    touchesUpdatedAt: false,
  },
  webhookSubscriptions: {
    table: "webhook_subscriptions",
    id: "shortId",
    defaults: {
      status: "pending",
      unsubscribeMethod: null,
      unsubscribeUrl: null,
      unsubscribeBody: null,
      unsubscribedAt: null,
      payload: null,
      receivedAt: null,
      haltMessage: "",
      simulated: false,
      resumedAt: null,
    },
    ascending: false,
    touchesUpdatedAt: true,
  },
  actionApprovals: {
    table: "action_approvals",
    id: "shortId",
    defaults: {
      status: "pending",
      teammateId: null,
      requestedBy: null,
      input: {},
      reversibility: null,
      backend: null,
      calibrated: null,
      confidence: {},
      decidedBy: null,
      decidedByName: null,
      decidedAt: null,
      executedAt: null,
    },
    ascending: false,
    touchesUpdatedAt: true,
  },
  flowContinuations: {
    table: "flow_continuations",
    id: "shortId",
    defaults: { stoppedAt: null, stopReason: null },
    ascending: false,
    touchesUpdatedAt: true,
  },
  reviewRequests: {
    table: "review_requests",
    id: "shortId",
    defaults: {
      status: "pending",
      message: "",
      summary: "",
      decision: null,
      decidedBy: null,
      decidedByName: null,
      decidedAt: null,
      haltMessage: "",
      simulated: false,
      resumedAt: null,
    },
    ascending: false,
    touchesUpdatedAt: true,
  },
  httpFlowRuns: {
    table: "http_flow_runs",
    id: "shortId",
    defaults: {
      publicationId: null,
      trigger: "http_request",
      method: null,
      status: null,
      state: "succeeded",
      steps: [],
      conversationId: null,
      ran: [],
      failedAction: null,
      failedMessage: null,
      finishedAt: null,
    },
    ascending: false,
    touchesUpdatedAt: false,
    // 20261228130000_flow_runs.sql
    lateFields: ["trigger", "state", "steps", "conversationId", "finishedAt"],
  },
  knowledgeMemories: {
    table: "knowledge_memories",
    id: "shortId",
    defaults: {
      conceptId: null,
      chunkId: null,
      quote: "",
      forgottenAt: null,
      forgetReason: null,
      forgottenBy: null,
      sourceCount: 1,
    },
    // Newest first: a Document's memories read as what it most recently said.
    ascending: false,
    touchesUpdatedAt: true,
  },
};

/** New primary key for a generic-accessor insert, per the table's id shape. */
export function newTableRowId<K extends DbTableName>(
  spec: DbTableSpec<K>
): string {
  return spec.id === "uuid" ? crypto.randomUUID() : shortId();
}

/** organizationId → organization_id. Mechanical by construction, tables
 * whose mapping isn't mechanical don't belong in `DbTableMap`. */
export function camelToSnakeKey(key: string): string {
  return key.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
}

/** organization_id → organizationId. */
export function snakeToCamelKey(key: string): string {
  return key.replace(/_([a-z0-9])/g, (_, c: string) => c.toUpperCase());
}

/** Rewrites an object's keys camelCase → snake_case, dropping `undefined`. */
export function domainToRow(
  values: Record<string, unknown>
): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(values)
      .filter(([, value]) => value !== undefined)
      .map(([key, value]) => [camelToSnakeKey(key), value])
  );
}

/** The update row for a partial patch: each listed key that is set, as its
 * column. Only the listed keys, so a caller's extra fields never reach SQL. */
export function patchRow<T extends object>(
  patch: T,
  keys: readonly (keyof T & string)[]
): Record<string, unknown> {
  return domainToRow(Object.fromEntries(keys.map((key) => [key, patch[key]])));
}

/** Rewrites an object's keys snake_case → camelCase. */
export function rowToDomain(row: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(
    Object.entries(row).map(([key, value]) => [snakeToCamelKey(key), value])
  );
}
