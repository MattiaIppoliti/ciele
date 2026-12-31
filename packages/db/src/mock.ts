import {
  CONTACTS_PAGE_SIZE,
  type MockContactIdentity,
  decodeContactCursor,
  deleteExpiredMockContacts,
  dropMockContact,
  encodeContactCursor,
  identifyMockContact,
  linkMockSsoConversation,
  listMockContacts,
  mergeMockContacts,
  mockContactSummary,
  mockErasureConversations,
  mockErasurePreview,
  touchMockContactLink,
} from "./contacts";
import { createHash } from "node:crypto";
import { exportScheduleDue, exportScheduleSlot, exportScheduleWindow, type ExportSchedule } from "@agent-hub/core";
import { branchCalendarIds, flowRunFailure, toOrganizationBrand } from "@agent-hub/core";
import { AUDIT_SYSTEM_ACTOR, trustTier, sourceUsage, documentReview, documentEditFrontmatter } from "@agent-hub/core";
import type { ImprovementValidation, MemberGrant, MemberNotification, NotificationTarget, OrgRole } from "@agent-hub/core";
import { inviteExpiry, inviteRefusal, isInviteExpired, memberDisplayName, notificationEventOf, notificationWants } from "@agent-hub/core";
import {
  BUILTIN_ROLE_KEYS,
  builtinOrgRole,
  capabilitiesForLadderRole,
  compareOrgRoles,
  isCapability,
  isOwnerOnlyCapability,
  orderCapabilities,
  roleLabel,
  roleTierFor,
} from "@agent-hub/core";
import { PRESENCE_LEASE_MS, PRESENCE_WRITING_MS, type PresenceWriting } from "@agent-hub/core";
import { requireValidationTargets } from "./improvement-validation";
import { capPerSource, lexicalScore, lexicalTokens } from "./hybrid-search";
import {
  compareInboxConversation,
  decodeInboxCursor,
  encodeInboxCursor,
  inboxConversationMatches,
  inboxPageSize,
  isAfterInboxCursor,
} from "./inbox";
import {
  clampPageLimit,
  decodeMemorySubjectCursor,
  finalizeImprovementPage,
  finalizePage,
  improvementFilters,
  normalizeImprovementPageInput,
} from "./improvement-pagination";
import type { AssistantAvailabilityCheck, AssistantAvailabilityFact } from "@agent-hub/core";
import type {
  MessageReaction,
  AiUsageInput,
  Alert,
  AnswerVerdictInput,
  ApiIntegration,
  ApplicationConnection,
  ApplicationImport,
  ApplicationSource,
  ApplicationSyncRun,
  Assistant,
  AssistantAccessEntry,
  AssistantAccessRole,
  AssistantGoal,
  AssistantInput,
  AssistantPatch,
  BackgroundJob,
  ChannelMessage,
  CompostDigest,
  Concept,
  ConceptFrontmatter,
  Conversation,
  CookieConsentRecord,
  CrawlFinalizeClaim,
  DashboardFacts,
  DefaultFlowSpec,
  DueCompostAssistant,
  ExportJob,
  Flow,
  FlowInput,
  FlowPatch,
  FlowTrust,
  FlowTrustEvent,
  FeedbackReactionId,
  HelpDesk,
  Improvement,
  ImprovementAssociation,
  ImprovementListItem,
  ImprovementMessageLink,
  ImprovementProposal,
  ImprovementStatus,
  InboxConversation,
  InboxFacets,
  Invite,
  KnowledgeCollection,
  KnowledgeSearchResult,
  LocalConnectorDevice,
  LocalConnectorPairing,
  LocalInferenceJob,
  Member,
  Memory,
  MemoryDocument,
  MemoryDocumentEntry,
  MemoryDocumentOwner,
  MemorySearchResult,
  MemorySubjectSummary,
  ObjectAccessEvent,
  OrgApiKey,
  OrgApiKeyInput,
  OrgBudget,
  Organization,
  PlatformEvalModel,
  Profile,
  ProfilePatch,
  Project,
  ProviderConnection,
  Publication,
  RetentionSweepEvent,
  KnowledgeMemory,
  KnowledgeMemoryExtraction,
  ActionApproval,
  ReviewRequest,
  FlowRun,
  WebhookSubscription,
  RuntimeEventInput,
  Skill,
  Source,
  SsoConnection,
  CrawlerConnection,
  StoredMessage,
  SupportChannel,
  Teammate,
  TeammateChannel,
  TeammateChannelParticipant,
  TeammateGrant,
  TeammateRosterHidden,
  TeammateRoutine,
  Task,
  ConversationNote,
  ConversationShare,
  TaskComment,
  TicketingIntegration,
  EscalationTicket,
  ResponseTarget,
  EmailAddress,
  TrustSignal,
  UsageDailyRow,
  UsageEventInput,
  UsageEventRow,
  UsageMeterRow,
  UsageSpenderRow,
  VerifiableAnswer,
} from "@agent-hub/core";
import {
  AI_OPERATOR,
  MAX_CONVERSATION_LABELS,
  NO_TRIAGE,
  settleConversationTriage,
  isFlowEvent,
  type FlowEvent,
  MAX_WAIT_TIMEOUT_MINUTES,
  ASSISTANT_GOAL_CAP,
  crawlMeterCredentialKind,
  buildPublicationConfig,
  IMPROVEMENT_STATUS_VALUES,
  computeInsightsOverview,
  DEFAULT_AI_DISCLAIMER,
  DEFAULT_FLOWS,
  DEFAULT_WELCOME_MESSAGE,
  defaultChannelAvailability,
  defaultChannelConversationData,
  estimateCostEur,
  FLOW_TRUST_EVENT_RETENTION,
  GOAL_RUN_RETENTION,
  isProactiveMessage,
  latencyBucketOf,
  MEMORIES_PER_SUBJECT_CAP,
  monotonicNow,
  nextCrawlDue,
  okfActor,
  parseMentionTokens,
  sharedReplyParts,
  capMemoryDocument,
  compareOrgKnowledgeSources,
  compareSourceDocuments,
  DOCUMENT_CHUNKS_PAGE_SIZE,
  shortId,
  isOutboundWebhookEvent,
  effectiveOperatorState,
  effectiveOperatorStatus,
  canOperateConversations,
  SOURCE_DOCUMENTS_PAGE_SIZE,
  sortFlows,
  usageResourceOf,
} from "@agent-hub/core";

import {
  DB_TABLE_SPECS,
  newTableRowId,
  type DbTableAccessor,
  type DbTableName,
  type DbTableRow,
} from "./table-access";

import type { Db } from "./types";
import { resolveApplicationConnectionOwner } from "./application-connections";
import { MemoryDocumentConflictError } from "./memory-conflict";
import { restoreMockTrash, snapshotForTrash, type MockTrashItem } from "./mock-trash";
import { TRASH_GONE, TRASH_HELD, TrashRefusal } from "./trash";
import { HISTORY_DAYS } from "./public-demo-history";
import { isPublicDemoStore, seedPublicDemo } from "./public-demo-seed";

/** Link row: an improvement associated with an assistant message. */
interface ImprovementMessageRow {
  id: string;
  improvementId: string;
  messageId: string;
  createdAt: string;
}

export const DEMO_ORG: Organization = {
  id: "demo-org",
  name: isPublicDemoStore() ? "Acme" : "Acme Corp (demo)",
  logoUrl: null,
  createdAt: isPublicDemoStore() ? new Date(Date.now() - (HISTORY_DAYS + 5) * 86_400_000).toISOString() : "2026-01-01T00:00:00.000Z",
};

export const DEMO_MEMBER: Member = {
  userId: "demo-user",
  role: "owner",
  ...(isPublicDemoStore()
    ? { email: "alex.reed@acme.example", username: "alex.reed", firstName: "Alex", lastName: "Reed" }
    : { email: "demo@ciele.local", username: "demo", firstName: null, lastName: null }),
  avatarUrl: null,
  createdAt: "2026-01-01T00:00:00.000Z",
};

/** A handful of extra teammates so pickers (e.g. Improvement assignee) look real. */
const DEMO_TEAMMATES = [
  { userId: "u-marco", email: "marco.ashford@example.com", role: "admin", username: "marco.ashford", firstName: null, lastName: null, avatarUrl: null, createdAt: "2026-01-02T00:00:00.000Z" },
  { userId: "u-martina", email: "martina.bergman@example.com", role: "editor", username: "martina.bergman", firstName: null, lastName: null, avatarUrl: null, createdAt: "2026-01-03T00:00:00.000Z" },
  { userId: "u-valeria", email: "valeria.ashby@example.com", role: "editor", username: "valeria.ashby", firstName: null, lastName: null, avatarUrl: null, createdAt: "2026-01-04T00:00:00.000Z" },
  { userId: "u-marianna", email: "marianna.norris@example.com", role: "viewer", username: "marianna.norris", firstName: null, lastName: null, avatarUrl: null, createdAt: "2026-01-05T00:00:00.000Z" },
  { userId: "u-andrea", email: "andrea.bell@example.com", role: "editor", username: "andrea.bell", firstName: null, lastName: null, avatarUrl: null, createdAt: "2026-01-06T00:00:00.000Z" },
].map((row) => {
  if (!isPublicDemoStore()) return row;
  // Acme's people have an address at Acme and a name, as real Members do.
  const [first, last] = row.username.split(".").map((part) => part[0]!.toUpperCase() + part.slice(1));
  return { ...row, email: `${row.username}@acme.example`, firstName: first!, lastName: last! };
}) as Member[];

interface MockPresence {
  organizationId: string;
  memberId: string;
  seenAt: number;
  writing: PresenceWriting | null;
  writingAt: number;
}

export interface MockStore {
  organization: Organization;
  profiles: Map<string, Profile>;
  availabilityChecks: Map<string, AssistantAvailabilityCheck>;
  assistants: Map<string, Assistant>;
  /** What was deleted and can come back, by its own id. */
  trash: Map<string, MockTrashItem>;
  flows: Map<string, Flow>;
  helpDesks: Map<string, HelpDesk>;
  escalationTickets: Map<string, EscalationTicket>;
  responseTargets: Map<string, ResponseTarget>;
  supportChannels: Map<string, SupportChannel>;
  members: Map<string, Member>;
  /** Roles (#1164), seeded with the six built-ins as `role-<key>`. */
  orgRoles: Map<string, OrgRole>;
  invites: Map<string, Invite>;
  /** Org API keys (#618); the mock keeps the hash alongside for later verify. */
  apiKeys: Map<string, OrgApiKey & { secretHash: string }>;
  connections: Map<string, ProviderConnection>;
  /** organizationId -> the connection chosen to embed its knowledge (#437). */
  embeddingConnections: Map<string, string>;
  /** Widget SSO connections, keyed by organizationId (one per org). */
  ssoConnections: Map<string, SsoConnection>;
  /** Sealed client secrets, kept apart the way the column is in Postgres. */
  ssoSecrets: Map<string, string | null>;
  /** Keyed `${organizationId}:${provider}`. */
  crawlerConnections: Map<string, CrawlerConnection>;
  /** assistantId → its one API integration (spec #559). */
  apiIntegrations: Map<string, ApiIntegration>;
  teammates: Map<string, Teammate>;
  teammateGrants: Map<string, TeammateGrant>;
  teammateRosterHidden: Map<string, TeammateRosterHidden>;
  threadPreferences: Map<string, import("@agent-hub/core").ThreadPreference>;
  conversationShares: Map<string, ConversationShare>;
  exportSchedules: Map<string, ExportSchedule>;
  teammateRoutines: Map<string, TeammateRoutine>;
  teammateChannels: Map<string, TeammateChannel>;
  teammateChannelParticipants: Map<string, TeammateChannelParticipant>;
  /** Channel transcripts (#778); ordered by a per-channel monotonic createdAt. */
  channelMessages: Map<string, ChannelMessage>;
  messageReactions: Map<string, MessageReaction>;
  projects: Map<string, Project>;
  /** The work domain (#1061); one map per mapped table, cascades in MOCK_CASCADES. */
  projectMembers: Map<string, import("@agent-hub/core").ProjectMember>;
  projectMilestones: Map<string, import("@agent-hub/core").ProjectMilestone>;
  tasks: Map<string, import("@agent-hub/core").Task>;
  taskDependencies: Map<string, import("@agent-hub/core").TaskDependency>;
  taskLabels: Map<string, import("@agent-hub/core").TaskLabel>;
  helpDeskOperators: Map<string, import("@agent-hub/core").HelpDeskOperator>;
  /** The furthest notice each response clock raised (`warned_at`, `missed_notified_at`). */
  responseTargetNotices: Map<string, "warned" | "missed">;
  assistantAccess: Map<
    string,
    { assistantId: string; userId: string; role: AssistantAccessRole; roleId?: string | null; grantedAt: string; grantedBy: string | null }
  >;
  auditEntries: Map<string, import("@agent-hub/core").AuditLogEntry>;
  faqHistory: Map<string, import("@agent-hub/core").FaqHistoryEntry>;
  businessHours: Map<string, import("@agent-hub/core").BusinessHours>;
  mcpServerConnections: Map<string, import("@agent-hub/core").McpServerConnection>;
  mcpServerTokens: Map<string, string>;
  outboundWebhookSubscriptions: Map<string, import("@agent-hub/core").OutboundWebhookSubscription>;
  outboundWebhookSecrets: Map<string, string>;
  webhookDeliveries: Map<string, import("@agent-hub/core").WebhookDelivery>;
  quickTexts: Map<string, import("@agent-hub/core").QuickText>;
  operatorPresence: Map<string, import("@agent-hub/core").OperatorPresence>;
  /** Presence beats by kind, target and Member. */
  memberPresence: Map<string, MockPresence>;
  taskLabelLinks: Map<string, import("@agent-hub/core").TaskLabelLink>;
  savedViews: Map<string, import("@agent-hub/core").SavedView>;
  workFavorites: Map<string, import("@agent-hub/core").WorkFavorite>;
  projectFiles: Map<string, import("@agent-hub/core").ProjectFile>;
  projectMeetings: Map<string, import("@agent-hub/core").ProjectMeeting>;
  meetingTranscripts: Map<string, import("@agent-hub/core").MeetingTranscript>;
  taskComments: Map<string, import("@agent-hub/core").TaskComment>;
  taskCommentReactions: Map<string, import("@agent-hub/core").TaskCommentReaction>;
  workActivity: Map<string, import("@agent-hub/core").WorkActivity>;
  memberNotifications: Map<string, import("@agent-hub/core").MemberNotification>;
  conversationNotes: Map<string, import("@agent-hub/core").ConversationNote>;
  contacts: Map<string, import("@agent-hub/core").Contact>;
  contactNotes: Map<string, import("@agent-hub/core").ContactNote>;
  emailAddresses: Map<string, EmailAddress>;
  emailThreads: Map<string, import("@agent-hub/core").EmailThread>;
  emailMessages: Map<string, import("@agent-hub/core").ConversationEmail>;
  /** By conversation id. */
  contactConversations: Map<string, import("@agent-hub/core").ContactConversation>;
  contactIdentities: Map<string, MockContactIdentity>;
  notificationPreferences: Map<string, import("@agent-hub/core").NotificationPreferences>;
  /** projectId -> the next Task number, the mock's `task_counters`. */
  taskCounters: Map<string, number>;
  improvementValidations: Map<string, ImprovementValidation>;
  memoryDocuments: Map<string, MemoryDocument>;
  memoryDocumentEntries: Map<string, MemoryDocumentEntry>;
  conversations: Map<string, Conversation>;
  conversationTurns: Map<
    string,
    {
      status: "running" | "completed" | "failed";
      leaseToken: string;
      lockedBy: string;
      lockedAt: string;
      assistantMessageId: string | null;
      error: string;
      updatedAt: string;
    }
  >;
  messages: Map<string, StoredMessage>;
  turnEffects: Map<
    string,
    {
      id: string;
      organizationId: string;
      conversationId: string;
      messageId: string;
      payload: unknown;
      status: "pending" | "running" | "succeeded" | "failed";
      attempts: number;
      nextRunAt: string;
      leaseToken: string | null;
      lockedAt: string | null;
      error: string;
      updatedAt: string;
    }
  >;
  improvements: Map<string, Improvement>;
  improvementMessages: Map<string, ImprovementMessageRow>;
  improvementProposals: Map<string, ImprovementProposal>;
  alerts: Map<string, Alert>;
  /** AI usage ledger rows, appended per model call (createdAt stamped on record). */
  aiUsage: (AiUsageInput & { createdAt: string })[];
  /** usage_daily rollup rows, keyed `${org}|${day}|${kind}|${credentialKind}`. */
  usageDaily: Map<string, UsageDailyAggregate>;
  /** Mirrors public.usage_rollup_state: the last UTC day a rollup run closed. */
  usageRollupClosedThrough: string | null;
  /** usage_spender_daily rollup rows (#850), keyed by org + day + the tuple. */
  usageSpenderDaily: Map<string, UsageSpenderAggregate>;
  /** Non-model operations (#854), appended per call; counted, never priced. */
  usageEvents: (UsageEventInput & { occurredAt: string })[];
  /** Runtime telemetry events (ADR-0011), appended per runtime boundary. */
  runtimeEvents: (RuntimeEventInput & { createdAt: string })[];
  /** Sensitive-object access ledger (#801, CYB-05). Append-only, like the table. */
  objectAccessEvents: ObjectAccessEvent[];
  /** Retention-sweep deletion audit (#801, CYB-12). Append-only, like the table. */
  retentionSweepEvents: RetentionSweepEvent[];
  /** organizationId → daily token budget. */
  orgBudgets: Map<string, OrgBudget>;
  orgBudgetReservations: Map<
    string,
    {
      organizationId: string;
      reservedTokens: number;
      reservedEur: number;
      reservationDay: string;
      expiresAt: string;
    }
  >;
  /** organizationId -> serialized conservative euro spend for one UTC day. */
  orgBudgetSpentEur: Map<string, { day: string; eur: number }>;
  /** leaseId -> the scopes one admitted turn counts against, and until when. */
  turnConcurrencyLeases: Map<string, { scopeKeys: string[]; expiresAt: string }>;
  goals: Map<string, AssistantGoal>;
  evaluationDatasets: Map<string, import("@agent-hub/core").EvaluationDataset>;
  evaluationRuns: Map<string, import("@agent-hub/core").EvaluationRun>;
  actionApprovals: Map<string, ActionApproval>;
  gateAdmissionClosed: Set<string>;
  flowContinuations: Map<string, import("@agent-hub/core").FlowContinuation>;
  /** When each approval's run was claimed; the mock's `run_claimed_at`. */
  actionApprovalRunClaims: Map<string, string>;
  reviewRequests: Map<string, ReviewRequest>;
  knowledgeMemories: Map<string, KnowledgeMemory>;
  /** Keyed `<sourceId>::<documentPath>`, the pair that survives a re-crawl. */
  memoryExtractions: Map<string, KnowledgeMemoryExtraction>;
  webhookSubscriptions: Map<string, WebhookSubscription>;
  httpFlowRuns: Map<string, FlowRun>;
  /** messageId → verdict row (one per message). */
  answerVerdicts: Map<string, AnswerVerdictInput & { createdAt: string }>;
  /** messageId → verifier claim stamp (lease before grading). */
  answerVerifierClaims: Map<string, string>;
  /** `${assistantId}:${flowId}` → materialized trust row. */
  flowTrust: Map<string, FlowTrust>;
  /** Append-only tier-transition history (demotion history). */
  flowTrustEvents: FlowTrustEvent[];
  compostRuns: {
    assistantId: string;
    organizationId: string;
    windowStart: string;
    windowEnd: string;
    proposals: number;
    clean: boolean;
    createdAt: string;
  }[];
  /** Org ids that opted out of the compost loop. */
  compostOptOut: Set<string>;
  personalAiSubscriptionsAllowed: Set<string>;
  /** assistantId → compost claim stamp (lease at window start). */
  compostClaims: Map<string, string>;
  goalRuns: {
    goalId: string;
    organizationId: string;
    ranAt: string;
    pass: boolean;
    detail: string;
    durationMs: number;
  }[];
  backgroundJobs: Map<string, BackgroundJob>;
  apiIdempotency: Map<string, {
    requestHash: string;
    status: "running" | "completed";
    leaseToken: string | null;
    lockedAt: string;
    expiresAt: string;
    responseStatus: number | null;
    responseBody: string | null;
    contentType: string | null;
  }>;
  sourceIngestPayloads: Map<
    string,
    {
      version: number;
      rawText: string;
      drafts: Array<{ path: string; frontmatter: ConceptFrontmatter; body: string }> | null;
      generationId: string | null;
      expectedActiveGenerationId: string | null;
      cursor: number;
    }
  >;
  exportJobs: Map<string, ExportJob>;
  crawlFinalizeClaims: Map<string, Pick<CrawlFinalizeClaim, "workerId" | "now">>;
  crawlFinalizeAttemptedAt: Map<string, string>;
  collections: Map<string, KnowledgeCollection>;
  sources: Map<string, Source>;
  applicationConnections: Map<string, ApplicationConnection>;
  applicationOAuthNonces: Map<
    string,
    { organizationId: string; memberId: string; expiresAt: string; consumedAt: string | null }
  >;
  applicationImports: Map<string, ApplicationImport>;
  applicationSources: Map<string, ApplicationSource>;
  applicationSyncRuns: Map<string, ApplicationSyncRun>;
  concepts: Map<string, Concept>;
  /** `${assistantId}:${sourceId}` → assistant↔source link (PRD #726). */
  assistantSources: Map<
    string,
    {
      assistantId: string;
      sourceId: string;
      directAccess: boolean;
      createdAt: string;
    }
  >;
  chunks: Map<
    string,
    {
      id: string;
      conceptId: string;
      collectionId: string;
      /** Retrieval scope: the assistant↔source link table alone (#733). */
      sourceId?: string | null;
      content: string;
      /** Kept only so the re-embed backfill can see missing embeddings. */
      embedding: number[] | null;
      /** Zero-based index in the Document body (#929); absent on legacy rows. */
      position?: number;
      /** Which model produced `embedding` (#801, CYB-14); the demo store is
       * lexical-only, so it is carried, never compared. */
      embeddingSpace?: string | null;
    }
  >;
  publications: Map<string, Publication>;
  skills: Map<string, Skill>;
  /** assistantId → ordered attached skill ids. */
  assistantSkills: Map<string, string[]>;
  /** Long-term memories (#664), keyed by memory id. */
  memories: Map<string, Memory>;
  /** `${organizationId}:${subjectId}` → latest complete memory erasure. */
  memoryErasedAt: Map<string, string>;
  /** Org ids whose long-term memory toggle is on (off by default). */
  memoryEnabled: Set<string>;
  localConnectorPairings: Map<string, LocalConnectorPairing>;
  localConnectorDevices: Map<string, LocalConnectorDevice>;
  localInferenceJobs: Map<string, LocalInferenceJob>;
  cookieConsentRecords: Map<string, CookieConsentRecord>;
  /** Single-row platform settings (the platform-wide system prompt). */
  platformSettings: {
    systemPrompt: string;
    updatedBy: string | null;
    updatedAt: string;
  };
  platformEvalModels: Map<string, PlatformEvalModel>;
}

function seedAssistant(
  store: MockStore,
  a: Omit<
    Assistant,
    | "createdAt"
    | "updatedAt"
    | "organizationId"
    | "modelProvider"
    | "modelId"
    | "style"
    | "allowedDomains"
    | "helpDeskSettings"
    | "quickReplies"
    | "answeringStyle"
    | "simplifiedThinking"
    | "aiDisclaimer"
    | "tools"
    | "requireSignIn"
  > &
    Partial<
      Pick<
        Assistant,
        | "createdAt"
        | "updatedAt"
        | "modelProvider"
        | "modelId"
        | "style"
        | "allowedDomains"
        | "helpDeskSettings"
        | "quickReplies"
        | "answeringStyle"
        | "simplifiedThinking"
        | "aiDisclaimer"
        | "tools"
        | "requireSignIn"
      >
    >,
  flows?: Array<
    DefaultFlowSpec &
      Partial<
        Pick<Flow, "trigger" | "conditionLogic" | "conditions" | "actionSettings">
      >
  >
) {
  const now = new Date().toISOString();
  store.assistants.set(a.id, {
    organizationId: DEMO_ORG.id,
    modelProvider: "google",
    modelId: "gemini-3.5-flash",
    style: {},
    allowedDomains: [],
    helpDeskSettings: {},
    quickReplies: [],
    answeringStyle: "",
    simplifiedThinking: false,
    aiDisclaimer: DEFAULT_AI_DISCLAIMER,
    tools: {},
    requireSignIn: false,
    createdAt: now,
    updatedAt: now,
    ...a,
  });
  const specs = flows ?? DEFAULT_FLOWS;
  specs.forEach((f, i) => {
    const id = shortId();
    store.flows.set(id, {
      id,
      assistantId: a.id,
      position: i,
      trigger: "message",
      triggerSettings: {},
      conditionLogic: "any",
      conditions: [],
      actionSettings: {},
      ...f,
    });
  });
}

/** Demo escalation destinations mirroring a cross-sector support landscape. */
const HELP_DESK_SEEDS: Array<Pick<HelpDesk, "name" | "description">> = [
  {
    name: "Sales Support",
    description:
      "Sales Support helps prospects and customers with product fit, pricing questions, procurement steps, demo requests, and handoffs to account teams for deeper commercial conversations.",
  },
  {
    name: "Central Support",
    description: "Main support desk for general inquiries and triage.",
  },
  {
    name: "IT Support",
    description:
      "The IT Support Helpdesk assists employees and customers with access issues, software troubleshooting, network support, and guidance on using internal digital tools efficiently.",
  },
  {
    name: "Knowledge Support",
    description:
      "Knowledge Support helps users find documentation, navigate resources, understand official materials, and route unclear content questions to the right owner.",
  },
  {
    name: "Customer Operations",
    description:
      "Supports customers with administrative procedures such as records, account updates, billing questions, and subscription changes.",
  },
  {
    name: "People Support",
    description:
      "People Support helps employees with workplace questions, wellbeing resources, policy guidance, and confidential routes to the right internal team.",
  },
];

/** The store shape with every field at its zero value (demo rows are seeded on
 * top by `createStore`). Kept separate so `getStore`'s HMR backfill can read the
 * full field list off the declaration instead of a hand-kept list. */
function emptyStore(): MockStore {
  return {
    organization: { ...DEMO_ORG },
    profiles: new Map(
      [DEMO_MEMBER, ...DEMO_TEAMMATES].map((m) => [
        m.userId,
        {
          userId: m.userId,
          email: m.email,
          username: m.username ?? "",
          firstName: m.firstName ?? "",
          lastName: m.lastName ?? "",
          avatarUrl: m.avatarUrl,
        } satisfies Profile,
      ] as const)
    ),
    availabilityChecks: new Map(),
    assistants: new Map(),
    trash: new Map(),
    flows: new Map(),
    helpDesks: new Map(),
    escalationTickets: new Map(),
    responseTargets: new Map(),
    supportChannels: new Map(),
    members: new Map(
      [DEMO_MEMBER, ...DEMO_TEAMMATES].map((m) => [m.userId, m] as const)
    ),
    orgRoles: new Map(
      BUILTIN_ROLE_KEYS.map((key) => [`role-${key}`, builtinOrgRole(DEMO_ORG.id, key, `role-${key}`)] as const)
    ),
    invites: new Map(),
    apiKeys: new Map(),
    connections: new Map(),
    embeddingConnections: new Map(),
    ssoConnections: new Map(),
    ssoSecrets: new Map(),
    crawlerConnections: new Map(),
    apiIntegrations: new Map(),
    teammates: new Map(),
    teammateGrants: new Map(),
    teammateRosterHidden: new Map(),
    threadPreferences: new Map(),
    conversationShares: new Map(),
    exportSchedules: new Map(),
    teammateRoutines: new Map(),
    teammateChannels: new Map(),
    teammateChannelParticipants: new Map(),
    channelMessages: new Map(),
    messageReactions: new Map(),
    projects: new Map(),
    projectMembers: new Map(),
    projectMilestones: new Map(),
    tasks: new Map(),
    taskDependencies: new Map(),
    taskLabels: new Map(),
    helpDeskOperators: new Map(),
    responseTargetNotices: new Map(),
    assistantAccess: new Map(),
    auditEntries: new Map(),
    faqHistory: new Map(),
    businessHours: new Map(),
    mcpServerConnections: new Map(),
    mcpServerTokens: new Map(),
    outboundWebhookSubscriptions: new Map(),
    outboundWebhookSecrets: new Map(),
    webhookDeliveries: new Map(),
    quickTexts: new Map(),
    operatorPresence: new Map(),
    memberPresence: new Map(),
    taskLabelLinks: new Map(),
    savedViews: new Map(),
    workFavorites: new Map(),
    projectFiles: new Map(),
    projectMeetings: new Map(),
    meetingTranscripts: new Map(),
    taskComments: new Map(),
    taskCommentReactions: new Map(),
    workActivity: new Map(),
    memberNotifications: new Map(),
    conversationNotes: new Map(),
    contacts: new Map(),
    contactNotes: new Map(),
    emailAddresses: new Map(),
    emailThreads: new Map(),
    emailMessages: new Map(),
    contactConversations: new Map(),
    contactIdentities: new Map(),
    notificationPreferences: new Map(),
    taskCounters: new Map(),
    improvementValidations: new Map(),
    memoryDocuments: new Map(),
    memoryDocumentEntries: new Map(),
    conversations: new Map(),
    conversationTurns: new Map(),
    messages: new Map(),
    turnEffects: new Map(),
    improvements: new Map(),
    improvementMessages: new Map(),
    improvementProposals: new Map(),
    alerts: new Map(),
    // A little seeded usage so the demo build shows a populated Usage page
    // instead of an empty state: two model calls on the platform default and
    // one completed crawl, which is also the only place the crawl meter can be
    // seen without a real crawler credential.
    aiUsage: [
      {
        organizationId: DEMO_ORG.id,
        assistantId: null,
        stage: "generate",
        provider: "google",
        modelId: "gemini-3.5-flash",
        credentialKind: "platform",
        inputTokens: 184_000,
        outputTokens: 12_400,
        createdAt: new Date().toISOString(),
      },
      {
        organizationId: DEMO_ORG.id,
        assistantId: null,
        stage: "embed",
        provider: "openai",
        modelId: "text-embedding-3-small",
        credentialKind: "platform",
        inputTokens: 640_000,
        outputTokens: 0,
        createdAt: new Date().toISOString(),
      },
    ],
    usageDaily: new Map(),
    usageRollupClosedThrough: null,
    usageSpenderDaily: new Map(),
    usageEvents: [],
    objectAccessEvents: [],
    retentionSweepEvents: [],
    runtimeEvents: [
      {
        organizationId: DEMO_ORG.id,
        assistantId: null,
        kind: "crawl",
        status: "succeeded",
        crawlerProvider: "crawl4ai",
        pageCount: 320,
        createdAt: new Date().toISOString(),
      },
    ],
    orgBudgets: new Map(),
    orgBudgetReservations: new Map(),
    turnConcurrencyLeases: new Map(),
    orgBudgetSpentEur: new Map(),
    goals: new Map(),
    evaluationDatasets: new Map(),
    evaluationRuns: new Map(),
    actionApprovals: new Map(),
    gateAdmissionClosed: new Set(),
    flowContinuations: new Map(),
    actionApprovalRunClaims: new Map(),
    reviewRequests: new Map(),
    knowledgeMemories: new Map(),
    memoryExtractions: new Map(),
    webhookSubscriptions: new Map(),
    httpFlowRuns: new Map(),
    goalRuns: [],
    answerVerdicts: new Map(),
    answerVerifierClaims: new Map(),
    flowTrust: new Map(),
    flowTrustEvents: [],
    compostRuns: [],
    compostOptOut: new Set(),
    personalAiSubscriptionsAllowed: new Set(),
    compostClaims: new Map(),
    backgroundJobs: new Map(),
    apiIdempotency: new Map(),
    sourceIngestPayloads: new Map(),
    exportJobs: new Map(),
    crawlFinalizeClaims: new Map(),
    crawlFinalizeAttemptedAt: new Map(),
    collections: new Map(),
    sources: new Map(),
    applicationConnections: new Map(),
    applicationOAuthNonces: new Map(),
    applicationImports: new Map(),
    applicationSources: new Map(),
    applicationSyncRuns: new Map(),
    assistantSources: new Map(),
    concepts: new Map(),
    chunks: new Map(),
    publications: new Map(),
    skills: new Map(),
    assistantSkills: new Map(),
    memories: new Map(),
    memoryErasedAt: new Map(),
    memoryEnabled: new Set(),
    localConnectorPairings: new Map(),
    localConnectorDevices: new Map(),
    localInferenceJobs: new Map(),
    cookieConsentRecords: new Map(),
    platformSettings: {
      systemPrompt: "",
      updatedBy: null,
      updatedAt: new Date().toISOString(),
    },
    platformEvalModels: new Map(),
  };
}

/**
 * Five weeks of AI activity behind the Insights Dashboard, so the demo build
 * shows its charts populated rather than a month of zeros.
 *
 * Deterministic (a fixed-seed PRNG), so two demo sessions look the same and a
 * screenshot stays reproducible. Every row is dated before today: the Usage
 * page and plan meters read today live, and a week of this costs well under the
 * smallest plan's weekly allowance (about EUR 1.50 of the 5.60), so seeding it
 * can never cap a demo chat. Verdicts carry no Flow, so the trust ledger, which
 * only reads (Assistant, Flow) pairs, never sees them.
 */
function seedDashboardHistory(store: MockStore): void {
  let state = 0x5eed_da5b;
  const random = () => {
    state = (state + 0x6d2b79f5) | 0;
    let t = Math.imul(state ^ (state >>> 15), 1 | state);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4_294_967_296;
  };
  const between = (lo: number, hi: number) => Math.round(lo + random() * (hi - lo));
  const pick = <T,>(weights: readonly (readonly [T, number])[]): T => {
    const total = weights.reduce((sum, [, w]) => sum + w, 0);
    let at = random() * total;
    for (const [value, weight] of weights) {
      at -= weight;
      if (at <= 0) return value;
    }
    return weights[weights.length - 1][0];
  };
  const assistants = ["Vrp47KxooVPk", "GlQMYjuZ6xcO"];
  // Fields are evaluated in source order, so the PRNG draws in each call
  // happen in the order the row literals used to make them.
  const spend = (row: Omit<(typeof store.aiUsage)[number], "organizationId" | "credentialKind">) =>
    store.aiUsage.push({ organizationId: DEMO_ORG.id, credentialKind: "platform", ...row });
  const todayMs = Date.parse(`${new Date().toISOString().slice(0, 10)}T00:00:00Z`);
  const DAYS = 35;

  for (let back = DAYS; back >= 1; back -= 1) {
    const dayMs = todayMs - back * 86_400_000;
    const weekday = new Date(dayMs).getUTCDay();
    const weekend = weekday === 0 || weekday === 6;
    // Traffic grows over the five weeks and dips at weekends.
    const growth = 1 + (DAYS - back) / DAYS;
    const at = () => new Date(dayMs + between(7, 21) * 3_600_000 + between(0, 3_599) * 1000).toISOString();
    // Flow popularity drifts, so the ranking has something to show: the
    // Socratic flow climbs through the month while Assistant Information fades.
    const drift = (DAYS - back) / DAYS;
    const flows = [
      ["Search knowledge", 30] as const,
      ["Basic Interaction", 22] as const,
      ["Assistant Information", 18 - 12 * drift] as const,
      ["Socratic flow", 4 + 20 * drift] as const,
      ["Human Help Needed", 7 + 3 * Math.sin(back / 3)] as const,
      ["Default behavior", 9] as const,
    ];

    for (const assistantId of assistants) {
      const main = assistantId === assistants[0];
      const turns = Math.round((main ? between(24, 42) : between(6, 14)) * growth * (weekend ? 0.45 : 1));
      for (let i = 0; i < turns; i += 1) {
        const createdAt = at();
        const surface = random() < 0.12 ? "preview" : "widget";
        const flowName = pick(flows);
        const failed = random() < 0.03;
        // A long right tail, like real turns: most land in two to four seconds.
        const durationMs = Math.round(
          (flowName === "Basic Interaction" ? 700 : 2200) * Math.exp((random() - 0.35) * 1.4)
        );
        const toolCalls = flowName === "Search knowledge" ? between(1, 3) : 0;
        store.runtimeEvents.push({
          organizationId: DEMO_ORG.id,
          assistantId,
          kind: "chat_turn",
          status: failed ? "failed" : "succeeded",
          surface,
          flowName: failed ? null : flowName,
          durationMs,
          toolCalls,
          errorClass: failed ? pick([["provider_timeout", 3], ["rate_limited", 2], ["tool_error", 1]] as const) : null,
          createdAt,
        });
        if (failed) continue;
        spend({ assistantId, stage: "decide", provider: "typesafe", modelId: "typesafe-ai/jev", inputTokens: between(450, 700), outputTokens: between(40, 90), surface, createdAt });
        spend({ assistantId, stage: "generate", provider: "google", modelId: "gemini-3.5-flash", inputTokens: between(3_000, 9_000), outputTokens: between(180, 650), surface, createdAt });
        if (toolCalls > 0) {
          spend({ assistantId, stage: "embed", provider: "openai", modelId: "text-embedding-3-small", inputTokens: between(12, 40), outputTokens: 0, surface, createdAt });
          spend({ assistantId, stage: "rerank", provider: "voyage", modelId: "voyage/rerank-2.5", inputTokens: between(2_000, 5_000), outputTokens: 0, surface, createdAt });
        }
        // The verifier grades about a third of answers, an hour later.
        if (random() < 0.35) {
          const verdictAt = new Date(Date.parse(createdAt) + 3_600_000).toISOString();
          spend({ assistantId, stage: "verify", provider: "google", modelId: "gemini-2.5-flash-lite", inputTokens: between(1_500, 3_000), outputTokens: between(20, 60), surface, createdAt });
          const pass = random() < 0.86 + 0.06 * drift;
          const messageId = `demo-verdict-${shortId()}`;
          store.answerVerdicts.set(messageId, {
            messageId,
            organizationId: DEMO_ORG.id,
            assistantId,
            flowId: null,
            verdict: pass ? "pass" : "fail",
            reason: pass ? "Supported by the cited sources." : "Claims a detail no cited source states.",
            modelId: "gemini-2.5-flash-lite",
            createdAt: verdictAt,
          });
        }
      }
    }

    // AI Teammates: fewer turns, larger contexts, a Routine each weekday morning.
    const teammateTurns = Math.round(between(5, 12) * growth * (weekend ? 0.2 : 1));
    for (let i = 0; i < teammateTurns + (weekend ? 0 : 1); i += 1) {
      const createdAt = at();
      const routine = i === teammateTurns;
      const surface = routine ? "routine" : random() < 0.25 ? "channel" : "teammate";
      const failed = random() < 0.02;
      store.runtimeEvents.push({
        organizationId: DEMO_ORG.id,
        assistantId: null,
        kind: "chat_turn",
        status: failed ? "failed" : "succeeded",
        surface: "teammate",
        durationMs: Math.round(4_500 * Math.exp((random() - 0.3) * 1.2)),
        toolCalls: between(0, 4),
        errorClass: failed ? "provider_timeout" : null,
        createdAt,
      });
      if (failed) continue;
      spend({ assistantId: null, stage: "generate", provider: "google", modelId: "gemini-3.5-flash", inputTokens: between(9_000, 22_000), outputTokens: between(500, 1_600), surface, createdAt });
      if (random() < 0.4) {
        spend({ assistantId: null, stage: "agent_memory", provider: "google", modelId: "gemini-2.5-flash-lite", inputTokens: between(2_000, 4_000), outputTokens: between(80, 220), surface, createdAt });
      }
    }

    // The platform's own work: nightly indexing, the compost and API callers.
    const nightly = new Date(dayMs + 2 * 3_600_000).toISOString();
    for (let i = 0; i < between(2, 6); i += 1) {
      spend({ assistantId: assistants[i % 2], stage: "embed", provider: "openai", modelId: "text-embedding-3-small", inputTokens: between(20_000, 90_000), outputTokens: 0, surface: "ingestion", createdAt: nightly });
    }
    if (weekday === 1) {
      spend({ assistantId: assistants[0], stage: "compost", provider: "google", modelId: "gemini-3.5-flash", inputTokens: between(30_000, 60_000), outputTokens: between(1_500, 3_000), surface: "scheduled", createdAt: nightly });
    }
    if (!weekend) {
      for (let i = 0; i < between(3, 9); i += 1) {
        spend({ assistantId: null, stage: "classify", provider: "google", modelId: "gemini-2.5-flash-lite", inputTokens: between(800, 2_400), outputTokens: between(20, 80), surface: "api", createdAt: at() });
      }
    }
  }
}

function createStore(): MockStore {
  const store = emptyStore();
  if (isPublicDemoStore()) {
    seedWorkDemo(store);
    seedPublicDemo(store, DEMO_ORG.id, DEMO_MEMBER.userId);
    seedPublications(store);
    // The nightly rollup never runs here, and Usage reads closed days from it.
    rollupUsage(store, HISTORY_DAYS);
    store.usageRollupClosedThrough = utcDayBack(1);
    return store;
  }
  seedDashboardHistory(store);

  seedAssistant(store, {
    id: "Vrp47KxooVPk",
    title: "Ciele Support Assistant",
    nickname: "Ciele AI",
    description: "",
    welcomeMessage: DEFAULT_WELCOME_MESSAGE,
    suggestedQuestions: [],
    chatLauncherEnabled: true,
  });

  seedAssistant(store, {
    id: "GlQMYjuZ6xcO",
    title: "Alex",
    nickname: "AlexAI",
    description:
      "Alex's personal assistant, answers questions about Alex Bianchi from his CV, portfolio website, and FAQs.",
    welcomeMessage: DEFAULT_WELCOME_MESSAGE,
    suggestedQuestions: [],
    chatLauncherEnabled: true,
  });

  const seededAt = new Date().toISOString();
  for (const seed of HELP_DESK_SEEDS) {
    const id = shortId();
    store.helpDesks.set(id, {
      id,
      organizationId: DEMO_ORG.id,
      ...seed,
      autoGenerateImprovements: false,
      ticketingIntegration: null,
      ticketingTarget: null,
      firstReplyTargetMinutes: null,
      solveTargetMinutes: null,
      targetBusinessHoursId: null,
      createdAt: seededAt,
      updatedAt: seededAt,
    });
  }

  seedInboxDemo(store);
  seedAlertsDemo(store);
  seedExportsDemo(store);
  seedEscalationDemo(store);
  seedKnowledgeDemo(store);
  seedSkillsDemo(store);
  seedPublications(store);
  // Work demo data (#1063) for the demo build. Not under the test runner: the
  // operation and contract suites assert exact Project keys and task counts
  // against an empty work domain.
  if (!process.env.VITEST) {
    seedWorkDemo(store);
    seedFlowRunsDemo(store);
  }

  return store;
}

/** Three runs of the demo Assistant's knowledge Flow, one per result the Runs page filters on. */
function seedFlowRunsDemo(store: MockStore): void {
  const flow = [...store.flows.values()].find((f) => f.name === "Search knowledge") ?? [...store.flows.values()][0];
  if (!flow) return;
  const runs: { state: FlowRun["state"]; steps: FlowRun["steps"] }[] = [
    { state: "succeeded", steps: [{ path: "0", type: "search_knowledge", state: "succeeded", durationMs: 2140 }] },
    {
      state: "failed",
      steps: [
        { path: "0", type: "search_knowledge", state: "succeeded", durationMs: 1980 },
        { path: "1", type: "api_request", state: "failed", durationMs: 310, detail: "The service answered 503." },
      ],
    },
    { state: "waiting", steps: [{ path: "0", type: "human_review", state: "waiting", durationMs: 12 }] },
  ];
  runs.forEach(({ state, steps }, index) => {
    const id = `demo-flow-run-${index}`;
    const createdAt = new Date(Date.now() - (index + 1) * 5 * 3_600_000).toISOString();
    store.httpFlowRuns.set(id, {
      id,
      organizationId: DEMO_ORG.id,
      assistantId: flow.assistantId,
      flowId: flow.id,
      publicationId: null,
      trigger: "message",
      eventType: null,
      method: null,
      status: null,
      state,
      steps,
      conversationId: null,
      ran: steps.map((step) => step.type as FlowRun["ran"][number]),
      ...flowRunFailure(steps),
      durationMs: steps.reduce((total, step) => total + step.durationMs, 0),
      createdAt,
      finishedAt: state === "waiting" ? null : createdAt,
    });
  });
}

/**
 * Two Projects with a spread of Tasks (every status, priority and due bucket,
 * subtasks, a dependency, Labels, a Milestone), so the demo's work views are
 * not empty. Dates are relative to the day the store is built.
 */
function seedWorkDemo(store: MockStore): void {
  const now = new Date();
  const iso = now.toISOString();
  const day = (offset: number) => {
    const d = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + offset));
    return d.toISOString().slice(0, 10);
  };
  const org = DEMO_ORG.id;
  const projects = [
    { id: "prj-web", key: "WEB", name: "Website relaunch", icon: "globe", color: "blue" as const, status: "active" as const,
      description: "The new public site: content, design and the launch itself.", leadId: "u-martina", start: day(-21), due: day(30) },
    { id: "prj-ops", key: "OPS", name: "Support operations", icon: "briefcase", color: "green" as const, status: "planning" as const,
      description: "How the help desk runs: rotas, macros and the escalation rules.", leadId: DEMO_MEMBER.userId, start: day(-3), due: day(60) },
  ];
  for (const p of projects) {
    store.projects.set(p.id, {
      id: p.id, organizationId: org, name: p.name, description: p.description, archived: false,
      createdBy: DEMO_MEMBER.userId, createdAt: iso, updatedAt: iso, key: p.key, status: p.status,
      leadId: p.leadId, startDate: p.start, dueDate: p.due, color: p.color, icon: p.icon, visibility: "organization",
    });
  }
  const labels = [
    ["lbl-bug", "Bug", "red"], ["lbl-design", "Design", "purple"], ["lbl-content", "Content", "amber"],
  ] as const;
  for (const [id, name, color] of labels) {
    store.taskLabels.set(id, { id, organizationId: org, name, color, createdAt: iso, updatedAt: iso });
  }
  type Seed = [string, string, string, import("@agent-hub/core").TaskStatus, import("@agent-hub/core").TaskPriority, string | null, number | null, string | null, string[]];
  const tasks: Seed[] = [
    ["tsk-1", "prj-web", "Write the launch brief", "in_progress", "high", DEMO_MEMBER.userId, 0, null, ["lbl-content"]],
    ["tsk-2", "prj-web", "Review the pricing page copy", "in_review", "medium", "u-martina", 1, null, ["lbl-content"]],
    ["tsk-3", "prj-web", "Fix the broken footer links", "to_do", "urgent", DEMO_MEMBER.userId, -2, null, ["lbl-bug"]],
    ["tsk-4", "prj-web", "Design the new hero", "done", "medium", "u-valeria", -5, null, ["lbl-design"]],
    ["tsk-5", "prj-web", "Collect partner logos", "backlog", "low", null, null, null, []],
    ["tsk-6", "prj-web", "Pick the hero photo", "to_do", "none", "u-valeria", 3, "tsk-4", ["lbl-design"]],
    ["tsk-7", "prj-ops", "Draft the weekend rota", "to_do", "medium", DEMO_MEMBER.userId, 4, null, []],
    ["tsk-8", "prj-ops", "Write the refund macro", "in_progress", "high", "u-andrea", 7, null, ["lbl-content"]],
    ["tsk-9", "prj-ops", "Agree the escalation rules", "to_do", "medium", DEMO_MEMBER.userId, null, null, []],
  ];
  const seqs = new Map<string, number>();
  tasks.forEach(([id, projectId, title, status, priority, assignee, dueOffset, parentId, labelIds], index) => {
    const seq = (seqs.get(projectId) ?? 0) + 1;
    seqs.set(projectId, seq);
    store.tasks.set(id, {
      id, organizationId: org, projectId, parentId, seq, title, description: "", status, priority,
      assigneeMemberId: assignee, assigneeTeammateId: null,
      startDate: dueOffset !== null && dueOffset > 2 ? day(dueOffset - 2) : null,
      dueDate: dueOffset === null ? null : day(dueOffset), estimateMinutes: index % 3 === 0 ? 240 : null,
      recurrence: id === "tsk-7" ? "weekly" : null, rank: `${String.fromCharCode(65 + index)}V`, improvementId: null, conversationId: null, meetingId: null,
      completedAt: status === "done" ? iso : null, archivedAt: null, createdBy: DEMO_MEMBER.userId, createdAt: iso, updatedAt: iso,
    });
    for (const labelId of labelIds) {
      const linkId = `${id}-${labelId}`;
      store.taskLabelLinks.set(linkId, { id: linkId, organizationId: org, projectId, taskId: id, labelId, createdAt: iso });
    }
  });
  for (const [projectId, seq] of seqs) store.taskCounters.set(projectId, seq + 1);
  store.taskDependencies.set("dep-1", {
    id: "dep-1", organizationId: org, projectId: "prj-web", taskId: "tsk-1", blockedById: "tsk-2", createdAt: iso,
  });
  store.projectMilestones.set("ms-1", {
    id: "ms-1", organizationId: org, projectId: "prj-web", name: "Content freeze", date: day(14), createdAt: iso, updatedAt: iso,
  });
  store.workFavorites.set("fav-1", {
    id: "fav-1", organizationId: org, userId: DEMO_MEMBER.userId, projectId: "prj-web", taskId: null, createdAt: iso,
  });
  // A comment naming the demo Member and the notifications it and two other
  // changes raised, so the Notifications page has something to triage (#1067).
  const ago = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  store.taskComments.set("cmt-1", {
    id: "cmt-1", organizationId: org, projectId: "prj-web", taskId: "tsk-1", authorMemberId: "u-martina", authorTeammateId: null,
    body: `Can you add the launch date before Friday, @[${memberDisplayName(DEMO_MEMBER)}](member:${DEMO_MEMBER.userId})?`, mentions: [DEMO_MEMBER.userId],
    createdAt: ago(25), editedAt: null, deletedAt: null,
  });
  const notifications: [string, "mentioned" | "assigned" | "status_changed", string, string, string | null, number][] = [
    ["ntf-1", "mentioned", "prj-web", "tsk-1", "cmt-1", 25],
    ["ntf-2", "assigned", "prj-ops", "tsk-9", null, 60 * 5],
    ["ntf-3", "status_changed", "prj-web", "tsk-3", null, 60 * 30],
  ];
  for (const [id, kind, projectId, taskId, commentId, minutes] of notifications) {
    store.memberNotifications.set(id, {
      id, organizationId: org, recipientId: DEMO_MEMBER.userId, kind, projectId, taskId, commentId,
      actorMemberId: kind === "assigned" ? "u-andrea" : "u-martina", actorTeammateId: null,
      createdAt: ago(minutes), readAt: kind === "status_changed" ? ago(60) : null, archivedAt: null, snoozedUntil: null,
    });
  }
}

/**
 * Seeds one org Skill and attaches it to the "Alex" assistant, so the
 * Tools & Skills section isn't empty in demo mode (the in-memory mock store
 * resets every server restart, wiping anything created through the UI).
 */
function seedSkillsDemo(store: MockStore) {
  const assistantId = "GlQMYjuZ6xcO";
  if (!store.assistants.has(assistantId)) return;
  const at = new Date().toISOString();
  const skill: Skill = {
    id: "skill-alex-signoff",
    organizationId: DEMO_ORG.id,
    name: "Friendly sign-off",
    description: "Ends every answer with a warm, on-brand closing line.",
    prompt:
      "End every answer with a new line containing exactly: Ask me anything else about Alex! 👋",
    // Non-empty, so demo mode shows what the `/` menu is for rather than an
    // empty one. A Skill with no starter is simply not offered there.
    starter: "Sum up what Alex does, and sign off warmly.",
    createdAt: at,
    updatedAt: at,
  };
  store.skills.set(skill.id, skill);
  store.assistantSkills.set(assistantId, [skill.id]);
}

/**
 * Seeds the "Alex" assistant's knowledge (FAQ, CV document, portfolio
 * website) directly into the store, bypassing the ingest pipeline, which
 * needs a running server (embeddings, crawling) this sync seed can't call.
 * Without this, every demo restart wipes the knowledge testers just added
 * through the UI, since the mock store lives only in memory.
 */
/**
 * The ingestion pipeline's usage-attribution assistant for a Source: its
 * earliest link (mirrors the claim RPCs' derivation); "" when unlinked.
 */
function earliestLinkedAssistantId(store: MockStore, sourceId: string): string {
  return (
    [...store.assistantSources.values()]
      .filter((l) => l.sourceId === sourceId)
      .sort(
        (a, b) =>
          a.createdAt.localeCompare(b.createdAt) ||
          a.assistantId.localeCompare(b.assistantId)
      )[0]?.assistantId ?? ""
  );
}

/**
 * Insights inputs for the in-memory adapter only. Production aggregates
 * these org-side in the `get_insights_overview` SQL RPC, so they are not on
 * the `Db` seam; exported for `insights-adapter.test.ts` (the oracle parity
 * check).
 */
export function listMockInsightsMessages(organizationId: string) {
  const store = getStore();
  const orgConversations = new Set(
    [...store.conversations.values()]
      .filter(
        (c) =>
          // A Teammate-owned Conversation has no Assistant and is not part of
          // the Visitor population (#767, story 31).
          c.assistantId !== null &&
          store.assistants.get(c.assistantId)?.organizationId ===
            organizationId
      )
      .map((c) => c.id)
  );
  return [...store.messages.values()]
    .filter((m) => orgConversations.has(m.conversationId))
    .map((m) => ({
      conversationId: m.conversationId,
      role: m.role,
      feedback: m.feedback,
      createdAt: m.createdAt,
      proactive: isProactiveMessage(m.content),
    }));
}

/**
 * The `timings` of an Organization's runtime events, oldest first. Nothing on
 * the seam reads them back (the runbook's SQL does), so this exists for the
 * contract suite's round-trip case.
 */
export function listMockRuntimeEventTimings(organizationId: string): unknown[] {
  return getStore()
    .runtimeEvents.filter((event) => event.organizationId === organizationId && event.timings)
    .map((event) => event.timings);
}

/** See {@link listMockInsightsMessages}: mock-only Insights input. */
export function listMockWebsiteSources(organizationId: string) {
  const store = getStore();
  return [...store.sources.values()].flatMap((source) => {
    if (source.kind !== "website") return [];
    const collection = store.collections.get(source.collectionId);
    if (collection?.organizationId !== organizationId) return [];
    return [
      {
        id: source.id,
        assistantId: earliestLinkedAssistantId(store, source.id),
        name: source.name,
        url: source.config.url ?? "",
      },
    ];
  });
}

/**
 * The claim RPC's due set: published assistants in opted-in orgs whose last
 * compost run predates `dueBefore`, oldest-run first. Private to
 * `claimDueCompostAssistants`, claiming is the only way to consume it.
 */
function listDueCompostAssistants(
  store: MockStore,
  dueBefore: string
): DueCompostAssistant[] {
  const due: DueCompostAssistant[] = [];
  for (const assistant of store.assistants.values()) {
    if (store.compostOptOut.has(assistant.organizationId)) continue;
    const published = [...store.publications.values()].some(
      (p) => p.assistantId === assistant.id
    );
    if (!published) continue;
    const lastRun = store.compostRuns
      .filter((r) => r.assistantId === assistant.id)
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0];
    if (lastRun && lastRun.createdAt >= dueBefore) continue;
    due.push({
      assistantId: assistant.id,
      organizationId: assistant.organizationId,
      lastRunAt: lastRun?.createdAt ?? null,
    });
  }
  return due.sort((a, b) =>
    (a.lastRunAt ?? "").localeCompare(b.lastRunAt ?? "")
  );
}

function seedKnowledgeDemo(store: MockStore) {
  const assistantId = "GlQMYjuZ6xcO";
  if (!store.assistants.has(assistantId)) return;
  const at = new Date().toISOString();

  const collection: KnowledgeCollection = {
    id: "col-alex-general",
    organizationId: store.assistants.get(assistantId)?.organizationId ?? "",
    name: "General knowledge",
    description: "Default collection for this assistant",
    createdAt: at,
  };
  store.collections.set(collection.id, collection);

  /** Links a Source to the demo assistant, retrieval reach is link-only. */
  function linkSource(sourceId: string) {
    store.assistantSources.set(`${assistantId}:${sourceId}`, {
      assistantId,
      sourceId,
      directAccess: false,
      createdAt: at,
    });
  }

  /** Persists one Concept + its lexically-searchable chunk (mock search is lexical-only). */
  function addConcept(input: {
    id: string;
    sourceId: string | null;
    path: string;
    frontmatter: Concept["frontmatter"];
    body: string;
  }) {
    const concept: Concept = {
      id: input.id,
      collectionId: collection.id,
      sourceId: input.sourceId,
      generationId: input.sourceId
        ? store.sources.get(input.sourceId)?.activeGenerationId ?? null
        : null,
      path: input.path,
      frontmatter: input.frontmatter,
      body: input.body,
      excluded: false,
      recrawlSchedule: null,
      summary: null,
      summaryGenerated: null,
      createdAt: at,
    };
    store.concepts.set(concept.id, concept);
    const chunkId = shortId();
    store.chunks.set(chunkId, {
      id: chunkId,
      conceptId: concept.id,
      collectionId: collection.id,
      sourceId: input.sourceId,
      content: `${input.frontmatter.title ?? input.path}\n\n${input.body}`,
      embedding: null,
    });
  }

  // FAQ, "Chi è Alex?". Post-backfill parity (#728): every FAQ owns its
  // synthetic `faq` Source, so the demo store mirrors a migrated database.
  const faqSource: Source = {
    id: "faqsrc-concept-alex-faq-chi-e",
    collectionId: collection.id,
    name: "Chi è Alex?",
    kind: "faq",
    status: "ready",
    error: "",
    config: {},
    recrawlSchedule: "never",
    lastCrawledAt: null,
    originalObjectPath: null,
    activeGenerationId: crypto.randomUUID(),
    createdAt: at,
    updatedAt: at,
  };
  store.sources.set(faqSource.id, faqSource);
  linkSource(faqSource.id);
  addConcept({
    id: "concept-alex-faq-chi-e",
    sourceId: faqSource.id,
    path: "faq/chi-e-alex.md",
    frontmatter: {
      type: "FAQ",
      title: "Chi è Alex?",
      description: "Alex Bianchi è un ingegnere che lavora su progetti di intelligenza artificiale.",
      // Hand-written then signed off, the demo's one human-reviewed concept,
      // so the Knowledge browser shows every trust tier out of the box.
      generated: { by: okfActor.human(DEMO_MEMBER.userId), at },
      verified: [{ by: okfActor.human(DEMO_MEMBER.userId), at }],
    },
    body: "Alex Bianchi è un ingegnere che lavora su progetti legati all'intelligenza artificiale. Il suo ultimo lavoro riguarda piattaforme AI e assistenti digitali.",
  });

  // Document: CV
  const cvSource: Source = {
    id: "src-alex-cv",
    collectionId: collection.id,
    name: "Alex_Bianchi_CV.pdf",
    kind: "file",
    status: "ready",
    error: "",
    config: {},
    recrawlSchedule: "never",
    lastCrawledAt: null,
    originalObjectPath: null,
    activeGenerationId: crypto.randomUUID(),
    createdAt: at,
    updatedAt: at,
  };
  store.sources.set(cvSource.id, cvSource);
  linkSource(cvSource.id);
  // A file Source is stored as its own words (ADR-0025): one Document holding
  // the extracted text, no model rewrite beside it.
  addConcept({
    id: "concept-alex-cv",
    sourceId: cvSource.id,
    path: "alex-bianchi-cv-pdf.md",
    frontmatter: {
      type: "Document",
      title: "Alex_Bianchi_CV.pdf",
      description: 'Imported from file source "Alex_Bianchi_CV.pdf"',
      generated: { by: okfActor.process("okf-ingest-passthrough"), at },
      sources: [{ id: "alex-bianchi-cv", resource: "file source \"Alex_Bianchi_CV.pdf\"", title: cvSource.name }],
    },
    body: "ALEX BIANCHI\nIngegnere, Software Engineering & prodotto digitale\n\nESPERIENZA\nPiattaforme di intelligenza artificiale, automazione e assistenti digitali.\nManifold Drone Synchronization, Singapore, 2019.\nArdupilot Failure, Development, 2020/2021.\n\nFORMAZIONE\nSoftware Engineering.\n\nCONTATTI\nPortfolio: https://alexbianchi.example",
  });

  // Website: alexbianchi.example portfolio, seeded as if already crawled
  const webSource: Source = {
    id: "src-alex-website",
    collectionId: collection.id,
    name: "Sito di Alex",
    kind: "website",
    status: "ready",
    error: "",
    config: { url: "https://alexbianchi.example" },
    recrawlSchedule: "weekly",
    lastCrawledAt: at,
    originalObjectPath: null,
    activeGenerationId: crypto.randomUUID(),
    createdAt: at,
    updatedAt: at,
  };
  store.sources.set(webSource.id, webSource);
  linkSource(webSource.id);
  const projects: Array<{ slug: string; title: string; body: string }> = [
    {
      slug: "about",
      title: "About, alexbianchi.example",
      body: "Alex Bianchi, portfolio personale e professionale. Percorso in Software Engineering e prodotto digitale. Lavora su progetti di intelligenza artificiale.",
    },
    {
      slug: "ciao",
      title: "Ciao! alexbianchi.example",
      body: "Progetto \"Ciao!\", Software Engineering, Interaction & Development, 2025.",
    },
    {
      slug: "balance-trend-and-forecast",
      title: "Balance trend and forecast, alexbianchi.example",
      body: "Progetto \"Balance trend and forecast\", Software Engineering, 2022.",
    },
    {
      slug: "covid-korea",
      title: "Covid Korea, alexbianchi.example",
      body: "Progetto \"Covid Korea\", Data Science, 2021.",
    },
    {
      slug: "macos-resume-template",
      title: "macOS Resume Template, alexbianchi.example",
      body: "Progetto \"macOS Resume Template\", Design, 2022.",
    },
    {
      slug: "ardupilot-failure",
      title: "Ardupilot Failure, alexbianchi.example",
      body: "Progetto \"Ardupilot Failure\", Development, 2020/2021.",
    },
    {
      slug: "manifold-drone-synchronization",
      title: "Manifold Drone Synchronization, alexbianchi.example",
      body: "Progetto \"Manifold Drone Synchronization\", Development, Singapore, 2019.",
    },
  ];
  for (const project of projects) {
    addConcept({
      id: `concept-alex-web-${project.slug}`,
      sourceId: webSource.id,
      path: `web/${project.slug}.md`,
      frontmatter: {
        type: "Web Page",
        title: project.title,
        description: `https://alexbianchi.example/${project.slug}`,
        resource: `https://alexbianchi.example/${project.slug}`,
        generated: { by: okfActor.process("website-crawl"), at },
        sources: [
          {
            id: project.slug,
            resource: `https://alexbianchi.example/${project.slug}`,
            title: project.title,
          },
        ],
      },
      body: project.body,
    });
  }

  // Knowledge memories for one demo Document (#932), so demo mode shows the
  // Memories tab with something in it, one of them already forgotten. Every
  // quote is a verbatim span of that Document's body, which is the rule the
  // extractor enforces and the thing a screenshot should teach.
  const memoryPage = {
    conceptId: "concept-alex-web-manifold-drone-synchronization",
    sourceId: webSource.id,
    path: "web/manifold-drone-synchronization.md",
  };
  const demoMemories: Array<{
    id: string;
    text: string;
    quote: string;
    forgotten?: { at: string; reason: string };
  }> = [
    {
      id: "km-demo-project",
      text: "Il progetto Manifold Drone Synchronization è del 2019.",
      quote: "Development, Singapore, 2019.",
    },
    {
      id: "km-demo-place",
      text: "Il progetto è stato sviluppato a Singapore.",
      quote: "Development, Singapore, 2019.",
    },
    {
      id: "km-demo-wrong",
      text: "Il progetto riguarda la sincronizzazione dei droni militari.",
      quote: "Progetto \"Manifold Drone Synchronization\"",
      forgotten: { at, reason: "La pagina non dice che sono militari" },
    },
  ];
  for (const memory of demoMemories) {
    store.knowledgeMemories.set(memory.id, {
      id: memory.id,
      organizationId: DEMO_ORG.id,
      collectionId: collection.id,
      sourceId: memoryPage.sourceId,
      documentPath: memoryPage.path,
      conceptId: memoryPage.conceptId,
      text: memory.text,
      quote: memory.quote,
      chunkId:
        [...store.chunks.values()].find(
          (chunk) => chunk.conceptId === memoryPage.conceptId
        )?.id ?? null,
      generatedBy: "knowledge-memory-extractor/demo",
      generatedAt: at,
      forgottenAt: memory.forgotten?.at ?? null,
      forgetReason: memory.forgotten?.reason ?? null,
      forgottenBy: null,
      sourceCount: 1,
      createdAt: at,
      updatedAt: at,
    });
  }
  store.memoryExtractions.set(`${memoryPage.sourceId}::${memoryPage.path}`, {
    id: "kme-demo",
    organizationId: DEMO_ORG.id,
    collectionId: collection.id,
    sourceId: memoryPage.sourceId,
    documentPath: memoryPage.path,
    bodyHash: "demo",
    status: "done",
    memoryCount: demoMemories.length,
    capped: false,
    attempts: 1,
    lastError: null,
    extractedAt: at,
    createdAt: at,
    updatedAt: at,
  });

  // Post-contract parity: retrieval is link-based, so every demo Source
  // carries its assistant link (direct access stays off by default).
  for (const source of store.sources.values()) {
    if (source.collectionId !== collection.id) continue;
    store.assistantSources.set(`${assistantId}:${source.id}`, {
      assistantId,
      sourceId: source.id,
      directAccess: false,
      createdAt: at,
    });
  }
}

/**
 * Seeds a working escalation path: support channels on both the IT Support
 * desk (email + live chat, auto-generate improvements on) and the Sales
 * Support desk (email always-available + phone weekdays 10:30-19:00
 * Europe/Rome), plus the TEST assistant's desk selection and starter
 * quick-reply buttons, so the widget can chat and escalate out of the box.
 * `seedPublications` (called after this) captures the enriched assistant.
 */
function seedEscalationDemo(store: MockStore) {
  const itSupport = [...store.helpDesks.values()].find(
    (d) => d.name === "IT Support"
  );
  const salesSupport = [...store.helpDesks.values()].find(
    (d) => d.name === "Sales Support"
  );
  const assistant = store.assistants.get("Vrp47KxooVPk");
  const at = new Date().toISOString();

  if (itSupport) {
    store.helpDesks.set(itSupport.id, {
      ...itSupport,
      autoGenerateImprovements: true,
    });

    const channelBase = {
      helpDeskId: itSupport.id,
      enabled: true,
      formTitle: "",
      form: [],
      confirmationMessage: "",
      conversationData: defaultChannelConversationData(),
      availability: defaultChannelAvailability(),
      createdAt: at,
      updatedAt: at,
    };
    const channels: SupportChannel[] = [
      {
        ...channelBase,
        id: "ch-demo-email",
        kind: "email",
        name: "Email IT Support",
        position: 0,
        config: { destinationEmail: "it-support@example.com" },
        formTitle: "Helpdesk form",
        form: [
          {
            id: "ch-demo-email-f1",
            type: "user_email",
            label: "Email",
            required: true,
            useAsReplyTo: true,
            showInForm: true,
          },
          {
            id: "ch-demo-email-f2",
            type: "short_text",
            label: "Subject",
            placeholder: "Enter text",
            required: true,
            showInForm: true,
          },
          {
            id: "ch-demo-email-f3",
            type: "long_text",
            label: "Description",
            placeholder: "Describe your issue",
            required: true,
            showInForm: true,
          },
        ],
        confirmationMessage:
          "Thanks! The IT team will reply to your email shortly.",
      },
      {
        ...channelBase,
        id: "ch-demo-livechat",
        kind: "live_chat",
        name: "Live chat",
        position: 1,
        config: { url: "https://support.example.com/live-chat" },
      },
    ];
    for (const c of channels) store.supportChannels.set(c.id, c);
  }

  if (salesSupport) {
    const emailId = shortId();
    store.supportChannels.set(emailId, {
      id: emailId,
      helpDeskId: salesSupport.id,
      kind: "email",
      name: "Email",
      position: 0,
      enabled: true,
      config: { destinationEmail: "sales@example.com" },
      formTitle: "Send us a message",
      form: [],
      confirmationMessage: "",
      conversationData: defaultChannelConversationData(),
      availability: defaultChannelAvailability(),
      createdAt: at,
      updatedAt: at,
    });

    const callAvailability = defaultChannelAvailability();
    callAvailability.mode = "limited";
    callAvailability.timezone = "Europe/Rome";
    for (const day of [
      "monday",
      "tuesday",
      "wednesday",
      "thursday",
      "friday",
    ] as const) {
      callAvailability.hours[day] = {
        enabled: true,
        ranges: [
          {
            id: `${day}-shift`,
            opensHour: 10,
            opensMinute: 30,
            closesHour: 19,
            closesMinute: 0,
          },
        ],
      };
    }
    const callId = shortId();
    store.supportChannels.set(callId, {
      id: callId,
      helpDeskId: salesSupport.id,
      kind: "phone",
      name: "Call",
      position: 1,
      enabled: true,
      config: { phoneNumber: "+39 06 8522 5990", phoneCountry: "IT" },
      formTitle: "Send us a message",
      form: [],
      confirmationMessage: "",
      conversationData: defaultChannelConversationData(),
      availability: callAvailability,
      createdAt: at,
      updatedAt: at,
    });
  }

  if (assistant && (itSupport || salesSupport)) {
    const selectedIds = [itSupport?.id, salesSupport?.id].filter(
      (id): id is string => Boolean(id)
    );
    store.assistants.set(assistant.id, {
      ...assistant,
      helpDeskSettings: {
        aiRecommended: true,
        contactButtonLabel: "Contact support",
        selectedIds,
      },
      quickReplies: [
        {
          id: "qr-demo-product",
          label: "Product setup",
          type: "send_text",
          text: "How do I set up my workspace?",
        },
        {
          id: "qr-demo-escalate",
          label: "Talk to support",
          type: "escalation",
        },
        {
          id: "qr-demo-site",
          label: "Product website",
          type: "external_link",
          url: "https://ciele.app",
        },
      ],
    });
  }
}

/** Seeds one active and one resolved alert so the Alerts page has data. */
function seedAlertsDemo(store: MockStore) {
  const hoursAgo = (h: number) =>
    new Date(Date.now() - h * 3_600_000).toISOString();
  const alerts: Alert[] = [
    {
      id: "alert-demo-crm",
      organizationId: DEMO_ORG.id,
      type: "integration",
      title: "CRM API access token expired",
      detail:
        "The stored access token for the CRM integration was rejected (HTTP 401). Customer record sync is paused until the credentials are updated.",
      status: "active",
      sourceKey: "integration:crm-demo",
      detectedAt: hoursAgo(26),
      resolvedAt: null,
      resolvedBy: null,
    },
    {
      id: "alert-demo-crawl",
      organizationId: DEMO_ORG.id,
      type: "crawl",
      title: "Website crawl failed: Help Center",
      detail:
        "Crawl of https://help.example.com timed out after 30s on 12 of 40 pages. The site may be rate-limiting requests.",
      status: "resolved",
      sourceKey: "website-source:demo-library",
      detectedAt: hoursAgo(70),
      resolvedAt: hoursAgo(44),
      resolvedBy: "u-marco",
    },
  ];
  for (const a of alerts) store.alerts.set(a.id, a);
}

/**
 * Seeds a coherent Insights -> Exports list covering every UI state: a
 * finished export with a stored artifact, one still running, and one that
 * failed with a reason (retryable). The offline demo has no cron/storage, so
 * these are static fixtures rather than jobs the runner produced.
 */
function seedExportsDemo(store: MockStore) {
  const minutesAgo = (m: number) =>
    new Date(Date.now() - m * 60_000).toISOString();
  const params = {
    kind: "insights_overview",
    from: "2026-06-11",
    to: "2026-07-11",
    aggregate: "daily",
  };
  const jobs: ExportJob[] = [
    {
      id: "export-demo-done",
      organizationId: DEMO_ORG.id,
      kind: "insights_overview",
      status: "done",
      format: "csv",
      params,
      storagePath: `org/${DEMO_ORG.id}/exports/export-demo-done.csv`,
      error: "",
      attempts: 1,
      maxAttempts: 3,
      lockedAt: null,
      lockedBy: null,
      createdAt: minutesAgo(42),
      updatedAt: minutesAgo(41),
    },
    {
      id: "export-demo-running",
      organizationId: DEMO_ORG.id,
      kind: "insights_overview",
      status: "running",
      format: "csv",
      params,
      storagePath: null,
      error: "",
      attempts: 1,
      maxAttempts: 3,
      lockedAt: minutesAgo(1),
      lockedBy: "cron-run-exports",
      createdAt: minutesAgo(2),
      updatedAt: minutesAgo(1),
    },
    {
      id: "export-demo-error",
      organizationId: DEMO_ORG.id,
      kind: "insights_overview",
      status: "error",
      format: "csv",
      params,
      storagePath: null,
      error: "Report generation timed out after 3 attempts",
      attempts: 3,
      maxAttempts: 3,
      lockedAt: null,
      lockedBy: null,
      createdAt: minutesAgo(180),
      updatedAt: minutesAgo(150),
    },
  ];
  for (const job of jobs) store.exportJobs.set(job.id, job);
}

/**
 * Every demo assistant ships already published (version 1 of its live
 * config), so the public widget works out of the box in demo mode.
 */
function seedPublications(store: MockStore) {
  for (const assistant of store.assistants.values()) {
    // The public demo's customer Assistant is live since the last edit in its
    // audit log; the one for the team went live yesterday.
    const hours = !isPublicDemoStore() ? 0 : assistant.id === "Vrp47KxooVPk" ? 50 : 20;
    const at = new Date(Date.now() - hours * 3_600_000).toISOString();
    const flows = sortFlows(
      [...store.flows.values()].filter((f) => f.assistantId === assistant.id)
    );
    const linkedCollectionIds = new Set<string>();
    for (const link of store.assistantSources.values()) {
      if (link.assistantId !== assistant.id) continue;
      const source = store.sources.get(link.sourceId);
      if (source) linkedCollectionIds.add(source.collectionId);
    }
    const collections = [...store.collections.values()].filter((c) =>
      linkedCollectionIds.has(c.id)
    );
    const id = shortId();
    store.publications.set(id, {
      id,
      assistantId: assistant.id,
      version: hours === 50 ? 14 : 1,
      config: buildPublicationConfig(assistant, flows, collections),
      createdAt: at,
    });
  }
}

/**
 * Seeds one demo Inbox conversation on the TEST assistant and a matching
 * Improvement linked to its final answer, so the Inbox, "Improve Answer" flow,
 * and Improvements Kanban all have realistic data out of the box.
 */
function seedInboxDemo(store: MockStore) {
  const at = (h: number, m: number) =>
    new Date(Date.UTC(2026, 6, 3, h, m, 0)).toISOString();

  const conversation: Conversation = {
    id: "conv-demo-support",
    assistantId: "Vrp47KxooVPk",
    teammateId: null,
    subjectType: "visitor",
    subjectId: "anon-2f9c",
    collectionId: null,
    title: "ciao",
    metadata: {
      launchUrl: "https://widget.example.com/assistants/Vrp47KxooVPk",
      ip: "82.84.243.55",
      os: "Macintosh",
      browser: "Google Chrome",
      language: "en-GB",
      location: "IT",
      city: "Rome",
      resolution: "1470x923",
      escalated: false,
      csatScore: 4,
      csatComment: "Quick and clear.",
    },
    sessionState: {},
    sessionVersion: 0,
    pinned: false,
    createdAt: at(7, 44),
    updatedAt: at(7, 45),
  };
  store.conversations.set(conversation.id, conversation);
  // A Visitor nobody has written to yet, so the late chip has something to show.
  const minutesAgo = (minutes: number) => new Date(Date.now() - minutes * 60_000).toISOString();
  store.responseTargets.set("target-demo-late", {
    id: "target-demo-late",
    organizationId: DEMO_ORG.id,
    conversationId: conversation.id,
    helpDeskId: [...store.helpDesks.values()].find((desk) => desk.name === "IT Support")?.id ?? null,
    kind: "first_reply",
    startedAt: minutesAgo(9),
    warnAt: minutesAgo(5),
    dueAt: minutesAgo(4),
    doneAt: null,
  });

  const messages: StoredMessage[] = [
    {
      id: "msg-demo-welcome",
      conversationId: conversation.id,
      role: "assistant",
      content: [
        {
          type: "text",
          action: "fallback",
          text: "Hi! I'm Ciele AI.\n\nI can help you find product information, support resources, account guidance, and the right team to contact. What would you like to know?",
        },
      ],
      flowId: null,
      flowName: null,
      feedback: 0,
      trace: null,
      createdAt: at(7, 44),
    },
    {
      id: "msg-demo-ciao",
      conversationId: conversation.id,
      role: "user",
      content: [{ type: "text", text: "ciao" }],
      flowId: null,
      flowName: null,
      feedback: 0,
      trace: null,
      createdAt: at(7, 45),
    },
    {
      id: "msg-demo-hello",
      conversationId: conversation.id,
      role: "assistant",
      content: [
        {
          type: "text",
          action: "search_knowledge",
          text: "Hello! How can I help you with product information, account questions, or support services today?",
        },
        { type: "sources", action: "search_knowledge", sources: [] },
        {
          type: "help_desk",
          action: "suggest_help_desk",
          label: "Contact support",
        },
      ],
      flowId: null,
      flowName: "Default behavior",
      feedback: 0,
      // Demo trace: the Thinking panel has to have something to render in the
      // Supabase-less demo build, which is where this feature gets reviewed.
      trace: {
        searchCount: 1,
        steps: [
          {
            id: "step-1",
            kind: "step",
            label: "Classifying intent",
            stage: "classify",
            status: "done",
            detail: "Matched flow “Default behavior”",
          },
          {
            id: "step-2",
            kind: "thought",
            label:
              "The visitor greeted me without asking anything specific. I should introduce what I can help with rather than searching for “ciao”, but a quick look at the knowledge base tells me which topics to offer.",
            status: "done",
          },
          {
            id: "call-demo-1",
            kind: "tool",
            tool: "searchKnowledge",
            label: "Searching knowledge for “getting started”",
            input: { query: "getting started" },
            status: "done",
            detail: "2 concepts found",
            durationMs: 412,
          },
          {
            id: "call-demo-2",
            kind: "tool",
            tool: "readyToAnswer",
            label: "Getting ready to answer…",
            input: { status: "answer" },
            status: "done",
            detail: "Ready to answer",
            result: { status: "answer" },
            durationMs: 0,
          },
        ],
      },
      createdAt: at(7, 45),
    },
  ];
  for (const m of messages) store.messages.set(m.id, m);
  // This Visitor left an email in a form, so the Contacts page has a person.
  identifyMockContact(store, conversation.id, "giulia.rossi@example.com", "Giulia Rossi");

  const improvement: Improvement = {
    id: "imp-demo-hello",
    organizationId: DEMO_ORG.id,
    seq: 1,
    title: "Hello!",
    description: "",
    status: "to_do",
    priority: "low",
    tags: ["Generico"],
    assigneeId: null,
    dueDate: null,
    projectId: null,
    createdBy: "u-marco",
    createdAt: at(7, 47),
    updatedAt: at(7, 47),
  };
  store.improvements.set(improvement.id, improvement);
  store.improvementMessages.set("impmsg-demo", {
    id: "impmsg-demo",
    improvementId: improvement.id,
    messageId: "msg-demo-hello",
    createdAt: at(7, 47),
  });

  // A second, named-member conversation anchored to a product collection, so
  // the Inbox shows both an anonymous visitor and a known customer with a
  // collection chip.
  const at1 = (h: number, m: number) =>
    new Date(Date.UTC(2026, 6, 1, h, m, 0)).toISOString();

  store.collections.set("col-onboarding", {
    id: "col-onboarding",
    organizationId:
      store.assistants.get("Vrp47KxooVPk")?.organizationId ?? "",
    name: "Customer onboarding",
    description: "",
    createdAt: at1(0, 0),
  });

  const conv2: Conversation = {
    id: "conv-demo-onboarding",
    assistantId: "Vrp47KxooVPk",
    teammateId: null,
    subjectType: "member",
    subjectId: "u-claudio",
    collectionId: "col-onboarding",
    title: "Find onboarding checklist",
    metadata: {
      userName: "Claudio Sterling",
      userRole: "Customer",
      userEmail: "claudio.sterling@example.com",
      launchUrl: "https://widget.example.com/assistants/Vrp47KxooVPk",
      ip: "93.44.12.10",
      os: "Windows",
      browser: "Microsoft Edge",
      language: "it-IT",
      location: "IT",
      city: "Milan",
      resolution: "1920x1080",
      escalated: false,
    },
    sessionState: {},
    sessionVersion: 0,
    pinned: false,
    createdAt: at1(14, 30),
    updatedAt: at1(14, 31),
  };
  store.conversations.set(conv2.id, conv2);

  const onboardingMessages: StoredMessage[] = [
    {
      id: "msg-onboarding-q",
      conversationId: conv2.id,
      role: "user",
      content: [
        { type: "text", text: "Where can I find the onboarding checklist?" },
      ],
      flowId: null,
      flowName: null,
      feedback: 0,
      trace: null,
      createdAt: at1(14, 30),
    },
    {
      id: "msg-onboarding-a",
      conversationId: conv2.id,
      role: "assistant",
      content: [
        {
          type: "text",
          action: "search_knowledge",
          text: "Here is the onboarding checklist for your workspace. It covers account setup, invite links, knowledge sources, support routing, and publishing the widget.",
        },
        {
          type: "sources",
          action: "search_knowledge",
          sources: [
            {
              conceptTitle: "Workspace onboarding checklist",
              collectionName: "Customer onboarding",
              sourceName: "Onboarding.pdf",
            },
          ],
        },
      ],
      flowId: null,
      flowName: "Search knowledge",
      feedback: 1,
      // A multi-search turn, so the demo also shows the ×N pill and a clipped
      // reasoning step.
      trace: {
        searchCount: 2,
        truncated: false,
        steps: [
          {
            id: "step-1",
            kind: "step",
            label: "Generating answer",
            stage: "generate",
            status: "done",
            detail: "Model: gpt-4o-mini",
          },
          {
            id: "call-onb-1",
            kind: "tool",
            tool: "searchKnowledge",
            label: "Searching knowledge for “onboarding checklist”",
            input: { queries: ["onboarding checklist"] },
            status: "done",
            detail: "1 concept found",
            durationMs: 388,
            iteration: 1,
          },
          {
            id: "step-2",
            kind: "thought",
            label:
              "One concept came back and it is the checklist itself, but it does not say whether publishing the widget is part of it. One more search on “publish widget” before I answer.",
            status: "done",
          },
          {
            // A batched call: two queries, one iteration (#558).
            id: "call-onb-2",
            kind: "tool",
            tool: "searchKnowledge",
            label:
              "Searching knowledge for:\n- publish widget\n- embed snippet",
            input: { queries: ["publish widget", "embed snippet"] },
            status: "done",
            detail: "2 concepts found",
            durationMs: 341,
            iteration: 2,
          },
        ],
      },
      createdAt: at1(14, 31),
    },
  ];
  for (const m of onboardingMessages) store.messages.set(m.id, m);
}

// Survive Next.js dev-server HMR by stashing the store on globalThis.
const globalForMock = globalThis as unknown as { __agentHubMock?: MockStore; __agentHubMockBuiltAt?: number };

/** The public demo's dates are relative to the day its store was built, so a
 * process that lives for days builds it again. Nothing is lost: it is read-only. */
const PUBLIC_DEMO_STORE_MAX_AGE_MS = 12 * 3_600_000;

/** Every field the store shape declares. Read once off `emptyStore` so a field
 * added to `MockStore` is backfilled below without anyone remembering to. */
const STORE_FIELDS = Object.keys(emptyStore()) as (keyof MockStore)[];

/**
 * Throw the store away so the next read re-seeds the demo data. The store is
 * process-global on purpose (it has to survive dev-server HMR), which makes it
 * shared state for any test that mutates through `mockDb`; this is how such a
 * test gets isolation without reaching for that global itself.
 */
export function resetMockStore(): void {
  globalForMock.__agentHubMock = createStore();
}

function getStore(): MockStore {
  if (isPublicDemoStore() && Date.now() - (globalForMock.__agentHubMockBuiltAt ?? 0) > PUBLIC_DEMO_STORE_MAX_AGE_MS) {
    globalForMock.__agentHubMockBuiltAt = Date.now();
    globalForMock.__agentHubMock = createStore();
  }
  globalForMock.__agentHubMock ??= createStore();
  const store = globalForMock.__agentHubMock;
  // A field added to `MockStore` after a dev-server store was stashed is absent
  // on that warm store, and reading it throws. Refill from a fresh empty shape.
  const missing = STORE_FIELDS.filter((field) => store[field] === undefined);
  if (missing.length > 0) {
    const fresh = emptyStore();
    for (const field of missing) {
      Object.assign(store, { [field]: fresh[field] });
    }
  }
  for (const [id, assistant] of store.assistants) {
    if (
      !assistant.style ||
      !assistant.allowedDomains ||
      !assistant.helpDeskSettings ||
      !assistant.quickReplies
    ) {
      store.assistants.set(id, {
        ...assistant,
        quickReplies: assistant.quickReplies ?? [],
        style: assistant.style ?? {},
        allowedDomains: assistant.allowedDomains ?? [],
        helpDeskSettings: assistant.helpDeskSettings ?? {},
      });
    }
  }
  for (const [id, source] of store.sources) {
    if (
      !source.config ||
      !source.updatedAt ||
      source.recrawlSchedule === undefined ||
      source.lastCrawledAt === undefined ||
      source.originalObjectPath === undefined
    ) {
      store.sources.set(id, {
        ...source,
        config: source.config ?? {},
        updatedAt: source.updatedAt ?? source.createdAt,
        recrawlSchedule: source.recrawlSchedule ?? "never",
        lastCrawledAt: source.lastCrawledAt ?? null,
        originalObjectPath: source.originalObjectPath ?? null,
      });
    }
  }
  for (const [id, concept] of store.concepts) {
    if (concept.excluded === undefined || concept.recrawlSchedule === undefined) {
      store.concepts.set(id, {
        ...concept,
        excluded: concept.excluded ?? false,
        recrawlSchedule: concept.recrawlSchedule ?? null,
      });
    }
  }
  for (const [id, flow] of store.flows) {
    if (
      !flow.trigger ||
      !flow.conditions ||
      !flow.actionSettings ||
      !flow.triggerSettings
    ) {
      store.flows.set(id, {
        ...flow,
        trigger: flow.trigger ?? "message",
        triggerSettings: flow.triggerSettings ?? {},
        conditionLogic: flow.conditionLogic ?? "any",
        conditions: flow.conditions ?? [],
        actionSettings: flow.actionSettings ?? {},
      });
    }
  }
  for (const [id, conversation] of store.conversations) {
    if (!conversation.metadata || conversation.pinned === undefined || !conversation.triage) {
      store.conversations.set(id, {
        ...conversation,
        triage: conversation.triage ?? NO_TRIAGE,
        metadata: conversation.metadata ?? {},
        pinned: conversation.pinned ?? false,
      });
    }
  }
  for (const [id, channel] of store.supportChannels) {
    if (!channel.conversationData || !channel.availability) {
      store.supportChannels.set(id, {
        ...channel,
        conversationData: channel.conversationData ?? defaultChannelConversationData(),
        availability: channel.availability ?? defaultChannelAvailability(),
      });
    }
  }
  return store;
}

function queueMockContinuation(row: import("@agent-hub/core").FlowContinuation): void {
  const store = getStore();
  if (!row.originStatus) return;
  if (row.gateKind === "wait") {
    if (!row.resumeAt || row.settledAt) return;
    const id = `resume_flow_wait:${row.gateId}`;
    const at = new Date().toISOString();
    const nextRunAt = row.stoppedAt ? at : row.resumeAt;
    const queued = store.backgroundJobs.get(id);
    if (!queued) {
      store.backgroundJobs.set(id, { id, organizationId: row.organizationId, kind: "resume_flow_wait", sourceId: null, status: "queued",
        payload: { waitId: row.gateId, organizationId: row.organizationId },
        attempts: 0, maxAttempts: 3, nextRunAt, lockedAt: null, lockedBy: null, leaseToken: null, error: "", createdAt: at, updatedAt: at });
    } else if (queued.status === "queued" && nextRunAt < queued.nextRunAt) {
      store.backgroundJobs.set(id, { ...queued, nextRunAt });
    }
    return;
  }
  const gate = row.gateKind === "review" ? store.reviewRequests.get(row.gateId) : store.webhookSubscriptions.get(row.gateId);
  if (!gate || gate.resumedAt || (!row.stoppedAt && gate.status === "pending")) return;
  const kind = row.gateKind === "review" ? "resume_reviewed_conversation" : "resume_webhook_conversation";
  const id = `${kind}:${row.gateId}`;
  if (store.backgroundJobs.has(id)) return;
  const now = new Date().toISOString();
  store.backgroundJobs.set(id, { id, organizationId: row.organizationId, kind, sourceId: null, status: "queued",
    payload: row.gateKind === "review" ? { reviewId: row.gateId, organizationId: row.organizationId } : { subscriptionId: row.gateId, organizationId: row.organizationId },
    attempts: 0, maxAttempts: 3, nextRunAt: now, lockedAt: null, lockedBy: null, leaseToken: null, error: "", createdAt: now, updatedAt: now });
}

function stampMockOrigin(conversationId: string, requestId: string, status: "completed" | "failed"): void {
  for (const [id, row] of getStore().flowContinuations) {
    if (row.conversationId !== conversationId || row.originRequestId !== requestId) continue;
    const next = { ...row, originStatus: status,
      ...(status === "failed" ? { stoppedAt: row.stoppedAt ?? new Date().toISOString(), stopReason: row.stopReason ?? "Original turn failed" } : {}) };
    getStore().flowContinuations.set(id, next); queueMockContinuation(next);
  }
}

function stopMockContinuations(assistantId: string, flowId: string | null, reason: string): void {
  const now = new Date().toISOString();
  for (const [id, row] of getStore().flowContinuations) {
    if (row.assistantId === assistantId && (!flowId || row.flowId === flowId) && !row.stoppedAt) {
      const next = { ...row, stoppedAt: now, stopReason: reason, updatedAt: now };
      getStore().flowContinuations.set(id, next);
      queueMockContinuation(next);
    }
  }
}

/**
 * The Assistant behind a Conversation, or undefined when there is none: a
 * Teammate Conversation is owned by a Teammate, so every read that reaches for
 * an Assistant (Inbox joins, Insights population, trust signals) simply misses
 * and the Conversation drops out of that read (#768).
 */
/**
 * Deleting a Conversation, and everything the schema's cascades take with it:
 * its messages, and the Improvement links those messages carry. Written once
 * so the retention sweep and the Inbox delete button agree.
 */
function dropConversation(store: MockStore, id: string): void {
  for (const [key, row] of store.memberNotifications) if (row.conversationId === id) store.memberNotifications.delete(key);
  for (const [key, row] of store.conversationNotes) if (row.conversationId === id) store.conversationNotes.delete(key);
  store.contactConversations.delete(id);
  store.emailThreads.delete(id);
  for (const [key, row] of store.emailMessages) if (row.conversationId === id) store.emailMessages.delete(key);
  for (const [key, row] of store.threadPreferences) if (row.conversationId === id) store.threadPreferences.delete(key);
  for (const [key, row] of store.conversationShares) if (row.conversationId === id) store.conversationShares.delete(key);
  for (const [key, row] of store.responseTargets) if (row.conversationId === id) store.responseTargets.delete(key);
  // `on delete set null`: the Task keeps its words and loses the link.
  for (const [key, row] of store.tasks) if (row.conversationId === id) store.tasks.set(key, { ...row, conversationId: null });
  store.conversations.delete(id);
  for (const [key, row] of store.flowContinuations) if (row.conversationId === id) store.flowContinuations.delete(key);
  for (const [key, row] of store.reviewRequests) if (row.conversationId === id) store.reviewRequests.delete(key);
  for (const [key, row] of store.webhookSubscriptions) if (row.conversationId === id) store.webhookSubscriptions.delete(key);
  for (const [key, row] of store.httpFlowRuns) if (row.conversationId === id) store.httpFlowRuns.delete(key);
  for (const [messageId, message] of store.messages) {
    if (message.conversationId !== id) continue;
    store.messages.delete(messageId);
    for (const [linkId, link] of store.improvementMessages) {
      if (link.messageId === messageId) store.improvementMessages.delete(linkId);
    }
  }
}

/** Mirrors `on delete cascade` on a notice's target. */
function dropMockNotices(store: MockStore, column: keyof NotificationTarget, id: string): void {
  for (const [key, row] of store.memberNotifications) {
    if ((row as NotificationTarget)[column] === id) store.memberNotifications.delete(key);
  }
}

/** The supabase adapter reads back affected rows; a write that changed none throws. */
function requireMockConversation(store: MockStore, id: string): Conversation {
  const conversation = store.conversations.get(id);
  if (!conversation) {
    throw new Error(`Conversation ${id} was not changed: not found or not permitted`);
  }
  return conversation;
}

/** Stores a changed Conversation with the triage `private.guard_conversation_triage` would leave. */
async function storeTriaged(store: MockStore, before: Conversation, after: Conversation): Promise<Conversation> {
  const next = { ...after, triage: settleConversationTriage(before, after, new Date().toISOString()) };
  store.conversations.set(next.id, next);
  // Mirrors `conversations_finish_targets` (20261227150000).
  const closedAt = before.triage?.closedAt ? null : next.triage.closedAt;
  if (closedAt) {
    for (const [key, target] of store.responseTargets) {
      if (target.conversationId !== next.id || target.doneAt) continue;
      if (target.kind === "first_reply" && target.dueAt >= closedAt) {
        store.responseTargets.delete(key);
        dropMockNotices(store, "responseTargetId", key);
      } else finishMockTarget(key, closedAt);
    }
  }
  // Mirrors `private.emit_conversation_triaged` (20261228150000).
  const assistant = next.assistantId ? store.assistants.get(next.assistantId) : null;
  if (!assistant) return next;
  const data = {
    conversationId: next.id, assistantId: assistant.id, assistantName: assistant.title, inboxUrl: `/inbox?conversation=${next.id}`,
  };
  const assigneeId = next.triage.assigneeMemberId;
  if (assigneeId && assigneeId !== before.triage?.assigneeMemberId) {
    const member = store.members.get(assigneeId);
    await emitMockWebhook(assistant.organizationId, "conversation.assigned", {
      ...data, assigneeId, assigneeName: member ? memberDisplayName(member) : assigneeId,
    });
  }
  if (next.triage.status === "closed" && before.triage?.status !== "closed") {
    await emitMockWebhook(assistant.organizationId, "conversation.closed", data);
  }
  return next;
}

/** Mirrors `conversations_refuse_held_delete` (20260927120000). */
function refuseHeldConversationDelete(conversation: Conversation): void {
  if (conversation.legalHold) {
    throw new Error(
      `Conversation ${conversation.id} is under legal hold; release the hold before deleting it`
    );
  }
}

function assistantOfConversation(
  conversation: Pick<Conversation, "assistantId">
): Assistant | undefined {
  return conversation.assistantId
    ? getStore().assistants.get(conversation.assistantId)
    : undefined;
}

/** Store binding per DbTableMap table, the mock's one-line cost of mapping
 * a new table onto the generic accessor (ADR-0016). */
const MOCK_TABLE_STORES: {
  [K in DbTableName]: () => Map<string, DbTableRow<K>>;
} = {
  evaluationDatasets: () => getStore().evaluationDatasets,
  evaluationRuns: () => getStore().evaluationRuns,
  cookieConsentRecords: () => getStore().cookieConsentRecords,
  skills: () => getStore().skills,
  teammates: () => getStore().teammates,
  teammateGrants: () => getStore().teammateGrants,
  teammateRosterHidden: () => getStore().teammateRosterHidden,
  threadPreferences: () => getStore().threadPreferences,
  conversationShares: () => getStore().conversationShares,
  exportSchedules: () => getStore().exportSchedules,
  teammateRoutines: () => getStore().teammateRoutines,
  teammateChannels: () => getStore().teammateChannels,
  teammateChannelParticipants: () =>
    getStore().teammateChannelParticipants,
  projects: () => getStore().projects,
  projectMembers: () => getStore().projectMembers,
  projectMilestones: () => getStore().projectMilestones,
  tasks: () => getStore().tasks,
  taskDependencies: () => getStore().taskDependencies,
  taskLabels: () => getStore().taskLabels,
  helpDeskOperators: () => getStore().helpDeskOperators,
  faqHistory: () => getStore().faqHistory,
  businessHours: () => getStore().businessHours,
  mcpServerConnections: () => getStore().mcpServerConnections,
  outboundWebhookSubscriptions: () => getStore().outboundWebhookSubscriptions,
  webhookDeliveries: () => getStore().webhookDeliveries,
  quickTexts: () => getStore().quickTexts,
  operatorPresence: () => getStore().operatorPresence,
  taskLabelLinks: () => getStore().taskLabelLinks,
  savedViews: () => getStore().savedViews,
  workFavorites: () => getStore().workFavorites,
  projectFiles: () => getStore().projectFiles,
  projectMeetings: () => getStore().projectMeetings,
  meetingTranscripts: () => getStore().meetingTranscripts,
  taskComments: () => getStore().taskComments,
  taskCommentReactions: () => getStore().taskCommentReactions,
  workActivity: () => getStore().workActivity,
  memberNotifications: () => getStore().memberNotifications,
  conversationNotes: () => getStore().conversationNotes,
  contacts: () => getStore().contacts,
  contactNotes: () => getStore().contactNotes,
  emailAddresses: () => getStore().emailAddresses,
  emailThreads: () => getStore().emailThreads,
  emailMessages: () => getStore().emailMessages,
  contactConversations: () => getStore().contactConversations,
  notificationPreferences: () => getStore().notificationPreferences,
  improvementValidations: () => getStore().improvementValidations,
  localConnectorPairings: () => getStore().localConnectorPairings,
  localConnectorDevices: () => getStore().localConnectorDevices,
  localInferenceJobs: () => getStore().localInferenceJobs,
  assistantGoals: () => getStore().goals,
  actionApprovals: () => getStore().actionApprovals,
  flowContinuations: () => getStore().flowContinuations,
  reviewRequests: () => getStore().reviewRequests,
  knowledgeMemories: () => getStore().knowledgeMemories,
  webhookSubscriptions: () => getStore().webhookSubscriptions,
  httpFlowRuns: () => getStore().httpFlowRuns,
};

/**
 * The FK cascades the database performs and this implementation has to mirror,
 * or the contract suite catches the two disagreeing (as it did when Teammate
 * grants arrived). Declared in one table rather than as a branch inside
 * `delete`, so a new `on delete cascade` costs a line here and nothing else.
 *
 * Only *mapped* children need an entry: a child reached through a behavioural
 * `Db` method already deletes explicitly.
 */
const MOCK_CASCADES: Partial<
  Record<
    DbTableName,
    readonly {
      rows: () => Map<string, unknown>;
      column: string;
      /** `delete` mirrors `on delete cascade`; `null` mirrors `set null`. */
      onDelete?: "delete" | "null";
      /**
       * The mapped table the child rows belong to, when their own children
       * must go too: Postgres cascades transitively, so the mock recurses.
       */
      table?: DbTableName;
    }[]
  >
> = {
  outboundWebhookSubscriptions: [
    { rows: () => getStore().webhookDeliveries, column: "subscriptionId" },
  ],
  teammates: [
    {
      rows: () => getStore().teammateGrants as Map<string, unknown>,
      column: "teammateId",
    },
    {
      rows: () => getStore().memoryDocuments as Map<string, unknown>,
      column: "teammateId",
    },
    {
      rows: () => getStore().teammateRoutines as Map<string, unknown>,
      column: "teammateId",
    },
    {
      rows: () => getStore().teammateRosterHidden as Map<string, unknown>,
      column: "teammateId",
    },
    {
      // Hard-deleting a Teammate takes its seat in every channel; its past
      // messages stay, with `authorTeammateId` nulled below, because the
      // thread's history is not the Teammate's to take with it (#778).
      rows: () => getStore().teammateChannelParticipants as Map<string, unknown>,
      column: "teammateId",
    },
    {
      rows: () => getStore().channelMessages as Map<string, unknown>,
      column: "authorTeammateId",
      onDelete: "null",
    },
  ],
  teammateChannels: [
    { rows: () => getStore().threadPreferences as Map<string, unknown>, column: "channelId" },
    {
      rows: () => getStore().teammateChannelParticipants as Map<string, unknown>,
      column: "channelId",
    },
    {
      rows: () => getStore().channelMessages as Map<string, unknown>,
      column: "channelId",
    },
  ],
  projects: [
    {
      rows: () => getStore().memoryDocuments as Map<string, unknown>,
      column: "projectId",
    },
    {
      // `on delete set null`: losing a Project detaches the Teammates that
      // read it rather than deleting them with it.
      rows: () => getStore().teammates as Map<string, unknown>,
      column: "projectId",
      onDelete: "null",
    },
    {
      // Same rule for a channel: losing the Project unbinds the thread rather
      // than deleting it.
      rows: () => getStore().teammateChannels as Map<string, unknown>,
      column: "projectId",
      onDelete: "null",
    },
    {
      // And for an Improvement: what was wrong with an answer outlives the
      // Project it was filed under.
      rows: () => getStore().improvements as Map<string, unknown>,
      column: "projectId",
      onDelete: "null",
    },
    // The work domain (#1046): deleting a Project deletes its work. `table`
    // makes the cascade recurse, so a Task's own children go with it.
    { rows: () => getStore().tasks as Map<string, unknown>, column: "projectId", table: "tasks" },
    { rows: () => getStore().projectMembers as Map<string, unknown>, column: "projectId" },
    { rows: () => getStore().projectMilestones as Map<string, unknown>, column: "projectId" },
    { rows: () => getStore().savedViews as Map<string, unknown>, column: "projectId" },
    { rows: () => getStore().workFavorites as Map<string, unknown>, column: "projectId" },
    { rows: () => getStore().workActivity as Map<string, unknown>, column: "projectId" },
    { rows: () => getStore().projectFiles as Map<string, unknown>, column: "projectId" },
    { rows: () => getStore().projectMeetings as Map<string, unknown>, column: "projectId", table: "projectMeetings" },
  ],
  projectMeetings: [
    { rows: () => getStore().meetingTranscripts as Map<string, unknown>, column: "meetingId" },
    // The Tasks a Meeting led to outlive it.
    { rows: () => getStore().tasks as Map<string, unknown>, column: "meetingId", onDelete: "null" },
  ],
  tasks: [
    // Subtasks go with their parent (`parent_id ... on delete cascade`).
    { rows: () => getStore().tasks as Map<string, unknown>, column: "parentId", table: "tasks" },
    { rows: () => getStore().taskDependencies as Map<string, unknown>, column: "taskId" },
    { rows: () => getStore().taskDependencies as Map<string, unknown>, column: "blockedById" },
    { rows: () => getStore().taskLabelLinks as Map<string, unknown>, column: "taskId" },
    { rows: () => getStore().taskComments as Map<string, unknown>, column: "taskId", table: "taskComments" },
    { rows: () => getStore().projectFiles as Map<string, unknown>, column: "taskId" },
    { rows: () => getStore().workFavorites as Map<string, unknown>, column: "taskId" },
    { rows: () => getStore().memberNotifications as Map<string, unknown>, column: "taskId" },
    // The activity outlives the Task (`on delete set null (task_id)`); its
    // `data` still names what the Task was.
    { rows: () => getStore().workActivity as Map<string, unknown>, column: "taskId", onDelete: "null" },
  ],
  taskComments: [
    { rows: () => getStore().taskCommentReactions as Map<string, unknown>, column: "commentId" },
    { rows: () => getStore().memberNotifications as Map<string, unknown>, column: "commentId" },
  ],
  conversationNotes: [
    { rows: () => getStore().memberNotifications as Map<string, unknown>, column: "noteId" },
  ],
  taskLabels: [
    { rows: () => getStore().taskLabelLinks as Map<string, unknown>, column: "labelId" },
  ],
};

/**
 * The FK behaviour `knowledge_memories` gets from the database, mirrored here
 * (#926). A memory is keyed to the page, not to the page's row, so the row
 * going away detaches it rather than taking it: `concept_id` and `chunk_id`
 * are `on delete set null`. `source_id` and `collection_id` cascade, because a
 * Source that is gone has no pages left to remember.
 */
function detachMemoriesFromConcept(conceptId: string): void {
  const store = getStore();
  const chunkIds = new Set(
    [...store.chunks.values()]
      .filter((chunk) => chunk.conceptId === conceptId)
      .map((chunk) => chunk.id)
  );
  for (const [id, memory] of store.knowledgeMemories) {
    const detachedConcept = memory.conceptId === conceptId;
    const detachedChunk = memory.chunkId !== null && chunkIds.has(memory.chunkId);
    if (!detachedConcept && !detachedChunk) continue;
    store.knowledgeMemories.set(id, {
      ...memory,
      conceptId: detachedConcept ? null : memory.conceptId,
      chunkId: detachedChunk ? null : memory.chunkId,
    });
  }
}

/** `on delete cascade` from a Source (and, through it, from a Collection). */
/** Stores the next payload version of a Source's ingest, and returns it. */
function stageMockIngestPayload(
  store: MockStore,
  sourceId: string,
  rawText: string
): number {
  const versions = [...store.sourceIngestPayloads.entries()]
    .filter(([key]) => key.startsWith(`${sourceId}:`))
    .map(([, payload]) => payload.version);
  const version = Math.max(0, ...versions) + 1;
  store.sourceIngestPayloads.set(`${sourceId}:${version}`, {
    version,
    rawText,
    drafts: null,
    generationId: null,
    expectedActiveGenerationId: null,
    cursor: 0,
  });
  return version;
}

/** Whether `job` is the running ingest of this Source payload version, under
 * the caller's lease. */
function holdsIngestLease(
  job: BackgroundJob | undefined,
  input: { leaseToken: string; sourceId: string; version: number }
): job is BackgroundJob {
  return (
    job !== undefined &&
    job.status === "running" &&
    job.leaseToken === input.leaseToken &&
    job.sourceId === input.sourceId &&
    Number(job.payload.payloadVersion) === input.version
  );
}

/** Queues an assistant message's deferred effects, pending from `at`, under
 * the Organization that owns the Conversation (its Assistant or Teammate). */
function enqueueMockTurnEffects(
  store: MockStore,
  conversationId: string,
  messageId: string,
  payloads: unknown[],
  at: string
): void {
  const conversation = store.conversations.get(conversationId);
  const organizationId = conversation?.assistantId
    ? store.assistants.get(conversation.assistantId)?.organizationId
    : conversation?.teammateId
      ? store.teammates.get(conversation.teammateId)?.organizationId
      : undefined;
  if (!organizationId) throw new Error("Conversation organization not found");
  for (const payload of payloads) {
    const id = crypto.randomUUID();
    store.turnEffects.set(id, {
      id,
      organizationId,
      conversationId,
      messageId,
      payload,
      status: "pending",
      attempts: 0,
      nextRunAt: at,
      leaseToken: null,
      lockedAt: null,
      error: "",
      updatedAt: at,
    });
  }
}

type MockChunk = MockStore["chunks"] extends Map<string, infer C> ? C : never;

/** A demo-store chunk as a search hit. The three scoped searches differ only
 * in which chunks qualify and whether the hit carries Direct access. */
function mockChunkHit(
  chunk: MockChunk,
  concept: Concept | undefined,
  collection: KnowledgeCollection | undefined,
  source: Source | undefined,
  similarity: number,
  { directAccess }: { directAccess: boolean }
): KnowledgeSearchResult {
  return {
    conceptId: chunk.conceptId,
    conceptTitle: concept?.frontmatter.title ?? concept?.path ?? "Concept",
    conceptPath: concept?.path ?? "",
    collectionId: chunk.collectionId,
    collectionName: collection?.name ?? "",
    sourceName: source?.name ?? null,
    sourceId: source?.id ?? null,
    directAccess,
    resourceUrl: concept?.frontmatter.resource ?? null,
    content: chunk.content,
    similarity,
  };
}

/** Same shaping rule the Supabase implementation applies (#801, CYB-14):
 * one Source may not take the whole window from the one that answers. */
function rankMockHits(
  results: KnowledgeSearchResult[],
  limit: number | undefined
): KnowledgeSearchResult[] {
  return capPerSource(
    results.sort((a, b) => b.similarity - a.similarity),
    limit ?? 6
  );
}

/**
 * One page of `items` by id. Code-unit order, because the cursor filter uses
 * `>`: localeCompare made the two comparisons disagree for ids containing "-"
 * (locale collation shifts punctuation), so the page after the cursor could
 * come back empty for an id the sort had placed later.
 */
function pageById<T extends { id: string }>(
  items: T[],
  input: { limit: number; cursor?: string | null }
): { items: T[]; nextCursor: string | null } {
  const limit = clampPageLimit(input.limit);
  const ordered = items.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
  const nextIndex = input.cursor
    ? ordered.findIndex((item) => item.id > input.cursor!)
    : 0;
  const start = nextIndex < 0 ? ordered.length : nextIndex;
  return finalizePage(ordered.slice(start, start + limit + 1), limit, (item) => item.id);
}

function deleteMemoriesOfSource(sourceId: string): void {
  const store = getStore();
  for (const [id, memory] of store.knowledgeMemories)
    if (memory.sourceId === sourceId) store.knowledgeMemories.delete(id);
}

function mockTable<K extends DbTableName>(name: K): DbTableAccessor<K> {
  const spec = DB_TABLE_SPECS[name];
  const store = MOCK_TABLE_STORES[name] as () => Map<string, DbTableRow<K>>;
  const defined = (values: Record<string, unknown>) =>
    Object.fromEntries(
      Object.entries(values).filter(([, value]) => value !== undefined)
    );
  return {
    async count(filter = {}) {
      return [...store().values()].filter(row => Object.entries(filter).every(([key, value]) =>
        value === undefined || (row as unknown as Record<string, unknown>)[key] === value)).length;
    },
    async list(filter = {}, options) {
      const orderBy = options?.orderBy ?? "createdAt";
      const ascending = options?.ascending ?? spec.ascending;
      const fields = (row: DbTableRow<K>) =>
        row as unknown as Record<string, unknown>;
      const rows = [...store().values()].filter((row) =>
        Object.entries(filter).every(
          ([key, value]) => value === undefined || fields(row)[key] === value
        )
      );
      rows.sort((a, b) => {
        const av = fields(a)[orderBy] as string;
        const bv = fields(b)[orderBy] as string;
        const cmp = av < bv ? -1 : av > bv ? 1 : 0;
        return ascending ? cmp : -cmp;
      });
      const offset = options?.offset ?? 0;
      return options?.limit === undefined ? rows.slice(offset) : rows.slice(offset, offset + options.limit);
    },

    async get(id) {
      return store().get(id) ?? null;
    },

    async insert(values) {
      const now = new Date().toISOString();
      const row = {
        createdAt: now,
        ...(spec.touchesUpdatedAt ? { updatedAt: now } : {}),
        ...spec.defaults,
        ...defined(values as unknown as Record<string, unknown>),
        id: (values as { id?: string }).id ?? newTableRowId(spec),
      } as unknown as DbTableRow<K> & { id: string };
      if (store().has(row.id)) throw new Error(`duplicate key: ${spec.table} ${row.id}`);
      if (name === "emailAddresses") refuseTakenEmailAddress(row as unknown as EmailAddress);
      if (name === "tasks") {
        requireParentInProject(row as unknown as Task);
        requireConversationInOrg(row as unknown as Task);
      }
      if (name === "taskComments" || name === "conversationNotes") deriveMentions(row as unknown as TaskComment);
      if (name === "conversationShares") guardMockShare(row as unknown as ConversationShare, true);
      if (name === "memberNotifications") {
        return (await insertMockNotification(row as unknown as Record<string, unknown>)) as unknown as DbTableRow<K>;
      }
      store().set(row.id, row);
      if (name === "actionApprovals") await noticeMockApproval(row as unknown as ActionApproval);
      return row;
    },

    async update(id, patch) {
      const current = store().get(id);
      if (!current) throw new Error(`${name} row ${id} not found`);
      const updated = {
        ...current,
        ...defined(patch),
        ...(spec.touchesUpdatedAt ? { updatedAt: new Date().toISOString() } : {}),
      } as DbTableRow<K>;
      if (name === "tasks") requireParentInProject(updated as unknown as Task);
      if (name === "taskComments" || name === "conversationNotes") deriveMentions(updated as unknown as TaskComment);
      if (name === "conversationNotes") refuseHeldNoteChange(current as unknown as ConversationNote, updated as unknown as ConversationNote);
      if (name === "conversationShares") guardMockShare(updated as unknown as ConversationShare, false);
      store().set(id, updated);
      const before = (current as unknown as Record<string, unknown>).projectId;
      const after = (updated as unknown as Record<string, unknown>).projectId;
      if (name === "tasks" && before !== after) moveTaskChildren(id, after as string);
      if (name === "actionApprovals" && (current as unknown as ActionApproval).status !== (updated as unknown as ActionApproval).status) {
        await noticeMockApproval(updated as unknown as ActionApproval);
      }
      return updated;
    },

    async delete(id) {
      store().delete(id);
      cascadeMockDelete(name, id);
    },
  };
}

/**
 * Mirrors `private.enforce_task_parent_same_project`: a subtask lives in its
 * parent's Project, checked on the row being written, so moving a subtask
 * before its parent is refused here exactly as Postgres refuses it.
 */
function requireParentInProject(task: Task): void {
  if (!task.parentId) return;
  const parent = getStore().tasks.get(task.parentId);
  if (!parent || parent.projectId !== task.projectId) {
    throw new Error("A subtask lives in its parent's Project.");
  }
}

/** Mirrors `private.guard_task_conversation`: an Assistant Conversation of the Task's own Organization. */
function requireConversationInOrg(task: Task): void {
  if (!task.conversationId) return;
  const assistantId = getStore().conversations.get(task.conversationId)?.assistantId;
  if (!assistantId || getStore().assistants.get(assistantId)?.organizationId !== task.organizationId) {
    throw new Error("A Task names a Conversation of its own Organization.");
  }
}

/** Mirrors `private.guard_conversation_share` and the unique Conversation. */
function guardMockShare(share: ConversationShare, isNew: boolean): void {
  const store = getStore();
  if (isNew && [...store.conversationShares.values()].some((row) => row.conversationId === share.conversationId)) {
    throw new Error("duplicate key value violates unique constraint on conversation_shares");
  }
  const newest = [...store.messages.values()]
    .filter((message) => message.conversationId === share.conversationId)
    .reduce<string | null>((latest, { createdAt }) => (latest && latest > createdAt ? latest : createdAt), null);
  if (!newest) throw new Error("This chat has no messages to share.");
  share.sharedThrough = newest;
}

/** Mirrors the unique columns of `email_addresses`. */
function refuseTakenEmailAddress(row: EmailAddress): void {
  for (const other of getStore().emailAddresses.values()) {
    if (other.assistantId === row.assistantId || other.localPart === row.localPart) {
      throw new Error("duplicate key value violates unique constraint on email_addresses");
    }
  }
}

/** Mirrors `private.guard_conversation_note`: a legal hold preserves what was written. */
function refuseHeldNoteChange(before: ConversationNote, after: ConversationNote): void {
  if (!getStore().conversations.get(before.conversationId)?.legalHold) return;
  if (after.body !== before.body || (after.deletedAt && after.deletedAt !== before.deletedAt)) {
    throw new Error("This conversation is under legal hold. Its notes cannot be edited or deleted.");
  }
}

/** Mirrors `private.guard_task_comment` and `private.guard_conversation_note`: mentions are the body's tokens. */
function deriveMentions(comment: Pick<TaskComment, "body" | "mentions">): void {
  comment.mentions = parseMentionTokens(comment.body);
}

/**
 * Mirrors `on update cascade` on `(task_id, project_id)`: a Task that moves to
 * another Project carries its labels, comments, reactions, activity and
 * notifications with it, so no child row's visibility asks about the old one.
 */
function moveTaskChildren(taskId: string, projectId: string): void {
  const store = getStore();
  const commentIds = new Set<string>();
  for (const rows of [
    store.taskLabelLinks,
    store.taskComments,
    store.workActivity,
    store.memberNotifications,
    store.projectFiles,
  ] as Map<string, { taskId: string | null; projectId: string; id: string }>[]) {
    for (const [id, row] of rows) {
      if (row.taskId !== taskId) continue;
      rows.set(id, { ...row, projectId });
      if (rows === (store.taskComments as unknown)) commentIds.add(id);
    }
  }
  for (const [id, reaction] of store.taskCommentReactions) {
    if (commentIds.has(reaction.commentId)) store.taskCommentReactions.set(id, { ...reaction, projectId });
  }
}

/**
 * Mirrors the database's `on delete` rules for one deleted mapped row,
 * recursively where an entry names its child table (a Project takes its Tasks,
 * a Task its subtasks and comments, a comment its reactions).
 */
function cascadeMockDelete(name: DbTableName, id: string): void {
  if (name === "mcpServerConnections") getStore().mcpServerTokens.delete(id);
  if (name === "taskLabels") {
    // Mirrors task_labels_drop_from_conversations (20261227140000).
    const { conversations } = getStore();
    for (const [key, row] of conversations) {
      if (!row.triage?.labelIds.includes(id)) continue;
      conversations.set(key, { ...row, triage: { ...row.triage, labelIds: row.triage.labelIds.filter((label) => label !== id) } });
    }
  }
  if (name === "outboundWebhookSubscriptions") getStore().outboundWebhookSecrets.delete(id);
  for (const { rows, column, onDelete = "delete", table } of MOCK_CASCADES[name] ?? []) {
    for (const [childId, child] of [...rows()]) {
      const record = child as Record<string, unknown>;
      if (record[column] !== id) continue;
      if (onDelete === "null") {
        rows().set(childId, { ...record, [column]: null });
        continue;
      }
      if (!rows().has(childId)) continue;
      rows().delete(childId);
      if (table) cascadeMockDelete(table, childId);
    }
  }
}

/** Whether a stored document belongs to the owner a read named (#771). */
function ownerMatches(
  doc: Pick<MemoryDocument, "memberId" | "teammateId" | "projectId">,
  owner: MemoryDocumentOwner
): boolean {
  if (owner.scope === "user") return doc.memberId === owner.memberId;
  if (owner.scope === "agent") return doc.teammateId === owner.teammateId;
  return doc.projectId === owner.projectId;
}

/** One usage_daily rollup row (org retained for scoping the report reads). */
interface UsageDailyAggregate extends UsageDailyRow {
  organizationId: string;
}

/**
 * One row of the per-spender rollup (#850). Mirrors `usage_spender_daily`:
 * absent identities key as the empty string, because these columns are the
 * primary key and null would make two rows with the same absent spender
 * distinct. The seam maps '' back to null on the way out.
 */
interface UsageSpenderAggregate {
  organizationId: string;
  day: string;
  memberId: string;
  teammateId: string;
  apiKeyId: string;
  routineId: string;
  flowId: string;
  assistantId: string;
  surface: string;
  credentialKind: string;
  provider: string;
  modelId: string;
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

/** A ledger row's spender identity, absent ones keyed as '' like the rollup. */
function spenderIdentityOf(
  u: AiUsageInput
): Omit<
  UsageSpenderAggregate,
  "organizationId" | "day" | "calls" | "inputTokens" | "outputTokens"
> {
  return {
    memberId: u.spenders?.memberId ?? "",
    teammateId: u.spenders?.teammateId ?? "",
    apiKeyId: u.spenders?.apiKeyId ?? "",
    routineId: u.spenders?.routineId ?? "",
    flowId: u.spenders?.flowId ?? "",
    assistantId: u.assistantId ?? "",
    surface: u.surface ?? "",
    credentialKind: u.credentialKind ?? "unknown",
    provider: u.provider,
    modelId: u.modelId,
  };
}

/** The rollup's key for one ledger row, in the SQL primary key's order. */
function spenderRollupKey(row: Omit<UsageSpenderAggregate, "calls" | "inputTokens" | "outputTokens">): string {
  return [
    row.organizationId,
    row.day,
    row.memberId,
    row.teammateId,
    row.apiKeyId,
    row.routineId,
    row.flowId,
    row.assistantId,
    row.surface,
    row.credentialKind,
    row.provider,
    row.modelId,
  ].join("|");
}

/**
 * Aggregates raw ledger rows into the per-spender grouping the SQL rollup
 * produces, keeping only rows in [startDay, endDay). The single grouping seam
 * the rollup write and the live-head read both go through, so their semantics
 * cannot drift.
 */
function aggregateSpenders(
  ledger: (AiUsageInput & { createdAt: string })[],
  bounds: { organizationId?: string; startDay: string; endDay: string }
): Map<string, UsageSpenderAggregate> {
  const groups = new Map<string, UsageSpenderAggregate>();
  for (const u of ledger) {
    if (bounds.organizationId && u.organizationId !== bounds.organizationId) {
      continue;
    }
    const day = u.createdAt.slice(0, 10);
    if (day < bounds.startDay || day >= bounds.endDay) continue;
    const identity = {
      organizationId: u.organizationId,
      day,
      ...spenderIdentityOf(u),
    };
    const key = spenderRollupKey(identity);
    let row = groups.get(key);
    if (!row) {
      row = { ...identity, calls: 0, inputTokens: 0, outputTokens: 0 };
      groups.set(key, row);
    }
    row.calls += 1;
    row.inputTokens += u.inputTokens;
    row.outputTokens += u.outputTokens;
  }
  return groups;
}

/**
 * Maps a raw ledger row's pipeline stage to a usage kind. Mirrors the SQL
 * rollup's `case when stage = 'embed' then 'embedding' else 'chat'`, the two
 * must stay in lockstep (migration 20260720100000_usage_recording.sql).
 */
function usageKindOfStage(stage: AiUsageInput["stage"]): UsageDailyRow["kind"] {
  return stage === "embed" ? "embedding" : "chat";
}

/**
 * Aggregates raw ledger rows for `organizationId` (all orgs when null) into the
 * (org, day, kind, credentialKind) grouping the SQL rollup produces, keeping
 * only rows in [startDay, endDay). The single grouping seam both the rollup
 * write and the live-today read go through, so their semantics can't drift.
 */
function aggregateLedger(
  ledger: (AiUsageInput & { createdAt: string })[],
  bounds: { organizationId?: string; startDay: string; endDay: string }
): Map<string, UsageDailyAggregate> {
  const groups = new Map<string, UsageDailyAggregate>();
  for (const u of ledger) {
    if (bounds.organizationId && u.organizationId !== bounds.organizationId) {
      continue;
    }
    const day = u.createdAt.slice(0, 10);
    if (day < bounds.startDay || day >= bounds.endDay) continue;
    const key = `${u.organizationId}|${day}|${usageKindOfStage(u.stage)}|${u.credentialKind ?? "unknown"}|${u.provider}|${u.modelId}`;
    let row = groups.get(key);
    if (!row) {
      row = {
        organizationId: u.organizationId,
        day,
        kind: usageKindOfStage(u.stage),
        credentialKind: u.credentialKind ?? "unknown",
        provider: u.provider,
        modelId: u.modelId,
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        units: 0,
      };
      groups.set(key, row);
    }
    row.calls += 1;
    row.inputTokens += u.inputTokens;
    row.outputTokens += u.outputTokens;
  }
  return groups;
}

/**
 * Aggregates completed crawls into the same rollup shape: the unit is pages, the
 * provider is the crawler that ran, and the funding is always the platform's
 * (every crawler credential is the app's own). Mirrors the SQL rollup's crawl
 * branch, including ignoring failed and empty crawls, they produced no metered
 * unit, and pages are what the allowance is denominated in.
 */
function aggregateCrawls(
  events: (RuntimeEventInput & { createdAt: string })[],
  bounds: { organizationId?: string; startDay: string; endDay: string }
): Map<string, UsageDailyAggregate> {
  const groups = new Map<string, UsageDailyAggregate>();
  for (const e of events) {
    if (e.kind !== "crawl" || e.status !== "succeeded") continue;
    const pages = e.pageCount ?? 0;
    if (pages <= 0) continue;
    if (bounds.organizationId && e.organizationId !== bounds.organizationId) {
      continue;
    }
    const day = e.createdAt.slice(0, 10);
    if (day < bounds.startDay || day >= bounds.endDay) continue;
    const provider = e.crawlerProvider ?? "unknown";
    const credentialKind = crawlMeterCredentialKind(e.credentialKind);
    const key = `${e.organizationId}|${day}|crawl|${credentialKind}|${provider}|`;
    let row = groups.get(key);
    if (!row) {
      row = {
        organizationId: e.organizationId,
        day,
        kind: "crawl",
        credentialKind,
        provider,
        modelId: "",
        calls: 0,
        inputTokens: 0,
        outputTokens: 0,
        units: 0,
      };
      groups.set(key, row);
    }
    row.calls += 1;
    row.units += pages;
  }
  return groups;
}

/**
 * Recomputes the last `days` days from the raw ledger, same grouping as the SQL
 * rollup, idempotent by construction. endDay = tomorrow includes today.
 */
function rollupUsage(store: MockStore, days: number): number {
  const bounds = {
    startDay: utcDayBack(Math.max(days, 1) - 1),
    endDay: utcDayBack(-1),
  };
  const groups = aggregateLedger(store.aiUsage, bounds);
  const crawls = aggregateCrawls(store.runtimeEvents, bounds);
  const spenders = aggregateSpenders(store.aiUsage, bounds);
  for (const [key, row] of groups) store.usageDaily.set(key, row);
  for (const [key, row] of crawls) store.usageDaily.set(key, row);
  for (const [key, row] of spenders) store.usageSpenderDaily.set(key, row);
  return groups.size + crawls.size + spenders.size;
}

function usageDailyRowOf({
  organizationId: _organizationId,
  ...row
}: UsageDailyAggregate): UsageDailyRow {
  return row;
}

/** UTC day (YYYY-MM-DD) `back` days before today; 0 = today. */
/** Milliseconds at the start of the UTC day containing `iso`. */
function startOfUtcDayMs(iso: string): number {
  const at = new Date(Date.parse(iso));
  at.setUTCHours(0, 0, 0, 0);
  return at.getTime();
}

/**
 * Splits an arbitrary [from, to) window into the part the day-grained rollup can
 * answer and the parts that must come live from the raw sources. Mirrors the
 * `cuts` CTE in org_usage_meters: whole closed days from the rollup, the partial
 * day at each end (and all of today) live, the ranges disjoint so nothing is
 * counted twice. A window with no whole closed day in it collapses to live-only.
 */
function usageWindowCuts(from: string, to: string): { cutLo: number; cutHi: number } {
  const fromMs = Date.parse(from);
  const toMs = Date.parse(to);
  const dayStart = startOfUtcDayMs(from);
  const firstFullDay = fromMs === dayStart ? dayStart : dayStart + 86_400_000;
  const rollupEnd = Math.min(
    startOfUtcDayMs(to),
    startOfUtcDayMs(new Date().toISOString())
  );
  return rollupEnd > firstFullDay
    ? { cutLo: firstFullDay, cutHi: rollupEnd }
    : { cutLo: toMs, cutHi: toMs };
}

function utcDayBack(back: number): string {
  const d = new Date();
  d.setUTCHours(0, 0, 0, 0);
  d.setUTCDate(d.getUTCDate() - back);
  return d.toISOString().slice(0, 10);
}

/** Mock-side materialization behind the bounded Inbox read model. */
function inboxConversationRows(organizationId: string): InboxConversation[] {
  const store = getStore();
  const messages = [...store.messages.values()];
  return [...store.conversations.values()]
    .filter(
      (conversation) =>
        conversation.assistantId !== null &&
        store.assistants.get(conversation.assistantId)?.organizationId ===
          organizationId,
    )
    .map((conversation): InboxConversation => {
      const { sessionState: _sessionState, ...summary } = conversation;
      const own = messages.filter(
        (message) => message.conversationId === conversation.id,
      );
      const flowNames = [
        ...new Set(
          own.map((message) => message.flowName).filter((name): name is string => !!name),
        ),
      ];
      const feedback = own.some((message) => message.feedback === 1)
        ? 1
        : own.some((message) => message.feedback === -1)
          ? -1
          : 0;
      return {
        ...summary,
        assistantTitle:
          (conversation.assistantId &&
            store.assistants.get(conversation.assistantId)?.title) ||
          "",
        collectionName: conversation.collectionId
          ? (store.collections.get(conversation.collectionId)?.name ?? null)
          : null,
        messageCount: own.length,
        flowNames,
        notificationOnly:
          own.length > 0 && own.every((message) => isProactiveMessage(message.content)),
        feedback,
        hasNeutralFeedback: own.some((message) => message.feedbackReaction === "neutral"),
      };
    })
    .sort(compareInboxConversation);
}

/** Generative answers without a verdict, in verifier priority order. */
function unverifiedAnswerCandidates(limit: number): VerifiableAnswer[] {
  const store = getStore();
  const candidates: VerifiableAnswer[] = [];
  for (const m of store.messages.values()) {
    if (m.role !== "assistant") continue;
    if (store.answerVerdicts.has(m.id)) continue;
    const parts = m.content as { type?: string; action?: string; text?: string }[];
    const generative = parts.some(
      (p) => p.type === "text" && p.action === "search_knowledge"
    );
    if (!generative) continue;
    const conversation = store.conversations.get(m.conversationId);
    if (!conversation) continue;
    const assistant = assistantOfConversation(conversation);
    if (!assistant) continue;
    const question =
      [...store.messages.values()]
        .filter(
          (mm) =>
            mm.conversationId === m.conversationId &&
            mm.role === "user" &&
            mm.createdAt < m.createdAt
        )
        .sort((a, b) => b.createdAt.localeCompare(a.createdAt))[0]
        ?.content.map((p) => (p as { text?: string }).text ?? "")
        .join("\n") ?? null;
    candidates.push({
      messageId: m.id,
      conversationId: m.conversationId,
      assistantId: assistant.id,
      organizationId: assistant.organizationId,
      flowId: m.flowId ?? null,
      flowName: m.flowName ?? null,
      content: parts,
      question,
      createdAt: m.createdAt,
    });
  }
  // Priority sampling: human signals first, 👎, then escalated
  // conversations, then newest.
  const rank = (c: VerifiableAnswer): number => {
    const message = getStore().messages.get(c.messageId);
    if (message?.feedback === -1) return 0;
    const conversation = getStore().conversations.get(c.conversationId);
    if (conversation?.metadata?.escalated === true) return 1;
    return 2;
  };
  return candidates
    .sort(
      (a, b) =>
        rank(a) - rank(b) || b.createdAt.localeCompare(a.createdAt)
    )
    .slice(0, limit);
}

/** Mirrors the transactional outbox triggers in the Supabase adapter. */
async function emitMockWebhook(organizationId: string, type: string, data: unknown) {
  const event = { id: shortId(), type, createdAt: new Date().toISOString(), organizationId, data };
  if (!isOutboundWebhookEvent(event)) throw new Error(`Invalid ${type} webhook payload`);
  await mockDb.queueOutboundWebhookEvent(organizationId, event);
  if (isFlowEvent(event)) await queueMockEventFlows(event);
}

/** Mirrors `private.queue_event_flows` (20261228150000): one job per listening Flow. */
async function queueMockEventFlows(event: FlowEvent): Promise<void> {
  const store = getStore();
  const { data } = event;
  if ("conversationId" in data && store.conversations.get(data.conversationId)?.subjectType === "member") return;
  const targets = event.type === "knowledge.sync_failed"
    ? [
        ...[...store.assistantSources.values()].flatMap((link) => (link.sourceId === event.data.sourceId ? [link.assistantId] : [])),
        ...(store.applicationImports.get(event.data.importId ?? "")?.assistantIds ?? []),
      ]
    : [event.data.assistantId];
  const rated = event.type === "conversation.rated";
  for (const flow of store.flows.values()) {
    if (flow.trigger !== "internal_event" || !flow.enabled || !targets.includes(flow.assistantId)) continue;
    if (store.assistants.get(flow.assistantId)?.organizationId !== event.organizationId) continue;
    await mockDb.createBackgroundJob({
      id: rated ? `event-flow:rated:${event.data.conversationId}:${flow.id}` : `event-flow:${event.id}:${flow.id}`,
      organizationId: event.organizationId,
      kind: "run_event_flow",
      payload: { flowId: flow.id, event: structuredClone(event) },
      maxAttempts: 3,
      nextRunAt: new Date(Date.now() + (rated ? 120_000 : 0)).toISOString(),
    });
  }
}

/** Mirrors `private.emit_alert_changed`, the raised half with its knowledge failure. */
async function emitMockAlertRaised(alert: Alert): Promise<void> {
  await emitMockWebhook(alert.organizationId, "alert.raised", { id: alert.id, type: alert.type, title: alert.title });
  const [, kind, subject] = /^(website-source|ingest-source|application-import):(.+)$/.exec(alert.sourceKey ?? "") ?? [];
  if (!kind || !subject) return;
  const store = getStore();
  const isImport = kind === "application-import";
  await emitMockWebhook(alert.organizationId, "knowledge.sync_failed", {
    sourceId: isImport ? null : subject,
    importId: isImport ? subject : null,
    name: (isImport ? store.applicationImports.get(subject)?.name : store.sources.get(subject)?.name) ?? alert.title,
  });
}

const DAY_MS = 86_400_000;

/**
 * Mirrors `prepare_member_notification` and `queue_member_mail`
 * (20261228133000): the event, the channels, and the email job of its moment.
 */
async function insertMockNotification(input: Record<string, unknown>): Promise<MemberNotification> {
  const store = getStore();
  const now = Date.now();
  const row = {
    id: shortId(), projectId: null, taskId: null, commentId: null, conversationId: null, noteId: null,
    improvementId: null, alertId: null, approvalId: null, exportJobId: null, responseTargetId: null,
    actorMemberId: null, actorTeammateId: null, createdAt: new Date(now).toISOString(),
    readAt: null, archivedAt: null, snoozedUntil: null, ...input,
  } as unknown as MemberNotification;
  const event = notificationEventOf(row);
  const { organizationId, recipientId } = row;
  const preferences = [...store.notificationPreferences.values()].find(
    (item) => item.organizationId === organizationId && item.userId === recipientId
  );
  const scheduled = row.kind === "export_ready" && Boolean(store.exportJobs.get(row.exportJobId)?.params.scheduleId);
  let due: number | null = null;
  if (notificationWants(preferences, event, "email") && !scheduled) {
    if (event === "approval_waiting") due = now + 600_000;
    else if (preferences?.emailCadence === "daily" && event !== "target_warning") {
      due = Math.floor(now / DAY_MS) * DAY_MS + 150 * 60_000;
      if (due <= now) due += DAY_MS;
    } else due = now;
  }
  Object.assign(row, {
    event,
    inApp: notificationWants(preferences, event, "inApp"),
    emailDueAt: due === null ? null : new Date(due).toISOString(),
    emailedAt: null,
  });
  store.memberNotifications.set(row.id, row);
  if (due === null) return row;
  const prefix = `member-mail:${organizationId}:${recipientId}:`;
  const slot = Math.floor(now / 900_000);
  const queue = async (id: string, at: number) => {
    if (store.backgroundJobs.has(id)) return false;
    await mockDb.createBackgroundJob({
      id, organizationId, kind: "deliver_member_mail", payload: { memberId: recipientId },
      maxAttempts: 5, nextRunAt: new Date(at).toISOString(),
    });
    return true;
  };
  if (event === "approval_waiting") await queue(`member-mail:approval:${row.id}`, due);
  else if (due > now) await queue(`${prefix}day:${new Date(due).toISOString().slice(0, 10)}`, due);
  else if (!(await queue(`${prefix}${slot}:first`, due))) await queue(`${prefix}${slot}:rest`, (slot + 1) * 900_000 + 60_000);
  return row;
}

/** What settling a target does to its notices: they are read. */
function readMockNotices(column: "alertId" | "approvalId" | "responseTargetId", id: string): void {
  const rows = getStore().memberNotifications;
  for (const [key, row] of rows) {
    if ((row as NotificationTarget)[column] === id && !row.readAt) rows.set(key, { ...row, readAt: new Date().toISOString() });
  }
}

/** Mirrors `notify_alert_changed`. */
async function noticeMockAlert(alert: Alert): Promise<void> {
  if (alert.status !== "active") return readMockNotices("alertId", alert.id);
  const store = getStore();
  const { organizationId } = alert;
  const members = await mockDb.listMembers(organizationId);
  const routine = alert.sourceKey?.startsWith("routine:")
    ? store.teammateRoutines.get(alert.sourceKey.slice("routine:".length))
    : undefined;
  const author = routine?.organizationId === organizationId ? routine.createdBy : null;
  const since = new Date(Date.now() - DAY_MS).toISOString();
  for (const member of members) {
    const isAuthor = member.userId === author;
    if (!isAuthor && member.role !== "owner" && !mockMemberRole(member)?.capabilities.includes("alerts:edit")) continue;
    const told = [...store.memberNotifications.values()].some((row) => {
      if (row.kind !== "alert_raised" || row.recipientId !== member.userId || row.createdAt <= since) return false;
      const key = store.alerts.get(row.alertId)?.sourceKey;
      return row.organizationId === organizationId && (row.alertId === alert.id || (!!key && key === alert.sourceKey));
    });
    if (told) continue;
    await insertMockNotification({
      organizationId, recipientId: member.userId, kind: "alert_raised",
      event: isAuthor ? "routine_failed" : "alerts", alertId: alert.id,
    });
  }
}

/** Mirrors `notify_action_approval`. */
async function noticeMockApproval(approval: ActionApproval): Promise<void> {
  if (approval.status !== "pending") return readMockNotices("approvalId", approval.id);
  const teammate = getStore().teammates.get(approval.teammateId ?? "");
  if (!teammate || teammate.systemKind) return;
  for (const member of await mockDb.listMembers(approval.organizationId)) {
    const asked = approval.requestedBy
      ? member.userId === approval.requestedBy
      : member.role === "owner" || member.role === "admin";
    if (!asked) continue;
    await insertMockNotification({
      organizationId: approval.organizationId, recipientId: member.userId, kind: "approval_requested",
      approvalId: approval.id, actorTeammateId: approval.teammateId,
    });
  }
}

/** Ends a clock, and with it whatever warned about it. */
function finishMockTarget(id: string, doneAt: string): void {
  const store = getStore();
  store.responseTargets.set(id, { ...store.responseTargets.get(id)!, doneAt });
  readMockNotices("responseTargetId", id);
}

/** The Role a demo Member holds: their roleId, else the built-in of their ladder name. */
function mockMemberRole(member: Member): OrgRole | undefined {
  const roles = getStore().orgRoles;
  return (member.roleId ? roles.get(member.roleId) : undefined) ?? roles.get(`role-${member.role}`);
}

/** Mirrors sync_role_assignment: a Role of this Organization, offered at Organization level. */
function mockAssignableRole(organizationId: string, roleId: string): OrgRole {
  const role = getStore().orgRoles.get(roleId) ?? getStore().orgRoles.get(`role-${roleId.replace(/^builtin:/, "")}`);
  if (!role || role.organizationId !== organizationId) throw new Error("That Role belongs to another organization");
  if (!role.organizationLevel) throw new Error("That Role is only available on Assistants");
  return role;
}

/**
 * Mirrors sync_assistant_access_role: a named Role must be offered on
 * Assistants, and the row's tier follows it; a ladder name lands on its
 * built-in; `denied` names nothing.
 */
function mockAccessRow(role: AssistantAccessRole, roleId?: string | null): { role: AssistantAccessRole; roleId: string | null } {
  if (role === "denied" && !roleId) return { role, roleId: null };
  const roles = getStore().orgRoles;
  const named = roleId ? roles.get(roleId) ?? roles.get(`role-${roleId.replace(/^builtin:/, "")}`) : roles.get(`role-${role}`);
  if (!named) return { role, roleId: null };
  if (!named.assistantLevel) throw new Error("That Role is not available on Assistants");
  const tier = named.tier === "owner" || named.tier === "admin" ? "admin" : named.tier === "editor" ? "editor" : "viewer";
  return { role: tier, roleId: named.id };
}

/** Mirrors org_roles_normalize's refusals and ordering. */
function mockCheckedCapabilities(capabilities: readonly string[]): string[] {
  const unknown = capabilities.find((id) => !isCapability(id));
  if (unknown) throw new Error(`Unknown capability ${unknown}`);
  if (capabilities.some(isOwnerOnlyCapability)) throw new Error("That capability belongs to the Owner role alone");
  return orderCapabilities(capabilities);
}

function mockAssertRoleName(organizationId: string, name: string): void {
  const wanted = name.trim().toLowerCase();
  for (const role of getStore().orgRoles.values()) {
    if (role.organizationId === organizationId && role.name.trim().toLowerCase() === wanted) {
      throw new Error('duplicate key value violates unique constraint "org_roles_org_name_idx"');
    }
  }
}

export const mockDb: Db = {
  // --- Organizations & membership (single demo org) -------------------

  async getCurrentOrg() {
    return { organization: getStore().organization, role: DEMO_MEMBER.role };
  },

  async listOrganizations() {
    return [getStore().organization];
  },

  async getOrganizationBrand(organizationId) {
    const { organization } = getStore();
    return organization.id === organizationId ? toOrganizationBrand(organization) : null;
  },

  async getInviteBrand(token) {
    const invite = [...getStore().invites.values()].find((item) => item.token === token);
    return invite ? mockDb.getOrganizationBrand(invite.organizationId) : null;
  },

  async createOrganization() {
    return DEMO_ORG.id;
  },

  async updateOrganization(_organizationId, patch) {
    const store = getStore();
    store.organization = {
      ...store.organization,
      ...(patch.name !== undefined ? { name: patch.name } : {}),
      ...(patch.logoUrl !== undefined ? { logoUrl: patch.logoUrl } : {}),
      ...(patch.branding !== undefined ? { branding: patch.branding } : {}),
      ...(patch.requireTwoFactor !== undefined ? { requireTwoFactor: patch.requireTwoFactor } : {}),
      ...(patch.traceRetentionDays !== undefined
        ? { traceRetentionDays: patch.traceRetentionDays }
        : {}),
      ...(patch.transcriptRetentionDays !== undefined
        ? { transcriptRetentionDays: patch.transcriptRetentionDays }
        : {}),
      ...(patch.messageRetentionDays !== undefined
        ? { messageRetentionDays: patch.messageRetentionDays }
        : {}),
      ...(patch.improvementRetentionDays !== undefined
        ? { improvementRetentionDays: patch.improvementRetentionDays }
        : {}),
      ...(patch.auditRetentionDays !== undefined
        ? { auditRetentionDays: patch.auditRetentionDays }
        : {}),
    };
    return store.organization;
  },

  async getProfile() {
    return getStore().profiles.get(DEMO_MEMBER.userId) ?? null;
  },

  async updateProfile(patch: ProfilePatch) {
    const store = getStore();
    const current = store.profiles.get(DEMO_MEMBER.userId) ?? {
      userId: DEMO_MEMBER.userId,
      email: DEMO_MEMBER.email,
      username: "",
      firstName: "",
      lastName: "",
      avatarUrl: null,
    };
    const updated: Profile = {
      ...current,
      ...(patch.username !== undefined ? { username: patch.username } : {}),
      ...(patch.firstName !== undefined ? { firstName: patch.firstName } : {}),
      ...(patch.lastName !== undefined ? { lastName: patch.lastName } : {}),
      ...(patch.avatarUrl !== undefined ? { avatarUrl: patch.avatarUrl } : {}),
      ...(patch.sidebarPreferences !== undefined ? { sidebarPreferences: patch.sidebarPreferences } : {}),
      ...(patch.dashboardPreferences !== undefined ? { dashboardPreferences: patch.dashboardPreferences } : {}),
      ...(patch.presenceVisible !== undefined ? { presenceVisible: patch.presenceVisible } : {}),
    };
    store.profiles.set(DEMO_MEMBER.userId, updated);
    const member = store.members.get(DEMO_MEMBER.userId);
    if (member) {
      store.members.set(DEMO_MEMBER.userId, {
        ...member,
        username: updated.username,
        firstName: updated.firstName,
        lastName: updated.lastName,
        avatarUrl: updated.avatarUrl,
      });
    }
    return updated;
  },

  async acceptInvite(token) {
    // The same refusals `accept_invite` raises, in the same order.
    const store = getStore();
    const invite = [...store.invites.values()].find((item) => item.token === token);
    if (!invite) throw new Error("This invitation is not valid or was already used");
    const refusal = inviteRefusal(invite, DEMO_MEMBER.email, new Date());
    if (refusal === "expired") {
      throw new Error("This invitation has expired. Ask an admin of the organization to send it again");
    }
    if (refusal === "wrong_email") throw new Error("This invitation is for another email address");
    store.invites.delete(invite.id);
    return invite.organizationId;
  },

  async previewInvite(token) {
    const invite = [...getStore().invites.values()].find((item) => item.token === token);
    if (!invite) return null;
    const expiresAt = invite.expiresAt ?? inviteExpiry(new Date(invite.createdAt)).toISOString();
    return {
      organizationName: DEMO_ORG.name,
      email: invite.email,
      roleName: invite.roleName ?? roleLabel(invite.role),
      expiresAt,
      expired: isInviteExpired({ expiresAt }, new Date()),
    };
  },

  async listMembers() {
    return [...getStore().members.values()].map((member) => {
      const role = mockMemberRole(member);
      return { assistantScope: "all" as const, ...member, roleId: role?.id ?? null, roleName: role?.name ?? roleLabel(member.role) };
    });
  },

  async getMemberRole(_orgId, userId) {
    return getStore().members.get(userId)?.role ?? null;
  },

  async getMemberGrant(organizationId, userId) {
    const member = getStore().members.get(userId);
    if (!member || getStore().organization.id !== organizationId) return null;
    const role = mockMemberRole(member);
    return {
      role: member.role,
      roleId: role?.id ?? null,
      roleName: role?.name ?? roleLabel(member.role),
      // As supabase.ts: no Role row reads as the ladder Role's defaults.
      capabilities: role ? [...role.capabilities] : capabilitiesForLadderRole(member.role),
    } satisfies MemberGrant;
  },

  async updateMemberRole(organizationId, userId, roleId) {
    const store = getStore();
    const member = store.members.get(userId);
    const role = mockAssignableRole(organizationId, roleId);
    if (member) store.members.set(userId, { ...member, role: role.tier, roleId: role.id, roleName: role.name });
  },

  async listOrgRoles(organizationId) {
    const store = getStore();
    const count = (ids: Iterable<string | null | undefined>, id: string) => [...ids].filter((item) => item === id).length;
    return [...store.orgRoles.values()]
      .filter((role) => role.organizationId === organizationId)
      .map((role) => ({
        ...role,
        memberCount: count([...store.members.values()].map((member) => mockMemberRole(member)?.id), role.id),
        apiKeyCount: count([...store.apiKeys.values()].filter((key) => !key.revokedAt).map((key) => key.roleId), role.id),
        inviteCount: count([...store.invites.values()].map((invite) => invite.roleId), role.id),
        assistantGrantCount: count([...store.assistantAccess.values()].map((row) => row.roleId), role.id),
      }))
      .sort(compareOrgRoles);
  },

  async setRoleDefaults(organizationId, defaults) {
    const store = getStore();
    const pick = (id: string | undefined, check: (role: OrgRole) => boolean, message: string) => {
      if (!id) return undefined;
      const role = store.orgRoles.get(id);
      if (!role || role.organizationId !== organizationId) throw new Error("Role not found");
      if (!check(role)) throw new Error(message);
      return role;
    };
    const member = pick(defaults.memberRoleId, (role) => role.key !== "owner" && role.organizationLevel, "The invitation default must be a Role offered Organization-wide, not Owner");
    const assistant = pick(defaults.assistantRoleId, (role) => role.assistantLevel, "The Assistant default must be a Role offered on Assistants");
    for (const [id, role] of store.orgRoles) {
      if (role.organizationId !== organizationId) continue;
      store.orgRoles.set(id, {
        ...role,
        memberDefault: member ? id === member.id : role.memberDefault,
        assistantDefault: assistant ? id === assistant.id : role.assistantDefault,
      });
    }
  },

  async createOrgRole(organizationId, input) {
    const store = getStore();
    const now = new Date().toISOString();
    const capabilities = mockCheckedCapabilities(input.capabilities);
    mockAssertRoleName(organizationId, input.name);
    const role: OrgRole = {
      id: `role-${shortId()}`,
      organizationId,
      key: null,
      name: input.name,
      description: input.description,
      capabilities,
      organizationLevel: input.organizationLevel,
      assistantLevel: input.assistantLevel,
      tier: roleTierFor(capabilities),
      memberCount: 0,
      apiKeyCount: 0,
      inviteCount: 0,
      assistantGrantCount: 0,
      memberDefault: false,
      assistantDefault: false,
      createdAt: now,
      updatedAt: now,
    };
    store.orgRoles.set(role.id, role);
    return role;
  },

  async updateOrgRole(organizationId, roleId, patch) {
    const store = getStore();
    const current = store.orgRoles.get(roleId);
    if (!current || current.organizationId !== organizationId) throw new Error("Role not found");
    // Mirrors org_roles_normalize: Owner stays as seeded.
    if (current.key === "owner") return current;
    if (patch.name !== undefined && patch.name.trim().toLowerCase() !== current.name.trim().toLowerCase()) {
      mockAssertRoleName(organizationId, patch.name);
    }
    const capabilities = patch.capabilities ? mockCheckedCapabilities(patch.capabilities) : current.capabilities;
    // Mirrors org_roles_guard_assistant_level and org_roles_guard_defaults.
    if (patch.assistantLevel === false && [...store.assistantAccess.values()].some((row) => row.roleId === roleId)) {
      throw new Error("This Role is given on Assistants; move those assignments first");
    }
    if (patch.organizationLevel === false && current.memberDefault) {
      throw new Error("The invitation default must be a Role offered Organization-wide, not Owner");
    }
    if (patch.assistantLevel === false && current.assistantDefault) {
      throw new Error("The Assistant default must be a Role offered on Assistants");
    }
    const next: OrgRole = {
      ...current,
      ...patch,
      capabilities,
      tier: roleTierFor(capabilities),
      updatedAt: new Date().toISOString(),
    };
    store.orgRoles.set(roleId, next);
    // Mirrors org_roles_propagate_tier.
    for (const [id, member] of store.members) {
      if (mockMemberRole(member)?.id === roleId) store.members.set(id, { ...member, role: next.tier, roleId, roleName: next.name });
    }
    for (const invite of store.invites.values()) if (invite.roleId === roleId) invite.role = next.tier;
    for (const key of store.apiKeys.values()) if (key.roleId === roleId) key.role = next.tier;
    for (const row of store.assistantAccess.values()) {
      if (row.roleId === roleId) row.role = next.tier === "owner" || next.tier === "admin" ? "admin" : next.tier === "editor" ? "editor" : "viewer";
    }
    return next;
  },

  async deleteOrgRole(organizationId, roleId) {
    const store = getStore();
    const role = store.orgRoles.get(roleId);
    if (!role || role.organizationId !== organizationId || role.key) return false;
    const held =
      [...store.members.values()].some((member) => mockMemberRole(member)?.id === roleId) ||
      [...store.assistantAccess.values()].some((row) => row.roleId === roleId) ||
      [...store.invites.values()].some((invite) => invite.roleId === roleId) ||
      [...store.apiKeys.values()].some((key) => key.roleId === roleId && !key.revokedAt);
    if (held) throw new Error("update or delete on table \"org_roles\" violates foreign key constraint");
    return store.orgRoles.delete(roleId);
  },

  async leaveOrganization(orgId, userId, entry) {
    const member = getStore().members.get(userId);
    if (!member || getStore().organization.id !== orgId) throw new Error("Member not found");
    if (member.role === "owner" && [...getStore().members.values()].filter(row => row.role === "owner").length <= 1) throw new Error("The Organization must keep an Owner");
    let auditRecorded = true;
    try { await mockDb.recordAuditEntry({ ...entry, organizationId: orgId, memberId: userId }); } catch { auditRecorded = false; }
    await mockDb.removeMember(orgId, userId);
    return { auditRecorded };
  },

  async removeMember(orgId, userId) {
    const store = getStore();
    store.members.delete(userId);
    for (const schedule of store.exportSchedules.values()) if (schedule.organizationId === orgId) {
      schedule.recipientMemberIds = schedule.recipientMemberIds.filter(id => id !== userId);
      if (!schedule.recipientMemberIds.length) schedule.enabled = false;
    }
    // Mirrors organization_members_remove_memory (20260927160000): the
    // departed Member's User-layer document goes, history with it.
    for (const [id, doc] of store.memoryDocuments) {
      if (doc.organizationId !== orgId || doc.memberId !== userId) continue;
      store.memoryDocuments.delete(id);
      for (const [entryId, entry] of store.memoryDocumentEntries) {
        if (entry.documentId === id) store.memoryDocumentEntries.delete(entryId);
      }
    }
    // Mirrors organization_members_remove_shares (20261230120000).
    for (const [id, share] of store.conversationShares) {
      if (share.organizationId === orgId && share.memberId === userId) store.conversationShares.delete(id);
    }
    // Mirrors organization_members_unassign_conversations (20261227140000).
    for (const conversation of [...store.conversations.values()]) {
      if (conversation.triage?.assigneeMemberId !== userId || !conversation.assistantId) continue;
      if (store.assistants.get(conversation.assistantId)?.organizationId !== orgId) continue;
      await storeTriaged(store, conversation, {
        ...conversation,
        triage: { ...conversation.triage, assigneeMemberId: null },
      });
    }
    // Mirrors organization_members_unassign_tasks (20261009100000, #1047).
    for (const [id, task] of store.tasks) {
      if (task.organizationId === orgId && task.assigneeMemberId === userId) {
        store.tasks.set(id, { ...task, assigneeMemberId: null });
      }
    }
  },

  async listInvites() {
    return [...getStore().invites.values()];
  },

  async createInvite(organizationId, roleId, email) {
    const role = mockAssignableRole(organizationId, roleId);
    const invite: Invite = {
      id: shortId(),
      organizationId,
      email: email ?? "",
      role: role.tier,
      roleId: role.id,
      roleName: role.name,
      token: shortId() + shortId(),
      createdAt: new Date().toISOString(),
      expiresAt: inviteExpiry(new Date()).toISOString(),
    };
    getStore().invites.set(invite.id, invite);
    return invite;
  },

  async revokeInvite(inviteId) {
    getStore().invites.delete(inviteId);
  },

  async renewInvite(inviteId) {
    const invite = getStore().invites.get(inviteId);
    if (!invite) return null;
    invite.expiresAt = inviteExpiry(new Date()).toISOString();
    return { ...invite };
  },

  // --- Organization API keys (#618) --------------------------------------

  async listApiKeys(organizationId) {
    return [...getStore().apiKeys.values()]
      .filter((key) => key.organizationId === organizationId)
      .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1))
      .map(({ secretHash: _secretHash, ...apiKey }) => apiKey);
  },

  async createApiKey(organizationId, input: OrgApiKeyInput) {
    const stored: OrgApiKey & { secretHash: string } = {
      id: shortId(),
      organizationId,
      name: input.name,
      secretHint: input.secretHint,
      role: mockAssignableRole(organizationId, input.roleId).tier,
      roleId: input.roleId,
      roleName: mockAssignableRole(organizationId, input.roleId).name,
      createdBy: input.createdBy,
      createdAt: new Date().toISOString(),
      lastUsedAt: null,
      revokedAt: null,
      secretHash: input.secretHash,
    };
    getStore().apiKeys.set(stored.id, stored);
    const { secretHash: _secretHash, ...apiKey } = stored;
    return apiKey;
  },

  async revokeApiKey(keyId) {
    const key = getStore().apiKeys.get(keyId);
    if (key && !key.revokedAt) key.revokedAt = new Date().toISOString();
  },

  async deleteRevokedApiKey(keyId) {
    const key = getStore().apiKeys.get(keyId);
    return Boolean(key?.revokedAt) && getStore().apiKeys.delete(keyId);
  },

  async getApiKeyByHash(secretHash) {
    for (const stored of getStore().apiKeys.values()) {
      if (stored.secretHash === secretHash) {
        const { secretHash: _secretHash, ...apiKey } = stored;
        const role = stored.roleId ? getStore().orgRoles.get(stored.roleId) : undefined;
        return role ? { ...apiKey, roleCapabilities: [...role.capabilities] } : apiKey;
      }
    }
    return null;
  },

  async touchApiKeyLastUsed(keyId) {
    const key = getStore().apiKeys.get(keyId);
    if (key) key.lastUsedAt = new Date().toISOString();
  },

  // --- Assistants -------------------------------------------------------

  async listAssistants(organizationId) {
    return [...getStore().assistants.values()]
      .filter((a) => a.organizationId === organizationId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  },

  async listAssistantsPage(organizationId, input) {
    return pageById(
      [...getStore().assistants.values()].filter(
        (assistant) => assistant.organizationId === organizationId
      ),
      input
    );
  },

  async listAssistantShellSummaries(organizationId) {
    return (await mockDb.listAssistants(organizationId)).map((assistant) => ({
      id: assistant.id,
      title: assistant.title,
      nickname: assistant.nickname,
      brandColor: assistant.style.brandColor ?? null,
      avatarUrl: assistant.avatarUrl ?? null,
    }));
  },

  async getAssistant(id) {
    return getStore().assistants.get(id) ?? null;
  },

  async createAssistant(organizationId, input: AssistantInput) {
    const now = new Date().toISOString();
    const assistant: Assistant = {
      id: shortId(),
      organizationId,
      title: input.title,
      nickname: input.nickname ?? input.title,
      description: input.description ?? "",
      welcomeMessage: DEFAULT_WELCOME_MESSAGE,
      aiDisclaimer: DEFAULT_AI_DISCLAIMER,
      suggestedQuestions: [],
      quickReplies: [],
      answeringStyle: "",
      simplifiedThinking: false,
      chatLauncherEnabled: true,
      modelProvider: "google",
      modelId: "gemini-3.5-flash",
      style: input.style ?? {},
      allowedDomains: [],
      helpDeskSettings: {},
      tools: {},
      requireSignIn: false,
      createdAt: now,
      updatedAt: now,
    };
    const store = getStore();
    store.assistants.set(assistant.id, assistant);
    DEFAULT_FLOWS.forEach((f, i) => {
      const id = shortId();
      store.flows.set(id, {
        id,
        assistantId: assistant.id,
        position: i,
        trigger: "message",
        triggerSettings: {},
        conditionLogic: "any",
        conditions: [],
        actionSettings: {},
        ...f,
      });
    });
    return assistant;
  },

  async updateAssistant(id, patch: AssistantPatch) {
    const store = getStore();
    const current = store.assistants.get(id);
    if (!current) throw new Error(`Assistant ${id} not found`);
    const updated: Assistant = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    store.assistants.set(id, updated);
    return updated;
  },

  async deleteAssistant(id) {
    const store = getStore();
    // The schema's cascade reaches the Assistant's Conversations, and the
    // legal-hold trigger refuses a held one there too.
    for (const conversation of store.conversations.values()) {
      if (conversation.assistantId === id) refuseHeldConversationDelete(conversation);
    }
    for (const conversation of [...store.conversations.values()]) if (conversation.assistantId === id) dropConversation(store, conversation.id);
    store.assistants.delete(id);
    for (const [key, row] of store.emailAddresses) if (row.assistantId === id) store.emailAddresses.delete(key);
    for (const [fid, f] of store.flows) {
      if (f.assistantId === id) store.flows.delete(fid);
    }
    for (const [key, link] of store.assistantSources) {
      if (link.assistantId === id) store.assistantSources.delete(key);
    }
  },

  async listAssistantAccess(assistantId) {
    const store = getStore();
    return [...store.assistantAccess.values()]
      .filter((a) => a.assistantId === assistantId)
      .sort((a, b) => a.grantedAt.localeCompare(b.grantedAt))
      .map((a) => {
        const member = store.members.get(a.userId);
        return {
          userId: a.userId,
          email: member?.email ?? "",
          username: member?.username ?? null,
          firstName: member?.firstName ?? null,
          lastName: member?.lastName ?? null,
          avatarUrl: member?.avatarUrl ?? null,
          role: a.role,
          roleId: a.roleId ?? null,
          ...(a.roleId ? { roleName: store.orgRoles.get(a.roleId)?.name } : {}),
          grantedAt: a.grantedAt,
          grantedBy: a.grantedBy,
        } satisfies AssistantAccessEntry;
      });
  },

  async setAssistantAccess(assistantId, userId, role, roleId) {
    getStore().assistantAccess.set(`${assistantId}:${userId}`, {
      assistantId,
      userId,
      ...mockAccessRow(role, roleId),
      grantedAt: new Date().toISOString(),
      grantedBy: DEMO_MEMBER.userId,
    });
  },

  async clearAssistantAccess(assistantId, userId) {
    getStore().assistantAccess.delete(`${assistantId}:${userId}`);
  },

  async listMemberAssistantAccess(organizationId, userId) {
    const store = getStore();
    return [...store.assistantAccess.values()]
      .filter((row) => row.userId === userId && store.assistants.get(row.assistantId)?.organizationId === organizationId)
      .map((row) => ({
        assistantId: row.assistantId,
        role: row.role,
        roleId: row.roleId ?? null,
        ...(row.roleId ? { roleName: store.orgRoles.get(row.roleId)?.name } : {}),
      }));
  },

  async getMemberAssistantGrant(organizationId, userId, assistantId) {
    const store = getStore();
    const member = store.members.get(userId);
    if (!member || store.organization.id !== organizationId) return null;
    const row = store.assistantAccess.get(`${assistantId}:${userId}`);
    const role = row?.roleId ? store.orgRoles.get(row.roleId) : undefined;
    return {
      role: member.role,
      scope: member.assistantScope ?? "all",
      override: row ? { role: row.role, capabilities: role ? [...role.capabilities] : null } : null,
    };
  },

  async setMemberAssistantScope(organizationId, userId, scope, access) {
    // Mirrors public.set_member_assistant_scope (20261104132000).
    const store = getStore();
    const member = store.members.get(userId);
    if (!member) throw new Error("not a member of this organization");
    if (member.role === "owner" && scope === "selected") {
      throw new Error("an owner always has access to every assistant");
    }
    store.members.set(userId, { ...member, assistantScope: scope });
    for (const [key, row] of store.assistantAccess) {
      if (row.userId === userId && store.assistants.get(row.assistantId)?.organizationId === organizationId) {
        store.assistantAccess.delete(key);
      }
    }
    for (const row of access) {
      if (store.assistants.get(row.assistantId)?.organizationId !== organizationId) continue;
      store.assistantAccess.set(`${row.assistantId}:${userId}`, {
        assistantId: row.assistantId,
        userId,
        ...mockAccessRow(row.role, row.roleId),
        grantedAt: new Date().toISOString(),
        grantedBy: DEMO_MEMBER.userId,
      });
    }
  },

  async listFlows(assistantId) {
    return sortFlows(
      [...getStore().flows.values()].filter((f) => f.assistantId === assistantId)
    );
  },

  async getFlow(id) {
    return getStore().flows.get(id) ?? null;
  },

  async createFlow(assistantId, input: FlowInput) {
    const store = getStore();
    const siblings = [...store.flows.values()].filter(
      (f) => f.assistantId === assistantId && !f.isDefault
    );
    const flow: Flow = {
      id: shortId(),
      assistantId,
      name: input.name,
      description: input.description ?? "",
      builtIn: false,
      enabled: true,
      position: siblings.length,
      trigger: input.trigger ?? "message",
      triggerSettings: input.triggerSettings ?? {},
      conditionLogic: input.conditionLogic ?? "any",
      conditions: input.conditions ?? [],
      actions: input.actions ?? ["search_knowledge"],
      actionSettings: input.actionSettings ?? {},
      customMessage: input.customMessage ?? "",
      isDefault: false,
    };
    store.flows.set(flow.id, flow);
    return flow;
  },

  async updateFlow(id, patch: FlowPatch) {
    const store = getStore();
    const current = store.flows.get(id);
    if (!current) throw new Error(`Flow ${id} not found`);
    const updated: Flow = { ...current, ...patch };
    if (patch.enabled === false) {
      updated.continuationEpoch = (current.continuationEpoch ?? 0) + 1;
      stopMockContinuations(current.assistantId, id, "Flow disabled");
    }
    store.flows.set(id, updated);
    return updated;
  },

  async deleteFlow(id) {
    const flow = getStore().flows.get(id);
    if (flow) stopMockContinuations(flow.assistantId, id, "Flow deleted");
    getStore().flows.delete(id);
  },

  async reorderFlows(assistantId, orderedIds) {
    const store = getStore();
    orderedIds.forEach((id, i) => {
      const flow = store.flows.get(id);
      if (flow && flow.assistantId === assistantId && !flow.isDefault) {
        store.flows.set(id, { ...flow, position: i });
      }
    });
  },

  // --- Help desks ---------------------------------------------------------

  async listHelpDesks(organizationId) {
    return [...getStore().helpDesks.values()]
      .filter((d) => d.organizationId === organizationId)
      .sort((a, b) => a.name.localeCompare(b.name));
  },

  async getHelpDesk(id) {
    return getStore().helpDesks.get(id) ?? null;
  },

  async createHelpDesk(organizationId, input) {
    const now = new Date().toISOString();
    const desk: HelpDesk = {
      id: shortId(),
      organizationId,
      name: input.name,
      description: input.description ?? "",
      autoGenerateImprovements: false,
      ticketingIntegration: null,
      ticketingTarget: null,
      firstReplyTargetMinutes: null,
      solveTargetMinutes: null,
      targetBusinessHoursId: null,
      createdAt: now,
      updatedAt: now,
    };
    getStore().helpDesks.set(desk.id, desk);
    return desk;
  },

  async updateHelpDesk(id, patch) {
    const store = getStore();
    const current = store.helpDesks.get(id);
    if (!current) throw new Error(`Help desk ${id} not found`);
    const updated: HelpDesk = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    store.helpDesks.set(id, updated);
    return updated;
  },

  async deleteHelpDesk(id) {
    const store = getStore();
    store.helpDesks.delete(id);
    for (const [cid, channel] of store.supportChannels) {
      if (channel.helpDeskId === id) store.supportChannels.delete(cid);
    }
    for (const [tid, ticket] of store.escalationTickets) {
      if (ticket.helpDeskId === id) store.escalationTickets.delete(tid);
    }
    for (const [key, target] of store.responseTargets) {
      if (target.helpDeskId === id) store.responseTargets.set(key, { ...target, helpDeskId: null });
    }
  },

  async listSupportChannels(helpDeskId) {
    return [...getStore().supportChannels.values()]
      .filter((c) => c.helpDeskId === helpDeskId)
      .sort((a, b) => a.position - b.position);
  },

  async createSupportChannel(helpDeskId, input) {
    const store = getStore();
    const siblings = [...store.supportChannels.values()].filter(
      (c) => c.helpDeskId === helpDeskId
    );
    const now = new Date().toISOString();
    const channel: SupportChannel = {
      id: shortId(),
      helpDeskId,
      kind: input.kind,
      name: input.name,
      position: siblings.length,
      enabled: true,
      config: input.config ?? {},
      formTitle: input.formTitle ?? "Send us a message",
      form: input.form ?? [],
      confirmationMessage: input.confirmationMessage ?? "",
      conversationData: input.conversationData ?? defaultChannelConversationData(),
      availability: input.availability ?? defaultChannelAvailability(),
      createdAt: now,
      updatedAt: now,
    };
    store.supportChannels.set(channel.id, channel);
    return channel;
  },

  async updateSupportChannel(id, patch) {
    const store = getStore();
    const current = store.supportChannels.get(id);
    if (!current) throw new Error(`Support channel ${id} not found`);
    const updated: SupportChannel = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    store.supportChannels.set(id, updated);
    return updated;
  },

  async deleteSupportChannel(id) {
    const store = getStore();
    store.supportChannels.delete(id);
    for (const [tid, ticket] of store.escalationTickets) {
      if (ticket.channelId === id) store.escalationTickets.delete(tid);
    }
  },

  async reorderSupportChannels(helpDeskId, orderedIds) {
    const store = getStore();
    orderedIds.forEach((id, i) => {
      const channel = store.supportChannels.get(id);
      if (channel && channel.helpDeskId === helpDeskId) {
        store.supportChannels.set(id, { ...channel, position: i });
      }
    });
  },

  async setTicketingIntegration(helpDeskId, input) {
    const store = getStore();
    const current = store.helpDesks.get(helpDeskId);
    if (!current) throw new Error(`Help desk ${helpDeskId} not found`);
    const integration: TicketingIntegration = {
      id: shortId(),
      platform: input.platform,
      name: input.name,
      connectedAt: new Date().toISOString(),
      config: input.config,
    };
    const updated: HelpDesk = {
      ...current,
      ticketingIntegration: integration,
      updatedAt: new Date().toISOString(),
    };
    store.helpDesks.set(helpDeskId, updated);
    return updated;
  },

  async clearTicketingIntegration(helpDeskId) {
    const store = getStore();
    const current = store.helpDesks.get(helpDeskId);
    if (!current) throw new Error(`Help desk ${helpDeskId} not found`);
    const updated: HelpDesk = {
      ...current,
      ticketingIntegration: null,
      ticketingTarget: null,
      updatedAt: new Date().toISOString(),
    };
    store.helpDesks.set(helpDeskId, updated);
    return updated;
  },

  async setTicketingTarget(helpDeskId, target) {
    const store = getStore();
    const current = store.helpDesks.get(helpDeskId);
    if (!current) throw new Error(`Help desk ${helpDeskId} not found`);
    const updated: HelpDesk = {
      ...current,
      ticketingTarget: structuredClone(target),
      updatedAt: new Date().toISOString(),
    };
    store.helpDesks.set(helpDeskId, updated);
    return updated;
  },

  async recordAuditEntry(entry) {
    const id = crypto.randomUUID();
    getStore().auditEntries.set(id, { ...entry, id, createdAt: new Date().toISOString() });
  },
  async listAuditEntries(organizationId, filter) {
    const oldest = filter.order === "oldest";
    const system = filter.memberId === AUDIT_SYSTEM_ACTOR;
    const cursorAt = oldest ? filter.after : filter.before;
    const cursorId = oldest ? filter.afterId : filter.beforeId;
    const pastCursor = (row: { createdAt: string; id: string }) =>
      !cursorAt ||
      (oldest ? row.createdAt > cursorAt : row.createdAt < cursorAt) ||
      (row.createdAt === cursorAt && Boolean(cursorId) && (oldest ? row.id > cursorId! : row.id < cursorId!));
    const newestFirst = (a: { createdAt: string; id: string }, b: { createdAt: string; id: string }) =>
      b.createdAt.localeCompare(a.createdAt) || (a.id === b.id ? 0 : a.id < b.id ? 1 : -1);
    return [...getStore().auditEntries.values()]
      .filter(
        (row) =>
          row.organizationId === organizationId &&
          (!filter.memberId || (system ? row.memberId === null : row.memberId === filter.memberId)) &&
          (!filter.domain || row.operation.split(".")[0] === filter.domain) &&
          (!filter.operations?.length || filter.operations.includes(row.operation)) &&
          (!filter.from || row.createdAt >= filter.from) &&
          (!filter.to || row.createdAt <= filter.to) &&
          pastCursor(row)
      )
      .sort((a, b) => (oldest ? -newestFirst(a, b) : newestFirst(a, b)))
      .slice(0, Math.min(1000, Math.max(1, filter.limit ?? 100)))
      .map((row) => ({ targetLabel: null, targetDetail: null, changes: {}, ...row }));
  },

  async getSourceUsage(organizationId, now) {
    const store = getStore();
    const assistants = [...store.assistants.values()].filter(row => row.organizationId === organizationId);
    const assistantIds = new Set(assistants.map(row => row.id));
    const sourceIds = [...store.sources.values()].filter(row => store.collections.get(row.collectionId)?.organizationId === organizationId).map(row => row.id);
    return sourceUsage({ sourceIds, assistants, conversations: [...store.conversations.values()].filter(row => row.assistantId && assistantIds.has(row.assistantId)), messages: [...store.messages.values()], now: new Date(now) });
  },

  async setDocumentReview(organizationId, input) {
    const store = getStore();
    const concept = await this.getConcept(input.documentId);
    if (!concept || store.collections.get(concept.collectionId)?.organizationId !== organizationId) throw new Error("Document not found");
    const role = await this.getMemberRole(organizationId, input.memberId);
    if (!role || !["owner", "admin", "editor"].includes(role)) throw new Error("Forbidden");
    const result = { ...concept, frontmatter: documentReview(concept.frontmatter, input.memberId, input.reviewed, new Date().toISOString()) };
    store.concepts.set(concept.id, result);
    return result;
  },

  async saveBusinessHours(organizationId, id, input) {
    const store = getStore();
    const current = id ? store.businessHours.get(id) : null;
    if (id && (!current || current.organizationId !== organizationId)) throw new Error("Business hours not found");
    const now = new Date().toISOString();
    const schedule: import("@agent-hub/core").BusinessHours = { ...structuredClone(input), id: id ?? shortId(), organizationId, createdAt: current?.createdAt ?? now, updatedAt: now };
    if (schedule.isDefault) for (const row of store.businessHours.values()) if (row.organizationId === organizationId) store.businessHours.set(row.id, { ...row, isDefault: false, updatedAt: now });
    store.businessHours.set(schedule.id, schedule);
    const rows = [...store.businessHours.values()].filter(row => row.organizationId === organizationId).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    if (!rows.some(row => row.isDefault)) store.businessHours.set(rows[0].id, { ...rows[0], isDefault: true });
    return structuredClone(store.businessHours.get(schedule.id)!);
  },
  async deleteBusinessHours(organizationId, id) {
    const store = getStore();
    const current = store.businessHours.get(id);
    if (!current || current.organizationId !== organizationId) throw new Error("Business hours not found");
    const assistants = new Set([...store.assistants.values()].filter(row => row.organizationId === organizationId).map(row => row.id));
    const refers = (flow: Flow) => branchCalendarIds(flow).includes(id) || flow.conditions.some(condition => condition.kind === "schedule" && condition.mode === "business_hours" && condition.businessHoursId === id);
    const labels = [...store.supportChannels.values()].filter(channel => store.helpDesks.get(channel.helpDeskId)?.organizationId === organizationId && channel.availability.mode === "business_hours" && channel.availability.businessHoursId === id).map(channel => `Channel ${channel.name}`);
    for (const flow of store.flows.values()) if (assistants.has(flow.assistantId) && refers(flow)) labels.push(`Flow ${flow.name}`);
    for (const desk of store.helpDesks.values()) if (desk.organizationId === organizationId && desk.targetBusinessHoursId === id) labels.push(`Help desk ${desk.name}`);
    const latest = new Map<string, Publication>();
    for (const publication of store.publications.values()) if (assistants.has(publication.assistantId) && publication.version > (latest.get(publication.assistantId)?.version ?? 0)) latest.set(publication.assistantId, publication);
    for (const publication of latest.values()) for (const flow of publication.config.flows) if (refers(flow)) labels.push(`Published Flow ${flow.name}`);
    for (const item of store.trash.values()) {
      if (item.organizationId !== organizationId || item.expiresAt <= new Date().toISOString()) continue;
      // Like the SQL: only an Assistant's latest version counts.
      const versions = item.rows.filter((row) => row.map === "publications").map((row) => row.value as Publication);
      const newest = versions.sort((a, b) => b.version - a.version)[0];
      const held = item.rows.filter((row) => ["flows", "supportChannels", "helpDesks"].includes(row.map)).map((row) => row.value);
      if (JSON.stringify([held, newest?.config ?? null]).includes(`"${id}"`)) labels.push(`${item.name} in the Trash`);
    }
    if (labels.length) throw new Error(`Business hours is used by: ${[...new Set(labels)].sort().join(", ")}`);
    store.businessHours.delete(id);
    const remaining = [...store.businessHours.values()].filter(row => row.organizationId === organizationId).sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id));
    if (remaining.length && !remaining.some(row => row.isDefault)) store.businessHours.set(remaining[0].id, { ...remaining[0], isDefault: true, updatedAt: new Date().toISOString() });
  },
  async setDefaultTimezone(organizationId, timezone) {
    const store = getStore();
    if (store.organization.id !== organizationId) throw new Error("Organization not found");
    new Intl.DateTimeFormat("en", { timeZone: timezone });
    store.organization = { ...store.organization, defaultTimezone: timezone };
  },

  async createMcpServerConnection(organizationId, input) {
    const now = new Date().toISOString();
    const connection = { id: shortId(), organizationId, name: input.name, url: input.url, tools: structuredClone(input.tools), revision: 1, createdAt: now, updatedAt: now };
    getStore().mcpServerConnections.set(connection.id, connection);
    if (input.encryptedToken) getStore().mcpServerTokens.set(connection.id, input.encryptedToken);
    return structuredClone(connection);
  },
  async compareAndSetMcpTools(organizationId, serverId, revision, tools) {
    const current = getStore().mcpServerConnections.get(serverId);
    if (!current || current.organizationId !== organizationId || current.revision !== revision) return null;
    const updated = { ...current, tools: structuredClone(tools), revision: revision + 1, updatedAt: new Date().toISOString() };
    getStore().mcpServerConnections.set(serverId, updated);
    return structuredClone(updated);
  },
  async getMcpServerToken(serverId) {
    return getStore().mcpServerConnections.has(serverId) ? getStore().mcpServerTokens.get(serverId) ?? null : null;
  },

  async createOutboundWebhookSubscription(organizationId, input) {
    const now = new Date().toISOString();
    const subscription: import("@agent-hub/core").OutboundWebhookSubscription = {
      id: shortId(), organizationId, name: input.name, url: input.url,
      eventTypes: [...input.eventTypes], paused: false, createdAt: now, updatedAt: now,
    };
    getStore().outboundWebhookSubscriptions.set(subscription.id, subscription);
    getStore().outboundWebhookSecrets.set(subscription.id, input.encryptedSecret);
    return structuredClone(subscription);
  },

  async getOutboundWebhookSecret(subscriptionId) {
    if (!getStore().outboundWebhookSubscriptions.has(subscriptionId)) return null;
    return getStore().outboundWebhookSecrets.get(subscriptionId) ?? null;
  },

  async queueOutboundWebhookEvent(organizationId, event, subscriptionId) {
    if (event.organizationId !== organizationId) throw new Error("Webhook event Organization mismatch");
    const store = getStore();
    for (const subscription of store.outboundWebhookSubscriptions.values()) {
      if (subscription.organizationId !== organizationId || subscription.paused ||
        (subscriptionId ? subscription.id !== subscriptionId : !subscription.eventTypes.includes(event.type))) continue;
      if ([...store.webhookDeliveries.values()].some((row) => row.subscriptionId === subscription.id && row.event.id === event.id)) continue;
      const id = shortId();
      store.webhookDeliveries.set(id, {
        id, organizationId, subscriptionId: subscription.id, event: structuredClone(event),
        attempts: 0, status: "queued", lastStatusCode: null, lastAttemptAt: null, createdAt: new Date().toISOString(),
      });
      await mockDb.createBackgroundJob({ organizationId, kind: "deliver_outbound_webhook", payload: { deliveryId: id }, maxAttempts: 40 });
    }
  },

  async recordWebhookDeliveryAttempt(input) {
    const store = getStore();
    const job = store.backgroundJobs.get(input.jobId);
    const delivery = store.webhookDeliveries.get(input.deliveryId);
    if (!delivery || !job || job.leaseToken !== input.leaseToken || job.status !== "running" || job.payload.deliveryId !== delivery.id) return false;
    store.webhookDeliveries.set(delivery.id, { ...delivery, attempts: job.attempts, status: input.status, lastStatusCode: input.statusCode, lastAttemptAt: input.now });
    return true;
  },

  async getEscalationTicket(organizationId, idempotencyKey) {
    const ticket = [...getStore().escalationTickets.values()].find(
      (row) => row.organizationId === organizationId && row.idempotencyKey === idempotencyKey
    );
    return ticket ? structuredClone(ticket) : null;
  },

  async claimEscalationTicket(input) {
    const store = getStore();
    const now = new Date();
    const existing = [...store.escalationTickets.values()].find(
      (row) =>
        row.organizationId === input.organizationId &&
        row.idempotencyKey === input.idempotencyKey
    );
    if (!existing) {
      const ticket: EscalationTicket = {
        id: shortId(),
        ...input,
        status: "pending",
        ticket: null,
        error: null,
        createdAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      store.escalationTickets.set(ticket.id, ticket);
      return { ticket: structuredClone(ticket), claimed: true };
    }
    // Neither provider offers an idempotency key. A lost response or a
    // crashed process does not prove the write failed, so a key is never reclaimed.
    return { ticket: structuredClone(existing), claimed: false };
  },

  async settleEscalationTicket(id, outcome) {
    const store = getStore();
    const current = store.escalationTickets.get(id);
    if (!current || current.status !== "pending") return;
    store.escalationTickets.set(
      id,
      outcome.status === "filed"
        ? { ...current, status: "filed", ticket: structuredClone(outcome.ticket), error: null, updatedAt: new Date().toISOString() }
        : { ...current, status: "failed", error: outcome.error, updatedAt: new Date().toISOString() }
    );
  },

  // --- Widget SSO connections -------------------------------------------

  async getSsoConnection(organizationId) {
    return getStore().ssoConnections.get(organizationId) ?? null;
  },

  async getSsoClientSecret(organizationId) {
    return getStore().ssoSecrets.get(organizationId) ?? null;
  },

  async getSsoConnectionPublic(organizationId) {
    const current = getStore().ssoConnections.get(organizationId);
    return current ? { provider: current.provider } : null;
  },

  async setSsoConnection(organizationId, input) {
    const store = getStore();
    const now = new Date().toISOString();
    const existing = store.ssoConnections.get(organizationId);
    // One connection per org: replace wholesale, resetting validation.
    const connection: SsoConnection = {
      id: existing?.id ?? shortId(),
      organizationId,
      provider: input.provider,
      config: input.config,
      hasClientSecret:
        input.encryptedSecret === undefined
          ? (existing?.hasClientSecret ?? false)
          : input.encryptedSecret !== null,
      validationStatus: "unvalidated",
      validatedAt: null,
      // Preserve first-connected time across rotations (matches the SQL upsert).
      connectedAt: existing?.connectedAt ?? now,
      updatedAt: now,
    };
    store.ssoConnections.set(organizationId, connection);
    if (input.encryptedSecret !== undefined) {
      store.ssoSecrets.set(organizationId, input.encryptedSecret);
    }
    return connection;
  },

  async setSsoConnectionValidation(organizationId, status) {
    const store = getStore();
    const current = store.ssoConnections.get(organizationId);
    if (!current)
      throw new Error(`SSO connection for org ${organizationId} not found`);
    const updated: SsoConnection = {
      ...current,
      validationStatus: status,
      validatedAt: status === "unvalidated" ? null : new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };
    store.ssoConnections.set(organizationId, updated);
    return updated;
  },

  async clearSsoConnection(organizationId) {
    getStore().ssoConnections.delete(organizationId);
    getStore().ssoSecrets.delete(organizationId);
  },

  // --- Crawler connections -----------------------------------------------

  async getCrawlerConnection(organizationId, provider) {
    return (
      getStore().crawlerConnections.get(`${organizationId}:${provider}`) ?? null
    );
  },

  async setCrawlerConnection(organizationId, input) {
    const store = getStore();
    const key = `${organizationId}:${input.provider}`;
    const existing = store.crawlerConnections.get(key);
    const now = new Date().toISOString();
    // One per (org, provider): a rotation replaces the token, keeps the id.
    const connection: CrawlerConnection = {
      id: existing?.id ?? shortId(),
      organizationId,
      provider: input.provider,
      encryptedToken: input.encryptedToken,
      tokenHint: input.tokenHint,
      accountId: input.accountId ?? "",
      createdBy: input.createdBy ?? null,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    store.crawlerConnections.set(key, connection);
    return connection;
  },

  async deleteCrawlerConnection(organizationId, provider) {
    getStore().crawlerConnections.delete(`${organizationId}:${provider}`);
  },

  // --- API integrations (spec #559) --------------------------------------

  async getApiIntegration(assistantId) {
    return getStore().apiIntegrations.get(assistantId) ?? null;
  },

  async setApiIntegration(input) {
    const store = getStore();
    const now = new Date().toISOString();
    const existing = store.apiIntegrations.get(input.assistantId);
    const integration: ApiIntegration = {
      assistantId: input.assistantId,
      organizationId: input.organizationId,
      name: input.name,
      baseUrl: input.baseUrl,
      authType: input.authType,
      authHeaderName: input.authHeaderName ?? "",
      authUsername: input.authUsername ?? "",
      // Omitted keeps the stored credential (matches the SQL upsert, which
      // leaves the column out of the row entirely); null clears it.
      encryptedCredential:
        input.encryptedCredential === undefined
          ? (existing?.encryptedCredential ?? null)
          : input.encryptedCredential,
      endpoints: input.endpoints,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    store.apiIntegrations.set(input.assistantId, integration);
    return integration;
  },

  async deleteApiIntegration(assistantId) {
    getStore().apiIntegrations.delete(assistantId);
  },

  // --- Provider connections ---------------------------------------------

  async listProviderConnections(organizationId) {
    const store = getStore();
    const chosen = store.embeddingConnections.get(organizationId) ?? null;
    return [...store.connections.values()]
      .filter((c) => c.organizationId === organizationId)
      .map((c) => ({ ...c, preferredForEmbedding: c.id === chosen }));
  },

  async setEmbeddingConnectionId(organizationId, connectionId) {
    const store = getStore();
    if (connectionId) {
      const connection = store.connections.get(connectionId);
      if (!connection || connection.organizationId !== organizationId) {
        throw new Error("connection does not belong to this organization");
      }
      store.embeddingConnections.set(organizationId, connectionId);
    } else {
      store.embeddingConnections.delete(organizationId);
    }
  },

  async createProviderConnection(organizationId, input) {
    const connection: ProviderConnection = {
      id: shortId(),
      organizationId,
      type: input.type,
      provider: input.provider,
      displayName: input.displayName ?? "",
      encryptedKey: input.encryptedKey ?? null,
      keyHint: input.keyHint ?? "",
      config: input.config ?? {},
      createdBy: input.createdBy ?? null,
      createdAt: new Date().toISOString(),
      // A new connection never silently becomes the embedding choice.
      preferredForEmbedding: false,
    };
    getStore().connections.set(connection.id, connection);
    return connection;
  },

  async deleteProviderConnection(id) {
    const store = getStore();
    const connection = store.connections.get(id);
    store.connections.delete(id);
    // Mirrors the FK's `on delete set null`: losing the chosen connection
    // returns the org to the automatic embedding order (#437).
    if (connection && store.embeddingConnections.get(connection.organizationId) === id) {
      store.embeddingConnections.delete(connection.organizationId);
    }
  },

  // --- Knowledge (OKF collections) ------------------------------------------

  async listOrgCollections(organizationId) {
    return [...getStore().collections.values()]
      .filter((c) => c.organizationId === organizationId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  },

  async listCollections(assistantId) {
    // Derived membership (PRD #726 contract): the Collections holding
    // Sources linked to this Assistant.
    const store = getStore();
    const collectionIds = new Set<string>();
    for (const link of store.assistantSources.values()) {
      if (link.assistantId !== assistantId) continue;
      const source = store.sources.get(link.sourceId);
      if (source) collectionIds.add(source.collectionId);
    }
    return [...store.collections.values()]
      .filter((c) => collectionIds.has(c.id))
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  },

  async getCollection(id) {
    return getStore().collections.get(id) ?? null;
  },

  async getOrgLibraryCollection(organizationId) {
    return getStore().collections.get(`org-library-${organizationId}`) ?? null;
  },

  async getOrCreateOrgLibraryCollection(organizationId) {
    const store = getStore();
    const id = `org-library-${organizationId}`;
    const existing = store.collections.get(id);
    if (existing) return existing;
    const collection: KnowledgeCollection = {
      id,
      organizationId,
      name: "Knowledge Library",
      description: "Organization-wide knowledge added from the Knowledge hub",
      createdAt: new Date().toISOString(),
    };
    store.collections.set(id, collection);
    return collection;
  },

  async createCollection(assistantId, input) {
    const store = getStore();
    const collection: KnowledgeCollection = {
      id: shortId(),
      organizationId: store.assistants.get(assistantId)?.organizationId ?? "",
      name: input.name,
      description: input.description ?? "",
      createdAt: new Date().toISOString(),
    };
    store.collections.set(collection.id, collection);
    return collection;
  },

  async listSources(collectionId) {
    return [...getStore().sources.values()]
      .filter((s) => s.collectionId === collectionId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  },

  async createSource(input) {
    const store = getStore();
    const now = new Date().toISOString();
    const source: Source = {
      id: input.id ?? shortId(),
      collectionId: input.collectionId,
      name: input.name,
      kind: input.kind,
      status: "processing",
      error: "",
      config: input.config ?? {},
      recrawlSchedule: input.recrawlSchedule ?? "never",
      lastCrawledAt: null,
      originalObjectPath: input.originalObjectPath ?? null,
      activeGenerationId: crypto.randomUUID(),
      createdAt: now,
      updatedAt: now,
    };
    store.sources.set(source.id, source);
    // No implicit link: callers (the ops layer) link Assistants explicitly,
    // mirroring the supabase adapter (PRD #726 contract).
    return source;
  },

  async updateSource(id, patch) {
    const store = getStore();
    const source = store.sources.get(id);
    if (source)
      store.sources.set(id, {
        ...source,
        ...patch,
        updatedAt: new Date().toISOString(),
      });
  },

  async getSource(id) {
    return getStore().sources.get(id) ?? null;
  },

  async createApplicationOAuthNonce(input) {
    getStore().applicationOAuthNonces.set(input.nonce, {
      organizationId: input.organizationId,
      memberId: input.memberId,
      expiresAt: input.expiresAt,
      consumedAt: null,
    });
  },

  async consumeApplicationOAuthNonce(input) {
    const current = getStore().applicationOAuthNonces.get(input.nonce);
    if (
      !current ||
      current.consumedAt ||
      current.organizationId !== input.organizationId ||
      current.memberId !== input.memberId ||
      current.expiresAt <= input.consumedAt
    ) {
      return false;
    }
    getStore().applicationOAuthNonces.set(input.nonce, {
      ...current,
      consumedAt: input.consumedAt,
    });
    return true;
  },

  async listApplicationConnections(organizationId) {
    return [...getStore().applicationConnections.values()]
      .filter((connection) => connection.organizationId === organizationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((connection) => ({ ...connection, sealedCredentials: "" }));
  },

  async getApplicationConnection(id) {
    return getStore().applicationConnections.get(id) ?? null;
  },

  async listSlackWorkspaceConnections(teamId) {
    return [...getStore().applicationConnections.values()]
      .filter((row) => row.provider === "slack" && row.providerAccountId === teamId)
      .map((row) => ({ ...row, sealedCredentials: "" }));
  },

  async getSafeApplicationConnection(id) {
    const connection = getStore().applicationConnections.get(id);
    return connection ? { ...connection, sealedCredentials: "" } : null;
  },

  async createApplicationConnection(input) {
    const now = new Date().toISOString();
    const owner = resolveApplicationConnectionOwner(
      input.provider,
      input.ownerMemberId
    );
    const connection: ApplicationConnection = {
      id: shortId(),
      organizationId: input.organizationId,
      ...owner,
      provider: input.provider,
      name: input.name,
      status: "connected",
      sealedCredentials: input.sealedCredentials,
      scopes: input.scopes ?? [],
      providerAccountId: input.providerAccountId ?? null,
      metadata: input.metadata ?? {},
      error: "",
      lastConnectedAt: now,
      createdAt: now,
      updatedAt: now,
    };
    getStore().applicationConnections.set(connection.id, connection);
    return connection;
  },

  async updateApplicationConnection(id, patch) {
    const store = getStore();
    const current = store.applicationConnections.get(id);
    if (!current) return;
    store.applicationConnections.set(id, {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
  },

  async deleteApplicationConnection(id) {
    const store = getStore();
    store.applicationConnections.delete(id);
    for (const applicationImport of [...store.applicationImports.values()]) {
      if (applicationImport.connectionId === id) {
        await mockDb.deleteApplicationImport(applicationImport.id);
      }
    }
  },

  async listApplicationImports(organizationId) {
    return [...getStore().applicationImports.values()]
      .filter((applicationImport) => applicationImport.organizationId === organizationId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  async getApplicationImport(id) {
    return getStore().applicationImports.get(id) ?? null;
  },

  async acquireApplicationImportSync(id, organizationId) {
    const store = getStore();
    const current = store.applicationImports.get(id);
    if (
      !current ||
      current.organizationId !== organizationId ||
      !current.enabled
    ) {
      return null;
    }
    const acquired: ApplicationImport = {
      ...current,
      status: "syncing",
      error: "",
      updatedAt: new Date().toISOString(),
    };
    store.applicationImports.set(id, acquired);
    return acquired;
  },

  async createApplicationImport(input) {
    const now = new Date().toISOString();
    const applicationImport: ApplicationImport = {
      id: shortId(),
      organizationId: input.organizationId,
      connectionId: input.connectionId,
      collectionId: input.collectionId,
      name: input.name,
      config: input.config ?? {},
      cadence: input.cadence ?? "manual",
      enabled: input.enabled ?? true,
      status: "idle",
      checkpoint: {},
      error: "",
      lastSyncedAt: null,
      nextSyncAt: null,
      reservedBytes: 0,
      assistantIds: [...new Set(input.assistantIds ?? [])],
      createdAt: now,
      updatedAt: now,
    };
    getStore().applicationImports.set(applicationImport.id, applicationImport);
    return applicationImport;
  },

  async updateApplicationImport(id, patch) {
    const store = getStore();
    const current = store.applicationImports.get(id);
    if (!current) return;
    if (patch.config !== undefined && current.status === "syncing") {
      throw new Error(
        "Wait for the current synchronization before editing this Import"
      );
    }
    if (patch.resetSources) {
      const removedAt = new Date().toISOString();
      for (const [key, mapping] of store.applicationSources) {
        if (mapping.importId !== id || !mapping.sourceId) continue;
        await mockDb.deleteSource(mapping.sourceId);
        store.applicationSources.set(key, {
          ...mapping,
          sourceId: null,
          removedAt,
          updatedAt: removedAt,
        });
      }
    }
    const { resetSources: _resetSources, ...storedPatch } = patch;
    store.applicationImports.set(id, {
      ...current,
      ...storedPatch,
      assistantIds:
        patch.assistantIds === undefined
          ? current.assistantIds
          : [...new Set(patch.assistantIds)],
      reservedBytes: patch.resetSources ? 0 : current.reservedBytes,
      updatedAt: new Date().toISOString(),
    });
    if (patch.assistantIds !== undefined) {
      for (const mapping of store.applicationSources.values()) {
        if (mapping.importId === id && mapping.sourceId) {
          await mockDb.setSourceAssistantLinks(mapping.sourceId, patch.assistantIds);
        }
      }
    }
  },

  async deleteApplicationImport(id) {
    const store = getStore();
    store.applicationImports.delete(id);
    for (const [key, mapping] of store.applicationSources) {
      if (mapping.importId !== id) continue;
      store.applicationSources.delete(key);
      if (mapping.sourceId) await mockDb.deleteSource(mapping.sourceId);
    }
    for (const [key, run] of store.applicationSyncRuns) {
      if (run.importId === id) store.applicationSyncRuns.delete(key);
    }
  },

  async listDueApplicationImports(now, limit) {
    const nowMs = new Date(now).getTime();
    return [...getStore().applicationImports.values()]
      .filter(
        (applicationImport) =>
          applicationImport.enabled &&
          (applicationImport.status === "syncing" ||
            (applicationImport.cadence === "daily" &&
              (!applicationImport.nextSyncAt ||
                new Date(applicationImport.nextSyncAt).getTime() <= nowMs)))
      )
      .sort((a, b) =>
        (a.nextSyncAt ?? "").localeCompare(b.nextSyncAt ?? "")
      )
      .slice(0, limit);
  },

  async listApplicationSources(importId) {
    return [...getStore().applicationSources.values()]
      .filter((mapping) => mapping.importId === importId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
  },

  async upsertApplicationSource(input) {
    const store = getStore();
    const key = `${input.importId}:${input.remoteId}`;
    const now = new Date().toISOString();
    const current = store.applicationSources.get(key);
    const mapping: ApplicationSource = {
      id: current?.id ?? shortId(),
      importId: input.importId,
      sourceId: input.sourceId,
      remoteId: input.remoteId,
      canonicalUrl: input.canonicalUrl ?? null,
      revision: input.revision ?? null,
      contentHash: input.contentHash,
      contentBytes: input.contentBytes ?? 0,
      remoteMimeType: input.remoteMimeType ?? null,
      remoteUpdatedAt: input.remoteUpdatedAt ?? null,
      lastSeenAt: input.lastSeenAt,
      removedAt: null,
      createdAt: current?.createdAt ?? now,
      updatedAt: now,
    };
    store.applicationSources.set(key, mapping);
    return mapping;
  },

  async reserveApplicationKnowledgeBytes(input) {
    const store = getStore();
    const target = store.applicationImports.get(input.importId);
    if (
      !target ||
      target.organizationId !== input.organizationId ||
      !target.enabled
    ) {
      return false;
    }
    const otherBytes = [...store.applicationImports.values()]
      .filter(
        (item) =>
          item.organizationId === input.organizationId &&
          item.id !== input.importId
      )
      .reduce((sum, item) => sum + item.reservedBytes, 0);
    if (otherBytes + input.projectedBytes > input.limitBytes) return false;
    store.applicationImports.set(input.importId, {
      ...target,
      reservedBytes: input.projectedBytes,
      updatedAt: new Date().toISOString(),
    });
    return true;
  },

  async syncApplicationSourceAssistantScope(importId, sourceId) {
    const applicationImport = getStore().applicationImports.get(importId);
    if (!applicationImport) throw new Error("Application Import not found");
    await mockDb.setSourceAssistantLinks(sourceId, applicationImport.assistantIds);
  },

  async markApplicationSourceRemoved(importId, remoteId, removedAt) {
    const store = getStore();
    const key = `${importId}:${remoteId}`;
    const mapping = store.applicationSources.get(key);
    if (!mapping) return;
    store.applicationSources.set(key, {
      ...mapping,
      removedAt,
      updatedAt: new Date().toISOString(),
    });
  },

  async recordApplicationSyncRun(importId, input) {
    const run: ApplicationSyncRun = { id: shortId(), importId, ...input };
    getStore().applicationSyncRuns.set(run.id, run);
    return run;
  },

  async listApplicationOperationalState(organizationId) {
    const imports = await mockDb.listApplicationImports(organizationId);
    return Promise.all(
      imports.map(async (applicationImport) => ({
        importId: applicationImport.id,
        lastRun:
          [...getStore().applicationSyncRuns.values()]
            .filter((run) => run.importId === applicationImport.id)
            .sort((a, b) => b.startedAt.localeCompare(a.startedAt))[0] ?? null,
        sourceCount: (await mockDb.listApplicationSources(applicationImport.id))
          .filter((mapping) => mapping.sourceId).length,
      }))
    );
  },

  async getApplicationHealthSummary(organizationId) {
    const connections = await mockDb.listApplicationConnections(organizationId);
    const imports = await mockDb.listApplicationImports(organizationId);
    return {
      connected: connections.filter((item) => item.status === "connected").length,
      pending: connections.filter((item) => item.status === "pending").length,
      attention:
        connections.filter((item) => ["error", "reauthorization_required"].includes(item.status)).length +
        imports.filter((item) => item.status === "error").length,
      syncing: imports.filter((item) => item.status === "syncing").length,
      ready: imports.filter((item) => item.status === "ready").length,
    };
  },

  async createBackgroundJob(input) {
    if (input.id) {
      const existing = getStore().backgroundJobs.get(input.id);
      if (existing) return existing;
    }
    const now = new Date().toISOString();
    const payload = input.payload;
    const source = input.sourceId
      ? getStore().sources.get(input.sourceId)
      : null;
    const sourceCollection = source
      ? getStore().collections.get(source.collectionId)
      : null;
    const payloadCollection =
      typeof payload.collectionId === "string"
        ? getStore().collections.get(payload.collectionId)
        : null;
    const payloadSource =
      typeof payload.sourceId === "string"
        ? getStore().sources.get(payload.sourceId)
        : null;
    const payloadSourceCollection = payloadSource
      ? getStore().collections.get(payloadSource.collectionId)
      : null;
    const payloadAssistant =
      typeof payload.assistantId === "string"
        ? getStore().assistants.get(payload.assistantId)
        : null;
    const payloadConcept =
      typeof payload.conceptId === "string"
        ? getStore().concepts.get(payload.conceptId)
        : null;
    const payloadConceptCollection = payloadConcept
      ? getStore().collections.get(payloadConcept.collectionId)
      : null;
    const improvement =
      typeof payload.improvementId === "string"
        ? getStore().improvements.get(payload.improvementId)
        : null;
    const conversation =
      typeof payload.conversationId === "string"
        ? getStore().conversations.get(payload.conversationId)
        : null;
    const message =
      typeof payload.messageId === "string"
        ? getStore().messages.get(payload.messageId)
        : null;
    const messageConversation = message
      ? getStore().conversations.get(message.conversationId)
      : null;
    const payloadTeammate =
      typeof payload.teammateId === "string"
        ? getStore().teammates.get(payload.teammateId)
        : null;
    const conversationOrganization = (
      item: Conversation | null | undefined
    ) =>
      item?.assistantId
        ? getStore().assistants.get(item.assistantId)?.organizationId
        : item?.teammateId
          ? getStore().teammates.get(item.teammateId)?.organizationId
          : undefined;
    if (input.sourceId && !source)
      throw new Error("Background job Source not found");
    if (typeof payload.collectionId === "string" && !payloadCollection)
      throw new Error("Background job Collection not found");
    if (typeof payload.improvementId === "string" && !improvement)
      throw new Error("Background job Improvement not found");
    if (typeof payload.conversationId === "string" && !conversation)
      throw new Error("Background job Conversation not found");
    if (typeof payload.sourceId === "string" && !payloadSource)
      throw new Error("Background job payload Source not found");
    if (typeof payload.assistantId === "string" && !payloadAssistant)
      throw new Error("Background job Assistant not found");
    if (typeof payload.conceptId === "string" && !payloadConcept)
      throw new Error("Background job Concept not found");
    if (typeof payload.messageId === "string" && !message)
      throw new Error("Background job Message not found");
    if (typeof payload.teammateId === "string" && !payloadTeammate)
      throw new Error("Background job Teammate not found");
    if (input.sourceId && payloadSource && input.sourceId !== payloadSource.id)
      throw new Error("Background job Source references disagree");
    if (
      payloadSource &&
      typeof payload.collectionId === "string" &&
      payloadSource.collectionId !== payload.collectionId
    ) throw new Error("Background job Source belongs to another Collection");
    if (
      payloadConcept &&
      typeof payload.collectionId === "string" &&
      payloadConcept.collectionId !== payload.collectionId
    ) throw new Error("Background job Concept belongs to another Collection");
    if (
      message &&
      typeof payload.conversationId === "string" &&
      message.conversationId !== payload.conversationId
    ) throw new Error("Background job Message belongs to another Conversation");
    if (
      payloadTeammate &&
      conversation &&
      conversation.teammateId !== payloadTeammate.id
    ) throw new Error("Background job Conversation belongs to another Teammate");
    if (
      improvement &&
      message &&
      ![...getStore().improvementMessages.values()].some(
        (link) =>
          link.improvementId === improvement.id && link.messageId === message.id
      )
    ) throw new Error("Background job Message is not linked to Improvement");
    const referencedOrganizations = [
      typeof payload.organizationId === "string" ? payload.organizationId : null,
      sourceCollection?.organizationId,
      payloadCollection?.organizationId,
      payloadSourceCollection?.organizationId,
      payloadAssistant?.organizationId,
      payloadConceptCollection?.organizationId,
      improvement?.organizationId,
      conversationOrganization(conversation),
      conversationOrganization(messageConversation),
      payloadTeammate?.organizationId,
    ].filter((value): value is string => Boolean(value));
    if (new Set(referencedOrganizations).size > 1) {
      throw new Error("Background job references cross Organization boundaries");
    }
    const referencedOrganization = referencedOrganizations[0];
    if (
      input.organizationId &&
      referencedOrganization &&
      input.organizationId !== referencedOrganization
    ) {
      throw new Error("Background job references cross Organization boundaries");
    }
    const organizationId = input.organizationId ?? referencedOrganization;
    if (!organizationId) throw new Error("Background job organization could not be resolved");
    const job: BackgroundJob = {
      id: input.id ?? shortId(),
      organizationId,
      kind: input.kind,
      sourceId: input.sourceId ?? null,
      status: "queued",
      payload,
      attempts: 0,
      maxAttempts: input.maxAttempts ?? 3,
      nextRunAt: input.nextRunAt ?? now,
      lockedAt: null,
      lockedBy: null,
      leaseToken: null,
      error: "",
      createdAt: now,
      updatedAt: now,
    };
    getStore().backgroundJobs.set(job.id, job);
    return job;
  },

  async stageSourceIngestJob(input) {
    const store = getStore();
    for (const [id, job] of store.backgroundJobs) {
      if (
        job.kind === "ingest_source" &&
        job.sourceId === input.sourceId &&
        (job.status === "queued" || job.status === "running")
      ) {
        store.backgroundJobs.set(id, {
          ...job,
          status: "failed",
          error: "Superseded by a newer Source revision",
          lockedAt: null,
          lockedBy: null,
          leaseToken: null,
        });
      }
    }
    const version = stageMockIngestPayload(store, input.sourceId, input.rawText);
    await this.createBackgroundJob({
      kind: "ingest_source",
      sourceId: input.sourceId,
      payload: {
        kind: "ingest_source",
        assistantId: input.assistantId,
        collectionId: input.collectionId,
        sourceId: input.sourceId,
        payloadVersion: version,
      },
    });
    return version;
  },

  async upgradeLegacySourceIngestJob(input) {
    const store = getStore();
    const job = store.backgroundJobs.get(input.jobId);
    if (
      !job ||
      job.status !== "running" ||
      job.leaseToken !== input.leaseToken ||
      job.sourceId !== input.sourceId
    ) {
      return null;
    }
    const version = stageMockIngestPayload(store, input.sourceId, input.rawText);
    store.backgroundJobs.set(input.jobId, {
      ...job,
      payload: {
        kind: "ingest_source",
        assistantId: input.assistantId,
        collectionId: input.collectionId,
        sourceId: input.sourceId,
        payloadVersion: version,
      },
      updatedAt: input.now,
    });
    return version;
  },

  async getSourceIngestPayload(sourceId, version) {
    const payloads = [...getStore().sourceIngestPayloads.entries()]
      .filter(([key]) => key.startsWith(`${sourceId}:`))
      .map(([, payload]) => payload)
      .filter((payload) => version === undefined || payload.version === version)
      .sort((a, b) => b.version - a.version);
    const payload = payloads[0];
    return payload
      ? { version: payload.version, rawText: payload.rawText, drafts: payload.drafts }
      : null;
  },

  async initializeSourceIngestAttempt(input) {
    const job = getStore().backgroundJobs.get(input.jobId);
    if (!holdsIngestLease(job, input)) {
      return null;
    }
    const key = `${input.sourceId}:${input.version}`;
    const payload = getStore().sourceIngestPayloads.get(key);
    if (!payload) throw new Error("Ingest payload not found");
    if (!payload.drafts) {
      const source = getStore().sources.get(input.sourceId);
      if (!source) throw new Error("Ingest Source not found");
      payload.drafts = structuredClone(input.drafts);
      payload.generationId = crypto.randomUUID();
      payload.expectedActiveGenerationId = source.activeGenerationId;
      payload.cursor = 0;
    }
    return {
      drafts: structuredClone(payload.drafts),
      generationId: payload.generationId!,
      expectedActiveGenerationId: payload.expectedActiveGenerationId!,
      cursor: payload.cursor,
    };
  },

  async checkpointSourceIngestCursor(input) {
    const job = getStore().backgroundJobs.get(input.jobId);
    const payload = getStore().sourceIngestPayloads.get(
      `${input.sourceId}:${input.version}`
    );
    if (
      !holdsIngestLease(job, input) ||
      !payload ||
      payload.generationId !== input.generationId ||
      input.cursor < payload.cursor
    ) {
      return false;
    }
    payload.cursor = input.cursor;
    return true;
  },

  async commitSourceIngestGeneration(input) {
    const job = getStore().backgroundJobs.get(input.jobId);
    if (!holdsIngestLease(job, input)) {
      return false;
    }
    return this.commitSourceKnowledgeGeneration({
      sourceId: input.sourceId,
      expectedActiveGenerationId: input.expectedActiveGenerationId,
      generationId: input.generationId,
    });
  },

  async listBackgroundJobsForSource(sourceId, kind) {
    return [...getStore().backgroundJobs.values()]
      .filter((job) => job.sourceId === sourceId && (!kind || job.kind === kind))
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  },

  async claimBackgroundJobs(input) {
    const store = getStore();
    const claimed: BackgroundJob[] = [];
    const eligible = [...store.backgroundJobs.values()].filter((job) => {
      if (job.kind !== input.kind) return false;
      const queuedAndDue = job.status === "queued" && job.nextRunAt <= input.now;
      const runningAndStale =
        job.status === "running" && Boolean(job.lockedAt) && job.lockedAt! <= input.staleBefore;
      return queuedAndDue || runningAndStale;
    });
    const groups = new Map<string, BackgroundJob[]>();
    for (const job of eligible) {
      const tenant = job.organizationId;
      const group = groups.get(tenant) ?? [];
      group.push(job);
      groups.set(job.organizationId, group);
    }
    for (const group of groups.values()) {
      group.sort((a, b) =>
        (a.status === "queued" ? a.nextRunAt : a.lockedAt!)
          .localeCompare(b.status === "queued" ? b.nextRunAt : b.lockedAt!)
      );
    }
    const ordered: BackgroundJob[] = [];
    for (let position = 0; ordered.length < eligible.length; position += 1) {
      for (const group of groups.values()) if (group[position]) ordered.push(group[position]);
    }
    for (const job of ordered) {
      if (claimed.length >= input.limit) break;
      const updated: BackgroundJob = {
        ...job,
        status: "running",
        attempts:
          job.status === "running" && job.attempts >= job.maxAttempts
            ? job.attempts
            : job.attempts + 1,
        lockedAt: input.now,
        lockedBy: input.workerId,
        leaseToken: crypto.randomUUID(),
        error: "",
        updatedAt: input.now,
      };
      store.backgroundJobs.set(job.id, updated);
      claimed.push(updated);
    }
    return claimed;
  },

  async claimTerminalBackgroundJobs(input) {
    const store = getStore();
    const claimed: BackgroundJob[] = [];
    for (const job of store.backgroundJobs.values()) {
      const terminalLease =
        job.kind === input.kind &&
        job.status === "running" &&
        Boolean(job.lockedAt) &&
        job.lockedAt! <= input.staleBefore &&
        job.attempts >= job.maxAttempts;
      if (!terminalLease) continue;
      if (claimed.length >= Math.max(input.limit, 0)) break;
      const updated: BackgroundJob = {
        ...job,
        error: "Worker lease expired after final attempt",
        lockedAt: input.now,
        lockedBy: input.workerId,
        leaseToken: crypto.randomUUID(),
        updatedAt: input.now,
      };
      store.backgroundJobs.set(job.id, updated);
      claimed.push(updated);
    }
    return claimed;
  },

  async checkpointBackgroundJob(input) {
    const job = getStore().backgroundJobs.get(input.id);
    if (!job || job.status !== "running" || job.leaseToken !== input.leaseToken) return false;
    getStore().backgroundJobs.set(input.id, { ...job, payload: input.payload });
    return true;
  },

  async settleBackgroundJob(input) {
    const store = getStore();
    const job = store.backgroundJobs.get(input.id);
    if (
      !job ||
      job.status !== "running" ||
      job.leaseToken !== input.leaseToken
    ) {
      return false;
    }
    store.backgroundJobs.set(input.id, {
      ...job,
      status: input.outcome.status,
      error: "error" in input.outcome ? input.outcome.error : "",
      nextRunAt:
        input.outcome.status === "queued"
          ? input.outcome.nextRunAt
          : job.nextRunAt,
      lockedAt: null,
      lockedBy: null,
      leaseToken: null,
      updatedAt: input.now,
    });
    return true;
  },

  async settleApplicationSyncJobSuccess(input) {
    const store = getStore();
    const job = store.backgroundJobs.get(input.id);
    if (
      !job ||
      job.status !== "running" ||
      job.leaseToken !== input.leaseToken
    ) {
      return false;
    }
    try {
      store.backgroundJobs.set(input.id, {
        ...job,
        status: "succeeded",
        error: "",
        lockedAt: null,
        lockedBy: null,
        leaseToken: null,
        updatedAt: input.now,
      });
      const applicationImport = store.applicationImports.get(input.importId);
      if (applicationImport?.enabled && applicationImport.status === "syncing") {
        await this.createApplicationSyncJobIfAbsent({
          importId: input.importId,
          organizationId: input.organizationId,
          nextRunAt: input.now,
          maxConcurrent: input.maxConcurrent,
        });
      }
    } catch (error) {
      store.backgroundJobs.set(input.id, job);
      throw error;
    }
    return true;
  },

  async renewBackgroundJobLease(input) {
    const store = getStore();
    const job = store.backgroundJobs.get(input.id);
    if (!job || job.status !== "running" || job.leaseToken !== input.leaseToken) {
      return false;
    }
    store.backgroundJobs.set(input.id, {
      ...job,
      lockedAt: input.now,
      updatedAt: input.now,
    });
    return true;
  },

  async claimApiIdempotency(input) {
    const store = getStore();
    for (const [key, row] of store.apiIdempotency) {
      if (row.status === "completed" && row.expiresAt <= input.now) {
        store.apiIdempotency.delete(key);
      }
    }
    const mapKey = `${input.scope}\n${input.key}`;
    const existing = store.apiIdempotency.get(mapKey);
    if (existing) {
      if (existing.requestHash !== input.requestHash) return { status: "conflict" };
      if (existing.status === "completed") {
        return {
          status: "completed",
          responseStatus: existing.responseStatus!,
          responseBody: existing.responseBody!,
          contentType: existing.contentType!,
        };
      }
      if (existing.lockedAt > input.staleBefore) return { status: "running" };
    }
    const leaseToken = crypto.randomUUID();
    store.apiIdempotency.set(mapKey, {
      requestHash: input.requestHash,
      status: "running",
      leaseToken,
      lockedAt: input.now,
      expiresAt: input.expiresAt,
      responseStatus: null,
      responseBody: null,
      contentType: null,
    });
    return { status: "claimed", leaseToken };
  },

  async completeApiIdempotency(input) {
    const mapKey = `${input.scope}\n${input.key}`;
    const row = getStore().apiIdempotency.get(mapKey);
    if (!row || row.status !== "running" || row.leaseToken !== input.leaseToken) {
      return false;
    }
    getStore().apiIdempotency.set(mapKey, {
      ...row,
      status: "completed",
      leaseToken: null,
      responseStatus: input.responseStatus,
      responseBody: input.responseBody,
      contentType: input.contentType,
    });
    return true;
  },

  async getWorkQueueHealth(now) {
    const store = getStore();
    type Health = {
      due: number;
      running: number;
      scheduled: number;
      failed: number;
      oldestDueAt: string | null;
    };
    const empty = (): Health => ({
      due: 0,
      running: 0,
      scheduled: 0,
      failed: 0,
      oldestDueAt: null,
    });
    const backgroundJobs: Record<string, Health> = {};
    const organizations: Record<
      string,
      { backgroundJobs: Record<string, Health>; turnEffects: Health }
    > = {};
    for (const job of store.backgroundJobs.values()) {
      const org = (organizations[job.organizationId] ??= {
        backgroundJobs: {},
        turnEffects: empty(),
      });
      const global = (backgroundJobs[job.kind] ??= empty());
      const local = (org.backgroundJobs[job.kind] ??= empty());
      for (const health of [global, local]) {
        if (job.status === "running") health.running += 1;
        else if (job.status === "failed" || job.attempts >= job.maxAttempts) {
          health.failed += 1;
        } else if (job.nextRunAt <= now) {
          health.due += 1;
          if (!health.oldestDueAt || job.nextRunAt < health.oldestDueAt) {
            health.oldestDueAt = job.nextRunAt;
          }
        } else health.scheduled += 1;
      }
    }
    const turnEffects = empty();
    for (const effect of store.turnEffects.values()) {
      const org = (organizations[effect.organizationId] ??= {
        backgroundJobs: {},
        turnEffects: empty(),
      });
      for (const health of [turnEffects, org.turnEffects]) {
        if (effect.status === "running") health.running += 1;
        else if (effect.status === "failed") health.failed += 1;
        else if (effect.status === "pending" && effect.nextRunAt <= now) {
          health.due += 1;
          if (!health.oldestDueAt || effect.nextRunAt < health.oldestDueAt) {
            health.oldestDueAt = effect.nextRunAt;
          }
        } else if (effect.status === "pending") health.scheduled += 1;
      }
    }
    return {
      backgroundJobs,
      turnEffects,
      organizations,
    };
  },

  async sweepRuntimeLedgers(now, limit) {
    const store = getStore();
    const auditCutoff = new Date(new Date(now).getTime() - 180 * 86_400_000).toISOString();
    const staleAudit = [...store.auditEntries.values()].filter(row => row.createdAt < auditCutoff).sort((a,b) => a.createdAt.localeCompare(b.createdAt)).slice(0, Math.max(0, Math.min(limit,5000)));
    for (const entry of staleAudit) store.auditEntries.delete(entry.id);
    const cap = Math.max(0, Math.min(limit, 5000));
    let backgroundJobs = 0;
    const jobCutoff = new Date(new Date(now).getTime() - 30 * 86_400_000).toISOString();
    for (const [id, job] of [...store.backgroundJobs].sort(
      ([aId, a], [bId, b]) =>
        a.updatedAt.localeCompare(b.updatedAt) || aId.localeCompare(bId)
    )) {
      if (backgroundJobs >= cap) break;
      if (
        (job.status === "succeeded" || job.status === "failed") &&
        job.updatedAt < jobCutoff
      ) {
        store.backgroundJobs.delete(id);
        backgroundJobs += 1;
      }
    }
    let conversationTurns = 0;
    const turnCutoff = new Date(new Date(now).getTime() - 7 * 86_400_000).toISOString();
    for (const [key, turn] of [...store.conversationTurns].sort(
      ([aKey, a], [bKey, b]) =>
        a.updatedAt.localeCompare(b.updatedAt) || aKey.localeCompare(bKey)
    )) {
      if (conversationTurns >= cap) break;
      if (
        (turn.status === "completed" || turn.status === "failed") &&
        turn.updatedAt < turnCutoff
      ) {
        store.conversationTurns.delete(key);
        conversationTurns += 1;
      }
    }
    let turnEffects = 0;
    for (const [id, effect] of [...store.turnEffects].sort(
      ([aId, a], [bId, b]) =>
        a.updatedAt.localeCompare(b.updatedAt) || aId.localeCompare(bId)
    )) {
      if (turnEffects >= cap) break;
      if (
        (effect.status === "succeeded" || effect.status === "failed") &&
        effect.updatedAt < jobCutoff
      ) {
        store.turnEffects.delete(id);
        turnEffects += 1;
      }
    }
    let apiIdempotencyKeys = 0;
    for (const [key, row] of [...store.apiIdempotency].sort(
      ([aKey, a], [bKey, b]) =>
        a.expiresAt.localeCompare(b.expiresAt) || aKey.localeCompare(bKey)
    )) {
      if (apiIdempotencyKeys >= cap) break;
      if (row.expiresAt <= now) {
        store.apiIdempotency.delete(key);
        apiIdempotencyKeys += 1;
      }
    }
    const generationCutoff = new Date(
      new Date(now).getTime() - 86_400_000,
    ).toISOString();
    const generations = new Map<
      string,
      { sourceId: string; generationId: string; newestAt: string }
    >();
    for (const concept of store.concepts.values()) {
      if (!concept.sourceId || !concept.generationId) continue;
      const source = store.sources.get(concept.sourceId);
      if (!source || source.activeGenerationId === concept.generationId) continue;
      const checkpointGeneration = (
        source.config as Record<string, unknown>
      ).crawlIngestGenerationId;
      if (checkpointGeneration === concept.generationId) continue;
      const resumable = [...store.sourceIngestPayloads.values()].some(
        (payload) =>
          payload.generationId === concept.generationId &&
          [...store.backgroundJobs.values()].some(
            (job) =>
              job.sourceId === concept.sourceId &&
              job.kind === "ingest_source" &&
              (job.status === "queued" || job.status === "running"),
          ),
      );
      if (resumable) continue;
      const key = `${concept.sourceId}\n${concept.generationId}`;
      const current = generations.get(key);
      if (!current || current.newestAt < concept.createdAt) {
        generations.set(key, {
          sourceId: concept.sourceId,
          generationId: concept.generationId,
          newestAt: concept.createdAt,
        });
      }
    }
    const staleGenerations = [...generations.values()]
      .filter((generation) => generation.newestAt < generationCutoff)
      .sort(
        (a, b) =>
          a.newestAt.localeCompare(b.newestAt) ||
          a.sourceId.localeCompare(b.sourceId) ||
          a.generationId.localeCompare(b.generationId),
      )
      .slice(0, Math.min(cap, 100));
    for (const generation of staleGenerations) {
      await this.deleteSourceKnowledgeGeneration(
        generation.sourceId,
        generation.generationId,
      );
    }
    // Inbound-Flow runs: same 30-day window as the job ledger. No Conversation
    // hangs off one, so no transcript or Insights retention ever reaches it and
    // nothing else would remove a row.
    let httpFlowRuns = 0;
    for (const [id, run] of [...store.httpFlowRuns].sort(
      ([aId, a], [bId, b]) =>
        a.createdAt.localeCompare(b.createdAt) || aId.localeCompare(bId),
    )) {
      if (httpFlowRuns >= cap) break;
      if (run.createdAt < jobCutoff) {
        store.httpFlowRuns.delete(id);
        httpFlowRuns += 1;
      }
    }
    return {
      backgroundJobs,
      conversationTurns,
      turnEffects,
      apiIdempotencyKeys,
      sourceGenerations: staleGenerations.length,
      httpFlowRuns,
    };
  },

  async queueDueExportSchedules(now, limit) {
    let queued = 0;
    const schedules = [...getStore().exportSchedules.values()].filter(row => exportScheduleDue(row, new Date(now))).slice(0, limit);
    for (const schedule of schedules) {
      const slot = exportScheduleSlot(schedule, new Date(now));
      const prior = schedule.lastSlotAt;
      schedule.lastSlotAt = slot.toISOString();
      try {
        await mockDb.createExportJob(schedule.organizationId, { kind: schedule.kind, format: schedule.format, params: { ...schedule.filters, ...exportScheduleWindow(schedule, slot), name: schedule.name, scheduleId: schedule.id, scheduleSlot: slot.toISOString() } });
        queued++;
      } catch (error) { if (schedule.lastSlotAt === slot.toISOString()) schedule.lastSlotAt = prior; throw error; }
    }
    return queued;
  },

  async createExportJob(organizationId, input) {
    const now = new Date().toISOString();
    const job: ExportJob = {
      id: shortId(),
      organizationId,
      kind: input.kind,
      status: "queued",
      format: input.format,
      params: input.params,
      storagePath: null,
      error: "",
      attempts: 0,
      maxAttempts: 3,
      lockedAt: null,
      lockedBy: null,
      // The database stamps auth.uid(); the demo has one signed-in Member.
      requestedBy: input.params.scheduleId ? null : DEMO_MEMBER.userId,
      createdAt: now,
      updatedAt: now,
    };
    getStore().exportJobs.set(job.id, job);
    return job;
  },

  async listExportJobs(organizationId) {
    return [...getStore().exportJobs.values()]
      .filter((job) => job.organizationId === organizationId)
      .sort((a, b) => (a.createdAt < b.createdAt ? 1 : -1));
  },

  async getExportJob(id) {
    return getStore().exportJobs.get(id) ?? null;
  },

  async claimDueExportJobs({ workerId, now, staleBefore, limit }) {
    const store = getStore();
    const due = [...store.exportJobs.values()]
      .filter((job) => {
        const queued = job.status === "queued" && job.attempts < job.maxAttempts;
        const runningStale =
          job.status === "running" &&
          job.lockedAt !== null &&
          job.lockedAt < staleBefore;
        return queued || runningStale;
      })
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, limit);
    return due.map((job) => {
      const claimed: ExportJob = {
        ...job,
        status: "running",
        attempts: job.attempts + 1,
        lockedAt: now,
        lockedBy: workerId,
        error: "",
        updatedAt: now,
      };
      store.exportJobs.set(job.id, claimed);
      return claimed;
    });
  },

  async updateExportJob(id, patch) {
    const store = getStore();
    const job = store.exportJobs.get(id);
    if (!job) return;
    store.exportJobs.set(id, {
      ...job,
      ...patch,
      updatedAt: new Date().toISOString(),
    });
    if (patch.status === "done" && job.status !== "done" && patch.storagePath) {
      // Mirrors `notify_export_ready` (20261228133000).
      const schedule = store.exportSchedules.get(String(job.params.scheduleId));
      for (const member of await mockDb.listMembers(job.organizationId)) {
        if (member.userId !== job.requestedBy && !schedule?.recipientMemberIds.includes(member.userId)) continue;
        await insertMockNotification({ organizationId: job.organizationId, recipientId: member.userId, kind: "export_ready", exportJobId: id });
      }
    }
    if (patch.status === "done" && job.status !== "done" && patch.storagePath && typeof job.params.scheduleId === "string") await mockDb.createBackgroundJob({ id: `export-ready:${job.id}`, organizationId: job.organizationId, kind: "notify_export_ready", payload: { jobId: job.id }, maxAttempts: 5 });
  },

  async requeueExportJob(id) {
    const store = getStore();
    const job = store.exportJobs.get(id);
    if (!job) return;
    store.exportJobs.set(id, {
      ...job,
      status: "queued",
      attempts: 0,
      error: "",
      storagePath: null,
      lockedAt: null,
      lockedBy: null,
      updatedAt: new Date().toISOString(),
    });
  },

  async claimProcessingCrawlSources(input) {
    const store = getStore();
    const rows: Array<{
      sourceId: string;
      collectionId: string;
      assistantId: string;
      attemptedAt: string | null;
      createdAt: string;
    }> = [];
    for (const source of store.sources.values()) {
      if (source.status !== "processing") continue;
      if (source.kind !== "website" && source.kind !== "url") continue;
      if (!source.config.crawlRunId) continue;
      const activeClaim = store.crawlFinalizeClaims.get(source.id);
      if (activeClaim && activeClaim.now > input.staleBefore) continue;
      const collection = store.collections.get(source.collectionId);
      if (!collection) continue;
      rows.push({
        sourceId: source.id,
        collectionId: source.collectionId,
        assistantId: earliestLinkedAssistantId(store, source.id),
        attemptedAt: store.crawlFinalizeAttemptedAt.get(source.id) ?? null,
        createdAt: source.createdAt,
      });
    }
    const claimed = rows
      .sort(
        (a, b) =>
          (a.attemptedAt ?? "").localeCompare(b.attemptedAt ?? "") ||
          a.createdAt.localeCompare(b.createdAt) ||
          a.sourceId.localeCompare(b.sourceId)
      )
      .slice(0, input.limit);
    for (const row of claimed) {
      store.crawlFinalizeClaims.set(row.sourceId, {
        workerId: input.workerId,
        now: input.now,
      });
      store.crawlFinalizeAttemptedAt.set(row.sourceId, input.now);
    }
    return claimed.map(({ attemptedAt: _attemptedAt, createdAt: _createdAt, ...row }) => row);
  },

  async claimDueRecrawlSources(input) {
    const store = getStore();
    const rows: Array<{
      sourceId: string;
      collectionId: string;
      assistantId: string;
      lastCrawledAt: string;
      createdAt: string;
    }> = [];
    for (const source of store.sources.values()) {
      if (source.status !== "ready") continue;
      if (source.kind !== "website" && source.kind !== "url") continue;
      if (source.recrawlSchedule === "never" || !source.lastCrawledAt) continue;
      const due = nextCrawlDue(source.recrawlSchedule, source.lastCrawledAt);
      if (!due || due > input.now) continue;
      const collection = store.collections.get(source.collectionId);
      if (!collection) continue;
      rows.push({
        sourceId: source.id,
        collectionId: source.collectionId,
        assistantId: earliestLinkedAssistantId(store, source.id),
        lastCrawledAt: source.lastCrawledAt,
        createdAt: source.createdAt,
      });
    }
    const claimed = rows
      .sort(
        (a, b) =>
          a.lastCrawledAt.localeCompare(b.lastCrawledAt) ||
          a.createdAt.localeCompare(b.createdAt) ||
          a.sourceId.localeCompare(b.sourceId)
      )
      .slice(0, Math.max(input.limit, 0));
    for (const row of claimed) {
      const source = store.sources.get(row.sourceId);
      if (!source) continue;
      const config = { ...source.config };
      delete config.crawlRunId;
      delete config.crawlDatasetId;
      delete config.resolvedCrawlerProvider;
      store.sources.set(row.sourceId, {
        ...source,
        status: "processing",
        error: "",
        config,
        updatedAt: input.now,
      });
      store.crawlFinalizeClaims.delete(row.sourceId);
    }
    return claimed.map(({ lastCrawledAt: _lastCrawledAt, createdAt: _createdAt, ...row }) => row);
  },

  async claimProcessingCrawlSource(input) {
    const store = getStore();
    const source = store.sources.get(input.sourceId);
    if (!source || source.status !== "processing") return false;
    const current = store.crawlFinalizeClaims.get(input.sourceId);
    if (current && current.now > input.staleBefore) return false;
    store.crawlFinalizeClaims.set(input.sourceId, {
      workerId: input.workerId,
      now: input.now,
    });
    store.crawlFinalizeAttemptedAt.set(input.sourceId, input.now);
    return true;
  },

  async renewProcessingCrawlSourceClaim({ sourceId, workerId, now }) {
    const store = getStore();
    if (store.sources.get(sourceId)?.status !== "processing") return false;
    const claim = store.crawlFinalizeClaims.get(sourceId);
    if (claim?.workerId !== workerId) return false;
    store.crawlFinalizeClaims.set(sourceId, { workerId, now });
    return true;
  },

  async releaseProcessingCrawlSourceClaim({ sourceId, workerId }) {
    const claims = getStore().crawlFinalizeClaims;
    if (claims.get(sourceId)?.workerId === workerId) claims.delete(sourceId);
  },

  async deleteSource(id) {
    for (const entry of getStore().faqHistory.values()) if (entry.sourceId === id) getStore().faqHistory.delete(entry.id);
    const store = getStore();
    store.sources.delete(id);
    deleteMemoriesOfSource(id);
    for (const [key, row] of store.memoryExtractions)
      if (row.sourceId === id) store.memoryExtractions.delete(key);
    store.crawlFinalizeClaims.delete(id);
    store.crawlFinalizeAttemptedAt.delete(id);
    for (const [key, link] of store.assistantSources)
      if (link.sourceId === id) store.assistantSources.delete(key);
    for (const [jobId, job] of store.backgroundJobs)
      if (job.sourceId === id) store.backgroundJobs.delete(jobId);
    for (const [key, mapping] of store.applicationSources)
      if (mapping.sourceId === id)
        store.applicationSources.set(key, {
          ...mapping,
          sourceId: null,
          updatedAt: new Date().toISOString(),
        });
    for (const [cid, c] of store.concepts)
      if (c.sourceId === id) {
        store.concepts.delete(cid);
        for (const [kid, k] of store.chunks)
          if (k.conceptId === cid) store.chunks.delete(kid);
      }
  },

  async deleteSourceKnowledgeGeneration(sourceId, generationId) {
    const store = getStore();
    const deleted: string[] = [];
    for (const [id, concept] of store.concepts) {
      if (
        concept.sourceId !== sourceId ||
        concept.generationId !== generationId ||
        concept.generationId === store.sources.get(sourceId)?.activeGenerationId
      ) {
        continue;
      }
      store.concepts.delete(id);
      deleted.push(id);
      detachMemoriesFromConcept(id);
      for (const [chunkId, chunk] of store.chunks)
        if (chunk.conceptId === id) store.chunks.delete(chunkId);
    }
    return deleted;
  },

  async commitSourceKnowledgeGeneration(input) {
    const store = getStore();
    const source = store.sources.get(input.sourceId);
    if (
      !source ||
      source.activeGenerationId !== input.expectedActiveGenerationId ||
      ![...store.concepts.values()].some(
        (concept) =>
          concept.sourceId === input.sourceId &&
          concept.generationId === input.generationId
      )
    ) {
      return false;
    }
    // Per-page admin state is keyed by (sourceId, path), not by Concept id, and
    // a re-crawl mints a new id per page. Carry it at cutover, while the
    // outgoing rows are still the active ones, so an exclusion made during the
    // crawl survives too. A page absent from this generation keeps nothing:
    // its row dies with the retired generation.
    const priorByPath = new Map<string, Concept>();
    for (const concept of store.concepts.values()) {
      if (
        concept.sourceId !== input.sourceId ||
        concept.generationId !== source.activeGenerationId
      ) {
        continue;
      }
      const held = priorByPath.get(concept.path);
      // An exclusion is never dropped by the tie-break.
      if (!held || (concept.excluded && !held.excluded)) {
        priorByPath.set(concept.path, concept);
      }
    }
    for (const [id, concept] of store.concepts) {
      if (
        concept.sourceId !== input.sourceId ||
        concept.generationId !== input.generationId
      ) {
        continue;
      }
      const prior = priorByPath.get(concept.path);
      if (!prior || prior.id === id) continue;
      // The summary follows only identical text (#931): a decision about a
      // page follows the page, but a statement about its words may not
      // outlive the words. The SQL twin is the `case when body = body` in
      // `commit_source_knowledge_generation`.
      const sameText = concept.body === prior.body;
      store.concepts.set(id, {
        ...concept,
        excluded: prior.excluded,
        recrawlSchedule: prior.recrawlSchedule,
        frontmatter: (() => { const { verified: _incoming, ...rest } = concept.frontmatter; return sameText && prior.frontmatter.verified ? { ...rest, verified: prior.frontmatter.verified } : rest; })(),
        summary: sameText ? prior.summary : null,
        summaryGenerated: sameText ? prior.summaryGenerated : null,
      });
    }
    store.sources.set(source.id, {
      ...source,
      activeGenerationId: input.generationId,
      updatedAt: new Date().toISOString(),
    });
    return true;
  },

  async listConcepts(collectionId) {
    return [...getStore().concepts.values()]
      .filter((c) => c.collectionId === collectionId)
      .filter((c) => {
        if (!c.sourceId) return true;
        return (
          c.generationId ===
          getStore().sources.get(c.sourceId)?.activeGenerationId
        );
      })
      .sort((a, b) => (a.path < b.path ? -1 : 1));
  },

  async listEnrichedSources(limit, after) {
    const store = getStore();
    const found = new Map<string, string>();
    for (const concept of store.concepts.values()) {
      if (!concept.sourceId || found.has(concept.sourceId)) continue;
      if (after !== undefined && concept.sourceId <= after) continue;
      const by = concept.frontmatter.generated?.by;
      if (typeof by !== "string" || !by.startsWith("okf-enricher/")) continue;
      if (concept.generationId !== store.sources.get(concept.sourceId)?.activeGenerationId)
        continue;
      found.set(concept.sourceId, concept.collectionId);
    }
    return [...found]
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .slice(0, Math.max(limit, 0))
      .map(([sourceId, collectionId]) => ({ sourceId, collectionId }));
  },

  async listAssistantFaqOptions(assistantId) {
    const store = getStore();
    return [...store.concepts.values()]
      .filter((concept) =>
        concept.sourceId &&
        store.assistantSources.has(`${assistantId}:${concept.sourceId}`) &&
        concept.generationId === store.sources.get(concept.sourceId)?.activeGenerationId &&
        !concept.excluded && concept.frontmatter.type === "FAQ"
      )
      .flatMap((concept) => {
        const question = concept.frontmatter.title;
        return typeof question === "string" && question.trim()
          ? [{ id: concept.id, question }]
          : [];
      })
      .sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  },

  async getConcept(id) {
    const store = getStore();
    const concept = store.concepts.get(id);
    if (!concept) return null;
    if (
      concept.sourceId &&
      concept.generationId !==
        store.sources.get(concept.sourceId)?.activeGenerationId
    ) {
      return null;
    }
    return concept;
  },

  async listNullEmbeddingConceptIds(assistantId) {
    // Post-contract (#733): the assistant's corpus is its linked Sources, so
    // the re-embed sweep scopes the same way.
    const store = getStore();
    const ids = new Set<string>();
    for (const chunk of store.chunks.values()) {
      if (chunk.embedding !== null) continue;
      const concept = store.concepts.get(chunk.conceptId);
      if (
        concept?.sourceId &&
        concept.generationId !==
          store.sources.get(concept.sourceId)?.activeGenerationId
      )
        continue;
      if (
        chunk.sourceId &&
        store.assistantSources.has(`${assistantId}:${chunk.sourceId}`)
      )
        ids.add(chunk.conceptId);
    }
    return [...ids];
  },

  async findFaqConcept(assistantId, question) {
    // Post-contract reach: a FAQ answers for the Assistants its Source is
    // linked to.
    const store = getStore();
    const normalized = question.trim().toLowerCase();
    if (!normalized) return null;
    for (const concept of store.concepts.values()) {
      if (
        concept.sourceId &&
        concept.generationId !==
          store.sources.get(concept.sourceId)?.activeGenerationId
      )
        continue;
      if (concept.excluded) continue;
      if (concept.frontmatter.type !== "FAQ") continue;
      if ((concept.frontmatter.title ?? "").trim().toLowerCase() !== normalized)
        continue;
      if (
        !concept.sourceId ||
        !store.assistantSources.has(`${assistantId}:${concept.sourceId}`)
      )
        continue;
      const collection = store.collections.get(concept.collectionId);
      if (!collection) continue;
      return { concept, collectionName: collection.name };
    }
    return null;
  },

  async createConcept(input) {
    if (input.generationId && input.sourceId) {
      const existing = [...getStore().concepts.values()].find(
        (concept) =>
          concept.sourceId === input.sourceId &&
          concept.generationId === input.generationId &&
          concept.path === input.path
      );
      if (existing) {
        const updated = {
          ...existing,
          frontmatter: input.frontmatter,
          body: input.body,
        };
        getStore().concepts.set(existing.id, updated);
        return updated;
      }
    }
    const concept: Concept = {
      id: shortId(),
      collectionId: input.collectionId,
      sourceId: input.sourceId,
      generationId:
        input.generationId ??
        (input.sourceId
          ? getStore().sources.get(input.sourceId)?.activeGenerationId ?? null
          : null),
      path: input.path,
      frontmatter: input.frontmatter,
      body: input.body,
      excluded: false,
      recrawlSchedule: null,
      summary: null,
      summaryGenerated: null,
      createdAt: new Date().toISOString(),
    };
    getStore().concepts.set(concept.id, concept);
    return concept;
  },

  async updateConcept(id, patch, edit) {
    const store = getStore();
    const concept = store.concepts.get(id);
    if (!concept) throw new Error(`Concept ${id} not found`);
    const updated: Concept = {
      ...concept,
      frontmatter: documentEditFrontmatter(concept.frontmatter, concept.body, patch.frontmatter ?? concept.frontmatter, patch.body ?? concept.body),
      body: patch.body ?? concept.body,
    };
    if (edit?.forceVersion) { const { verified: _review, ...frontmatter } = updated.frontmatter; updated.frontmatter = frontmatter; }
    if (concept.sourceId && concept.frontmatter.type === "FAQ" && (edit?.forceVersion || concept.body !== updated.body || concept.frontmatter.title !== updated.frontmatter.title)) {
      const history = { id: shortId(), organizationId: store.collections.get(concept.collectionId)?.organizationId ?? "", sourceId: concept.sourceId, question: concept.frontmatter.title ?? "", answer: concept.body, actor: edit?.actor ?? (JSON.stringify(updated.frontmatter.generated) !== JSON.stringify(concept.frontmatter.generated) ? updated.frontmatter.generated?.by ?? "process:unknown" : "process:unknown"), createdAt: new Date().toISOString() };
      store.faqHistory.set(history.id, history);
      const entries = [...store.faqHistory.values()].filter(row => row.sourceId === concept.sourceId).reverse();
      for (const entry of entries.slice(50)) store.faqHistory.delete(entry.id);
    }
    store.concepts.set(id, updated);
    return updated;
  },

  async deleteConcept(id) {
    const store = getStore();
    store.concepts.delete(id);
    detachMemoriesFromConcept(id);
    for (const [kid, k] of store.chunks)
      if (k.conceptId === id) store.chunks.delete(kid);
  },

  async deleteChunksByConcept(conceptId) {
    const store = getStore();
    detachMemoriesFromConcept(conceptId);
    for (const [kid, k] of store.chunks)
      if (k.conceptId === conceptId) store.chunks.delete(kid);
  },

  async setConceptExcluded(id, excluded) {
    const store = getStore();
    const concept = store.concepts.get(id);
    if (concept) store.concepts.set(id, { ...concept, excluded });
  },

  async saveChunks(chunks) {
    const store = getStore();
    // Position within its own Document (#929): the caller's, or call order
    // per concept, the same rule the SQL adapter applies.
    const seen = new Map<string, number>();
    for (const chunk of chunks) {
      const id = shortId();
      const position = chunk.position ?? seen.get(chunk.conceptId) ?? 0;
      seen.set(chunk.conceptId, position + 1);
      store.chunks.set(id, {
        id,
        conceptId: chunk.conceptId,
        collectionId: chunk.collectionId,
        sourceId: chunk.sourceId ?? null,
        content: chunk.content,
        embedding: chunk.embedding ?? null,
        embeddingSpace: chunk.embeddingSpace ?? null,
        position,
      });
    }
  },

  async listDocumentChunks(conceptId, options) {
    const pageSize = Math.max(1, options?.pageSize ?? DOCUMENT_CHUNKS_PAGE_SIZE);
    const page = Math.max(1, options?.page ?? 1);
    const from = (page - 1) * pageSize;
    const all = [...getStore().chunks.values()]
      .filter((chunk) => chunk.conceptId === conceptId)
      .sort((a, b) => {
        const ap = a.position ?? Number.MAX_SAFE_INTEGER;
        const bp = b.position ?? Number.MAX_SAFE_INTEGER;
        return ap - bp || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
      });
    return {
      items: all.slice(from, from + pageSize).map((chunk, offset) => ({
        id: chunk.id,
        index: chunk.position ?? from + offset,
        text: chunk.content,
      })),
      total: all.length,
    };
  },

  async searchChunks(assistantId, collectionId, query) {
    const store = getStore();
    // Lexical scoring only (the demo store has no vectors): the shared
    // token-overlap score from hybrid-search.ts.
    const tokens = lexicalTokens(query.text);
    const results: KnowledgeSearchResult[] = [];
    for (const chunk of store.chunks.values()) {
      // Post-contract (#733): the link table is the whole retrieval scope,
      // a chunk answers for exactly the Assistants its Source is linked to.
      if (
        !chunk.sourceId ||
        !store.assistantSources.has(`${assistantId}:${chunk.sourceId}`)
      )
        continue;
      if (collectionId && chunk.collectionId !== collectionId) continue;
      const similarity = lexicalScore(chunk.content, tokens);
      if (similarity === 0) continue;
      const concept = store.concepts.get(chunk.conceptId);
      // Excluded concepts never surface in retrieval (mirrors match_chunks'
      // SQL filter), even if their chunks were retained.
      if (concept?.excluded) continue;
      if (
        concept?.sourceId &&
        concept.generationId !==
          store.sources.get(concept.sourceId)?.activeGenerationId
      )
        continue;
      const collection = store.collections.get(chunk.collectionId);
      const source = concept?.sourceId
        ? store.sources.get(concept.sourceId)
        : undefined;
      const link = source
        ? store.assistantSources.get(`${assistantId}:${source.id}`)
        : undefined;
      results.push(
        mockChunkHit(chunk, concept, collection, source, similarity, {
          directAccess:
            source?.kind === "file" &&
            source.originalObjectPath !== null &&
            link?.directAccess === true,
        })
      );
    }
    return rankMockHits(results, query.limit);
  },

  async searchCollectionChunks(organizationId, collectionIds, query) {
    const store = getStore();
    if (collectionIds.length === 0) return [];
    const scope = new Set(collectionIds);
    const tokens = lexicalTokens(query.text);
    const results: KnowledgeSearchResult[] = [];
    for (const chunk of store.chunks.values()) {
      if (!scope.has(chunk.collectionId)) continue;
      const collection = store.collections.get(chunk.collectionId);
      // Tenancy is the Collection's, not the caller's word for it: a scope
      // naming another org's Collection retrieves nothing.
      if (collection?.organizationId !== organizationId) continue;
      const similarity = lexicalScore(chunk.content, tokens);
      if (similarity === 0) continue;
      if (query.faqOnly && (!chunk.sourceId || store.sources.get(chunk.sourceId)?.kind !== "faq")) continue;
      const concept = store.concepts.get(chunk.conceptId);
      if (concept?.excluded) continue;
      if (
        concept?.sourceId &&
        concept.generationId !==
          store.sources.get(concept.sourceId)?.activeGenerationId
      )
        continue;
      const source = concept?.sourceId
        ? store.sources.get(concept.sourceId)
        : undefined;
      // Direct access is a per-Assistant grant on a link row (#733); a
      // Teammate search has no Assistant, so a cited file is never handed
      // out as a signed original here.
      results.push(
        mockChunkHit(chunk, concept, collection, source, similarity, {
          directAccess: false,
        })
      );
    }
    return rankMockHits(results, query.limit);
  },

  async searchSourceChunks(organizationId, sourceIds, query) {
    const store = getStore();
    if (sourceIds.length === 0) return [];
    const scope = new Set(sourceIds);
    const tokens = lexicalTokens(query.text);
    const results: KnowledgeSearchResult[] = [];
    for (const chunk of store.chunks.values()) {
      // A chunk with no Source is unreachable by a Source-scoped search, the
      // same rule assistant retrieval already applies (#733).
      if (!chunk.sourceId || !scope.has(chunk.sourceId)) continue;
      const collection = store.collections.get(chunk.collectionId);
      // Tenancy is the Collection's: a Source reaches its Organization through
      // the Collection it sits in, never through the caller's word for it.
      if (collection?.organizationId !== organizationId) continue;
      const similarity = lexicalScore(chunk.content, tokens);
      if (similarity === 0) continue;
      const concept = store.concepts.get(chunk.conceptId);
      if (concept?.excluded) continue;
      const source = store.sources.get(chunk.sourceId);
      // No Assistant, so no per-(assistant, source) Direct access grant.
      results.push(
        mockChunkHit(chunk, concept, collection, source, similarity, {
          directAccess: false,
        })
      );
    }
    return rankMockHits(results, query.limit);
  },

  // --- Publications ---------------------------------------------------------

  async createPublication(assistantId, config, createdBy = null) {
    const store = getStore();
    const versions = [...store.publications.values()]
      .filter((p) => p.assistantId === assistantId)
      .map((p) => p.version);
    const publication: Publication = {
      id: shortId(),
      assistantId,
      version: Math.max(0, ...versions) + 1,
      config,
      createdAt: new Date().toISOString(),
    };
    store.publications.set(publication.id, publication);
    const assistant = store.assistants.get(assistantId);
    if (assistant) await emitMockWebhook(assistant.organizationId, "publication.created", { assistantId, version: publication.version, publishedBy: createdBy });
    return publication;
  },

  async listPublications(assistantId) {
    return [...getStore().publications.values()]
      .filter((p) => p.assistantId === assistantId)
      .sort((a, b) => b.version - a.version);
  },

  async deletePublications(assistantId) {
    const store = getStore();
    const assistant = store.assistants.get(assistantId);
    if (assistant) store.assistants.set(assistantId, { ...assistant, continuationEpoch: (assistant.continuationEpoch ?? 0) + 1 });
    stopMockContinuations(assistantId, null, "Assistant unpublished");
    for (const publication of [...store.publications.values()]) {
      if (publication.assistantId === assistantId) {
        store.publications.delete(publication.id);
      }
    }
  },

  async getLatestPublication(assistantId) {
    const all = await this.listPublications(assistantId);
    return all[0] ?? null;
  },

  async getPublication(id) {
    return getStore().publications.get(id) ?? null;
  },

  // --- Conversations & messages -------------------------------------------

  async createConversation(input) {
    if (input.id) {
      const existing = getStore().conversations.get(input.id);
      if (existing) return existing;
    }
    const now = new Date().toISOString();
    const conversation: Conversation = {
      id: input.id ?? shortId(),
      assistantId: input.assistantId ?? null,
      teammateId: input.teammateId ?? null,
      subjectType: input.subjectType,
      subjectId: input.subjectId,
      collectionId: input.collectionId ?? null,
      title: input.title ?? "",
      metadata: input.metadata ?? {},
      sessionState: {},
      sessionVersion: 0,
      pinned: false,
      triage: NO_TRIAGE,
      createdAt: now,
      updatedAt: now,
    };
    getStore().conversations.set(conversation.id, conversation);
    linkMockSsoConversation(getStore(), conversation);
    return conversation;
  },

  async listConversations(assistantId, subjectType, subjectId) {
    return [...getStore().conversations.values()]
      .filter(
        (c) =>
          c.assistantId === assistantId &&
          c.subjectType === subjectType &&
          c.subjectId === subjectId
      )
      .sort((a, b) => (a.updatedAt > b.updatedAt ? -1 : 1));
  },

  async listTeammateConversations(teammateId, subjectId) {
    return [...getStore().conversations.values()]
      .filter((c) => c.teammateId === teammateId && c.subjectId === subjectId)
      .sort((a, b) => (a.updatedAt > b.updatedAt ? -1 : 1));
  },

  async listMemberTeammateConversations(teammateIds, subjectId) {
    const owners = new Set(teammateIds);
    return [...getStore().conversations.values()]
      .filter(
        (c) => c.teammateId !== null && owners.has(c.teammateId) && c.subjectId === subjectId
      )
      .sort((a, b) => (a.updatedAt > b.updatedAt ? -1 : 1))
      .slice(0, 50);
  },

  async getInboxPage(organizationId, query) {
    const limit = inboxPageSize(query.limit);
    const cursor = decodeInboxCursor(query.cursor);
    const matching = inboxConversationRows(organizationId)
      .filter((conversation) => inboxConversationMatches(conversation, query))
      .filter((conversation) => !cursor || isAfterInboxCursor(conversation, cursor))
      .sort(compareInboxConversation);
    const page = matching.slice(0, limit);
    const last = page.at(-1);
    return {
      conversations: page,
      nextCursor:
        matching.length > limit && last
          ? encodeInboxCursor({ updatedAt: last.updatedAt, id: last.id })
          : null,
    };
  },

  async getInboxFacets(organizationId): Promise<InboxFacets> {
    const conversations = inboxConversationRows(organizationId);
    const unique = (values: Array<string | null | undefined>) =>
      [...new Set(values.filter((value): value is string => Boolean(value)))]
        .sort()
        .slice(0, 200);
    return {
      locations: unique(conversations.map((row) => row.metadata.location)),
      cities: unique(conversations.map((row) => row.metadata.city)),
      roles: unique(conversations.map((row) => row.metadata.userRole)),
      languages: unique(conversations.map((row) => row.metadata.language)),
      workflows: unique(conversations.flatMap((row) => row.flowNames)),
    };
  },

  async getInboxConversationReview(conversationId) {
    const [messages, improvementLinks] = await Promise.all([
      mockDb.listMessages(conversationId),
      mockDb.listConversationImprovementLinks(conversationId),
    ]);
    const store = getStore();
    const answerVerdicts = [...store.answerVerdicts.values()]
      .filter(
        (v) => store.messages.get(v.messageId)?.conversationId === conversationId
      )
      .map((v) => ({
        messageId: v.messageId,
        verdict: v.verdict,
        reason: v.reason,
        createdAt: v.createdAt,
      }));
    return { messages, improvementLinks, answerVerdicts };
  },

  async getConversation(id) {
    return getStore().conversations.get(id) ?? null;
  },

  /** Mirrors `read_shared_chat`, but for the caller's Capability, which only the database knows. */
  async readSharedChat(shareId) {
    const store = getStore();
    const share = store.conversationShares.get(shareId);
    const conversation = share && store.conversations.get(share.conversationId);
    const teammate = conversation?.teammateId ? store.teammates.get(conversation.teammateId) : undefined;
    if (!share || !conversation || !teammate || teammate.visibility !== "org") return null;
    const messages = await mockDb.listMessages(conversation.id);
    return {
      organizationId: share.organizationId,
      memberId: share.memberId,
      teammateId: teammate.id,
      title: conversation.title,
      sharedAt: share.createdAt,
      sharedThrough: share.sharedThrough,
      messagesDeletedThrough: conversation.messagesDeletedThrough ?? null,
      messages: messages.flatMap(({ id, role, createdAt, content }) =>
        createdAt <= share.sharedThrough && (role === "user" || role === "assistant")
          ? [{ id, role, createdAt, ...sharedReplyParts(content, (sourceId) => store.sources.has(sourceId)) }]
          : []
      ),
    };
  },

  async getConversationForMessage(messageId) {
    const store = getStore();
    const message = store.messages.get(messageId);
    if (!message) return null;
    return store.conversations.get(message.conversationId) ?? null;
  },

  async setConversationPinned(id, pinned) {
    const store = getStore();
    const conversation = requireMockConversation(store, id);
    store.conversations.set(id, { ...conversation, pinned });
  },

  async triageConversations({ ids, patch, actorId }) {
    const store = getStore();
    const now = new Date();
    const changed: Conversation[] = [];
    for (const id of ids) {
      const conversation = store.conversations.get(id);
      if (!conversation?.assistantId) continue;
      if (patch.status === "closed" && effectiveOperatorState(conversation.operator, now) !== "ai") continue;
      const organizationId = store.assistants.get(conversation.assistantId)?.organizationId;
      const triage = conversation.triage ?? NO_TRIAGE;
      const labelIds = [...new Set([...triage.labelIds, ...(patch.addLabelIds ?? [])])].filter(
        (label) => !patch.removeLabelIds?.includes(label)
      );
      if (labelIds.some((label) => !triage.labelIds.includes(label) && store.taskLabels.get(label)?.organizationId !== organizationId)) {
        throw new Error("That label does not belong to this organization.");
      }
      if (labelIds.length > MAX_CONVERSATION_LABELS) throw new Error("conversations_triage_label_count");
      if (patch.assigneeId && patch.assigneeId !== triage.assigneeMemberId && !store.members.has(patch.assigneeId)) {
        throw new Error("The assignee is not a member of this organization.");
      }
      changed.push(
        await storeTriaged(store, conversation, {
          ...conversation,
          triage: {
            ...triage,
            ...("status" in patch ? { status: patch.status ?? null } : {}),
            priority: patch.priority ?? triage.priority,
            ...("assigneeId" in patch ? { assigneeMemberId: patch.assigneeId ?? null, assignedBy: actorId } : {}),
            labelIds,
          },
        })
      );
    }
    return changed;
  },

  async startResponseTargets(targets) {
    const store = getStore();
    for (const target of targets) {
      const running = [...store.responseTargets.values()].some(
        (row) => row.conversationId === target.conversationId && row.kind === target.kind && !row.doneAt
      );
      if (running) continue;
      const id = shortId();
      store.responseTargets.set(id, { id, ...target, doneAt: null });
    }
  },

  async listResponseTargets(organizationId, query) {
    const rows = [...getStore().responseTargets.values()].filter((row) => row.organizationId === organizationId);
    if ("lateAt" in query) {
      return rows
        .filter((row) => !row.doneAt && row.dueAt < query.lateAt)
        .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
        .slice(0, query.limit);
    }
    return rows
      .filter((row) => query.conversationIds.includes(row.conversationId))
      .sort((a, b) => b.startedAt.localeCompare(a.startedAt));
  },

  async setConversationLegalHold(id, legalHold) {
    const store = getStore();
    const conversation = requireMockConversation(store, id);
    store.conversations.set(id, { ...conversation, legalHold });
  },

  async takeOverConversation({ conversationId, memberId, memberName, now }) {
    const store = getStore();
    const conversation = store.conversations.get(conversationId);
    if (!conversation || conversation.operator?.memberId) return null;
    const next: Conversation = {
      ...conversation,
      operator: {
        ...AI_OPERATOR,
        state: "held",
        memberId,
        memberName,
        heldAt: now,
        // Kept: the last-assigned tie-break reads assignment history (#1084).
        assignedMemberId: conversation.operator?.assignedMemberId ?? null,
        assignedAt: conversation.operator?.assignedAt ?? null,
      },
      updatedAt: now,
    };
    return storeTriaged(store, conversation, next);
  },

  async releaseConversation({ conversationId, memberId }) {
    const store = getStore();
    const conversation = store.conversations.get(conversationId);
    const operator = conversation?.operator;
    if (!conversation || operator?.state !== "held") return null;
    if (memberId && operator.memberId !== memberId) return null;
    const next: Conversation = {
      ...conversation,
      operator: { ...operator, state: "ai", memberId: null, memberName: null, heldAt: null },
      updatedAt: new Date().toISOString(),
    };
    store.conversations.set(conversationId, next);
    return next;
  },

  async startConversationWait(input) {
    const store = getStore();
    const conversation = store.conversations.get(input.conversationId);
    if (!conversation || conversation.operator?.state === "held") return null;
    const next: Conversation = {
      ...conversation,
      operator: {
        ...AI_OPERATOR,
        state: "waiting",
        waitingSince: input.now,
        waitingHelpDeskId: input.helpDeskId,
        waitingChannelId: input.channelId,
        waitTimeoutMinutes: input.timeoutMinutes,
        assignedMemberId: input.assignedMemberId ?? null,
        assignedAt: input.assignedMemberId ? input.now : null,
      },
      updatedAt: input.now,
    };
    return storeTriaged(store, conversation, next);
  },

  async renewOperatorPresence({ organizationId, memberId, now }) {
    const row = [...getStore().operatorPresence.values()].find(item => item.organizationId === organizationId && item.memberId === memberId);
    if (!row || row.status !== "available" || Date.parse(row.updatedAt) <= Date.parse(now) - 120_000) return false;
    row.updatedAt = now; return true;
  },

  async touchMemberPresence({ organizationId, memberId, kind, id, writing, leave }) {
    const store = getStore();
    const beats = store.memberPresence;
    const target = `${kind}:${id}:`;
    if (leave) {
      beats.delete(target + memberId);
      return [];
    }
    // Conversations only: the console sends nothing else yet. The caller's
    // capability is the database's rule, which a mock without RLS leaves out.
    const assistantId = kind === "conversation" ? store.conversations.get(id)?.assistantId : null;
    if (!assistantId || store.assistants.get(assistantId)?.organizationId !== organizationId) return null;
    const visible = (userId: string) => store.profiles.get(userId)?.presenceVisible !== false;
    const now = Date.now();
    for (const [key, beat] of beats) {
      if (beat.memberId === memberId && (!visible(memberId) || beat.seenAt < now - PRESENCE_LEASE_MS)) beats.delete(key);
    }
    if (!visible(memberId)) return [];
    const mine = beats.get(target + memberId);
    beats.set(target + memberId, {
      organizationId,
      memberId,
      seenAt: now,
      writing: writing ?? mine?.writing ?? null,
      writingAt: writing ? now : (mine?.writingAt ?? 0),
    });
    return [...beats]
      .filter(([key, beat]) =>
        key.startsWith(target) && beat.organizationId === organizationId && beat.memberId !== memberId &&
        beat.seenAt >= now - PRESENCE_LEASE_MS && visible(beat.memberId))
      .map(([, beat]) => ({
        memberId: beat.memberId,
        writing: beat.writingAt >= now - PRESENCE_WRITING_MS ? beat.writing : null,
      }));
  },

  async assignWaitingConversation({ conversationId, memberId, now }) {
    const store = getStore();
    const conversation = store.conversations.get(conversationId);
    if (!conversation || conversation.operator?.state !== "waiting") return null;
    if (conversation.operator.assignedMemberId) return null;
    const organizationId = conversation.assistantId ? store.assistants.get(conversation.assistantId)?.organizationId : undefined;
    const at = new Date(now);
    const staffing = [...store.helpDeskOperators.values()].find(row => row.helpDeskId === conversation.operator?.waitingHelpDeskId && row.memberId === memberId && row.organizationId === organizationId);
    const presence = [...store.operatorPresence.values()].find(row => row.organizationId === organizationId && row.memberId === memberId);
    if (!staffing || !canOperateConversations(store.members.get(memberId)?.role) || effectiveOperatorStatus(presence, at) !== "available" || effectiveOperatorState(conversation.operator, at) !== "waiting") return null;
    const load = [...store.conversations.values()].filter(row => {
      if (!row.assistantId || store.assistants.get(row.assistantId)?.organizationId !== organizationId) return false;
      if (row.metadata.origin === "email") return false;
      const state = effectiveOperatorState(row.operator, at);
      return state === "held" ? row.operator?.memberId === memberId : state === "waiting" && row.operator?.assignedMemberId === memberId;
    }).length;
    if (load >= staffing.capacity) return null;
    const next: Conversation = {
      ...conversation,
      operator: { ...conversation.operator, assignedMemberId: memberId, assignedAt: now },
    };
    store.conversations.set(conversationId, next);
    if (organizationId) {
      await insertMockNotification({ organizationId, recipientId: memberId, kind: "conversation_assigned", conversationId, createdAt: now });
    }
    return next;
  },

  async listOperatorAssignments(organizationId, since) {
    const store = getStore();
    return [...store.conversations.values()]
      .filter((conversation) => {
        const at = conversation.operator?.assignedAt;
        if (!conversation.operator?.assignedMemberId || !at || at < since) return false;
        const assistant = conversation.assistantId ? store.assistants.get(conversation.assistantId) : undefined;
        return assistant?.organizationId === organizationId;
      })
      .map((conversation) => ({
        memberId: conversation.operator!.assignedMemberId!,
        assignedAt: conversation.operator!.assignedAt!,
      }));
  },

  async listOperatorConversations(organizationId) {
    const store = getStore();
    return [...store.conversations.values()]
      .filter((conversation) => {
        const state = conversation.operator?.state;
        if (state !== "waiting" && state !== "held") return false;
        // Same window as the Supabase read: a wait older than the longest
        // timeout can no longer be on.
        if (
          state === "waiting" &&
          Date.parse(conversation.operator?.waitingSince ?? "") <
            Date.now() - (MAX_WAIT_TIMEOUT_MINUTES + 1) * 60_000
        ) {
          return false;
        }
        const assistant = conversation.assistantId
          ? store.assistants.get(conversation.assistantId)
          : undefined;
        return assistant?.organizationId === organizationId;
      })
      .sort((a, b) => (a.updatedAt > b.updatedAt ? -1 : 1));
  },

  async updateConversationMetadata(id, patch) {
    const store = getStore();
    const conversation = store.conversations.get(id);
    if (conversation) {
      const metadata = { ...conversation.metadata, ...patch };
      linkMockSsoConversation(store, await storeTriaged(store, conversation, { ...conversation, metadata }), conversation);
      if (metadata.escalated === true && conversation.metadata?.escalated !== true) {
        const assistant = conversation.assistantId ? store.assistants.get(conversation.assistantId) : null;
        const desk = metadata.escalationHelpDeskId ? store.helpDesks.get(metadata.escalationHelpDeskId) : null;
        const channel = metadata.escalationChannelId ? store.supportChannels.get(metadata.escalationChannelId) : null;
        if (assistant && desk?.organizationId === assistant.organizationId) await emitMockWebhook(assistant.organizationId, "conversation.escalated", {
          conversationId: id, conversationName: `Conversation ${id}`,
          assistantId: assistant.id, assistantName: assistant.title, helpDeskId: desk.id, helpDeskName: desk.name,
          channelId: channel?.helpDeskId === desk.id ? channel.id : null,
          channelName: channel?.helpDeskId === desk.id ? channel.name : null,
          inboxUrl: metadata.escalationInboxUrl ?? `/inbox?conversation=${id}`,
        });
      }
      if (typeof metadata.csatScore === "number" && metadata.csatScore !== conversation.metadata?.csatScore) {
        const assistant = conversation.assistantId ? store.assistants.get(conversation.assistantId) : null;
        if (assistant) await emitMockWebhook(assistant.organizationId, "conversation.rated", {
          conversationId: id, assistantId: assistant.id, assistantName: assistant.title,
          score: metadata.csatScore, inboxUrl: `/inbox?conversation=${id}`,
        });
      }
    }
  },

  async decideReviewRequest(id, patch) {
    const store = getStore();
    const current = store.reviewRequests.get(id);
    if (!current || current.status !== "pending") return null;
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    store.reviewRequests.set(id, next);
    const continuation = store.flowContinuations.get(`review:${id}`);
    if (continuation) queueMockContinuation(continuation);
    return next;
  },
  async openFlowGate(input) {
    const store = getStore();
    const continuation = { resumeAt: null, settledAt: null, settledBy: null, outcome: null, ...structuredClone(input.continuation) };
    const assistant = store.assistants.get(input.gate.assistantId);
    const flow = store.flows.get(input.gate.flowId);
    if (!assistant || !flow || flow.assistantId !== assistant.id || assistant.organizationId !== input.gate.organizationId) throw new Error("Flow continuation target is unavailable");
    const conversation = store.conversations.get(input.gate.conversationId);
    if (!conversation || conversation.assistantId !== assistant.id) throw new Error("Flow continuation Conversation does not belong to Assistant");
    if (!flow.enabled || (assistant.continuationEpoch ?? 0) !== continuation.snapshot.assistantEpoch || (flow.continuationEpoch ?? 0) !== continuation.snapshot.flowEpoch || (continuation.snapshot.publicationId && !store.publications.has(continuation.snapshot.publicationId))) {
      continuation.stoppedAt = new Date().toISOString();
      continuation.stopReason = "Execution stopped before pause";
    }
    if (store.gateAdmissionClosed.has(`assistant:${assistant.id}`) || store.gateAdmissionClosed.has(`conversation:${continuation.conversationId}`)) throw new Error("Flow gate admission is closed for deletion");
    store.flowContinuations.set(continuation.id, continuation);
    if (input.kind === "wait") return { kind: "wait" };
    const now = new Date().toISOString();
    if (input.kind === "review") {
      const gate: ReviewRequest = {
        ...input.gate, id: continuation.gateId, status: "pending", message: input.gate.message ?? "",
        summary: input.gate.summary ?? "", decision: null, decidedBy: null, decidedByName: null,
        decidedAt: null, resumedAt: null, createdAt: now, updatedAt: now,
      };
      store.reviewRequests.set(gate.id, gate);
      return { kind: "review", gate };
    }
    const gate: WebhookSubscription = {
      ...input.gate, id: continuation.gateId, status: "pending", payload: null, receivedAt: null,
      unsubscribedAt: null, resumedAt: null, createdAt: now, updatedAt: now,
    };
    store.webhookSubscriptions.set(gate.id, gate);
    return { kind: "webhook", gate };
  },
  async settleFlowWait(id, { outcome, settledBy }) {
    const store = getStore();
    const current = store.flowContinuations.get(id);
    if (!current || current.gateKind !== "wait" || current.settledAt) return false;
    const now = new Date().toISOString();
    store.flowContinuations.set(id, { ...current, settledAt: now, settledBy, outcome, updatedAt: now });
    return true;
  },
  async closeFlowGateAdmission(target) {
    getStore().gateAdmissionClosed.add("assistantId" in target ? `assistant:${target.assistantId}` : `conversation:${target.conversationId}`);
    for (const [id, row] of getStore().flowContinuations) {
      const matches = "assistantId" in target ? row.assistantId === target.assistantId : row.conversationId === target.conversationId;
      if (matches && !row.stoppedAt) {
        const next = { ...row, stoppedAt: new Date().toISOString(), stopReason: "Deletion requested" };
        getStore().flowContinuations.set(id, next); queueMockContinuation(next);
      }
    }
  },
  async recoverFlowContinuations(limit = 500) {
    const store = getStore();
    const candidates = [
      ...[...store.reviewRequests.values()].map(gate => ({ gate, kind: "review" as const })),
      ...[...store.webhookSubscriptions.values()].map(gate => ({ gate, kind: "webhook" as const })),
    ].sort((a, b) => a.gate.createdAt.localeCompare(b.gate.createdAt));
    let recovered = 0;
    for (const { gate, kind } of candidates) {
      if (recovered >= Math.max(1, Math.min(limit, 500))) break;
      const c = store.flowContinuations.get(`${kind}:${gate.id}`);
      const jobKind = kind === "review" ? "resume_reviewed_conversation" : "resume_webhook_conversation";
      if (gate.resumedAt || (gate.status === "pending" && !c?.stoppedAt) || (c && !c.originStatus) || store.backgroundJobs.has(`${jobKind}:${gate.id}`)) continue;
      await mockDb.createBackgroundJob({ id: `${jobKind}:${gate.id}`, organizationId: gate.organizationId, kind: jobKind,
        payload: kind === "review" ? { reviewId: gate.id, organizationId: gate.organizationId } : { subscriptionId: gate.id, organizationId: gate.organizationId } });
      recovered += 1;
    }
    for (const row of store.flowContinuations.values()) {
      if (row.gateKind !== "wait" || !row.resumeAt || (row.resumeAt > new Date().toISOString() && !row.stoppedAt)) continue;
      queueMockContinuation(row);
    }
  },
  async readFlowContinuation(id) {
    const continuation = getStore().flowContinuations.get(id) ?? null;
    const origin = continuation ? getStore().conversationTurns.get(`${continuation.conversationId}:${continuation.originRequestId}`) : undefined;
    return { continuation, originStatus: continuation?.originStatus ?? origin?.status ?? null };
  },

  async decideActionApproval(id, patch) {
    const store = getStore();
    const current = store.actionApprovals.get(id);
    if (!current || current.status !== "pending") return null;
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    store.actionApprovals.set(id, next);
    if (next.status !== current.status) await noticeMockApproval(next);
    return next;
  },

  async claimActionApprovalRun(id, { now, staleBefore }) {
    const store = getStore();
    const current = store.actionApprovals.get(id);
    if (!current || current.status !== "approved" || current.executedAt) return null;
    const claimedAt = store.actionApprovalRunClaims.get(id);
    if (claimedAt && claimedAt >= staleBefore) return null;
    store.actionApprovalRunClaims.set(id, now);
    return current;
  },

  async settleActionApprovalRun(id, outcome, claimedAt) {
    const store = getStore();
    const current = store.actionApprovals.get(id);
    if (!current) return;
    if (outcome === "failed") {
      if (!current.executedAt && store.actionApprovalRunClaims.get(id) === claimedAt) {
        store.actionApprovalRunClaims.delete(id);
      }
      return;
    }
    const now = new Date().toISOString();
    store.actionApprovals.set(id, { ...current, executedAt: now, updatedAt: now });
  },

  async settleWebhookSubscription(id, patch) {
    const store = getStore();
    const current = store.webhookSubscriptions.get(id);
    if (!current || current.status !== "pending") return null;
    const next = { ...current, ...patch, updatedAt: new Date().toISOString() };
    store.webhookSubscriptions.set(id, next);
    const continuation = store.flowContinuations.get(`webhook:${id}`);
    if (continuation) queueMockContinuation(continuation);
    return next;
  },

  async mergeConversationSessionState(input) {
    const store = getStore();
    const conversation = store.conversations.get(input.id);
    if (!conversation || conversation.sessionVersion !== input.expectedVersion) {
      return false;
    }
    const nextState = { ...conversation.sessionState };
    for (const [key, value] of Object.entries(input.patch)) {
      const current = nextState[key];
      if (
        current &&
        value &&
        typeof current === "object" &&
        typeof value === "object" &&
        !Array.isArray(current) &&
        !Array.isArray(value)
      ) {
        nextState[key] = { ...current, ...value };
      } else if (key === "memory" && Array.isArray(value)) {
        const existing = Array.isArray(current) ? current : [];
        nextState[key] = [...new Set([...existing, ...value])].slice(-20);
      } else {
        nextState[key] = value;
      }
    }
    store.conversations.set(input.id, {
      ...conversation,
      sessionState: nextState,
      sessionVersion: conversation.sessionVersion + 1,
    });
    return true;
  },

  async claimConversationTurn(input) {
    const key = `${input.conversationId}:${input.requestId}`;
    const turns = getStore().conversationTurns;
    const existing = turns.get(key);
    if (!existing) {
      const leaseToken = crypto.randomUUID();
      turns.set(key, {
        status: "running",
        leaseToken,
        lockedBy: input.workerId,
        lockedAt: input.now,
        assistantMessageId: null,
        error: "",
        updatedAt: input.now,
      });
      return { status: "claimed" as const, leaseToken, assistantMessageId: null };
    }
    if (existing.status === "completed") {
      return {
        status: "completed" as const,
        leaseToken: null,
        assistantMessageId: existing.assistantMessageId,
      };
    }
    if (existing.status === "running" && existing.lockedAt > input.staleBefore) {
      return { status: "running" as const, leaseToken: null, assistantMessageId: null };
    }
    const leaseToken = crypto.randomUUID();
    turns.set(key, {
      ...existing,
      status: "running",
      leaseToken,
      lockedBy: input.workerId,
      lockedAt: input.now,
      error: "",
      updatedAt: input.now,
    });
    return { status: "claimed" as const, leaseToken, assistantMessageId: null };
  },

  async commitConversationTurn(input) {
    const store = getStore();
    const key = `${input.conversationId}:${input.requestId}`;
    const turn = store.conversationTurns.get(key);
    if (!turn || turn.status !== "running" || turn.leaseToken !== input.leaseToken) {
      return null;
    }
    const existing = [...store.messages.values()].find(
      (message) =>
        message.conversationId === input.conversationId &&
        message.role === "assistant" &&
        (message as StoredMessage & { requestId?: string }).requestId ===
          input.requestId
    );
    const message: StoredMessage =
      existing ?? {
        id: shortId(),
        conversationId: input.conversationId,
        role: "assistant",
        content: input.content,
        flowId: input.flowId ?? null,
        flowName: input.flowName ?? null,
        feedback: 0,
        trace: input.trace ?? null,
        createdAt: input.now,
      };
    (message as StoredMessage & { requestId?: string }).requestId = input.requestId;
    store.messages.set(message.id, message);
    if (!existing && input.deferredEffects?.length) {
      enqueueMockTurnEffects(
        store,
        input.conversationId,
        message.id,
        input.deferredEffects,
        input.now
      );
    }
    store.conversationTurns.set(key, {
      ...turn,
      status: "completed",
      assistantMessageId: message.id,
      lockedAt: input.now,
    });
    stampMockOrigin(input.conversationId, input.requestId, "completed");
    return message;
  },

  async failConversationTurn(input) {
    const key = `${input.conversationId}:${input.requestId}`;
    const turns = getStore().conversationTurns;
    const turn = turns.get(key);
    if (
      !turn ||
      turn.status !== "running" ||
      turn.leaseToken !== input.leaseToken
    ) {
      return false;
    }
    turns.set(key, {
      ...turn,
      status: "failed",
      error: input.error,
      lockedAt: input.now,
      updatedAt: input.now,
    });
    stampMockOrigin(input.conversationId, input.requestId, "failed");
    return true;
  },

  async deleteConversation(id) {
    const store = getStore();
    refuseHeldConversationDelete(requireMockConversation(store, id));
    dropConversation(store, id);
  },

  async listMessages(conversationId) {
    return [...getStore().messages.values()]
      .filter((m) => m.conversationId === conversationId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  },

  async recordMessageModeration(organizationId, messageId, check) {
    const store = getStore();
    const message = store.messages.get(messageId);
    const conversation = message ? store.conversations.get(message.conversationId) : null;
    const assistant = conversation?.assistantId ? store.assistants.get(conversation.assistantId) : null;
    if (!message || message.role !== "assistant" || !conversation || conversation.teammateId || assistant?.organizationId !== organizationId) throw new Error("Assistant message not found");
    if (check.type !== "moderation" || check.target !== "answer") throw new Error("Invalid answer moderation result");
    const trace = message.trace ?? { steps: [], searchCount: 0 };
    message.trace = { ...trace, guardrails: [...(trace.guardrails ?? []).filter(row => !(row.id === check.id && row.target === "answer")), check] };
    if (check.flagged) {
      conversation.metadata = { ...conversation.metadata, flaggedAnswer: true };
      const sourceKey = `answer-moderation:${assistant.id}:${message.createdAt.slice(0, 10)}`;
      if (![...store.alerts.values()].some(row => row.organizationId === organizationId && row.sourceKey === sourceKey)) await mockDb.raiseAlert(organizationId, { type: "system", title: "Assistant answer flagged", detail: `Review the answer in /inbox?conversationId=${conversation.id}`, sourceKey });
    }
  },

  async getMessage(id) {
    return getStore().messages.get(id) ?? null;
  },

  async listRecentMessages(conversationId, limit) {
    return (await mockDb.listMessages(conversationId)).slice(-limit);
  },

  async appendOperatorMessage(input) {
    const store = getStore();
    const createdAt = new Date().toISOString();
    const message: StoredMessage = {
      id: shortId(),
      conversationId: input.conversationId,
      role: input.role,
      content: [{ type: "text", text: input.text }],
      authorMemberId: input.authorMemberId,
      authorName: input.authorName,
      flowId: null,
      flowName: null,
      feedback: 0,
      trace: null,
      createdAt,
    };
    store.messages.set(message.id, message);
    const conversation = store.conversations.get(input.conversationId);
    if (conversation) {
      store.conversations.set(conversation.id, { ...conversation, updatedAt: createdAt });
    }
    // Mirrors `messages_finish_first_reply_target` (20261227150000).
    if (input.role === "operator") {
      for (const [key, target] of store.responseTargets) {
        if (target.conversationId === input.conversationId && target.kind === "first_reply" && !target.doneAt) {
          finishMockTarget(key, createdAt);
        }
      }
    }
    return message;
  },

  async listMessagesSince(conversationId, after) {
    return (await mockDb.listMessages(conversationId))
      .filter((message) => message.createdAt >= after)
      .slice(0, 100);
  },

  async appendMessage(input) {
    const store = getStore();
    if (input.requestId) {
      const existing = [...store.messages.values()].find(
        (message) =>
          message.conversationId === input.conversationId &&
          message.role === input.role &&
          (message as StoredMessage & { requestId?: string }).requestId ===
            input.requestId
      );
      if (existing) return existing;
    }
    const message: StoredMessage = {
      id: shortId(),
      conversationId: input.conversationId,
      role: input.role,
      content: input.content,
      flowId: input.flowId ?? null,
      flowName: input.flowName ?? null,
      feedback: 0,
      trace: input.trace ?? null,
      createdAt: new Date().toISOString(),
    };
    if (input.requestId) {
      (message as StoredMessage & { requestId?: string }).requestId =
        input.requestId;
    }
    store.messages.set(message.id, message);
    if (input.role === "user") touchMockContactLink(store, input.conversationId, message.createdAt);
    if (input.role === "assistant" && input.deferredEffects?.length) {
      enqueueMockTurnEffects(
        store,
        input.conversationId,
        message.id,
        input.deferredEffects,
        message.createdAt
      );
    }
    const conversation = store.conversations.get(input.conversationId);
    if (conversation) {
      // Mirrors `messages_reopen_conversation` (20261228170000): an email with
      // no status is nobody's yet, so it opens too.
      const status = conversation.triage?.status;
      const reopens =
        input.role === "user" && (status === "closed" || (!status && conversation.metadata.origin === "email"));
      await storeTriaged(store, conversation, {
        ...conversation,
        ...(reopens ? { triage: { ...(conversation.triage ?? NO_TRIAGE), status: "open" as const } } : {}),
        updatedAt: message.createdAt,
      });
    }
    return message;
  },

  async claimTurnEffects(input) {
    const cap = Math.max(1, Math.min(Math.floor(input.limit), 100));
    const eligible = [...getStore().turnEffects.values()]
      .filter(
        (effect) =>
          (!input.messageId || effect.messageId === input.messageId) &&
          ((effect.status === "pending" && effect.nextRunAt <= input.now) ||
            (effect.status === "running" &&
              effect.lockedAt !== null &&
              effect.lockedAt <= input.staleBefore))
      )
      .sort((a, b) =>
        a.nextRunAt === b.nextRunAt
          ? a.id.localeCompare(b.id)
          : a.nextRunAt.localeCompare(b.nextRunAt)
      );
    const byOrg = new Map<string, typeof eligible>();
    for (const effect of eligible) {
      const group = byOrg.get(effect.organizationId) ?? [];
      group.push(effect);
      byOrg.set(effect.organizationId, group);
    }
    const fair: typeof eligible = [];
    for (let position = 0; fair.length < eligible.length; position += 1) {
      for (const group of byOrg.values()) if (group[position]) fair.push(group[position]);
    }
    return fair
      .slice(0, cap)
      .map((effect) => {
        const leaseToken = crypto.randomUUID();
        const claimed = {
          ...effect,
          status: "running" as const,
          attempts: effect.attempts + 1,
          leaseToken,
          lockedAt: input.now,
          updatedAt: input.now,
        };
        getStore().turnEffects.set(effect.id, claimed);
        return {
          id: claimed.id,
          organizationId: claimed.organizationId,
          conversationId: claimed.conversationId,
          messageId: claimed.messageId,
          payload: claimed.payload,
          attempts: claimed.attempts,
          leaseToken,
        };
      });
  },

  async appendConversationReferral(id, referral) {
    const store = getStore();
    const conversation = store.conversations.get(id);
    if (!conversation) return;
    store.conversations.set(id, {
      ...conversation,
      metadata: {
        ...conversation.metadata,
        referredTo: [...(conversation.metadata.referredTo ?? []), referral],
      },
    });
  },

  async settleTurnEffect(input) {
    const effects = getStore().turnEffects;
    const effect = effects.get(input.id);
    if (
      !effect ||
      effect.status !== "running" ||
      effect.leaseToken !== input.leaseToken
    ) {
      return false;
    }
    effects.set(input.id, {
      ...effect,
      status: input.succeeded
        ? "succeeded"
        : effect.attempts >= 5
          ? "failed"
          : "pending",
      nextRunAt: input.succeeded
        ? effect.nextRunAt
        : new Date(
            new Date(input.now).getTime() + Math.max(1, effect.attempts) * 60_000
          ).toISOString(),
      leaseToken: null,
      lockedAt: null,
      error: input.succeeded ? "" : input.error ?? "",
      updatedAt: input.now,
    });
    return true;
  },

  async mergeChannelRuntimeState(input) {
    const channels = getStore().teammateChannels;
    const channel = channels.get(input.channelId);
    if (!channel || channel.organizationId !== input.organizationId) return false;
    channels.set(channel.id, { ...channel, runtimeState: { ...(channel.runtimeState ?? {}), ...structuredClone(input.patch) } });
    return true;
  },

  async appendChannelMessage(input) {
    const store = getStore();
    // Strictly increasing per channel: a reply and the marker behind it are
    // written in the same millisecond, and the transcript has to read back in
    // the order they were written (see the Db doc comment).
    const latest = [...store.channelMessages.values()]
      .filter((message) => message.channelId === input.channelId)
      .reduce<string | null>(
        (newest, message) =>
          !newest || message.createdAt > newest ? message.createdAt : newest,
        null
      );
    const now = new Date().toISOString();
    const createdAt =
      latest && latest >= now
        ? new Date(new Date(latest).getTime() + 1).toISOString()
        : now;
    const message: ChannelMessage = {
      id: shortId(),
      organizationId: input.organizationId,
      channelId: input.channelId,
      authorType: input.authorType,
      authorUserId: input.authorUserId ?? null,
      authorTeammateId: input.authorTeammateId ?? null,
      content: input.content,
      mentions: input.mentions ?? [],
      chainId: input.chainId ?? null,
      trace: input.trace ?? null,
      createdAt,
    };
    store.channelMessages.set(message.id, message);
    const channel = store.teammateChannels.get(input.channelId);
    if (channel) {
      // The roster sorts by last activity, so the channel row moves with its
      // transcript the way a Conversation does.
      store.teammateChannels.set(channel.id, {
        ...channel,
        updatedAt: createdAt,
      });
    }
    return message;
  },

  async listChannelMessages(channelId, limit = 100) {
    return [...getStore().channelMessages.values()]
      .filter((message) => message.channelId === channelId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .slice(-limit);
  },

  async listChannelMessageWindows(channelIds, limitPerChannel = 30) {
    const wanted = new Set(channelIds);
    const byChannel = new Map<string, ChannelMessage[]>();
    for (const message of getStore().channelMessages.values()) {
      if (!wanted.has(message.channelId)) continue;
      const rows = byChannel.get(message.channelId);
      if (rows) rows.push(message);
      else byChannel.set(message.channelId, [message]);
    }
    return channelIds.flatMap((channelId) =>
      (byChannel.get(channelId) ?? [])
        .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
        .slice(-limitPerChannel)
    );
  },

  async listChannelChainMessages(channelId, chainId) {
    return [...getStore().channelMessages.values()]
      .filter(
        (message) =>
          message.channelId === channelId && message.chainId === chainId
      )
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
  },

  async getChannelMessage(id) {
    return getStore().channelMessages.get(id) ?? null;
  },
  async listMessageReactions(organizationId, messageId) {
    return [...getStore().messageReactions.values()].filter((r) => r.organizationId === organizationId && r.messageId === messageId);
  },
  async setMessageReaction(reaction, selected) {
    const key = JSON.stringify([reaction.organizationId, reaction.messageId, reaction.actorId, reaction.emoji]);
    if (selected) {
      for (const [previousKey, previous] of getStore().messageReactions) {
        if (previous.organizationId === reaction.organizationId && previous.messageId === reaction.messageId && previous.actorId === reaction.actorId) getStore().messageReactions.delete(previousKey);
      }
      getStore().messageReactions.set(key, reaction);
    }
    else getStore().messageReactions.delete(key);
  },
  async setMessageFeedback(messageId, feedback, reaction: FeedbackReactionId | null = null) {
    const store = getStore();
    const message = store.messages.get(messageId);
    // Only an AI answer takes feedback (#1082).
    if (message?.role === "assistant") {
      store.messages.set(messageId, { ...message, feedback, feedbackReaction: reaction });
      if (feedback === -1 && message.feedback !== -1) {
        const conversation = store.conversations.get(message.conversationId);
        const assistant = conversation?.assistantId ? store.assistants.get(conversation.assistantId) : null;
        if (assistant) await emitMockWebhook(assistant.organizationId, "feedback.negative", { conversationId: message.conversationId, messageId, assistantId: assistant.id });
      }
    }
  },

  async listTraceRetentionPolicies() {
    const store = getStore();
    const retentionDays = store.organization.traceRetentionDays;
    return retentionDays
      ? [{ organizationId: store.organization.id, retentionDays }]
      : [];
  },

  async listTranscriptRetentionPolicies() {
    const store = getStore();
    const retentionDays = store.organization.transcriptRetentionDays;
    return retentionDays
      ? [{ organizationId: store.organization.id, retentionDays }]
      : [];
  },

  async deleteExpiredConversations(organizationId, cutoffIso, limit = Infinity) {
    const store = getStore();
    const cutoff = Date.parse(cutoffIso);
    let deleted = 0;
    // Oldest first, like the SQL, so a bounded call takes the right rows.
    const byAge = [...store.conversations].sort(([, a], [, b]) =>
      a.updatedAt.localeCompare(b.updatedAt)
    );
    for (const [id, conversation] of byAge) {
      if (deleted >= limit) break;
      // Last activity, not creation: a thread still in use is not expired
      // however long ago it was opened. `appendMessage` moves `updatedAt`.
      if (Date.parse(conversation.updatedAt) >= cutoff) continue;
      if (conversation.legalHold) continue;
      const assistant = assistantOfConversation(conversation);
      const teammate = conversation.teammateId
        ? store.teammates.get(conversation.teammateId)
        : undefined;
      const owner = assistant?.organizationId ?? teammate?.organizationId;
      if (owner !== organizationId) continue;
      // Through the same deletion the button uses, so the sweep and a manual
      // delete cannot leave different debris behind.
      dropConversation(store, id);
      deleted += 1;
    }
    return deleted;
  },

  async listRetentionPolicies(kind) {
    const store = getStore();
    const retentionDays =
      kind === "messages"
        ? store.organization.messageRetentionDays
        : store.organization.improvementRetentionDays;
    return retentionDays ? [{ organizationId: store.organization.id, retentionDays }] : [];
  },

  async deleteExpiredMessages(organizationId, cutoffIso, limit = Infinity) {
    const store = getStore();
    const cutoff = Date.parse(cutoffIso);
    let deleted = 0;
    const byAge = [...store.messages].sort(([, a], [, b]) =>
      a.createdAt.localeCompare(b.createdAt)
    );
    for (const [id, message] of byAge) {
      if (deleted >= limit) break;
      if (Date.parse(message.createdAt) >= cutoff) continue;
      const conversation = store.conversations.get(message.conversationId);
      if (!conversation || conversation.legalHold) continue;
      const assistant = assistantOfConversation(conversation);
      const teammate = conversation.teammateId
        ? store.teammates.get(conversation.teammateId)
        : undefined;
      if ((assistant?.organizationId ?? teammate?.organizationId) !== organizationId) continue;
      store.messages.delete(id);
      store.emailMessages.delete(id);
      // The link goes with the message; the Improvement stays.
      for (const [linkId, link] of store.improvementMessages) {
        if (link.messageId === id) store.improvementMessages.delete(linkId);
      }
      const through = conversation.messagesDeletedThrough;
      // A summary must not outlive the messages it describes.
      const metadata = { ...conversation.metadata };
      delete metadata.summary;
      delete metadata.escalationSummary;
      delete metadata.escalationSummaryKey;
      store.conversations.set(conversation.id, {
        ...conversation,
        metadata,
        messagesDeletedThrough:
          through && through > message.createdAt ? through : message.createdAt,
      });
      deleted += 1;
    }
    const notes = [...store.conversationNotes.values()]
      .filter((note) =>
        note.organizationId === organizationId &&
        Date.parse(note.createdAt) < cutoff &&
        !store.conversations.get(note.conversationId)?.legalHold)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, limit);
    for (const note of notes) {
      store.conversationNotes.delete(note.id);
      cascadeMockDelete("conversationNotes", note.id);
    }
    return deleted;
  },

  async deleteExpiredImprovements(organizationId, cutoffIso, limit = Infinity) {
    const store = getStore();
    const expired = [...store.improvements.values()]
      .filter((i) => i.organizationId === organizationId && i.updatedAt < cutoffIso)
      .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
      .slice(0, Number.isFinite(limit) ? limit : undefined);
    for (const improvement of expired) await mockDb.deleteImprovement(improvement.id);
    return expired.length;
  },

  async deleteExpiredWorkActivity(organizationId, cutoffIso, limit = Infinity) {
    const rows = getStore().workActivity;
    const expired = [...rows.values()]
      .filter((row) => row.organizationId === organizationId && row.createdAt < cutoffIso)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .slice(0, Math.max(limit, 1));
    for (const row of expired) rows.delete(row.id);
    // Meeting transcripts follow the same window and are not counted.
    const transcripts = getStore().meetingTranscripts;
    [...transcripts.values()]
      .filter((row) => row.organizationId === organizationId && row.createdAt < cutoffIso)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .slice(0, Math.max(limit, 1))
      .forEach((row) => transcripts.delete(row.id));
    return expired.length;
  },

  async deleteExpiredMemories(organizationId, cutoffIso, limit = Infinity) {
    const store = getStore();
    const cutoff = Date.parse(cutoffIso);
    const expired = [...store.memories.values()]
      .filter(
        // Memories are never edited in place, so creation is their last update.
        (m) => m.organizationId === organizationId && Date.parse(m.createdAt) < cutoff
      )
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .slice(0, limit);
    for (const memory of expired) store.memories.delete(memory.id);
    return expired.length;
  },

  async clearExpiredTraces(organizationId, cutoffIso, limit = Infinity) {
    const store = getStore();
    const cutoff = Date.parse(cutoffIso);
    let cleared = 0;
    const byAge = [...store.messages].sort(([, a], [, b]) =>
      a.createdAt.localeCompare(b.createdAt)
    );
    for (const [id, message] of byAge) {
      if (cleared >= limit) break;
      if (!message.trace) continue;
      if (Date.parse(message.createdAt) >= cutoff) continue;
      const conversation = store.conversations.get(message.conversationId);
      const assistant = conversation
        ? assistantOfConversation(conversation)
        : undefined;
      if (assistant?.organizationId !== organizationId) continue;
      store.messages.set(id, { ...message, trace: null });
      cleared += 1;
    }
    return cleared;
  },

  // --- Improvements ---------------------------------------------------

  async listImprovements(organizationId) {
    const store = getStore();
    return [...store.improvements.values()]
      .filter((i) => i.organizationId === organizationId)
      .map((i): ImprovementListItem => ({
        ...i,
        messageCount: [...store.improvementMessages.values()].filter(
          (l) => l.improvementId === i.id
        ).length,
      }))
      .sort((a, b) => b.seq - a.seq);
  },

  async listImprovementsAssignedTo(organizationId, assigneeId) {
    return [...getStore().improvements.values()]
      .filter((i) => i.organizationId === organizationId && i.assigneeId === assigneeId && i.status !== "archived")
      .sort((a, b) => b.seq - a.seq);
  },

  async createImprovementValidation(organizationId, input) {
    await requireValidationTargets(this, organizationId, input);
    if (input.kind === "replay" && [...getStore().improvementValidations.values()].some((row) => row.improvementId === input.improvementId && row.organizationId === organizationId && row.kind === "replay" && row.status === "pending")) throw new Error("A replay is already pending");
    const row = await this.table("improvementValidations").insert({ ...input, organizationId });
    if (row.kind === "replay") await this.createBackgroundJob({ organizationId, kind: "replay_improvement", payload: { validationId: row.id }, maxAttempts: 1 });
    return row;
  },
  async getAssistantValidationSnapshot(assistantId) {
    const publication = await this.getLatestPublication(assistantId);
    const ids = (await this.listAssistantSourceIds(assistantId)).sort();
    const sources = await Promise.all(ids.map((id) => this.getSource(id)));
    const concepts = [...getStore().concepts.values()].filter((row) => row.sourceId && ids.includes(row.sourceId)).sort((a,b) => a.id.localeCompare(b.id));
    return createHash("sha256").update(JSON.stringify({ publication, sources, concepts })).digest("hex");
  },

  async listImprovementsPage(organizationId, input) {
    const { limit, beforeSeq, status } = normalizeImprovementPageInput(input);
    // The mock twin of `public.matching_improvements`.
    const filters = improvementFilters(input) ?? {};
    const search = filters.search?.toLowerCase();
    const store = getStore();
    const all = (await this.listImprovements(organizationId)).filter((row) => {
      if (search && ![row.title, `IMP-${row.seq}`, ...row.tags].some((value) => value.toLowerCase().includes(search))) return false;
      if (filters.priority && row.priority !== filters.priority) return false;
      if (filters.assigneeId !== undefined && row.assigneeId !== filters.assigneeId) return false;
      if (filters.projectId && row.projectId !== filters.projectId) return false;
      if (filters.assistantId && ![...store.improvementMessages.values()].some((link) => link.improvementId === row.id && store.conversations.get(store.messages.get(link.messageId)?.conversationId ?? "")?.assistantId === filters.assistantId)) return false;
      return true;
    });
    const ordered = status ? all.filter((item) => item.status === status) : all;
    const matchingIndex =
      beforeSeq !== null
        ? ordered.findIndex((item) => item.seq < beforeSeq)
        : 0;
    const start = matchingIndex === -1 ? ordered.length : matchingIndex;
    const slice = ordered.slice(start, start + limit + 1);
    return finalizeImprovementPage(slice, limit);
  },

  async countImprovementsByStatus(organizationId, filters = {}) {
    const counts = Object.fromEntries(IMPROVEMENT_STATUS_VALUES.map((status) => [status, 0])) as Record<ImprovementStatus, number>;
    let cursor: string | null = null;
    do {
      const page = await this.listImprovementsPage(organizationId, { ...filters, limit: 100, cursor });
      for (const row of page.items) counts[row.status] += 1;
      cursor = page.nextCursor;
    } while (cursor);
    return counts;
  },

  async getImprovement(id) {
    return getStore().improvements.get(id) ?? null;
  },

  async createImprovement(organizationId, input) {
    const store = getStore();
    const nextSeq =
      [...store.improvements.values()]
        .filter((i) => i.organizationId === organizationId)
        .reduce((max, i) => Math.max(max, i.seq), 0) + 1;
    const now = new Date().toISOString();
    const improvement: Improvement = {
      id: shortId(),
      organizationId,
      seq: nextSeq,
      title: input.title,
      description: input.description ?? "",
      status: "to_do",
      priority: "none",
      tags: [],
      assigneeId: null,
      dueDate: null,
      projectId: null,
      createdBy: input.createdBy ?? null,
      createdAt: now,
      updatedAt: now,
    };
    store.improvements.set(improvement.id, improvement);
    if (input.messageId) {
      const linkId = shortId();
      store.improvementMessages.set(linkId, {
        id: linkId,
        improvementId: improvement.id,
        messageId: input.messageId,
        createdAt: now,
      });
    }
    const message = input.messageId ? store.messages.get(input.messageId) : null;
    const conversation = message ? store.conversations.get(message.conversationId) : null;
    const assistantId = input.assistantId ?? conversation?.assistantId ?? null;
    await emitMockWebhook(organizationId, "improvement.created", {
      id: improvement.id,
      title: input.messageId || input.source === "flow_action" || input.source === "escalation" ? `Improvement IMP-${improvement.seq}` : improvement.title,
      source: input.source ?? "manual",
      assistantId: assistantId && store.assistants.get(assistantId)?.organizationId === organizationId ? assistantId : null,
    });
    return improvement;
  },

  async updateImprovement(id, patch) {
    const store = getStore();
    const current = store.improvements.get(id);
    if (!current) throw new Error(`Improvement ${id} not found`);
    const updated: Improvement = {
      ...current,
      ...patch,
      updatedAt: new Date().toISOString(),
    };
    store.improvements.set(id, updated);
    return updated;
  },

  async deleteImprovement(id) {
    const store = getStore();
    store.improvements.delete(id);
    dropMockNotices(store, "improvementId", id);
    for (const [key, row] of store.improvementValidations) if (row.improvementId === id) store.improvementValidations.delete(key);
    for (const [lid, link] of store.improvementMessages) {
      if (link.improvementId === id) store.improvementMessages.delete(lid);
    }
    for (const [pid, proposal] of store.improvementProposals) {
      if (proposal.improvementId === id) store.improvementProposals.delete(pid);
    }
  },

  async getImprovementProposal(improvementId) {
    const store = getStore();
    return (
      [...store.improvementProposals.values()].find(
        (p) => p.improvementId === improvementId
      ) ?? null
    );
  },

  async listDueRoutineCandidates({ before, limit }) {
    return [...getStore().teammateRoutines.values()]
      .filter(
        (routine) =>
          routine.enabled && (!routine.lastRunAt || routine.lastRunAt < before)
      )
      .sort((a, b) => (a.lastRunAt ?? "").localeCompare(b.lastRunAt ?? ""))
      .slice(0, limit);
  },

  async claimTeammateRoutine(id, expectedLastRunAt, now) {
    const store = getStore();
    const routine = store.teammateRoutines.get(id);
    // Compare-and-set: another tick that already stamped it wins, and this one
    // gets null rather than a second run.
    if (!routine || (routine.lastRunAt ?? null) !== expectedLastRunAt) return null;
    const claimed = { ...routine, lastRunAt: now, updatedAt: now };
    store.teammateRoutines.set(id, claimed);
    return claimed;
  },

  async recordTeammateRoutineRun(id, input) {
    const store = getStore();
    const routine = store.teammateRoutines.get(id);
    if (!routine) return;
    // Outcome columns only: the instruction may have been edited while the run
    // was in flight, and a run record must not put the old one back.
    store.teammateRoutines.set(id, {
      ...routine,
      lastStatus: input.status,
      lastDetail: input.detail.slice(0, 1000),
    });
  },

  async nextTaskSeq(projectId) {
    const store = getStore();
    if (!store.projects.has(projectId)) throw new Error("not found");
    const seq = store.taskCounters.get(projectId) ?? 1;
    store.taskCounters.set(projectId, seq + 1);
    return seq;
  },

  async getMemoryDocument(organizationId, owner) {
    return (
      [...getStore().memoryDocuments.values()].find(
        (doc) => doc.organizationId === organizationId && ownerMatches(doc, owner)
      ) ?? null
    );
  },

  async writeMemoryDocument(input) {
    const store = getStore();
    // Monotonic, not `Date.now()`: two writes in one millisecond would tie, and
    // "newest first" would then be decided by whatever order the map happened
    // to yield. The same coin flip 98c5df54 fixed for another list.
    const now = new Date(monotonicNow()).toISOString();
    const existing = [...store.memoryDocuments.values()].find(
      (doc) =>
        doc.organizationId === input.organizationId &&
        ownerMatches(doc, input.owner)
    );
    if (
      input.expectedUpdatedAt !== undefined &&
      (existing?.updatedAt ?? null) !== input.expectedUpdatedAt
    ) {
      throw new MemoryDocumentConflictError();
    }
    const body = capMemoryDocument(input.body);
    const document: MemoryDocument = existing
      ? { ...existing, body, updatedAt: now }
      : {
          id: shortId(),
          organizationId: input.organizationId,
          memberId: input.owner.scope === "user" ? input.owner.memberId : null,
          teammateId:
            input.owner.scope === "agent" ? input.owner.teammateId : null,
          projectId:
            input.owner.scope === "project" ? input.owner.projectId : null,
          scope: input.owner.scope,
          body,
          createdAt: now,
          updatedAt: now,
        };
    store.memoryDocuments.set(document.id, document);
    // The history entry is not optional: a body that changed with no record of
    // who changed it is exactly the write nobody can audit or revert.
    const entryId = shortId();
    store.memoryDocumentEntries.set(entryId, {
      id: entryId,
      organizationId: input.organizationId,
      documentId: document.id,
      teammateId: input.teammateId ?? null,
      authorId: input.authorId ?? null,
      note: input.note ?? "",
      bodyBefore: existing?.body ?? "",
      createdAt: now,
    });
    return document;
  },

  async listMemoryDocumentEntries(organizationId, documentId, limit = 50) {
    return [...getStore().memoryDocumentEntries.values()]
      .filter(
        (entry) =>
          entry.organizationId === organizationId &&
          entry.documentId === documentId
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  },

  async revertMemoryDocument(input) {
    const store = getStore();
    const entry = store.memoryDocumentEntries.get(input.entryId);
    if (!entry) throw new Error("No such memory history entry");
    const document = store.memoryDocuments.get(entry.documentId);
    if (!document) throw new Error("No such memory document");
    const now = new Date(monotonicNow()).toISOString();
    const restored: MemoryDocument = {
      ...document,
      body: entry.bodyBefore,
      updatedAt: now,
    };
    store.memoryDocuments.set(restored.id, restored);
    const entryId = shortId();
    store.memoryDocumentEntries.set(entryId, {
      id: entryId,
      organizationId: document.organizationId,
      documentId: document.id,
      teammateId: null,
      authorId: input.authorId ?? null,
      note: "Reverted an earlier write",
      bodyBefore: document.body,
      createdAt: now,
    });
    return restored;
  },

  async getImprovementProposalById(id) {
    return getStore().improvementProposals.get(id) ?? null;
  },

  async createImprovementProposal(input) {
    const store = getStore();
    // At most one live proposal per improvement, replace any prior draft.
    for (const [pid, proposal] of store.improvementProposals) {
      if (proposal.improvementId === input.improvementId) {
        store.improvementProposals.delete(pid);
      }
    }
    const now = new Date().toISOString();
    const proposal: ImprovementProposal = {
      id: shortId(),
      organizationId: input.organizationId,
      improvementId: input.improvementId,
      status: "draft",
      payload: input.payload,
      dismissReason: "",
      acceptedConceptId: null,
      createdAt: now,
      updatedAt: now,
    };
    store.improvementProposals.set(proposal.id, proposal);
    return proposal;
  },

  async updateImprovementProposal(id, patch) {
    const store = getStore();
    const current = store.improvementProposals.get(id);
    if (!current) throw new Error(`Improvement proposal ${id} not found`);
    const updated: ImprovementProposal = {
      ...current,
      ...(patch.status !== undefined ? { status: patch.status } : {}),
      ...(patch.dismissReason !== undefined ? { dismissReason: patch.dismissReason } : {}),
      ...(patch.acceptedConceptId !== undefined
        ? { acceptedConceptId: patch.acceptedConceptId }
        : {}),
      updatedAt: new Date().toISOString(),
    };
    store.improvementProposals.set(id, updated);
    return updated;
  },

  async listImprovementMessages(improvementId) {
    const store = getStore();
    const allMessages = [...store.messages.values()];
    return [...store.improvementMessages.values()]
      .filter((l) => l.improvementId === improvementId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1))
      .flatMap((link): ImprovementAssociation[] => {
        const message = store.messages.get(link.messageId);
        if (!message) return [];
        const conversation = store.conversations.get(message.conversationId);
        if (!conversation) return [];
        const own = allMessages
          .filter((m) => m.conversationId === conversation.id)
          .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
        const assistant = assistantOfConversation(conversation);
        const enriched: InboxConversation = {
          ...conversation,
          assistantTitle: assistant?.title ?? "",
          collectionName: conversation.collectionId
            ? (store.collections.get(conversation.collectionId)?.name ?? null)
            : null,
          messageCount: own.length,
          flowNames: [
            ...new Set(own.map((m) => m.flowName).filter((n): n is string => !!n)),
          ],
          notificationOnly:
            own.length > 0 && own.every((m) => isProactiveMessage(m.content)),
          feedback: own.some((m) => m.feedback === 1)
            ? 1
            : own.some((m) => m.feedback === -1)
              ? -1
              : 0,
        };
        return [
          {
            linkId: link.id,
            messageId: link.messageId,
            conversationId: conversation.id,
            message,
            transcript: own,
            conversation: enriched,
          },
        ];
      });
  },

  async getImprovementAssociationPage(improvementId, page = {}) {
    const offset = Math.max(0, Math.floor(page.offset ?? 0));
    const limit = Math.max(1, Math.min(Math.floor(page.limit ?? 1), 10));
    const all = await mockDb.listImprovementMessages(improvementId);
    const associations = all.slice(offset, offset + limit);
    return {
      associations,
      total: all.length,
      offset,
      nextOffset: offset + associations.length < all.length ? offset + limit : null,
    };
  },

  async linkImprovementMessage(improvementId, messageId) {
    const store = getStore();
    const exists = [...store.improvementMessages.values()].some(
      (l) => l.improvementId === improvementId && l.messageId === messageId
    );
    if (exists) return;
    const linkId = shortId();
    store.improvementMessages.set(linkId, {
      id: linkId,
      improvementId,
      messageId,
      createdAt: new Date().toISOString(),
    });
  },

  async unlinkImprovementMessage(improvementId, messageId) {
    const store = getStore();
    for (const [lid, link] of store.improvementMessages) {
      if (link.improvementId === improvementId && link.messageId === messageId) {
        store.improvementMessages.delete(lid);
      }
    }
  },

  async listConversationImprovementLinks(conversationId) {
    const store = getStore();
    const messageIds = new Set(
      [...store.messages.values()]
        .filter((m) => m.conversationId === conversationId)
        .map((m) => m.id)
    );
    return [...store.improvementMessages.values()]
      .filter((l) => messageIds.has(l.messageId))
      .flatMap((link): ImprovementMessageLink[] => {
        const improvement = store.improvements.get(link.improvementId);
        if (!improvement) return [];
        return [
          {
            messageId: link.messageId,
            improvementId: improvement.id,
            seq: improvement.seq,
            title: improvement.title,
          },
        ];
      });
  },

  // --- Org-level knowledge hub (PRD #726) ---------------------------------

  async listOrgKnowledgeSources(organizationId, filter) {
    const store = getStore();
    const query = (filter.query ?? "").trim().toLowerCase();
    const usage = new Map((await this.getSourceUsage(organizationId, new Date().toISOString())).map(row => [row.sourceId, row]));
    const matches = [...store.sources.values()].filter((source) => {
      if (!filter.kinds.includes(source.kind)) return false;
      if (filter.unused && usage.get(source.id)?.unused90 === false) return false;
      const collection = store.collections.get(source.collectionId);
      if (collection?.organizationId !== organizationId) return false;
      if (filter.status && source.status !== filter.status) return false;
      if (query && !source.name.toLowerCase().includes(query)) return false;
      if (
        filter.assistantId &&
        !store.assistantSources.has(`${filter.assistantId}:${source.id}`)
      )
        return false;
      return true;
    });
    matches.sort((a, b) => compareOrgKnowledgeSources(filter)({ ...a, usage: usage.get(a.id) }, { ...b, usage: usage.get(b.id) }));

    const statusCounts = { processing: 0, ready: 0, error: 0 };
    for (const source of matches) statusCounts[source.status] += 1;

    const pageSize = filter.pageSize ?? 25;
    const page = filter.page ?? 1;
    const slice = matches.slice((page - 1) * pageSize, page * pageSize);

    const items = slice.map((source) => {
      let conceptCount = 0;
      let answerPreview = "";
      for (const concept of store.concepts.values()) {
        if (concept.sourceId !== source.id) continue;
        if (concept.generationId !== source.activeGenerationId) continue;
        conceptCount += 1;
        if (source.kind === "faq" && !answerPreview)
          answerPreview = concept.body.slice(0, 200);
      }
      const linkedAssistants = [...store.assistantSources.values()]
        .filter((link) => link.sourceId === source.id)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
        .map((link) => ({
          assistantId: link.assistantId,
          assistantName: store.assistants.get(link.assistantId)?.title ?? "",
          directAccess: link.directAccess,
        }));
      return {
        id: source.id,
        usage: usage.get(source.id),
        collectionId: source.collectionId,
        name: source.name,
        kind: source.kind,
        status: source.status,
        error: source.error,
        config: source.config,
        lastCrawledAt: source.lastCrawledAt,
        originalObjectPath: source.originalObjectPath,
        createdAt: source.createdAt,
        updatedAt: source.updatedAt,
        conceptCount,
        answerPreview,
        linkedAssistants,
      };
    });

    return { items, total: matches.length, statusCounts, qualityAvailable: true };
  },

  async listOrgKnowledgeSourceOptions(organizationId, filter) {
    const store = getStore();
    const sources = [...store.sources.values()]
      .filter((source) =>
        filter.kinds.includes(source.kind) &&
        store.collections.get(source.collectionId)?.organizationId === organizationId
      )
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt) || (a.id < b.id ? 1 : a.id > b.id ? -1 : 0));
    return {
      items: sources.slice(0, filter.limit).map((source) => ({
        id: source.id,
        name: source.name,
        kind: source.kind,
        collectionId: source.collectionId,
      })),
      total: sources.length,
    };
  },

  async listOrgFaqs(organizationId) {
    const store = getStore();
    const page = await mockDb.listOrgKnowledgeSources(organizationId, {
      kinds: ["faq"],
      pageSize: Number.MAX_SAFE_INTEGER,
    });
    return page.items.map((item) => {
      let answer = "";
      for (const concept of store.concepts.values()) {
        if (
          concept.sourceId === item.id &&
          concept.generationId ===
            store.sources.get(item.id)?.activeGenerationId
        ) {
          answer = concept.body;
          break;
        }
      }
      return { sourceId: item.id, question: item.name, answer };
    });
  },

  async listConceptsBySource(sourceId, limit) {
    const store = getStore();
    return [...getStore().concepts.values()]
      .filter(
        (c) =>
          c.sourceId === sourceId &&
          c.generationId === store.sources.get(sourceId)?.activeGenerationId
      )
      .sort((a, b) => (a.path < b.path ? -1 : 1))
      .slice(0, limit ?? 500);
  },

  async listSourceDocuments(sourceId, options) {
    const store = getStore();
    const pageSize = Math.max(1, options?.pageSize ?? SOURCE_DOCUMENTS_PAGE_SIZE);
    const page = Math.max(1, options?.page ?? 1);
    const ascending = options?.ascending ?? false;
    const chunked = new Set(
      [...store.chunks.values()].map((chunk) => chunk.conceptId)
    );
    const all = [...store.concepts.values()]
      .filter(
        (concept) =>
          concept.sourceId === sourceId &&
          concept.generationId === store.sources.get(sourceId)?.activeGenerationId
      )
      // The same three states the badge shows, and the same rule the SQL
      // read applies: Excluded is the flag, Ready and Pending differ by
      // whether the Document has chunks.
      .filter(concept => !options?.trustTier || trustTier(concept.frontmatter) === options.trustTier)
      .filter((concept) => {
        if (!options?.status) return true;
        if (options.status === "excluded") return concept.excluded;
        if (concept.excluded) return false;
        return options.status === "ready"
          ? chunked.has(concept.id)
          : !chunked.has(concept.id);
      })
      // `||`, not `??`: SQL reads the title through
      // `nullif(frontmatter->>'title', '')`, so an empty string is no title
      // and falls back to the path. A crawled page with an empty `<title>`
      // stores exactly that, and it is the sort key as well as the cell.
      .map((concept) => ({
        concept,
        title: concept.frontmatter.title || concept.path,
      }))
      // The comparator is shared with the SQL read (`@agent-hub/core`), or the
      // two orders drift and a row goes missing across a page boundary.
      .sort((a, b) =>
        compareSourceDocuments({ sort: options?.sort, ascending })(
          { id: a.concept.id, title: a.title, createdAt: a.concept.createdAt },
          { id: b.concept.id, title: b.title, createdAt: b.concept.createdAt }
        )
      )
      .map((entry) => entry.concept);
    const from = (page - 1) * pageSize;
    return {
      items: all.slice(from, from + pageSize).map((concept) => ({
        id: concept.id,
        trustTier: trustTier(concept.frontmatter),
        path: concept.path,
        title: concept.frontmatter.title || concept.path,
        resourceUrl: concept.frontmatter.resource ?? null,
        excluded: concept.excluded,
        indexed: chunked.has(concept.id),
        createdAt: concept.createdAt,
      })),
      total: all.length,
      qualityAvailable: true,
    };
  },

  async setConceptSummary(conceptId, input) {
    const store = getStore();
    const concept = store.concepts.get(conceptId);
    if (!concept) return null;
    // Write-once, the mock's half of the `.is("summary", null)` guard: the
    // second of two concurrent openers reads the first's summary.
    if (concept.summary !== null) return concept;
    const updated: Concept = {
      ...concept,
      summary: input.text,
      summaryGenerated: { by: input.by, at: input.at },
    };
    store.concepts.set(conceptId, updated);
    return updated;
  },

  async getSourceDocumentByPath(sourceId, documentPath) {
    const store = getStore();
    const active = store.sources.get(sourceId)?.activeGenerationId;
    // Lowest id wins a duplicate path, the SQL read's tie-break.
    const rows = [...store.concepts.values()]
      .filter(
        (concept) =>
          concept.sourceId === sourceId &&
          concept.path === documentPath &&
          concept.generationId === active
      )
      .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
    return rows[0] ?? null;
  },

  async countLiveMemoriesByPath(sourceId, documentPaths) {
    const wanted = new Set(documentPaths);
    const counts: Record<string, number> = {};
    for (const memory of getStore().knowledgeMemories.values()) {
      if (memory.sourceId !== sourceId) continue;
      if (memory.forgottenAt !== null) continue;
      if (!wanted.has(memory.documentPath)) continue;
      counts[memory.documentPath] = (counts[memory.documentPath] ?? 0) + 1;
    }
    return counts;
  },

  async getMemoryExtraction(sourceId, documentPath) {
    return getStore().memoryExtractions.get(`${sourceId}::${documentPath}`) ?? null;
  },

  async listMemoryExtractions(sourceId) {
    return [...getStore().memoryExtractions.values()]
      .filter((row) => row.sourceId === sourceId)
      .sort((a, b) => (a.documentPath < b.documentPath ? -1 : 1));
  },

  async recordMemoryExtraction(input) {
    const store = getStore();
    const key = `${input.sourceId}::${input.documentPath}`;
    const now = new Date().toISOString();
    const existing = store.memoryExtractions.get(key);
    const row: KnowledgeMemoryExtraction = {
      id: existing?.id ?? shortId(),
      ...input,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    store.memoryExtractions.set(key, row);
    return row;
  },

  async countConceptChunks(conceptId) {
    return [...getStore().chunks.values()].filter(
      (chunk) => chunk.conceptId === conceptId
    ).length;
  },

  async listAssistantSourceIds(assistantId) {
    const store = getStore();
    return [...store.assistantSources.values()]
      .filter((link) => link.assistantId === assistantId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((link) => link.sourceId);
  },

  async listSourceAssistantLinks(sourceId) {
    const store = getStore();
    return [...store.assistantSources.values()]
      .filter((link) => link.sourceId === sourceId)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
      .map((link) => ({
        assistantId: link.assistantId,
        assistantName: store.assistants.get(link.assistantId)?.title ?? "",
        directAccess: link.directAccess,
      }));
  },

  async setSourceAssistantLinks(sourceId, assistantIds) {
    const store = getStore();
    const wanted = new Set(assistantIds);
    for (const [key, link] of store.assistantSources) {
      if (link.sourceId === sourceId && !wanted.has(link.assistantId))
        store.assistantSources.delete(key);
    }
    const now = new Date().toISOString();
    for (const assistantId of wanted) {
      const key = `${assistantId}:${sourceId}`;
      if (store.assistantSources.has(key)) continue; // keeps direct_access
      store.assistantSources.set(key, {
        assistantId,
        sourceId,
        directAccess: false,
        createdAt: now,
      });
    }
  },

  async setSourceDirectAccess(sourceId, assistantId, directAccess) {
    const store = getStore();
    const link = store.assistantSources.get(`${assistantId}:${sourceId}`);
    if (link)
      store.assistantSources.set(`${assistantId}:${sourceId}`, {
        ...link,
        directAccess,
      });
  },

  async getInsightsOverview(organizationId, filters) {
    const [conversations, assistants] = await Promise.all([
      Promise.resolve(inboxConversationRows(organizationId)),
      mockDb.listAssistants(organizationId),
    ]);
    return computeInsightsOverview(
      conversations,
      listMockInsightsMessages(organizationId),
      assistants,
      listMockWebsiteSources(organizationId),
      filters,
      [...getStore().responseTargets.values()]
    );
  },

  // --- Alerts -----------------------------------------------------------

  async listAlerts(organizationId) {
    const store = getStore();
    return [...store.alerts.values()]
      .filter((a) => a.organizationId === organizationId)
      .sort((a, b) => (a.detectedAt < b.detectedAt ? 1 : -1));
  },

  async listActiveAlerts(organizationId, limit = 5) {
    const store = getStore();
    return [...store.alerts.values()]
      .filter((a) => a.organizationId === organizationId && a.status === "active")
      .sort((a, b) => (a.detectedAt < b.detectedAt ? 1 : -1))
      .slice(0, limit);
  },

  async countActiveAlerts(organizationId) {
    const store = getStore();
    return [...store.alerts.values()].filter(
      (a) => a.organizationId === organizationId && a.status === "active"
    ).length;
  },

  async raiseAlert(organizationId, input) {
    const store = getStore();
    const now = new Date().toISOString();
    if (input.sourceKey) {
      const existing = [...store.alerts.values()].find(
        (a) =>
          a.organizationId === organizationId &&
          a.sourceKey === input.sourceKey &&
          a.status === "active"
      );
      if (existing) {
        const refreshed: Alert = {
          ...existing,
          type: input.type,
          title: input.title,
          detail: input.detail,
          detectedAt: now,
        };
        store.alerts.set(refreshed.id, refreshed);
        return refreshed;
      }
    }
    const alert: Alert = {
      id: shortId(),
      organizationId,
      type: input.type,
      title: input.title,
      detail: input.detail,
      status: "active",
      sourceKey: input.sourceKey ?? null,
      detectedAt: now,
      resolvedAt: null,
      resolvedBy: null,
    };
    store.alerts.set(alert.id, alert);
    await noticeMockAlert(alert);
    await emitMockAlertRaised(alert);
    return alert;
  },

  async updateAlert(id, patch, updatedBy) {
    const store = getStore();
    const current = store.alerts.get(id);
    if (!current) throw new Error(`Alert ${id} not found`);
    const next: Alert = { ...current, ...patch,
      ...(patch.status ? { resolvedAt: patch.status === "resolved" ? new Date().toISOString() : null,
        resolvedBy: patch.status === "resolved" ? updatedBy ?? null : null } : {}) };
    store.alerts.set(id, next);
    if (next.status !== current.status) await noticeMockAlert(next);
    if (next.status !== current.status) {
      if (next.status === "active") await emitMockAlertRaised(next);
      else await emitMockWebhook(next.organizationId, "alert.resolved", { id, type: next.type, title: next.title });
    }
    return next;
  },

  async resolveAlert(id, resolvedBy) {
    const store = getStore();
    const current = store.alerts.get(id);
    if (!current) throw new Error(`Alert ${id} not found`);
    const resolved: Alert = {
      ...current,
      status: "resolved",
      resolvedAt: new Date().toISOString(),
      resolvedBy: resolvedBy ?? null,
    };
    store.alerts.set(id, resolved);
    readMockNotices("alertId", id);
    if (current.status !== "resolved") await emitMockWebhook(resolved.organizationId, "alert.resolved", { id, type: resolved.type, title: resolved.title });
    return resolved;
  },

  async resolveAlertsByKey(organizationId, sourceKey) {
    const store = getStore();
    const now = new Date().toISOString();
    for (const [id, alert] of store.alerts) {
      if (
        alert.organizationId === organizationId &&
        alert.sourceKey === sourceKey &&
        alert.status === "active"
      ) {
        store.alerts.set(id, {
          ...alert,
          status: "resolved",
          resolvedAt: now,
          resolvedBy: null,
        });
        readMockNotices("alertId", id);
        await emitMockWebhook(organizationId, "alert.resolved", { id, type: alert.type, title: alert.title });
      }
    }
  },

  // --- AI usage ledger -------------------------------------------------------

  async recordAiUsage(rows) {
    const store = getStore();
    const createdAt = new Date().toISOString();
    for (const row of rows) store.aiUsage.push({ ...row, createdAt });
  },

  async getOrgTokensUsedToday(organizationId) {
    const store = getStore();
    const dayStart = new Date().toISOString().slice(0, 10);
    return store.aiUsage
      .filter(
        (u) =>
          u.organizationId === organizationId &&
          u.createdAt.slice(0, 10) === dayStart
      )
      .reduce((sum, u) => sum + u.inputTokens + u.outputTokens, 0);
  },

  async getOrgCostUsedToday(organizationId) {
    const store = getStore();
    const dayStart = new Date().toISOString().slice(0, 10);
    return store.aiUsage
      .filter(
        (u) =>
          u.organizationId === organizationId &&
          u.createdAt.slice(0, 10) === dayStart
      )
      .reduce(
        (sum, u) =>
          sum + estimateCostEur(u.provider, u.modelId, u.inputTokens, u.outputTokens),
        0
      );
  },

  async rollupUsageDaily(days = 2) {
    return rollupUsage(getStore(), days);
  },

  async rollupUsageCatchUp(maxDays = 35) {
    const store = getStore();
    const cap = Math.max(maxDays, 2);
    const today = utcDayBack(0);
    const closed = store.usageRollupClosedThrough;
    const gap = closed
      ? Math.round((Date.parse(today) - Date.parse(closed)) / 86_400_000)
      : cap;
    const upserted = await this.rollupUsageDaily(Math.min(cap, Math.max(2, gap)));
    const yesterday = utcDayBack(1);
    if (!closed || yesterday > closed) store.usageRollupClosedThrough = yesterday;
    return upserted;
  },

  async getOrgUsageDaily(organizationId, days = 30) {
    const store = getStore();
    const today = utcDayBack(0);
    const startDay = utcDayBack(Math.max(days, 1) - 1);
    // Closed days come from the rollup; today is aggregated live from the raw
    // ledger (the two ranges are disjoint, so no double counting).
    const rows: UsageDailyRow[] = [];
    for (const row of store.usageDaily.values()) {
      if (row.organizationId !== organizationId) continue;
      if (row.day >= today || row.day < startDay) continue;
      rows.push(usageDailyRowOf(row));
    }
    const liveBounds = {
      organizationId,
      startDay: today,
      endDay: utcDayBack(-1),
    };
    for (const row of aggregateLedger(store.aiUsage, liveBounds).values()) {
      rows.push(usageDailyRowOf(row));
    }
    for (const row of aggregateCrawls(store.runtimeEvents, liveBounds).values()) {
      rows.push(usageDailyRowOf(row));
    }
    return rows.sort(
      (a, b) =>
        b.day.localeCompare(a.day) ||
        a.kind.localeCompare(b.kind) ||
        a.credentialKind.localeCompare(b.credentialKind) ||
        a.provider.localeCompare(b.provider) ||
        a.modelId.localeCompare(b.modelId)
    );
  },

  async getOrgUsageMeters(organizationId, from, to) {
    const store = getStore();
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    const { cutLo, cutHi } = usageWindowCuts(from, to);
    const liveLo = Math.min(cutLo, toMs);
    const liveHi = Math.max(cutHi, fromMs);
    // Instants, never ISO strings: two spellings of the same moment must not
    // compare differently, and lexicographic order is not chronological order.
    const inLiveRange = (createdAt: string): boolean => {
      const at = Date.parse(createdAt);
      return (at >= fromMs && at < liveLo) || (at >= liveHi && at < toMs);
    };

    const meters = new Map<string, UsageMeterRow>();
    const add = (
      row: Omit<UsageMeterRow, "resource"> & { kind: UsageDailyRow["kind"] }
    ) => {
      const resource = usageResourceOf(row.kind);
      const key = `${resource}|${row.credentialKind}|${row.provider}|${row.modelId}`;
      const at =
        meters.get(key) ??
        ({
          resource,
          credentialKind: row.credentialKind,
          provider: row.provider,
          modelId: row.modelId,
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          units: 0,
        } satisfies UsageMeterRow);
      at.calls += row.calls;
      at.inputTokens += row.inputTokens;
      at.outputTokens += row.outputTokens;
      at.units += row.units;
      meters.set(key, at);
    };

    // Whole closed days, from the rollup.
    const dayLo = new Date(cutLo).toISOString().slice(0, 10);
    const dayHi = new Date(cutHi).toISOString().slice(0, 10);
    for (const row of store.usageDaily.values()) {
      if (row.organizationId !== organizationId) continue;
      if (row.day < dayLo || row.day >= dayHi) continue;
      add(row);
    }
    // Partial ends, live from the raw sources.
    for (const u of store.aiUsage) {
      if (u.organizationId !== organizationId) continue;
      if (!inLiveRange(u.createdAt)) continue;
      add({
        kind: usageKindOfStage(u.stage),
        credentialKind: u.credentialKind ?? "unknown",
        provider: u.provider,
        modelId: u.modelId,
        calls: 1,
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
        units: 0,
      });
    }
    for (const e of store.runtimeEvents) {
      if (e.organizationId !== organizationId) continue;
      if (e.kind !== "crawl" || e.status !== "succeeded") continue;
      const pages = e.pageCount ?? 0;
      if (pages <= 0) continue;
      if (!inLiveRange(e.createdAt)) continue;
      add({
        kind: "crawl",
        credentialKind: crawlMeterCredentialKind(e.credentialKind),
        provider: e.crawlerProvider ?? "unknown",
        modelId: "",
        calls: 1,
        inputTokens: 0,
        outputTokens: 0,
        units: pages,
      });
    }
    return [...meters.values()];
  },

  async recordUsageEvents(events) {
    const store = getStore();
    const occurredAt = new Date().toISOString();
    for (const event of events) {
      store.usageEvents.push({
        ...event,
        spenders: event.spenders ?? {},
        surface: event.surface ?? null,
        assistantId: event.assistantId ?? null,
        conversationId: event.conversationId ?? null,
        occurredAt,
      });
    }
  },

  async getOrgUsageEvents(organizationId, from, to) {
    const store = getStore();
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    const rows = new Map<string, UsageEventRow>();
    for (const event of store.usageEvents) {
      if (event.organizationId !== organizationId) continue;
      const at = Date.parse(event.occurredAt);
      if (at < fromMs || at >= toMs) continue;
      const key = `${event.operation}|${event.unit}|${event.status}`;
      const row =
        rows.get(key) ??
        ({
          operation: event.operation,
          unit: event.unit,
          status: event.status,
          quantity: 0,
          calls: 0,
        } satisfies UsageEventRow);
      row.quantity += event.quantity;
      row.calls += 1;
      rows.set(key, row);
    }
    return [...rows.values()];
  },

  async getOrgUsageSpenders(organizationId, from, to) {
    const store = getStore();
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    const { cutLo, cutHi } = usageWindowCuts(from, to);
    const liveLo = Math.min(cutLo, toMs);
    const liveHi = Math.max(cutHi, fromMs);

    const rows = new Map<string, UsageSpenderRow>();
    const add = (row: Omit<UsageSpenderAggregate, "organizationId" | "day">) => {
      const key = [
        row.memberId,
        row.teammateId,
        row.apiKeyId,
        row.routineId,
        row.flowId,
        row.assistantId,
        row.surface,
        row.credentialKind,
        row.provider,
        row.modelId,
      ].join("|");
      // The rollup keys absent identities as '', the domain's "nobody" is null.
      const id = (value: string): string | null => value || null;
      const at =
        rows.get(key) ??
        ({
          spenders: {
            memberId: id(row.memberId),
            teammateId: id(row.teammateId),
            apiKeyId: id(row.apiKeyId),
            routineId: id(row.routineId),
            flowId: id(row.flowId),
          },
          assistantId: id(row.assistantId),
          surface: id(row.surface) as UsageSpenderRow["surface"],
          credentialKind: row.credentialKind as UsageSpenderRow["credentialKind"],
          provider: row.provider,
          modelId: row.modelId,
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
          // Crawl telemetry carries no spender, so this read is model-only
          // until it does; a non-token unit cannot appear here.
          units: 0,
        } satisfies UsageSpenderRow);
      at.calls += row.calls;
      at.inputTokens += row.inputTokens;
      at.outputTokens += row.outputTokens;
      rows.set(key, at);
    };

    // Whole closed days, from the rollup.
    const dayLo = new Date(cutLo).toISOString().slice(0, 10);
    const dayHi = new Date(cutHi).toISOString().slice(0, 10);
    for (const row of store.usageSpenderDaily.values()) {
      if (row.organizationId !== organizationId) continue;
      if (row.day < dayLo || row.day >= dayHi) continue;
      add(row);
    }
    // Partial head and tail, live from the raw ledger. Instants, never ISO
    // strings: two spellings of the same moment must not compare differently.
    for (const u of store.aiUsage) {
      if (u.organizationId !== organizationId) continue;
      const at = Date.parse(u.createdAt);
      const inLive =
        (at >= fromMs && at < liveLo) || (at >= liveHi && at < toMs);
      if (!inLive) continue;
      add({
        ...spenderIdentityOf(u),
        calls: 1,
        inputTokens: u.inputTokens,
        outputTokens: u.outputTokens,
      });
    }
    return [...rows.values()];
  },

  async listPublishedAvailabilityTargets(organizationId, limit = 200) {
    const store = getStore();
    const latest = (id: string) =>
      Math.max(
        0,
        ...[...store.availabilityChecks.values()]
          .filter((c) => c.assistantId === id)
          .map((c) => Date.parse(c.checkedAt)),
      );
    const targets = [...store.assistants.values()]
      .filter(
        (a) =>
          (organizationId === null || a.organizationId === organizationId) &&
          [...store.publications.values()].some((p) => p.assistantId === a.id),
      )
      .sort((a, b) => latest(a.id) - latest(b.id) || a.id.localeCompare(b.id))
      .map((a) => ({
        id: a.id,
        organizationId: a.organizationId,
        title: a.title,
      }));
    return organizationId === null
      ? targets.slice(0, Math.min(200, Math.max(1, limit)))
      : targets;
  },
  async recordAssistantAvailability(checks) {
    const store = getStore();
    // Validate the whole batch before mutating, like a single database insert.
    for (const check of checks) {
      if (store.assistants.get(check.assistantId)?.organizationId !== check.organizationId)
        throw new Error("Assistant organization mismatch");
      if (!Number.isFinite(Date.parse(check.checkedAt))) throw new Error("Invalid check timestamp");
    }
    for (const check of checks) {
      const key = `${check.assistantId}:${Math.floor(Date.parse(check.checkedAt) / 300000)}`;
      if (!store.availabilityChecks.has(key))
        store.availabilityChecks.set(key, { ...check, checkedAt: new Date(check.checkedAt).toISOString() });
    }
    const cutoff = Date.now() - 400 * 86400000;
    for (const [key, c] of store.availabilityChecks)
      if (Date.parse(c.checkedAt) < cutoff) store.availabilityChecks.delete(key);
  },
  async getAssistantAvailability(organizationId, from, to) {
    const grouped = new Map<string, AssistantAvailabilityFact>();
    for (const c of getStore().availabilityChecks.values()) {
      if (
        c.organizationId !== organizationId ||
        Date.parse(c.checkedAt) < Date.parse(from) ||
        Date.parse(c.checkedAt) >= Date.parse(to) ||
        // The public demo holds the checks of the hours to come as well.
        Date.parse(c.checkedAt) > Date.now()
      )
        continue;
      const day = c.checkedAt.slice(0, 10),
        key = `${c.assistantId}:${day}:${c.status}:${c.issue}`;
      const fact = grouped.get(key) ?? {
        assistantId: c.assistantId,
        day,
        status: c.status,
        issue: c.issue,
        checks: 0,
        lastCheckedAt: c.checkedAt,
      };
      fact.checks++;
      if (c.checkedAt > fact.lastCheckedAt) fact.lastCheckedAt = c.checkedAt;
      grouped.set(key, fact);
    }
    return [...grouped.values()];
  },
  async getModerationCounts(organizationId, from, to, assistantId) {
    const store = getStore();
    const result = { visitors: 0, answers: 0 };
    for (const message of store.messages.values()) {
      const conversation = store.conversations.get(message.conversationId);
      const assistant = conversation?.assistantId ? store.assistants.get(conversation.assistantId) : null;
      if (message.role !== "assistant" || !conversation || conversation.teammateId || conversation.subjectType === "member" || assistant?.organizationId !== organizationId || (assistantId && assistant.id !== assistantId) || message.createdAt < from || message.createdAt >= to) continue;
      const flags = (message.trace?.guardrails ?? []).filter(check => check.type === "moderation" && check.flagged === true);
      if (flags.some(check => check.target !== "answer")) result.visitors++;
      if (flags.some(check => check.target === "answer")) result.answers++;
    }
    return result;
  },

  async getOrgDashboardFacts(organizationId, from, to) {
    const store = getStore();
    const fromMs = Date.parse(from);
    const toMs = Date.parse(to);
    // Instants, never ISO strings: two spellings of the same moment must not
    // compare differently.
    const inWindow = (iso: string) => {
      const at = Date.parse(iso);
      return at >= fromMs && at < toMs;
    };
    const dayOf = (iso: string) => new Date(iso).toISOString().slice(0, 10);
    const group = <T extends object>(
      rows: Map<string, T>,
      key: unknown[],
      create: () => T,
      add: (row: T) => void
    ) => {
      const id = JSON.stringify(key);
      const row = rows.get(id) ?? create();
      add(row);
      rows.set(id, row);
    };

    const usage = new Map<string, DashboardFacts["usage"][number]>();
    for (const u of store.aiUsage) {
      if (u.organizationId !== organizationId || !inWindow(u.createdAt)) continue;
      const base = {
        day: dayOf(u.createdAt),
        surface: u.surface ?? null,
        stage: u.stage,
        provider: u.provider,
        modelId: u.modelId,
        assistantId: u.assistantId ?? null,
      };
      group(
        usage,
        Object.values(base),
        () => ({ ...base, calls: 0, inputTokens: 0, outputTokens: 0 }),
        (row) => {
          row.calls += 1;
          row.inputTokens += u.inputTokens;
          row.outputTokens += u.outputTokens;
        }
      );
    }

    const turns = new Map<string, DashboardFacts["turns"][number]>();
    for (const e of store.runtimeEvents) {
      if (e.organizationId !== organizationId || e.kind !== "chat_turn") continue;
      if (e.status !== "succeeded" && e.status !== "failed") continue;
      if (!inWindow(e.createdAt)) continue;
      const base = {
        day: dayOf(e.createdAt),
        surface: e.surface ?? null,
        assistantId: e.assistantId ?? null,
        status: e.status,
        flowName: e.flowName ?? null,
        errorClass: e.status === "failed" ? (e.errorClass ?? "unknown") : null,
        latencyBucket: latencyBucketOf(e.durationMs ?? 0),
      };
      group(
        turns,
        Object.values(base),
        () => ({ ...base, turns: 0, durationMs: 0, toolCalls: 0 }),
        (row) => {
          row.turns += 1;
          row.durationMs += e.durationMs ?? 0;
          row.toolCalls += e.toolCalls ?? 0;
        }
      );
    }

    const verdicts = new Map<string, DashboardFacts["verdicts"][number]>();
    for (const v of store.answerVerdicts.values()) {
      if (v.organizationId !== organizationId || !inWindow(v.createdAt)) continue;
      const base = { day: dayOf(v.createdAt), assistantId: v.assistantId, verdict: v.verdict };
      group(verdicts, Object.values(base), () => ({ ...base, count: 0 }), (row) => {
        row.count += 1;
      });
    }

    // The Insights population: Assistant-owned, Member Preview excluded.
    const conversations = new Map<string, DashboardFacts["conversations"][number]>();
    for (const c of store.conversations.values()) {
      if (!c.assistantId || c.subjectType === "member" || c.metadata.origin === "email" || !inWindow(c.createdAt)) continue;
      const assistant = store.assistants.get(c.assistantId);
      if (!assistant || assistant.organizationId !== organizationId) continue;
      const base = {
        day: dayOf(c.createdAt),
        assistantId: c.assistantId,
        escalated: c.metadata?.escalated === true,
      };
      group(conversations, Object.values(base), () => ({ ...base, conversations: 0 }), (row) => {
        row.conversations += 1;
      });
    }

    return {
      usage: [...usage.values()],
      turns: [...turns.values()],
      verdicts: [...verdicts.values()],
      conversations: [...conversations.values()],
    };
  },

  async recordRuntimeEvent(event) {
    const store = getStore();
    store.runtimeEvents.push({ ...event, createdAt: new Date().toISOString() });
  },

  async recordObjectAccess(event) {
    const store = getStore();
    // Absent optionals normalize to null, matching what the table stores: a
    // contract suite that lets the two implementations disagree about
    // `undefined` vs `null` is a suite that proves nothing about either.
    store.objectAccessEvents.push({
      ...event,
      actorId: event.actorId ?? null,
      sourceId: event.sourceId ?? null,
      bytes: event.bytes ?? null,
      ip: event.ip ?? null,
      userAgent: event.userAgent ?? null,
      requestId: event.requestId ?? null,
      id: shortId(),
      createdAt: new Date().toISOString(),
    });
  },

  async listObjectAccessEvents(organizationId, options) {
    const offset = options?.offset ?? 0;
    // `filter` already returns a fresh array, so reversing it in place is safe.
    return getStore()
      .objectAccessEvents.filter(
        (item) =>
          item.organizationId === organizationId &&
          (!options?.objectPath || item.objectPath === options.objectPath) &&
          (!options?.sinceIso || item.createdAt >= options.sinceIso)
      )
      .reverse()
      .slice(offset, offset + (options?.limit ?? 100));
  },

  async purgeExpiredFlowRuns(cutoffIso, limit = 5000) {
    const rows = getStore().httpFlowRuns;
    const expired = [...rows.values()]
      .filter((row) => row.createdAt < cutoffIso)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .slice(0, Math.max(limit, 1));
    for (const row of expired) rows.delete(row.id);
    return expired.length;
  },

  async raiseResponseTargetNotices(organizationId, now, limit = 200) {
    const store = getStore();
    const at = Date.parse(now);
    const due = [...store.responseTargets.values()]
      .filter((target) => {
        if (target.doneAt || (organizationId && target.organizationId !== organizationId)) return false;
        const told = store.responseTargetNotices.get(target.id);
        const late = Date.parse(target.dueAt) < at;
        return late ? told !== "missed" : Date.parse(target.warnAt) <= at && !told;
      })
      .sort((a, b) => a.dueAt.localeCompare(b.dueAt))
      .slice(0, limit);
    let raised = 0;
    for (const target of due) {
      const late = Date.parse(target.dueAt) < at;
      store.responseTargetNotices.set(target.id, late ? "missed" : "warned");
      const conversation = store.conversations.get(target.conversationId);
      // Mirrors `private.emit_response_target_missed` (20261228150000).
      const assistant = conversation?.assistantId ? store.assistants.get(conversation.assistantId) : null;
      if (late && assistant) await emitMockWebhook(assistant.organizationId, "response_target.missed", {
        conversationId: target.conversationId, assistantId: assistant.id, assistantName: assistant.title,
        helpDeskId: target.helpDeskId, helpDeskName: store.helpDesks.get(target.helpDeskId ?? "")?.name ?? null,
        target: target.kind, dueAt: target.dueAt, inboxUrl: `/inbox?conversation=${target.conversationId}`,
      });
      const holder =
        conversation?.triage?.assigneeMemberId ??
        (conversation?.operator?.state === "held" ? conversation.operator.memberId : null);
      const recipients = holder
        ? [holder]
        : [...store.helpDeskOperators.values()].flatMap((row) => (row.helpDeskId === target.helpDeskId ? [row.memberId] : []));
      const members = await mockDb.listMembers(target.organizationId);
      for (const recipientId of recipients) {
        if (!members.some((member) => member.userId === recipientId)) continue;
        await insertMockNotification({
          organizationId: target.organizationId, recipientId,
          kind: late ? "response_target_missed" : "response_target_due_soon",
          conversationId: target.conversationId, responseTargetId: target.id,
        });
        raised += 1;
      }
    }
    return raised;
  },

  async markMemberNotificationsEmailed(ids, at) {
    const rows = getStore().memberNotifications;
    for (const id of ids) {
      const row = rows.get(id);
      if (row) rows.set(id, { ...row, emailedAt: at });
    }
  },

  async purgeExpiredMemberNotifications(cutoffIso, limit = 5000) {
    const rows = getStore().memberNotifications;
    const expired = [...rows.values()]
      .filter((row) => row.createdAt < cutoffIso)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt) || a.id.localeCompare(b.id))
      .slice(0, Math.max(limit, 1));
    for (const row of expired) rows.delete(row.id);
    return expired.length;
  },

  async purgeDeletedTaskComments(cutoffIso, limit = 5000) {
    const store = getStore();
    const purged = [...store.taskComments.values()]
      .filter((row) => row.deletedAt !== null && row.deletedAt < cutoffIso)
      .sort((a, b) => a.deletedAt!.localeCompare(b.deletedAt!) || a.id.localeCompare(b.id))
      .slice(0, Math.max(limit, 1));
    for (const row of purged) {
      store.taskComments.delete(row.id);
      cascadeMockDelete("taskComments", row.id);
    }
    return purged.length;
  },

  async purgeDeletedConversationNotes(cutoffIso, limit = 5000) {
    const store = getStore();
    const purged = [...store.conversationNotes.values()]
      .filter((row) => row.deletedAt !== null && row.deletedAt < cutoffIso)
      .filter((row) => !store.conversations.get(row.conversationId)?.legalHold)
      .sort((a, b) => a.deletedAt!.localeCompare(b.deletedAt!) || a.id.localeCompare(b.id))
      .slice(0, Math.max(limit, 1));
    for (const row of purged) {
      store.conversationNotes.delete(row.id);
      cascadeMockDelete("conversationNotes", row.id);
    }
    return purged.length;
  },

  async purgeExpiredObjectAccessEvents(cutoffIso) {
    const store = getStore();
    const before = store.objectAccessEvents.length;
    store.objectAccessEvents = store.objectAccessEvents.filter(
      (event) => event.createdAt >= cutoffIso
    );
    return before - store.objectAccessEvents.length;
  },

  async recordRetentionSweep(event) {
    const store = getStore();
    // Absent optionals normalize to null, matching what the table stores.
    store.retentionSweepEvents.push({
      ...event,
      deleted: event.deleted ?? null,
      error: event.error ?? null,
      id: shortId(),
      createdAt: new Date().toISOString(),
    });
  },

  async getOrgBudget(organizationId) {
    return getStore().orgBudgets.get(organizationId) ?? null;
  },

  async setOrgBudget(organizationId, input) {
    const store = getStore();
    const budget: OrgBudget = {
      organizationId,
      dailyTokenLimit: input.dailyTokenLimit,
      dailyEuroLimit: input.dailyEuroLimit,
      enforcement: input.enforcement,
    };
    store.orgBudgets.set(organizationId, budget);
    return budget;
  },

  async reserveOrgBudget(input) {
    const store = getStore();
    const budget = store.orgBudgets.get(input.organizationId);
    if (!budget || budget.enforcement !== "block") return null;
    const reservationDay = input.now.slice(0, 10);
    const priorSpent = store.orgBudgetSpentEur.get(input.organizationId);
    const spentEur =
      priorSpent?.day === reservationDay
        ? Math.max(priorSpent.eur, input.observedCostEur)
        : Math.max(0, input.observedCostEur);
    store.orgBudgetSpentEur.set(input.organizationId, {
      day: reservationDay,
      eur: spentEur,
    });
    for (const [id, reservation] of store.orgBudgetReservations) {
      if (reservation.expiresAt <= input.now) store.orgBudgetReservations.delete(id);
    }
    const active = [...store.orgBudgetReservations.values()].filter(
      (reservation) =>
        reservation.organizationId === input.organizationId &&
        reservation.reservationDay === reservationDay &&
        reservation.expiresAt > input.now
    );
    const usedTokens = store.aiUsage
      .filter(
        (row) =>
          row.organizationId === input.organizationId &&
          row.createdAt.slice(0, 10) === reservationDay
      )
      .reduce((sum, row) => sum + row.inputTokens + row.outputTokens, 0);
    const reservedTokens = active.reduce(
      (sum, reservation) => sum + reservation.reservedTokens,
      0
    );
    const reservedEur = active.reduce(
      (sum, reservation) => sum + reservation.reservedEur,
      0
    );
    if (
      budget.dailyTokenLimit !== null &&
      usedTokens + reservedTokens + Math.max(1, input.maxTokens) >
        budget.dailyTokenLimit
    ) {
      return null;
    }
    if (
      budget.dailyEuroLimit !== null &&
      spentEur + reservedEur + Math.max(0.000001, input.maxEur) >
        budget.dailyEuroLimit
    ) {
      return null;
    }
    const id = crypto.randomUUID();
    store.orgBudgetReservations.set(id, {
      organizationId: input.organizationId,
      reservedTokens:
        budget.dailyTokenLimit === null
          ? 0
          : Math.max(1, input.maxTokens),
      reservedEur:
        budget.dailyEuroLimit === null
          ? 0
          : Math.max(0.000001, input.maxEur),
      reservationDay,
      expiresAt: input.expiresAt,
    });
    return id;
  },

  async releaseOrgBudgetReservation(id) {
    return getStore().orgBudgetReservations.delete(id);
  },

  async acquireTurnConcurrency(input) {
    if (input.scopes.length === 0 || input.scopes.length > 8) {
      throw new Error("Scope keys and limits must pair up (1 to 8)");
    }
    const leases = getStore().turnConcurrencyLeases;
    // Single-threaded, so the check and the insert below are already atomic;
    // the Postgres function needs an advisory lock to say the same thing.
    for (const [id, lease] of leases) {
      if (lease.expiresAt <= input.now) leases.delete(id);
    }
    for (const scope of input.scopes) {
      let active = 0;
      for (const lease of leases.values()) {
        if (lease.scopeKeys.includes(scope.key)) active += 1;
      }
      if (active >= Math.max(0, scope.limit)) return null;
    }
    const id = crypto.randomUUID();
    leases.set(id, {
      scopeKeys: [...new Set(input.scopes.map((scope) => scope.key))],
      expiresAt: input.expiresAt,
    });
    return id;
  },

  async releaseTurnConcurrency(leaseId) {
    return getStore().turnConcurrencyLeases.delete(leaseId);
  },

  async settleOrgBudgetReservation(id, rows) {
    const store = getStore();
    const reservation = store.orgBudgetReservations.get(id);
    if (!reservation) return false;
    const createdAt = new Date().toISOString();
    store.aiUsage.push(
      ...rows.map((row) => ({
        ...row,
        organizationId: reservation.organizationId,
        createdAt,
      }))
    );
    const current = store.orgBudgetSpentEur.get(reservation.organizationId);
    const settlementDay = createdAt.slice(0, 10);
    store.orgBudgetSpentEur.set(reservation.organizationId, {
      day: settlementDay,
      eur:
        (current?.day === settlementDay ? current.eur : 0) +
        reservation.reservedEur,
    });
    store.orgBudgetReservations.delete(id);
    return true;
  },

  // --- Standing goals --------------------------------------------------------

  async createAssistantGoal(assistantId, input) {
    const store = getStore();
    const assistant = store.assistants.get(assistantId);
    if (!assistant) throw new Error(`Assistant ${assistantId} not found`);
    const existing = [...store.goals.values()].filter(
      (g) => g.assistantId === assistantId
    );
    if (existing.length >= ASSISTANT_GOAL_CAP) {
      throw new Error(
        `This assistant already has ${ASSISTANT_GOAL_CAP} goals, remove one first.`
      );
    }
    return mockTable("assistantGoals").insert({
      organizationId: assistant.organizationId,
      assistantId,
      question: input.question,
      expectations: input.expectations,
    });
  },

  async claimDueAssistantGoals({ dueBefore, limit }) {
    const store = getStore();
    const now = new Date().toISOString();
    const due = [...store.goals.values()]
      .filter(
        (g) =>
          g.status === "active" &&
          (g.lastRunAt === null || g.lastRunAt < dueBefore)
      )
      .sort((a, b) => (a.lastRunAt ?? "").localeCompare(b.lastRunAt ?? ""))
      .slice(0, limit);
    return due.map((g) => {
      const claimed: AssistantGoal = { ...g, lastRunAt: now };
      store.goals.set(g.id, claimed);
      return claimed;
    });
  },

  // --- Answer verification ----------------------------------------------------

  async claimUnverifiedAnswers({ limit, staleBefore }) {
    const store = getStore();
    // Unverified candidates in priority order, minus any that already carry
    // a fresh claim (a stale claim is re-claimable).
    const candidates = unverifiedAnswerCandidates(1_000)
      .filter((c) => {
        const claim = store.answerVerifierClaims.get(c.messageId);
        return claim === undefined || claim < staleBefore;
      })
      .slice(0, limit);
    const now = new Date().toISOString();
    for (const c of candidates) {
      store.answerVerifierClaims.set(c.messageId, now);
    }
    return candidates;
  },

  async releaseAnswerVerifierClaim(messageId) {
    getStore().answerVerifierClaims.delete(messageId);
  },

  async recordAnswerVerdict(input) {
    const store = getStore();
    if (store.answerVerdicts.has(input.messageId)) return false;
    store.answerVerdicts.set(input.messageId, {
      ...input,
      createdAt: new Date().toISOString(),
    });
    return true;
  },

  // --- Flow trust ledger -------------------------------------------------------

  async listTrustSignals({ limit }) {
    const store = getStore();
    const signals: TrustSignal[] = [];
    for (const v of store.answerVerdicts.values()) {
      if (!v.flowId || !v.assistantId) continue;
      signals.push({
        organizationId: v.organizationId,
        assistantId: v.assistantId,
        flowId: v.flowId,
        messageId: v.messageId,
        pass: v.verdict === "pass",
        reason: v.reason,
        createdAt: v.createdAt,
      });
    }
    for (const m of store.messages.values()) {
      if (m.role !== "assistant" || m.feedback === 0 || !m.flowId) continue;
      if (store.answerVerdicts.has(m.id)) continue; // the verdict wins
      const generative = (m.content as { type?: string; action?: string }[]).some(
        (p) => p.type === "text" && p.action === "search_knowledge"
      );
      if (!generative) continue;
      const conversation = store.conversations.get(m.conversationId);
      const assistant = conversation
        ? assistantOfConversation(conversation)
        : null;
      if (!assistant) continue;
      signals.push({
        organizationId: assistant.organizationId,
        assistantId: assistant.id,
        flowId: m.flowId,
        messageId: m.id,
        pass: m.feedback === 1,
        reason: "visitor feedback",
        createdAt: m.createdAt,
      });
    }
    return signals
      .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
      .slice(0, limit);
  },

  async upsertFlowTrust(input) {
    const store = getStore();
    const key = `${input.assistantId}:${input.flowId}`;
    const previousTier = store.flowTrust.get(key)?.tier ?? null;
    store.flowTrust.set(key, {
      ...input,
      previousTier,
      computedAt: new Date().toISOString(),
    });
    return { previousTier };
  },

  async listFlowTrust(assistantId) {
    return [...getStore().flowTrust.values()].filter(
      (t) => t.assistantId === assistantId
    );
  },

  async getFlowTrust(assistantId, flowId) {
    return getStore().flowTrust.get(`${assistantId}:${flowId}`) ?? null;
  },

  async recordFlowTrustEvent(input) {
    const store = getStore();
    store.flowTrustEvents.push({
      ...input,
      createdAt: new Date().toISOString(),
    });
    // Capped retention per flow, like the goal-run ledger.
    const forFlow = store.flowTrustEvents.filter(
      (e) => e.assistantId === input.assistantId && e.flowId === input.flowId
    );
    if (forFlow.length > FLOW_TRUST_EVENT_RETENTION) {
      let dropped = forFlow.length - FLOW_TRUST_EVENT_RETENTION;
      store.flowTrustEvents = store.flowTrustEvents.filter((e) => {
        if (
          dropped > 0 &&
          e.assistantId === input.assistantId &&
          e.flowId === input.flowId
        ) {
          dropped -= 1;
          return false;
        }
        return true;
      });
    }
  },

  // --- Compost loop -----------------------------------------------------------

  async claimDueCompostAssistants({ dueBefore, staleBefore, limit }) {
    const store = getStore();
    // The due set minus any assistant with a fresh claim (a stale claim is
    // re-claimable), then stamp the claim at window start.
    const due = listDueCompostAssistants(store, dueBefore)
      .filter((d) => {
        const claim = store.compostClaims.get(d.assistantId);
        return claim === undefined || claim < staleBefore;
      })
      .slice(0, limit);
    const now = new Date().toISOString();
    for (const d of due) {
      store.compostClaims.set(d.assistantId, now);
    }
    return due;
  },

  async getCompostDigest(assistantId, since) {
    const store = getStore();
    const digest: CompostDigest = {
      failedVerdicts: [],
      thumbsDown: [],
      escalatedConversations: 0,
      refusals: 0,
      goalViolations: [],
      demotedFlows: [],
    };
    const conversationIds = new Set(
      [...store.conversations.values()]
        .filter((c) => c.assistantId === assistantId)
        .map((c) => c.id)
    );
    for (const v of store.answerVerdicts.values()) {
      if (v.assistantId !== assistantId || v.verdict !== "fail") continue;
      if (v.createdAt < since) continue;
      const message = store.messages.get(v.messageId);
      digest.failedVerdicts.push({
        messageId: v.messageId,
        conversationId: message?.conversationId ?? "",
        reason: v.reason,
      });
    }
    for (const m of store.messages.values()) {
      if (!conversationIds.has(m.conversationId) || m.createdAt < since) continue;
      if (m.role !== "assistant") continue;
      const parts = m.content as { type?: string; action?: string; text?: string }[];
      if (m.feedback === -1) {
        digest.thumbsDown.push({
          messageId: m.id,
          conversationId: m.conversationId,
          text: parts.find((p) => p.type === "text")?.text ?? "",
        });
      }
      if (parts.some((p) => p.type === "text" && p.action === "refusal")) {
        digest.refusals += 1;
      }
    }
    for (const c of store.conversations.values()) {
      if (
        c.assistantId === assistantId &&
        c.metadata?.escalated === true &&
        c.updatedAt >= since
      ) {
        digest.escalatedConversations += 1;
      }
    }
    for (const g of store.goals.values()) {
      if (
        g.assistantId === assistantId &&
        g.lastResult === "fail" &&
        (g.lastRunAt ?? "") >= since
      ) {
        digest.goalViolations.push({
          question: g.question,
          detail: g.lastDetail ?? "",
        });
      }
    }
    // Demotions come from the append-only event ledger, not the nightly
    // snapshot, so a demotion mid-window still counts even if a later
    // materialization overwrote the snapshot back to a higher tier.
    for (const e of store.flowTrustEvents) {
      if (
        e.assistantId === assistantId &&
        e.toTier === "watch" &&
        (e.fromTier === "auto" || e.fromTier === "queue") &&
        e.createdAt >= since
      ) {
        digest.demotedFlows.push({
          flowId: e.flowId,
          runs: e.runs,
          passes: e.passes,
        });
      }
    }
    return digest;
  },

  async recordCompostRun(input) {
    getStore().compostRuns.push({
      ...input,
      createdAt: new Date().toISOString(),
    });
  },

  async setCompostOptOut(organizationId, optOut) {
    const store = getStore();
    if (optOut) store.compostOptOut.add(organizationId);
    else store.compostOptOut.delete(organizationId);
  },

  async getCompostOptOut(organizationId) {
    return getStore().compostOptOut.has(organizationId);
  },

  async setPersonalAiSubscriptionsAllowed(organizationId, allowed) {
    const store = getStore();
    if (allowed) store.personalAiSubscriptionsAllowed.add(organizationId);
    else store.personalAiSubscriptionsAllowed.delete(organizationId);
  },

  async getPersonalAiSubscriptionsAllowed(organizationId) {
    return getStore().personalAiSubscriptionsAllowed.has(organizationId);
  },

  async recordAssistantGoalRun(goalId, input) {
    const store = getStore();
    const goal = store.goals.get(goalId);
    if (!goal) throw new Error(`Goal ${goalId} not found`);
    store.goalRuns.push({
      goalId,
      organizationId: goal.organizationId,
      ranAt: new Date().toISOString(),
      pass: input.pass,
      detail: input.detail,
      durationMs: input.durationMs,
    });
    const forGoal = store.goalRuns.filter((r) => r.goalId === goalId);
    if (forGoal.length > GOAL_RUN_RETENTION) {
      const cutoff = forGoal.length - GOAL_RUN_RETENTION;
      let dropped = 0;
      store.goalRuns = store.goalRuns.filter((r) => {
        if (r.goalId === goalId && dropped < cutoff) {
          dropped += 1;
          return false;
        }
        return true;
      });
    }
    store.goals.set(goalId, {
      ...goal,
      lastRunAt: new Date().toISOString(),
      lastResult: input.pass ? "pass" : "fail",
      lastDetail: input.detail || null,
    });
  },

  // --- Local-connector relay (service-role only) -----------------------------

  async consumeLocalConnectorPairing({ codeHash, origin, now }) {
    const store = getStore();
    for (const [id, pairing] of store.localConnectorPairings) {
      if (
        pairing.codeHash === codeHash &&
        pairing.origin === origin &&
        pairing.usedAt === null &&
        pairing.expiresAt > now
      ) {
        const consumed = { ...pairing, usedAt: now };
        store.localConnectorPairings.set(id, consumed);
        return consumed;
      }
    }
    return null;
  },

  async listFreshLocalConnectorDevices(input) {
    const rows = [...getStore().localConnectorDevices.values()]
      .filter(
        (device) =>
          device.organizationId === input.organizationId &&
          device.userId === input.userId &&
          device.origin === input.origin &&
          device.revokedAt === null &&
          device.lastSeenAt !== null &&
          device.lastSeenAt >= input.seenAfter
      )
      .sort((a, b) =>
        a.lastSeenAt! < b.lastSeenAt! ? 1 : a.lastSeenAt! > b.lastSeenAt! ? -1 : 0
      );
    return input.limit === undefined ? rows : rows.slice(0, input.limit);
  },

  async claimNextLocalInferenceJob({ deviceId, now, sweep = true }) {
    const store = getStore();
    if (sweep) {
      for (const [id, job] of store.localInferenceJobs) {
        if (job.deviceId === deviceId && job.expiresAt < now) {
          store.localInferenceJobs.delete(id);
        }
      }
    }
    const pending = [...store.localInferenceJobs.values()]
      .filter(
        (job) =>
          job.deviceId === deviceId &&
          job.status === "pending" &&
          job.expiresAt > now
      )
      .sort((a, b) =>
        a.createdAt < b.createdAt ? -1 : a.createdAt > b.createdAt ? 1 : 0
      )[0];
    if (!pending) return null;
    const claimed: LocalInferenceJob = {
      ...pending,
      status: "claimed",
      claimedAt: now,
    };
    store.localInferenceJobs.set(pending.id, claimed);
    return claimed;
  },

  async completeLocalInferenceJob(input) {
    const store = getStore();
    const job = store.localInferenceJobs.get(input.jobId);
    if (!job || job.deviceId !== input.deviceId || job.status !== "claimed") {
      return false;
    }
    const failed = Boolean(input.error);
    store.localInferenceJobs.set(input.jobId, {
      ...job,
      status: failed ? "failed" : "completed",
      result: input.result ?? null,
      error: input.error ?? null,
      completedAt: input.now,
    });
    return true;
  },

  // --- Platform settings (single row) ----------------------------------------

  async getPlatformSystemPromptOverride() {
    return getStore().platformSettings.systemPrompt;
  },

  async setPlatformSystemPrompt(prompt, updatedBy) {
    getStore().platformSettings = {
      systemPrompt: prompt,
      updatedBy,
      updatedAt: new Date().toISOString(),
    };
  },

  async listPlatformEvalModels() {
    return [...getStore().platformEvalModels.values()].sort((a, b) =>
      a.provider.localeCompare(b.provider) || a.label.localeCompare(b.label),
    );
  },

  async addPlatformEvalModel(model) {
    const key = `${model.provider}:${model.modelId}`;
    if (getStore().platformEvalModels.has(key)) throw new Error("Model already exists");
    getStore().platformEvalModels.set(key, model);
  },

  async removePlatformEvalModel(provider, modelId) {
    getStore().platformEvalModels.delete(`${provider}:${modelId}`);
  },

  // --- Skills (reusable prompt templates) -----------------------------------
  // Plain CRUD moved to `table("skills")` (ADR-0016 stage 3); the delete
  // stays named for its assistant_skills cascade below.

  async deleteSkill(id) {
    const store = getStore();
    store.skills.delete(id);
    for (const [assistantId, ids] of store.assistantSkills) {
      store.assistantSkills.set(
        assistantId,
        ids.filter((skillId) => skillId !== id)
      );
    }
  },

  async listAssistantSkills(assistantId) {
    const store = getStore();
    return (store.assistantSkills.get(assistantId) ?? [])
      .map((id) => store.skills.get(id))
      .filter((s): s is Skill => !!s);
  },

  async setAssistantSkills(assistantId, skillIds) {
    getStore().assistantSkills.set(assistantId, [...skillIds]);
  },

  // --- Long-term memories (#664) ----------------------------------------

  async getMemoryEnabled(organizationId) {
    return getStore().memoryEnabled.has(organizationId);
  },

  async setMemoryEnabled(organizationId, enabled) {
    const store = getStore();
    if (enabled) store.memoryEnabled.add(organizationId);
    else store.memoryEnabled.delete(organizationId);
  },

  async upsertMemories(subject, items) {
    const store = getStore();
    const { organizationId, subjectId } = subject;
    const erasedAt = store.memoryErasedAt.get(`${organizationId}:${subjectId}`);
    const existing = new Set(
      [...store.memories.values()]
        .filter((m) => m.organizationId === organizationId && m.subjectId === subjectId)
        .map((m) => m.text)
    );
    let inserted = 0;
    for (const item of items) {
      const sourceConversation = item.conversationId
        ? store.conversations.get(item.conversationId)
        : null;
      if (
        erasedAt &&
        sourceConversation &&
        sourceConversation.createdAt <= erasedAt
      ) {
        continue;
      }
      const text = item.text.trim();
      if (!text || existing.has(text)) continue;
      existing.add(text);
      const memory: Memory = {
        id: shortId(),
        organizationId,
        subjectId,
        text,
        conversationId: item.conversationId ?? null,
        createdAt: new Date(monotonicNow()).toISOString(),
      };
      store.memories.set(memory.id, memory);
      inserted += 1;
    }
    // Cap enforcement: drop-oldest beyond MEMORIES_PER_SUBJECT_CAP.
    const all = [...store.memories.values()]
      .filter((m) => m.organizationId === organizationId && m.subjectId === subjectId)
      .sort((a, b) => (a.createdAt < b.createdAt ? -1 : 1));
    for (const stale of all.slice(0, Math.max(0, all.length - MEMORIES_PER_SUBJECT_CAP))) {
      store.memories.delete(stale.id);
    }
    return inserted;
  },

  async listMemories({ organizationId, subjectId }) {
    return [...getStore().memories.values()]
      .filter((m) => m.organizationId === organizationId && m.subjectId === subjectId)
      .sort((a, b) => (a.createdAt > b.createdAt ? -1 : 1));
  },

  async deleteMemory(id) {
    getStore().memories.delete(id);
  },

  async getMemory(id) {
    return getStore().memories.get(id) ?? null;
  },

  async createApplicationSyncJobIfAbsent(input) {
    const activeJobs = [...getStore().backgroundJobs.values()].filter(
      (job) =>
        job.kind === "sync_application_import" &&
        (job.status === "queued" || job.status === "running") &&
        job.payload.organizationId === input.organizationId
    );
    if (activeJobs.some((job) => job.payload.importId === input.importId)) return false;
    if (activeJobs.length >= (input.maxConcurrent ?? 3)) return false;
    await mockDb.createBackgroundJob({
      kind: "sync_application_import",
      payload: { kind: "sync_application_import", ...input },
      nextRunAt: input.nextRunAt,
    });
    return true;
  },

  async cancelApplicationSyncJobs(importId, reason) {
    const store = getStore();
    for (const [id, job] of store.backgroundJobs) {
      if (
        job.kind === "sync_application_import" &&
        job.status === "queued" &&
        job.payload.importId === importId
      ) {
        store.backgroundJobs.set(id, {
          ...job,
          status: "failed",
          error: reason,
          updatedAt: new Date().toISOString(),
        });
      }
    }
  },

  async listMemorySubjects(organizationId) {
    const store = getStore();
    const bySubject = new Map<string, { count: number; last: string }>();
    for (const memory of store.memories.values()) {
      if (memory.organizationId !== organizationId) continue;
      const entry = bySubject.get(memory.subjectId);
      if (!entry) {
        bySubject.set(memory.subjectId, { count: 1, last: memory.createdAt });
      } else {
        entry.count += 1;
        if (memory.createdAt > entry.last) entry.last = memory.createdAt;
      }
    }
    const claimFor = (subjectId: string): string | null => {
      let claim: string | null = null;
      let latest = "";
      for (const conversation of store.conversations.values()) {
        if (conversation.subjectType !== "sso") continue;
        if (conversation.subjectId !== subjectId) continue;
        const assistant = assistantOfConversation(conversation);
        if (assistant?.organizationId !== organizationId) continue;
        const value = conversation.metadata.ssoClaimValue;
        if (value && conversation.createdAt > latest) {
          latest = conversation.createdAt;
          claim = value;
        }
      }
      return claim;
    };
    const summaries: MemorySubjectSummary[] = [...bySubject.entries()].map(
      ([subjectId, entry]) => ({
        subjectId,
        claimValue: claimFor(subjectId),
        memoryCount: entry.count,
        lastMemoryAt: entry.last,
      })
    );
    return summaries.sort((a, b) => (a.lastMemoryAt > b.lastMemoryAt ? -1 : 1));
  },

  async listMemorySubjectsPage(organizationId, input) {
    const limit = clampPageLimit(input.limit);
    const ordered = await this.listMemorySubjects(organizationId);
    const after = input.cursor ? decodeMemorySubjectCursor(input.cursor) : null;
    const remaining = after
      ? ordered.filter(
          (item) =>
            item.lastMemoryAt < after![0] ||
            (item.lastMemoryAt === after![0] && item.subjectId > after![1])
        )
      : ordered;
    return finalizePage(remaining.slice(0, limit + 1), limit, (last) =>
      JSON.stringify([last.lastMemoryAt, last.subjectId])
    );
  },

  async deleteSubjectMemories({ organizationId, subjectId }) {
    const store = getStore();
    store.memoryErasedAt.set(
      `${organizationId}:${subjectId}`,
      new Date(monotonicNow()).toISOString()
    );
    for (const [id, memory] of store.memories) {
      if (memory.organizationId === organizationId && memory.subjectId === subjectId) {
        store.memories.delete(id);
      }
    }
  },

  async searchMemories({ organizationId, subjectId }, query) {
    // Lexical scoring only (the demo store has no vectors): the shared
    // token-overlap score from hybrid-search.ts.
    const tokens = lexicalTokens(query.text);
    const results: MemorySearchResult[] = [];
    for (const memory of getStore().memories.values()) {
      if (memory.organizationId !== organizationId) continue;
      if (memory.subjectId !== subjectId) continue;
      const similarity = lexicalScore(memory.text, tokens);
      if (similarity === 0) continue;
      results.push({
        id: memory.id,
        text: memory.text,
        similarity,
      });
    }
    return results
      .sort((a, b) => b.similarity - a.similarity)
      .slice(0, query.limit ?? 5);
  },

  // --- Contacts --------------------------------------------------------

  async identifyConversationContact(conversationId, email, name) {
    identifyMockContact(getStore(), conversationId, email, name ?? null);
  },

  async getContactsPage(organizationId, query) {
    const cursor = decodeContactCursor(query.cursor);
    const limit = clampPageLimit(query.limit ?? CONTACTS_PAGE_SIZE);
    const rows = listMockContacts(getStore(), organizationId, query.search?.trim() ?? "").filter(
      (row) => !cursor || row.sortAt < cursor.sortAt || (row.sortAt === cursor.sortAt && row.id < cursor.id)
    );
    const page = finalizePage(rows.slice(0, limit + 1), limit, (last) => encodeContactCursor(last.sortAt, last.id));
    return {
      contacts: page.items.map(({ sortAt: _sortAt, ...contact }) => contact),
      nextCursor: page.nextCursor,
      available: true,
    };
  },

  async getContactSummary(contactId) {
    return mockContactSummary(getStore(), contactId);
  },

  async mergeContacts(keepId, droppedId) {
    mergeMockContacts(getStore(), keepId, droppedId);
  },

  async previewContactErasure(contactId) {
    return mockErasurePreview(getStore(), contactId);
  },

  async eraseContact(contactId) {
    const store = getStore();
    const summary = mockContactSummary(store, contactId);
    if (!summary) return;
    const conversations = mockErasureConversations(store, contactId);
    const held = conversations.filter((conversation) => conversation.legalHold).length;
    if (held) throw new Error(`${held} conversations are under legal hold. Release them first.`);
    for (const subjectId of summary.subjects) {
      await mockDb.deleteSubjectMemories({ organizationId: summary.contact.organizationId, subjectId });
    }
    for (const conversation of conversations) dropConversation(store, conversation.id);
    dropMockContact(store, contactId);
  },

  async deleteExpiredContacts(organizationId, cutoffIso, limit = 5000) {
    return deleteExpiredMockContacts(getStore(), organizationId, cutoffIso, limit);
  },

  // --- Trash ------------------------------------------------------------

  async moveToTrash(organizationId, kind, id, memberId) {
    const store = getStore();
    const item = snapshotForTrash(store, organizationId, kind, id, memberId);
    if (!item) throw new TrashRefusal(TRASH_GONE);
    if (kind === "assistant") {
      if ([...store.conversations.values()].some((row) => row.assistantId === id && row.legalHold)) {
        throw new TrashRefusal(TRASH_HELD);
      }
      await mockDb.deleteAssistant(id);
    } else if (kind === "flow") await mockDb.deleteFlow(id);
    else if (kind === "help_desk") await mockDb.deleteHelpDesk(id);
    else if (kind === "faq" || kind === "source") await mockDb.deleteSource(id);
    else if (kind === "teammate") {
      store.teammates.set(id, { ...store.teammates.get(id)!, deletedAt: item.deletedAt });
    }
    for (const row of item.rows) (store[row.map] as Map<string, unknown>).delete(row.key);
    store.trash.set(item.id, item);
    return item.id;
  },

  async listTrash(organizationId) {
    const now = new Date().toISOString();
    return [...getStore().trash.values()]
      .filter((item) => item.organizationId === organizationId && item.expiresAt > now)
      .sort((a, b) => b.deletedAt.localeCompare(a.deletedAt))
      .map(({ rows: _rows, objectPath: _path, ...item }) => structuredClone(item));
  },

  async restoreFromTrash(organizationId, trashId) {
    const store = getStore();
    const item = store.trash.get(trashId);
    if (!item || item.organizationId !== organizationId || item.expiresAt <= new Date().toISOString()) return "gone";
    if (!restoreMockTrash(store, item)) return "orphaned";
    store.trash.delete(trashId);
    if (item.kind === "source") {
      await mockDb.createBackgroundJob({
        id: `reindex-source:${item.id}`,
        organizationId,
        kind: "reindex_source",
        sourceId: item.entityId,
        payload: { sourceId: item.entityId },
        maxAttempts: 3,
      });
    }
    return "restored";
  },

  async purgeTrash(target, limit = 500) {
    const store = getStore();
    const now = new Date().toISOString();
    const gone = [...store.trash.values()]
      .filter((item) => (target ? item.id === target.id && item.organizationId === target.organizationId : item.expiresAt <= now))
      .slice(0, limit);
    for (const item of gone) {
      store.trash.delete(item.id);
      if (item.kind !== "assistant") continue;
      for (const [key, other] of store.trash) if (other.kind === "flow" && other.parentId === item.entityId) store.trash.delete(key);
    }
    return { removed: gone.length, objectPaths: gone.flatMap((item) => (item.objectPath ? [item.objectPath] : [])) };
  },

  // --- Generic table access (ADR-0016) ---------------------------------

  table(name) {
    return mockTable(name);
  },
};
