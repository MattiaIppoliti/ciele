import type { AssistantAvailabilityFact } from "@agent-hub/core";
import type { Contact, ContactErasurePreview, ContactSummary, ContactsPage, SharedChatRead } from "@agent-hub/core";
import { CONTACTS_PAGE_SIZE, decodeContactCursor, encodeContactCursor } from "./contacts";
import { parseBranding, toOrganizationBrand } from "@agent-hub/core";
import { requireValidationTargets } from "./improvement-validation";
import type { PostgrestSingleResponse, SupabaseClient } from "@supabase/supabase-js";
import type { MessageReaction, MemberGrant, OrgRole, PresenceWriting, TrashItem } from "@agent-hub/core";
import {
  BUILTIN_ROLE_KEYS,
  CAPABILITIES,
  builtinKeyOfSyntheticId,
  builtinOrgRole,
  capabilitiesForLadderRole,
  compareOrgRoles,
  roleLabel,
} from "@agent-hub/core";
import {
  RETRIEVAL_OVERFETCH,
  capPerSource,
  hybridRetrieve,
  lexicalTokens,
  LEXICAL_SIMILARITY,
} from "./hybrid-search";
import {
  clampPageLimit,
  decodeMemorySubjectCursor,
  finalizeImprovementPage,
  finalizePage,
  improvementFilters,
  normalizeImprovementPageInput,
} from "./improvement-pagination";
import type {
  Alert,
  AlertStatus,
  AlertType,
  ApiEndpointSpec,
  ApiIntegration,
  ApiIntegrationAuthType,
  ApplicationConnection,
  ApplicationImport,
  ApplicationSource,
  ApplicationSyncRun,
  Assistant,
  AssistantAccessEntry,
  AssistantAccessRole,
  AssistantGuardrail,
  AssistantGoal,
  AssistantTools,
  BackgroundJob,
  ChannelAuthorType,
  ChannelAvailability,
  ChannelConversationData,
  ChannelFormField,
  ChannelKind,
  ChannelMessage,
  Concept,
  ConceptFrontmatter,
  SourceDocumentListItem,
  Conversation,
  ConversationMetadata,
  ConversationStatus,
  TaskPriority,
  ConversationOperator,
  MessageRole,
  OperatorState,
  DashboardFacts,
  ExportJob,
  Flow,
  FlowAction,
  FlowActionSettings,
  FlowCondition,
  FlowConditionLogic,
  FlowPatch,
  FlowTrigger,
  FlowTriggerSettings,
  FlowTrust,
  FeedbackReactionId,
  HelpDesk,
  HelpDeskSettings,
  Improvement,
  ImprovementAssociation,
  ImprovementListItem,
  ImprovementMessageLink,
  ImprovementPriority,
  ImprovementProposal,
  ImprovementProposalPayload,
  ImprovementProposalStatus,
  ImprovementStatus,
  InboxConversation,
  InboxConversationReview,
  InboxFacets,
  InboxPage,
  InsightsOverview,
  Invite,
  InvitePreview,
  KnowledgeCollection,
  KnowledgeMemoryExtraction,
  KnowledgeSearchResult,
  LocalConnectorDevice,
  LocalConnectorPairing,
  LocalInferenceJob,
  Member,
  Memory,
  MemoryDocument,
  MemoryDocumentEntry,
  MemoryDocumentOwner,
  MemorySubjectSummary,
  OrgApiKey,
  OrgApiKeyInput,
  Organization,
  OrgKnowledgeSourcePage,
  Profile,
  ProfilePatch,
  DashboardPreferences,
  SidebarPreferences,
  Provider,
  ProviderConnection,
  ProviderConnectionConfig,
  ProviderConnectionProvider,
  ProviderConnectionType,
  Publication,
  PublicationConfig,
  QuickReplyButton,
  RecrawlSchedule,
  ModelRef,
  ModelSource,
  ActionApproval,
  ReviewRequest,
  WebhookSubscription,
  Role,
  MemberAssistantScope,
  Skill,
  Source,
  SsoConnection,
  CrawlerConnection,
  SsoConnectionConfig,
  SsoProviderKind,
  SsoValidationStatus,
  StoredMessage,
  StoredTurnTrace,
  SupportChannel,
  SupportChannelConfig,
  TeammateRoutine,
  TicketingIntegration,
  TicketingTarget,
  EscalationTicket,
  ResponseTarget,
  UsageDailyRow,
  UsageKind,
  UsageEventRow,
  UsageMeterRow,
  UsageSpenderRow,
  WidgetStyle,
} from "@agent-hub/core";
import {
  ASSISTANT_GOAL_CAP,
  AUDIT_SYSTEM_ACTOR,
  DEFAULT_AUDIT_RETENTION_DAYS,
  MAX_WAIT_TIMEOUT_MINUTES,
  capMemoryDocument,
  compareOrgKnowledgeSources,
  colorizeOverview,
  DEFAULT_AI_DISCLAIMER,
  DEFAULT_FLOWS,
  DEFAULT_WELCOME_MESSAGE,
  defaultChannelConversationData,
  estimateCostEur,
  FLOW_TRUST_EVENT_RETENTION,
  GOAL_RUN_RETENTION,
  IMPROVEMENT_STATUS_VALUES,
  isProactiveMessage,
  MEMORIES_PER_SUBJECT_CAP,
  memoryDocumentScope,
  monotonicNow,
  normalizeChannelAvailability,
  DOCUMENT_CHUNKS_PAGE_SIZE,
  shortId,
  SOURCE_DOCUMENTS_PAGE_SIZE,
  sortFlows,
} from "@agent-hub/core";

import {
  DB_TABLE_SPECS,
  camelToSnakeKey,
  snakeToCamelKey,
  domainToRow,
  newTableRowId,
  patchRow,
  rowToDomain,
  type DbTableAccessor,
  type DbTableName,
  type DbTableRow,
} from "./table-access";
import {
  decodeInboxCursor,
  encodeInboxCursor,
  inboxPageSize,
} from "./inbox";
import type { Db } from "./types";
import { resolveApplicationConnectionOwner } from "./application-connections";
import { MemoryDocumentConflictError } from "./memory-conflict";
import { TRASH_GONE, TRASH_HELD, TRASH_NOT_READY, TrashRefusal } from "./trash";

/** A PostgREST result's rows, or its error thrown. */
function must<T>(result: PostgrestSingleResponse<T>): T {
  if (result.error) throw result.error;
  return result.data;
}

function isSchemaLagError(error: unknown): boolean {
  const value = error as { code?: string; message?: string } | null;
  return (
    value?.code === "42883" ||
    value?.code === "42703" ||
    value?.code === "PGRST202" ||
    value?.code === "PGRST204" ||
    /does not exist|schema cache/i.test(value?.message ?? "")
  );
}

/**
 * A retention sweep RPC, bounded by `limit` when one is given. One migration
 * behind (20260927150000) the bounded form is missing, so it falls back to the
 * unbounded two-argument form.
 */
async function sweepRpc(
  client: SupabaseClient,
  name: string,
  organizationId: string,
  cutoffIso: string,
  limit: number | undefined
) {
  const args = { p_organization_id: organizationId, p_cutoff: cutoffIso };
  let { data, error } = await client.rpc(
    name,
    limit === undefined ? args : { ...args, p_limit: limit }
  );
  if (error && limit !== undefined && isSchemaLagError(error)) {
    ({ data, error } = await client.rpc(name, args));
  }
  return { data, error };
}

/**
 * RLS answers a write it refuses with zero rows, not an error. For the Inbox
 * writes that was a pin, a legal hold or a delete that reported success and
 * changed nothing, so these methods read back the affected ids and treat an
 * empty result as the refusal it is.
 */
function assertConversationWritten(data: unknown, id: string): void {
  if (Array.isArray(data) && data.length > 0) return;
  throw new Error(`Conversation ${id} was not changed: not found or not permitted`);
}

/**
 * The organization columns the current schema has, and the set one migration
 * behind it (`transcript_retention_days` landed in 20260830130000). Every
 * organization read tries the first and falls back to the second on a
 * schema-lag error, because these reads run on every request and the Vercel
 * deploy is live minutes before the CI migrate job (supabase/CLAUDE.md).
 */
const ORGANIZATION_COLUMNS =
  "id, name, logo_url, branding, trace_retention_days, transcript_retention_days, message_retention_days, improvement_retention_days, audit_retention_days, require_two_factor, default_timezone, created_at";
const ORGANIZATION_COLUMNS_PRE_TWO_FACTOR =
  "id, name, logo_url, branding, trace_retention_days, transcript_retention_days, message_retention_days, improvement_retention_days, audit_retention_days, default_timezone, created_at";
const ORGANIZATION_COLUMNS_PRE_BRANDING =
  "id, name, logo_url, trace_retention_days, transcript_retention_days, message_retention_days, improvement_retention_days, audit_retention_days, default_timezone, created_at";
const ORGANIZATION_COLUMNS_PRE_DATA_RETENTION =
  "id, name, logo_url, trace_retention_days, transcript_retention_days, default_timezone, created_at";
const ORGANIZATION_COLUMNS_PRE_BUSINESS_HOURS =
  "id, name, logo_url, trace_retention_days, transcript_retention_days, created_at";
const ORGANIZATION_COLUMNS_LEGACY =
  "id, name, logo_url, trace_retention_days, created_at";

/** Newest first; each read steps down one tier per schema-lag error. */
const ORGANIZATION_COLUMN_TIERS = [
  ORGANIZATION_COLUMNS,
  ORGANIZATION_COLUMNS_PRE_TWO_FACTOR,
  ORGANIZATION_COLUMNS_PRE_BRANDING,
  ORGANIZATION_COLUMNS_PRE_DATA_RETENTION,
  ORGANIZATION_COLUMNS_PRE_BUSINESS_HOURS,
  ORGANIZATION_COLUMNS_LEGACY,
] as const;

async function withOrganizationColumns<
  R extends { error: { code?: string; message?: string } | null },
>(run: (columns: string) => PromiseLike<R>, tiers: readonly string[] = ORGANIZATION_COLUMN_TIERS): Promise<R> {
  let result = await run(tiers[0]!);
  for (const columns of tiers.slice(1)) {
    if (!(result.error && isSchemaLagError(result.error))) break;
    result = await run(columns);
  }
  return result;
}

/**
 * Every column, never a list: `getProfile` runs inside the session read, so
 * naming a column the database does not have yet would take the console down
 * between a deploy and its migration.
 */
const PROFILE_COLUMNS = "*";

interface ProfileRow {
  id: string;
  email: string;
  username: string | null;
  first_name: string | null;
  last_name: string | null;
  avatar_url: string | null;
  sidebar_preferences?: SidebarPreferences | null;
  dashboard_preferences?: DashboardPreferences | null;
  presence_visible?: boolean;
}

function toProfile(row: ProfileRow): Profile {
  return {
    userId: row.id,
    email: row.email,
    username: row.username ?? "",
    firstName: row.first_name ?? "",
    lastName: row.last_name ?? "",
    avatarUrl: row.avatar_url,
    sidebarPreferences: row.sidebar_preferences ?? null,
    dashboardPreferences: row.dashboard_preferences ?? null,
    presenceVisible: row.presence_visible ?? true,
  };
}

interface OrganizationRow {
  default_timezone?: string;
  id: string;
  name: string;
  logo_url: string | null;
  /** Absent on the column lists from before 20261226110000. */
  branding?: unknown;
  trace_retention_days: number | null;
  /** Absent when the row was read with the legacy column list. */
  transcript_retention_days?: number | null;
  /** Absent on the column lists from before 20261104130000. */
  message_retention_days?: number | null;
  improvement_retention_days?: number | null;
  audit_retention_days?: number;
  /** Absent on the column lists from before 20261229120000. */
  require_two_factor?: boolean;
  created_at: string;
}

function toOrganization(row: OrganizationRow): Organization {
  return {
    id: row.id,
    name: row.name,
    logoUrl: row.logo_url,
    branding: parseBranding(row.branding, row.id),
    traceRetentionDays: row.trace_retention_days,
    transcriptRetentionDays: row.transcript_retention_days ?? null,
    messageRetentionDays: row.message_retention_days ?? null,
    improvementRetentionDays: row.improvement_retention_days ?? null,
    auditRetentionDays: row.audit_retention_days ?? DEFAULT_AUDIT_RETENTION_DAYS,
    requireTwoFactor: row.require_two_factor ?? false,
    defaultTimezone: row.default_timezone ?? "UTC",
    createdAt: row.created_at,
  };
}

async function organizationBrand(client: SupabaseClient, organizationId: string) {
  const result = await withOrganizationColumns((columns) =>
    client.from("organizations").select(columns).eq("id", organizationId).maybeSingle()
  );
  if (result.error) throw result.error;
  return result.data ? toOrganizationBrand(toOrganization(result.data as unknown as OrganizationRow)) : null;
}

interface AssistantRow {
  continuation_epoch?: number;
  id: string;
  organization_id: string;
  title: string;
  nickname: string;
  description: string;
  avatar_url: string | null;
  welcome_message: string;
  ai_disclaimer: string | null;
  suggested_questions: string[];
  quick_replies: QuickReplyButton[] | null;
  answering_style: string | null;
  simplified_thinking: boolean | null;
  /** Absent until `20260928200000_assistant_guardrails` lands. */
  guardrails?: AssistantGuardrail[] | null;
  chat_launcher_enabled: boolean;
  model_provider: Provider;
  model_id: string;
  /** Absent until `20260928120000_model_sources_ai_gateway` lands. */
  model_source?: ModelSource | null;
  allowed_models: ModelRef[] | null;
  attachments_enabled: boolean | null;
  /** Absent until `20261227100000_satisfaction_rating` lands. */
  satisfaction_survey?: boolean | null;
  voice: Assistant["voice"] | null;
  style: WidgetStyle | null;
  allowed_domains: string[] | null;
  help_desk_settings: HelpDeskSettings | null;
  tools: AssistantTools | null;
  require_sign_in: boolean | null;
  created_at: string;
  updated_at: string;
}

interface HelpDeskRow {
  id: string;
  organization_id: string;
  name: string;
  description: string;
  auto_generate_improvements: boolean | null;
  ticketing_integration: TicketingIntegration | null;
  /** Absent on a database one migration behind (20261022100000). */
  ticketing_target?: TicketingTarget | null;
  /** Absent on a database one migration behind (20261227150000). */
  first_reply_target_minutes?: number | null;
  solve_target_minutes?: number | null;
  target_business_hours_id?: string | null;
  created_at: string;
  updated_at: string;
}

interface EscalationTicketRow {
  id: string;
  organization_id: string;
  idempotency_key: string;
  help_desk_id: string;
  channel_id: string;
  conversation_id: string | null;
  provider: EscalationTicket["provider"];
  status: EscalationTicket["status"];
  ticket: EscalationTicket["ticket"];
  error: string | null;
  created_at: string;
  updated_at: string;
}

function toEscalationTicket(row: EscalationTicketRow): EscalationTicket {
  return {
    id: row.id,
    organizationId: row.organization_id,
    idempotencyKey: row.idempotency_key,
    helpDeskId: row.help_desk_id,
    channelId: row.channel_id,
    conversationId: row.conversation_id,
    provider: row.provider,
    status: row.status,
    ticket: row.ticket ?? null,
    error: row.error,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toHelpDesk(row: HelpDeskRow): HelpDesk {
  return {
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    description: row.description ?? "",
    autoGenerateImprovements: row.auto_generate_improvements ?? false,
    ticketingIntegration: row.ticketing_integration ?? null,
    ticketingTarget: row.ticketing_target,
    firstReplyTargetMinutes: row.first_reply_target_minutes,
    solveTargetMinutes: row.solve_target_minutes,
    targetBusinessHoursId: row.target_business_hours_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
  };
}

interface SupportChannelRow {
  id: string;
  help_desk_id: string;
  kind: ChannelKind;
  name: string;
  position: number;
  enabled: boolean;
  config: SupportChannelConfig | null;
  form_title: string | null;
  form: ChannelFormField[] | null;
  confirmation_message: string | null;
  conversation_data: ChannelConversationData | null;
  availability: ChannelAvailability | null;
  created_at: string;
  updated_at: string;
}

function toSupportChannel(row: SupportChannelRow): SupportChannel {
  return {
    id: row.id,
    helpDeskId: row.help_desk_id,
    kind: row.kind,
    name: row.name,
    position: row.position,
    enabled: row.enabled,
    config: row.config ?? {},
    formTitle: row.form_title ?? "Send us a message",
    form: row.form ?? [],
    confirmationMessage: row.confirmation_message ?? "",
    conversationData: row.conversation_data ?? defaultChannelConversationData(),
    availability: normalizeChannelAvailability(row.availability),
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
  };
}

interface ConnectionRow {
  id: string;
  organization_id: string;
  type: ProviderConnectionType;
  provider: ProviderConnectionProvider;
  display_name: string;
  encrypted_key: string | null;
  key_hint: string | null;
  config: ProviderConnectionConfig | null;
  created_by: string | null;
  created_at: string;
}

interface SsoConnectionRow {
  id: string;
  organization_id: string;
  provider: SsoProviderKind;
  // `not null default '{}'` in the schema; setSsoConnection always writes a
  // full config, so this is never null in practice.
  config: SsoConnectionConfig;
  /** Generated from `encrypted_secret is not null`; the secret is not selectable. */
  has_client_secret: boolean;
  validation_status: SsoValidationStatus;
  validated_at: string | null;
  connected_at: string;
  updated_at: string;
}

interface ConversationRow extends TriageColumns {
  id: string;
  assistant_id: string | null;
  teammate_id: string | null;
  subject_type: "member" | "visitor";
  subject_id: string;
  collection_id: string | null;
  title: string;
  metadata: ConversationMetadata | null;
  session_state: Record<string, unknown> | null;
  session_version?: number | null;
  pinned: boolean | null;
  legal_hold?: boolean | null;
  /** Absent before 20261104130000_data_retention. */
  messages_deleted_through?: string | null;
  operator_state?: OperatorState | null;
  operator_member_id?: string | null;
  operator_name?: string | null;
  operator_held_at?: string | null;
  waiting_since?: string | null;
  waiting_help_desk_id?: string | null;
  waiting_channel_id?: string | null;
  wait_timeout_minutes?: number | null;
  assigned_member_id?: string | null;
  assigned_at?: string | null;
  created_at: string;
  updated_at: string;
}

/** Absent before 20261227140000_conversation_triage. */
interface TriageColumns {
  triage_status?: ConversationStatus | null;
  triage_opened_at?: string | null;
  triage_closed_at?: string | null;
  triage_priority?: TaskPriority;
  triage_label_ids?: string[];
  triage_assignee_id?: string | null;
  triage_assigned_at?: string | null;
  triage_assigned_by?: string | null;
}

interface MessageRow {
  id: string;
  request_id?: string | null;
  conversation_id: string;
  role: MessageRole;
  content: unknown[];
  author_member_id?: string | null;
  author_name?: string | null;
  flow_id: string | null;
  flow_name: string | null;
  feedback: -1 | 0 | 1;
  feedback_reaction?: FeedbackReactionId | null;
  trace: StoredTurnTrace | null;
  created_at: string;
}

/**
 * Turns raw chunk hits into citable results: the Concept behind each chunk, its
 * Collection and Source, and (for an Assistant search) whether that Assistant
 * was granted Direct access to the Source's original file.
 *
 * Shared by both searches, `searchChunks` (an Assistant's linked Sources) and
 * `searchCollectionChunks` (a Teammate's Knowledge Scope), because a citation
 * must look identical whichever one produced it (ADR-0002). Passing a null
 * `assistantId` means there is no Direct access grant to read.
 */
type ChunkRow = { concept_id: string; content: string; similarity: number };
/** The query shape the three `Db.search*Chunks` methods accept. */
type ChunkSearchQuery = Parameters<Db["searchChunks"]>[2];

/**
 * The one hybrid chunk search the three scoped searches share (#801 review):
 * over-fetch for the per-Source cap, vector RPC with the embedding space,
 * lexical top-up over the same scope, hydrate, cap back to the caller's
 * limit. Three copies of this body had already grown three identical comment
 * blocks; the differences are the RPC and the scope filter, so those are the
 * parameters.
 *
 * Two schema-lag fallbacks live here, so every scope gets them:
 *  - the vector RPC is retried without `p_embedding_space` when the database
 *    still has the four-argument signature (PGRST202 / 42883), which is the
 *    pre-20260830234500 behaviour, every space treated as one;
 *  - the lexical query is retried without `is_active` when that column is
 *    missing, the older fallback the copies already carried.
 */
async function searchChunkRows(
  client: SupabaseClient,
  query: ChunkSearchQuery,
  scope: {
    rpc: "match_chunks_linked" | "match_chunks_collections" | "match_chunks_sources" | "match_chunks_faqs";
    faqCollectionIds?: string[];
    rpcArgs: Record<string, unknown>;
    /**
     * Narrows the lexical `concept_chunks` query to the scope. Null when the
     * scope is known to be empty, so the lexical half returns nothing.
     */
    lexicalScope:
      | ((builder: ChunkLexicalBuilder) => ChunkLexicalBuilder)
      | null;
    /** The assistant whose Direct access grants hydration may honour. */
    hydrateFor: string | null;
  }
): Promise<KnowledgeSearchResult[]> {
  const limit = query.limit ?? 6;
  // The per-Source cap below can only remove, so the index is asked for more
  // than the caller wants (#801, CYB-14). Without this a query whose top hits
  // all come from one Source comes back short instead of diverse.
  const fetchLimit = limit * RETRIEVAL_OVERFETCH;

  const lexicalSearch = async (): Promise<ChunkRow[]> => {
    if (!scope.lexicalScope) return [];
    const tokens = lexicalTokens(query.text, 5);
    if (tokens.length === 0) return [];
    if (scope.faqCollectionIds) {
      const result = await client.rpc("match_faq_chunks_lexical", { p_collection_ids: scope.faqCollectionIds, p_tokens: tokens, p_question: query.text, p_match_count: fetchLimit });
      if (result.error) throw result.error;
      return (result.data as Array<{ concept_id: string; content: string }>).map(row => ({ ...row, similarity: LEXICAL_SIMILARITY }));
    }
    const pattern = tokens.map((t) => `content.ilike.%${t}%`).join(",");
    const build = (withActive: boolean) => {
      const base = withActive
        ? client
            .from("concept_chunks")
            .select("concept_id, content, concepts!inner(excluded,is_active)")
            .eq("concepts.excluded", false)
            .eq("concepts.is_active", true)
        : client
            .from("concept_chunks")
            .select("concept_id, content, concepts!inner(excluded)")
            .eq("concepts.excluded", false);
      return scope
        .lexicalScope!(base as unknown as ChunkLexicalBuilder)
        .or(pattern)
        .limit(fetchLimit);
    };
    let result = await build(true);
    if (result.error && isSchemaLagError(result.error)) result = await build(false);
    if (result.error) throw result.error;
    return (result.data as Array<{ concept_id: string; content: string }>).map((r) => ({
      concept_id: r.concept_id,
      content: r.content,
      similarity: LEXICAL_SIMILARITY,
    }));
  };

  const rows = await hybridRetrieve<ChunkRow>({
    embedding: query.embedding,
    // The interim window, not the caller's: the per-Source cap runs after
    // hydration below, and it can only remove, so truncating to `limit` here
    // would leave it nothing to backfill from and defeat the over-fetch
    // (#801, CYB-14). `capPerSource` cuts back to `limit`.
    limit: fetchLimit,
    vector: async () => {
      const args = {
        ...scope.rpcArgs,
        p_query_embedding: query.embedding,
        p_match_count: fetchLimit,
      };
      let result = await client.rpc(scope.rpc, {
        ...args,
        p_embedding_space: query.embeddingSpace ?? null,
      });
      if (result.error && isSchemaLagError(result.error)) {
        result = await client.rpc(scope.rpc, args);
      }
      if (result.error) throw result.error;
      return result.data as ChunkRow[];
    },
    lexical: lexicalSearch,
    keyOf: (r) => `${r.concept_id}\n${r.content}`,
    // The noise floor belongs here, where the cosine is (#801, CYB-14). The
    // per-document cap does not: a Concept is not a document, one Source
    // produces many, so it is applied after hydration below, where the Source
    // is known.
    similarityOf: (r) => r.similarity,
  });

  return capPerSource(await hydrateChunkHits(client, rows, scope.hydrateFor), limit);
}

/**
 * The lexical builder's shape after the base select, before the scope filter.
 * Structural on purpose: the real PostgREST builder type is deep enough that
 * naming it here trips the compiler's instantiation limit.
 */
interface ChunkLexicalBuilder {
  in(column: string, values: string[]): ChunkLexicalBuilder;
  eq(column: string, value: unknown): ChunkLexicalBuilder;
  or(filters: string): ChunkLexicalBuilder;
  limit(count: number): PromiseLike<{ data: unknown; error: unknown }>;
}

async function hydrateChunkHits(
  client: SupabaseClient,
  rows: Array<{ concept_id: string; content: string; similarity: number }>,
  assistantId: string | null
): Promise<KnowledgeSearchResult[]> {
  if (rows.length === 0) return [];

  const conceptIds = [...new Set(rows.map((r) => r.concept_id))];
  const conceptRows = must(await client
    .from("concepts")
    .select(
      "id, path, frontmatter, collection_id, source_id, knowledge_collections (name), sources (id, name, kind, original_object_path)"
    )
    .in("id", conceptIds));

  const conceptById = new Map(
    (conceptRows as Array<Record<string, unknown>>).map((c) => [c.id, c])
  );

  // Direct access is per (assistant, source) link (PRD #726): one read for
  // the querying assistant's flags across the hit sources.
  const hitSourceIds = [
    ...new Set(
      (conceptRows as Array<{ source_id: string | null }>)
        .map((c) => c.source_id)
        .filter((id): id is string => id !== null)
    ),
  ];
  const directBySource = new Map<string, boolean>();
  if (assistantId && hitSourceIds.length > 0) {
    const linkRows = must(await client
      .from("assistant_sources")
      .select("source_id, direct_access")
      .eq("assistant_id", assistantId)
      .in("source_id", hitSourceIds));
    for (const link of linkRows as Array<{
      source_id: string;
      direct_access: boolean;
    }>) {
      directBySource.set(link.source_id, link.direct_access);
    }
  }

  return rows.map((row): KnowledgeSearchResult => {
    const concept = conceptById.get(row.concept_id) as
      | Record<string, unknown>
      | undefined;
    const frontmatter = (concept?.frontmatter ?? {}) as ConceptFrontmatter;
    const collection = concept?.knowledge_collections as { name?: string } | null;
    const source = concept?.sources as {
      id?: string;
      name?: string;
      kind?: string;
      original_object_path?: string | null;
    } | null;
    return {
      conceptId: row.concept_id,
      conceptTitle: frontmatter.title ?? (concept?.path as string) ?? "Concept",
      conceptPath: (concept?.path as string) ?? "",
      collectionId: (concept?.collection_id as string) ?? "",
      collectionName: collection?.name ?? "",
      sourceName: source?.name ?? null,
      sourceId: source?.id ?? null,
      directAccess:
        source?.kind === "file" &&
        (source?.original_object_path ?? null) !== null &&
        directBySource.get(source?.id ?? "") === true,
      resourceUrl: frontmatter.resource ?? null,
      content: row.content,
      similarity: row.similarity,
    };
  });
}

function toConversation(row: ConversationRow): Conversation {
  return {
    id: row.id,
    assistantId: row.assistant_id,
    teammateId: row.teammate_id ?? null,
    subjectType: row.subject_type,
    subjectId: row.subject_id,
    collectionId: row.collection_id,
    title: row.title,
    metadata: row.metadata ?? {},
    sessionState: row.session_state ?? {},
    sessionVersion: row.session_version ?? 0,
    pinned: row.pinned ?? false,
    legalHold: row.legal_hold ?? false,
    messagesDeletedThrough: row.messages_deleted_through ?? null,
    operator: toConversationOperator(row),
    ...toConversationTriage(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

/** Left out, not defaulted, on a row read before its migration: the console then hides triage. */
function toConversationTriage(row: TriageColumns): Pick<Conversation, "triage"> {
  if (row.triage_priority === undefined) return {};
  return {
    triage: {
      status: row.triage_status ?? null,
      openedAt: row.triage_opened_at ?? null,
      closedAt: row.triage_closed_at ?? null,
      priority: row.triage_priority,
      labelIds: row.triage_label_ids ?? [],
      assigneeMemberId: row.triage_assignee_id ?? null,
      assignedAt: row.triage_assigned_at ?? null,
      assignedBy: row.triage_assigned_by ?? null,
    },
  };
}

/** Who answers the Conversation; a row read before #1082's columns is the AI's. */
function toConversationOperator(row: ConversationRow): ConversationOperator {
  return {
    state: row.operator_state ?? "ai",
    memberId: row.operator_member_id ?? null,
    memberName: row.operator_name ?? null,
    heldAt: row.operator_held_at ?? null,
    waitingSince: row.waiting_since ?? null,
    waitingHelpDeskId: row.waiting_help_desk_id ?? null,
    waitingChannelId: row.waiting_channel_id ?? null,
    waitTimeoutMinutes: row.wait_timeout_minutes ?? null,
    assignedMemberId: row.assigned_member_id ?? null,
    assignedAt: row.assigned_at ?? null,
  };
}

interface SkillRow {
  id: string;
  organization_id: string;
  name: string;
  description: string;
  prompt: string;
  starter: string | null;
  created_at: string;
  updated_at: string;
}

function toSkill(row: SkillRow): Skill {
  return {
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    description: row.description ?? "",
    prompt: row.prompt ?? "",
    starter: row.starter ?? "",
    createdAt: row.created_at,
    updatedAt: row.updated_at ?? row.created_at,
  };
}

interface MemoryRow {
  id: string;
  organization_id: string;
  subject_id: string;
  text: string;
  conversation_id: string | null;
  created_at: string;
}

// Purely mechanical snake→camel; the generic key rewriter is the mapper.
function toMemory(row: MemoryRow): Memory {
  return rowToDomain(row as unknown as Record<string, unknown>) as unknown as Memory;
}

function toStoredMessage(row: MessageRow): StoredMessage {
  return {
    id: row.id,
    requestId: row.request_id ?? null,
    conversationId: row.conversation_id,
    role: row.role,
    content: row.content ?? [],
    ...(row.author_member_id || row.author_name
      ? { authorMemberId: row.author_member_id ?? null, authorName: row.author_name ?? null }
      : {}),
    flowId: row.flow_id,
    flowName: row.flow_name,
    feedback: row.feedback,
    feedbackReaction: row.feedback_reaction ?? null,
    // Null on every message written before traces were persisted, so the
    // transcript degrades to "no panel" rather than to an error.
    trace: row.trace ?? null,
    createdAt: row.created_at,
  };
}

interface ChannelMessageRow {
  id: string;
  seq: number;
  organization_id: string;
  channel_id: string;
  author_type: ChannelAuthorType;
  author_user_id: string | null;
  author_teammate_id: string | null;
  content: unknown[];
  mentions: string[] | null;
  chain_id: string | null;
  trace: StoredTurnTrace | null;
  created_at: string;
}

function toChannelMessage(row: ChannelMessageRow): ChannelMessage {
  return {
    id: row.id,
    organizationId: row.organization_id,
    channelId: row.channel_id,
    authorType: row.author_type,
    authorUserId: row.author_user_id,
    authorTeammateId: row.author_teammate_id,
    content: row.content ?? [],
    mentions: row.mentions ?? [],
    chainId: row.chain_id,
    trace: row.trace ?? null,
    createdAt: row.created_at,
  };
}

interface ImprovementRow {
  id: string;
  organization_id: string;
  seq: number;
  title: string;
  description: string;
  status: ImprovementStatus;
  priority: ImprovementPriority;
  tags: string[] | null;
  assignee_id: string | null;
  due_date: string | null;
  project_id: string | null;
  created_by: string | null;
  created_at: string;
  updated_at: string;
}

function toImprovement(row: ImprovementRow): Improvement {
  return {
    id: row.id,
    organizationId: row.organization_id,
    seq: row.seq,
    title: row.title,
    description: row.description,
    status: row.status,
    priority: row.priority,
    tags: row.tags ?? [],
    assigneeId: row.assignee_id,
    dueDate: row.due_date,
    projectId: row.project_id,
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface ImprovementProposalRow {
  id: string;
  organization_id: string;
  improvement_id: string;
  status: ImprovementProposalStatus;
  payload: ImprovementProposalPayload | null;
  dismiss_reason: string | null;
  accepted_concept_id: string | null;
  created_at: string;
  updated_at: string;
}

interface MemoryDocumentRow {
  id: string;
  organization_id: string;
  member_id: string | null;
  teammate_id: string | null;
  project_id: string | null;
  body: string | null;
  created_at: string;
  updated_at: string;
}

function toMemoryDocument(row: MemoryDocumentRow): MemoryDocument {
  return {
    id: row.id,
    organizationId: row.organization_id,
    memberId: row.member_id,
    teammateId: row.teammate_id,
    projectId: row.project_id,
    // Derived, never stored: a `scope` column beside the ids could disagree
    // with them, and the exclusive-or check already fixes the answer (#771).
    scope: memoryDocumentScope({
      memberId: row.member_id,
      teammateId: row.teammate_id,
      projectId: row.project_id,
    }),
    body: row.body ?? "",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface MemoryDocumentEntryRow {
  id: string;
  organization_id: string;
  document_id: string;
  teammate_id: string | null;
  author_id: string | null;
  note: string | null;
  body_before: string | null;
  created_at: string;
}

function toMemoryDocumentEntry(
  row: MemoryDocumentEntryRow
): MemoryDocumentEntry {
  return {
    id: row.id,
    organizationId: row.organization_id,
    documentId: row.document_id,
    teammateId: row.teammate_id,
    authorId: row.author_id,
    note: row.note ?? "",
    bodyBefore: row.body_before ?? "",
    createdAt: row.created_at,
  };
}

/** The owner as a PostgREST filter column + value pair. */
function memoryOwnerColumn(owner: MemoryDocumentOwner): {
  column: "member_id" | "teammate_id" | "project_id";
  value: string;
} {
  if (owner.scope === "user") return { column: "member_id", value: owner.memberId };
  if (owner.scope === "agent")
    return { column: "teammate_id", value: owner.teammateId };
  return { column: "project_id", value: owner.projectId };
}

function toImprovementProposal(row: ImprovementProposalRow): ImprovementProposal {
  return {
    id: row.id,
    organizationId: row.organization_id,
    improvementId: row.improvement_id,
    status: row.status,
    payload: row.payload ?? {
      draftQuestion: "",
      draftAnswer: "",
      rationale: "",
      sources: [],
      model: "",
      targetAssistantId: "",
      targetCollectionId: null,
    },
    dismissReason: row.dismiss_reason ?? "",
    acceptedConceptId: row.accepted_concept_id,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface AlertRow {
  id: string;
  organization_id: string;
  type: AlertType;
  title: string;
  detail: string;
  status: AlertStatus;
  source_key: string | null;
  detected_at: string;
  resolved_at: string | null;
  resolved_by: string | null;
}

interface GoalRow {
  id: string;
  organization_id: string;
  assistant_id: string;
  question: string;
  status: "active" | "quarantined";
  expectations: AssistantGoal["expectations"] | null;
  last_run_at: string | null;
  last_result: "pass" | "fail" | null;
  last_detail: string | null;
  created_at: string;
}

function toGoal(row: GoalRow): AssistantGoal {
  return {
    id: row.id,
    organizationId: row.organization_id,
    assistantId: row.assistant_id,
    question: row.question,
    status: row.status,
    expectations: row.expectations ?? {},
    lastRunAt: row.last_run_at,
    lastResult: row.last_result,
    lastDetail: row.last_detail,
    createdAt: row.created_at,
  };
}

interface FlowTrustRow {
  assistant_id: string;
  flow_id: string;
  organization_id: string;
  runs: number;
  passes: number;
  tier: "auto" | "queue" | "watch";
  previous_tier: "auto" | "queue" | "watch" | null;
  computed_at: string;
}

function toFlowTrust(row: FlowTrustRow): FlowTrust {
  return rowToDomain(row as unknown as Record<string, unknown>) as unknown as FlowTrust;
}

function toAlert(row: AlertRow): Alert {
  return rowToDomain(row as unknown as Record<string, unknown>) as unknown as Alert;
}

function toConnection(
  row: ConnectionRow,
  embeddingConnectionId: string | null = null
): ProviderConnection {
  return {
    id: row.id,
    organizationId: row.organization_id,
    type: row.type,
    provider: row.provider,
    displayName: row.display_name,
    encryptedKey: row.encrypted_key,
    keyHint: row.key_hint ?? "",
    config: row.config ?? {},
    createdBy: row.created_by,
    createdAt: row.created_at,
    preferredForEmbedding: row.id === embeddingConnectionId,
  };
}

/** Every column of `sso_connections` except the sealed secret (see the column-privacy migration). */
const SSO_CONNECTION_COLUMNS =
  "id, organization_id, provider, config, has_client_secret, validation_status, validated_at, connected_at, updated_at";

function toSsoConnection(row: SsoConnectionRow): SsoConnection {
  return rowToDomain(row as unknown as Record<string, unknown>) as unknown as SsoConnection;
}

interface ApiIntegrationRow {
  assistant_id: string;
  organization_id: string;
  name: string;
  base_url: string;
  auth_type: ApiIntegrationAuthType;
  auth_header_name: string | null;
  auth_username: string | null;
  encrypted_credential: string | null;
  /** `not null default '[]'` in the schema; a legacy null reads as empty. */
  endpoints: ApiEndpointSpec[] | null;
  created_at: string;
  updated_at: string;
}

function toApiIntegration(row: ApiIntegrationRow): ApiIntegration {
  return {
    assistantId: row.assistant_id,
    organizationId: row.organization_id,
    name: row.name,
    baseUrl: row.base_url,
    authType: row.auth_type,
    authHeaderName: row.auth_header_name ?? "",
    authUsername: row.auth_username ?? "",
    encryptedCredential: row.encrypted_credential,
    endpoints: row.endpoints ?? [],
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

interface FlowRow {
  continuation_epoch?: number;
  id: string;
  assistant_id: string;
  name: string;
  description: string;
  built_in: boolean;
  enabled: boolean;
  position: number;
  trigger_kind: FlowTrigger | null;
  trigger_settings: FlowTriggerSettings | null;
  condition_logic: FlowConditionLogic | null;
  conditions: FlowCondition[] | null;
  actions: FlowAction[];
  action_settings: FlowActionSettings | null;
  custom_message: string;
  is_default: boolean;
}

interface InviteRow {
  id: string;
  organization_id: string;
  email: string;
  role: Role;
  role_id?: string | null;
  org_roles?: { name: string } | null;
  token: string;
  created_at: string;
  expires_at?: string;
}

interface OrgRoleRow {
  id: string;
  organization_id: string;
  key: string | null;
  name: string;
  description: string;
  capabilities: string[];
  organization_level: boolean;
  assistant_level: boolean;
  tier: Role;
  member_default?: boolean;
  assistant_default?: boolean;
  created_at: string;
  updated_at: string;
}

const API_KEY_COLUMNS_LEGACY =
  "id, organization_id, name, secret_hint, role, created_by, created_at, last_used_at, revoked_at";
const API_KEY_COLUMNS = `${API_KEY_COLUMNS_LEGACY}, role_id, org_roles(name, key, capabilities)`;

const ORG_ROLE_COLUMNS_PRE_DEFAULTS =
  "id, organization_id, key, name, description, capabilities, organization_level, assistant_level, tier, created_at, updated_at";
const ORG_ROLE_COLUMNS = `${ORG_ROLE_COLUMNS_PRE_DEFAULTS}, member_default, assistant_default`;

function toOrgRole(row: OrgRoleRow, counts?: { members: number; apiKeys: number; invites: number; assistants: number }): OrgRole {
  return {
    id: row.id,
    organizationId: row.organization_id,
    key: row.key,
    name: row.name,
    description: row.description,
    // Owner's row lists the catalogue it was last written against; it holds
    // every Capability by definition, including ones added since.
    capabilities: row.key === "owner" ? [...CAPABILITIES] : row.capabilities,
    organizationLevel: row.organization_level,
    assistantLevel: row.assistant_level,
    tier: row.tier,
    memberCount: counts?.members ?? 0,
    apiKeyCount: counts?.apiKeys ?? 0,
    inviteCount: counts?.invites ?? 0,
    assistantGrantCount: counts?.assistants ?? 0,
    // One migration behind (20261104160000) the defaults are today's.
    memberDefault: row.member_default ?? row.key === "editor",
    assistantDefault: row.assistant_default ?? row.key === "viewer",
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/** The table is missing (one migration behind): answer the built-ins. */
function isMissingRelation(error: unknown): boolean {
  const value = error as { code?: string; message?: string } | null;
  return value?.code === "42P01" || value?.code === "PGRST205" || value?.code === "PGRST200" || isSchemaLagError(error);
}

interface OrgApiKeyRow {
  id: string;
  organization_id: string;
  name: string;
  secret_hint: string;
  role: Role;
  role_id?: string | null;
  org_roles?: { name: string; key?: string | null; capabilities?: string[] } | null;
  created_by: string | null;
  created_at: string;
  last_used_at: string | null;
  revoked_at: string | null;
}

function toAssistant(row: AssistantRow): Assistant {
  return {
    continuationEpoch: row.continuation_epoch,
    id: row.id,
    organizationId: row.organization_id,
    title: row.title,
    nickname: row.nickname,
    description: row.description,
    avatarUrl: row.avatar_url ?? undefined,
    welcomeMessage: row.welcome_message,
    aiDisclaimer: row.ai_disclaimer ?? DEFAULT_AI_DISCLAIMER,
    suggestedQuestions: row.suggested_questions ?? [],
    quickReplies: row.quick_replies ?? [],
    answeringStyle: row.answering_style ?? "",
    simplifiedThinking: row.simplified_thinking ?? false,
    guardrails: row.guardrails ?? [],
    chatLauncherEnabled: row.chat_launcher_enabled,
    modelProvider: row.model_provider ?? "anthropic",
    modelId: row.model_id ?? "claude-opus-4-8",
    modelSource: row.model_source ?? null,
    allowedModels: row.allowed_models ?? [],
    attachmentsEnabled: row.attachments_enabled ?? false,
    satisfactionSurvey: row.satisfaction_survey ?? false,
    voice: row.voice ?? undefined,
    style: row.style ?? {},
    allowedDomains: row.allowed_domains ?? [],
    helpDeskSettings: row.help_desk_settings ?? {},
    tools: row.tools ?? {},
    requireSignIn: row.require_sign_in ?? false,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

function toFlow(row: FlowRow): Flow {
  return {
    continuationEpoch: row.continuation_epoch,
    id: row.id,
    assistantId: row.assistant_id,
    name: row.name,
    description: row.description,
    builtIn: row.built_in,
    enabled: row.enabled,
    position: row.position,
    trigger: row.trigger_kind ?? "message",
    triggerSettings: row.trigger_settings ?? {},
    conditionLogic: row.condition_logic ?? "any",
    conditions: row.conditions ?? [],
    actions: row.actions ?? [],
    actionSettings: row.action_settings ?? {},
    customMessage: row.custom_message ?? "",
    isDefault: row.is_default,
  };
}

function toCollection(row: Record<string, unknown>): KnowledgeCollection {
  return {
    id: row.id as string,
    organizationId: (row.organization_id as string | null) ?? "",
    name: row.name as string,
    description: row.description as string,
    createdAt: row.created_at as string,
  };
}

function toPublication(row: Record<string, unknown>): Publication {
  return {
    id: row.id as string,
    assistantId: row.assistant_id as string,
    version: row.version as number,
    config: row.config as PublicationConfig,
    createdAt: row.created_at as string,
  };
}

function toSource(row: Record<string, unknown>): Source {
  return {
    id: row.id as string,
    collectionId: row.collection_id as string,
    name: row.name as string,
    kind: row.kind as Source["kind"],
    status: row.status as Source["status"],
    error: (row.error as string) ?? "",
    config: (row.config as Source["config"]) ?? {},
    recrawlSchedule:
      (row.recrawl_schedule as Source["recrawlSchedule"]) ?? "never",
    lastCrawledAt: (row.last_crawled_at as string | null) ?? null,
    originalObjectPath: (row.original_object_path as string | null) ?? null,
    activeGenerationId: row.active_generation_id as string,
    createdAt: row.created_at as string,
    updatedAt: (row.updated_at as string) ?? (row.created_at as string),
  };
}

function toConcept(row: Record<string, unknown>): Concept {
  return {
    id: row.id as string,
    collectionId: row.collection_id as string,
    sourceId: row.source_id as string | null,
    generationId: (row.generation_id as string | null) ?? null,
    path: row.path as string,
    frontmatter: row.frontmatter as ConceptFrontmatter,
    body: row.body as string,
    excluded: (row.excluded as boolean) ?? false,
    recrawlSchedule: (row.recrawl_schedule as RecrawlSchedule | null) ?? null,
    summary: (row.summary as string | null) ?? null,
    // Both halves or neither (#931): a summary whose author the database does
    // not know is one nothing should claim provenance for.
    summaryGenerated:
      typeof row.summary_generated_by === "string"
        ? {
            by: row.summary_generated_by,
            at: (row.summary_generated_at as string | null) ?? undefined,
          }
        : null,
    createdAt: row.created_at as string,
  };
}

function toMemoryExtraction(row: Record<string, unknown>): KnowledgeMemoryExtraction {
  return {
    id: row.id as string,
    organizationId: row.organization_id as string,
    collectionId: row.collection_id as string,
    sourceId: row.source_id as string,
    documentPath: row.document_path as string,
    bodyHash: (row.body_hash as string | null) ?? null,
    status: row.status as KnowledgeMemoryExtraction["status"],
    memoryCount: (row.memory_count as number) ?? 0,
    capped: (row.capped as boolean) ?? false,
    attempts: (row.attempts as number) ?? 0,
    lastError: (row.last_error as string | null) ?? null,
    extractedAt: (row.extracted_at as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function toApplicationConnection(
  row: Record<string, unknown>
): ApplicationConnection {
  return {
    id: row.id as string,
    organizationId: row.organization_id as string,
    ownerType:
      (row.owner_type as ApplicationConnection["ownerType"] | undefined) ??
      "organization",
    ownerMemberId: (row.owner_member_id as string | null | undefined) ?? null,
    provider: row.provider as ApplicationConnection["provider"],
    name: row.name as string,
    status: row.status as ApplicationConnection["status"],
    sealedCredentials: (row.sealed_credentials as string) ?? "",
    scopes: (row.scopes as string[]) ?? [],
    providerAccountId: (row.provider_account_id as string | null) ?? null,
    metadata: (row.metadata as Record<string, unknown>) ?? {},
    error: (row.error as string | null) ?? "",
    lastConnectedAt: (row.last_connected_at as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function toApplicationImport(row: Record<string, unknown>): ApplicationImport {
  const links =
    (row.application_import_assistants as Array<{ assistant_id: string }> | null) ??
    [];
  return {
    id: row.id as string,
    organizationId: row.organization_id as string,
    connectionId: row.connection_id as string,
    collectionId: row.collection_id as string,
    name: row.name as string,
    config: (row.config as Record<string, unknown>) ?? {},
    cadence: row.cadence as ApplicationImport["cadence"],
    enabled: row.enabled as boolean,
    status: row.status as ApplicationImport["status"],
    checkpoint: (row.checkpoint as Record<string, unknown>) ?? {},
    error: (row.error as string | null) ?? "",
    lastSyncedAt: (row.last_synced_at as string | null) ?? null,
    nextSyncAt: (row.next_sync_at as string | null) ?? null,
    reservedBytes: Number(row.reserved_bytes ?? 0),
    assistantIds: links.map((link) => link.assistant_id),
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function toApplicationSource(row: Record<string, unknown>): ApplicationSource {
  return {
    id: row.id as string,
    importId: row.import_id as string,
    sourceId: (row.source_id as string | null) ?? null,
    remoteId: row.remote_id as string,
    canonicalUrl: (row.canonical_url as string | null) ?? null,
    revision: (row.revision as string | null) ?? null,
    contentHash: row.content_hash as string,
    contentBytes: Number(row.content_bytes ?? 0),
    remoteMimeType: (row.remote_mime_type as string | null) ?? null,
    remoteUpdatedAt: (row.remote_updated_at as string | null) ?? null,
    lastSeenAt: row.last_seen_at as string,
    removedAt: (row.removed_at as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: row.updated_at as string,
  };
}

function toApplicationSyncRun(row: Record<string, unknown>): ApplicationSyncRun {
  return {
    id: row.id as string,
    importId: row.import_id as string,
    status: row.status as ApplicationSyncRun["status"],
    discovered: row.discovered as number,
    upserted: row.upserted as number,
    unchanged: row.unchanged as number,
    deleted: Number(row.deleted ?? 0),
    skipped: Number(row.skipped ?? 0),
    failed: Number(row.failed ?? 0),
    enqueued: row.enqueued as number,
    providerCalls: Number(row.provider_calls ?? 0),
    bytes: Number(row.bytes ?? 0),
    durationMs: Number(row.duration_ms ?? 0),
    skippedReasons:
      (row.skipped_reasons as ApplicationSyncRun["skippedReasons"]) ?? [],
    error: (row.error as string | null) ?? "",
    startedAt: row.started_at as string,
    completedAt: row.completed_at as string,
  };
}

function toBackgroundJob(row: Record<string, unknown>): BackgroundJob {
  return {
    id: row.id as string,
    organizationId: row.organization_id as string,
    kind: row.kind as BackgroundJob["kind"],
    sourceId: (row.source_id as string | null) ?? null,
    status: row.status as BackgroundJob["status"],
    payload: (row.payload as Record<string, unknown>) ?? {},
    attempts: row.attempts as number,
    maxAttempts: row.max_attempts as number,
    nextRunAt: row.next_run_at as string,
    lockedAt: (row.locked_at as string | null) ?? null,
    lockedBy: (row.locked_by as string | null) ?? null,
    leaseToken: (row.lease_token as string | null) ?? null,
    error: (row.error as string | null) ?? "",
    createdAt: row.created_at as string,
    updatedAt: (row.updated_at as string) ?? (row.created_at as string),
  };
}

function toExportJob(row: Record<string, unknown>): ExportJob {
  return {
    id: row.id as string,
    organizationId: row.organization_id as string,
    kind: row.kind as ExportJob["kind"],
    status: row.status as ExportJob["status"],
    format: row.format as ExportJob["format"],
    params: (row.params as Record<string, unknown>) ?? {},
    storagePath: (row.storage_path as string | null) ?? null,
    error: (row.error as string | null) ?? "",
    attempts: row.attempts as number,
    maxAttempts: row.max_attempts as number,
    lockedAt: (row.locked_at as string | null) ?? null,
    lockedBy: (row.locked_by as string | null) ?? null,
    requestedBy: (row.requested_by as string | null) ?? null,
    createdAt: row.created_at as string,
    updatedAt: (row.updated_at as string) ?? (row.created_at as string),
  };
}

function toInvite(row: InviteRow): Invite {
  // Every column, as before Roles had ids, plus the Role's name.
  const { org_roles: role, ...columns } = row;
  return {
    ...(rowToDomain(columns as unknown as Record<string, unknown>) as unknown as Invite),
    roleId: row.role_id ?? null,
    roleName: role?.name ?? roleLabel(row.role),
  };
}

function toOrgApiKey(row: OrgApiKeyRow): OrgApiKey {
  return {
    id: row.id,
    organizationId: row.organization_id,
    name: row.name,
    secretHint: row.secret_hint,
    role: row.role,
    roleId: row.role_id ?? null,
    roleName: row.org_roles?.name ?? roleLabel(row.role),
    ...(row.org_roles?.capabilities
      ? { roleCapabilities: row.org_roles.key === "owner" ? [...CAPABILITIES] : row.org_roles.capabilities }
      : {}),
    createdBy: row.created_by ?? "",
    createdAt: row.created_at,
    lastUsedAt: row.last_used_at,
    revokedAt: row.revoked_at,
  };
}

/** A row's renamed columns under their old names, for a database one migration behind. */
function legacyColumns(spec: { renamedColumns?: Record<string, string> }, row: Record<string, unknown>): Record<string, unknown> {
  if (!spec.renamedColumns) return row;
  const out = { ...row };
  for (const [field, legacy] of Object.entries(spec.renamedColumns)) {
    const column = camelToSnakeKey(field);
    if (column in out) {
      out[legacy] = out[column];
      delete out[column];
    }
  }
  return out;
}

/** A row read under a column's old name, given its new field name. */
function withRenamedFields(spec: { renamedColumns?: Record<string, string> }, row: Record<string, unknown>): Record<string, unknown> {
  if (!spec.renamedColumns) return row;
  const out = { ...row };
  for (const [field, legacy] of Object.entries(spec.renamedColumns)) {
    const legacyField = snakeToCamelKey(legacy);
    if (!(field in out) && legacyField in out) {
      out[field] = out[legacyField];
      delete out[legacyField];
    }
  }
  return out;
}

/**
 * Generic table accessor (ADR-0016): one implementation for every table in
 * DbTableMap. Filters/patches arrive in domain field names and are rewritten
 * mechanically to columns; RLS still scopes every query to the caller's org.
 */
/** PostgREST's `max_rows` (supabase/config.toml): the most rows one request returns. */
const POSTGREST_MAX_ROWS = 1000;

function supabaseTable<K extends DbTableName>(
  client: SupabaseClient,
  name: K
): DbTableAccessor<K> {
  const spec = DB_TABLE_SPECS[name];
  return {
    async count(filter = {}) {
      let query = client.from(spec.table).select("id", { count: "exact", head: true });
      for (const [key, value] of Object.entries(filter)) {
        if (value === undefined) continue;
        const column = camelToSnakeKey(key);
        query = value === null ? query.is(column, null) : query.eq(column, value);
      }
      const result = await query;
      if (result.error) throw result.error;
      return result.count ?? 0;
    },
    async list(filter = {}, options) {
      const select = () => {
        let query = client.from(spec.table).select("*");
        for (const [key, value] of Object.entries(filter)) {
          if (value === undefined) continue;
          const column = camelToSnakeKey(key);
          query = value === null ? query.is(column, null) : query.eq(column, value);
        }
        return query.order(camelToSnakeKey(options?.orderBy ?? "createdAt"), {
          ascending: options?.ascending ?? spec.ascending,
        });
      };
      const toRows = (data: unknown[] | null) =>
        (data ?? []).map((row) => withRenamedFields(spec, rowToDomain(row as Record<string, unknown>)) as unknown as DbTableRow<K>);
      if (options?.offset !== undefined) {
        const pageSize = options.limit ?? 100;
        return toRows(must(await select().range(options.offset, options.offset + pageSize - 1)));
      }
      if (options?.limit !== undefined) return toRows(must(await select().limit(options.limit)));
      // No limit means every matching row, which is what the mock returns and
      // what callers assume. PostgREST stops at `max_rows` (1000) without
      // saying so, so read page by page; `id` breaks ties, or a row whose sort
      // key equals its neighbour's could land on both pages or on neither.
      const rows: DbTableRow<K>[] = [];
      for (let from = 0; ; from += POSTGREST_MAX_ROWS) {
        const page = toRows(must(await select().order("id", { ascending: true }).range(from, from + POSTGREST_MAX_ROWS - 1)));
        rows.push(...page);
        if (page.length < POSTGREST_MAX_ROWS) return rows;
      }
    },

    async get(id) {
      const data = must(await client
        .from(spec.table)
        .select("*")
        .eq("id", id)
        .maybeSingle());
      return data ? (withRenamedFields(spec, rowToDomain(data)) as unknown as DbTableRow<K>) : null;
    },

    async insert(values) {
      const id = newTableRowId(spec);
      const merged = { ...spec.defaults, ...values } as Record<string, unknown>;
      let { data, error } = await client
        .from(spec.table)
        .insert({ id, ...domainToRow(merged) })
        .select()
        .single();
      if (error && isSchemaLagError(error)) {
        // The deploy serves against a database one migration behind
        // (supabase/CLAUDE.md). A default whose value is null names a column
        // the database would fill with null itself once it exists, so on a
        // missing-column error the row is retried without those, and a
        // caller who actually set one of them still gets the error.
        const trimmed = Object.fromEntries(
          Object.entries(merged).filter(
            ([key, value]) =>
              !spec.lateFields?.includes(key) &&
              !(value === null && (spec.defaults as Record<string, unknown>)[key] === null &&
                !(key in (values as Record<string, unknown>)))
          )
        );
        const retry = (row: Record<string, unknown>) =>
          client.from(spec.table).insert({ id, ...row }).select().single();
        ({ data, error } = await retry(domainToRow(trimmed)));
        // The old column names only after the current ones: a database that is
        // behind on a new column already has the renamed ones.
        if (error && spec.renamedColumns && isSchemaLagError(error)) {
          ({ data, error } = await retry(legacyColumns(spec, domainToRow(trimmed))));
        }
      }
      if (error) throw error;
      return withRenamedFields(spec, rowToDomain(data)) as unknown as DbTableRow<K>;
    },

    async update(id, patch) {
      const row = domainToRow({ ...patch });
      if (spec.touchesUpdatedAt) row.updated_at = new Date().toISOString();
      const write = (values: Record<string, unknown>) =>
        client.from(spec.table).update(values).eq("id", id).select().single();
      let result = await write(row);
      if (result.error && isSchemaLagError(result.error) && spec.renamedColumns) result = await write(legacyColumns(spec, row));
      return withRenamedFields(spec, rowToDomain(must(result))) as unknown as DbTableRow<K>;
    },

    async delete(id) {
      must(await client.from(spec.table).delete().eq("id", id));
    },
  };
}

/**
 * The Source ids linked to an Assistant, its retrieval corpus. Every
 * assistant-scoped knowledge read narrows through this (#733/#741): the
 * Collection is org-owned, so collection membership says nothing about which
 * Assistant answers from a Source.
 */
async function linkedSourceIds(
  client: SupabaseClient,
  assistantId: string
): Promise<string[]> {
  const data = must(await client
    .from("assistant_sources")
    .select("source_id")
    .eq("assistant_id", assistantId));
  return (data as Array<{ source_id: string }>).map((r) => r.source_id);
}

type ImprovementLinkJoinedRow = {
  id: string;
  message_id: string;
  created_at: string;
  messages:
    | (MessageRow & {
        conversations:
          | (ConversationRow & { assistants: { title: string } | null })
          | null;
      })
    | null;
};

/** Hydrate only the already-paged Improvement links into transcript cards. */
async function hydrateImprovementAssociations(
  client: SupabaseClient,
  linkRows: ImprovementLinkJoinedRow[]
): Promise<ImprovementAssociation[]> {
  if (linkRows.length === 0) return [];
  type ConvJoined = ConversationRow & { assistants: { title: string } | null };
  const flagged = new Map<string, StoredMessage>();
  const conversations = new Map<string, ConvJoined>();
  for (const link of linkRows) {
    if (!link.messages) continue;
    flagged.set(link.messages.id, toStoredMessage(link.messages));
    const conversation = link.messages.conversations;
    if (conversation) conversations.set(conversation.id, conversation);
  }
  const conversationIds = [...conversations.keys()];
  if (conversationIds.length === 0) return [];
  const collectionIds = [
    ...new Set(
      [...conversations.values()]
        .map((conversation) => conversation.collection_id)
        .filter((id): id is string => Boolean(id))
    ),
  ];
  const [messagesResult, collectionsResult] = await Promise.all([
    client
      .from("messages")
      .select("*")
      .in("conversation_id", conversationIds)
      .order("created_at", { ascending: true })
      .order("seq", { ascending: true }),
    client
      .from("knowledge_collections")
      .select("id, name")
      .in("id", collectionIds),
  ]);
  if (messagesResult.error) throw messagesResult.error;
  if (collectionsResult.error) throw collectionsResult.error;
  const transcripts = new Map<string, StoredMessage[]>();
  for (const row of messagesResult.data as MessageRow[]) {
    const transcript = transcripts.get(row.conversation_id) ?? [];
    transcript.push(toStoredMessage(row));
    transcripts.set(row.conversation_id, transcript);
  }
  const collectionNames = new Map(
    ((collectionsResult.data ?? []) as Array<{ id: string; name: string }>).map(
      (row) => [row.id, row.name]
    )
  );
  return linkRows.flatMap((link): ImprovementAssociation[] => {
    const message = flagged.get(link.message_id);
    if (!message) return [];
    const conversation = conversations.get(message.conversationId);
    if (!conversation) return [];
    const transcript = transcripts.get(conversation.id) ?? [];
    const summary: InboxConversation = {
      id: conversation.id,
      assistantId: conversation.assistant_id,
      teammateId: conversation.teammate_id,
      subjectType: conversation.subject_type,
      subjectId: conversation.subject_id,
      collectionId: conversation.collection_id,
      title: conversation.title,
      metadata: conversation.metadata ?? {},
      pinned: conversation.pinned ?? false,
      createdAt: conversation.created_at,
      updatedAt: conversation.updated_at,
      assistantTitle: conversation.assistants?.title ?? "",
      collectionName: conversation.collection_id
        ? (collectionNames.get(conversation.collection_id) ?? null)
        : null,
      messageCount: transcript.length,
      flowNames: [
        ...new Set(
          transcript
            .map((row) => row.flowName)
            .filter((name): name is string => Boolean(name))
        ),
      ],
      notificationOnly:
        transcript.length > 0 &&
        transcript.every((row) => isProactiveMessage(row.content)),
      feedback: transcript.some((row) => row.feedback === 1)
        ? 1
        : transcript.some((row) => row.feedback === -1)
          ? -1
          : 0,
    };
    return [
      {
        linkId: link.id,
        messageId: link.message_id,
        conversationId: conversation.id,
        message,
        transcript,
        conversation: summary,
      },
    ];
  });
}

/**
 * The signed-in caller's user id, from a locally verified JWT (getClaims):
 * with asymmetric signing keys this is a WebCrypto check against a cached
 * JWKS, not a network round trip to the Auth API the way auth.getUser() is.
 * The trade (same one the admin middleware makes): a server-side session
 * revocation isn't seen until the access token expires. Projects still on a
 * symmetric secret fall back to a server-side check inside supabase-js.
 */
async function authenticatedUserId(
  client: SupabaseClient
): Promise<string | null> {
  const { data } = await client.auth.getClaims();
  const sub = data?.claims?.sub;
  return typeof sub === "string" && sub.length > 0 ? sub : null;
}

/**
 * Supabase-backed Db. The client must carry the caller's auth context
 * (cookie-based session in the admin app); RLS does the tenant isolation.
 */
export function createSupabaseDb(client: SupabaseClient): Db {
  return {
    // --- Organizations & membership -----------------------------------

    async getCurrentOrg(preferredOrgId?: string) {
      const userId = await authenticatedUserId(client);
      if (!userId) return null;

      const membershipFor = async (columns: string) => {
        let membership = client
          .from("organization_members")
          .select(`role, organizations (${columns})`)
          .eq("user_id", userId);
        if (preferredOrgId) membership = membership.eq("organization_id", preferredOrgId);
        return (await membership.limit(1).maybeSingle()) as unknown as {
          data: { role: string; organizations: OrganizationRow | null } | null;
          error: { code?: string; message?: string } | null;
        };
      };
      // `getCurrentOrg` runs on every signed-in request, so a column the
      // deploy knows and the database does not yet must not 500 the console
      // for the window between the Vercel deploy and the migrate job.
      const result = await withOrganizationColumns(membershipFor);
      const { data, error } = result;
      if (error) throw error;
      if (data?.organizations) {
        return {
          organization: toOrganization(data.organizations),
          role: data.role as Role,
        };
      }

      // No membership row for the requested org, a platform superuser
      // browsing an org they don't belong to. RLS still governs visibility:
      // this returns nothing for anyone who isn't actually a superuser.
      const orgFor = (columns: string) => {
        let orgQuery = client.from("organizations").select(columns);
        orgQuery = preferredOrgId ? orgQuery.eq("id", preferredOrgId) : orgQuery;
        return orgQuery.limit(1).maybeSingle();
      };
      const orgResult = await withOrganizationColumns(orgFor);
      const { data: orgRow, error: orgError } = orgResult;
      if (orgError) throw orgError;
      if (!orgRow) return null;
      return {
        organization: toOrganization(orgRow as unknown as OrganizationRow),
        role: "owner",
      };
    },

    async listOrganizations() {
      const listWith = (columns: string) =>
        client.from("organizations").select(columns).order("name", { ascending: true });
      const result = await withOrganizationColumns(listWith);
      if (result.error) throw result.error;
      return (result.data as unknown as OrganizationRow[]).map(toOrganization);
    },

    getOrganizationBrand: (organizationId) => organizationBrand(client, organizationId),

    async getInviteBrand(token) {
      const invite = must(await client
        .from("organization_invites")
        .select("organization_id")
        .eq("token", token)
        .is("accepted_at", null)
        .maybeSingle()) as { organization_id: string } | null;
      return invite ? organizationBrand(client, invite.organization_id) : null;
    },

    async updateOrganization(organizationId, patch) {
      const row = patchRow(patch, [
        "name", "logoUrl", "branding", "traceRetentionDays", "transcriptRetentionDays",
        "messageRetentionDays", "improvementRetentionDays", "auditRetentionDays",
        "requireTwoFactor",
      ]);
      const updateWith = (columns: string) =>
        client
          .from("organizations")
          .update(row)
          .eq("id", organizationId)
          .select(columns)
          .single();
      let result = await updateWith(ORGANIZATION_COLUMNS);
      if (result.error && isSchemaLagError(result.error)) {
        if (patch.requireTwoFactor !== undefined) {
          throw new Error("Two-factor sign-in is temporarily unavailable while the database updates");
        }
        result = await updateWith(ORGANIZATION_COLUMNS_PRE_TWO_FACTOR);
      }
      if (result.error && isSchemaLagError(result.error)) {
        if (patch.branding !== undefined) {
          throw new Error("Branding is temporarily unavailable while the database updates");
        }
        result = await updateWith(ORGANIZATION_COLUMNS_PRE_BRANDING);
      }
      if (result.error && isSchemaLagError(result.error)) {
        // Same refusal as below, one migration later: a window the database
        // cannot store must not read back as saved.
        if (
          patch.messageRetentionDays !== undefined ||
          patch.improvementRetentionDays !== undefined ||
          patch.auditRetentionDays !== undefined
        ) {
          throw new Error(
            "Data retention is temporarily unavailable while the database updates"
          );
        }
        result = await updateWith(ORGANIZATION_COLUMNS_PRE_DATA_RETENTION);
      }
      if (result.error && isSchemaLagError(result.error)) {
        result = await updateWith(ORGANIZATION_COLUMNS_PRE_BUSINESS_HOURS);
      }
      if (result.error && isSchemaLagError(result.error)) {
        // The column the patch names does not exist yet: refuse readably
        // rather than report a saved window that nothing will enforce. A patch
        // that does not touch it is served against the old shape.
        if (patch.transcriptRetentionDays !== undefined) {
          throw new Error(
            "Conversation retention is temporarily unavailable while the database updates"
          );
        }
        result = await updateWith(ORGANIZATION_COLUMNS_LEGACY);
      }
      if (result.error) throw result.error;
      return toOrganization(result.data as unknown as OrganizationRow);
    },

    async getProfile() {
      const userId = await authenticatedUserId(client);
      if (!userId) return null;
      const data = must(await client
        .from("profiles")
        .select(PROFILE_COLUMNS)
        .eq("id", userId)
        .maybeSingle());
      if (!data) return null;
      return toProfile(data as ProfileRow);
    },

    async updateProfile(patch: ProfilePatch) {
      const userId = await authenticatedUserId(client);
      if (!userId) throw new Error("Not authenticated");
      const row = patchRow(patch, ["username", "firstName", "lastName", "avatarUrl", "sidebarPreferences", "dashboardPreferences", "presenceVisible"]);
      const data = must(await client
        .from("profiles")
        .update(row)
        .eq("id", userId)
        .select(PROFILE_COLUMNS)
        .single());
      return toProfile(data as ProfileRow);
    },

    async createOrganization(name) {
      const data = must(await client.rpc("create_organization", {
        org_name: name,
      }));
      return data as string;
    },

    async acceptInvite(token) {
      const data = must(await client.rpc("accept_invite", {
        invite_token: token,
      }));
      return data as string;
    },

    async previewInvite(token) {
      const data = must(await client.rpc("invite_preview", {
        invite_token: token,
      })) as Record<string, unknown> | null;
      return data ? (rowToDomain(data) as unknown as InvitePreview) : null;
    },

    async getMemberRole(organizationId, userId) {
      const data = must(await client
        .from("organization_members")
        .select("role")
        .eq("organization_id", organizationId)
        .eq("user_id", userId)
        .maybeSingle());
      return (data?.role as Role | undefined) ?? null;
    },

    async listMembers(organizationId) {
      // One query: emails come through the organization_members -> profiles
      // embed (FK added in 0020 -- the profile mirror exists for this join).
      const read = (columns: string) =>
        client
          .from("organization_members")
          .select(`${columns}, profiles(email, username, first_name, last_name, avatar_url)`)
          .eq("organization_id", organizationId)
          .order("created_at", { ascending: true });
      // `assistant_scope` lands in 20261104132000; one migration behind, every
      // Member reads as unlimited, which is what they still are.
      // `role_id` lands in 20261104140000 and `assistant_scope` in 20261104132000.
      let result = await read("user_id, role, role_id, org_roles(name), created_at, assistant_scope");
      if (result.error && isMissingRelation(result.error)) result = await read("user_id, role, created_at, assistant_scope");
      if (result.error && isSchemaLagError(result.error)) result = await read("user_id, role, created_at");
      const data = must(result);
      const rows = data as unknown as Array<{
        user_id: string;
        role: Role;
        role_id?: string | null;
        org_roles?: { name: string } | null;
        created_at: string;
        assistant_scope?: MemberAssistantScope;
        profiles: {
          email: string;
          username: string | null;
          first_name: string | null;
          last_name: string | null;
          avatar_url: string | null;
        } | null;
      }>;
      return rows.map((r) => ({
        userId: r.user_id,
        email: r.profiles?.email ?? "",
        role: r.role,
        roleId: r.role_id ?? null,
        roleName: r.org_roles?.name ?? roleLabel(r.role),
        username: r.profiles?.username ?? null,
        firstName: r.profiles?.first_name ?? null,
        lastName: r.profiles?.last_name ?? null,
        avatarUrl: r.profiles?.avatar_url ?? null,
        createdAt: r.created_at,
        assistantScope: r.assistant_scope ?? "all",
      })) satisfies Member[];
    },

    async updateMemberRole(organizationId, userId, roleId) {
      // A synthesized built-in id is all a database one migration behind has.
      const legacy = builtinKeyOfSyntheticId(roleId);
      must(await client
        .from("organization_members")
        .update(legacy ? { role: legacy } : { role_id: roleId })
        .eq("organization_id", organizationId)
        .eq("user_id", userId));
    },

    async getMemberGrant(organizationId, userId) {
      const result = await client
        .from("organization_members")
        .select("role, role_id, org_roles(key, name, capabilities)")
        .eq("organization_id", organizationId)
        .eq("user_id", userId)
        .maybeSingle();
      if (result.error && isMissingRelation(result.error)) {
        const role = await this.getMemberRole(organizationId, userId);
        return role ? { role, roleId: null, roleName: roleLabel(role), capabilities: capabilitiesForLadderRole(role) } : null;
      }
      const row = must(result) as unknown as {
        role: Role;
        role_id: string | null;
        org_roles: { key: string | null; name: string; capabilities: string[] } | null;
      } | null;
      if (!row) return null;
      const roleRow = row.org_roles;
      return {
        role: row.role,
        roleId: row.role_id,
        roleName: roleRow?.name ?? roleLabel(row.role),
        capabilities: !roleRow
          ? capabilitiesForLadderRole(row.role)
          : roleRow.key === "owner" ? [...CAPABILITIES] : roleRow.capabilities,
      } satisfies MemberGrant;
    },

    async listOrgRoles(organizationId) {
      let result = await client.from("org_roles").select(ORG_ROLE_COLUMNS).eq("organization_id", organizationId);
      if (result.error?.code === "42703") {
        result = (await client.from("org_roles").select(ORG_ROLE_COLUMNS_PRE_DEFAULTS).eq("organization_id", organizationId)) as unknown as typeof result;
      }
      if (result.error && isMissingRelation(result.error)) {
        return BUILTIN_ROLE_KEYS.map((key) => builtinOrgRole(organizationId, key));
      }
      const rows = must(result) as unknown as OrgRoleRow[];
      // Who holds what. Keys and invitations read under their own policies, so
      // a Member who cannot manage them sees zero there, not an error.
      const tally = async (
        table: "organization_members" | "organization_api_keys" | "organization_invites",
        pending?: "revoked_at" | "accepted_at"
      ) => {
        const counts = new Map<string, number>();
        const query = client.from(table).select("role_id").eq("organization_id", organizationId);
        const { data } = await (pending ? query.is(pending, null) : query);
        for (const item of (data ?? []) as Array<{ role_id: string | null }>) {
          if (item.role_id) counts.set(item.role_id, (counts.get(item.role_id) ?? 0) + 1);
        }
        return counts;
      };
      const assistantGrants = async () => {
        const counts = new Map<string, number>();
        const { data } = await client
          .from("assistant_access")
          .select("role_id, assistants!inner(organization_id)")
          .eq("assistants.organization_id", organizationId);
        for (const item of (data ?? []) as unknown as Array<{ role_id: string | null }>) {
          if (item.role_id) counts.set(item.role_id, (counts.get(item.role_id) ?? 0) + 1);
        }
        return counts;
      };
      const [members, apiKeys, invites, assistants] = await Promise.all([
        tally("organization_members"),
        tally("organization_api_keys", "revoked_at"),
        tally("organization_invites", "accepted_at"),
        assistantGrants(),
      ]);
      return rows
        .map((row) => toOrgRole(row, {
          members: members.get(row.id) ?? 0,
          apiKeys: apiKeys.get(row.id) ?? 0,
          invites: invites.get(row.id) ?? 0,
          assistants: assistants.get(row.id) ?? 0,
        }))
        .sort(compareOrgRoles);
    },

    async createOrgRole(organizationId, input) {
      const data = must(await client
        .from("org_roles")
        .insert({
          organization_id: organizationId,
          name: input.name,
          description: input.description,
          capabilities: input.capabilities,
          organization_level: input.organizationLevel,
          assistant_level: input.assistantLevel,
        })
        .select(ORG_ROLE_COLUMNS)
        .single());
      return toOrgRole(data as unknown as OrgRoleRow);
    },

    async updateOrgRole(organizationId, roleId, patch) {
      const row: Record<string, unknown> = {};
      if (patch.name !== undefined) row.name = patch.name;
      if (patch.description !== undefined) row.description = patch.description;
      if (patch.capabilities !== undefined) row.capabilities = patch.capabilities;
      if (patch.organizationLevel !== undefined) row.organization_level = patch.organizationLevel;
      if (patch.assistantLevel !== undefined) row.assistant_level = patch.assistantLevel;
      const data = must(await client
        .from("org_roles")
        .update(row)
        .eq("organization_id", organizationId)
        .eq("id", roleId)
        .select(ORG_ROLE_COLUMNS)
        .single());
      return toOrgRole(data as unknown as OrgRoleRow);
    },

    async setRoleDefaults(organizationId, defaults) {
      must(await client.rpc("set_role_defaults", {
        p_organization_id: organizationId,
        p_member_role_id: defaults.memberRoleId ?? null,
        p_assistant_role_id: defaults.assistantRoleId ?? null,
      }));
    },

    async getMemberAssistantGrant(organizationId, userId, assistantId) {
      const member = must(await client
        .from("organization_members")
        .select("role, assistant_scope")
        .eq("organization_id", organizationId)
        .eq("user_id", userId)
        .maybeSingle()) as { role: Role; assistant_scope?: MemberAssistantScope } | null;
      if (!member) return null;
      const read = (columns: string) => client
        .from("assistant_access")
        .select(columns)
        .eq("assistant_id", assistantId)
        .eq("user_id", userId)
        .maybeSingle();
      let result = await read("role, role_id, org_roles(key, capabilities)");
      if (result.error && isMissingRelation(result.error)) result = await read("role");
      const row = must(result) as unknown as {
        role: AssistantAccessRole;
        org_roles?: { key: string | null; capabilities: string[] } | null;
      } | null;
      return {
        role: member.role,
        scope: member.assistant_scope ?? "all",
        override: row
          ? {
              role: row.role,
              capabilities: row.org_roles
                ? row.org_roles.key === "owner" ? [...CAPABILITIES] : row.org_roles.capabilities
                : null,
            }
          : null,
      };
    },

    async deleteOrgRole(organizationId, roleId) {
      const result = await client
        .from("org_roles")
        .delete()
        .eq("organization_id", organizationId)
        .eq("id", roleId)
        // RLS filters a refused delete to zero rows without an error.
        .select("id");
      // A holder the caller cannot see (an API key, under its own policy)
      // still holds it: the foreign key says so.
      if (result.error?.code === "23503") {
        throw new Error("This role is still held by a member, an invitation or an API key");
      }
      return (must(result) ?? []).length > 0;
    },

    async leaveOrganization(organizationId, userId, entry) {
      const result = await client.rpc("leave_organization_with_audit", { p_organization_id: organizationId, p_user_id: userId, p_entry: entry });
      if (!result.error) return { auditRecorded: result.data === true };
      if (!isSchemaLagError(result.error)) throw result.error;
      await this.removeMember(organizationId, userId);
      return { auditRecorded: false };
    },

    async removeMember(organizationId, userId) {
      must(await client
        .from("organization_members")
        .delete()
        .eq("organization_id", organizationId)
        .eq("user_id", userId));
    },

    async listInvites(organizationId) {
      const read = (columns: string) => client
        .from("organization_invites")
        .select(columns)
        .eq("organization_id", organizationId)
        .is("accepted_at", null)
        .order("created_at", { ascending: false });
      let result = await read("*, org_roles(name)");
      if (result.error && isMissingRelation(result.error)) result = await read("*");
      return (must(result) as unknown as InviteRow[]).map(toInvite);
    },

    async createInvite(organizationId, roleId, email) {
      const legacy = builtinKeyOfSyntheticId(roleId);
      const row: Record<string, unknown> = {
        organization_id: organizationId,
        ...(legacy ? { role: legacy } : { role_id: roleId }),
        email: email ?? "",
        token: shortId() + shortId(),
      };
      const inserted = must(await client
        .from("organization_invites")
        .insert(row)
        .select("*")
        .single()) as unknown as InviteRow;
      if (legacy) return toInvite(inserted);
      // Read back with the Role's name: an insert's RETURNING has no embeds.
      const data = must(await client.from("organization_invites").select("*, org_roles(name)").eq("id", inserted.id).single());
      return toInvite(data as unknown as InviteRow);
    },

    async revokeInvite(inviteId) {
      must(await client
        .from("organization_invites")
        .delete()
        .eq("id", inviteId));
    },

    async renewInvite(inviteId) {
      // The function moves `expires_at` and nothing else, and answers null
      // when the caller may not renew this invitation (or it is gone).
      const renewed = must(await client.rpc("renew_invite", { invite_id: inviteId }));
      if (!renewed) return null;
      const data = must(await client
        .from("organization_invites")
        .select("*, org_roles(name)")
        .eq("id", inviteId)
        .maybeSingle());
      return data ? toInvite(data as unknown as InviteRow) : null;
    },

    // --- Organization API keys (#618) -----------------------------------

    async listApiKeys(organizationId) {
      const read = (columns: string) => client
        .from("organization_api_keys")
        .select(columns)
        .eq("organization_id", organizationId)
        .order("created_at", { ascending: false });
      let result = await read(API_KEY_COLUMNS);
      if (result.error && isMissingRelation(result.error)) result = await read(API_KEY_COLUMNS_LEGACY);
      return (must(result) as unknown as OrgApiKeyRow[]).map(toOrgApiKey);
    },

    async createApiKey(organizationId, input: OrgApiKeyInput) {
      const legacy = builtinKeyOfSyntheticId(input.roleId);
      const row: Record<string, unknown> = {
        organization_id: organizationId,
        name: input.name,
        secret_hash: input.secretHash,
        secret_hint: input.secretHint,
        ...(legacy ? { role: input.role } : { role_id: input.roleId }),
        created_by: input.createdBy,
      };
      const data = must(await client
        .from("organization_api_keys")
        .insert(row)
        .select(API_KEY_COLUMNS_LEGACY)
        .single()) as unknown as OrgApiKeyRow;
      if (legacy) return toOrgApiKey(data);
      const read = must(await client.from("organization_api_keys").select(API_KEY_COLUMNS).eq("id", data.id).single());
      return toOrgApiKey(read as unknown as OrgApiKeyRow);
    },

    async revokeApiKey(keyId) {
      must(await client
        .from("organization_api_keys")
        .update({ revoked_at: new Date().toISOString() })
        .eq("id", keyId)
        .is("revoked_at", null));
    },

    async deleteRevokedApiKey(keyId) {
      const deleted = must(await client
        .from("organization_api_keys")
        .delete()
        .eq("id", keyId)
        // "revoked_at is not null", spelled as a comparison: null never
        // compares, and the test shim has no `not`.
        .lt("revoked_at", "infinity")
        // RLS filters a refused delete to zero rows without an error, so the
        // rows that actually went are the only evidence it happened.
        .select("id"));
      return (deleted ?? []).length > 0;
    },

    async getApiKeyByHash(secretHash) {
      const read = (columns: string) => client
        .from("organization_api_keys")
        .select(columns)
        .eq("secret_hash", secretHash)
        .maybeSingle();
      let result = await read(API_KEY_COLUMNS);
      if (result.error && isMissingRelation(result.error)) result = await read(API_KEY_COLUMNS_LEGACY);
      const data = must(result);
      return data ? toOrgApiKey(data as unknown as OrgApiKeyRow) : null;
    },

    async touchApiKeyLastUsed(keyId) {
      must(await client
        .from("organization_api_keys")
        .update({ last_used_at: new Date().toISOString() })
        .eq("id", keyId));
    },

    // --- Assistants -----------------------------------------------------

    async listAssistants(organizationId) {
      const data = must(await client
        .from("assistants")
        .select("*")
        .eq("organization_id", organizationId)
        .order("created_at", { ascending: true }));
      return (data as AssistantRow[]).map(toAssistant);
    },

    async listAssistantsPage(organizationId, input) {
      const limit = clampPageLimit(input.limit);
      let query = client
        .from("assistants")
        .select("*")
        .eq("organization_id", organizationId)
        .order("id", { ascending: true })
        .limit(limit + 1);
      if (input.cursor) query = query.gt("id", input.cursor);
      const data = must(await query);
      return finalizePage((data as AssistantRow[]).map(toAssistant), limit, (a) => a.id);
    },

    async listAssistantShellSummaries(organizationId) {
      const data = must(await client
        .from("assistants")
        .select("id, title, nickname, avatar_url, style")
        .eq("organization_id", organizationId)
        .order("created_at", { ascending: true }));
      return (
        data as Array<{
          id: string;
          title: string;
          nickname: string;
          avatar_url: string | null;
          style: WidgetStyle | null;
        }>
      ).map((assistant) => ({
        id: assistant.id,
        title: assistant.title,
        nickname: assistant.nickname,
        brandColor: assistant.style?.brandColor ?? null,
        avatarUrl: assistant.avatar_url,
      }));
    },

    async getAssistant(id) {
      const data = must(await client
        .from("assistants")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      return data ? toAssistant(data as AssistantRow) : null;
    },

    async createAssistant(organizationId, input) {
      const row = {
        id: shortId(),
        organization_id: organizationId,
        title: input.title,
        nickname: input.nickname ?? input.title,
        description: input.description ?? "",
        welcome_message: DEFAULT_WELCOME_MESSAGE,
        ai_disclaimer: DEFAULT_AI_DISCLAIMER,
        suggested_questions: [],
        chat_launcher_enabled: true,
        ...(input.style ? { style: input.style } : {}),
      };
      // Insert, then read back: INSERT ... RETURNING checks the read policy
      // before the after-insert trigger gives a limited creator their access
      // row (20261104132000), so a returning insert would refuse them.
      must(await client.from("assistants").insert(row));
      const data = must(await client.from("assistants").select().eq("id", row.id).single());

      const flowRows = DEFAULT_FLOWS.map((f, i) => ({
        id: shortId(),
        assistant_id: row.id,
        name: f.name,
        description: f.description,
        built_in: f.builtIn,
        enabled: f.enabled,
        position: i,
        condition_logic: f.conditionLogic ?? "any",
        conditions: f.conditions ?? [],
        actions: f.actions,
        action_settings: f.actionSettings ?? {},
        custom_message: f.customMessage,
        is_default: f.isDefault,
      }));
      must(await client.from("flows").insert(flowRows));

      return toAssistant(data as AssistantRow);
    },

    async updateAssistant(id, patch) {
      const data = must(await client
        .from("assistants")
        .update({
          ...patchRow(patch, [
            "title", "nickname", "description", "avatarUrl", "welcomeMessage",
            "aiDisclaimer", "suggestedQuestions", "quickReplies", "answeringStyle",
            "chatLauncherEnabled", "modelProvider", "modelId", "modelSource",
            "allowedModels", "attachmentsEnabled", "voice", "style", "allowedDomains", "helpDeskSettings",
            "tools", "requireSignIn", "simplifiedThinking", "guardrails", "satisfactionSurvey",
          ]),
          updated_at: new Date().toISOString(),
        })
        .eq("id", id)
        .select()
        .single());
      return toAssistant(data as AssistantRow);
    },

    async deleteAssistant(id) {
      must(await client.from("assistants").delete().eq("id", id));
    },

    // --- Flows -----------------------------------------------------------

    async listAssistantAccess(assistantId) {
      // Same one-query profiles embed as listMembers (dual FK, see the
      // assistant_access migration). `role_id` lands in 20261104160000.
      const read = (roleColumns: string) => client
        .from("assistant_access")
        .select(`user_id, role, ${roleColumns}granted_at, granted_by, profiles(email, username, first_name, last_name, avatar_url)`)
        .eq("assistant_id", assistantId)
        .order("granted_at", { ascending: true });
      let result = await read("role_id, org_roles(name), ");
      if (result.error && isMissingRelation(result.error)) result = await read("");
      const rows = must(result) as unknown as Array<{
        user_id: string;
        role: AssistantAccessRole;
        role_id?: string | null;
        org_roles?: { name: string } | null;
        granted_at: string;
        granted_by: string | null;
        profiles: {
          email: string;
          username: string | null;
          first_name: string | null;
          last_name: string | null;
          avatar_url: string | null;
        } | null;
      }>;
      return rows.map((r) => ({
        userId: r.user_id,
        email: r.profiles?.email ?? "",
        username: r.profiles?.username ?? null,
        firstName: r.profiles?.first_name ?? null,
        lastName: r.profiles?.last_name ?? null,
        avatarUrl: r.profiles?.avatar_url ?? null,
        role: r.role,
        roleId: r.role_id ?? null,
        ...(r.role === "denied" ? {} : { roleName: r.org_roles?.name ?? roleLabel(r.role) }),
        grantedAt: r.granted_at,
        grantedBy: r.granted_by,
      })) satisfies AssistantAccessEntry[];
    },

    async setAssistantAccess(assistantId, userId, role, roleId) {
      // granted_at/granted_by are stamped by a DB trigger on every write; the
      // tier in `role` follows `role_id` (20261104160000).
      const named = roleId && !builtinKeyOfSyntheticId(roleId);
      const { error } = await client.from("assistant_access").upsert(
        named
          ? { assistant_id: assistantId, user_id: userId, role: "viewer", role_id: roleId }
          : { assistant_id: assistantId, user_id: userId, role, ...(role === "denied" ? {} : { role_id: null }) },
        { onConflict: "assistant_id,user_id" }
      );
      if (error) throw error;
    },

    async listMemberAssistantAccess(organizationId, userId) {
      const read = (roleColumns: string) => client
        .from("assistant_access")
        .select(`assistant_id, role, ${roleColumns}assistants!inner(organization_id)`)
        .eq("user_id", userId)
        .eq("assistants.organization_id", organizationId);
      let result = await read("role_id, org_roles(name), ");
      if (result.error && isMissingRelation(result.error)) result = await read("");
      return (must(result) as unknown as Array<{
        assistant_id: string;
        role: AssistantAccessRole;
        role_id?: string | null;
        org_roles?: { name: string } | null;
      }>).map((row) => ({
        assistantId: row.assistant_id,
        role: row.role,
        roleId: row.role_id ?? null,
        ...(row.org_roles ? { roleName: row.org_roles.name } : {}),
      }));
    },

    async setMemberAssistantScope(organizationId, userId, scope, access) {
      must(await client.rpc("set_member_assistant_scope", {
        p_organization_id: organizationId,
        p_user_id: userId,
        p_scope: scope,
        p_grants: access.map((row) => ({
          assistant_id: row.assistantId,
          role: row.role,
          role_id: row.roleId && !builtinKeyOfSyntheticId(row.roleId) ? row.roleId : null,
        })),
      }));
    },

    async clearAssistantAccess(assistantId, userId) {
      const { error } = await client
        .from("assistant_access")
        .delete()
        .eq("assistant_id", assistantId)
        .eq("user_id", userId);
      if (error) throw error;
    },

    async listFlows(assistantId) {
      const data = must(await client
        .from("flows")
        .select("*")
        .eq("assistant_id", assistantId));
      return sortFlows((data as FlowRow[]).map(toFlow));
    },

    async getFlow(id) {
      const data = must(await client
        .from("flows")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      return data ? toFlow(data as FlowRow) : null;
    },

    async createFlow(assistantId, input) {
      const { count, error: countError } = await client
        .from("flows")
        .select("*", { count: "exact", head: true })
        .eq("assistant_id", assistantId)
        .eq("is_default", false);
      if (countError) throw countError;

      const row = {
        id: shortId(),
        assistant_id: assistantId,
        name: input.name,
        description: input.description ?? "",
        built_in: false,
        enabled: true,
        position: count ?? 0,
        trigger_kind: input.trigger ?? "message",
        trigger_settings: input.triggerSettings ?? {},
        condition_logic: input.conditionLogic ?? "any",
        conditions: input.conditions ?? [],
        actions: input.actions ?? ["search_knowledge"],
        action_settings: input.actionSettings ?? {},
        custom_message: input.customMessage ?? "",
        is_default: false,
      };
      const data = must(await client
        .from("flows")
        .insert(row)
        .select()
        .single());
      return toFlow(data as FlowRow);
    },

    async updateFlow(id, patch: FlowPatch) {
      const row = patchRow(patch, [
        "name", "description", "enabled", "triggerSettings", "conditionLogic",
        "conditions", "actions", "actionSettings", "customMessage",
      ]);
      if (patch.trigger !== undefined) row.trigger_kind = patch.trigger;
      const data = must(await client
        .from("flows")
        .update(row)
        .eq("id", id)
        .select()
        .single());
      return toFlow(data as FlowRow);
    },

    async deleteFlow(id) {
      must(await client.from("flows").delete().eq("id", id));
    },
    async openFlowGate(input) {
      const data = must(await client.rpc("open_flow_gate", {
        p_kind: input.kind,
        p_gate: domainToRow({ ...input.gate, id: input.continuation.gateId }),
        p_continuation: domainToRow({ ...input.continuation }),
      }));
      if (input.kind === "wait") return { kind: "wait" };
      if (input.kind === "review") return { kind: "review", gate: rowToDomain(data) as unknown as import("@agent-hub/core").ReviewRequest };
      return { kind: "webhook", gate: rowToDomain(data) as unknown as import("@agent-hub/core").WebhookSubscription };
    },
    async settleFlowWait(id, { outcome, settledBy }) {
      return must(await client.rpc("settle_flow_wait", { p_id: id, p_outcome: outcome, p_settled_by: settledBy })) as boolean;
    },
    async closeFlowGateAdmission(target) {
      must(await client.rpc("close_flow_gate_admission", { p_assistant_id: "assistantId" in target ? target.assistantId : null, p_conversation_id: "conversationId" in target ? target.conversationId : null }));
    },
    async recoverFlowContinuations(limit = 500) {
      const result = await client.rpc("recover_flow_continuations", { p_limit: limit });
      if (result.error && !["PGRST202", "42883"].includes(result.error.code)) must(result);
    },
    async readFlowContinuation(id) {
      const { data, error } = await client.rpc("read_flow_continuation", { p_id: id });
      if (error && ["PGRST202", "42883"].includes(error.code)) return { continuation: null, originStatus: null };
      if (error) throw error;
      const row = data?.continuation;
      return { continuation: row ? rowToDomain(row) as unknown as import("@agent-hub/core").FlowContinuation : null, originStatus: data?.originStatus ?? null };
    },

    async reorderFlows(assistantId, orderedIds) {
      must(await client.rpc("reorder_assistant_flows", {
        p_assistant_id: assistantId,
        p_ordered_ids: orderedIds,
      }));
    },

    // --- Help desks --------------------------------------------------------

    async listHelpDesks(organizationId) {
      const data = must(await client
        .from("help_desks")
        .select("*")
        .eq("organization_id", organizationId)
        .order("name"));
      return (data as HelpDeskRow[]).map(toHelpDesk);
    },

    async getHelpDesk(id) {
      const data = must(await client
        .from("help_desks")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      return data ? toHelpDesk(data as HelpDeskRow) : null;
    },

    async createHelpDesk(organizationId, input) {
      const data = must(await client
        .from("help_desks")
        .insert({
          id: shortId(),
          organization_id: organizationId,
          name: input.name,
          description: input.description ?? "",
        })
        .select()
        .single());
      return toHelpDesk(data as HelpDeskRow);
    },

    async updateHelpDesk(id, patch) {
      const row = {
        updated_at: new Date().toISOString(),
        ...patchRow(patch, [
          "name",
          "description",
          "autoGenerateImprovements",
          "firstReplyTargetMinutes",
          "solveTargetMinutes",
          "targetBusinessHoursId",
        ]),
      };
      const data = must(await client
        .from("help_desks")
        .update(row)
        .eq("id", id)
        .select()
        .single());
      return toHelpDesk(data as HelpDeskRow);
    },

    async deleteHelpDesk(id) {
      must(await client.from("help_desks").delete().eq("id", id));
    },

    async listSupportChannels(helpDeskId) {
      const data = must(await client
        .from("support_channels")
        .select("*")
        .eq("help_desk_id", helpDeskId)
        .order("position"));
      return (data as SupportChannelRow[]).map(toSupportChannel);
    },

    async createSupportChannel(helpDeskId, input) {
      const { count, error: countError } = await client
        .from("support_channels")
        .select("*", { count: "exact", head: true })
        .eq("help_desk_id", helpDeskId);
      if (countError) throw countError;
      const data = must(await client
        .from("support_channels")
        .insert({
          id: shortId(),
          help_desk_id: helpDeskId,
          kind: input.kind,
          name: input.name,
          position: count ?? 0,
          enabled: true,
          config: input.config ?? {},
          form_title: input.formTitle ?? "Send us a message",
          form: input.form ?? [],
          confirmation_message: input.confirmationMessage ?? "",
          conversation_data: input.conversationData ?? defaultChannelConversationData(),
          availability: normalizeChannelAvailability(input.availability),
        })
        .select()
        .single());
      return toSupportChannel(data as SupportChannelRow);
    },

    async updateSupportChannel(id, patch) {
      const row = {
        updated_at: new Date().toISOString(),
        ...patchRow(patch, [
          "name", "enabled", "config", "formTitle", "form", "confirmationMessage",
          "conversationData", "availability",
        ]),
      };
      const data = must(await client
        .from("support_channels")
        .update(row)
        .eq("id", id)
        .select()
        .single());
      return toSupportChannel(data as SupportChannelRow);
    },

    async deleteSupportChannel(id) {
      must(await client
        .from("support_channels")
        .delete()
        .eq("id", id));
    },

    async reorderSupportChannels(helpDeskId, orderedIds) {
      for (let i = 0; i < orderedIds.length; i++) {
        must(await client
          .from("support_channels")
          .update({ position: i })
          .eq("id", orderedIds[i])
          .eq("help_desk_id", helpDeskId));
      }
    },

    async setTicketingIntegration(helpDeskId, input) {
      const integration: TicketingIntegration = {
        id: shortId(),
        platform: input.platform,
        name: input.name,
        connectedAt: new Date().toISOString(),
        config: input.config,
      };
      const data = must(await client
        .from("help_desks")
        .update({
          ticketing_integration: integration,
          updated_at: new Date().toISOString(),
        })
        .eq("id", helpDeskId)
        .select()
        .single());
      return toHelpDesk(data as HelpDeskRow);
    },

    async clearTicketingIntegration(helpDeskId) {
      const clear = (withTarget: boolean) =>
        client
          .from("help_desks")
          .update({
            ticketing_integration: null,
            ...(withTarget ? { ticketing_target: null } : {}),
            updated_at: new Date().toISOString(),
          })
          .eq("id", helpDeskId)
          .select()
          .single();
      let result = await clear(true);
      // One migration behind (20261022100000): there is no target to clear yet.
      if (result.error && isSchemaLagError(result.error)) result = await clear(false);
      return toHelpDesk(must(result) as HelpDeskRow);
    },

    async setTicketingTarget(helpDeskId, target) {
      const data = must(await client
        .from("help_desks")
        .update({ ticketing_target: target, updated_at: new Date().toISOString() })
        .eq("id", helpDeskId)
        .select()
        .single());
      return toHelpDesk(data as HelpDeskRow);
    },

    async recordAuditEntry(entry) {
      const { error } = await client.rpc("record_audit_entry", { p_entry: entry });
      if (error) throw error;
    },
    async listAuditEntries(organizationId, filter) {
      const oldest = filter.order === "oldest";
      let query = client.from("audit_log").select("*").eq("organization_id", organizationId);
      // No member id means no person made it: an unattended job or the system.
      if (filter.memberId === AUDIT_SYSTEM_ACTOR) query = query.is("member_id", null);
      else if (filter.memberId) query = query.eq("member_id", filter.memberId);
      if (filter.domain) query = query.eq("domain", filter.domain);
      if (filter.operations?.length) query = query.in("operation", filter.operations);
      if (filter.from) query = query.gte("created_at", filter.from);
      if (filter.to) query = query.lte("created_at", filter.to);
      const [cursorAt, cursorId, op] = oldest
        ? [filter.after, filter.afterId, "gt"]
        : [filter.before, filter.beforeId, "lt"];
      if (cursorAt && cursorId) query = query.or(`created_at.${op}.${cursorAt},and(created_at.eq.${cursorAt},id.${op}.${cursorId})`);
      else if (cursorAt) query = oldest ? query.gt("created_at", cursorAt) : query.lt("created_at", cursorAt);
      const { data, error } = await query.order("created_at", { ascending: oldest }).order("id", { ascending: oldest }).limit(Math.min(1000, Math.max(1, filter.limit ?? 100)));
      if (error) { if (isSchemaLagError(error)) return []; throw error; }
      return (data ?? []).map(row => ({ id: row.id, organizationId: row.organization_id, createdAt: row.created_at, operation: row.operation, effect: row.effect, entities: row.entities, memberId: row.member_id, memberName: row.member_name, memberEmail: row.member_email, apiKeyId: row.api_key_id, teammateId: row.teammate_id, agentAuthor: row.agent_author, surface: row.surface, outcome: row.outcome, targetLabel: row.target_label ?? null, targetDetail: row.target_detail ?? null, changes: row.changes ?? {} })) as import("@agent-hub/core").AuditLogEntry[];
    },

    async getSourceUsage(organizationId, now) {
      return must(await client.rpc("get_source_usage", { p_organization_id: organizationId, p_now: now }));
    },

    async setDocumentReview(organizationId, input) {
      const row = must(await client.rpc("set_document_review", { p_organization_id: organizationId, p_document_id: input.documentId, p_member_id: input.memberId, p_reviewed: input.reviewed }));
      return toConcept(row);
    },

    async saveBusinessHours(organizationId, id, input) {
      const data = must(await client.rpc("save_business_hours", { p_organization_id: organizationId, p_id: id ?? shortId(), p_create: id === null, p_name: input.name, p_timezone: input.timezone, p_hours: input.hours, p_holidays: input.holidays, p_is_default: input.isDefault }));
      return rowToDomain(data) as unknown as import("@agent-hub/core").BusinessHours;
    },
    async deleteBusinessHours(organizationId, id) {
      must(await client.rpc("delete_business_hours", { p_organization_id: organizationId, p_id: id }));
    },
    async setDefaultTimezone(organizationId, timezone) {
      must(await client.rpc("set_default_timezone", { p_organization_id: organizationId, p_timezone: timezone }));
    },

    async createMcpServerConnection(organizationId, input) {
      const data = must(await client.rpc("create_mcp_server_connection", {
        p_id: shortId(), p_organization_id: organizationId, p_name: input.name, p_url: input.url, p_tools: input.tools, p_encrypted_token: input.encryptedToken,
      }));
      return rowToDomain(data) as unknown as import("@agent-hub/core").McpServerConnection;
    },
    async compareAndSetMcpTools(organizationId, serverId, revision, tools) {
      const data = must(await client.from("mcp_server_connections").update({ tools, revision: revision + 1, updated_at: new Date().toISOString() }).eq("id", serverId).eq("organization_id", organizationId).eq("revision", revision).select("*").maybeSingle());
      return data ? rowToDomain(data) as unknown as import("@agent-hub/core").McpServerConnection : null;
    },
    async getMcpServerToken(serverId) {
      const data = must(await client.from("mcp_server_secrets").select("encrypted_token").eq("id", serverId).maybeSingle());
      return data?.encrypted_token ?? null;
    },

    async createOutboundWebhookSubscription(organizationId, input) {
      const data = must(await client.rpc("create_outbound_webhook_subscription", {
        p_id: shortId(), p_organization_id: organizationId, p_name: input.name,
        p_url: input.url, p_event_types: input.eventTypes, p_encrypted_secret: input.encryptedSecret,
      }));
      return rowToDomain(data) as unknown as import("@agent-hub/core").OutboundWebhookSubscription;
    },

    async getOutboundWebhookSecret(subscriptionId) {
      const data = must(await client.from("outbound_webhook_secrets").select("encrypted_secret").eq("id", subscriptionId).maybeSingle());
      return data?.encrypted_secret ?? null;
    },

    async queueOutboundWebhookEvent(organizationId, event, subscriptionId) {
      if (event.organizationId !== organizationId) throw new Error("Webhook event Organization mismatch");
      must(await client.rpc("queue_outbound_webhook_event", { p_event: event, p_subscription_id: subscriptionId ?? null }));
    },

    async recordWebhookDeliveryAttempt(input) {
      return must(await client.rpc("record_webhook_delivery_attempt", {
        p_delivery_id: input.deliveryId, p_job_id: input.jobId, p_lease_token: input.leaseToken,
        p_now: input.now, p_status: input.status, p_status_code: input.statusCode,
      })) === true;
    },

    async getEscalationTicket(organizationId, idempotencyKey) {
      const data = must(await client
        .from("escalation_tickets")
        .select("*")
        .eq("organization_id", organizationId)
        .eq("idempotency_key", idempotencyKey)
        .maybeSingle());
      return data ? toEscalationTicket(data as EscalationTicketRow) : null;
    },

    async claimEscalationTicket(input) {
      const now = new Date();
      const inserted = await client
        .from("escalation_tickets")
        .insert({
          id: shortId(),
          organization_id: input.organizationId,
          idempotency_key: input.idempotencyKey,
          help_desk_id: input.helpDeskId,
          channel_id: input.channelId,
          conversation_id: input.conversationId,
          provider: input.provider,
          status: "pending",
          created_at: now.toISOString(),
          updated_at: now.toISOString(),
        })
        .select("*")
        .single();
      if (!inserted.error) {
        return { ticket: toEscalationTicket(inserted.data as EscalationTicketRow), claimed: true };
      }
      // 23505: this key was claimed before; read it rather than file again.
      if ((inserted.error as { code?: string }).code !== "23505") throw inserted.error;
      const existing = toEscalationTicket(
        must(await client
          .from("escalation_tickets")
          .select("*")
          .eq("organization_id", input.organizationId)
          .eq("idempotency_key", input.idempotencyKey)
          .single()) as EscalationTicketRow
      );
      // A timed-out write may already exist at the provider. Never repeat
      // a POST under the same key, including after a process crash.
      return { ticket: existing, claimed: false };
    },

    async settleEscalationTicket(id, outcome) {
      must(await client
        .from("escalation_tickets")
        .update(
          outcome.status === "filed"
            ? { status: "filed", ticket: outcome.ticket, error: null, updated_at: new Date().toISOString() }
            : { status: "failed", error: outcome.error, updated_at: new Date().toISOString() }
        )
        .eq("id", id)
        .eq("status", "pending"));
    },

    // --- Widget SSO connections -----------------------------------------

    async getSsoConnection(organizationId) {
      const data = must(await client
        .from("sso_connections")
        .select(SSO_CONNECTION_COLUMNS)
        .eq("organization_id", organizationId)
        .maybeSingle());
      return data ? toSsoConnection(data as unknown as SsoConnectionRow) : null;
    },

    async getSsoClientSecret(organizationId) {
      const data = must(await client
        .from("sso_connections")
        .select("encrypted_secret")
        .eq("organization_id", organizationId)
        .maybeSingle());
      return (data as { encrypted_secret: string | null } | null)?.encrypted_secret ?? null;
    },

    async getSsoConnectionPublic(organizationId) {
      const data = must(await client
        .from("sso_connections")
        .select("provider")
        .eq("organization_id", organizationId)
        .maybeSingle());
      return data
        ? { provider: (data as { provider: SsoProviderKind }).provider }
        : null;
    },

    async setSsoConnection(organizationId, input) {
      // One connection per org: upsert on organization_id. Setting a new
      // connection resets validation until the caller re-validates.
      const data = must(await client
        .from("sso_connections")
        .upsert(
          {
            organization_id: organizationId,
            provider: input.provider,
            config: input.config,
            // Omitted keeps the stored secret (an identity-claim edit).
            ...(input.encryptedSecret === undefined
              ? {}
              : { encrypted_secret: input.encryptedSecret }),
            validation_status: "unvalidated",
            validated_at: null,
            // connected_at omitted: the column default stamps it on first
            // insert and the existing value is preserved on rotation (update).
            updated_at: new Date().toISOString(),
          },
          { onConflict: "organization_id" }
        )
        .select(SSO_CONNECTION_COLUMNS)
        .single());
      return toSsoConnection(data as unknown as SsoConnectionRow);
    },

    async setSsoConnectionValidation(organizationId, status) {
      const data = must(await client
        .from("sso_connections")
        .update({
          validation_status: status,
          validated_at:
            status === "unvalidated" ? null : new Date().toISOString(),
          updated_at: new Date().toISOString(),
        })
        .eq("organization_id", organizationId)
        .select(SSO_CONNECTION_COLUMNS)
        .single());
      return toSsoConnection(data as unknown as SsoConnectionRow);
    },

    async clearSsoConnection(organizationId) {
      must(await client
        .from("sso_connections")
        .delete()
        .eq("organization_id", organizationId));
    },

    // --- Crawler connections ---------------------------------------------

    async getCrawlerConnection(organizationId, provider) {
      const data = must(await client
        .from("crawler_connections")
        .select("*")
        .eq("organization_id", organizationId)
        .eq("provider", provider)
        .maybeSingle());
      return data
        ? (rowToDomain(data as Record<string, unknown>) as unknown as CrawlerConnection)
        : null;
    },

    async setCrawlerConnection(organizationId, input) {
      const data = must(await client
        .from("crawler_connections")
        .upsert(
          {
            organization_id: organizationId,
            provider: input.provider,
            encrypted_token: input.encryptedToken,
            token_hint: input.tokenHint,
            account_id: input.accountId ?? "",
            created_by: input.createdBy ?? null,
            // created_at omitted: the default stamps the first insert and a
            // rotation (update) keeps it.
            updated_at: new Date().toISOString(),
          },
          { onConflict: "organization_id,provider" }
        )
        .select()
        .single());
      return rowToDomain(data as Record<string, unknown>) as unknown as CrawlerConnection;
    },

    async deleteCrawlerConnection(organizationId, provider) {
      must(await client
        .from("crawler_connections")
        .delete()
        .eq("organization_id", organizationId)
        .eq("provider", provider));
    },

    // --- API integrations (spec #559) ------------------------------------

    async getApiIntegration(assistantId) {
      const data = must(await client
        .from("assistant_api_integrations")
        .select("*")
        .eq("assistant_id", assistantId)
        .maybeSingle());
      return data ? toApiIntegration(data as ApiIntegrationRow) : null;
    },

    async setApiIntegration(input) {
      // One integration per assistant: upsert on assistant_id. An omitted
      // `encryptedCredential` keeps whatever is stored, so editing the
      // catalogue never has to round-trip the secret through the browser;
      // an explicit null clears it.
      const row: Record<string, unknown> = {
        assistant_id: input.assistantId,
        organization_id: input.organizationId,
        name: input.name,
        base_url: input.baseUrl,
        auth_type: input.authType,
        auth_header_name: input.authHeaderName ?? "",
        auth_username: input.authUsername ?? "",
        endpoints: input.endpoints,
        updated_at: new Date().toISOString(),
      };
      if (input.encryptedCredential !== undefined) {
        row.encrypted_credential = input.encryptedCredential;
      }
      const data = must(await client
        .from("assistant_api_integrations")
        .upsert(row, { onConflict: "assistant_id" })
        .select()
        .single());
      return toApiIntegration(data as ApiIntegrationRow);
    },

    async deleteApiIntegration(assistantId) {
      must(await client
        .from("assistant_api_integrations")
        .delete()
        .eq("assistant_id", assistantId));
    },

    // --- Provider connections -------------------------------------------

    async listProviderConnections(organizationId) {
      // The org's embedding choice (#437) rides along on every connection
      // list, so the runtime resolves it without a second round trip at each
      // call site that loads connections.
      const [connections, org] = await Promise.all([
        client
          .from("provider_connections")
          .select("*")
          .eq("organization_id", organizationId)
          .order("created_at", { ascending: true }),
        client
          .from("organizations")
          .select("embedding_connection_id")
          .eq("id", organizationId)
          .maybeSingle(),
      ]);
      if (connections.error) throw connections.error;
      if (org.error) throw org.error;
      const embeddingConnectionId =
        (org.data as { embedding_connection_id?: string | null } | null)
          ?.embedding_connection_id ?? null;
      return (connections.data as ConnectionRow[]).map((row) =>
        toConnection(row, embeddingConnectionId)
      );
    },

    async setEmbeddingConnectionId(organizationId, connectionId) {
      if (connectionId) {
        // Cross-org references would silently embed with someone else's key.
        const data = must(await client
          .from("provider_connections")
          .select("id")
          .eq("id", connectionId)
          .eq("organization_id", organizationId)
          .maybeSingle());
        if (!data) {
          throw new Error("connection does not belong to this organization");
        }
      }
      must(await client
        .from("organizations")
        .update({ embedding_connection_id: connectionId })
        .eq("id", organizationId));
    },

    async createProviderConnection(organizationId, input) {
      const data = must(await client
        .from("provider_connections")
        .insert({
          organization_id: organizationId,
          type: input.type,
          provider: input.provider,
          display_name: input.displayName ?? "",
          encrypted_key: input.encryptedKey ?? null,
          key_hint: input.keyHint ?? "",
          config: input.config ?? {},
          created_by: input.createdBy ?? null,
        })
        .select()
        .single());
      return toConnection(data as ConnectionRow);
    },

    async deleteProviderConnection(id) {
      must(await client
        .from("provider_connections")
        .delete()
        .eq("id", id));
    },

    // --- Knowledge (OKF collections) ----------------------------------------

    async listOrgCollections(organizationId) {
      const data = must(await client
        .from("knowledge_collections")
        .select("*")
        .eq("organization_id", organizationId)
        .order("created_at", { ascending: true }));
      return (data as Array<Record<string, unknown>>).map(toCollection);
    },

    async listCollections(assistantId) {
      // Derived membership (PRD #726 contract): the Collections holding
      // Sources linked to this Assistant.
      const linkRows = must(await client
        .from("assistant_sources")
        .select("sources!inner(collection_id)")
        .eq("assistant_id", assistantId));
      const collectionIds = [
        ...new Set(
          (
            linkRows as unknown as Array<{
              sources: { collection_id: string } | null;
            }>
          )
            .map((r) => r.sources?.collection_id)
            .filter((id): id is string => Boolean(id))
        ),
      ];
      if (collectionIds.length === 0) return [];
      const data = must(await client
        .from("knowledge_collections")
        .select("*")
        .in("id", collectionIds)
        .order("created_at", { ascending: true }));
      return (data as Array<Record<string, unknown>>).map(toCollection);
    },

    async getCollection(id) {
      const data = must(await client
        .from("knowledge_collections")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      if (!data) return null;
      return toCollection(data as Record<string, unknown>);
    },

    async getOrgLibraryCollection(organizationId) {
      const row = must(await client.from("knowledge_collections").select("*").eq("id", `org-library-${organizationId}`).eq("organization_id", organizationId).maybeSingle());
      return row ? toCollection(row) : null;
    },

    async getOrCreateOrgLibraryCollection(organizationId) {
      const id = `org-library-${organizationId}`;
      const existing = must(await client
        .from("knowledge_collections")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      if (existing) return toCollection(existing as Record<string, unknown>);
      const { data, error } = await client
        .from("knowledge_collections")
        .insert({
          id,
          organization_id: organizationId,
          name: "Knowledge Library",
          description:
            "Organization-wide knowledge added from the Knowledge hub",
        })
        .select()
        .single();
      if (error) {
        // Lost a create race: the deterministic id means the winner's row is
        // the one we wanted anyway.
        const { data: again, error: retryError } = await client
          .from("knowledge_collections")
          .select("*")
          .eq("id", id)
          .maybeSingle();
        if (retryError || !again) throw error;
        return toCollection(again as Record<string, unknown>);
      }
      return toCollection(data as Record<string, unknown>);
    },

    async createCollection(assistantId, input) {
      // Stamp the owning Organization (PRD #726): new Collections are
      // org-owned from day one; the backfill migration covers history.
      const assistant = must(await client
        .from("assistants")
        .select("organization_id")
        .eq("id", assistantId)
        .single());
      const data = must(await client
        .from("knowledge_collections")
        .insert({
          id: shortId(),
          organization_id: assistant.organization_id,
          name: input.name,
          description: input.description ?? "",
        })
        .select()
        .single());
      return toCollection(data as Record<string, unknown>);
    },

    async listSources(collectionId) {
      const data = must(await client
        .from("sources")
        .select("*")
        .eq("collection_id", collectionId)
        .order("created_at", { ascending: true }));
      return (data as Array<Record<string, unknown>>).map(toSource);
    },

    async createSource(input) {
      const data = must(await client
        .from("sources")
        .insert({
          id: input.id ?? shortId(),
          collection_id: input.collectionId,
          name: input.name,
          kind: input.kind,
          config: input.config ?? {},
          recrawl_schedule: input.recrawlSchedule ?? "never",
          original_object_path: input.originalObjectPath ?? null,
        })
        .select()
        .single());
      // No implicit link (PRD #726 contract): Collections have no owning
      // assistant, so callers (the ops layer) link Assistants explicitly.
      return toSource(data as Record<string, unknown>);
    },

    async updateSource(id, patch) {
      const row = {
        updated_at: new Date().toISOString(),
        ...patchRow(patch, [
          "name", "status", "error", "config", "recrawlSchedule", "lastCrawledAt",
          "originalObjectPath",
        ]),
      };
      must(await client.from("sources").update(row).eq("id", id));
    },

    async getSource(id) {
      const data = must(await client
        .from("sources")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      return data ? toSource(data as Record<string, unknown>) : null;
    },

    async createApplicationOAuthNonce(input) {
      must(await client.from("application_oauth_nonces").insert({
        nonce: input.nonce,
        organization_id: input.organizationId,
        member_id: input.memberId,
        expires_at: input.expiresAt,
      }));
    },

    async consumeApplicationOAuthNonce(input) {
      const data = must(await client.rpc("consume_application_oauth_nonce", {
        p_nonce: input.nonce,
        p_organization_id: input.organizationId,
        p_member_id: input.memberId,
        p_consumed_at: input.consumedAt,
      }));
      return data === true;
    },

    async listApplicationConnections(organizationId) {
      const data = must(await client
        .from("application_connections_safe")
        .select("*")
        .eq("organization_id", organizationId)
        .order("created_at", { ascending: true }));
      return (data as Array<Record<string, unknown>>).map(
        toApplicationConnection
      );
    },

    async listSlackWorkspaceConnections(teamId) {
      // This lookup is used only by the signed Slack event runtime with its
      // service-role DB. The safe view has an explicit `is_org_member(...)`
      // predicate in addition to base-table RLS; service-role requests have no
      // auth.uid(), so the view correctly returns no rows for them. Query the
      // base table while still selecting no credential ciphertext.
      const data = must(await client
        .from("application_connections")
        .select(
          "id, organization_id, provider, name, status, scopes, provider_account_id, metadata, error, last_connected_at, created_at, updated_at, owner_type, owner_member_id",
        )
        .eq("provider", "slack")
        .eq("provider_account_id", teamId));
      return (data ?? []).map((row: Record<string, unknown>) => toApplicationConnection(row));
    },

    async getSafeApplicationConnection(id) {
      const data = must(await client
        .from("application_connections_safe")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      return data ? toApplicationConnection(data as Record<string, unknown>) : null;
    },

    async getApplicationConnection(id) {
      const data = must(await client
        .from("application_connections")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      return data
        ? toApplicationConnection(data as Record<string, unknown>)
        : null;
    },

    async createApplicationConnection(input) {
      const now = new Date().toISOString();
      const owner = resolveApplicationConnectionOwner(
        input.provider,
        input.ownerMemberId
      );
      const legacyRow = {
        id: shortId(),
        organization_id: input.organizationId,
        provider: input.provider,
        name: input.name,
        status: "connected",
        sealed_credentials: input.sealedCredentials,
        scopes: input.scopes ?? [],
        provider_account_id: input.providerAccountId ?? null,
        metadata: input.metadata ?? {},
        error: "",
        last_connected_at: now,
      };
      let result = await client
        .from("application_connections")
        .insert({
          ...legacyRow,
          owner_type: owner.ownerType,
          owner_member_id: owner.ownerMemberId,
        })
        .select()
        .single();
      if (result.error && isSchemaLagError(result.error)) {
        if (owner.ownerType === "member") {
          throw new Error(
            "Personal Application Connections are temporarily unavailable while the database updates"
          );
        }
        result = await client
          .from("application_connections")
          .insert(legacyRow)
          .select()
          .single();
      }
      if (result.error) throw result.error;
      return toApplicationConnection(result.data as Record<string, unknown>);
    },

    async updateApplicationConnection(id, patch) {
      const row = {
        updated_at: new Date().toISOString(),
        ...patchRow(patch, [
          "ownerType", "ownerMemberId", "name", "status", "sealedCredentials", "scopes",
          "providerAccountId", "metadata", "error", "lastConnectedAt",
        ]),
      };
      must(await client
        .from("application_connections")
        .update(row)
        .eq("id", id));
    },

    async deleteApplicationConnection(id) {
      must(await client
        .from("application_connections")
        .delete()
        .eq("id", id));
    },

    async listApplicationImports(organizationId) {
      const data = must(await client
        .from("application_imports")
        .select("*, application_import_assistants(assistant_id)")
        .eq("organization_id", organizationId)
        .order("created_at", { ascending: true }));
      return (data as Array<Record<string, unknown>>).map(toApplicationImport);
    },

    async getApplicationImport(id) {
      const data = must(await client
        .from("application_imports")
        .select("*, application_import_assistants(assistant_id)")
        .eq("id", id)
        .maybeSingle());
      return data ? toApplicationImport(data as Record<string, unknown>) : null;
    },

    async acquireApplicationImportSync(id, organizationId) {
      const data = must(await client.rpc("acquire_application_import_sync", {
        p_id: id,
        p_organization_id: organizationId,
      }));
      const acquired = Array.isArray(data) ? data[0] : data;
      return acquired
        ? toApplicationImport(acquired as Record<string, unknown>)
        : null;
    },

    async createApplicationImport(input) {
      const assistantIds = [...new Set(input.assistantIds ?? [])];
      const data = must(await client.rpc(
        "create_application_import_with_assistants",
        {
          p_id: shortId(),
          p_organization_id: input.organizationId,
          p_connection_id: input.connectionId,
          p_collection_id: input.collectionId,
          p_name: input.name,
          p_config: input.config ?? {},
          p_cadence: input.cadence ?? "manual",
          p_enabled: input.enabled ?? true,
          p_assistant_ids: assistantIds,
        }
      ));
      const created = Array.isArray(data) ? data[0] : data;
      return toApplicationImport({
        ...(created as Record<string, unknown>),
        application_import_assistants: assistantIds.map((assistant_id) => ({
          assistant_id,
        })),
      });
    },

    async updateApplicationImport(id, patch) {
      const body: Record<string, unknown> = {};
      for (const key of [
        "name", "config", "cadence", "enabled", "status", "checkpoint",
        "error", "lastSyncedAt", "nextSyncAt", "resetSources",
      ] as const) {
        if (patch[key] !== undefined) body[key] = patch[key] ?? "";
      }
      must(await client.rpc(
        "update_application_import_with_assistants",
        {
          p_id: id,
          p_patch: body,
          p_assistant_ids:
            patch.assistantIds === undefined
              ? null
              : [...new Set(patch.assistantIds)],
        }
      ));
    },

    async deleteApplicationImport(id) {
      must(await client
        .from("application_imports")
        .delete()
        .eq("id", id));
    },

    async listDueApplicationImports(now, limit) {
      // Keep the PostgREST predicates flat. Nested `or(and(...), ...)` is not
      // portable across the hosted API and the local contract shim. A manual
      // continuation is due while it is `syncing`; scheduled Imports use the
      // ordinary cadence/time predicate. Merge and bound both result sets.
      const syncingQuery = client
        .from("application_imports")
        .select("*, application_import_assistants(assistant_id)")
        .eq("enabled", true)
        .eq("status", "syncing")
        .order("next_sync_at", { ascending: true, nullsFirst: true })
        .limit(limit);
      const scheduledQuery = client
        .from("application_imports")
        .select("*, application_import_assistants(assistant_id)")
        .eq("enabled", true)
        .eq("cadence", "daily")
        .or(`next_sync_at.is.null,next_sync_at.lte.${now}`)
        .order("next_sync_at", { ascending: true, nullsFirst: true })
        .limit(limit);
      const [syncing, scheduled] = await Promise.all([
        syncingQuery,
        scheduledQuery,
      ]);
      if (syncing.error) throw syncing.error;
      if (scheduled.error) throw scheduled.error;
      const rows = new Map<string, Record<string, unknown>>();
      for (const row of [
        ...((syncing.data ?? []) as Array<Record<string, unknown>>),
        ...((scheduled.data ?? []) as Array<Record<string, unknown>>),
      ]) {
        rows.set(String(row.id), row);
      }
      return [...rows.values()]
        .sort((left, right) =>
          String(left.next_sync_at ?? "").localeCompare(
            String(right.next_sync_at ?? "")
          )
        )
        .slice(0, limit)
        .map(toApplicationImport);
    },

    async listApplicationSources(importId) {
      // Every mapping, in windows: PostgREST caps an unranged read at its
      // max-rows (1000 by default), and an Import can map more items than
      // that. A capped read made the drill-down's total disagree with the
      // SQL-counted "N Documents", and undercounted the sync's byte
      // accounting. `id` breaks created_at ties so no row straddles two windows.
      const windowSize = 1000;
      const rows: Array<Record<string, unknown>> = [];
      for (let from = 0; ; from += windowSize) {
        const { data, error } = await client
          .from("application_sources")
          .select("*")
          .eq("import_id", importId)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + windowSize - 1);
        if (error) throw error;
        const window = (data ?? []) as Array<Record<string, unknown>>;
        rows.push(...window);
        if (window.length < windowSize) break;
      }
      return rows.map(toApplicationSource);
    },

    async upsertApplicationSource(input) {
      // Keep the mapping's own identity stable across incremental refreshes.
      // Supabase includes every supplied column in ON CONFLICT's UPDATE set,
      // so generating an id unconditionally would silently replace it.
      const existing = must(await client
        .from("application_sources")
        .select("id")
        .eq("import_id", input.importId)
        .eq("remote_id", input.remoteId)
        .maybeSingle());
      const data = must(await client
        .from("application_sources")
        .upsert(
          {
            id:
              (existing as { id?: string } | null)?.id ?? shortId(),
            import_id: input.importId,
            source_id: input.sourceId,
            remote_id: input.remoteId,
            canonical_url: input.canonicalUrl ?? null,
            revision: input.revision ?? null,
            content_hash: input.contentHash,
            content_bytes: input.contentBytes ?? 0,
            remote_mime_type: input.remoteMimeType ?? null,
            remote_updated_at: input.remoteUpdatedAt ?? null,
            last_seen_at: input.lastSeenAt,
            removed_at: null,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "import_id,remote_id", ignoreDuplicates: false }
        )
        .select()
        .single());
      return toApplicationSource(data as Record<string, unknown>);
    },

    async reserveApplicationKnowledgeBytes(input) {
      const data = must(await client.rpc(
        "reserve_application_knowledge_bytes",
        {
          p_import_id: input.importId,
          p_organization_id: input.organizationId,
          p_projected_bytes: input.projectedBytes,
          p_limit_bytes: input.limitBytes,
        }
      ));
      return data === true;
    },

    async syncApplicationSourceAssistantScope(importId, sourceId) {
      must(await client.rpc("sync_application_source_assistant_scope", {
        p_import_id: importId,
        p_source_id: sourceId,
      }));
    },

    async markApplicationSourceRemoved(importId, remoteId, removedAt) {
      must(await client
        .from("application_sources")
        .update({ removed_at: removedAt, updated_at: new Date().toISOString() })
        .eq("import_id", importId)
        .eq("remote_id", remoteId));
    },

    async recordApplicationSyncRun(importId, input) {
      const data = must(await client
        .from("application_sync_runs")
        .insert({
          id: shortId(),
          import_id: importId,
          status: input.status,
          discovered: input.discovered,
          upserted: input.upserted,
          unchanged: input.unchanged,
          deleted: input.deleted,
          skipped: input.skipped,
          failed: input.failed,
          enqueued: input.enqueued,
          provider_calls: input.providerCalls,
          bytes: input.bytes,
          duration_ms: input.durationMs,
          skipped_reasons: input.skippedReasons,
          error: input.error,
          started_at: input.startedAt,
          completed_at: input.completedAt,
        })
        .select()
        .single());
      return toApplicationSyncRun(data as Record<string, unknown>);
    },

    async listApplicationOperationalState(organizationId) {
      const data = must(await client.rpc("list_application_operational_state", {
        p_organization_id: organizationId,
      }));
      return (data as Array<Record<string, unknown>>).map((row) => ({
        importId: row.import_id as string,
        sourceCount: Number(row.source_count ?? 0),
        lastRun: row.last_run
          ? toApplicationSyncRun(row.last_run as Record<string, unknown>)
          : null,
      }));
    },

    async getApplicationHealthSummary(organizationId) {
      const data = must(await client.rpc("get_application_health_summary", {
        p_organization_id: organizationId,
      }));
      const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown> | null;
      return {
        connected: Number(row?.connected ?? 0),
        pending: Number(row?.pending ?? 0),
        attention: Number(row?.attention ?? 0),
        syncing: Number(row?.syncing ?? 0),
        ready: Number(row?.ready ?? 0),
      };
    },

    async createBackgroundJob(input) {
      const now = new Date().toISOString();
      let organizationId = input.organizationId;
      if (!organizationId && input.sourceId) {
        const source = await this.getSource(input.sourceId);
        const collection = source
          ? await this.getCollection(source.collectionId)
          : null;
        organizationId = collection?.organizationId;
      }
      if (!organizationId && typeof input.payload.organizationId === "string") {
        organizationId = input.payload.organizationId;
      }
      const baseRow = {
          id: input.id ?? shortId(),
          kind: input.kind,
          source_id: input.sourceId ?? null,
          status: "queued",
          payload: input.payload,
          max_attempts: input.maxAttempts ?? 3,
          next_run_at: input.nextRunAt ?? now,
        };
      let { data, error } = await client
        .from("background_jobs")
        .insert({ ...baseRow, organization_id: organizationId ?? null })
        .select()
        .single();
      if (error && isSchemaLagError(error)) {
        ({ data, error } = await client
          .from("background_jobs")
          .insert(baseRow)
          .select()
          .single());
      }
      if (error && input.id && error.code === "23505") {
        const existing = must(await client
          .from("background_jobs")
          .select("*")
          .eq("id", input.id)
          .single());
        return toBackgroundJob(existing as Record<string, unknown>);
      }
      if (error) throw error;
      return toBackgroundJob(data as Record<string, unknown>);
    },

    async createApplicationSyncJobIfAbsent(input) {
      const data = must(await client.rpc("create_application_sync_job_if_absent", {
        p_id: shortId(),
        p_import_id: input.importId,
        p_organization_id: input.organizationId,
        p_next_run_at: input.nextRunAt,
        p_max_concurrent: input.maxConcurrent ?? 3,
      }));
      return data === true;
    },

    async cancelApplicationSyncJobs(importId, reason) {
      must(await client.rpc("cancel_application_sync_jobs", {
        p_import_id: importId,
        p_reason: reason,
      }));
    },

    async stageSourceIngestJob(input) {
      const { data, error } = await client.rpc("stage_source_ingest_job", {
        p_job_id: shortId(),
        p_source_id: input.sourceId,
        p_assistant_id: input.assistantId,
        p_collection_id: input.collectionId,
        p_raw_text: input.rawText,
        p_now: new Date().toISOString(),
      });
      if (error) {
        if (!isSchemaLagError(error)) throw error;
        await this.createBackgroundJob({
          kind: "ingest_source",
          sourceId: input.sourceId,
          payload: { kind: "ingest_source", ...input, schemaLagFallback: true },
        });
        return 0;
      }
      return Number(data);
    },

    async upgradeLegacySourceIngestJob(input) {
      const { data, error } = await client.rpc("upgrade_legacy_source_ingest_job", {
        p_job_id: input.jobId,
        p_lease_token: input.leaseToken,
        p_assistant_id: input.assistantId,
        p_collection_id: input.collectionId,
        p_source_id: input.sourceId,
        p_raw_text: input.rawText,
        p_now: input.now,
      });
      if (error) {
        if (isSchemaLagError(error)) return "schema_lag";
        throw error;
      }
      return data === null ? null : Number(data);
    },

    async getSourceIngestPayload(sourceId, version) {
      let query = client
        .from("source_ingest_payloads")
        .select("version, raw_text, draft_manifest")
        .eq("source_id", sourceId);
      if (version !== undefined) query = query.eq("version", version);
      const data = must(await query
        .order("version", { ascending: false })
        .limit(1)
        .maybeSingle());
      return data
        ? {
            version: Number(data.version),
            rawText: data.raw_text as string,
            drafts: (data.draft_manifest as Array<{
              path: string;
              frontmatter: ConceptFrontmatter;
              body: string;
            }> | null) ?? null,
          }
        : null;
    },

    async initializeSourceIngestAttempt(input) {
      const data = must(await client.rpc("initialize_source_ingest_attempt", {
        p_job_id: input.jobId,
        p_lease_token: input.leaseToken,
        p_source_id: input.sourceId,
        p_version: input.version,
        p_draft_manifest: input.drafts,
      }));
      const row = (Array.isArray(data) ? data[0] : data) as
        | Record<string, unknown>
        | undefined;
      if (!row) return null;
      return {
        drafts: row.draft_manifest as Array<{
          path: string;
          frontmatter: ConceptFrontmatter;
          body: string;
        }>,
        generationId: row.generation_id as string,
        expectedActiveGenerationId: row.expected_active_generation_id as string,
        cursor: Number(row.ingest_cursor),
      };
    },

    async checkpointSourceIngestCursor(input) {
      const data = must(await client.rpc("checkpoint_source_ingest_cursor", {
        p_job_id: input.jobId,
        p_lease_token: input.leaseToken,
        p_source_id: input.sourceId,
        p_version: input.version,
        p_generation_id: input.generationId,
        p_cursor: input.cursor,
      }));
      return data === true;
    },

    async commitSourceIngestGeneration(input) {
      const data = must(await client.rpc("commit_source_ingest_generation", {
        p_job_id: input.jobId,
        p_lease_token: input.leaseToken,
        p_source_id: input.sourceId,
        p_version: input.version,
        p_expected_active_generation_id: input.expectedActiveGenerationId,
        p_generation_id: input.generationId,
      }));
      return data === true;
    },

    async listBackgroundJobsForSource(sourceId, kind) {
      let query = client
        .from("background_jobs")
        .select("*")
        .eq("source_id", sourceId)
        .order("created_at", { ascending: false });
      if (kind) query = query.eq("kind", kind);
      const data = must(await query);
      return (data as Array<Record<string, unknown>>).map(toBackgroundJob);
    },

    async claimBackgroundJobs(input) {
      const { data, error } = await client.rpc("claim_background_jobs", {
        p_kind: input.kind,
        p_worker_id: input.workerId,
        p_now: input.now,
        p_stale_before: input.staleBefore,
        p_limit: input.limit,
      });
      if (error) {
        if (isSchemaLagError(error)) return [];
        throw error;
      }
      return ((data ?? []) as Array<Record<string, unknown>>).map(toBackgroundJob);
    },

    async claimTerminalBackgroundJobs(input) {
      const { data, error } = await client.rpc("claim_terminal_background_jobs", {
        p_kind: input.kind,
        p_worker_id: input.workerId,
        p_now: input.now,
        p_stale_before: input.staleBefore,
        p_limit: input.limit,
      });
      // During a worker-before-database rollout the legacy claim path safely
      // reclaims these jobs and runs them again, so absence is a safe fallback.
      if (error) {
        if (isSchemaLagError(error)) return [];
        throw error;
      }
      return ((data ?? []) as Array<Record<string, unknown>>).map(toBackgroundJob);
    },

    async checkpointBackgroundJob(input) {
      const data = must(await client.from("background_jobs")
        .update({ payload: input.payload }).eq("id", input.id)
        .eq("status", "running").eq("lease_token", input.leaseToken).select("id"));
      return (data?.length ?? 0) === 1;
    },

    async settleBackgroundJob(input) {
      const settle = async (status: string) =>
        must(await client.rpc("settle_background_job", {
          p_id: input.id,
          p_lease_token: input.leaseToken,
          p_now: input.now,
          p_status: status,
          p_error: "error" in input.outcome ? input.outcome.error : "",
          p_next_run_at: "nextRunAt" in input.outcome ? input.outcome.nextRunAt : null,
        })) === true;
      if (await settle(input.outcome.status)) return true;
      // A database one migration behind ignores "postponed": queue it plainly.
      // A lease lost to another worker is refused both times.
      return input.outcome.status === "postponed" && settle("queued");
    },

    async settleApplicationSyncJobSuccess(input) {
      const data = must(await client.rpc(
        "settle_application_sync_job_success",
        {
          p_id: input.id,
          p_lease_token: input.leaseToken,
          p_import_id: input.importId,
          p_organization_id: input.organizationId,
          p_successor_id: shortId(),
          p_now: input.now,
          p_max_concurrent: input.maxConcurrent,
        }
      ));
      return data === true;
    },

    async renewBackgroundJobLease(input) {
      const data = must(await client.rpc("renew_background_job_lease", {
        p_id: input.id,
        p_lease_token: input.leaseToken,
        p_now: input.now,
      }));
      return data === true;
    },

    async claimApiIdempotency(input) {
      let { data, error } = await client.rpc("claim_api_idempotency", {
        p_scope: input.scope,
        p_key: input.key,
        p_request_hash: input.requestHash,
        p_now: input.now,
        p_stale_before: input.staleBefore,
        p_expires_at: input.expiresAt,
      });
      if (error && isSchemaLagError(error)) {
        ({ data, error } = await client.rpc("claim_api_idempotency", {
          p_scope: input.scope,
          p_key: input.key,
          p_request_hash: input.requestHash,
          p_now: input.now,
          p_expires_at: input.expiresAt,
        }));
      }
      if (error) throw error;
      const row = (Array.isArray(data) ? data[0] : data) as Record<string, unknown>;
      const status = row.claim_status as "claimed" | "running" | "conflict" | "completed";
      if (status === "claimed") {
        return { status, leaseToken: row.claim_lease_token as string };
      }
      if (status === "completed") {
        return {
          status,
          responseStatus: Number(row.claim_response_status),
          responseBody: row.claim_response_body as string,
          contentType: (row.claim_content_type as string) || "application/json",
        };
      }
      return { status };
    },

    async completeApiIdempotency(input) {
      const data = must(await client.rpc("complete_api_idempotency", {
        p_scope: input.scope,
        p_key: input.key,
        p_lease_token: input.leaseToken,
        p_response_status: input.responseStatus,
        p_response_body: input.responseBody,
        p_content_type: input.contentType,
        p_now: input.now,
      }));
      return data === true;
    },

    async getWorkQueueHealth(now) {
      const { data, error } = await client.rpc("get_work_queue_health", {
        p_now: now,
      });
      if (error) {
        if (isSchemaLagError(error)) {
          return {
            backgroundJobs: {},
            turnEffects: { due: 0, oldestDueAt: null },
            organizations: {},
          };
        }
        throw error;
      }
      const health = (data ?? {}) as {
        backgroundJobs?: Record<string, { due: number; oldestDueAt: string | null }>;
        turnEffects?: { due: number; oldestDueAt: string | null };
        organizations?: Record<string, unknown>;
      };
      return {
        backgroundJobs: health.backgroundJobs ?? {},
        turnEffects: health.turnEffects ?? { due: 0, oldestDueAt: null },
        organizations: health.organizations ?? {},
      };
    },

    async sweepRuntimeLedgers(now, limit) {
      const { data, error } = await client.rpc("sweep_runtime_ledgers", {
        p_now: now,
        p_limit: limit,
      });
      if (error) {
        if (isSchemaLagError(error)) {
          return {
            backgroundJobs: 0,
            conversationTurns: 0,
            turnEffects: 0,
            apiIdempotencyKeys: 0,
            sourceGenerations: 0,
            httpFlowRuns: 0,
          };
        }
        throw error;
      }
      const report = (data ?? {}) as Record<string, unknown>;
      return {
        backgroundJobs: Number(report.backgroundJobs ?? 0),
        conversationTurns: Number(report.conversationTurns ?? 0),
        turnEffects: Number(report.turnEffects ?? 0),
        apiIdempotencyKeys: Number(report.apiIdempotencyKeys ?? 0),
        sourceGenerations: Number(report.sourceGenerations ?? 0),
        // Absent until the migration that adds this branch lands, which is why
        // every field here reads through a default rather than destructuring.
        httpFlowRuns: Number(report.httpFlowRuns ?? 0),
      };
    },

    async queueDueExportSchedules(now, limit) {
      const result = await client.rpc("queue_due_export_schedules", { p_now: now, p_limit: limit });
      if (result.error && isSchemaLagError(result.error)) return 0;
      return Number(must(result));
    },

    async createExportJob(organizationId, input) {
      const data = must(await client
        .from("export_jobs")
        .insert({
          id: shortId(),
          organization_id: organizationId,
          kind: input.kind,
          status: "queued",
          format: input.format,
          params: input.params,
        })
        .select()
        .single());
      return toExportJob(data as Record<string, unknown>);
    },

    async listExportJobs(organizationId) {
      const data = must(await client
        .from("export_jobs")
        .select("*")
        .eq("organization_id", organizationId)
        .order("created_at", { ascending: false }));
      return (data as Array<Record<string, unknown>>).map(toExportJob);
    },

    async getExportJob(id) {
      const data = must(await client
        .from("export_jobs")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      return data ? toExportJob(data as Record<string, unknown>) : null;
    },

    async claimDueExportJobs(input) {
      const data = must(await client.rpc("claim_due_export_jobs", {
        p_worker_id: input.workerId,
        p_now: input.now,
        p_stale_before: input.staleBefore,
        p_limit: input.limit,
      }));
      return ((data ?? []) as Array<Record<string, unknown>>).map(toExportJob);
    },

    async updateExportJob(id, patch) {
      const row = {
        updated_at: new Date().toISOString(),
        ...patchRow(patch, ["status", "error", "storagePath", "lockedAt", "lockedBy"]),
      };
      must(await client
        .from("export_jobs")
        .update(row)
        .eq("id", id));
    },

    async requeueExportJob(id) {
      must(await client
        .from("export_jobs")
        .update({
          status: "queued",
          attempts: 0,
          error: "",
          storage_path: null,
          locked_at: null,
          locked_by: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", id));
    },

    async claimProcessingCrawlSources(input) {
      const data = must(await client.rpc("claim_processing_crawl_sources", {
        p_worker_id: input.workerId,
        p_now: input.now,
        p_stale_before: input.staleBefore,
        p_limit: input.limit,
      }));
      return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
        sourceId: row.source_id as string,
        collectionId: row.collection_id as string,
        assistantId: row.assistant_id as string,
      }));
    },

    async claimDueRecrawlSources(input) {
      const data = must(await client.rpc("claim_due_recrawl_sources", {
        p_now: input.now,
        p_limit: input.limit,
      }));
      return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
        sourceId: row.source_id as string,
        collectionId: row.collection_id as string,
        assistantId: row.assistant_id as string,
      }));
    },

    async claimProcessingCrawlSource(input) {
      const data = must(await client
        .from("sources")
        .update({
          crawl_finalize_locked_at: input.now,
          crawl_finalize_locked_by: input.workerId,
          crawl_finalize_attempted_at: input.now,
        })
        .eq("id", input.sourceId)
        .eq("status", "processing")
        .or(
          `crawl_finalize_locked_at.is.null,crawl_finalize_locked_at.lte.${input.staleBefore}`
        )
        .select("id")
        .maybeSingle());
      return Boolean(data);
    },

    async renewProcessingCrawlSourceClaim({ sourceId, workerId, now }) {
      const data = must(await client
        .from("sources")
        .update({ crawl_finalize_locked_at: now })
        .eq("id", sourceId)
        .eq("status", "processing")
        .eq("crawl_finalize_locked_by", workerId)
        .select("id")
        .maybeSingle());
      return Boolean(data);
    },

    async releaseProcessingCrawlSourceClaim({ sourceId, workerId }) {
      must(await client
        .from("sources")
        .update({
          crawl_finalize_locked_at: null,
          crawl_finalize_locked_by: null,
        })
        .eq("id", sourceId)
        .eq("crawl_finalize_locked_by", workerId));
    },

    async deleteSource(id) {
      must(await client.from("sources").delete().eq("id", id));
    },

    async deleteSourceKnowledgeGeneration(sourceId, generationId) {
      const { data, error } = await client
        .from("concepts")
        .delete()
        .eq("source_id", sourceId)
        .eq("generation_id", generationId)
        .eq("is_active", false)
        .select("id");
      if (error) {
        if (isSchemaLagError(error)) return [];
        throw error;
      }
      return (data ?? []).map((row) => row.id as string);
    },

    async commitSourceKnowledgeGeneration(input) {
      const { data, error } = await client.rpc(
        "commit_source_knowledge_generation",
        {
          p_source_id: input.sourceId,
          p_expected_active_generation_id: input.expectedActiveGenerationId,
          p_generation_id: input.generationId,
        }
      );
      if (error) {
        if (isSchemaLagError(error)) return true;
        throw error;
      }
      return data === true;
    },

    async listConcepts(collectionId) {
      let result = await client
        .from("concepts")
        .select("*")
        .eq("collection_id", collectionId)
        .eq("is_active", true)
        .order("path", { ascending: true });
      if (result.error && isSchemaLagError(result.error)) {
        result = await client
          .from("concepts")
          .select("*")
          .eq("collection_id", collectionId)
          .order("path", { ascending: true });
      }
      const { data, error } = result;
      if (error) throw error;
      return (data as Array<Record<string, unknown>>).map(toConcept);
    },

    async listEnrichedSources(limit, after) {
      // One Source has many rewritten Concepts, so a page of Concepts can name
      // far fewer Sources than `limit`: walk pages until enough are found.
      const found = new Map<string, string>();
      const pageSize = 500;
      for (let offset = 0; found.size < limit; offset += pageSize) {
        let query = client
          .from("concepts")
          .select("source_id, collection_id")
          .like("frontmatter->generated->>by", "okf-enricher/%")
          .eq("is_active", true);
        if (after) query = query.gt("source_id", after);
        const data = must(await query
          .order("source_id", { ascending: true })
          .range(offset, offset + pageSize - 1));
        const rows = data as Array<{ source_id: string | null; collection_id: string }>;
        for (const row of rows) {
          if (found.size >= limit) break;
          if (row.source_id) found.set(row.source_id, row.collection_id);
        }
        if (rows.length < pageSize) break;
      }
      return [...found].map(([sourceId, collectionId]) => ({ sourceId, collectionId }));
    },

    async listAssistantFaqOptions(assistantId) {
      // Page the compact links too: a large Library must not silently hide
      // FAQs after PostgREST's row cap. Batch ids to keep request URLs bounded.
      const options: { id: string; question: string }[] = [];
      const pageSize = 200;
      for (let offset = 0; ; offset += pageSize) {
        const links = await client.from("assistant_sources")
          .select("source_id")
          .eq("assistant_id", assistantId)
          .order("source_id", { ascending: true })
          .range(offset, offset + pageSize - 1);
        if (links.error) throw links.error;
        const sourceIds = (links.data ?? []).map((row) => row.source_id);
        if (sourceIds.length === 0) break;
        for (let from = 0; ; from += pageSize) {
          const read = (activeOnly: boolean) => {
            let query = client.from("concepts")
              .select("id, frontmatter")
              .in("source_id", sourceIds)
              .eq("excluded", false)
              .eq("frontmatter->>type", "FAQ")
              .order("id", { ascending: true })
              .range(from, from + pageSize - 1);
            if (activeOnly) query = query.eq("is_active", true);
            return query;
          };
          let result = await read(true);
          if (result.error && isSchemaLagError(result.error)) result = await read(false);
          if (result.error) throw result.error;
          for (const row of result.data ?? []) {
            const frontmatter: unknown = row.frontmatter;
            if (typeof frontmatter !== "object" || frontmatter === null || !("title" in frontmatter)) continue;
            const question = frontmatter.title;
            if (typeof question === "string" && question.trim()) {
              options.push({ id: row.id, question });
            }
          }
          if ((result.data?.length ?? 0) < pageSize) break;
        }
        if (sourceIds.length < pageSize) break;
      }
      return options.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    },

    async getConcept(id) {
      let result = await client
        .from("concepts")
        .select("*")
        .eq("id", id)
        .eq("is_active", true)
        .maybeSingle();
      if (result.error && isSchemaLagError(result.error)) {
        result = await client.from("concepts").select("*").eq("id", id).maybeSingle();
      }
      const { data, error } = result;
      if (error) throw error;
      if (!data) return null;
      return toConcept(data as Record<string, unknown>);
    },

    async listNullEmbeddingConceptIds(assistantId) {
      // Post-contract (#733): the assistant's corpus is its linked Sources.
      const sourceIds = await linkedSourceIds(client, assistantId);
      if (sourceIds.length === 0) return [];
      const activeResult = await client
        .from("concept_chunks")
        .select("concept_id, concepts!inner(is_active)")
        .eq("concepts.is_active", true)
        .in("source_id", sourceIds)
        .is("embedding", null);
      let data: unknown = activeResult.data;
      let error = activeResult.error;
      if (error && isSchemaLagError(error)) {
        const legacyResult = await client
          .from("concept_chunks")
          .select("concept_id")
          .in("source_id", sourceIds)
          .is("embedding", null);
        data = legacyResult.data;
        error = legacyResult.error;
      }
      if (error) throw error;
      return [
        ...new Set(
          (data as Array<{ concept_id: string }>).map((r) => r.concept_id)
        ),
      ];
    },

    async findFaqConcept(assistantId, question) {
      const normalized = question.trim().toLowerCase();
      if (!normalized) return null;
      // Post-contract reach: a FAQ answers for the Assistants its Source is
      // linked to. Exact-match filtering happens in JS to keep ilike wildcard
      // characters in the question from widening the match.
      const sourceIds = await linkedSourceIds(client, assistantId);
      if (sourceIds.length === 0) return null;
      let result = await client
        .from("concepts")
        .select("*, knowledge_collections!inner(name)")
        .in("source_id", sourceIds)
        .eq("excluded", false)
        .eq("is_active", true)
        .eq("frontmatter->>type", "FAQ");
      if (result.error && isSchemaLagError(result.error)) {
        result = await client
          .from("concepts")
          .select("*, knowledge_collections!inner(name)")
          .in("source_id", sourceIds)
          .eq("excluded", false)
          .eq("frontmatter->>type", "FAQ");
      }
      const { data, error } = result;
      if (error) throw error;
      const row = (data as Array<Record<string, unknown>>).find(
        (r) =>
          String(
            ((r.frontmatter ?? {}) as ConceptFrontmatter).title ?? ""
          )
            .trim()
            .toLowerCase() === normalized
      );
      if (!row) return null;
      const collection = row.knowledge_collections as { name?: string };
      return {
        concept: toConcept(row),
        collectionName: collection?.name ?? "",
      };
    },

    async createConcept(input) {
      if (input.generationId && input.sourceId) {
        const { data, error } = await client.rpc("stage_source_concept", {
          p_id: shortId(),
          p_collection_id: input.collectionId,
          p_source_id: input.sourceId,
          p_generation_id: input.generationId,
          p_path: input.path,
          p_frontmatter: input.frontmatter,
          p_body: input.body,
        });
        if (error) {
          if (!isSchemaLagError(error)) throw error;
          const legacy = {
            id: shortId(),
            collection_id: input.collectionId,
            source_id: input.sourceId,
            path: input.path,
            frontmatter: input.frontmatter,
            body: input.body,
          };
          const inserted = await client.from("concepts").insert(legacy).select().single();
          if (inserted.error) throw inserted.error;
          return toConcept(inserted.data as Record<string, unknown>);
        }
        const staged = (Array.isArray(data) ? data[0] : data) as {
          id: string;
          collection_id: string;
          source_id: string;
          generation_id?: string | null;
          path: string;
          frontmatter: ConceptFrontmatter;
          body: string;
          excluded?: boolean;
          recrawl_schedule?: Concept["recrawlSchedule"];
          created_at: string;
        };
        return toConcept(staged as Record<string, unknown>);
      }
      const row = {
        id: shortId(),
        collection_id: input.collectionId,
        source_id: input.sourceId,
        generation_id: null,
        is_active: true,
        path: input.path,
        frontmatter: input.frontmatter,
        body: input.body,
      };
      let result = await client
        .from("concepts")
        .insert(row)
        .select()
        .single();
      if (result.error && isSchemaLagError(result.error)) {
        const { generation_id: _generationId, is_active: _isActive, ...legacyRow } = row;
        result = await client.from("concepts").insert(legacyRow).select().single();
      }
      const { data, error } = result;
      if (error) throw error;
      return toConcept(data as Record<string, unknown>);
    },

    async updateConcept(id, patch, edit) {
      if (edit) {
        const result = await client.rpc("edit_document", { p_document_id: id, p_frontmatter: patch.frontmatter ?? null, p_body: patch.body ?? null, p_actor: edit.actor, p_force_version: edit.forceVersion ?? false });
        if (!result.error) return toConcept(result.data as Record<string,unknown>);
        if (edit.forceVersion || !isSchemaLagError(result.error)) throw result.error;
      }
      const row = patchRow(patch, ["frontmatter", "body"]);
      const data = must(await client
        .from("concepts")
        .update(row)
        .eq("id", id)
        .select()
        .single());
      return toConcept(data as Record<string, unknown>);
    },

    async deleteConcept(id) {
      must(await client.from("concepts").delete().eq("id", id));
    },

    async deleteChunksByConcept(conceptId) {
      must(await client
        .from("concept_chunks")
        .delete()
        .eq("concept_id", conceptId));
    },

    async setConceptExcluded(id, excluded) {
      must(await client
        .from("concepts")
        .update({ excluded })
        .eq("id", id));
    },

    async saveChunks(chunks) {
      if (chunks.length === 0) return;
      // Position within its own Document (#929): the caller's, or failing
      // that call order per concept, which is only right when one call
      // carries the whole body. The ingest write path states it.
      const seen = new Map<string, number>();
      const rows = chunks.map((chunk) => {
        const position = chunk.position ?? seen.get(chunk.conceptId) ?? 0;
        seen.set(chunk.conceptId, position + 1);
        return {
          id: shortId(),
          concept_id: chunk.conceptId,
          collection_id: chunk.collectionId,
          source_id: chunk.sourceId ?? null,
          content: chunk.content,
          embedding: chunk.embedding,
          embedding_space: chunk.embeddingSpace ?? null,
          position,
        };
      });
      // Against a schema without `embedding_space` (20260830234500 not yet
      // applied) the insert is retried without the column: the row is then a
      // legacy null-space row, which the matchers treat as the current space,
      // exactly what every chunk was before the column existed.
      let withSpace = true;
      for (let offset = 0; offset < rows.length; offset += 100) {
        const batch = rows.slice(offset, offset + 100);
        let result = withSpace
          ? await client.from("concept_chunks").insert(batch)
          : { error: null };
        if (!withSpace || (result.error && isSchemaLagError(result.error))) {
          // One retry covers both young columns: a database missing either is
          // a database from before them, and a chunk without a recorded space
          // or position is exactly what every chunk used to be.
          withSpace = false;
          result = await client
            .from("concept_chunks")
            .insert(
              batch.map(
                ({ embedding_space: _space, position: _position, ...rest }) => rest
              )
            );
        }
        if (result.error) throw result.error;
      }
    },

    async searchChunks(assistantId, collectionId, query) {
      // Lexical search: also the safety net for vector search, since chunks
      // ingested while no embedding key was configured have NULL embeddings
      // and are invisible to match_chunks_linked. Post-contract (#733) the
      // scope is exactly the assistant's linked Sources.
      const linked = await linkedSourceIds(client, assistantId);
      if (linked.length === 0 && !query.embedding) return [];
      return searchChunkRows(client, query, {
        rpc: "match_chunks_linked",
        rpcArgs: { p_assistant_id: assistantId, p_collection_id: collectionId },
        lexicalScope: linked.length === 0
          ? null
          : (builder) => {
              const scoped = builder.in("source_id", linked);
              return collectionId ? scoped.eq("collection_id", collectionId) : scoped;
            },
        hydrateFor: assistantId,
      });
    },

    async searchCollectionChunks(organizationId, collectionIds, query) {
      // Saying "no Collections" is not the same as saying "everything": a
      // pure-persona Teammate must not fall through to an org-wide search.
      if (collectionIds.length === 0) return [];

      // Tenancy first: the caller names Collections, the database decides which
      // of them are this Organization's. A stale scope (a Collection deleted or
      // moved) narrows the search instead of widening it.
      const ownRows = must(await client
        .from("knowledge_collections")
        .select("id")
        .eq("organization_id", organizationId)
        .in("id", collectionIds));
      const scoped = (ownRows as Array<{ id: string }>).map((row) => row.id);
      if (scoped.length === 0) return [];

      // No assistant, so no per-(assistant, source) Direct access grant: a
      // Teammate cites the file, it never hands out a signed original.
      return searchChunkRows(client, query, {
        rpc: query.faqOnly ? "match_chunks_faqs" : "match_chunks_collections",
        faqCollectionIds: query.faqOnly ? scoped : undefined,
        rpcArgs: { p_collection_ids: scoped },
        lexicalScope: (builder) => builder.in("collection_id", scoped),
        hydrateFor: null,
      });
    },

    async searchSourceChunks(organizationId, sourceIds, query) {
      // Same rule as the Collection half: "no Sources" is not "everything".
      if (sourceIds.length === 0) return [];

      // Tenancy first, and through the Collection: `sources` carries no
      // organization id of its own, so the join is what decides which of the
      // named Sources are this Organization's. A stale scope narrows the
      // search instead of widening it.
      const ownRows = must(await client
        .from("sources")
        .select("id, knowledge_collections!inner(organization_id)")
        .in("id", sourceIds)
        .eq("knowledge_collections.organization_id", organizationId));
      const scoped = (ownRows as Array<{ id: string }>).map((row) => row.id);
      if (scoped.length === 0) return [];

      return searchChunkRows(client, query, {
        rpc: "match_chunks_sources",
        rpcArgs: { p_source_ids: scoped },
        lexicalScope: (builder) => builder.in("source_id", scoped),
        hydrateFor: null,
      });
    },

    // --- Publications --------------------------------------------------------

    async createPublication(assistantId, config: PublicationConfig, createdBy = null) {
      // Read the latest version, insert the next. Two publishes at once pick
      // the same number and unique(assistant_id, version) refuses the second;
      // that one re-reads and takes the next number rather than failing with a
      // raw constraint error. Both publications land, in commit order.
      for (let attempt = 0; attempt < 3; attempt += 1) {
        const latest = must(await client
          .from("publications")
          .select("version")
          .eq("assistant_id", assistantId)
          .order("version", { ascending: false })
          .limit(1)
          .maybeSingle());
        const version = (latest?.version ?? 0) + 1;
        const inserted = await client
          .from("publications")
          .insert({ id: shortId(), assistant_id: assistantId, version, config, created_by: createdBy })
          .select()
          .single();
        if (inserted.error && (inserted.error as { code?: string }).code === "23505" && attempt < 2) {
          continue;
        }
        return toPublication(must(inserted) as Record<string, unknown>);
      }
      throw new Error("Could not allocate a publication version");
    },

    async deletePublications(assistantId) {
      must(await client
        .from("publications")
        .delete()
        .eq("assistant_id", assistantId));
    },

    async listPublications(assistantId) {
      const data = must(await client
        .from("publications")
        .select("*")
        .eq("assistant_id", assistantId)
        .order("version", { ascending: false }));
      return (data as Array<Record<string, unknown>>).map(toPublication);
    },

    async getLatestPublication(assistantId) {
      const data = must(await client
        .from("publications")
        .select("*")
        .eq("assistant_id", assistantId)
        .order("version", { ascending: false })
        .limit(1)
        .maybeSingle());
      if (!data) return null;
      return toPublication(data as Record<string, unknown>);
    },

    async getPublication(id) {
      const data = must(await client
        .from("publications")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      if (!data) return null;
      return toPublication(data as Record<string, unknown>);
    },

    // --- Conversations & messages ------------------------------------------

    async createConversation(input) {
      const id = input.id ?? shortId();
      const row = {
          id,
          assistant_id: input.assistantId ?? null,
          teammate_id: input.teammateId ?? null,
          subject_type: input.subjectType,
          subject_id: input.subjectId,
          collection_id: input.collectionId ?? null,
          title: input.title ?? "",
          metadata: input.metadata ?? {},
        };
      if (input.id) {
        must(await client
          .from("conversations")
          .upsert(row, { onConflict: "id", ignoreDuplicates: true }));
        const data = must(await client
          .from("conversations")
          .select("*")
          .eq("id", id)
          .single());
        return toConversation(data as ConversationRow);
      }
      const data = must(await client
        .from("conversations")
        .insert(row)
        .select()
        .single());
      return toConversation(data as ConversationRow);
    },

    async listConversations(assistantId, subjectType, subjectId) {
      // Unbounded before: a visitor's or member's full lifetime history was
      // fetched on every call. Callers only ever show a short recent list
      // (+ pinned, capped in the UI), so cap the round trip at the source.
      const data = must(await client
        .from("conversations")
        .select("*")
        .eq("assistant_id", assistantId)
        .eq("subject_type", subjectType)
        .eq("subject_id", subjectId)
        .order("updated_at", { ascending: false })
        .limit(50));
      return (data as ConversationRow[]).map(toConversation);
    },

    async listTeammateConversations(teammateId, subjectId) {
      const data = must(await client
        .from("conversations")
        .select("*")
        .eq("teammate_id", teammateId)
        .eq("subject_id", subjectId)
        .order("updated_at", { ascending: false })
        .limit(50));
      return (data as ConversationRow[]).map(toConversation);
    },

    async listMemberTeammateConversations(teammateIds, subjectId) {
      if (teammateIds.length === 0) return [];
      const data = must(await client
        .from("conversations")
        .select("*")
        .in("teammate_id", teammateIds)
        .eq("subject_id", subjectId)
        .order("updated_at", { ascending: false })
        .limit(50));
      return (data as ConversationRow[]).map(toConversation);
    },

    async getInboxPage(organizationId, query): Promise<InboxPage> {
      const limit = inboxPageSize(query.limit);
      const cursor = decodeInboxCursor(query.cursor);
      const optionalText = (value: string | undefined) =>
        value?.trim() ? value.trim() : null;
      const params = {
        p_organization_id: organizationId,
        p_limit: limit,
        p_cursor_updated_at: cursor?.updatedAt ?? null,
        p_cursor_id: cursor?.id ?? null,
        p_search: optionalText(query.search),
        p_user_info: optionalText(query.userInfo),
        p_location: optionalText(query.location),
        p_city: optionalText(query.city),
        p_role: optionalText(query.role),
        p_from: optionalText(query.from),
        p_to: optionalText(query.to),
        p_assistant_id: optionalText(query.assistantId),
        p_language: optionalText(query.language),
        p_workflow: optionalText(query.workflow),
        p_conversation_ids: query.conversationIds?.length
          ? query.conversationIds
          : null,
        p_feedback: optionalText(query.feedback),
        p_escalation: optionalText(query.escalation),
        p_staff: optionalText(query.staff),
      };
      // Sent only when one is set: before their migration the function does not
      // know them, and an unfiltered Inbox must keep loading.
      const filtersTriage = Boolean(query.status || query.priority || query.assigneeId || query.labelId);
      if (filtersTriage) {
        Object.assign(params, {
          p_triage_status: query.status ?? null,
          p_triage_priority: query.priority ?? null,
          p_triage_assignee: optionalText(query.assigneeId),
          p_triage_label: optionalText(query.labelId),
        });
      }

      const result = query.flaggedAnswer
        ? await client.rpc("get_flagged_inbox_page", { p_organization_id: organizationId, p_query: params })
        : await client.rpc("get_inbox_page", params);
      if (filtersTriage && !query.flaggedAnswer && result.error && isSchemaLagError(result.error)) {
        return { conversations: [], nextCursor: null, triageAvailable: false };
      }
      if (query.flaggedAnswer && result.error && isSchemaLagError(result.error)) return { conversations: [], nextCursor: null, qualityAvailable: false };
      const data = must(result);

      type InboxPageRow = TriageColumns & {
        id: string;
        assistant_id: string;
        subject_type: Conversation["subjectType"];
        subject_id: string;
        collection_id: string | null;
        title: string;
        metadata: ConversationMetadata | null;
        pinned: boolean;
        created_at: string;
        updated_at: string;
        assistant_title: string;
        collection_name: string | null;
        message_count: number | string;
        flow_names: string[] | null;
        notification_only: boolean;
        feedback: -1 | 0 | 1;
      };
      const rows = (data ?? []) as InboxPageRow[];
      // The flagged page before its migration ignores a filter it does not know.
      if (filtersTriage && rows[0] && rows[0].triage_priority === undefined) {
        return { conversations: [], nextCursor: null, triageAvailable: false };
      }
      const hasMore = rows.length > limit;
      const conversations = rows.slice(0, limit).map(
        (row): InboxConversation => ({
          id: row.id,
          assistantId: row.assistant_id,
          teammateId: null,
          subjectType: row.subject_type,
          subjectId: row.subject_id,
          collectionId: row.collection_id,
          title: row.title,
          metadata: row.metadata ?? {},
          pinned: row.pinned,
          ...toConversationTriage(row),
          createdAt: row.created_at,
          updatedAt: row.updated_at,
          assistantTitle: row.assistant_title,
          collectionName: row.collection_name,
          messageCount: Number(row.message_count),
          flowNames: row.flow_names ?? [],
          notificationOnly: row.notification_only,
          feedback: row.feedback,
        })
      );
      const last = conversations.at(-1);
      return {
        conversations,
        nextCursor:
          hasMore && last
            ? encodeInboxCursor({ updatedAt: last.updatedAt, id: last.id })
            : null,
      };
    },

    async getInboxFacets(organizationId): Promise<InboxFacets> {
      const data = must(await client.rpc("get_inbox_facets", {
        p_organization_id: organizationId,
      }));
      const facets = (data ?? {}) as Partial<InboxFacets>;
      return {
        locations: facets.locations ?? [],
        cities: facets.cities ?? [],
        roles: facets.roles ?? [],
        languages: facets.languages ?? [],
        workflows: facets.workflows ?? [],
      };
    },

    async getInboxConversationReview(
      conversationId
    ): Promise<InboxConversationReview> {
      const data = must(await client
        .from("messages")
        .select(
          "*, improvement_messages(message_id, improvements(id, seq, title)), answer_verdicts(message_id, verdict, reason, created_at)"
        )
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: true })
        .order("seq", { ascending: true }));

      type ReviewMessageRow = MessageRow & {
        improvement_messages:
          | Array<{
              message_id: string;
              improvements: { id: string; seq: number; title: string } | null;
            }>
          | null;
        answer_verdicts:
          | Array<{
              message_id: string;
              verdict: "pass" | "fail";
              reason: string;
              created_at: string;
            }>
          | {
              message_id: string;
              verdict: "pass" | "fail";
              reason: string;
              created_at: string;
            }
          | null;
      };
      const rows = (data ?? []) as unknown as ReviewMessageRow[];
      const improvementLinks = new Map<string, ImprovementMessageLink>();
      const answerVerdicts = new Map<
        string,
        InboxConversationReview["answerVerdicts"][number]
      >();
      for (const row of rows) {
        for (const link of row.improvement_messages ?? []) {
          if (!link.improvements) continue;
          improvementLinks.set(`${row.id}:${link.improvements.id}`, {
            messageId: row.id,
            improvementId: link.improvements.id,
            seq: link.improvements.seq,
            title: link.improvements.title,
          });
        }
        const verdicts = Array.isArray(row.answer_verdicts)
          ? row.answer_verdicts
          : row.answer_verdicts
            ? [row.answer_verdicts]
            : [];
        for (const verdict of verdicts) {
          answerVerdicts.set(verdict.message_id, {
            messageId: verdict.message_id,
            verdict: verdict.verdict,
            reason: verdict.reason,
            createdAt: verdict.created_at,
          });
        }
      }
      return {
        messages: rows.map(toStoredMessage),
        improvementLinks: [...improvementLinks.values()],
        answerVerdicts: [...answerVerdicts.values()],
      };
    },

    async getConversation(id) {
      const data = must(await client
        .from("conversations")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      return data ? toConversation(data as ConversationRow) : null;
    },

    async getConversationForMessage(messageId) {
      const msg = must(await client
        .from("messages")
        .select("conversation_id")
        .eq("id", messageId)
        .maybeSingle());
      const conversationId = (msg as { conversation_id?: string } | null)
        ?.conversation_id;
      if (!conversationId) return null;
      const data = must(await client
        .from("conversations")
        .select("*")
        .eq("id", conversationId)
        .maybeSingle());
      return data ? toConversation(data as ConversationRow) : null;
    },

    async setConversationPinned(id, pinned) {
      const data = must(await client
        .from("conversations")
        .update({ pinned })
        .eq("id", id)
        .select("id"));
      assertConversationWritten(data, id);
    },

    async triageConversations({ ids, patch, actorId }) {
      const data = must(await client.rpc("triage_conversations", { p_ids: ids, p_patch: patch, p_actor: actorId }));
      return ((data ?? []) as ConversationRow[]).map(toConversation);
    },

    async takeOverConversation({ conversationId, memberId, memberName, now }) {
      // `.is("operator_member_id", null)` is the whole first-wins rule: the row
      // is written only if nobody took it between the caller's read and now.
      const data = must(await client
        .from("conversations")
        .update({
          operator_state: "held",
          operator_member_id: memberId,
          operator_name: memberName,
          operator_held_at: now,
          waiting_since: null,
          waiting_help_desk_id: null,
          waiting_channel_id: null,
          wait_timeout_minutes: null,
          // assigned_* are kept: the last-assigned tie-break reads them (#1084).
          updated_at: now,
        })
        .eq("id", conversationId)
        .is("operator_member_id", null)
        .select("*")
        .maybeSingle());
      return data ? toConversation(data as ConversationRow) : null;
    },

    async releaseConversation({ conversationId, memberId }) {
      let query = client
        .from("conversations")
        .update({
          operator_state: "ai",
          operator_member_id: null,
          operator_name: null,
          operator_held_at: null,
          updated_at: new Date().toISOString(),
        })
        .eq("id", conversationId)
        .eq("operator_state", "held");
      if (memberId) query = query.eq("operator_member_id", memberId);
      const data = must(await query.select("*").maybeSingle());
      return data ? toConversation(data as ConversationRow) : null;
    },

    async startConversationWait(input) {
      const data = must(await client
        .from("conversations")
        .update({
          operator_state: "waiting",
          waiting_since: input.now,
          waiting_help_desk_id: input.helpDeskId,
          waiting_channel_id: input.channelId,
          wait_timeout_minutes: input.timeoutMinutes,
          assigned_member_id: input.assignedMemberId ?? null,
          assigned_at: input.assignedMemberId ? input.now : null,
          updated_at: input.now,
        })
        .eq("id", input.conversationId)
        .in("operator_state", ["ai", "waiting"])
        .select("*")
        .maybeSingle());
      return data ? toConversation(data as ConversationRow) : null;
    },

    async renewOperatorPresence({ organizationId, memberId, now }) {
      const { data, error } = await client.rpc("renew_operator_presence", { p_org: organizationId, p_member: memberId, p_now: now });
      if (error && ["PGRST202", "42883"].includes(error.code)) return false;
      if (error) throw error;
      return data === true;
    },

    async touchMemberPresence({ organizationId, kind, id, writing, leave }) {
      // The function asks auth.uid() who beats, so `memberId` is not sent.
      const { data, error } = await client.rpc("touch_member_presence", {
        p_org: organizationId,
        p_kind: kind,
        p_id: id,
        p_writing: writing ?? null,
        p_leave: leave ?? false,
      });
      if (error?.code === "42501") return null;
      if (error && isSchemaLagError(error)) return [];
      if (error) throw error;
      return ((data ?? []) as { member_id: string; writing: PresenceWriting | null }[]).map((row) => ({
        memberId: row.member_id,
        writing: row.writing,
      }));
    },

    async assignWaitingConversation({ conversationId, memberId, now }) {
      const data = must(await client
        .from("conversations")
        .update({ assigned_member_id: memberId, assigned_at: now })
        .eq("id", conversationId)
        .eq("operator_state", "waiting")
        // First assignment wins: two assigners racing cannot both land, so
        // an operator is never put over capacity by a lost update.
        .is("assigned_member_id", null)
        .select("*")
        .maybeSingle());
      return data ? toConversation(data as ConversationRow) : null;
    },

    async listOperatorAssignments(organizationId, since) {
      const { data, error } = await client
        .from("conversations")
        .select("assigned_member_id, assigned_at, assistants!inner(organization_id)")
        .eq("assistants.organization_id", organizationId)
        .gte("assigned_at", since)
        .order("assigned_at", { ascending: false })
        .limit(1000);
      if (error && isSchemaLagError(error)) return [];
      if (error) throw error;
      return (data as Array<{ assigned_member_id: string | null; assigned_at: string | null }>)
        .filter((row) => row.assigned_member_id && row.assigned_at)
        .map((row) => ({ memberId: row.assigned_member_id!, assignedAt: row.assigned_at! }));
    },

    async listOperatorConversations(organizationId) {
      // A wait that ran out keeps its stored state until the Conversation
      // changes again, so only waits young enough to still be on are read:
      // the longest timeout a channel may set is 60 minutes.
      const freshWaits = new Date(Date.now() - (MAX_WAIT_TIMEOUT_MINUTES + 1) * 60_000).toISOString();
      const [held, waiting] = await Promise.all([
        client
          .from("conversations")
          .select("*, assistants!inner(organization_id)")
          .eq("assistants.organization_id", organizationId)
          .eq("operator_state", "held")
          .order("updated_at", { ascending: false })
          .limit(500),
        client
          .from("conversations")
          .select("*, assistants!inner(organization_id)")
          .eq("assistants.organization_id", organizationId)
          .eq("operator_state", "waiting")
          .gte("waiting_since", freshWaits)
          .order("waiting_since", { ascending: true })
          .limit(500),
      ]);
      for (const { error } of [held, waiting]) {
        // One migration behind (#1082 not applied yet): nothing can be waiting.
        if (error && isSchemaLagError(error)) return [];
        if (error) throw error;
      }
      return [...(held.data ?? []), ...(waiting.data ?? [])].map((row) =>
        toConversation(row as ConversationRow)
      );
    },

    async startResponseTargets(targets) {
      for (const target of targets) {
        const { error } = await client
          .from("response_targets")
          .insert({ id: shortId(), ...domainToRow(target) });
        // 23505: a clock of this kind already runs, and keeps its start.
        if (error && error.code !== "23505") throw error;
      }
    },

    async listResponseTargets(organizationId, query) {
      const from = () => client.from("response_targets").select("*").eq("organization_id", organizationId);
      const reads =
        "lateAt" in query
          ? [
              from()
                .is("done_at", null)
                .lt("due_at", query.lateAt)
                .order("due_at", { ascending: true })
                .limit(query.limit),
            ]
          : // In batches: the ids travel in the URL.
            Array.from({ length: Math.ceil(query.conversationIds.length / 100) }, (_, batch) =>
              from()
                .in("conversation_id", query.conversationIds.slice(batch * 100, (batch + 1) * 100))
                .order("started_at", { ascending: false })
            );
      const rows: ResponseTarget[] = [];
      for (const { data, error } of await Promise.all(reads)) {
        if (error && isSchemaLagError(error)) return [];
        if (error) throw error;
        rows.push(...(data ?? []).map((row) => rowToDomain(row) as unknown as ResponseTarget));
      }
      return rows;
    },

    async setConversationLegalHold(id, legalHold) {
      const { data, error } = await client
        .from("conversations")
        .update({ legal_hold: legalHold })
        .eq("id", id)
        .select("id");
      if (error && isSchemaLagError(error)) {
        // No silent success here: a hold the database cannot record is a hold
        // the sweep would not honour, so the caller hears that it did not take.
        throw new Error(
          "Legal hold is temporarily unavailable while the database updates"
        );
      }
      if (error) throw error;
      // A hold the database did not record is one the retention sweep will
      // not honour, so an update that matched no row is a failure, not a no-op.
      assertConversationWritten(data, id);
    },

    async decideReviewRequest(id, patch) {
      // `.eq("status", "pending")` is the whole first-wins rule: the row is
      // written only if nobody closed it between the caller's read and now.
      const data = must(await client
        .from("review_requests")
        .update({ ...domainToRow({ ...patch }), updated_at: new Date().toISOString() })
        .eq("id", id)
        .eq("status", "pending")
        .select("*")
        .maybeSingle());
      return data ? (rowToDomain(data) as unknown as ReviewRequest) : null;
    },

    async decideActionApproval(id, patch) {
      // Same first-wins rule as the review gate: an approval is written only
      // while the row is still pending, so a Member's yes and the expiry sweep
      // cannot both take.
      const data = must(await client
        .from("action_approvals")
        .update({ ...domainToRow({ ...patch }), updated_at: new Date().toISOString() })
        .eq("id", id)
        .eq("status", "pending")
        .select("*")
        .maybeSingle());
      return data ? (rowToDomain(data) as unknown as ActionApproval) : null;
    },

    async claimActionApprovalRun(id, { now, staleBefore }) {
      // One statement, so the filter is the lock: an approved row nobody has
      // run, whose claim is absent or older than the lease.
      const result = await client
        .from("action_approvals")
        .update({ run_claimed_at: now, updated_at: now })
        .eq("id", id)
        .eq("status", "approved")
        .is("executed_at", null)
        .or(`run_claimed_at.is.null,run_claimed_at.lt.${staleBefore}`)
        .select("*")
        .maybeSingle();
      if (result.error && isSchemaLagError(result.error)) {
        // One migration behind (20260930120000) there is no lease to take:
        // answer the approved, unrun row, as the gate did before the claim
        // existed. The decision's compare-and-set still picks who runs it.
        const row = must(await client
          .from("action_approvals")
          .select("*")
          .eq("id", id)
          .eq("status", "approved")
          .is("executed_at", null)
          .maybeSingle());
        return row ? (rowToDomain(row) as unknown as ActionApproval) : null;
      }
      const data = must(result);
      return data ? (rowToDomain(data) as unknown as ActionApproval) : null;
    },

    async settleActionApprovalRun(id, outcome, claimedAt) {
      const now = new Date().toISOString();
      if (outcome === "ran") {
        must(await client
          .from("action_approvals")
          .update({ executed_at: now, updated_at: now })
          .eq("id", id));
        return;
      }
      // Released only while the claim is still this run's: a run that outlived
      // its lease was taken over, and must not free the claim of the run that
      // replaced it.
      const { error } = await client
        .from("action_approvals")
        .update({ run_claimed_at: null, updated_at: now })
        .eq("id", id)
        .eq("run_claimed_at", claimedAt)
        .is("executed_at", null);
      // One migration behind there was no claim to release.
      if (error && !isSchemaLagError(error)) throw error;
    },

    async settleWebhookSubscription(id, patch) {
      const data = must(await client
        .from("webhook_subscriptions")
        .update({ ...domainToRow({ ...patch }), updated_at: new Date().toISOString() })
        .eq("id", id)
        .eq("status", "pending")
        .select("*")
        .maybeSingle());
      return data ? (rowToDomain(data) as unknown as WebhookSubscription) : null;
    },

    async updateConversationMetadata(id, patch) {
      const { error } = await client.rpc("merge_conversation_metadata", {
        p_id: id,
        p_patch: patch,
      });
      if (!error) return;
      if (!isSchemaLagError(error)) throw error;
      const data = must(await client
        .from("conversations")
        .select("metadata")
        .eq("id", id)
        .maybeSingle());
      const metadata = {
        ...((data?.metadata as ConversationMetadata) ?? {}),
        ...patch,
      };
      must(await client
        .from("conversations")
        .update({ metadata })
        .eq("id", id));
    },

    async appendConversationReferral(id, referral) {
      const { error } = await client.rpc("append_conversation_referral", {
        p_id: id,
        p_referral: referral,
      });
      if (!error) return;
      if (!isSchemaLagError(error)) throw error;
      const data = must(await client
        .from("conversations")
        .select("metadata")
        .eq("id", id)
        .maybeSingle());
      const current = (data?.metadata as ConversationMetadata | null) ?? {};
      must(await client
        .from("conversations")
        .update({
          metadata: {
            ...current,
            referredTo: [...(current.referredTo ?? []), referral],
          },
        })
        .eq("id", id));
    },

    async mergeConversationSessionState(input) {
      const data = must(await client.rpc(
        "merge_conversation_session_state",
        {
          p_id: input.id,
          p_expected_version: input.expectedVersion,
          p_patch: input.patch,
        }
      ));
      return data === true;
    },

    async claimConversationTurn(input) {
      const { data, error } = await client.rpc("claim_conversation_turn", {
        p_conversation_id: input.conversationId,
        p_request_id: input.requestId,
        p_worker_id: input.workerId,
        p_now: input.now,
        p_stale_before: input.staleBefore,
      });
      // No schema-lag fallback, on purpose. It used to answer "claimed, no
      // lease", which quietly routed the turn to an unfenced append and
      // unkeyed effects, so a database missing this RPC lost idempotency
      // without a signal. The RPC shipped in 20260828070300; a database
      // without it is broken, and the turn should say so.
      if (error) throw error;
      const row = (Array.isArray(data) ? data[0] : data) as {
        claim_status: "claimed" | "running" | "completed";
        claim_lease_token: string | null;
        claim_assistant_message_id: string | null;
      };
      return {
        status: row.claim_status,
        leaseToken: row.claim_lease_token ?? null,
        assistantMessageId: row.claim_assistant_message_id ?? null,
      };
    },

    async commitConversationTurn(input) {
      const data = must(await client.rpc("commit_conversation_turn", {
        p_message_id: shortId(),
        p_conversation_id: input.conversationId,
        p_request_id: input.requestId,
        p_lease_token: input.leaseToken,
        p_content: input.content,
        p_flow_id: input.flowId ?? null,
        p_flow_name: input.flowName ?? null,
        p_trace: input.trace ?? null,
        p_deferred_effects: input.deferredEffects ?? [],
        p_now: input.now,
      }));
      const row = Array.isArray(data) ? data[0] : data;
      return row ? toStoredMessage(row as MessageRow) : null;
    },

    async failConversationTurn(input) {
      const data = must(await client.rpc("fail_conversation_turn", {
        p_conversation_id: input.conversationId,
        p_request_id: input.requestId,
        p_lease_token: input.leaseToken,
        p_error: input.error,
        p_now: input.now,
      }));
      return data === true;
    },

    async deleteConversation(id) {
      const data = must(await client
        .from("conversations")
        .delete()
        .eq("id", id)
        .select("id"));
      assertConversationWritten(data, id);
    },

    async listMessages(conversationId) {
      const data = must(await client
        .from("messages")
        .select("*")
        .eq("conversation_id", conversationId)
        // seq breaks created_at ties (same-tick appends) in insertion order.
        .order("created_at", { ascending: true })
        .order("seq", { ascending: true }));
      return (data as MessageRow[]).map(toStoredMessage);
    },

    async recordMessageModeration(organizationId, messageId, check) {
      must(await client.rpc("record_message_moderation", { p_organization_id: organizationId, p_message_id: messageId, p_check: check }));
    },

    async getMessage(id) {
      const data = must(await client
        .from("messages")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      return data ? toStoredMessage(data as MessageRow) : null;
    },

    async listRecentMessages(conversationId, limit) {
      const cappedLimit = Math.max(1, Math.min(Math.floor(limit), 50));
      const data = must(await client
        .from("messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .order("created_at", { ascending: false })
        .order("seq", { ascending: false })
        .limit(cappedLimit));
      return (data as MessageRow[])
        .map(toStoredMessage)
        .reverse();
    },

    async appendOperatorMessage(input) {
      const now = new Date().toISOString();
      const data = must(await client
        .from("messages")
        .insert({
          id: shortId(),
          conversation_id: input.conversationId,
          role: input.role,
          content: [{ type: "text", text: input.text }],
          author_member_id: input.authorMemberId,
          author_name: input.authorName,
        })
        .select()
        .single());
      await client
        .from("conversations")
        .update({ updated_at: now })
        .eq("id", input.conversationId);
      return toStoredMessage(data as MessageRow);
    },

    async listMessagesSince(conversationId, after) {
      const data = must(await client
        .from("messages")
        .select("*")
        .eq("conversation_id", conversationId)
        .gte("created_at", after)
        .order("created_at", { ascending: true })
        .order("seq", { ascending: true })
        .limit(100));
      return (data as MessageRow[]).map(toStoredMessage);
    },

    async appendMessage(input) {
      if (input.requestId) {
        const { data, error } = await client.rpc("append_turn_message", {
          p_id: shortId(),
          p_conversation_id: input.conversationId,
          p_request_id: input.requestId,
          p_role: input.role,
          p_content: input.content,
          p_flow_id: input.flowId ?? null,
          p_flow_name: input.flowName ?? null,
          p_trace: input.trace ?? null,
          p_deferred_effects: input.deferredEffects ?? [],
        });
        if (!error) {
          const row = (Array.isArray(data) ? data[0] : data) as MessageRow;
          await client
            .from("conversations")
            .update({ updated_at: new Date().toISOString() })
            .eq("id", input.conversationId);
          return toStoredMessage(row);
        }
        if (!isSchemaLagError(error)) throw error;
      }
      const legacyRow: Record<string, unknown> = {
        id: shortId(),
        conversation_id: input.conversationId,
        role: input.role,
        content: input.content,
        flow_id: input.flowId ?? null,
        flow_name: input.flowName ?? null,
        trace: input.trace ?? null,
      };
      const data = must(await client
        .from("messages")
        .insert(legacyRow)
        .select()
        .single());
      await client
        .from("conversations")
        .update({ updated_at: new Date().toISOString() })
        .eq("id", input.conversationId);
      return toStoredMessage(data as MessageRow);
    },

    async claimTurnEffects(input) {
      const data = must(await client.rpc("claim_turn_effects", {
        p_message_id: input.messageId ?? null,
        p_worker_id: input.workerId,
        p_now: input.now,
        p_stale_before: input.staleBefore,
        p_limit: input.limit,
      }));
      return ((data ?? []) as Array<Record<string, unknown>>).map((row) => ({
        id: row.id as string,
        organizationId: row.organization_id as string,
        conversationId: row.conversation_id as string,
        messageId: row.message_id as string,
        payload: row.payload,
        attempts: Number(row.attempts ?? 0),
        leaseToken: row.lease_token as string,
      }));
    },

    async settleTurnEffect(input) {
      const data = must(await client.rpc("settle_turn_effect", {
        p_id: input.id,
        p_lease_token: input.leaseToken,
        p_now: input.now,
        p_succeeded: input.succeeded,
        p_error: input.error ?? "",
      }));
      return data === true;
    },

    async mergeChannelRuntimeState(input) {
      return must(await client.rpc("merge_channel_runtime_state", {
        p_organization_id: input.organizationId,
        p_channel_id: input.channelId,
        p_patch: input.patch,
      })) === true;
    },

    async appendChannelMessage(input) {
      const { data, error } = await client
        .from("teammate_channel_messages")
        .insert({
          id: shortId(),
          organization_id: input.organizationId,
          channel_id: input.channelId,
          author_type: input.authorType,
          author_user_id: input.authorUserId ?? null,
          author_teammate_id: input.authorTeammateId ?? null,
          content: input.content,
          mentions: input.mentions ?? [],
          chain_id: input.chainId ?? null,
          trace: input.trace ?? null,
        })
        .select()
        .single();
      if (error) throw error;
      // The roster sorts channels by last activity, so the row moves with its
      // transcript the way a Conversation does.
      await client
        .from("teammate_channels")
        .update({ updated_at: new Date().toISOString() })
        .eq("id", input.channelId);
      return toChannelMessage(data as ChannelMessageRow);
    },

    async listChannelMessages(channelId, limit = 100) {
      // Newest-first with a limit, then reversed: "the last 100 messages" is a
      // tail read, and ordering ascending with a limit would return the oldest
      // hundred of a long channel.
      const data = must(await client
        .from("teammate_channel_messages")
        .select("*")
        .eq("channel_id", channelId)
        .order("seq", { ascending: false })
        .limit(limit));
      return (data as ChannelMessageRow[]).map(toChannelMessage).reverse();
    },

    async listChannelMessageWindows(channelIds, limitPerChannel = 30) {
      if (channelIds.length === 0) return [];
      const data = must(await client.rpc("list_channel_message_windows", {
        p_channel_ids: channelIds,
        p_limit_per_channel: limitPerChannel,
      }));
      return (data as ChannelMessageRow[]).map(toChannelMessage);
    },

    async listChannelChainMessages(channelId, chainId) {
      const data = must(await client
        .from("teammate_channel_messages")
        .select("*")
        .eq("channel_id", channelId)
        .eq("chain_id", chainId)
        .order("seq", { ascending: true }));
      return (data as ChannelMessageRow[]).map(toChannelMessage);
    },

    async getChannelMessage(id) {
      const { data, error } = await client.from("teammate_channel_messages").select("*").eq("id", id).maybeSingle();
      if (error) throw error;
      return data ? toChannelMessage(data) : null;
    },
    async listMessageReactions(organizationId, messageId) {
      const data = must(await client.from("message_reactions").select("*").eq("organization_id", organizationId).eq("target_id", messageId));
      return data.map((row): MessageReaction => ({
        organizationId: row.organization_id, messageId: row.target_id,
        channelMessageId: row.channel_message_id, actorId: row.actor_id,
        actorName: row.actor_name, emoji: row.emoji,
      }));
    },
    async setMessageReaction(reaction, selected) {
      if (selected) {
        must(await client.from("message_reactions").upsert({
          organization_id: reaction.organizationId, target_id: reaction.messageId,
          message_id: reaction.channelMessageId ? null : reaction.messageId,
          channel_message_id: reaction.channelMessageId, actor_id: reaction.actorId,
          actor_name: reaction.actorName, emoji: reaction.emoji,
        }, { onConflict: "organization_id,target_id,actor_id" }));
      } else {
        must(await client.from("message_reactions").delete().eq("organization_id", reaction.organizationId).eq("target_id", reaction.messageId).eq("actor_id", reaction.actorId).eq("emoji", reaction.emoji));
      }
    },
    async setMessageFeedback(messageId, feedback, reaction = null) {
      must(await client
        .from("messages")
        .update({ feedback, feedback_reaction: reaction })
        .eq("id", messageId)
        // Feedback rates an AI answer; an operator reply or a system line is
        // not one (#1082), so a vote on it changes nothing.
        .eq("role", "assistant"));
    },

    async listTraceRetentionPolicies() {
      // Filtered in code rather than with `.not(... is null)`: the row set is
      // one per organization, and this keeps the query inside the PostgREST
      // subset the pglite contract shim implements.
      const data = must(await client
        .from("organizations")
        .select("id, trace_retention_days"));
      return (
        data as Array<{ id: string; trace_retention_days: number | null }>
      )
        .filter((org) => org.trace_retention_days !== null)
        .map((org) => ({
          organizationId: org.id,
          retentionDays: org.trace_retention_days as number,
        }));
    },

    async clearExpiredTraces(organizationId, cutoffIso, limit) {
      const { data, error } = await sweepRpc(
        client, "clear_expired_traces", organizationId, cutoffIso, limit
      );
      if (error) throw error;
      return (data as number) ?? 0;
    },

    async deleteExpiredMemories(organizationId, cutoffIso, limit) {
      const args = { p_organization_id: organizationId, p_cutoff: cutoffIso };
      const { data, error } = await client.rpc(
        "delete_expired_memories",
        limit === undefined ? args : { ...args, p_limit: limit }
      );
      // One migration behind (20260927160000): nothing swept yet.
      if (error && isSchemaLagError(error)) return 0;
      if (error) throw error;
      return (data as number) ?? 0;
    },

    async deleteExpiredWorkActivity(organizationId, cutoffIso, limit) {
      const args = { p_organization_id: organizationId, p_cutoff: cutoffIso };
      const { data, error } = await client.rpc(
        "delete_expired_work_activity",
        limit === undefined ? args : { ...args, p_limit: limit }
      );
      // One migration behind (20261009170000): nothing swept yet.
      if (error && isSchemaLagError(error)) return 0;
      if (error) throw error;
      return (data as number) ?? 0;
    },

    async listTranscriptRetentionPolicies() {
      // Filtered in code for the same reason the trace policies are: one row
      // per organization, and it keeps the query inside the PostgREST subset
      // the pglite contract shim implements.
      const { data, error } = await client
        .from("organizations")
        .select("id, transcript_retention_days");
      // No column yet means no policy anywhere: nothing to sweep.
      if (error && isSchemaLagError(error)) return [];
      if (error) throw error;
      return (
        data as Array<{ id: string; transcript_retention_days: number | null }>
      )
        .filter((org) => org.transcript_retention_days !== null)
        .map((org) => ({
          organizationId: org.id,
          retentionDays: org.transcript_retention_days as number,
        }));
    },

    async listRetentionPolicies(kind) {
      const column = kind === "messages" ? "message_retention_days" : "improvement_retention_days";
      const { data, error } = await client.from("organizations").select(`id, ${column}`);
      // No column yet means no policy anywhere: nothing to sweep.
      if (error && isSchemaLagError(error)) return [];
      if (error) throw error;
      return (data as unknown as Array<Record<string, unknown> & { id: string }>)
        .filter((org) => typeof org[column] === "number")
        .map((org) => ({ organizationId: org.id, retentionDays: org[column] as number }));
    },

    async deleteExpiredMessages(organizationId, cutoffIso, limit) {
      const { data, error } = await sweepRpc(
        client, "delete_expired_messages", organizationId, cutoffIso, limit
      );
      if (error && isSchemaLagError(error)) return 0;
      if (error) throw error;
      return (data as number) ?? 0;
    },

    async deleteExpiredImprovements(organizationId, cutoffIso, limit) {
      const { data, error } = await sweepRpc(
        client, "delete_expired_improvements", organizationId, cutoffIso, limit
      );
      if (error && isSchemaLagError(error)) return 0;
      if (error) throw error;
      return (data as number) ?? 0;
    },

    async deleteExpiredConversations(organizationId, cutoffIso, limit) {
      const { data, error } = await sweepRpc(
        client, "delete_expired_conversations", organizationId, cutoffIso, limit
      );
      // The sweep primitive is not there yet: nothing expired, nothing deleted.
      if (error && isSchemaLagError(error)) return 0;
      if (error) throw error;
      return (data as number) ?? 0;
    },

    // --- Improvements -------------------------------------------------

    async listImprovements(organizationId) {
      const data = must(await client
        .from("improvements")
        .select("*, improvement_messages(id.count())")
        .eq("organization_id", organizationId)
        .order("seq", { ascending: false }));
      type Row = ImprovementRow & {
        improvement_messages: Array<{ count: number }>;
      };
      return (data as Row[]).map(
        (row): ImprovementListItem => ({
          ...toImprovement(row),
          messageCount: row.improvement_messages?.[0]?.count ?? 0,
        })
      );
    },

    async listImprovementsAssignedTo(organizationId, assigneeId) {
      const rows: ImprovementRow[] = [];
      for (let from = 0; ; from += POSTGREST_MAX_ROWS) {
        const page = must(await client
          .from("improvements")
          .select("*")
          .eq("organization_id", organizationId)
          .eq("assignee_id", assigneeId)
          .order("seq", { ascending: false })
          .range(from, from + POSTGREST_MAX_ROWS - 1)) as ImprovementRow[];
        rows.push(...page);
        if (page.length < POSTGREST_MAX_ROWS) {
          return rows.map(toImprovement).filter((item) => item.status !== "archived");
        }
      }
    },

    async createImprovementValidation(organizationId, input) {
      await requireValidationTargets(this, organizationId, input);
      return supabaseTable(client, "improvementValidations").insert({ ...input, organizationId });
    },
    async getAssistantValidationSnapshot(assistantId) {
      return must(await client.rpc("assistant_validation_snapshot", { target: assistantId })) as string;
    },

    async listImprovementsPage(organizationId, input) {
      const { limit, beforeSeq, status } = normalizeImprovementPageInput(input);
      const filters = improvementFilters(input);
      if (filters) {
        // One SQL predicate (`matching_improvements`) serves this page, the
        // lane counts and the Rust port, so a filter never runs over a window.
        const result = must(await client.rpc("query_improvements", {
          org: organizationId, filters, page_limit: limit, before_seq: beforeSeq, lane: status,
        }));
        const rows = (result as Array<{ item: ImprovementRow & { message_count: number } }>).map(({ item }) => item);
        return finalizeImprovementPage(rows.map((row) => ({ ...toImprovement(row), messageCount: Number(row.message_count) })), limit);
      }
      let query = client
        .from("improvements")
        .select("*, improvement_messages(id.count())")
        .eq("organization_id", organizationId)
        .order("seq", { ascending: false })
        .limit(limit + 1);
      if (beforeSeq !== null) {
        query = query.lt("seq", beforeSeq);
      }
      if (status) {
        query = query.eq("status", status);
      }
      const data = must(await query);
      type Row = ImprovementRow & {
        improvement_messages: Array<{ count: number }>;
      };
      const mapped = (data as Row[]).map(
        (row): ImprovementListItem => ({
          ...toImprovement(row),
          messageCount: row.improvement_messages?.[0]?.count ?? 0,
        })
      );
      return finalizeImprovementPage(mapped, limit);
    },

    async countImprovementsByStatus(organizationId, query = {}) {
      const filters = improvementFilters(query);
      if (filters) {
        const rows = must(await client.rpc("count_filtered_improvements", { org: organizationId, filters })) as Array<{ status: ImprovementStatus; total: number }>;
        return Object.fromEntries(IMPROVEMENT_STATUS_VALUES.map((status) => [status, Number(rows.find((row) => row.status === status)?.total ?? 0)])) as Record<ImprovementStatus, number>;
      }
      // Five indexed head counts in parallel rather than one grouped
      // aggregate: `count: "exact", head: true` is plain PostgREST, so this
      // read needs none of the aggregate configuration the embedded
      // `id.count()` above depends on.
      const counts = await Promise.all(
        IMPROVEMENT_STATUS_VALUES.map(async (status) => {
          const { count, error } = await client
            .from("improvements")
            .select("id", { count: "exact", head: true })
            .eq("organization_id", organizationId)
            .eq("status", status);
          if (error) throw error;
          return [status, count ?? 0] as const;
        })
      );
      return Object.fromEntries(counts) as Record<ImprovementStatus, number>;
    },

    async getImprovement(id) {
      const data = must(await client
        .from("improvements")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      return data ? toImprovement(data as ImprovementRow) : null;
    },

    async createImprovement(organizationId, input) {
      const seq = must(await client.rpc(
        "next_improvement_seq",
        { org: organizationId }
      ));
      const id = shortId();
      const linked = input.messageId ? await this.getMessage(input.messageId) : null;
      const conversation = linked ? await this.getConversation(linked.conversationId) : null;
      const insert = (withEventData: boolean) => client.from("improvements").insert({
        id, organization_id: organizationId, seq: seq as number, title: input.title,
        description: input.description ?? "", created_by: input.createdBy ?? null,
        ...(withEventData ? {
          webhook_source: input.source ?? "manual",
          webhook_assistant_id: input.assistantId ?? conversation?.assistantId ?? null,
          // Message-derived titles stay inside Ciele; events use the public key.
          webhook_title: input.messageId || input.source === "flow_action" || input.source === "escalation" ? `Improvement IMP-${seq}` : input.title,
        } : {}),
      }).select().single();
      let result = await insert(true);
      if (result.error && isSchemaLagError(result.error)) result = await insert(false);
      const data = must(result);
      if (input.messageId) {
        must(await client
          .from("improvement_messages")
          .insert({
            id: shortId(),
            improvement_id: id,
            message_id: input.messageId,
          }));
      }
      return toImprovement(data as ImprovementRow);
    },

    async updateImprovement(id, patch) {
      const row = {
        updated_at: new Date().toISOString(),
        ...patchRow(patch, [
          "title", "description", "status", "priority", "tags", "assigneeId", "dueDate",
          "projectId",
        ]),
      };
      const data = must(await client
        .from("improvements")
        .update(row)
        .eq("id", id)
        .select()
        .single());
      return toImprovement(data as ImprovementRow);
    },

    async deleteImprovement(id) {
      must(await client.from("improvements").delete().eq("id", id));
    },

    async getImprovementProposal(improvementId) {
      const data = must(await client
        .from("improvement_proposals")
        .select("*")
        .eq("improvement_id", improvementId)
        .maybeSingle());
      return data ? toImprovementProposal(data as ImprovementProposalRow) : null;
    },

    async listDueRoutineCandidates({ before, limit }) {
      const data = must(await client
        .from("teammate_routines")
        .select("*")
        .eq("enabled", true)
        .or(`last_run_at.is.null,last_run_at.lt.${before}`)
        .order("last_run_at", { ascending: true, nullsFirst: true })
        .limit(limit));
      return (data ?? []).map(
        (row) => rowToDomain(row) as unknown as TeammateRoutine
      );
    },

    async claimTeammateRoutine(id, expectedLastRunAt, now) {
      // Compare-and-set in one statement: the `eq`/`is` on the value the
      // caller read is the lock. A concurrent tick that already stamped it
      // matches zero rows and gets null, so one routine runs once.
      let query = client
        .from("teammate_routines")
        .update({ last_run_at: now, updated_at: now })
        .eq("id", id);
      query = expectedLastRunAt
        ? query.eq("last_run_at", expectedLastRunAt)
        : query.is("last_run_at", null);
      const data = must(await query.select("*").maybeSingle());
      return data ? (rowToDomain(data) as unknown as TeammateRoutine) : null;
    },

    async recordTeammateRoutineRun(id, input) {
      must(await client
        .from("teammate_routines")
        .update({
          last_status: input.status,
          last_detail: input.detail.slice(0, 1000),
        })
        .eq("id", id));
    },

    async nextTaskSeq(projectId) {
      return must(await client.rpc("next_task_seq", { p_project_id: projectId })) as number;
    },

    async getMemoryDocument(organizationId, owner) {
      const { column, value } = memoryOwnerColumn(owner);
      const data = must(await client
        .from("memory_documents")
        .select("*")
        .eq("organization_id", organizationId)
        .eq(column, value)
        .maybeSingle());
      return data ? toMemoryDocument(data as MemoryDocumentRow) : null;
    },

    async writeMemoryDocument(input) {
      const { column, value } = memoryOwnerColumn(input.owner);
      const existing = await this.getMemoryDocument(
        input.organizationId,
        input.owner
      );
      const body = capMemoryDocument(input.body);
      // Monotonic, not `Date.now()` and not the column default: two writes in
      // one millisecond would tie, and `order("created_at")` would then decide
      // "newest first" arbitrarily (the coin flip 98c5df54 fixed elsewhere).
      const now = new Date(monotonicNow()).toISOString();

      if (
        input.expectedUpdatedAt !== undefined &&
        (existing?.updatedAt ?? null) !== input.expectedUpdatedAt
      ) {
        throw new MemoryDocumentConflictError();
      }

      let row: MemoryDocumentRow;
      if (existing) {
        // Compare-and-set on the version just read: a concurrent writer that
        // landed in between makes this match no row, and the caller hears it
        // rather than silently erasing that write.
        const updated = (must(await client
          .from("memory_documents")
          .update({ body, updated_at: now })
          .eq("id", existing.id)
          .eq("updated_at", existing.updatedAt)
          .select("*")) ?? []) as MemoryDocumentRow[];
        if (updated.length === 0) throw new MemoryDocumentConflictError();
        row = updated[0];
      } else {
        const { data, error } = await client
          .from("memory_documents")
          .insert({
            id: shortId(),
            organization_id: input.organizationId,
            [column]: value,
            body,
          })
          .select("*")
          .single();
        // One document per owner (partial uniques): a concurrent first write
        // won, and this body was written without seeing it.
        if (error && (error as { code?: string }).code === "23505") {
          throw new MemoryDocumentConflictError();
        }
        if (error) throw error;
        row = data as MemoryDocumentRow;
      }

      // Append the history entry after the body lands. Ordered this way on
      // purpose: a missing entry is a gap in an audit trail, a phantom entry
      // for a write that failed is a lie in one.
      const { error: entryError } = await client
        .from("memory_document_entries")
        .insert({
          id: shortId(),
          organization_id: input.organizationId,
          document_id: row.id,
          teammate_id: input.teammateId ?? null,
          author_id: input.authorId ?? null,
          note: input.note ?? "",
          body_before: existing?.body ?? "",
          created_at: now,
        });
      if (entryError) throw entryError;
      return toMemoryDocument(row);
    },

    async listMemoryDocumentEntries(organizationId, documentId, limit = 50) {
      const data = must(await client
        .from("memory_document_entries")
        .select("*")
        .eq("organization_id", organizationId)
        .eq("document_id", documentId)
        .order("created_at", { ascending: false })
        .limit(limit));
      return (data ?? []).map((row) =>
        toMemoryDocumentEntry(row as MemoryDocumentEntryRow)
      );
    },

    async revertMemoryDocument(input) {
      const entryData = must(await client
        .from("memory_document_entries")
        .select("*")
        .eq("id", input.entryId)
        .maybeSingle());
      if (!entryData) throw new Error("No such memory history entry");
      const entry = toMemoryDocumentEntry(entryData as MemoryDocumentEntryRow);

      const docData = must(await client
        .from("memory_documents")
        .select("*")
        .eq("id", entry.documentId)
        .maybeSingle());
      if (!docData) throw new Error("No such memory document");
      const before = toMemoryDocument(docData as MemoryDocumentRow);

      const revertedAt = new Date(monotonicNow()).toISOString();
      const data = must(await client
        .from("memory_documents")
        .update({ body: entry.bodyBefore, updated_at: revertedAt })
        .eq("id", entry.documentId)
        .select("*")
        .single());

      // Undoing a write is another write: the history keeps both, so a revert
      // is visible rather than a hole where a write used to be.
      const { error: appendError } = await client
        .from("memory_document_entries")
        .insert({
          id: shortId(),
          organization_id: before.organizationId,
          document_id: before.id,
          teammate_id: null,
          author_id: input.authorId ?? null,
          note: "Reverted an earlier write",
          body_before: before.body,
          created_at: revertedAt,
        });
      if (appendError) throw appendError;
      return toMemoryDocument(data as MemoryDocumentRow);
    },

    async getImprovementProposalById(id) {
      const data = must(await client
        .from("improvement_proposals")
        .select("*")
        .eq("id", id)
        .maybeSingle());
      return data ? toImprovementProposal(data as ImprovementProposalRow) : null;
    },

    async createImprovementProposal(input) {
      // Delete-then-insert (matching the mock) so a re-draft is a clean fresh
      // proposal, never a stale dismiss_reason/accepted_concept_id or a
      // mutated primary key from an upsert.
      await client
        .from("improvement_proposals")
        .delete()
        .eq("improvement_id", input.improvementId);
      const data = must(await client
        .from("improvement_proposals")
        .insert({
          id: shortId(),
          organization_id: input.organizationId,
          improvement_id: input.improvementId,
          status: "draft",
          payload: input.payload,
        })
        .select()
        .single());
      return toImprovementProposal(data as ImprovementProposalRow);
    },

    async updateImprovementProposal(id, patch) {
      const row = {
        updated_at: new Date().toISOString(),
        ...patchRow(patch, ["status", "dismissReason", "acceptedConceptId"]),
      };
      const data = must(await client
        .from("improvement_proposals")
        .update(row)
        .eq("id", id)
        .select()
        .single());
      return toImprovementProposal(data as ImprovementProposalRow);
    },

    async listImprovementMessages(improvementId) {
      const links = must(await client
        .from("improvement_messages")
        .select(
          "id, message_id, created_at, messages(*, conversations(*, assistants(title)))"
        )
        .eq("improvement_id", improvementId)
        .order("created_at", { ascending: true }));
      return hydrateImprovementAssociations(
        client,
        links as unknown as ImprovementLinkJoinedRow[]
      );
    },

    async getImprovementAssociationPage(improvementId, page = {}) {
      const offset = Math.max(0, Math.floor(page.offset ?? 0));
      const limit = Math.max(1, Math.min(Math.floor(page.limit ?? 1), 10));
      const [pageResult, countResult] = await Promise.all([
        client
          .from("improvement_messages")
          .select(
            "id, message_id, created_at, messages(id, conversation_id, role, content, flow_id, flow_name, feedback, trace, created_at, conversations(id, assistant_id, teammate_id, subject_type, subject_id, collection_id, title, metadata, pinned, created_at, updated_at, assistants(title)))"
          )
          .eq("improvement_id", improvementId)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(offset, offset + limit - 1),
        client
          .from("improvement_messages")
          .select("id", { count: "exact", head: true })
          .eq("improvement_id", improvementId),
      ]);
      if (pageResult.error) throw pageResult.error;
      if (countResult.error) throw countResult.error;
      const associations = await hydrateImprovementAssociations(
        client,
        pageResult.data as unknown as ImprovementLinkJoinedRow[]
      );
      const total = countResult.count ?? associations.length;
      return {
        associations,
        total,
        offset,
        nextOffset: offset + associations.length < total ? offset + limit : null,
      };
    },

    async linkImprovementMessage(improvementId, messageId) {
      const { data: existing } = await client
        .from("improvement_messages")
        .select("id")
        .eq("improvement_id", improvementId)
        .eq("message_id", messageId)
        .maybeSingle();
      if (existing) return;
      must(await client.from("improvement_messages").insert({
        id: shortId(),
        improvement_id: improvementId,
        message_id: messageId,
      }));
    },

    async unlinkImprovementMessage(improvementId, messageId) {
      must(await client
        .from("improvement_messages")
        .delete()
        .eq("improvement_id", improvementId)
        .eq("message_id", messageId));
    },

    async listConversationImprovementLinks(conversationId) {
      const msgs = must(await client
        .from("messages")
        .select("id")
        .eq("conversation_id", conversationId));
      const ids = (msgs as Array<{ id: string }>).map((m) => m.id);
      if (ids.length === 0) return [];
      const data = must(await client
        .from("improvement_messages")
        .select("message_id, improvements!inner(id, seq, title)")
        .in("message_id", ids));
      type Row = {
        message_id: string;
        improvements: { id: string; seq: number; title: string };
      };
      return (data as unknown as Row[]).map(
        (r): ImprovementMessageLink => ({
          messageId: r.message_id,
          improvementId: r.improvements.id,
          seq: r.improvements.seq,
          title: r.improvements.title,
        })
      );
    },

    // --- Org-level knowledge hub (PRD #726) -------------------------------

    async listOrgKnowledgeSources(organizationId, filter) {
      // SQL filters/counts the match set and hydrates only the requested page.
      // Keep the old read during the deploy-before-migrate window.
      const params = {
        p_organization_id: organizationId,
        p_kinds: filter.kinds,
        p_status: filter.status || null,
        p_assistant_id: filter.assistantId || null,
        p_query: (filter.query ?? "").trim(),
        p_page: filter.page ?? 1,
        p_page_size: filter.pageSize ?? 25,
        p_sort: filter.sort ?? null,
        p_ascending: filter.ascending ?? false,
      };
      let result = await client.rpc("get_library_quality_page", { ...params, p_unused: filter.unused ?? false });
      if (result.error && isSchemaLagError(result.error)) result = await client.rpc("get_org_knowledge_source_page", params);
      if (!result.error) return result.data as OrgKnowledgeSourcePage;
      if (!isSchemaLagError(result.error)) throw result.error;

      // Fine-filtering and paging happen adapter-side, hub tables are
      // org-sized (dozens to hundreds of Sources), and this keeps the query
      // shapes inside what the PostgREST test shim implements. Every
      // Collection carries its org id (stamped at creation, backfilled for
      // history), so one read scopes the whole hub.
      const stampedRes = await client
        .from("sources")
        .select("*, knowledge_collections!inner(organization_id)")
        .in("kind", filter.kinds)
        .eq("knowledge_collections.organization_id", organizationId);
      if (stampedRes.error) throw stampedRes.error;

      let matches = (
        stampedRes.data as Array<Record<string, unknown>>
      ).map(toSource);
      if (filter.status)
        matches = matches.filter((s) => s.status === filter.status);
      const query = (filter.query ?? "").trim().toLowerCase();
      if (query)
        matches = matches.filter((s) => s.name.toLowerCase().includes(query));
      if (filter.assistantId) {
        const linkRows = must(await client
          .from("assistant_sources")
          .select("source_id")
          .eq("assistant_id", filter.assistantId));
        const linkedIds = new Set(
          (linkRows as Array<{ source_id: string }>).map((r) => r.source_id)
        );
        matches = matches.filter((s) => linkedIds.has(s.id));
      }
      matches.sort(compareOrgKnowledgeSources(filter));

      const statusCounts = { processing: 0, ready: 0, error: 0 };
      for (const source of matches) statusCounts[source.status] += 1;

      const total = matches.length;
      const pageSize = filter.pageSize ?? 25;
      const page = filter.page ?? 1;
      const slice = matches.slice((page - 1) * pageSize, page * pageSize);
      if (slice.length === 0) return { items: [], total, statusCounts };
      const pageIds = slice.map((s) => s.id);

      type LinkRow = {
        assistant_id: string;
        source_id: string;
        direct_access: boolean;
        created_at: string;
        assistants: { title: string } | null;
      };
      const faqIds = slice
        .filter((s) => s.kind === "faq")
        .map((s) => s.id);
      const loadFaqAnswers = async () => {
        if (faqIds.length === 0) return { data: [], error: null };
        let result = await client
          .from("concepts")
          .select("source_id, body")
          .in("source_id", faqIds)
          .eq("is_active", true);
        if (result.error && isSchemaLagError(result.error)) {
          result = await client
            .from("concepts")
            .select("source_id, body")
            .in("source_id", faqIds);
        }
        return result;
      };
      const countSourceConcepts = async (id: string) => {
        let result = await client
          .from("concepts")
          .select("id", { count: "exact", head: true })
          .eq("source_id", id)
          .eq("is_active", true);
        if (result.error && isSchemaLagError(result.error)) {
          result = await client
            .from("concepts")
            .select("id", { count: "exact", head: true })
            .eq("source_id", id);
        }
        if (result.error) throw result.error;
        return [id, result.count ?? 0] as const;
      };
      const [linksRes, answersRes, counts] = await Promise.all([
        client
          .from("assistant_sources")
          .select(
            "assistant_id, source_id, direct_access, created_at, assistants!inner(title)"
          )
          .in("source_id", pageIds),
        loadFaqAnswers(),
        Promise.all(pageIds.map(countSourceConcepts)),
      ]);
      if (linksRes.error) throw linksRes.error;
      if (answersRes.error) throw answersRes.error;

      const linksBySource = new Map<string, LinkRow[]>();
      for (const row of linksRes.data as unknown as LinkRow[]) {
        const list = linksBySource.get(row.source_id) ?? [];
        list.push(row);
        linksBySource.set(row.source_id, list);
      }
      const answerBySource = new Map<string, string>();
      for (const row of answersRes.data as Array<{
        source_id: string;
        body: string;
      }>) {
        if (!answerBySource.has(row.source_id))
          answerBySource.set(row.source_id, row.body.slice(0, 200));
      }
      const countBySource = new Map(counts);

      const items = slice.map((source) => ({
        id: source.id,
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
        conceptCount: countBySource.get(source.id) ?? 0,
        answerPreview: answerBySource.get(source.id) ?? "",
        linkedAssistants: (linksBySource.get(source.id) ?? [])
          .sort((a, b) => a.created_at.localeCompare(b.created_at))
          .map((row) => ({
            assistantId: row.assistant_id,
            assistantName: row.assistants?.title ?? "",
            directAccess: row.direct_access,
          })),
      }));

      return { items, total, statusCounts };
    },

    async listOrgKnowledgeSourceOptions(organizationId, filter) {
      const { data, error, count } = await client
        .from("sources")
        .select("id, name, kind, collection_id, knowledge_collections!inner(organization_id)", { count: "exact" })
        .eq("knowledge_collections.organization_id", organizationId)
        .in("kind", filter.kinds)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .limit(filter.limit);
      if (error) throw error;
      return {
        items: (data as Array<{ id: string; name: string; kind: Source["kind"]; collection_id: string }>).map((row) => ({
          id: row.id,
          name: row.name,
          kind: row.kind,
          collectionId: row.collection_id,
        })),
        total: count ?? 0,
      };
    },

    async listOrgFaqs(organizationId) {
      const page = await this.listOrgKnowledgeSources(organizationId, {
        kinds: ["faq"],
        pageSize: Number.MAX_SAFE_INTEGER,
      });
      if (page.items.length === 0) return [];
      let result = await client
        .from("concepts")
        .select("source_id, body")
        .in(
          "source_id",
          page.items.map((item) => item.id)
        )
        .eq("is_active", true);
      if (result.error && isSchemaLagError(result.error)) {
        result = await client
          .from("concepts")
          .select("source_id, body")
          .in(
            "source_id",
            page.items.map((item) => item.id)
          );
      }
      const { data, error } = result;
      if (error) throw error;
      const answerBySource = new Map<string, string>();
      for (const row of data as Array<{ source_id: string; body: string }>) {
        if (!answerBySource.has(row.source_id))
          answerBySource.set(row.source_id, row.body);
      }
      return page.items.map((item) => ({
        sourceId: item.id,
        question: item.name,
        answer: answerBySource.get(item.id) ?? "",
      }));
    },

    async listConceptsBySource(sourceId, limit) {
      let result = await client
        .from("concepts")
        .select("*")
        .eq("source_id", sourceId)
        .eq("is_active", true)
        .order("path", { ascending: true })
        .limit(limit ?? 500);
      if (result.error && isSchemaLagError(result.error)) {
        result = await client
          .from("concepts")
          .select("*")
          .eq("source_id", sourceId)
          .order("path", { ascending: true })
          .limit(limit ?? 500);
      }
      const { data, error } = result;
      if (error) throw error;
      return (data as Array<Record<string, unknown>>).map(toConcept);
    },

    async listSourceDocuments(sourceId, options) {
      const pageSize = Math.max(1, options?.pageSize ?? SOURCE_DOCUMENTS_PAGE_SIZE);
      const page = Math.max(1, options?.page ?? 1);
      const ascending = options?.ascending ?? false;

      // SQL chooses the page, because the order and the Status filter both
      // need expressions PostgREST cannot send: `lower()` over the title in
      // the frontmatter, and the chunk `exists()` that separates Ready from
      // Pending. Filtering a fetched page instead gives a footer count that
      // disagrees with the rows under it.
      const params = {
        p_source_id: sourceId,
        p_page: page,
        p_page_size: pageSize,
        p_sort: options?.sort ?? null,
        p_ascending: ascending,
        p_status: options?.status ?? null,
      };
      let result = await client.rpc("get_source_document_quality_page", { ...params, p_trust: options?.trustTier ?? null });
      const qualityAvailable = !result.error;
      if (result.error && isSchemaLagError(result.error)) result = await client.rpc("get_source_document_page", params);
      if (!result.error) {
        return { ...(result.data as { items: SourceDocumentListItem[]; total: number }), qualityAvailable };
      }
      if (!isSchemaLagError(result.error)) throw result.error;

      // The deploy-before-migrate window (supabase/CLAUDE.md). It answers the
      // default order and no filter, which is every read the previous release
      // could ask for; a header click during those minutes reads unsorted
      // rather than failing.
      const from = (page - 1) * pageSize;
      const { data, error, count } = await client
        .from("concepts")
        .select("id, path, frontmatter, excluded, created_at", {
          count: "exact",
        })
        .eq("source_id", sourceId)
        .eq("is_active", true)
        .order("created_at", { ascending })
        .order("id", { ascending })
        .range(from, from + pageSize - 1);
      if (error) throw error;
      const rows = (data ?? []) as Array<Record<string, unknown>>;

      // Which of *this page's* Documents are chunked. Bounded by the page
      // size, so it stays one small `in (...)` however large the Source is.
      const ids = rows.map((row) => row.id as string);
      const indexed = new Set<string>();
      if (ids.length > 0) {
        const chunks = await client
          .from("concept_chunks")
          .select("concept_id")
          .in("concept_id", ids);
        if (chunks.error) throw chunks.error;
        for (const chunk of (chunks.data ?? []) as Array<{ concept_id: string }>) {
          indexed.add(chunk.concept_id);
        }
      }

      return {
        items: rows.map((row) => {
          const frontmatter = row.frontmatter as ConceptFrontmatter;
          const path = row.path as string;
          return {
            id: row.id as string,
            path,
            // `||`, not `??`: the RPC reads this through
            // `nullif(frontmatter->>'title', '')`, so an empty title is no
            // title and the path stands in for it.
            title: frontmatter.title || path,
            resourceUrl: frontmatter.resource ?? null,
            excluded: (row.excluded as boolean) ?? false,
            indexed: indexed.has(row.id as string),
            createdAt: row.created_at as string,
          };
        }),
        total: count ?? rows.length,
        qualityAvailable: false,
      };
    },

    async setConceptSummary(conceptId, input) {
      // `.is("summary", null)` is the whole write-once rule: two Members
      // opening the same Document at once both generate, and the second one's
      // write finds nothing to update rather than overwriting the first.
      const data = must(await client
        .from("concepts")
        .update({
          summary: input.text,
          summary_generated_by: input.by,
          summary_generated_at: input.at,
        })
        .eq("id", conceptId)
        .is("summary", null)
        .select("*")
        .maybeSingle());
      if (data) return toConcept(data as Record<string, unknown>);
      // Somebody else got there first (or the row is gone): answer with what
      // is stored, never with what this caller generated.
      const existing = await client
        .from("concepts")
        .select("*")
        .eq("id", conceptId)
        .maybeSingle();
      if (existing.error) throw existing.error;
      return existing.data
        ? toConcept(existing.data as Record<string, unknown>)
        : null;
    },

    async getSourceDocumentByPath(sourceId, documentPath) {
      // concepts_active_source_path_idx is exactly this predicate.
      const data = must(await client
        .from("concepts")
        .select("*")
        .eq("source_id", sourceId)
        .eq("path", documentPath)
        .eq("is_active", true)
        .order("id", { ascending: true })
        .limit(1)
        .maybeSingle());
      if (!data) return null;
      return toConcept(data as Record<string, unknown>);
    },

    async countLiveMemoriesByPath(sourceId, documentPaths) {
      if (documentPaths.length === 0) return {};
      const data = must(await client
        .from("knowledge_memories")
        .select("document_path")
        .eq("source_id", sourceId)
        .is("forgotten_at", null)
        .in("document_path", documentPaths));
      const counts: Record<string, number> = {};
      for (const row of (data ?? []) as Array<{ document_path: string }>) {
        counts[row.document_path] = (counts[row.document_path] ?? 0) + 1;
      }
      return counts;
    },

    async getMemoryExtraction(sourceId, documentPath) {
      const data = must(await client
        .from("knowledge_memory_extractions")
        .select("*")
        .eq("source_id", sourceId)
        .eq("document_path", documentPath)
        .maybeSingle());
      return data ? toMemoryExtraction(data as Record<string, unknown>) : null;
    },

    async listMemoryExtractions(sourceId) {
      const data = must(await client
        .from("knowledge_memory_extractions")
        .select("*")
        .eq("source_id", sourceId)
        .order("document_path", { ascending: true }));
      return (data ?? []).map((row) =>
        toMemoryExtraction(row as Record<string, unknown>)
      );
    },

    async recordMemoryExtraction(input) {
      // Read-then-write rather than an upsert, because PostgREST's upsert
      // sends every column it was given and `DO UPDATE` would set `id` to the
      // new one: the row would keep changing its primary key on every
      // extraction. The contract suite caught exactly that.
      const values = {
        body_hash: input.bodyHash,
        status: input.status,
        memory_count: input.memoryCount,
        capped: input.capped,
        attempts: input.attempts,
        last_error: input.lastError,
        extracted_at: input.extractedAt,
        updated_at: new Date().toISOString(),
      };
      const existing = await client
        .from("knowledge_memory_extractions")
        .select("id")
        .eq("source_id", input.sourceId)
        .eq("document_path", input.documentPath)
        .maybeSingle();
      if (existing.error) throw existing.error;

      if (existing.data) {
        const data = must(await client
          .from("knowledge_memory_extractions")
          .update(values)
          .eq("id", (existing.data as { id: string }).id)
          .select("*")
          .single());
        return toMemoryExtraction(data as Record<string, unknown>);
      }

      const inserted = await client
        .from("knowledge_memory_extractions")
        .insert({
          id: shortId(),
          organization_id: input.organizationId,
          collection_id: input.collectionId,
          source_id: input.sourceId,
          document_path: input.documentPath,
          ...values,
        })
        .select("*")
        .single();
      if (!inserted.error) {
        return toMemoryExtraction(inserted.data as Record<string, unknown>);
      }
      // Two crawls of one site racing is ordinary: the loser updates the
      // winner's row rather than failing the job over a unique violation.
      const raced = await client
        .from("knowledge_memory_extractions")
        .update(values)
        .eq("source_id", input.sourceId)
        .eq("document_path", input.documentPath)
        .select("*")
        .maybeSingle();
      if (raced.error || !raced.data) throw inserted.error;
      return toMemoryExtraction(raced.data as Record<string, unknown>);
    },

    async countConceptChunks(conceptId) {
      // `head: true` asks PostgREST for the count and no rows. Not an
      // aggregate, so it works whether or not `db-aggregates-enabled` is on.
      const { count, error } = await client
        .from("concept_chunks")
        .select("id", { count: "exact", head: true })
        .eq("concept_id", conceptId);
      if (error) throw error;
      return count ?? 0;
    },

    async listDocumentChunks(conceptId, options) {
      const pageSize = Math.max(1, options?.pageSize ?? DOCUMENT_CHUNKS_PAGE_SIZE);
      const page = Math.max(1, options?.page ?? 1);
      const from = (page - 1) * pageSize;
      let result = await client
        .from("concept_chunks")
        .select("id, content, position, created_at", { count: "exact" })
        .eq("concept_id", conceptId)
        .order("position", { ascending: true, nullsFirst: false })
        .order("created_at", { ascending: true })
        .order("id", { ascending: true })
        .range(from, from + pageSize - 1);
      if (result.error && isSchemaLagError(result.error)) {
        // Before 20260920190000 there is no `position`: the order is whatever
        // the two older columns still remember, which is what that migration
        // says a legacy Document gets.
        result = (await client
          .from("concept_chunks")
          .select("id, content, created_at", { count: "exact" })
          .eq("concept_id", conceptId)
          .order("created_at", { ascending: true })
          .order("id", { ascending: true })
          .range(from, from + pageSize - 1)) as typeof result;
      }
      if (result.error) throw result.error;
      const rows = (result.data ?? []) as unknown as Array<Record<string, unknown>>;
      return {
        items: rows.map((row, offset) => ({
          id: row.id as string,
          // The index the tab prints: the row's own position where it has one,
          // and its place in the read where it does not.
          index: (row.position as number | null) ?? from + offset,
          text: row.content as string,
        })),
        total: result.count ?? rows.length,
      };
    },

    async listAssistantSourceIds(assistantId) {
      return linkedSourceIds(client, assistantId);
    },

    async listSourceAssistantLinks(sourceId) {
      const data = must(await client
        .from("assistant_sources")
        .select("assistant_id, direct_access, created_at, assistants!inner(title)")
        .eq("source_id", sourceId)
        .order("created_at", { ascending: true }));
      type Row = {
        assistant_id: string;
        direct_access: boolean;
        assistants: { title: string } | null;
      };
      return (data as unknown as Row[]).map((row) => ({
        assistantId: row.assistant_id,
        assistantName: row.assistants?.title ?? "",
        directAccess: row.direct_access,
      }));
    },

    async setSourceAssistantLinks(sourceId, assistantIds) {
      const { error } = await client.rpc("set_source_assistant_links", {
        p_source_id: sourceId,
        p_assistant_ids: assistantIds,
      });
      if (!error) return;
      if (!isSchemaLagError(error)) throw error;
      const data = must(await client
        .from("assistant_sources")
        .select("assistant_id")
        .eq("source_id", sourceId));
      const existing = new Set(
        (data as Array<{ assistant_id: string }>).map((row) => row.assistant_id),
      );
      const wanted = new Set(assistantIds);
      const toRemove = [...existing].filter((id) => !wanted.has(id));
      const toAdd = [...wanted].filter((id) => !existing.has(id));
      if (toRemove.length > 0) {
        must(await client
          .from("assistant_sources")
          .delete()
          .eq("source_id", sourceId)
          .in("assistant_id", toRemove));
      }
      if (toAdd.length > 0) {
        must(await client.from("assistant_sources").insert(
          toAdd.map((assistantId) => ({
            assistant_id: assistantId,
            source_id: sourceId,
          })),
        ));
      }
    },

    async setSourceDirectAccess(sourceId, assistantId, directAccess) {
      must(await client
        .from("assistant_sources")
        .update({ direct_access: directAccess })
        .eq("source_id", sourceId)
        .eq("assistant_id", assistantId));
    },

    async getInsightsOverview(organizationId, filters) {
      const data = must(await client.rpc("get_insights_overview", {
        p_organization_id: organizationId,
        p_from: filters.from,
        p_to: filters.to,
        p_aggregate: filters.aggregate,
        p_assistant_id: filters.assistantId || null,
        p_channel: filters.channel || null,
        p_role: filters.role || null,
        p_feedback: filters.feedback || null,
        p_escalation: filters.escalation || null,
      }));
      const overview = data as InsightsOverview | null;
      if (!overview || !overview.stats || !overview.chart || !overview.options) {
        throw new Error("Invalid Insights reporting result");
      }
      return colorizeOverview(overview);
    },

    // --- Alerts ---------------------------------------------------------

    async listAlerts(organizationId) {
      const data = must(await client
        .from("alerts")
        .select("*")
        .eq("organization_id", organizationId)
        .order("detected_at", { ascending: false }));
      return (data as AlertRow[]).map(toAlert);
    },

    async listActiveAlerts(organizationId, limit = 5) {
      const data = must(await client
        .from("alerts")
        .select("*")
        .eq("organization_id", organizationId)
        .eq("status", "active")
        .order("detected_at", { ascending: false })
        .limit(limit));
      return (data as AlertRow[]).map(toAlert);
    },

    async countActiveAlerts(organizationId) {
      const { count, error } = await client
        .from("alerts")
        .select("id", { count: "exact", head: true })
        .eq("organization_id", organizationId)
        .eq("status", "active");
      if (error) throw error;
      return count ?? 0;
    },

    async raiseAlert(organizationId, input) {
      if (input.sourceKey) {
        const existing = must(await client
          .from("alerts")
          .select("id")
          .eq("organization_id", organizationId)
          .eq("source_key", input.sourceKey)
          .eq("status", "active")
          .maybeSingle());
        if (existing) {
          const data = must(await client
            .from("alerts")
            .update({
              type: input.type,
              title: input.title,
              detail: input.detail,
              detected_at: new Date().toISOString(),
            })
            .eq("id", existing.id)
            .select()
            .single());
          return toAlert(data as AlertRow);
        }
      }
      const data = must(await client
        .from("alerts")
        .insert({
          id: shortId(),
          organization_id: organizationId,
          type: input.type,
          title: input.title,
          detail: input.detail,
          source_key: input.sourceKey ?? null,
        })
        .select()
        .single());
      return toAlert(data as AlertRow);
    },

    async updateAlert(id, patch, updatedBy) {
      const data = must(await client.from("alerts").update({
        ...patch,
        ...(patch.status ? { resolved_at: patch.status === "resolved" ? new Date().toISOString() : null,
          resolved_by: patch.status === "resolved" ? updatedBy ?? null : null } : {}),
      }).eq("id", id).select().single());
      return toAlert(data as AlertRow);
    },

    async resolveAlert(id, resolvedBy) {
      const data = must(await client
        .from("alerts")
        .update({
          status: "resolved",
          resolved_at: new Date().toISOString(),
          resolved_by: resolvedBy ?? null,
        })
        .eq("id", id)
        .select()
        .single());
      return toAlert(data as AlertRow);
    },

    async resolveAlertsByKey(organizationId, sourceKey) {
      must(await client
        .from("alerts")
        .update({
          status: "resolved",
          resolved_at: new Date().toISOString(),
          resolved_by: null,
        })
        .eq("organization_id", organizationId)
        .eq("source_key", sourceKey)
        .eq("status", "active"));
    },

    // --- AI usage ledger -----------------------------------------------------

    async recordAiUsage(rows) {
      if (rows.length === 0) return;
      const records = rows.map((r) => ({
        organization_id: r.organizationId,
        assistant_id: r.assistantId,
        conversation_id: r.conversationId ?? null,
        message_id: r.messageId ?? null,
        stage: r.stage,
        provider: r.provider,
        model_id: r.modelId,
        credential_kind: r.credentialKind ?? null,
        input_tokens: r.inputTokens,
        output_tokens: r.outputTokens,
        cache_read_tokens: r.cacheReadTokens ?? 0,
        cache_write_tokens: r.cacheWriteTokens ?? 0,
        // Attribution (#848): absent optionals normalize to null, matching
        // what the columns store, so the two implementations cannot disagree
        // about `undefined` vs `null`.
        member_id: r.spenders?.memberId ?? null,
        teammate_id: r.spenders?.teammateId ?? null,
        api_key_id: r.spenders?.apiKeyId ?? null,
        routine_id: r.spenders?.routineId ?? null,
        flow_id: r.spenders?.flowId ?? null,
        surface: r.surface ?? null,
        // Which pocket paid (#851). A row with no funding is a plan row, the
        // column's default and the only kind an open-source build writes.
        funding: r.funding ?? "plan",
        credits_micro: r.creditsMicro ?? null,
      }));
      const { error } = await client.from("ai_usage").insert(records);
      if (!error) return;
      if (!isSchemaLagError(error)) throw error;
      // One migration behind (20261028170000_ai_usage_cache_tokens): the
      // cache columns are measurement, the spend is not, so keep the spend.
      must(await client.from("ai_usage").insert(
        records.map(({ cache_read_tokens: _r, cache_write_tokens: _w, ...rest }) => rest)
      ));
    },

    async getOrgTokensUsedToday(organizationId) {
      const data = must(await client.rpc("org_ai_tokens_today", {
        p_organization_id: organizationId,
      }));
      return Number(data ?? 0);
    },

    async getOrgCostUsedToday(organizationId) {
      const data = must(await client.rpc("org_ai_usage_by_model_today", {
        p_organization_id: organizationId,
      }));
      const rows = (data ?? []) as {
        provider: Provider;
        model_id: string;
        input_tokens: number | string;
        output_tokens: number | string;
      }[];
      return rows.reduce(
        (sum, r) =>
          sum +
          estimateCostEur(
            r.provider,
            r.model_id,
            Number(r.input_tokens),
            Number(r.output_tokens)
          ),
        0
      );
    },

    async rollupUsageDaily(days = 2) {
      const data = must(await client.rpc("rollup_usage_daily", {
        p_days: days,
      }));
      return Number(data ?? 0);
    },

    async rollupUsageCatchUp(maxDays = 35) {
      const { data, error } = await client.rpc("rollup_usage_catch_up", {
        p_max_days: maxDays,
      });
      if (!error) return Number(data ?? 0);
      if (!isSchemaLagError(error)) throw error;
      // One migration behind: no state row to catch up from, so cover the
      // whole cap. The recompute is idempotent, so this only costs a scan.
      return this.rollupUsageDaily(maxDays);
    },

    async getOrgUsageDaily(organizationId, days = 30) {
      const data = must(await client.rpc("org_usage_daily", {
        p_organization_id: organizationId,
        p_days: days,
      }));
      const rows = (data ?? []) as {
        day: string;
        kind: UsageKind;
        credential_kind: UsageDailyRow["credentialKind"];
        provider: string | null;
        model_id: string | null;
        calls: number | string;
        input_tokens: number | string;
        output_tokens: number | string;
        units: number | string | null;
      }[];
      return rows.map((r) => ({
        // PostgREST serializes `date` as YYYY-MM-DD; some drivers hand back a
        // full ISO timestamp instead, keep only the day either way.
        day: String(r.day).slice(0, 10),
        kind: r.kind,
        credentialKind: r.credential_kind,
        provider: r.provider ?? "",
        modelId: r.model_id ?? "",
        calls: Number(r.calls),
        inputTokens: Number(r.input_tokens),
        outputTokens: Number(r.output_tokens),
        units: Number(r.units ?? 0),
      }));
    },

    async getOrgUsageMeters(organizationId, from, to) {
      const data = must(await client.rpc("org_usage_meters", {
        p_organization_id: organizationId,
        p_from: from,
        p_to: to,
      }));
      const rows = (data ?? []) as {
        resource: UsageMeterRow["resource"];
        credential_kind: UsageMeterRow["credentialKind"];
        provider: string | null;
        model_id: string | null;
        calls: number | string;
        input_tokens: number | string;
        output_tokens: number | string;
        units: number | string | null;
      }[];
      // bigint sums arrive as strings over PostgREST; a string here would make
      // every cap comparison downstream lexicographic.
      return rows.map((r) => ({
        resource: r.resource,
        credentialKind: r.credential_kind,
        provider: r.provider ?? "",
        modelId: r.model_id ?? "",
        calls: Number(r.calls),
        inputTokens: Number(r.input_tokens),
        outputTokens: Number(r.output_tokens),
        units: Number(r.units ?? 0),
      }));
    },

    async recordUsageEvents(events) {
      if (events.length === 0) return;
      must(await client.from("usage_events").insert(
        events.map((e) => ({
          organization_id: e.organizationId,
          operation: e.operation,
          unit: e.unit,
          status: e.status,
          quantity: e.quantity,
          member_id: e.spenders?.memberId ?? null,
          teammate_id: e.spenders?.teammateId ?? null,
          api_key_id: e.spenders?.apiKeyId ?? null,
          routine_id: e.spenders?.routineId ?? null,
          flow_id: e.spenders?.flowId ?? null,
          assistant_id: e.assistantId ?? null,
          conversation_id: e.conversationId ?? null,
          surface: e.surface ?? null,
        }))
      ));
    },

    async getOrgUsageEvents(organizationId, from, to) {
      const data = must(await client.rpc("org_usage_events", {
        p_organization_id: organizationId,
        p_from: from,
        p_to: to,
      }));
      const rows = (data ?? []) as {
        operation: UsageEventRow["operation"];
        unit: UsageEventRow["unit"];
        status: UsageEventRow["status"];
        quantity: number | string;
        calls: number | string;
      }[];
      return rows.map((r) => ({
        operation: r.operation,
        unit: r.unit,
        status: r.status,
        quantity: Number(r.quantity),
        calls: Number(r.calls),
      }));
    },

    async getOrgUsageSpenders(organizationId, from, to) {
      const data = must(await client.rpc("org_usage_spenders", {
        p_organization_id: organizationId,
        p_from: from,
        p_to: to,
      }));
      const rows = (data ?? []) as {
        member_id: string | null;
        teammate_id: string | null;
        api_key_id: string | null;
        routine_id: string | null;
        flow_id: string | null;
        assistant_id: string | null;
        surface: string | null;
        credential_kind: UsageSpenderRow["credentialKind"];
        provider: string | null;
        model_id: string | null;
        calls: number | string;
        input_tokens: number | string;
        output_tokens: number | string;
      }[];
      // The rollup keys absent identities as empty strings (null would make two
      // rows with the same absent spender distinct in a primary key), so the
      // seam maps them back: the domain's "nobody" is null, on both adapters.
      const id = (value: string | null): string | null => value || null;
      // bigint sums arrive as strings over PostgREST; a string here would make
      // every credit comparison downstream lexicographic.
      return rows.map((r) => ({
        spenders: {
          memberId: id(r.member_id),
          teammateId: id(r.teammate_id),
          apiKeyId: id(r.api_key_id),
          routineId: id(r.routine_id),
          flowId: id(r.flow_id),
        },
        assistantId: id(r.assistant_id),
        surface: id(r.surface) as UsageSpenderRow["surface"],
        credentialKind: r.credential_kind,
        provider: r.provider ?? "",
        modelId: r.model_id ?? "",
        calls: Number(r.calls),
        inputTokens: Number(r.input_tokens),
        outputTokens: Number(r.output_tokens),
        // Crawl telemetry carries no spender, so this read is model-only until
        // it does; a non-token unit cannot appear here.
        units: 0,
      }));
    },

    async listPublishedAvailabilityTargets(organizationId, limit = 200) {
      const { data, error } = await client.rpc("published_availability_targets", {
        p_organization_id: organizationId,
        p_limit: limit,
      });
      if (error) throw error;
      return (data ?? []).map(
        (row: { id: string; organization_id: string; title: string }) => ({
          id: row.id,
          organizationId: row.organization_id,
          title: row.title,
        }),
      );
    },
    async recordAssistantAvailability(checks) {
      if (checks.length) {
        const { error } = await client
          .from("assistant_availability_checks")
          .upsert(
            checks.map((c) => ({
              assistant_id: c.assistantId,
              organization_id: c.organizationId,
              checked_at: c.checkedAt,
              status: c.status,
              latency_ms: c.latencyMs,
              issue: c.issue,
            })),
            { onConflict: "assistant_id,slot", ignoreDuplicates: true },
          );
        if (error) throw error;
      }
      const { error } = await client
        .from("assistant_availability_checks")
        .delete()
        .lt("checked_at", new Date(Date.now() - 400 * 86400000).toISOString());
      if (error) throw error;
    },
    async getAssistantAvailability(organizationId, from, to) {
      const { data, error } = await client.rpc("org_assistant_availability", {
        p_organization_id: organizationId,
        p_from: from,
        p_to: to,
      });
      if (error) throw error;
      return (data ?? []).map(
        (row: {
          assistant_id: string;
          day: string;
          status: AssistantAvailabilityFact["status"];
          issue: AssistantAvailabilityFact["issue"];
          checks: number | string;
          last_checked_at: string;
        }) => ({
          assistantId: row.assistant_id,
          day: row.day,
          status: row.status,
          issue: row.issue,
          checks: Number(row.checks),
          lastCheckedAt: row.last_checked_at,
        }),
      );
    },
    async getModerationCounts(organizationId, from, to, assistantId) {
      const result = await client.rpc("get_moderation_counts", { p_organization_id: organizationId, p_from: from, p_to: to, p_assistant_id: assistantId || null });
      if (result.error && isSchemaLagError(result.error)) return null;
      const data = must(result) as { visitors?: number; answers?: number };
      return { visitors: Number(data.visitors ?? 0), answers: Number(data.answers ?? 0) };
    },

    async getOrgDashboardFacts(organizationId, from, to) {
      const args = { p_organization_id: organizationId, p_from: from, p_to: to };
      // Four independent reads over the same window; none depends on another.
      const [usage, turns, verdicts, conversations] = await Promise.all([
        client.rpc("org_dashboard_usage", args),
        client.rpc("org_dashboard_turns", args),
        client.rpc("org_dashboard_verdicts", args),
        client.rpc("org_dashboard_conversations", args),
      ]);
      for (const result of [usage, turns, verdicts, conversations]) {
        if (result.error) throw result.error;
      }
      // bigint sums arrive as strings over PostgREST, so every count is
      // coerced here rather than trusted to be a number downstream.
      const n = (value: number | string | null): number => Number(value ?? 0);
      return {
        usage: ((usage.data ?? []) as {
          day: string;
          surface: string | null;
          stage: string;
          provider: string | null;
          model_id: string | null;
          assistant_id: string | null;
          calls: number | string;
          input_tokens: number | string;
          output_tokens: number | string;
        }[]).map((r) => ({
          day: r.day,
          surface: (r.surface || null) as DashboardFacts["usage"][number]["surface"],
          stage: r.stage as DashboardFacts["usage"][number]["stage"],
          provider: r.provider ?? "",
          modelId: r.model_id ?? "",
          assistantId: r.assistant_id || null,
          calls: n(r.calls),
          inputTokens: n(r.input_tokens),
          outputTokens: n(r.output_tokens),
        })),
        turns: ((turns.data ?? []) as {
          day: string;
          surface: string | null;
          assistant_id: string | null;
          status: "succeeded" | "failed";
          flow_name: string | null;
          error_class: string | null;
          latency_bucket: number | string;
          turns: number | string;
          duration_ms: number | string | null;
          tool_calls: number | string | null;
        }[]).map((r) => ({
          day: r.day,
          surface: (r.surface || null) as DashboardFacts["turns"][number]["surface"],
          assistantId: r.assistant_id || null,
          status: r.status,
          flowName: r.flow_name || null,
          errorClass: r.error_class || null,
          latencyBucket: n(r.latency_bucket),
          turns: n(r.turns),
          durationMs: n(r.duration_ms),
          toolCalls: n(r.tool_calls),
        })),
        verdicts: ((verdicts.data ?? []) as {
          day: string;
          assistant_id: string | null;
          verdict: "pass" | "fail";
          count: number | string;
        }[]).map((r) => ({
          day: r.day,
          assistantId: r.assistant_id || null,
          verdict: r.verdict,
          count: n(r.count),
        })),
        conversations: ((conversations.data ?? []) as {
          day: string;
          assistant_id: string;
          escalated: boolean;
          conversations: number | string;
        }[]).map((r) => ({
          day: r.day,
          assistantId: r.assistant_id,
          escalated: r.escalated,
          conversations: n(r.conversations),
        })),
      };
    },

    async recordRuntimeEvent(event) {
      const row = {
        organization_id: event.organizationId,
        assistant_id: event.assistantId ?? null,
        conversation_id: event.conversationId ?? null,
        message_id: event.messageId ?? null,
        kind: event.kind,
        status: event.status,
        surface: event.surface ?? null,
        provider: event.provider ?? null,
        model_id: event.modelId ?? null,
        credential_kind: event.credentialKind ?? null,
        flow_id: event.flowId ?? null,
        flow_name: event.flowName ?? null,
        input_tokens: event.inputTokens ?? 0,
        output_tokens: event.outputTokens ?? 0,
        duration_ms: event.durationMs ?? null,
        tool_calls: event.toolCalls ?? 0,
        retrieval_count: event.retrievalCount ?? 0,
        crawler_provider: event.crawlerProvider ?? null,
        page_count: event.pageCount ?? null,
        error_class: event.errorClass ?? null,
        error_message: event.errorMessage ?? null,
        outcome: event.outcome ?? null,
        trace_id: event.traceId ?? null,
        span_id: event.spanId ?? null,
      };
      const full = event.timings ? { ...row, timings: event.timings } : row;
      const result = await client.from("runtime_events").insert(full);
      if (!result.error) return;
      if (!isSchemaLagError(result.error)) throw result.error;
      // One migration behind (20261021120000 timings, 20261028171000 outcome),
      // PostgREST refuses the whole row, so the event is written without the
      // newer columns rather than lost (#1112).
      const { outcome: _outcome, ...withoutOutcome } = row;
      must(await client.from("runtime_events").insert(withoutOutcome));
    },

    async recordObjectAccess(event) {
      must(await client.from("object_access_events").insert({
        organization_id: event.organizationId,
        actor_kind: event.actorKind,
        actor_id: event.actorId ?? null,
        object_kind: event.objectKind,
        object_path: event.objectPath,
        source_id: event.sourceId ?? null,
        result: event.result,
        bytes: event.bytes ?? null,
        ip: event.ip ?? null,
        user_agent: event.userAgent ?? null,
        request_id: event.requestId ?? null,
      }));
    },

    async listObjectAccessEvents(organizationId, options) {
      const limit = options?.limit ?? 100;
      const offset = options?.offset ?? 0;
      let query = client
        .from("object_access_events")
        .select("*")
        .eq("organization_id", organizationId)
        .order("created_at", { ascending: false })
        // `now()` is transaction time, so two rows can share `created_at`;
        // the id tie-break is what makes a paged read stable across pages.
        .order("id", { ascending: false })
        .range(offset, offset + limit - 1);
      if (options?.objectPath) query = query.eq("object_path", options.objectPath);
      if (options?.sinceIso) query = query.gte("created_at", options.sinceIso);
      const data = must(await query);
      return (data ?? []).map((row) => ({
        id: String(row.id),
        organizationId: String(row.organization_id),
        actorKind: row.actor_kind,
        actorId: row.actor_id ?? null,
        objectKind: row.object_kind,
        objectPath: String(row.object_path),
        sourceId: row.source_id ?? null,
        result: row.result,
        bytes: row.bytes === null || row.bytes === undefined ? null : Number(row.bytes),
        ip: row.ip ?? null,
        userAgent: row.user_agent ?? null,
        requestId: row.request_id ?? null,
        createdAt: String(row.created_at),
      }));
    },

    async purgeExpiredFlowRuns(cutoffIso, limit = 5000) {
      const { data, error } = await client.rpc("purge_expired_flow_runs", { p_cutoff: cutoffIso, p_limit: limit });
      if (error) {
        if (isSchemaLagError(error)) return 0;
        throw error;
      }
      return (data as number) ?? 0;
    },

    async raiseResponseTargetNotices(organizationId, now, limit = 200) {
      const { data, error } = await client.rpc("raise_response_target_notices", {
        p_org: organizationId,
        p_now: now,
        p_limit: limit,
      });
      // One migration behind (20261228133000): nobody is told yet.
      if (error && isSchemaLagError(error)) return 0;
      if (error) throw error;
      return (data as number) ?? 0;
    },

    async markMemberNotificationsEmailed(ids, at) {
      if (!ids.length) return;
      const { error } = await client.from("member_notifications").update({ emailed_at: at }).in("id", ids);
      if (error) throw error;
    },

    async purgeExpiredMemberNotifications(cutoffIso, limit = 5000) {
      const data = must(await client.rpc("purge_expired_member_notifications", {
        p_cutoff: cutoffIso,
        p_limit: limit,
      }));
      return (data as number) ?? 0;
    },

    async purgeDeletedTaskComments(cutoffIso, limit = 5000) {
      const { data, error } = await client.rpc("purge_deleted_task_comments", {
        p_cutoff: cutoffIso,
        p_limit: limit,
      });
      // One migration behind (20261009170000): nothing swept yet.
      if (error && isSchemaLagError(error)) return 0;
      if (error) throw error;
      return (data as number) ?? 0;
    },

    async purgeDeletedConversationNotes(cutoffIso, limit = 5000) {
      const { data, error } = await client.rpc("purge_deleted_conversation_notes", {
        p_cutoff: cutoffIso,
        p_limit: limit,
      });
      // One migration behind (20261227130000): nothing swept yet.
      if (error && isSchemaLagError(error)) return 0;
      if (error) throw error;
      return (data as number) ?? 0;
    },

    async purgeExpiredObjectAccessEvents(cutoffIso) {
      const data = must(await client.rpc("purge_expired_object_access_events", {
        p_cutoff: cutoffIso,
      }));
      return (data as number) ?? 0;
    },

    async recordRetentionSweep(event) {
      must(await client.from("retention_sweep_events").insert({
        organization_id: event.organizationId,
        policy: event.policy,
        retention_days: event.retentionDays,
        cutoff: event.cutoff,
        deleted: event.deleted ?? null,
        error: event.error ?? null,
      }));
    },

    async getOrgBudget(organizationId) {
      const data = must(await client
        .from("org_budgets")
        .select("*")
        .eq("organization_id", organizationId)
        .maybeSingle());
      if (!data) return null;
      const row = data as {
        organization_id: string;
        daily_token_limit: number | string | null;
        daily_euro_limit_cents: number | string | null;
        enforcement: "notify" | "block";
      };
      return {
        organizationId: row.organization_id,
        dailyTokenLimit:
          row.daily_token_limit == null ? null : Number(row.daily_token_limit),
        dailyEuroLimit:
          row.daily_euro_limit_cents == null
            ? null
            : Number(row.daily_euro_limit_cents) / 100,
        enforcement: row.enforcement,
      };
    },

    async setOrgBudget(organizationId, input) {
      const data = must(await client
        .from("org_budgets")
        .upsert(
          {
            organization_id: organizationId,
            daily_token_limit: input.dailyTokenLimit,
            daily_euro_limit_cents:
              input.dailyEuroLimit == null
                ? null
                : Math.round(input.dailyEuroLimit * 100),
            enforcement: input.enforcement,
            updated_at: new Date().toISOString(),
          },
          { onConflict: "organization_id" }
        )
        .select()
        .single());
      const row = data as {
        organization_id: string;
        daily_token_limit: number | string | null;
        daily_euro_limit_cents: number | string | null;
        enforcement: "notify" | "block";
      };
      return {
        organizationId: row.organization_id,
        dailyEuroLimit:
          row.daily_euro_limit_cents == null
            ? null
            : Number(row.daily_euro_limit_cents) / 100,
        dailyTokenLimit:
          row.daily_token_limit == null ? null : Number(row.daily_token_limit),
        enforcement: row.enforcement,
      };
    },

    async reserveOrgBudget(input) {
      const data = must(await client.rpc("reserve_org_budget", {
        p_organization_id: input.organizationId,
        p_max_tokens: input.maxTokens,
        p_max_eur: input.maxEur,
        p_observed_cost_eur: input.observedCostEur,
        p_now: input.now,
        p_expires_at: input.expiresAt,
      }));
      return typeof data === "string" ? data : null;
    },

    async acquireTurnConcurrency(input) {
      const data = must(await client.rpc("acquire_turn_concurrency", {
        p_scope_keys: input.scopes.map((scope) => scope.key),
        p_limits: input.scopes.map((scope) => scope.limit),
        p_now: input.now,
        p_expires_at: input.expiresAt,
      }));
      return typeof data === "string" ? data : null;
    },

    async releaseTurnConcurrency(leaseId) {
      const data = must(await client.rpc("release_turn_concurrency", {
        p_lease_id: leaseId,
      }));
      return data === true;
    },

    async settleOrgBudgetReservation(id, rows) {
      const { data, error } = await client.rpc(
        "settle_org_budget_reservation",
        { p_id: id, p_rows: rows }
      );
      if (error) {
        if (!isSchemaLagError(error)) throw error;
        // One-migration-behind fallback: persist usage first, then release the
        // old four-argument reservation. The old schema has no atomic settle.
        await this.recordAiUsage(rows);
        const actualTokens = rows.reduce(
          (sum, row) => sum + row.inputTokens + row.outputTokens,
          0,
        );
        const actualEur = rows.reduce(
          (sum, row) =>
            sum +
            estimateCostEur(
              row.provider,
              row.modelId,
              row.inputTokens,
              row.outputTokens,
            ),
          0,
        );
        const released = must(await client.rpc(
          "release_org_budget_reservation",
          {
            p_id: id,
            p_actual_tokens: actualTokens,
            p_actual_eur: actualEur,
            p_now: new Date().toISOString(),
          },
        ));
        return released === true;
      }
      return data === true;
    },

    async releaseOrgBudgetReservation(id) {
      let { data, error } = await client.rpc(
        "release_org_budget_reservation",
        { p_id: id }
      );
      if (error && isSchemaLagError(error)) {
        ({ data, error } = await client.rpc("release_org_budget_reservation", {
          p_id: id,
          p_actual_tokens: 0,
          p_actual_eur: 0,
          p_now: new Date().toISOString(),
        }));
      }
      if (error) throw error;
      return data === true;
    },

    // --- Standing goals -------------------------------------------------------

    async createAssistantGoal(assistantId, input) {
      const assistant = must(await client
        .from("assistants")
        .select("organization_id")
        .eq("id", assistantId)
        .single());
      const { count, error: countError } = await client
        .from("assistant_goals")
        .select("id", { count: "exact", head: true })
        .eq("assistant_id", assistantId);
      if (countError) throw countError;
      if ((count ?? 0) >= ASSISTANT_GOAL_CAP) {
        throw new Error(
          `This assistant already has ${ASSISTANT_GOAL_CAP} goals, remove one first.`
        );
      }
      return supabaseTable(client, "assistantGoals").insert({
        organizationId: (assistant as { organization_id: string })
          .organization_id,
        assistantId,
        question: input.question,
        expectations: input.expectations,
      });
    },

    async claimDueAssistantGoals({ dueBefore, limit }) {
      const data = must(await client.rpc("claim_due_assistant_goals", {
        p_due_before: dueBefore,
        p_limit: limit,
      }));
      return ((data ?? []) as GoalRow[]).map(toGoal);
    },

    // --- Answer verification --------------------------------------------------

    async claimUnverifiedAnswers({ limit, staleBefore }) {
      const data = must(await client.rpc("claim_unverified_answers", {
        p_limit: limit,
        p_stale_before: staleBefore,
      }));
      return ((data ?? []) as {
        message_id: string;
        conversation_id: string;
        assistant_id: string;
        organization_id: string;
        flow_id: string | null;
        flow_name: string | null;
        content: unknown[];
        question: string | null;
        created_at: string;
      }[]).map((row) => ({
        messageId: row.message_id,
        conversationId: row.conversation_id,
        assistantId: row.assistant_id,
        organizationId: row.organization_id,
        flowId: row.flow_id,
        flowName: row.flow_name,
        content: row.content ?? [],
        question: row.question,
        createdAt: row.created_at,
      }));
    },

    async releaseAnswerVerifierClaim(messageId) {
      must(await client
        .from("answer_verifier_claims")
        .delete()
        .eq("message_id", messageId));
    },

    async recordAnswerVerdict(input) {
      const { error } = await client.from("answer_verdicts").insert({
        message_id: input.messageId,
        organization_id: input.organizationId,
        assistant_id: input.assistantId,
        flow_id: input.flowId,
        verdict: input.verdict,
        reason: input.reason,
        model_id: input.modelId,
      });
      if (error) {
        // 23505 = unique violation: already verified, idempotent skip.
        if ((error as { code?: string }).code === "23505") return false;
        throw error;
      }
      return true;
    },

    // --- Flow trust ledger -----------------------------------------------------

    async listTrustSignals({ limit }) {
      const data = must(await client.rpc("list_trust_signals", {
        p_limit: limit,
      }));
      return ((data ?? []) as {
        organization_id: string;
        assistant_id: string;
        flow_id: string;
        message_id: string;
        pass: boolean;
        reason: string;
        created_at: string;
      }[]).map((row) => ({
        organizationId: row.organization_id,
        assistantId: row.assistant_id,
        flowId: row.flow_id,
        messageId: row.message_id,
        pass: row.pass,
        reason: row.reason,
        createdAt: row.created_at,
      }));
    },

    async upsertFlowTrust(input) {
      const existing = must(await client
        .from("flow_trust")
        .select("tier")
        .eq("assistant_id", input.assistantId)
        .eq("flow_id", input.flowId)
        .maybeSingle());
      const previousTier =
        ((existing as { tier?: "auto" | "queue" | "watch" } | null)?.tier ??
          null);
      must(await client.from("flow_trust").upsert(
        {
          assistant_id: input.assistantId,
          flow_id: input.flowId,
          organization_id: input.organizationId,
          runs: input.runs,
          passes: input.passes,
          tier: input.tier,
          previous_tier: previousTier,
          computed_at: new Date().toISOString(),
        },
        { onConflict: "assistant_id,flow_id" }
      ));
      return { previousTier };
    },

    async listFlowTrust(assistantId) {
      const data = must(await client
        .from("flow_trust")
        .select("*")
        .eq("assistant_id", assistantId));
      return ((data ?? []) as FlowTrustRow[]).map(toFlowTrust);
    },

    async getFlowTrust(assistantId, flowId) {
      const data = must(await client
        .from("flow_trust")
        .select("*")
        .eq("assistant_id", assistantId)
        .eq("flow_id", flowId)
        .maybeSingle());
      return data ? toFlowTrust(data as FlowTrustRow) : null;
    },

    async recordFlowTrustEvent(input) {
      must(await client.from("flow_trust_events").insert({
        organization_id: input.organizationId,
        assistant_id: input.assistantId,
        flow_id: input.flowId,
        from_tier: input.fromTier,
        to_tier: input.toTier,
        runs: input.runs,
        passes: input.passes,
      }));

      // Capped retention: drop everything older than the newest N per flow.
      const stale = must(await client
        .from("flow_trust_events")
        .select("id")
        .eq("assistant_id", input.assistantId)
        .eq("flow_id", input.flowId)
        .order("created_at", { ascending: false })
        .range(FLOW_TRUST_EVENT_RETENTION, FLOW_TRUST_EVENT_RETENTION + 199));
      const staleIds = ((stale ?? []) as { id: string }[]).map((r) => r.id);
      if (staleIds.length > 0) {
        must(await client
          .from("flow_trust_events")
          .delete()
          .in("id", staleIds));
      }
    },

    // --- Compost loop ----------------------------------------------------------

    async claimDueCompostAssistants({ dueBefore, staleBefore, limit }) {
      const data = must(await client.rpc("claim_due_compost_assistants", {
        p_due_before: dueBefore,
        p_stale_before: staleBefore,
        p_limit: limit,
      }));
      return ((data ?? []) as {
        assistant_id: string;
        organization_id: string;
        last_run_at: string | null;
      }[]).map((row) => ({
        assistantId: row.assistant_id,
        organizationId: row.organization_id,
        lastRunAt: row.last_run_at,
      }));
    },

    async getCompostDigest(assistantId, since) {
      const [verdicts, messages, escalated, goals, trust] = await Promise.all([
        client
          .from("answer_verdicts")
          .select("message_id, reason")
          .eq("assistant_id", assistantId)
          .eq("verdict", "fail")
          .gte("created_at", since),
        client
          .from("messages")
          .select("id, conversation_id, content, feedback, conversations!inner(assistant_id)")
          .eq("conversations.assistant_id", assistantId)
          .eq("role", "assistant")
          .gte("created_at", since),
        client
          .from("conversations")
          .select("id", { count: "exact", head: true })
          .eq("assistant_id", assistantId)
          .eq("metadata->>escalated", "true")
          .gte("updated_at", since),
        client
          .from("assistant_goals")
          .select("question, last_detail")
          .eq("assistant_id", assistantId)
          .eq("last_result", "fail")
          .gte("last_run_at", since),
        // Demotions come from the append-only event ledger, not the nightly
        // snapshot, so a demotion mid-window still counts even if a later
        // materialization overwrote the snapshot back to a higher tier.
        client
          .from("flow_trust_events")
          .select("flow_id, runs, passes")
          .eq("assistant_id", assistantId)
          .eq("to_tier", "watch")
          .in("from_tier", ["auto", "queue"])
          .gte("created_at", since),
      ]);
      for (const r of [verdicts, messages, escalated, goals, trust]) {
        if (r.error) throw r.error;
      }

      const messageRows = (messages.data ?? []) as {
        id: string;
        conversation_id: string;
        content: { type?: string; action?: string; text?: string }[];
        feedback: number;
      }[];
      const conversationByMessage = new Map(
        messageRows.map((m) => [m.id, m.conversation_id])
      );

      return {
        failedVerdicts: ((verdicts.data ?? []) as {
          message_id: string;
          reason: string;
        }[]).map((v) => ({
          messageId: v.message_id,
          conversationId: conversationByMessage.get(v.message_id) ?? "",
          reason: v.reason,
        })),
        thumbsDown: messageRows
          .filter((m) => m.feedback === -1)
          .map((m) => ({
            messageId: m.id,
            conversationId: m.conversation_id,
            text: m.content.find((p) => p.type === "text")?.text ?? "",
          })),
        escalatedConversations: escalated.count ?? 0,
        refusals: messageRows.filter((m) =>
          m.content.some((p) => p.type === "text" && p.action === "refusal")
        ).length,
        goalViolations: ((goals.data ?? []) as {
          question: string;
          last_detail: string | null;
        }[]).map((g) => ({ question: g.question, detail: g.last_detail ?? "" })),
        demotedFlows: ((trust.data ?? []) as {
          flow_id: string;
          runs: number;
          passes: number;
        }[]).map((t) => ({ flowId: t.flow_id, runs: t.runs, passes: t.passes })),
      };
    },

    async recordCompostRun(input) {
      must(await client.from("compost_runs").insert({
        assistant_id: input.assistantId,
        organization_id: input.organizationId,
        window_start: input.windowStart,
        window_end: input.windowEnd,
        proposals: input.proposals,
        clean: input.clean,
      }));
    },

    async setCompostOptOut(organizationId, optOut) {
      must(await client
        .from("organizations")
        .update({ compost_opt_out: optOut })
        .eq("id", organizationId));
    },

    async getCompostOptOut(organizationId) {
      const data = must(await client
        .from("organizations")
        .select("compost_opt_out")
        .eq("id", organizationId)
        .maybeSingle());
      return (data as { compost_opt_out?: boolean } | null)?.compost_opt_out ?? false;
    },

    async setPersonalAiSubscriptionsAllowed(organizationId, allowed) {
      must(await client
        .from("organizations")
        .update({ allow_personal_ai_subscriptions: allowed })
        .eq("id", organizationId));
    },

    async getPersonalAiSubscriptionsAllowed(organizationId) {
      const data = must(await client
        .from("organizations")
        .select("allow_personal_ai_subscriptions")
        .eq("id", organizationId)
        .maybeSingle());
      return (
        (data as { allow_personal_ai_subscriptions?: boolean } | null)
          ?.allow_personal_ai_subscriptions ?? false
      );
    },

    async recordAssistantGoalRun(goalId, input) {
      const goal = must(await client
        .from("assistant_goals")
        .select("organization_id")
        .eq("id", goalId)
        .single());
      const organizationId = (goal as { organization_id: string })
        .organization_id;

      must(await client.from("assistant_goal_runs").insert({
        goal_id: goalId,
        organization_id: organizationId,
        pass: input.pass,
        detail: input.detail,
        duration_ms: input.durationMs,
      }));

      must(await client
        .from("assistant_goals")
        .update({
          last_run_at: new Date().toISOString(),
          last_result: input.pass ? "pass" : "fail",
          last_detail: input.detail || null,
        })
        .eq("id", goalId));

      // Capped retention: drop everything older than the newest N runs.
      const stale = must(await client
        .from("assistant_goal_runs")
        .select("id")
        .eq("goal_id", goalId)
        .order("ran_at", { ascending: false })
        .range(GOAL_RUN_RETENTION, GOAL_RUN_RETENTION + 199));
      const staleIds = ((stale ?? []) as { id: string }[]).map((r) => r.id);
      if (staleIds.length > 0) {
        must(await client
          .from("assistant_goal_runs")
          .delete()
          .in("id", staleIds));
      }
    },

    // --- Local-connector relay (service-role only) ----------------------------

    async consumeLocalConnectorPairing({ codeHash, origin, now }) {
      // One-time consumption as a single compare-and-set: only an unused,
      // unexpired pairing matching the code + origin can flip to used.
      const data = must(await client
        .from("local_connector_pairings")
        .update({ used_at: now })
        .eq("code_hash", codeHash)
        .eq("origin", origin)
        .is("used_at", null)
        .gt("expires_at", now)
        .select()
        .maybeSingle());
      return data
        ? (rowToDomain(data as Record<string, unknown>) as unknown as LocalConnectorPairing)
        : null;
    },

    async listFreshLocalConnectorDevices(input) {
      let query = client
        .from("local_connector_devices")
        .select("*")
        .eq("organization_id", input.organizationId)
        .eq("user_id", input.userId)
        .eq("origin", input.origin)
        .is("revoked_at", null)
        .gte("last_seen_at", input.seenAfter)
        .order("last_seen_at", { ascending: false });
      if (input.limit !== undefined) query = query.limit(input.limit);
      const data = must(await query);
      return ((data ?? []) as Array<Record<string, unknown>>).map(
        (row) => rowToDomain(row) as unknown as LocalConnectorDevice
      );
    },

    async claimNextLocalInferenceJob({ deviceId, now, sweep = true }) {
      // A server request may disappear after the connector has claimed its
      // job. Expired work is swept on claim so prompts cannot linger, but
      // not on every claim: at the 1s hot poll rate this DELETE was the
      // single most executed statement in the database and deleted nothing
      // almost every time. The relay gates it to the heartbeat cadence.
      if (sweep) {
        must(await client
          .from("local_inference_jobs")
          .delete()
          .eq("device_id", deviceId)
          .lt("expires_at", now));
      }
      const pending = must(await client
        .from("local_inference_jobs")
        .select("id")
        .eq("device_id", deviceId)
        .eq("status", "pending")
        .gt("expires_at", now)
        .order("created_at", { ascending: true })
        .limit(1)
        .maybeSingle());
      if (!pending) return null;
      // CAS pending → claimed: a concurrent claimer loses and gets null.
      const claimed = must(await client
        .from("local_inference_jobs")
        .update({ status: "claimed", claimed_at: now })
        .eq("id", pending.id)
        .eq("status", "pending")
        .select()
        .maybeSingle());
      return claimed
        ? (rowToDomain(claimed as Record<string, unknown>) as unknown as LocalInferenceJob)
        : null;
    },

    async completeLocalInferenceJob(input) {
      const failed = Boolean(input.error);
      const data = must(await client
        .from("local_inference_jobs")
        .update({
          status: failed ? "failed" : "completed",
          result: input.result ?? null,
          error: input.error ?? null,
          completed_at: input.now,
        })
        .eq("id", input.jobId)
        .eq("device_id", input.deviceId)
        .eq("status", "claimed")
        .select("id")
        .maybeSingle());
      return Boolean(data);
    },

    // --- Platform settings (single row, service-role only) --------------------

    async getPlatformSystemPromptOverride() {
      const data = must(await client
        .from("platform_settings")
        .select("system_prompt")
        .eq("id", "default")
        .maybeSingle());
      return ((data as { system_prompt?: string } | null)?.system_prompt ?? "");
    },

    async setPlatformSystemPrompt(prompt, updatedBy) {
      must(await client.from("platform_settings").upsert(
        {
          id: "default",
          system_prompt: prompt,
          updated_by: updatedBy,
          updated_at: new Date().toISOString(),
        },
        { onConflict: "id" }
      ));
    },

    async listPlatformEvalModels() {
      const data = must(await client.from("platform_eval_models")
        .select("*")
        .order("provider")
        .order("label"));
      return (data ?? []).map((row) => ({
        provider: row.provider,
        modelId: row.model_id,
        ...(row.context_window ? { contextWindow: Number(row.context_window) } : {}),
        label: row.label,
        inputEurPerMillion: Number(row.input_eur_per_million),
        outputEurPerMillion: Number(row.output_eur_per_million),
        addedBy: row.added_by,
        createdAt: row.created_at,
      }));
    },

    async addPlatformEvalModel(model) {
      must(await client.from("platform_eval_models").insert({
        provider: model.provider,
        model_id: model.modelId,
        ...(model.contextWindow !== undefined ? { context_window: model.contextWindow } : {}),
        label: model.label,
        input_eur_per_million: model.inputEurPerMillion,
        output_eur_per_million: model.outputEurPerMillion,
        added_by: model.addedBy,
        created_at: model.createdAt,
      }));
    },

    async removePlatformEvalModel(provider, modelId) {
      must(await client.from("platform_eval_models")
        .delete()
        .eq("provider", provider)
        .eq("model_id", modelId));
    },

    // --- Skills (reusable prompt templates) ----------------------------------
    // Plain CRUD moved to `table("skills")` (ADR-0016 stage 3); the delete
    // stays named because it carries cascade semantics (assistant_skills).

    async deleteSkill(id) {
      must(await client.from("skills").delete().eq("id", id));
    },

    async listAssistantSkills(assistantId) {
      const data = must(await client
        .from("assistant_skills")
        .select("position, skills(*)")
        .eq("assistant_id", assistantId)
        .order("position", { ascending: true }));
      return (data as unknown as Array<{ position: number; skills: SkillRow }>)
        .filter((row) => row.skills)
        .map((row) => toSkill(row.skills));
    },

    async setAssistantSkills(assistantId, skillIds) {
      const { error } = await client.rpc("set_assistant_skills", {
        p_assistant_id: assistantId,
        p_skill_ids: skillIds,
      });
      if (!error) return;
      if (!isSchemaLagError(error)) throw error;
      must(await client
        .from("assistant_skills")
        .delete()
        .eq("assistant_id", assistantId));
      if (skillIds.length === 0) return;
      must(await client.from("assistant_skills").insert(
        skillIds.map((skillId, position) => ({
          assistant_id: assistantId,
          skill_id: skillId,
          position,
        })),
      ));
    },

    // --- Long-term memories (#664) ---------------------------------------

    async getMemoryEnabled(organizationId) {
      const data = must(await client
        .from("organizations")
        .select("memory_enabled")
        .eq("id", organizationId)
        .maybeSingle());
      return Boolean((data as { memory_enabled?: boolean } | null)?.memory_enabled);
    },

    async setMemoryEnabled(organizationId, enabled) {
      must(await client
        .from("organizations")
        .update({ memory_enabled: enabled })
        .eq("id", organizationId));
    },

    async upsertMemories(subject, items) {
      const { organizationId, subjectId } = subject;
      const existingRows = must(await client
        .from("memories")
        .select("text")
        .eq("organization_id", organizationId)
        .eq("subject_id", subjectId));
      const existing = new Set(
        (existingRows as Array<{ text: string }>).map((r) => r.text)
      );

      // Explicit monotonic created_at stamps keep intra-batch order
      // deterministic for newest-first listing and drop-oldest capping.
      const rows: Array<Record<string, unknown>> = [];
      for (const item of items) {
        const text = item.text.trim();
        if (!text || existing.has(text)) continue;
        existing.add(text);
        rows.push({
          id: shortId(),
          organization_id: organizationId,
          subject_id: subjectId,
          text,
          embedding: item.embedding,
          conversation_id: item.conversationId ?? null,
          created_at: new Date(monotonicNow()).toISOString(),
        });
      }
      let inserted = 0;
      if (rows.length > 0) {
        const data = must(await client
          .from("memories")
          .insert(rows)
          .select("id"));
        inserted = data?.length ?? 0;
      }

      // Cap enforcement: drop the oldest rows beyond the per-subject cap.
      const overflow = must(await client
        .from("memories")
        .select("id")
        .eq("organization_id", organizationId)
        .eq("subject_id", subjectId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false })
        .range(MEMORIES_PER_SUBJECT_CAP, MEMORIES_PER_SUBJECT_CAP + 999));
      const staleIds = (overflow as Array<{ id: string }>).map((r) => r.id);
      if (staleIds.length > 0) {
        must(await client.from("memories").delete().in("id", staleIds));
      }
      return inserted;
    },

    async listMemories({ organizationId, subjectId }) {
      const data = must(await client
        .from("memories")
        .select("id, organization_id, subject_id, text, conversation_id, created_at")
        .eq("organization_id", organizationId)
        .eq("subject_id", subjectId)
        .order("created_at", { ascending: false })
        .order("id", { ascending: false }));
      return (data as MemoryRow[]).map(toMemory);
    },

    async deleteMemory(id) {
      must(await client.from("memories").delete().eq("id", id));
    },

    async getMemory(id) {
      const data = must(await client
        .from("memories")
        .select("id, organization_id, subject_id, text, conversation_id, created_at")
        .eq("id", id)
        .maybeSingle());
      return data ? toMemory(data as MemoryRow) : null;
    },

    async listMemorySubjects(organizationId) {
      const data = must(await client
        .from("memories")
        .select("subject_id, created_at")
        .eq("organization_id", organizationId));
      const bySubject = new Map<string, { count: number; last: string }>();
      for (const row of data as Array<{ subject_id: string; created_at: string }>) {
        const entry = bySubject.get(row.subject_id);
        if (!entry) {
          bySubject.set(row.subject_id, { count: 1, last: row.created_at });
        } else {
          entry.count += 1;
          if (row.created_at > entry.last) entry.last = row.created_at;
        }
      }
      if (bySubject.size === 0) return [];

      // Latest SSO conversation per subject carries the identity-claim value.
      const convRows = must(await client
        .from("conversations")
        .select("subject_id, metadata, created_at, assistants!inner(organization_id)")
        .eq("assistants.organization_id", organizationId)
        .eq("subject_type", "sso")
        .in("subject_id", [...bySubject.keys()])
        .order("created_at", { ascending: false }));
      const claims = new Map<string, string>();
      for (const row of convRows as Array<{
        subject_id: string;
        metadata: ConversationMetadata | null;
      }>) {
        if (claims.has(row.subject_id)) continue;
        const value = row.metadata?.ssoClaimValue;
        if (value) claims.set(row.subject_id, value);
      }

      return [...bySubject.entries()]
        .map(([subjectId, entry]) => ({
          subjectId,
          claimValue: claims.get(subjectId) ?? null,
          memoryCount: entry.count,
          lastMemoryAt: entry.last,
        }))
        .sort((a, b) => (a.lastMemoryAt > b.lastMemoryAt ? -1 : 1));
    },

    async listMemorySubjectsPage(organizationId, input) {
      const limit = clampPageLimit(input.limit);
      const [afterLastMemoryAt, afterSubjectId] = input.cursor
        ? decodeMemorySubjectCursor(input.cursor)
        : [null, null];
      const data = must(await client.rpc("list_memory_subjects_page", {
        p_organization_id: organizationId,
        p_after_last_memory_at: afterLastMemoryAt,
        p_after_subject_id: afterSubjectId,
        p_limit: limit + 1,
      }));
      const mapped = ((data ?? []) as Array<Record<string, unknown>>).map(
        (row): MemorySubjectSummary => ({
          subjectId: row.subject_id as string,
          claimValue: (row.claim_value as string | null) ?? null,
          memoryCount: Number(row.memory_count ?? 0),
          lastMemoryAt: row.last_memory_at as string,
        })
      );
      return finalizePage(mapped, limit, (last) =>
        JSON.stringify([last.lastMemoryAt, last.subjectId])
      );
    },

    async deleteSubjectMemories({ organizationId, subjectId }) {
      must(await client.rpc("erase_subject_memories", {
        p_organization_id: organizationId,
        p_subject_id: subjectId,
      }));
    },

    async searchMemories({ organizationId, subjectId }, query) {
      const limit = query.limit ?? 5;
      type MemoryRow = { id: string; text: string; similarity: number };

      // Lexical search: also the safety net for vector search, since memories
      // written while no embedding key was configured have NULL embeddings
      // and are invisible to match_memories.
      const lexicalSearch = async (): Promise<MemoryRow[]> => {
        const tokens = lexicalTokens(query.text, 5);
        if (tokens.length === 0) return [];
        const data = must(await client
          .from("memories")
          .select("id, text")
          .eq("organization_id", organizationId)
          .eq("subject_id", subjectId)
          .or(tokens.map((t) => `text.ilike.%${t}%`).join(","))
          .limit(limit));
        return (data as Array<{ id: string; text: string }>).map((r) => ({
          id: r.id,
          text: r.text,
          similarity: LEXICAL_SIMILARITY,
        }));
      };

      return hybridRetrieve<MemoryRow>({
        embedding: query.embedding,
        limit,
        vector: async () => {
          const data = must(await client.rpc("match_memories", {
            p_organization_id: organizationId,
            p_subject_id: subjectId,
            p_query_embedding: query.embedding,
            p_match_count: limit,
          }));
          return data as MemoryRow[];
        },
        lexical: lexicalSearch,
        keyOf: (r) => r.id,
      });
    },

    // --- Contacts -----------------------------------------------------

    async identifyConversationContact(conversationId, email, name) {
      must(await client.rpc("identify_conversation_contact", {
        p_conversation: conversationId, p_email: email, p_name: name ?? null,
      }));
    },

    async getContactsPage(organizationId, query): Promise<ContactsPage> {
      const limit = clampPageLimit(query.limit ?? CONTACTS_PAGE_SIZE);
      const cursor = decodeContactCursor(query.cursor);
      const result = await client.rpc("get_contacts_page", {
        p_organization_id: organizationId,
        p_limit: limit,
        p_cursor_last_seen: cursor?.sortAt ?? null,
        p_cursor_id: cursor?.id ?? null,
        p_search: query.search?.trim() || null,
      });
      // One migration behind (20261228160000).
      if (result.error && isSchemaLagError(result.error)) return { contacts: [], nextCursor: null, available: false };
      type Row = {
        id: string; name: string | null; email: string | null; signed_in: boolean; conversation_count: number;
        first_seen_at: string | null; last_seen_at: string | null; sort_at: string;
      };
      const page = finalizePage((must(result) ?? []) as Row[], limit, (last) => encodeContactCursor(last.sort_at, last.id));
      return {
        contacts: page.items.map((row) => ({
          id: row.id,
          name: row.name,
          email: row.email,
          signedIn: row.signed_in,
          conversationCount: Number(row.conversation_count),
          firstSeenAt: row.first_seen_at,
          lastSeenAt: row.last_seen_at,
        })),
        nextCursor: page.nextCursor,
        available: true,
      };
    },

    async getContactSummary(contactId) {
      const result = await client.rpc("get_contact_summary", { p_contact_id: contactId });
      if (result.error && isSchemaLagError(result.error)) return null;
      const data = must(result) as Record<string, unknown> | null;
      if (!data) return null;
      const summary = rowToDomain(data) as unknown as ContactSummary;
      return { ...summary, contact: rowToDomain(data.contact as Record<string, unknown>) as unknown as Contact };
    },

    async readSharedChat(shareId) {
      if (!UUID.test(shareId)) return null;
      const result = await client.rpc("read_shared_chat", { p_share_id: shareId });
      if (result.error && isSchemaLagError(result.error)) return null;
      return must(result) as SharedChatRead | null;
    },

    async mergeContacts(keepId, droppedId) {
      must(await client.rpc("merge_contacts", { p_keep: keepId, p_dropped: droppedId }));
    },

    async previewContactErasure(contactId) {
      return must(await client.rpc("preview_contact_erasure", { p_contact_id: contactId })) as ContactErasurePreview | null;
    },

    async eraseContact(contactId) {
      must(await client.rpc("erase_contact", { p_contact_id: contactId }));
    },

    async deleteExpiredContacts(organizationId, cutoffIso, limit = 5000) {
      const { data, error } = await client.rpc("delete_expired_contacts", {
        p_organization_id: organizationId, p_cutoff: cutoffIso, p_limit: limit,
      });
      // One migration behind (20261228160000): nothing swept yet.
      if (error && isSchemaLagError(error)) return 0;
      if (error) throw error;
      return (data as number) ?? 0;
    },

    // --- Trash ----------------------------------------------------------

    async moveToTrash(organizationId, kind, id, memberId) {
      const trashId = shortId();
      const { error } = await client.rpc("move_to_trash", {
        p_organization_id: organizationId, p_kind: kind, p_id: id, p_trash_id: trashId, p_member: memberId,
      });
      if (!error) return trashId;
      // One migration behind (20261230100000). Never a delete for good instead.
      if (isMissingRelation(error)) throw new TrashRefusal(TRASH_NOT_READY);
      if (/legal hold/i.test(error.message)) throw new TrashRefusal(TRASH_HELD);
      if (error.code === "P0002") throw new TrashRefusal(TRASH_GONE);
      throw error;
    },

    async listTrash(organizationId) {
      const { data, error } = await client
        .from("trash_items")
        // Never `rows`: it can hold sealed secrets.
        .select("id, organization_id, kind, entity_id, name, parent_id, access, assistant_ids, deleted_by, deleted_at, expires_at")
        .eq("organization_id", organizationId)
        .gt("expires_at", new Date().toISOString())
        .order("deleted_at", { ascending: false });
      if (error && isMissingRelation(error)) return [];
      if (error) throw error;
      return (data ?? []).map((row): TrashItem => ({
        id: row.id,
        organizationId: row.organization_id,
        kind: row.kind,
        entityId: row.entity_id,
        name: row.name,
        parentId: row.parent_id,
        access: row.access,
        assistantIds: row.assistant_ids,
        deletedBy: row.deleted_by,
        deletedAt: row.deleted_at,
        expiresAt: row.expires_at,
      }));
    },

    async restoreFromTrash(organizationId, trashId) {
      const { error } = await client.rpc("restore_from_trash", {
        p_organization_id: organizationId, p_trash_id: trashId,
      });
      if (!error) return "restored";
      if (error.code === "P0002") return "gone";
      if (error.code === "23503") return "orphaned";
      throw error;
    },

    async purgeTrash(item, limit = 500) {
      const { data, error } = await client.rpc("purge_trash", {
        p_trash_id: item?.id ?? null, p_organization_id: item?.organizationId ?? null, p_limit: limit,
      });
      if (error && isMissingRelation(error)) return { removed: 0, objectPaths: [] };
      if (error) throw error;
      return data as { removed: number; objectPaths: string[] };
    },

    // --- Generic table access (ADR-0016) --------------------------------

    table(name) {
      return supabaseTable(client, name);
    },
  };
}
