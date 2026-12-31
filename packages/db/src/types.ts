/**
 * The `Db` interface, the data-access seam (ADR-0002), and nothing else.
 *
 * Every noun this interface traffics in is a domain type from `@agent-hub/core`;
 * this file declares only the *operations*. Two adapters implement it in
 * lockstep, `supabase.ts` (RLS-scoped) and `mock.ts` (in-memory), and
 * `db-contract.suite.ts` runs one spec against both.
 *
 * ADR-0016 is narrowing this surface vertically (behavioural methods stay
 * first-class; plain CRUD migrates onto the generic `table()` accessor).
 * ADR-0019 cut it horizontally: the ~150 domain types this file used to declare
 * alongside `Db` now live in `@agent-hub/core`, so wanting the word `Flow` no
 * longer means depending on a Supabase adapter.
 */

import type { AssistantAvailabilityCheck, AssistantAvailabilityFact, AssistantAvailabilityTarget } from "@agent-hub/core";
import type {
  MemberGrant,
  OrgRole,
  OrgRoleInput,
  MessageReaction,
  AiUsageInput,
  Alert,
  AlertType,
  AnswerVerdictInput,
  ApiIntegration,
  ApiIntegrationInput,
  ApplicationConnection,
  ApplicationConnectionStatus,
  ApplicationImport,
  ApplicationImportCadence,
  ApplicationImportStatus,
  ApplicationProvider,
  ApplicationSource,
  ApplicationSyncRun,
  ContactErasurePreview,
  ContactsPage,
  ContactSummary,
  SharedChatRead,
  Assistant,
  AssistantAccessEntry,
  AssistantAccessRole,
  AssistantGoal,
  AssistantInput,
  AssistantPatch,
  AssistantShellSummary,
  AssistantSourceLink,
  BackgroundJob,
  BackgroundJobKind,
  BudgetEnforcement,
  ChannelAuthorType,
  ChannelMessage,
  CompostDigest,
  Concept,
  ConceptFrontmatter,
  Conversation,
  ConversationMetadata,
  ConversationSubject,
  ConversationTriagePatch,
  CrawlFinalizeBatchClaim,
  CrawlFinalizeClaim,
  CurrentOrg,
  DashboardFacts,
  DueCompostAssistant,
  DueRecrawlClaim,
  ExportJob,
  ExportJobFormat,
  ExportJobKind,
  ExportJobStatus,
  Flow,
  FlowInput,
  FlowPatch,
  FlowTrust,
  FeedbackReactionId,
  GoalExpectations,
  HelpDesk,
  Improvement,
  ImprovementAssociation,
  ImprovementAssociationPage,
  ImprovementListItem,
  ImprovementQuery,
  ImprovementValidation,
  ImprovementMessageLink,
  ImprovementPatch,
  ImprovementProposal,
  ImprovementProposalPayload,
  ImprovementProposalStatus,
  ImprovementStatus,
  InboxConversationReview,
  InboxFacets,
  InboxPage,
  InboxQuery,
  InsightsFilter,
  InsightsOverview,
  Invite,
  InvitePreview,
  KnowledgeCollection,
  KnowledgeMemoryExtraction,
  KnowledgeMemoryExtractionStatus,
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
  MemorySubjectRef,
  MemorySubjectSummary,
  ObjectAccessEvent,
  ObjectAccessEventInput,
  OrgApiKey,
  OrgApiKeyInput,
  OrgBudget,
  OrgFaqEntry,
  OrgKnowledgeSourceFilter,
  OrgKnowledgeSourcePage,
  OrgKnowledgeSourceOptions,
  Organization,
  OrganizationBrand,
  OrganizationPatch,
  Profile,
  ProfilePatch,
  ProviderConnection,
  ProviderConnectionConfig,
  ProviderConnectionProvider,
  PlatformEvalModel,
  ProviderConnectionType,
  Publication,
  PublicationConfig,
  RecrawlSchedule,
  RetentionSweepEventInput,
  DocumentChunkListItem,
  ActionApproval,
  ActionApprovalPatch,
  ReviewRequest,
  SourceDocumentListItem,
  SourceDocumentSort,
  SourceDocumentStatus,
  WebhookSubscription,
  Role,
  RoutineRunStatus,
  RuntimeEventInput,
  ServiceNowConfig,
  Skill,
  Source,
  SourceConfig,
  SourceKind,
  SourceStatus,
  SsoConnection,
  CrawlerConnection,
  CrawlerConnectionProvider,
  SsoConnectionConfig,
  SsoConnectionPublic,
  SsoProviderKind,
  SsoValidationStatus,
  StoredMessage,
  StoredTurnTrace,
  SupportChannel,
  SupportChannelInput,
  SupportChannelPatch,
  TeammateRoutine,
  TicketingPlatform,
  TicketingProvider,
  TicketingTarget,
  EscalationTicket,
  ResponseTarget,
  FiledTicket,
  TrustSignal,
  TrashItem,
  TrashKind,
  TrustTier,
  UsageDailyRow,
  UsageEventInput,
  UsageEventRow,
  UsageMeterRow,
  UsageSpenderRow,
  VerifiableAnswer,
} from "@agent-hub/core";
import type { PresenceTargetKind, PresenceWriting } from "@agent-hub/core";
import type { DbTableAccessor, DbTableName } from "./table-access";

export interface Db {
  listAssistantAccess(assistantId: string): Promise<AssistantAccessEntry[]>;
  /** `denied`, or a Role on the Assistant: `roleId` when given, else the built-in of `role`. */
  setAssistantAccess(
    assistantId: string,
    userId: string,
    role: AssistantAccessRole,
    roleId?: string | null
  ): Promise<void>;
  /**
   * What decides one Member's Capabilities on one Assistant (ADR-0028): their
   * Assistant scope and the override row, with its Role's Capabilities. Null
   * when they are not a member.
   */
  getMemberAssistantGrant(
    organizationId: string,
    userId: string,
    assistantId: string
  ): Promise<{
    /** The Member's own Organization tier: an Owner is never limited on an Assistant. */
    role: Role;
    scope: import("@agent-hub/core").MemberAssistantScope;
    override: import("@agent-hub/core").AssistantRoleOverride | null;
  } | null>;
  /** Back to "System Role" (removes the override row). */
  clearAssistantAccess(assistantId: string, userId: string): Promise<void>;
  /** One Member's override rows across the Organization's Assistants. */
  listMemberAssistantAccess(organizationId: string, userId: string): Promise<import("@agent-hub/core").MemberAssistantAccess[]>;
  /**
   * Replace one Member's scope and every override row in one transaction
   * (Settings > Members > Assistants). An Owner cannot be limited.
   */
  setMemberAssistantScope(
    organizationId: string,
    userId: string,
    scope: import("@agent-hub/core").MemberAssistantScope,
    access: import("@agent-hub/core").MemberAssistantAccess[]
  ): Promise<void>;

  /** Self-offboarding records its outcome while the membership still authorizes it. */
  leaveOrganization(organizationId: string, userId: string, entry: Omit<import("@agent-hub/core").AuditLogEntry, "id" | "createdAt">): Promise<{ auditRecorded: boolean }>;
  recordAuditEntry(entry: Omit<import("@agent-hub/core").AuditLogEntry, "id" | "createdAt">): Promise<void>;
  listAuditEntries(organizationId: string, filter: import("@agent-hub/core").AuditLogFilter): Promise<import("@agent-hub/core").AuditLogEntry[]>;

  /** Save a whole schedule and switch the Organization default atomically. */
  getSourceUsage(organizationId: string, now: string): Promise<import("@agent-hub/core").SourceUsageStats[]>;
  setDocumentReview(organizationId: string, input: { documentId: string; memberId: string; reviewed: boolean }): Promise<Concept>;
  saveBusinessHours(organizationId: string, id: string | null, input: import("@agent-hub/core").BusinessHoursInput): Promise<import("@agent-hub/core").BusinessHours>;
  deleteBusinessHours(organizationId: string, id: string): Promise<void>;
  setDefaultTimezone(organizationId: string, timezone: string): Promise<void>;

  createMcpServerConnection(organizationId: string, input: { name: string; url: string; tools: import("@agent-hub/core").RemoteMcpTool[]; encryptedToken: string | null }): Promise<import("@agent-hub/core").McpServerConnection>;
  compareAndSetMcpTools(organizationId: string, serverId: string, revision: number, tools: import("@agent-hub/core").RemoteMcpTool[]): Promise<import("@agent-hub/core").McpServerConnection | null>;
  /** Service-only credential read; never part of a connection or Publication. */
  getMcpServerToken(serverId: string): Promise<string | null>;
  /** Atomically stores public configuration and its sealed service-only signing secret. */
  createOutboundWebhookSubscription(organizationId: string, input: {
    name: string; url: string; eventTypes: import("@agent-hub/core").OutboundWebhookEventType[]; encryptedSecret: string;
  }): Promise<import("@agent-hub/core").OutboundWebhookSubscription>;
  /** Service-only credential read; public subscription reads never contain a secret. */
  getOutboundWebhookSecret(subscriptionId: string): Promise<string | null>;
  /** Atomically queues deliveries and ledger jobs; repeated event ids do not duplicate either. */
  queueOutboundWebhookEvent(organizationId: string, event: import("@agent-hub/core").OutboundWebhookEvent, subscriptionId?: string): Promise<void>;
  /** A delivery attempt is fenced by its job lease. */
  recordWebhookDeliveryAttempt(input: {
    deliveryId: string; jobId: string; leaseToken: string; now: string;
    status: "queued" | "delivered" | "failed"; statusCode: number | null;
  }): Promise<boolean>;

  listPublishedAvailabilityTargets(organizationId: string | null, limit?: number): Promise<AssistantAvailabilityTarget[]>;
  recordAssistantAvailability(checks: AssistantAvailabilityCheck[]): Promise<void>;
  getAssistantAvailability(organizationId: string, from: string, to: string): Promise<AssistantAvailabilityFact[]>;

  getChannelMessage(id: string): Promise<ChannelMessage | null>;
  listMessageReactions(organizationId: string, messageId: string): Promise<MessageReaction[]>;
  setMessageReaction(reaction: MessageReaction, selected: boolean): Promise<void>;
  // Organizations & membership
  /**
   * Resolves the caller's active Organization. When `preferredOrgId` is
   * given, tries that org first (falls back to the caller's first
   * membership if it isn't visible to them), used to let a platform
   * superuser browse an org they aren't a member of. Callers with a real
   * `organization_members` row get their actual per-org Role; a superuser
   * browsing an org with no membership row gets a synthetic 'owner' Role
   * (full access, not a real membership).
   */
  getCurrentOrg(preferredOrgId?: string): Promise<CurrentOrg | null>;
  /**
   * Every Organization visible to the caller under RLS, for a regular
   * Member this is just their own org(s); for a platform superuser this is
   * every Organization in the database. Powers the org switcher.
   */
  listOrganizations(): Promise<Organization[]>;
  createOrganization(name: string): Promise<string>;
  /**
   * Joins the invitation's Organization as the signed-in account. The
   * database refuses an expired invitation and, for one that names an
   * address, any account whose email is another (`20261226140050`).
   */
  acceptInvite(token: string): Promise<string>;
  /**
   * What an invitation link says about itself, readable before sign-in by
   * whoever holds the token. Null for an unknown or already used token.
   */
  previewInvite(token: string): Promise<InvitePreview | null>;
  listMembers(organizationId: string): Promise<Member[]>;
  /**
   * One member's current Role, or null when they are not a member. The
   * narrow read the /api/v1 auth seam runs per request (#801, CYB-04):
   * fetching the whole roster to check one creator made every keyed request
   * pay a query that scales with org size.
   */
  getMemberRole(organizationId: string, userId: string): Promise<Role | null>;
  /**
   * One member's Role with its Capabilities (ADR-0028), or null when they are
   * not a member. What every auth seam resolves a caller to. One migration
   * behind it answers the ladder Role's built-in defaults, `roleId` null.
   */
  getMemberGrant(organizationId: string, userId: string): Promise<MemberGrant | null>;
  /** Gives the Member the Role `roleId` (an `org_roles` id of this Organization). */
  updateMemberRole(
    organizationId: string,
    userId: string,
    roleId: string
  ): Promise<void>;

  // Roles (#1164, ADR-0028). The database derives each Role's tier, keeps
  // Owner locked, refuses unknown and Owner-only Capabilities and refuses a
  // caller who would hand on what they do not hold; the operations say why
  // first, in words.
  /** Built-ins first in their fixed order, then custom Roles by name. */
  listOrgRoles(organizationId: string): Promise<OrgRole[]>;
  createOrgRole(organizationId: string, input: OrgRoleInput): Promise<OrgRole>;
  updateOrgRole(organizationId: string, roleId: string, patch: Partial<OrgRoleInput>): Promise<OrgRole>;
  /** Deletes a custom Role nobody holds; false when nothing was deleted. */
  deleteOrgRole(organizationId: string, roleId: string): Promise<boolean>;
  /** Moves the invitation default and/or the Assistant default to a Role. */
  setRoleDefaults(organizationId: string, defaults: { memberRoleId?: string; assistantRoleId?: string }): Promise<void>;
  removeMember(organizationId: string, userId: string): Promise<void>;
  listInvites(organizationId: string): Promise<Invite[]>;
  /** An invitation to join with the Role `roleId`. */
  createInvite(
    organizationId: string,
    roleId: string,
    email?: string
  ): Promise<Invite>;
  revokeInvite(inviteId: string): Promise<void>;
  /**
   * Sends a pending invitation again: a new 7-day window, the same link.
   * Null when there is no pending invitation the caller may renew.
   */
  renewInvite(inviteId: string): Promise<Invite | null>;
  /** What an email or public page shows of an Organization. Service-role reads. */
  getOrganizationBrand(organizationId: string): Promise<OrganizationBrand | null>;
  /** The same for an open invite; null once it is accepted, revoked or unknown. */
  getInviteBrand(token: string): Promise<OrganizationBrand | null>;
  /** Org name + logo, admin+ only (enforced by RLS and requireMember). */
  updateOrganization(
    organizationId: string,
    // Not part of `OrganizationPatch`, which `/api/v1` and the CLI take whole:
    // a key must not weaken how people sign in.
    patch: OrganizationPatch & { requireTwoFactor?: boolean }
  ): Promise<Organization>;

  // Organization API keys (#618): programmatic access credentials.
  // Admin+ only (enforced by RLS and requireMember); the secret itself never
  // passes through this seam, only its hash and displayable hint.
  listApiKeys(organizationId: string): Promise<OrgApiKey[]>;
  createApiKey(
    organizationId: string,
    input: OrgApiKeyInput
  ): Promise<OrgApiKey>;
  /** Marks the key revoked (row kept for audit). Idempotent. */
  revokeApiKey(keyId: string): Promise<void>;
  /**
   * Removes a key that is already revoked; an active key is left alone.
   * Resolves to whether a row was removed, so a refusal (an active key, a
   * row-level rule, a key already gone) is never mistaken for success.
   */
  deleteRevokedApiKey(keyId: string): Promise<boolean>;
  /**
   * Auth-time lookup for /api/v1: the presented secret is hashed and looked
   * up verbatim. Returns revoked keys too, the auth seam is what turns
   * `revokedAt` into a 401, so the decision stays in one place.
   */
  getApiKeyByHash(secretHash: string): Promise<OrgApiKey | null>;
  /** Stamps `lastUsedAt` = now. Best-effort; never blocks a request. */
  touchApiKeyLastUsed(keyId: string): Promise<void>;

  // Profile (the signed-in caller's own, Settings > Profile)
  getProfile(): Promise<Profile | null>;
  updateProfile(patch: ProfilePatch): Promise<Profile>;

  // Assistants
  listAssistants(organizationId: string): Promise<Assistant[]>;
  listAssistantsPage(
    organizationId: string,
    input: { limit: number; cursor?: string | null }
  ): Promise<{ items: Assistant[]; nextCursor: string | null }>;
  listAssistantShellSummaries(
    organizationId: string
  ): Promise<AssistantShellSummary[]>;
  getAssistant(id: string): Promise<Assistant | null>;
  createAssistant(
    organizationId: string,
    input: AssistantInput
  ): Promise<Assistant>;
  updateAssistant(id: string, patch: AssistantPatch): Promise<Assistant>;
  deleteAssistant(id: string): Promise<void>;

  // Flows
  listFlows(assistantId: string): Promise<Flow[]>;
  getFlow(id: string): Promise<Flow | null>;
  createFlow(assistantId: string, input: FlowInput): Promise<Flow>;
  updateFlow(id: string, patch: FlowPatch): Promise<Flow>;
  deleteFlow(id: string): Promise<void>;
  reorderFlows(assistantId: string, orderedIds: string[]): Promise<void>;

  // Help desks (org-level escalation destinations)
  listHelpDesks(organizationId: string): Promise<HelpDesk[]>;
  getHelpDesk(id: string): Promise<HelpDesk | null>;
  createHelpDesk(
    organizationId: string,
    input: { name: string; description?: string }
  ): Promise<HelpDesk>;
  updateHelpDesk(
    id: string,
    patch: {
      name?: string;
      description?: string;
      autoGenerateImprovements?: boolean;
      firstReplyTargetMinutes?: number | null;
      solveTargetMinutes?: number | null;
      targetBusinessHoursId?: string | null;
    }
  ): Promise<HelpDesk>;
  deleteHelpDesk(id: string): Promise<void>;
  listSupportChannels(helpDeskId: string): Promise<SupportChannel[]>;
  createSupportChannel(
    helpDeskId: string,
    input: SupportChannelInput
  ): Promise<SupportChannel>;
  updateSupportChannel(
    id: string,
    patch: SupportChannelPatch
  ): Promise<SupportChannel>;
  deleteSupportChannel(id: string): Promise<void>;
  reorderSupportChannels(
    helpDeskId: string,
    orderedIds: string[]
  ): Promise<void>;
  setTicketingIntegration(
    helpDeskId: string,
    input: { platform: TicketingPlatform; name: string; config: ServiceNowConfig }
  ): Promise<HelpDesk>;
  /** Clears the desk's ticketing: the target and any retired registration. */
  clearTicketingIntegration(helpDeskId: string): Promise<HelpDesk>;
  /** Names the Application Connection the desk's ticket channel files through (#1088). */
  setTicketingTarget(helpDeskId: string, target: TicketingTarget): Promise<HelpDesk>;
  /** Reads an existing submission without claiming or validating a new draft. */
  getEscalationTicket(organizationId: string, idempotencyKey: string): Promise<EscalationTicket | null>;
  /**
   * Claims one ticket-channel submission by its idempotency key before the
   * provider call (#1088). `claimed` is true when this caller should file:
   * a new key only. Every existing key comes back unclaimed, including a
   * failed or pending attempt: the provider may have written before its
   * response was lost. A retry reads the outcome and never repeats the POST.
   */
  claimEscalationTicket(
    input: {
      organizationId: string;
      idempotencyKey: string;
      helpDeskId: string;
      channelId: string;
      conversationId: string | null;
      provider: TicketingProvider;
    }
  ): Promise<{ ticket: EscalationTicket; claimed: boolean }>;
  /** Closes a claimed submission: filed with its record, or failed with the reason. */
  settleEscalationTicket(
    id: string,
    outcome: { status: "filed"; ticket: FiledTicket } | { status: "failed"; error: string }
  ): Promise<void>;

  // Widget SSO connections (one per organization). `encryptedSecret` is sealed
  // by the caller before `setSsoConnection` and returned only by the
  // server-side `getSsoConnection`; `getSsoConnectionPublic` is the sole
  // browser/widget-safe read.
  getSsoConnection(organizationId: string): Promise<SsoConnection | null>;
  /**
   * The sealed client secret. Service-role clients only: the column is not
   * selectable by `authenticated`, so an RLS-scoped client gets a permission
   * error here on purpose.
   */
  getSsoClientSecret(organizationId: string): Promise<string | null>;
  getSsoConnectionPublic(
    organizationId: string
  ): Promise<SsoConnectionPublic | null>;
  setSsoConnection(
    organizationId: string,
    input: {
      provider: SsoProviderKind;
      config: SsoConnectionConfig;
      /** Omitted keeps the stored secret; null clears it; a string replaces it. */
      encryptedSecret?: string | null;
    }
  ): Promise<SsoConnection>;
  setSsoConnectionValidation(
    organizationId: string,
    status: SsoValidationStatus
  ): Promise<SsoConnection>;
  clearSsoConnection(organizationId: string): Promise<void>;

  // API integrations (one per Assistant, spec #559). The endpoint catalogue and
  // base URL are ordinary config; `encryptedCredential` is sealed by the caller
  // before `setApiIntegration` (this seam never seals) and lives in this table
  // rather than `assistants.tools` precisely so it can never travel into a
  // Publication snapshot or down to a widget client.
  getApiIntegration(assistantId: string): Promise<ApiIntegration | null>;
  setApiIntegration(input: ApiIntegrationInput): Promise<ApiIntegration>;
  deleteApiIntegration(assistantId: string): Promise<void>;

  // Crawler connections (Settings → Crawling): an Organization's own account on
  // a remote crawler, one per provider. `encryptedToken` is sealed by the
  // caller; this seam never seals.
  getCrawlerConnection(
    organizationId: string,
    provider: CrawlerConnectionProvider
  ): Promise<CrawlerConnection | null>;
  setCrawlerConnection(
    organizationId: string,
    input: {
      provider: CrawlerConnectionProvider;
      encryptedToken: string;
      tokenHint: string;
      accountId?: string;
      createdBy?: string | null;
    }
  ): Promise<CrawlerConnection>;
  deleteCrawlerConnection(
    organizationId: string,
    provider: CrawlerConnectionProvider
  ): Promise<void>;

  // Provider connections
  listProviderConnections(organizationId: string): Promise<ProviderConnection[]>;
  createProviderConnection(
    organizationId: string,
    input: {
      type: ProviderConnectionType;
      provider: ProviderConnectionProvider;
      displayName?: string;
      encryptedKey?: string | null;
      keyHint?: string;
      config?: ProviderConnectionConfig;
      createdBy?: string | null;
    }
  ): Promise<ProviderConnection>;
  deleteProviderConnection(id: string): Promise<void>;
  /**
   * Pick the embedding connection, or pass null to return to the automatic
   * order. The connection must belong to the Organization.
   */
  setEmbeddingConnectionId(
    organizationId: string,
    connectionId: string | null
  ): Promise<void>;

  // Knowledge (OKF collections)
  /**
   * Derived membership (PRD #726): the Collections holding Sources linked to
   * the Assistant. A Collection with no linked Source is not listed.
   */
  listCollections(assistantId: string): Promise<KnowledgeCollection[]>;
  /**
   * Every Collection the Organization owns, oldest first. Unlike
   * `listCollections`, membership is not derived from an Assistant's links:
   * this is the Library as a whole, which is what a picker choosing a
   * Teammate's Knowledge Scope has to offer (#768).
   */
  listOrgCollections(organizationId: string): Promise<KnowledgeCollection[]>;
  /**
   * The per-org "Knowledge Library" default collection hub-created items land
   * in (PRD #726), deterministic per organization, created on first use (the
   * backfill migration seeds it for orgs that existed then).
   */
  getOrgLibraryCollection(organizationId: string): Promise<KnowledgeCollection | null>;
  getOrCreateOrgLibraryCollection(
    organizationId: string
  ): Promise<KnowledgeCollection>;
  getCollection(id: string): Promise<KnowledgeCollection | null>;
  /**
   * Creates an org-owned Collection in the Assistant's Organization (the
   * assistant is the org anchor only; Collections have no owning assistant).
   */
  createCollection(
    assistantId: string,
    input: { name: string; description?: string }
  ): Promise<KnowledgeCollection>;
  listSources(collectionId: string): Promise<Source[]>;
  /**
   * When the Collection has a legacy owning assistant, the new Source is
   * auto-linked to it (direct access off), so assistant-editor add flows keep
   * answering without an explicit linking step (PRD #726). Org-owned
   * Collections ("" assistant) create the Source unlinked, the hub's add
   * flows set links explicitly.
   */
  createSource(input: {
    /** Optional stable identity for idempotent external-source materialization. */
    id?: string;
    collectionId: string;
    name: string;
    kind: SourceKind;
    config?: SourceConfig;
    recrawlSchedule?: RecrawlSchedule;
    originalObjectPath?: string | null;
  }): Promise<Source>;
  updateSource(
    id: string,
    patch: {
      name?: string;
      status?: SourceStatus;
      error?: string;
      config?: SourceConfig;
      recrawlSchedule?: RecrawlSchedule;
      lastCrawledAt?: string | null;
      originalObjectPath?: string | null;
    }
  ): Promise<void>;
  getSource(id: string): Promise<Source | null>;

  // Application knowledge connectors
  createApplicationOAuthNonce(input: {
    nonce: string;
    organizationId: string;
    memberId: string;
    expiresAt: string;
  }): Promise<void>;
  /** Atomically consumes a nonce; false means missing, expired, mismatched, or replayed. */
  consumeApplicationOAuthNonce(input: {
    nonce: string;
    organizationId: string;
    memberId: string;
    consumedAt: string;
  }): Promise<boolean>;
  listApplicationConnections(
    organizationId: string
  ): Promise<ApplicationConnection[]>;
  getSafeApplicationConnection(id: string): Promise<ApplicationConnection | null>;
  /** Workspace lookup for verified Slack events. Returns redacted rows; RLS still applies. */
  listSlackWorkspaceConnections(teamId: string): Promise<ApplicationConnection[]>;
  getApplicationConnection(id: string): Promise<ApplicationConnection | null>;
  createApplicationConnection(input: {
    organizationId: string;
    /** Required only for Member-owned providers; omitted for Organization-owned providers. */
    ownerMemberId?: string | null;
    provider: ApplicationProvider;
    name: string;
    sealedCredentials: string;
    scopes?: string[];
    providerAccountId?: string | null;
    metadata?: Record<string, unknown>;
  }): Promise<ApplicationConnection>;
  updateApplicationConnection(
    id: string,
    patch: {
      ownerType?: ApplicationConnection["ownerType"];
      ownerMemberId?: string | null;
      name?: string;
      status?: ApplicationConnectionStatus;
      sealedCredentials?: string;
      scopes?: string[];
      providerAccountId?: string | null;
      metadata?: Record<string, unknown>;
      error?: string;
      lastConnectedAt?: string | null;
    }
  ): Promise<void>;
  deleteApplicationConnection(id: string): Promise<void>;
  listApplicationImports(organizationId: string): Promise<ApplicationImport[]>;
  getApplicationImport(id: string): Promise<ApplicationImport | null>;
  /** Atomically locks an enabled Import and transitions it to syncing. */
  acquireApplicationImportSync(
    id: string,
    organizationId: string
  ): Promise<ApplicationImport | null>;
  createApplicationImport(input: {
    organizationId: string;
    connectionId: string;
    collectionId: string;
    name: string;
    config?: Record<string, unknown>;
    cadence?: ApplicationImportCadence;
    enabled?: boolean;
    assistantIds?: string[];
  }): Promise<ApplicationImport>;
  updateApplicationImport(
    id: string,
    patch: {
      name?: string;
      config?: Record<string, unknown>;
      cadence?: ApplicationImportCadence;
      enabled?: boolean;
      status?: ApplicationImportStatus;
      checkpoint?: Record<string, unknown>;
      error?: string;
      lastSyncedAt?: string | null;
      nextSyncAt?: string | null;
      assistantIds?: string[];
      /** Atomically tombstones materialized Sources before a provider scope change. */
      resetSources?: boolean;
    }
  ): Promise<void>;
  deleteApplicationImport(id: string): Promise<void>;
  listDueApplicationImports(now: string, limit: number): Promise<ApplicationImport[]>;
  listApplicationSources(importId: string): Promise<ApplicationSource[]>;
  upsertApplicationSource(input: {
    importId: string;
    sourceId: string;
    remoteId: string;
    canonicalUrl?: string | null;
    revision?: string | null;
    contentHash: string;
    contentBytes?: number;
    remoteMimeType?: string | null;
    remoteUpdatedAt?: string | null;
    lastSeenAt: string;
  }): Promise<ApplicationSource>;
  /** Atomically reserves this Import's projected share of the Organization byte limit. */
  reserveApplicationKnowledgeBytes(input: {
    importId: string;
    organizationId: string;
    projectedBytes: number;
    limitBytes: number;
  }): Promise<boolean>;
  /** Links one materialized Source from the Import's current scope atomically. */
  syncApplicationSourceAssistantScope(importId: string, sourceId: string): Promise<void>;
  markApplicationSourceRemoved(
    importId: string,
    remoteId: string,
    removedAt: string
  ): Promise<void>;
  recordApplicationSyncRun(
    importId: string,
    input: Omit<ApplicationSyncRun, "id" | "importId">
  ): Promise<ApplicationSyncRun>;
  listApplicationOperationalState(organizationId: string): Promise<Array<{
    importId: string;
    lastRun: ApplicationSyncRun | null;
    sourceCount: number;
  }>>;
  getApplicationHealthSummary(organizationId: string): Promise<{
    connected: number;
    pending: number;
    attention: number;
    syncing: number;
    ready: number;
  }>;

  createBackgroundJob(input: {
    /** Stable caller key; duplicate creates return the existing ledger row. */
    id?: string;
    organizationId?: string;
    kind: BackgroundJobKind;
    sourceId?: string | null;
    payload: Record<string, unknown>;
    maxAttempts?: number;
    nextRunAt?: string;
  }): Promise<BackgroundJob>;
  /** Atomically de-duplicates active jobs for one Application Import. */
  createApplicationSyncJobIfAbsent(input: {
    importId: string;
    organizationId: string;
    nextRunAt: string;
    maxConcurrent?: number;
  }): Promise<boolean>;
  /** Fails queued jobs for an Import; running work is fenced by its enabled check. */
  cancelApplicationSyncJobs(importId: string, reason: string): Promise<void>;
  stageSourceIngestJob(input: {
    assistantId: string;
    collectionId: string;
    sourceId: string;
    rawText: string;
  }): Promise<number>;
  /** Converts a claimed pre-versioning job in place; null means its lease was lost. */
  upgradeLegacySourceIngestJob(input: {
    jobId: string;
    leaseToken: string;
    assistantId: string;
    collectionId: string;
    sourceId: string;
    rawText: string;
    now: string;
  }): Promise<number | null | "schema_lag">;
  getSourceIngestPayload(
    sourceId: string,
    version?: number
  ): Promise<{
    version: number;
    rawText: string;
    drafts: Array<{ path: string; frontmatter: ConceptFrontmatter; body: string }> | null;
  } | null>;
  /** Freezes one ingest attempt only while this job lease is current. */
  initializeSourceIngestAttempt(input: {
    jobId: string;
    leaseToken: string;
    sourceId: string;
    version: number;
    drafts: Array<{ path: string; frontmatter: ConceptFrontmatter; body: string }>;
  }): Promise<{
    drafts: Array<{ path: string; frontmatter: ConceptFrontmatter; body: string }>;
    generationId: string;
    expectedActiveGenerationId: string;
    cursor: number;
  } | null>;
  /** Advances a frozen ingest attempt only while this job lease is current. */
  checkpointSourceIngestCursor(input: {
    jobId: string;
    leaseToken: string;
    sourceId: string;
    version: number;
    generationId: string;
    cursor: number;
  }): Promise<boolean>;
  /** Commits a frozen generation only while the exact ingest lease still owns it. */
  commitSourceIngestGeneration(input: {
    jobId: string;
    leaseToken: string;
    sourceId: string;
    version: number;
    expectedActiveGenerationId: string;
    generationId: string;
  }): Promise<boolean>;
  listBackgroundJobsForSource(
    sourceId: string,
    kind?: BackgroundJobKind
  ): Promise<BackgroundJob[]>;
  /** Claims runnable work through the rollout-stable legacy claim contract. */
  claimBackgroundJobs(input: {
    kind: BackgroundJobKind;
    workerId: string;
    now: string;
    staleBefore: string;
    limit: number;
  }): Promise<BackgroundJob[]>;
  /** Leases stale final-attempt jobs so terminal cleanup can be retried durably. */
  claimTerminalBackgroundJobs(input: {
    kind: BackgroundJobKind;
    workerId: string;
    now: string;
    staleBefore: string;
    limit: number;
  }): Promise<BackgroundJob[]>;
  /** Extends one job lease only while the same claim generation still owns it. */
  renewBackgroundJobLease(input: {
    id: string;
    leaseToken: string;
    now: string;
  }): Promise<boolean>;
  /**
   * Settles one claimed job only while its lease generation is still current.
   * False means another worker reclaimed the job; the stale result is ignored.
   * `postponed` queues the job again and gives its attempt back: the work never
   * started, so waiting must not use up the retries.
   */
  settleBackgroundJob(input: {
    id: string;
    leaseToken: string;
    now: string;
    outcome:
      | { status: "succeeded" }
      | { status: "failed"; error: string }
      | { status: "queued" | "postponed"; error: string; nextRunAt: string };
  }): Promise<boolean>;
  /** Persist a worker checkpoint only while its claim still owns the job. */
  checkpointBackgroundJob(input: {
    id: string;
    leaseToken: string;
    payload: Record<string, unknown>;
  }): Promise<boolean>;
  /** Atomically wins an Application Import lease and queues its continuation. */
  settleApplicationSyncJobSuccess(input: {
    id: string;
    leaseToken: string;
    importId: string;
    organizationId: string;
    now: string;
    maxConcurrent: number;
  }): Promise<boolean>;
  claimApiIdempotency(input: {
    scope: string;
    key: string;
    requestHash: string;
    now: string;
    staleBefore: string;
    expiresAt: string;
  }): Promise<
    | { status: "claimed"; leaseToken: string }
    | { status: "running" | "conflict" }
    | { status: "completed"; responseStatus: number; responseBody: string; contentType: string }
  >;
  completeApiIdempotency(input: {
    scope: string;
    key: string;
    leaseToken: string;
    responseStatus: number;
    responseBody: string;
    contentType: string;
    now: string;
  }): Promise<boolean>;
  getWorkQueueHealth(now: string): Promise<{
    backgroundJobs: Record<
      string,
      {
        due: number;
        running?: number;
        scheduled?: number;
        failed?: number;
        oldestDueAt: string | null;
      }
    >;
    turnEffects: {
      due: number;
      running?: number;
      scheduled?: number;
      failed?: number;
      oldestDueAt: string | null;
    };
    organizations?: Record<string, unknown>;
  }>;
  /** Bounded retention sweep for internal runtime ledgers. Service-role only. */
  sweepRuntimeLedgers(
    now: string,
    limit: number
  ): Promise<{
    backgroundJobs: number;
    conversationTurns: number;
    turnEffects: number;
    apiIdempotencyKeys: number;
    sourceGenerations: number;
    /**
     * Inbound-Flow run records (#843). A ledger of machine calls, never a
     * Conversation, so no transcript or Insights retention ever reaches it and
     * nothing but this sweep removes a row.
     */
    httpFlowRuns: number;
  }>;

  // --- Report exports (durable, off the request path) -----------------------
  /** System tick: atomically claims each latest due slot and queues its export. */
  queueDueExportSchedules(now: string, limit: number): Promise<number>;
  createExportJob(
    organizationId: string,
    input: {
      kind: ExportJobKind;
      format: ExportJobFormat;
      params: Record<string, unknown>;
    }
  ): Promise<ExportJob>;
  listExportJobs(organizationId: string): Promise<ExportJob[]>;
  getExportJob(id: string): Promise<ExportJob | null>;
  /**
   * Atomically claims due export jobs (cross-org, service role): stamps the
   * running status + lock so overlapping cron ticks never double-run a job.
   */
  claimDueExportJobs(input: {
    workerId: string;
    now: string;
    staleBefore: string;
    limit: number;
  }): Promise<ExportJob[]>;
  updateExportJob(
    id: string,
    patch: {
      status?: ExportJobStatus;
      error?: string;
      storagePath?: string | null;
      lockedAt?: string | null;
      lockedBy?: string | null;
    }
  ): Promise<void>;
  /** Re-queues a job for another run: clears the error, lock, and attempts. */
  requeueExportJob(id: string): Promise<void>;

  /** Atomically claims the next cross-tenant crawl-finalization batch. */
  claimProcessingCrawlSources(input: CrawlFinalizeBatchClaim): Promise<
    Array<{ sourceId: string; collectionId: string; assistantId: string }>
  >;
  /**
   * Atomically claims the next cross-tenant batch of Website Sources whose
   * per-site re-crawl cadence is due, flipping each to `processing` so it is
   * handed to the crawl pipeline exactly once. Sources already crawling or set
   * to "never" (and never-crawled Sources) are excluded, so running the sweep
   * twice in a window never double-crawls.
   */
  claimDueRecrawlSources(input: DueRecrawlClaim): Promise<
    Array<{ sourceId: string; collectionId: string; assistantId: string }>
  >;
  /** Atomically leases a processing Source to one finalizer worker. */
  claimProcessingCrawlSource(input: CrawlFinalizeClaim): Promise<boolean>;
  /** Renews a lease and proves this worker still owns it before writes. */
  renewProcessingCrawlSourceClaim(
    input: Pick<CrawlFinalizeClaim, "sourceId" | "workerId" | "now">
  ): Promise<boolean>;
  /** Releases a lease only when it is still owned by the calling worker. */
  releaseProcessingCrawlSourceClaim(
    input: Pick<CrawlFinalizeClaim, "sourceId" | "workerId">
  ): Promise<void>;
  deleteSource(id: string): Promise<void>;
  /** Removes one uncommitted or retired generation without touching the active one. */
  deleteSourceKnowledgeGeneration(
    sourceId: string,
    generationId: string
  ): Promise<string[]>;
  /**
   * Atomically switches retrieval to a fully staged generation. A false result
   * means the expected active generation changed and this writer lost the CAS.
   */
  commitSourceKnowledgeGeneration(input: {
    sourceId: string;
    expectedActiveGenerationId: string;
    generationId: string;
  }): Promise<boolean>;
  listConcepts(collectionId: string): Promise<Concept[]>;
  /**
   * Sources whose active generation still holds a model-rewritten Concept
   * (`generated.by` = `okf-enricher/...`), the input to the one-off verbatim
   * re-ingest (ADR-0025). Cross-org, service role; at most `limit` Sources,
   * in source id order, starting after the `after` cursor when given.
   */
  listEnrichedSources(limit: number, after?: string): Promise<
    Array<{ sourceId: string; collectionId: string }>
  >;
  /** Active, non-excluded FAQ titles reachable through Assistant Knowledge Links; no bodies. */
  listAssistantFaqOptions(assistantId: string): Promise<{ id: string; question: string }[]>;
  getConcept(id: string): Promise<Concept | null>;
  /**
   * How many chunks one Document has: the Chunks tab's count (#928), and the
   * difference between a Document that is stored and one that can be found.
   * A count rather than the rows, because the tab that lists them pages (#929).
   */
  countConceptChunks(conceptId: string): Promise<number>;
  /**
   * Live memory counts for the named pages of one Source (#932), keyed by
   * document path. Bounded by the caller's page of Documents rather than the
   * whole Source, and counted in the adapter rather than by an aggregate,
   * because PostgREST ships with aggregates off.
   */
  countLiveMemoriesByPath(
    sourceId: string,
    documentPaths: string[]
  ): Promise<Record<string, number>>;
  /**
   * The page's extraction record (#930), or null when nothing has tried yet.
   * Keyed on the pair that survives a re-crawl, not on the Document row.
   */
  getMemoryExtraction(
    sourceId: string,
    documentPath: string
  ): Promise<KnowledgeMemoryExtraction | null>;
  /** Every record for one Source: the Alert aggregates its failures. */
  listMemoryExtractions(sourceId: string): Promise<KnowledgeMemoryExtraction[]>;
  /**
   * Writes the record for one page, creating it on the first attempt.
   *
   * Upsert on `(source_id, document_path)` rather than insert-or-update by id,
   * because two crawls of the same site racing is ordinary and neither knows
   * whether the other already wrote the row.
   */
  recordMemoryExtraction(input: {
    organizationId: string;
    collectionId: string;
    sourceId: string;
    documentPath: string;
    bodyHash: string | null;
    status: KnowledgeMemoryExtractionStatus;
    memoryCount: number;
    capped: boolean;
    attempts: number;
    lastError: string | null;
    extractedAt: string | null;
  }): Promise<KnowledgeMemoryExtraction>;
  /**
   * Caches a Document's Summary, once (#931).
   *
   * Writes only where none is stored yet, and returns the row as it now
   * stands: two Members opening the same Document at the same moment both
   * generate, and the loser reads the winner's summary rather than replacing
   * it. Null when the Document is gone.
   */
  setConceptSummary(
    conceptId: string,
    input: { text: string; by: string; at: string }
  ): Promise<Concept | null>;
  /**
   * One page of a Document's chunks in body order, for the Chunks tab (#929).
   *
   * Ordered by `position`, with `created_at, id` beneath it for the chunks
   * written before that column existed (`20260920190000`). The embedding is
   * never selected: it never leaves the server, and 1536 floats a row would
   * dwarf the text the tab is for.
   */
  listDocumentChunks(
    conceptId: string,
    options?: { page?: number; pageSize?: number }
  ): Promise<{ items: DocumentChunkListItem[]; total: number }>;
  /**
   * Exact FAQ lookup for the widget's FAQ quick replies: the non-excluded
   * FAQ Concept (frontmatter.type = "FAQ") across the assistant's collections
   * whose question (frontmatter.title) matches case-insensitively.
   */
  findFaqConcept(
    assistantId: string,
    question: string
  ): Promise<{ concept: Concept; collectionName: string } | null>;
  /**
   * Concepts that have at least one chunk without an embedding, content
   * ingested while no embedding provider was available (or during a provider
   * outage), reachable only lexically. Feeds the re-embed backfill (#312).
   */
  listNullEmbeddingConceptIds(assistantId: string): Promise<string[]>;
  createConcept(input: {
    collectionId: string;
    sourceId: string | null;
    /** Present only while staging a Source replacement; staged rows stay hidden. */
    generationId?: string;
    path: string;
    frontmatter: ConceptFrontmatter;
    body: string;
  }): Promise<Concept>;
  updateConcept(
    id: string,
    patch: { frontmatter?: ConceptFrontmatter; body?: string },
    edit?: { actor: string; forceVersion?: boolean }
  ): Promise<Concept>;
  deleteConcept(id: string): Promise<void>;
  deleteChunksByConcept(conceptId: string): Promise<void>;
  setConceptExcluded(id: string, excluded: boolean): Promise<void>;
  saveChunks(
    chunks: Array<{
      conceptId: string;
      collectionId: string;
      /**
       * The chunk's Source (PRD #726). Retrieval scopes chunks by the
       * assistant↔source link table alone (#733); a null-source chunk (a
       * Concept with no Source) is unreachable by design.
       */
      sourceId?: string | null;
      content: string;
      /**
       * Zero-based index of this chunk within its Document body (#929). The
       * write path states it; absent, the adapter counts call order per
       * Document, which is only right when one call carries the whole body.
       */
      position?: number;
      embedding: number[] | null;
      /**
       * Which model produced `embedding`, as `provider:model` (#801, CYB-14).
       * Null when the chunk carries no embedding, or for rows that predate
       * the column; retrieval treats null as the current space.
       */
      embeddingSpace?: string | null;
    }>
  ): Promise<void>;
  searchChunks(
    assistantId: string,
    collectionId: string | null,
    query: { embedding: number[] | null; text: string; limit?: number; embeddingSpace?: string | null }
  ): Promise<KnowledgeSearchResult[]>;

  /**
   * The Teammate half of retrieval (#768): the same hybrid search, scoped by a
   * set of Knowledge Collections in one Organization instead of by an
   * Assistant's linked Sources. An empty `collectionIds` returns nothing and
   * makes no query, the caller that wanted everything has to say which
   * Collections it means.
   */
  searchCollectionChunks(
    organizationId: string,
    collectionIds: string[],
    query: { faqOnly?: boolean; embedding: number[] | null; text: string; limit?: number; embeddingSpace?: string | null }
  ): Promise<KnowledgeSearchResult[]>;

  /**
   * The other half of a Teammate's Knowledge Scope: individual Library Sources
   * (a website, a file, an FAQ) rather than whole Collections.
   *
   * Same contract as {@link searchCollectionChunks} in every respect that
   * matters, tenancy is decided by the database (a Source reaches its
   * Organization through its Collection, never through the caller's word for
   * it), an empty `sourceIds` returns nothing and makes no query, and the hits
   * carry the same Concept → Source citation shape (ADR-0002). The caller
   * unions the two; neither knows about the other.
   */
  searchSourceChunks(
    organizationId: string,
    sourceIds: string[],
    query: { embedding: number[] | null; text: string; limit?: number; embeddingSpace?: string | null }
  ): Promise<KnowledgeSearchResult[]>;

  // --- Org-level knowledge hub (PRD #726) -----------------------------------
  /**
   * One hub-table page of the Organization's Sources: per-kind tabs via
   * `filter.kinds`, plus search / status / linked-assistant filters and
   * 1-based pagination. Rows carry linked-assistant chips, Concept counts,
   * and (for FAQ Sources) an answer excerpt.
   */
  listOrgKnowledgeSources(
    organizationId: string,
    filter: OrgKnowledgeSourceFilter
  ): Promise<OrgKnowledgeSourcePage>;
  listOrgKnowledgeSourceOptions(
    organizationId: string,
    filter: { kinds: SourceKind[]; limit: number }
  ): Promise<OrgKnowledgeSourceOptions>;
  /**
   * The ids of the Sources linked to this Assistant, its retrieval corpus.
   * Post-contract (#733/#741) reach is the link set alone: a Collection is
   * org-owned and may hold Sources this Assistant never answers from, so an
   * assistant-scoped read narrows with this, never with a collectionId.
   */
  listAssistantSourceIds(assistantId: string): Promise<string[]>;
  /** The Assistants a Source is linked to (with per-assistant Direct access). */
  listSourceAssistantLinks(sourceId: string): Promise<AssistantSourceLink[]>;
  /**
   * Replaces the Source's full linked-assistant set. Links kept across the
   * call preserve their Direct access flag; new links start with it off.
   */
  setSourceAssistantLinks(
    sourceId: string,
    assistantIds: string[]
  ): Promise<void>;
  /** Flips Direct access on one existing (assistant, source) link. */
  setSourceDirectAccess(
    sourceId: string,
    assistantId: string,
    directAccess: boolean
  ): Promise<void>;
  /** Every FAQ with its full answer, newest first, the org-wide CSV export. */
  listOrgFaqs(organizationId: string): Promise<OrgFaqEntry[]>;
  /**
   * A Source's Concepts, path-ordered. Bounded (default 500) so one 10k-page
   * site can't flood a caller that wants the whole set.
   */
  listConceptsBySource(sourceId: string, limit?: number): Promise<Concept[]>;
  /**
   * One page of a Source's Documents for the drill-down table (#927), with
   * the total the heading counts. Bodies are left behind on purpose: fifty
   * crawled pages of markdown is megabytes a table has no use for.
   *
   * `ascending` orders by `createdAt`, which for a Document row is also when
   * its content last changed (a re-crawl replaces the row rather than editing
   * it), so it is the Updated column's sort.
   */
  listSourceDocuments(
    sourceId: string,
    options?: {
      page?: number;
      pageSize?: number;
      ascending?: boolean;
      /** Which column the reader clicked; `createdAt` is the default. */
      sort?: SourceDocumentSort;
      /** The Status header's filter: the same three states the badge shows. */
      trustTier?: import("@agent-hub/core").OkfTrustTier;
      status?: SourceDocumentStatus;
    }
  ): Promise<{ items: SourceDocumentListItem[]; total: number; qualityAvailable?: boolean }>;
  /**
   * The active Document at one page identity, `(source_id, path)`, or null.
   *
   * The pair is what `knowledge_memories` and the extraction record key on
   * (#926, #930), because a re-crawl mints a fresh row id per page; this is how
   * a job holding the pair reaches the row without paging the Source. Only the
   * active generation answers: a staged or retired row at the same path is not
   * the Document a reader sees.
   */
  getSourceDocumentByPath(
    sourceId: string,
    documentPath: string
  ): Promise<Concept | null>;

  // Publications
  createPublication(
    assistantId: string,
    config: PublicationConfig,
    createdBy?: string | null
  ): Promise<Publication>;
  listPublications(assistantId: string): Promise<Publication[]>;
  /** Unpublish: remove every Publication so the widget goes offline until the next publish. */
  deletePublications(assistantId: string): Promise<void>;
  getLatestPublication(assistantId: string): Promise<Publication | null>;
  getPublication(id: string): Promise<Publication | null>;

  // Conversations & messages
  /**
   * Exactly one owner: `assistantId` for widget/Preview traffic, `teammateId`
   * for a Teammate chat (#768). Passing both, or neither, is a caller bug the
   * database refuses through its check constraint.
   */
  createConversation(input: {
    /** Stable id used by the first turn so request retries reuse its thread. */
    id?: string;
    assistantId?: string | null;
    teammateId?: string | null;
    subjectType: ConversationSubject;
    subjectId: string;
    collectionId?: string | null;
    title?: string;
    metadata?: ConversationMetadata;
  }): Promise<Conversation>;
  listConversations(
    assistantId: string,
    subjectType: ConversationSubject,
    subjectId: string
  ): Promise<Conversation[]>;
  /**
   * One Member's thread history with one Teammate, newest first. Separate from
   * `listConversations` because the owner is a different column, not because
   * the read differs: a Teammate only ever talks to Members, so the subject
   * type is implied.
   */
  listTeammateConversations(
    teammateId: string,
    subjectId: string
  ): Promise<Conversation[]>;
  /**
   * One Member's threads across several Teammates, newest first, capped at 50:
   * the console sidebar's chat history. The caller names the Teammates (the
   * roster it already filtered by visibility) because a Conversation carries no
   * Organization of its own, and one query beats one per roster row.
   */
  listMemberTeammateConversations(
    teammateIds: string[],
    subjectId: string
  ): Promise<Conversation[]>;
  /** Atomically merge independent Teammates' harness snapshots in one Channel. */
  mergeChannelRuntimeState(input: {
    organizationId: string;
    channelId: string;
    patch: Record<string, unknown>;
  }): Promise<boolean>;
  /**
   * Append one message to a Teammate channel's transcript (#778).
   *
   * A behavioural method rather than a `table()` entry for one reason: the
   * transcript has an order, and two messages written in the same millisecond
   * (a reply and the chain-cap marker behind it) must read back in the order
   * they were written. Both implementations therefore guarantee a strictly
   * increasing `createdAt` per channel, which is what makes the generic
   * accessor's single-key sort insufficient here.
   */
  appendChannelMessage(input: {
    organizationId: string;
    channelId: string;
    authorType: ChannelAuthorType;
    authorUserId?: string | null;
    authorTeammateId?: string | null;
    content: unknown[];
    /** Everybody the message addressed: Members and Teammates alike. */
    mentions?: string[];
    /** The human trigger for AI turns, or the parent message for a human reply. */
    chainId?: string | null;
    trace?: StoredTurnTrace | null;
  }): Promise<ChannelMessage>;
  /**
   * The channel's most recent messages, oldest-first, capped (default 100).
   * Oldest-first because the caller renders a transcript, not a feed.
   */
  listChannelMessages(
    channelId: string,
    limit?: number
  ): Promise<ChannelMessage[]>;
  /** One bounded tail per Channel in a single adapter read. */
  listChannelMessageWindows(
    channelIds: string[],
    limitPerChannel?: number
  ): Promise<ChannelMessage[]>;
  /**
   * Every message one human message set off, oldest-first.
   *
   * Separate from the transcript read because the caps are counted from it: a
   * chain has to be accounted exactly, and slicing it out of "the last N
   * messages" would silently under-count on a busy channel.
   */
  listChannelChainMessages(
    channelId: string,
    chainId: string
  ): Promise<ChannelMessage[]>;
  /** One server-filtered, cursor-bounded Inbox window. */
  getInboxPage(organizationId: string, query: InboxQuery): Promise<InboxPage>;
  /** Org-wide values offered by Inbox filter controls. */
  getInboxFacets(organizationId: string): Promise<InboxFacets>;
  /** Transcript, Improvement links and verdicts for one selected Conversation. */
  getInboxConversationReview(
    conversationId: string
  ): Promise<InboxConversationReview>;
  getConversation(id: string): Promise<Conversation | null>;
  /** The Conversation a message belongs to (for resolving a message's
   * Retrieval Trace + Collection); null if the message is unknown. */
  getConversationForMessage(messageId: string): Promise<Conversation | null>;
  setConversationPinned(id: string, pinned: boolean): Promise<void>;
  /**
   * Changes the status, priority, Labels or assignee of many Conversations.
   * Returns the rows it wrote: a close leaves out one that a Member holds or a
   * Visitor waits in. Never moves `updatedAt`.
   */
  triageConversations(input: {
    ids: string[];
    patch: ConversationTriagePatch;
    actorId: string | null;
  }): Promise<Conversation[]>;
  /**
   * Puts one Conversation beyond the reach of the retention sweep, or releases
   * it (#801, CYB-12). A preservation obligation is per conversation, so
   * honouring one must not mean turning retention off for the organization.
   */
  setConversationLegalHold(id: string, legalHold: boolean): Promise<void>;
  /**
   * A Member takes a Conversation over from the Inbox (#1082). Compare-and-set
   * on "nobody holds it": returns the updated Conversation, or null when
   * another Member got there first (or the id is unknown). Ends a wait.
   */
  takeOverConversation(input: {
    conversationId: string;
    memberId: string;
    memberName: string;
    now: string;
  }): Promise<Conversation | null>;
  /**
   * Hands a held Conversation back to the AI. Only the holder's release
   * lands when `memberId` is given; null releases whoever holds it (an admin
   * override). Returns null when nothing was released.
   */
  releaseConversation(input: {
    conversationId: string;
    memberId: string | null;
  }): Promise<Conversation | null>;
  /**
   * Puts a Conversation in the Live operator waiting state (#1083). Refused
   * (null) while a Member holds it. `assignedMemberId` is the operator chosen
   * for it (#1084), or null to leave it in the shared queue.
   */
  startConversationWait(input: {
    conversationId: string;
    helpDeskId: string;
    channelId: string;
    timeoutMinutes: number;
    now: string;
    assignedMemberId?: string | null;
  }): Promise<Conversation | null>;
  /**
   * Assigns a still-waiting Conversation to an operator (#1084); null when it
   * is no longer waiting.
   */
  /** Renews an existing, live Available lease without reviving Away. */
  renewOperatorPresence(input: { organizationId: string; memberId: string; now: string }): Promise<boolean>;
  /**
   * One presence beat for the signed-in Member: they have the target open, or
   * `leave` it. Answers the other Members who have it open now, or null when
   * the caller cannot open it.
   */
  touchMemberPresence(input: {
    organizationId: string;
    memberId: string;
    kind: PresenceTargetKind;
    id: string;
    writing?: PresenceWriting | null;
    leave?: boolean;
  }): Promise<{ memberId: string; writing: PresenceWriting | null }[] | null>;
  assignWaitingConversation(input: {
    conversationId: string;
    memberId: string;
    now: string;
  }): Promise<Conversation | null>;
  /**
   * Assistant Conversations of this Organization whose stored state is
   * `waiting` or `held`. Whether a wait is still on is derived by the caller
   * (`effectiveOperatorState`), the database does not know the time.
   */
  listOperatorConversations(organizationId: string): Promise<Conversation[]>;
  /**
   * Starts response clocks. One whose Conversation already has a running clock
   * of that kind is left out, so a retried request keeps the first start. The
   * first operator message and the close end them, inside the adapter.
   */
  startResponseTargets(targets: Omit<ResponseTarget, "id" | "doneAt">[]): Promise<void>;
  /**
   * The clocks of these Conversations, newest start first, or with `lateAt`
   * the running ones already due by then, earliest due first.
   */
  listResponseTargets(
    organizationId: string,
    query: { conversationIds: string[] } | { lateAt: string; limit: number }
  ): Promise<ResponseTarget[]>;
  /**
   * Assignments made since `since` (ISO), newest first: the input of the
   * least-recently-assigned tie-break (#1084).
   */
  listOperatorAssignments(
    organizationId: string,
    since: string
  ): Promise<Array<{ memberId: string; assignedAt: string }>>;
  /** Shallow-merges the patch into the conversation's metadata. */
  updateConversationMetadata(
    id: string,
    patch: ConversationMetadata
  ): Promise<void>;
  /**
   * Close a Human review request (#841) only if it is still pending: the
   * compare-and-set behind "first decision wins". Returns the closed row, or
   * null when another decision (or the expiry sweep) got there first.
   */
  decideReviewRequest(
    id: string,
    patch: Pick<ReviewRequest, "status" | "decision" | "decidedBy" | "decidedByName" | "decidedAt">
  ): Promise<ReviewRequest | null>;
  /** Atomically open a gate with its protected admitted checkpoint. */
  openFlowGate(input:
    | { kind: "review"; gate: import("@agent-hub/core").ReviewRequestInput; continuation: import("@agent-hub/core").FlowContinuation }
    | { kind: "webhook"; gate: import("@agent-hub/core").WebhookSubscriptionInput; continuation: import("@agent-hub/core").FlowContinuation }
    /** A wait has no gate row: the checkpoint is all there is. */
    | { kind: "wait"; gate: { organizationId: string; assistantId: string; conversationId: string; flowId: string }; continuation: import("@agent-hub/core").FlowContinuation }
  ): Promise<{ kind: "review"; gate: ReviewRequest } | { kind: "webhook"; gate: WebhookSubscription } | { kind: "wait" }>;
  /** Close a wait once: true for the caller that did it, false when it was closed before. */
  settleFlowWait(id: string, input: { outcome: string; settledBy: string }): Promise<boolean>;
  /** Close new gate admission before deletion scans external subscriptions. */
  closeFlowGateAdmission(target: { assistantId: string } | { conversationId: string }): Promise<void>;
  /** Bounded repair for settled/stopped gates missing their durable resume job. */
  recoverFlowContinuations(limit?: number): Promise<void>;
  readFlowContinuation(id: string): Promise<{
    continuation: import("@agent-hub/core").FlowContinuation | null;
    originStatus: "running" | "completed" | "failed" | null;
  }>;
  /**
   * Closes a pending action approval (#958) exactly once: the same
   * compare-and-set, so a Member approving and the expiry sweep cannot both
   * land. Running it is `claimActionApprovalRun`, then `settleActionApprovalRun`
   * once the action has returned.
   */
  decideActionApproval(
    id: string,
    patch: ActionApprovalPatch
  ): Promise<ActionApproval | null>;
  /**
   * Claims the run of an approved action: the row comes back when this caller
   * may run it, null when it is not approved, has already run, or is claimed
   * by a run that started after `staleBefore` and may still be going. A
   * compare-and-set, so of two clicks on an approved card exactly one runs.
   * A claim older than `staleBefore` is taken over: its run died without
   * settling, and the action has not been stamped as run.
   */
  claimActionApprovalRun(
    id: string,
    claim: { now: string; staleBefore: string }
  ): Promise<ActionApproval | null>;
  /**
   * Ends a claimed run. `ran` stamps `executedAt`, after which nothing claims
   * it again; `failed` releases the claim, so the Member can try once more
   * instead of being told the request was already decided. `claimedAt` is the
   * `now` the claim was taken with, and a release only lands while the claim is
   * still that one: a run that outlived its lease cannot free its successor's.
   */
  settleActionApprovalRun(
    id: string,
    outcome: "ran" | "failed",
    claimedAt: string
  ): Promise<void>;
  /**
   * Closes a pending webhook subscription (#842) exactly once: the row is
   * written only while still `pending`, so of two racing callbacks, or a
   * callback racing the expiry sweep, exactly one transition lands and the
   * other reads null. The same compare-and-set as `decideReviewRequest`; a
   * read-then-write here was the hole that let a sweep flip a just-received
   * row to expired and drop its payload.
   */
  settleWebhookSubscription(
    id: string,
    patch: Pick<WebhookSubscription, "status"> &
      Partial<Pick<WebhookSubscription, "payload" | "receivedAt">>
  ): Promise<WebhookSubscription | null>;
  /** Atomically appends one forward referral link to conversation metadata. */
  appendConversationReferral(
    id: string,
    referral: NonNullable<ConversationMetadata["referredTo"]>[number]
  ): Promise<void>;
  /** CAS-merges a session patch; false means the caller must reload/retry. */
  mergeConversationSessionState(input: {
    id: string;
    expectedVersion: number;
    patch: Record<string, unknown>;
  }): Promise<boolean>;
  claimConversationTurn(input: {
    conversationId: string;
    requestId: string;
    workerId: string;
    now: string;
    staleBefore: string;
  }): Promise<{
    status: "claimed" | "running" | "completed";
    leaseToken: string | null;
    assistantMessageId: string | null;
  }>;
  /** Fenced atomic commit: assistant message, outbox rows, and turn completion. */
  commitConversationTurn(input: {
    conversationId: string;
    requestId: string;
    leaseToken: string;
    content: unknown[];
    flowId?: string | null;
    flowName?: string | null;
    trace?: StoredTurnTrace | null;
    deferredEffects?: unknown[];
    now: string;
  }): Promise<StoredMessage | null>;
  failConversationTurn(input: {
    conversationId: string;
    requestId: string;
    leaseToken: string;
    error: string;
    now: string;
  }): Promise<boolean>;
  deleteConversation(id: string): Promise<void>;
  listMessages(conversationId: string): Promise<StoredMessage[]>;
  /** System-only post-commit scoring; merges the trace and first daily Alert atomically. */
  recordMessageModeration(organizationId: string, messageId: string, check: import("@agent-hub/core").GuardrailTraceEntry): Promise<void>;
  getMessage(id: string): Promise<StoredMessage | null>;
  /** Recent conversation messages, returned oldest-first for model history. */
  listRecentMessages(
    conversationId: string,
    limit: number
  ): Promise<StoredMessage[]>;
  appendMessage(input: {
    conversationId: string;
    /** Stable per-turn id; one message per role is persisted for a replay. */
    requestId?: string;
    role: "user" | "assistant";
    content: unknown[];
    flowId?: string | null;
    flowName?: string | null;
    /**
     * The turn's Thinking Steps, already capped and redacted by the runtime.
     * Absent (or null) for user messages and for turns that did no agentic
     * work, the Inbox renders no panel for those.
     */
    trace?: StoredTurnTrace | null;
    /** Serializable effects atomically enqueued with an assistant message. */
    deferredEffects?: unknown[];
  }): Promise<StoredMessage>;
  /**
   * A Member's reply to the Visitor (`operator`) or a line about the
   * Conversation (`system`, "Dana joined the conversation"), #1082. Never an
   * AI answer, so it carries no flow, trace or deferred effects.
   */
  appendOperatorMessage(input: {
    conversationId: string;
    role: "operator" | "system";
    text: string;
    authorMemberId: string;
    authorName: string;
  }): Promise<StoredMessage>;
  /**
   * Messages written at or after `after` (an ISO timestamp), oldest first:
   * what the Widget and the Inbox poll for while a Conversation is held or
   * waiting. Inclusive, so a same-millisecond write is never skipped; callers
   * de-duplicate by id.
   */
  listMessagesSince(conversationId: string, after: string): Promise<StoredMessage[]>;
  claimTurnEffects(input: {
    messageId?: string | null;
    workerId: string;
    now: string;
    staleBefore: string;
    limit: number;
  }): Promise<
    Array<{
      id: string;
      organizationId: string;
      conversationId: string;
      messageId: string;
      payload: unknown;
      attempts: number;
      leaseToken: string;
    }>
  >;
  settleTurnEffect(input: {
    id: string;
    leaseToken: string;
    now: string;
    succeeded: boolean;
    error?: string;
  }): Promise<boolean>;
  setMessageFeedback(
    messageId: string,
    feedback: -1 | 0 | 1,
    reaction?: FeedbackReactionId | null,
  ): Promise<void>;
  /**
   * Organizations that opted into a trace-retention window (#573), for the
   * cron sweep. Orgs with the keep-forever default are not returned.
   */
  listTraceRetentionPolicies(): Promise<
    Array<{ organizationId: string; retentionDays: number }>
  >;
  /**
   * Strips the stored Turn Trace from this organization's messages older than
   * the cutoff; content, feedback and timestamps stay. Idempotent, a cleared
   * trace never matches again. Returns how many messages were swept.
   */
  /** At most `limit` messages per call, oldest first; call again while it returns `limit`. */
  clearExpiredTraces(organizationId: string, cutoffIso: string, limit?: number): Promise<number>;
  /**
   * Every organization that opted into a transcript-retention window (#801,
   * CYB-12). Cross-org, the nightly sweep's read; organizations that kept the
   * default (keep forever) are absent rather than present with a null.
   */
  listTranscriptRetentionPolicies(): Promise<
    Array<{ organizationId: string; retentionDays: number }>
  >;
  /**
   * Every organization that opted into a message or Improvement retention
   * window (Settings > Data retention). Cross-org, the nightly sweep's read;
   * organizations that keep forever are absent.
   */
  listRetentionPolicies(
    kind: "messages" | "improvements"
  ): Promise<Array<{ organizationId: string; retentionDays: number }>>;
  /**
   * Deletes this organization's messages created before the cutoff from
   * Conversations that stay, skipping legal holds, and stamps each touched
   * Conversation's `messagesDeletedThrough`. At most `limit` per call, oldest
   * first; call again while it returns `limit`. Internal Notes past the cutoff
   * go in the same call; they are not counted and stamp nothing.
   */
  deleteExpiredMessages(organizationId: string, cutoffIso: string, limit?: number): Promise<number>;
  /**
   * Deletes this organization's Improvements not updated since the cutoff,
   * whatever their status. At most `limit` per call, oldest first.
   */
  deleteExpiredImprovements(organizationId: string, cutoffIso: string, limit?: number): Promise<number>;
  /**
   * Deletes this organization's Conversations older than the cutoff, messages
   * and links included, skipping any under legal hold. Idempotent, a deleted
   * conversation never matches again. Returns how many were removed.
   */
  deleteExpiredConversations(
    organizationId: string,
    cutoffIso: string,
    /** At most this many per call, oldest first; call again while it returns `limit`. */
    limit?: number
  ): Promise<number>;
  /**
   * Deletes this organization's Visitor memories (#664) last updated before
   * the cutoff: facts distilled from transcripts follow the transcripts'
   * retention window. At most `limit` per call, oldest first.
   */
  deleteExpiredMemories(organizationId: string, cutoffIso: string, limit?: number): Promise<number>;
  /**
   * Deletes this organization's Work Activity created before the cutoff
   * (#1051): the log follows the transcript retention window. At most `limit`
   * per call, oldest first.
   */
  deleteExpiredWorkActivity(organizationId: string, cutoffIso: string, limit?: number): Promise<number>;

  // Insights (org-wide analytics)
  /**
   * Bounded Insights Overview (KPI cards + time series + breakdowns),
   * aggregated org-side by an RLS-safe SQL function in production and computed
   * in memory by the demo adapter, never returns raw Conversations/Messages.
   */
  getInsightsOverview(
    organizationId: string,
    filters: InsightsFilter
  ): Promise<InsightsOverview>;

  /**
   * Appends one validation record to an Improvement: a Member's widget check,
   * or a pending replay whose background job is queued in the same write.
   * Refuses an Improvement, Assistant or Publication outside the Organization.
   */
  createImprovementValidation(organizationId: string, input: Omit<ImprovementValidation, "id" | "createdAt" | "organizationId">): Promise<ImprovementValidation>;
  /**
   * A fingerprint of the Assistant's latest Publication and its linked
   * Sources and Concepts. A validation recorded under another fingerprint is
   * stale.
   */
  getAssistantValidationSnapshot(assistantId: string): Promise<string>;

  // Improvements (AI-answer-quality tracker)
  listImprovements(organizationId: string): Promise<ImprovementListItem[]>;
  /**
   * One page of the board, newest `seq` first; `cursor` is the last seq of the
   * previous page. `status` narrows the page to one lane, which is how the
   * board pages each lane on its own instead of windowing the whole tracker.
   */
  listImprovementsPage(
    organizationId: string,
    input: { limit: number; cursor?: string | null; status?: ImprovementStatus } & ImprovementQuery
  ): Promise<{ items: ImprovementListItem[]; nextCursor: string | null }>;
  /**
   * The Improvements assigned to one Member, archived ones left out: the half
   * of My Tasks that is not Tasks (ADR-0027). Its own read rather than a
   * filter over `listImprovements`, which returns the whole tracker.
   */
  listImprovementsAssignedTo(organizationId: string, assigneeId: string): Promise<Improvement[]>;
  /** Authoritative lane sizes, every status present even when zero. */
  countImprovementsByStatus(
    organizationId: string,
    filters?: ImprovementQuery
  ): Promise<Record<ImprovementStatus, number>>;
  getImprovement(id: string): Promise<Improvement | null>;
  createImprovement(
    organizationId: string,
    input: {
      title: string; description?: string; createdBy?: string | null; messageId?: string | null;
      source?: import("@agent-hub/core").OutboundWebhookData<"improvement.created">["source"];
      assistantId?: string | null;
    }
  ): Promise<Improvement>;
  updateImprovement(id: string, patch: ImprovementPatch): Promise<Improvement>;
  deleteImprovement(id: string): Promise<void>;
  /** The Suggested Fix drafted for an improvement, or null. */
  getImprovementProposal(improvementId: string): Promise<ImprovementProposal | null>;
  /**
   * The same row addressed by its own id. Exists because a proposal is
   * *updated* by proposal id, and the org-pinned view (which stands in for RLS
   * when the caller has no usable session, #770) has to answer "whose is this?"
   * before it lets that update through.
   */
  getImprovementProposalById(id: string): Promise<ImprovementProposal | null>;
  /** Creates (or replaces) the draft Suggested Fix for an improvement. */
  createImprovementProposal(input: {
    improvementId: string;
    organizationId: string;
    payload: ImprovementProposalPayload;
  }): Promise<ImprovementProposal>;
  /** Advances a Suggested Fix (accept records the created Concept; dismiss the reason). */
  updateImprovementProposal(
    id: string,
    patch: {
      status?: ImprovementProposalStatus;
      dismissReason?: string;
      acceptedConceptId?: string | null;
    }
  ): Promise<ImprovementProposal>;
  // Routines (#772). The CRUD rides `table("teammateRoutines")`; these two do
  // not, because a lease and a run record are not mechanical column writes.
  /**
   * Enabled routines that *might* be due (cross-org, service role): last run
   * absent or older than the loosest cadence window. The exact per-routine
   * rule is `isRoutineDue` in the domain package, applied by the caller, so
   * the schedule is written once rather than once per adapter.
   */
  listDueRoutineCandidates(input: {
    before: string;
    limit: number;
  }): Promise<TeammateRoutine[]>;
  /**
   * Compare-and-set the lease: stamps `lastRunAt` only if it still holds the
   * value the caller read, and returns null when another tick got there first.
   * That is what keeps two overlapping cron ticks from running one routine
   * twice, without a separate lock table.
   */
  claimTeammateRoutine(
    id: string,
    expectedLastRunAt: string | null,
    now: string
  ): Promise<TeammateRoutine | null>;
  /** Records how a run ended. Touches only the outcome columns. */
  recordTeammateRoutineRun(
    id: string,
    input: { status: RoutineRunStatus; detail: string }
  ): Promise<void>;

  /**
   * The next Task number in a Project (#1049): the per-Project counter behind
   * `WEB-12`. Behavioural because it is a compare-and-increment the generic
   * accessor cannot express; the database refuses a caller who cannot write
   * the Project.
   */
  nextTaskSeq(projectId: string): Promise<number>;

  // Memory documents (#771): the three prompt-injected layers and their
  // history. Behavioural rather than a mapped table, because a write is an
  // upsert plus an append plus a size cap, and a revert reads the history back.
  /**
   * One layer's document, or null when nobody has written it yet. Absent is a
   * real state, not an error: it is what every Member and every Teammate starts
   * with, and it injects nothing.
   */
  getMemoryDocument(
    organizationId: string,
    owner: MemoryDocumentOwner
  ): Promise<MemoryDocument | null>;
  /**
   * Replace a layer's body and record who did it.
   *
   * One method rather than create + update + log, because the three must not
   * come apart: a body that changed with no history entry is exactly the write
   * a Member could not audit or revert. Creates the document on first write.
   */
  writeMemoryDocument(input: {
    organizationId: string;
    owner: MemoryDocumentOwner;
    body: string;
    /** What the writer says it did, kept on the history entry. */
    note?: string;
    /** The Teammate that wrote it; null when a Member edited it themselves. */
    teammateId?: string | null;
    /** The Member it is attributed to. */
    authorId?: string | null;
    /**
     * The `updatedAt` of the document the new body was written from, or null
     * when the writer saw no document. A mismatch throws
     * MemoryDocumentConflictError instead of overwriting. Omitted, the write
     * is still a compare-and-set against the adapter's own read.
     */
    expectedUpdatedAt?: string | null;
  }): Promise<MemoryDocument>;
  /**
   * The write history, newest first.
   *
   * Organization-first like `getMemoryDocument`, and not because the document
   * id is ambiguous: it is so this method can be handed to an API key at all.
   * The key surface runs on the service-role client with RLS bypassed, behind
   * the org-pinned proxy, and that proxy can only pin a method whose
   * Organization is an argument it controls. A `(documentId)` signature would
   * have been a cross-tenant read the moment any operation took the id from
   * caller input.
   */
  listMemoryDocumentEntries(
    organizationId: string,
    documentId: string,
    limit?: number
  ): Promise<MemoryDocumentEntry[]>;
  /**
   * Restore the body as it stood before one entry, and record *that* as a new
   * entry. History is append-only: undoing a write is another write, so the
   * record still shows both.
   */
  revertMemoryDocument(input: {
    entryId: string;
    authorId?: string | null;
  }): Promise<MemoryDocument>;

  /** Flagged answers (+ conversation context) attached to an improvement. */
  listImprovementMessages(improvementId: string): Promise<ImprovementAssociation[]>;
  getImprovementAssociationPage(
    improvementId: string,
    page?: { offset?: number; limit?: number }
  ): Promise<ImprovementAssociationPage>;
  linkImprovementMessage(improvementId: string, messageId: string): Promise<void>;
  unlinkImprovementMessage(improvementId: string, messageId: string): Promise<void>;
  /** Improvement links for a conversation's messages (Inbox chips). */
  listConversationImprovementLinks(
    conversationId: string
  ): Promise<ImprovementMessageLink[]>;

  // Alerts (operational health)
  listAlerts(organizationId: string): Promise<Alert[]>;
  /** Newest active alerts, capped, the shell's bottom-right notification stack. */
  listActiveAlerts(organizationId: string, limit?: number): Promise<Alert[]>;
  /** Active-alert count for the sidebar badge. */
  countActiveAlerts(organizationId: string): Promise<number>;
  /** Raise an alert; refreshes the active alert with the same sourceKey instead of duplicating. */
  raiseAlert(
    organizationId: string,
    input: {
      type: AlertType;
      title: string;
      detail: string;
      sourceKey?: string | null;
    }
  ): Promise<Alert>;
  updateAlert(id: string, patch: Partial<Pick<Alert, "type" | "title" | "detail" | "status">>, updatedBy?: string | null): Promise<Alert>;
  resolveAlert(id: string, resolvedBy?: string | null): Promise<Alert>;
  /** Auto-resolve active alerts with this sourceKey (underlying issue cleared). */
  resolveAlertsByKey(organizationId: string, sourceKey: string): Promise<void>;

  // AI usage ledger (cost accounting)
  /** Append usage rows for a turn; called post-commit, failures are isolated by the caller. */
  recordAiUsage(rows: AiUsageInput[]): Promise<void>;
  /** Append a runtime telemetry event (ADR-0011); post-commit, failures isolated by the caller. */
  recordRuntimeEvent(event: RuntimeEventInput): Promise<void>;

  // Sensitive-object access ledger (#801, CYB-05). Append-only: there is no
  // update or delete, here or in the table's policies.
  /**
   * Record one attempt to read a private object. Written by the proxy that
   * served (or refused) it, on the service-role client: a Member must not be
   * able to write their own audit trail.
   */
  recordObjectAccess(event: ObjectAccessEventInput): Promise<void>;
  /**
   * Newest first. Reading the ledger is an administrative act. `offset` pages
   * a window longer than one `limit`: the detection tick walks a whole
   * baseline horizon page by page rather than trusting one page to hold it.
   */
  listObjectAccessEvents(
    organizationId: string,
    options?: { limit?: number; offset?: number; objectPath?: string; sinceIso?: string }
  ): Promise<ObjectAccessEvent[]>;

  // Retention-sweep deletion audit (#801, CYB-12). Append-only, like the
  // access ledger: there is no update or delete, here or in the policies.
  /**
   * Record one organization's retention tick: the policy that ran, its
   * window, and what it removed (or the error that stopped it). Written by
   * the cron on the service role; the audit must outlive the deletion.
   */
  recordRetentionSweep(event: RetentionSweepEventInput): Promise<void>;
  /**
   * Deletes ledger rows older than the cutoff, every organization at once
   * (#801, CYB-19): operational retention for security telemetry that carries
   * IP and user agent, not a tenant policy. Service-role only in practice,
   * the table has no delete policy. Returns how many rows went.
   */
  purgeExpiredObjectAccessEvents(cutoffIso: string): Promise<number>;
  /**
   * Deletes Flow Runs created before the cutoff, oldest first, at most `limit`
   * per call. Cross-org, service role only. Returns how many rows went.
   */
  purgeExpiredFlowRuns(cutoffIso: string, limit?: number): Promise<number>;
  /**
   * Deletes Member Notifications created before the cutoff, oldest first, at
   * most `limit` per call (#1067). Cross-org, the nightly retention sweep's
   * write path (service role only). Returns how many rows went.
   */
  purgeExpiredMemberNotifications(cutoffIso: string, limit?: number): Promise<number>;
  /**
   * Tells whoever answers for a Conversation that its response clock is close to
   * its target, or past it. Each clock raises each notice once, however many
   * calls overlap. Null means every Organization. Service role only. Returns how
   * many notices were raised.
   */
  raiseResponseTargetNotices(organizationId: string | null, now: string, limit?: number): Promise<number>;
  /** Records that the email job is done with these notices. Service role only. */
  markMemberNotificationsEmailed(ids: string[], at: string): Promise<void>;
  /**
   * Hard-deletes Task comments soft-deleted before the cutoff (#1055), every
   * organization at once, oldest first, at most `limit` per call: the ten-minute
   * Undo is over, and this is what makes a delete final. Service role only.
   */
  purgeDeletedTaskComments(cutoffIso: string, limit?: number): Promise<number>;
  /**
   * The same final delete for Internal Notes on Conversations. Skips a
   * Conversation under legal hold. Service role only.
   */
  purgeDeletedConversationNotes(cutoffIso: string, limit?: number): Promise<number>;
  /**
   * Links a Conversation to the Contact with this email, making one when there
   * is none. For an email a Visitor typed: it does nothing for anybody but an
   * anonymous Visitor, or in a Conversation already linked. Service role only.
   */
  identifyConversationContact(conversationId: string, email: string, name?: string | null): Promise<void>;
  /** Newest last seen first. Every number is over the Conversations the reader may open. */
  getContactsPage(
    organizationId: string,
    query: { search?: string; cursor?: string | null; limit?: number }
  ): Promise<ContactsPage>;
  /** Null for a Contact the reader may not see. */
  getContactSummary(contactId: string): Promise<ContactSummary | null>;
  /** Moves everything of `droppedId` to `keepId`, which wins on equal values. */
  mergeContacts(keepId: string, droppedId: string): Promise<void>;
  previewContactErasure(contactId: string): Promise<ContactErasurePreview | null>;
  /**
   * Deletes a Contact, every Conversation of theirs and what was remembered
   * about them, and leaves the memory watermark. Refused as a whole while one
   * Conversation is under legal hold.
   */
  eraseContact(contactId: string): Promise<void>;
  /**
   * Deletes Contacts with no Conversation left and no change since the cutoff,
   * at most `limit` per call. Service role only. Returns how many went.
   */
  deleteExpiredContacts(organizationId: string, cutoffIso: string, limit?: number): Promise<number>;

  /**
   * What a chat's link shows the caller, or null for every reason not to show
   * it. An id that is not a uuid is null without a query.
   */
  readSharedChat(shareId: string): Promise<SharedChatRead | null>;

  // Trash
  /**
   * Moves one thing to the Trash: its rows become a snapshot and are deleted, in
   * one transaction. Answers the Trash item's id. Throws `TrashRefusal`
   * when it cannot, and never deletes for good instead. Service role only, like
   * the three below; the caller has already checked who is asking.
   */
  moveToTrash(organizationId: string, kind: TrashKind, id: string, memberId: string | null): Promise<string>;
  /** What can still be restored, newest first. */
  listTrash(organizationId: string): Promise<TrashItem[]>;
  /**
   * Puts an item back with the same id. `gone` when it is not in the Trash any
   * more, `orphaned` when what it belonged to was deleted: it then stays there.
   */
  restoreFromTrash(organizationId: string, trashId: string): Promise<"restored" | "gone" | "orphaned">;
  /**
   * Deletes one item for good or, with null, every expired one, at most `limit`.
   * `objectPaths` are the uploads to remove from Storage now.
   */
  purgeTrash(
    item: { organizationId: string; id: string } | null,
    limit?: number
  ): Promise<{ removed: number; objectPaths: string[] }>;
  /** Input+output tokens the organization consumed today (UTC), the budget pre-turn check. */
  getOrgTokensUsedToday(organizationId: string): Promise<number>;
  /** Estimated EUR cost (see pricing.ts) of today's (UTC) usage, the euro budget pre-turn check. */
  getOrgCostUsedToday(organizationId: string): Promise<number>;
  /**
   * Recomputes the last `days` UTC days (today included) of the usage_daily
   * rollup from the raw ledger. Cross-org, the rollup-usage cron's write
   * path (service role). Idempotent; returns rows upserted.
   */
  rollupUsageDaily(days?: number): Promise<number>;
  /**
   * The rollup-usage cron's entry point: recomputes every day after the last
   * one a run closed (at least the two-day window, at most `maxDays`), so a
   * missed night heals on the next instead of leaving that day short for
   * good. Service role. Returns rows upserted.
   */
  rollupUsageCatchUp(maxDays?: number): Promise<number>;
  /**
   * The org's daily usage for the last `days` UTC days, split by call kind
   * (chat vs embedding) and credential kind: closed days from the rollup,
   * today aggregated live from the raw ledger. Newest day first.
   */
  getOrgUsageDaily(organizationId: string, days?: number): Promise<UsageDailyRow[]>;
  /**
   * Usage over an arbitrary `[from, to)` window (ISO instants), grouped per
   * resource/credential/provider/model so the caller can price it in credits.
   * Closed days come from the rollup, the partial ends live from the raw
   * sources; the ranges are disjoint, so nothing is counted twice.
   */
  getOrgUsageMeters(
    organizationId: string,
    from: string,
    to: string
  ): Promise<UsageMeterRow[]>;
  /**
   * Record one non-model operation (#854): an outbound API request, an email,
   * an inbound flow run, a webhook. Counted, never priced.
   */
  recordUsageEvents(events: UsageEventInput[]): Promise<void>;
  /** Non-model operations over an arbitrary `[from, to)` window, grouped. */
  getOrgUsageEvents(
    organizationId: string,
    from: string,
    to: string
  ): Promise<UsageEventRow[]>;
  /**
   * Usage over an arbitrary `[from, to)` window grouped by *who* spent it
   * (#848), at the whole-spender-tuple grain plus provider/model so the caller
   * prices it in credits. Pivot onto a single dimension with `rankSpenders`;
   * summing across dimensions double-counts a row that names two identities.
   */
  getOrgUsageSpenders(
    organizationId: string,
    from: string,
    to: string
  ): Promise<UsageSpenderRow[]>;
  /**
   * What the Insights Dashboard derives from, over an arbitrary `[from, to)`
   * window: model calls, finished Conversation Turns (with a latency histogram
   * bucket rather than raw durations), verifier verdicts and Visitor
   * Conversations, each grouped by UTC day at a grain every Dashboard filter
   * selects whole rows of. `computeUsageDashboard` does the pivots.
   */
  getModerationCounts(organizationId: string, from: string, to: string, assistantId?: string): Promise<import("@agent-hub/core").ModerationCounts | null>;
  getOrgDashboardFacts(
    organizationId: string,
    from: string,
    to: string
  ): Promise<DashboardFacts>;
  /** The org's daily budget, or null when none is configured. */
  getOrgBudget(organizationId: string): Promise<OrgBudget | null>;
  /** Create or update the org's budget (admins only via RLS). */
  setOrgBudget(
    organizationId: string,
    input: {
      dailyTokenLimit: number | null;
      dailyEuroLimit: number | null;
      enforcement: BudgetEnforcement;
    }
  ): Promise<OrgBudget>;
  reserveOrgBudget(input: {
    organizationId: string;
    maxTokens: number;
    maxEur: number;
    observedCostEur: number;
    now: string;
    expiresAt: string;
  }): Promise<string | null>;
  /** Atomically records the turn's usage and releases its hard-budget reservation. */
  settleOrgBudgetReservation(id: string, rows: AiUsageInput[]): Promise<boolean>;
  releaseOrgBudgetReservation(id: string): Promise<boolean>;

  // Turn concurrency admission (service role)
  /**
   * Takes one slot in every scope, or none: returns a lease id when each scope
   * has fewer than its `limit` unexpired leases, null when any is full. A lease
   * stops counting at `expiresAt` whether or not it is released, which is what
   * frees the slot of a turn whose function died mid-answer.
   */
  acquireTurnConcurrency(input: {
    scopes: { key: string; limit: number }[];
    now: string;
    expiresAt: string;
  }): Promise<string | null>;
  /** Frees every slot the lease holds. False when it was already gone. */
  releaseTurnConcurrency(leaseId: string): Promise<boolean>;

  // Standing goals (scheduled golden-question checks)
  /** Throws when the assistant already has ASSISTANT_GOAL_CAP goals. */
  createAssistantGoal(
    assistantId: string,
    input: { question: string; expectations: GoalExpectations }
  ): Promise<AssistantGoal>;
  /**
   * Atomically claims due, active goals (cross-org, service role): stamps
   * last_run_at as the lease so concurrent ticks never double-run a goal.
   * Returned rows still carry the previous last_result/last_detail.
   */
  claimDueAssistantGoals(input: {
    dueBefore: string;
    limit: number;
  }): Promise<AssistantGoal[]>;
  /** Appends a run to the goal ledger (capped retention) and updates the goal's last result. */
  recordAssistantGoalRun(
    goalId: string,
    input: { pass: boolean; detail: string; durationMs: number }
  ): Promise<void>;

  // Answer verification (independent verifier)
  /**
   * Atomically claims unverified generative answers before grading (cross-org,
   * service role): stamps a per-message claim so concurrent ticks never
   * double-grade. A claim older than `staleBefore` is re-claimable, so a
   * crashed run retries on the next tick. The one-verdict-per-message
   * constraint stays the final backstop.
   */
  claimUnverifiedAnswers(input: {
    limit: number;
    staleBefore: string;
  }): Promise<VerifiableAnswer[]>;
  /**
   * Releases a verifier claim without recording a verdict, so the next tick
   * can re-grade immediately (the tick chose not to, or could not, grade it).
   * Only an abrupt crash leaves a claim to expire on its own.
   */
  releaseAnswerVerifierClaim(messageId: string): Promise<void>;
  /** Records the verdict; returns false when the message was already verified (idempotence). */
  recordAnswerVerdict(input: AnswerVerdictInput): Promise<boolean>;

  // Flow trust ledger (earned autonomy tiers)
  /** Graded signals newest-first (cross-org, service role): verdicts + unverdicted explicit feedback. */
  listTrustSignals(input: { limit: number }): Promise<TrustSignal[]>;
  /** Upserts one materialized row; returns the tier it replaced (null on first materialization). */
  upsertFlowTrust(
    input: Omit<FlowTrust, "previousTier" | "computedAt">
  ): Promise<{ previousTier: TrustTier | null }>;
  listFlowTrust(assistantId: string): Promise<FlowTrust[]>;
  getFlowTrust(assistantId: string, flowId: string): Promise<FlowTrust | null>;
  /**
   * Appends a tier-transition event to the demotion-history ledger (service
   * role), applying capped retention. Called once per genuine transition
   * during nightly materialization.
   */
  recordFlowTrustEvent(input: {
    organizationId: string;
    assistantId: string;
    flowId: string;
    fromTier: TrustTier | null;
    toTier: TrustTier;
    runs: number;
    passes: number;
  }): Promise<void>;

  // Compost loop (weekly exhaust → proposed Improvements)
  /**
   * Atomically claims due assistants for a compost pass (cross-org, service
   * role): stamps a per-assistant claim at window start so a second tick in the
   * same window sees the assistant as not-due before any digest or model call.
   * A claim older than `staleBefore` is re-claimable, so a crashed run retries
   * next window.
   */
  claimDueCompostAssistants(input: {
    dueBefore: string;
    staleBefore: string;
    limit: number;
  }): Promise<DueCompostAssistant[]>;
  /** The assistant's exhaust since `since`, every input optional by construction. */
  getCompostDigest(assistantId: string, since: string): Promise<CompostDigest>;
  /** Records the run (idempotence marker + clean-week evidence). */
  recordCompostRun(input: {
    assistantId: string;
    organizationId: string;
    windowStart: string;
    windowEnd: string;
    proposals: number;
    clean: boolean;
  }): Promise<void>;
  /** Per-org compost opt-out (default opted in). */
  setCompostOptOut(organizationId: string, optOut: boolean): Promise<void>;
  /** Whether the org has opted out of the compost loop (default false). */
  getCompostOptOut(organizationId: string): Promise<boolean>;
  /** Whether Members may use their own local AI subscription in Preview. */
  setPersonalAiSubscriptionsAllowed(organizationId: string, allowed: boolean): Promise<void>;
  /** Personal local AI subscriptions are disabled by default per Organization. */
  getPersonalAiSubscriptionsAllowed(organizationId: string): Promise<boolean>;

  // Local-connector relay (server-only; requires a service-role Db, the
  // relay tables carry no RLS policies, so RLS-scoped clients see nothing).
  /**
   * Atomically consumes the unused, unexpired pairing matching the hashed
   * code + origin (a one-time compare-and-set on `usedAt`). Returns the
   * consumed pairing, or null when no such pairing exists / it was already
   * used / it expired, the three cases are indistinguishable by design.
   */
  consumeLocalConnectorPairing(input: {
    codeHash: string;
    origin: string;
    now: string;
  }): Promise<LocalConnectorPairing | null>;
  /**
   * Non-revoked devices of this member paired to this origin and seen since
   * `seenAfter`, newest-seen first. Devices that never reported a heartbeat
   * (`lastSeenAt` null) are excluded.
   */
  listFreshLocalConnectorDevices(input: {
    organizationId: string;
    userId: string;
    origin: string;
    seenAfter: string;
    limit?: number;
  }): Promise<LocalConnectorDevice[]>;
  /**
   * Deletes the device's expired jobs (a server request may disappear after
   * the connector claimed its job, expired work must not linger), then
   * atomically claims its oldest pending unexpired job (pending → claimed).
   * Returns the claimed job, or null when there is no work or a concurrent
   * claim won.
   */
  claimNextLocalInferenceJob(input: {
    deviceId: string;
    now: string;
    /**
     * Whether this claim also deletes the device's expired jobs. The sweep
     * exists so an abandoned prompt cannot linger, but it does not need to
     * run on every 1s poll: the relay gates it to the heartbeat cadence, so
     * an expired prompt lives at most HEARTBEAT_MS longer. Defaults to true.
     */
    sweep?: boolean;
  }): Promise<LocalInferenceJob | null>;
  /**
   * Records the connector's outcome for a job it claimed: claimed → failed
   * when `error` is set, claimed → completed otherwise. The update is scoped
   * to the owning device and the claimed status, so a stale or foreign
   * completion is a no-op; returns whether a row transitioned.
   */
  completeLocalInferenceJob(input: {
    jobId: string;
    deviceId: string;
    result?: Record<string, unknown> | null;
    error?: string | null;
    now: string;
  }): Promise<boolean>;

  // Platform settings (single-row, service-role only, org members can
  // neither read nor write; see docs/agentic-chat-runtime.md)
  /** The stored platform-wide system-prompt override ("" = use the shipped default). */
  getPlatformSystemPromptOverride(): Promise<string>;
  /** Persists the platform prompt override, stamping the editing owner. */
  setPlatformSystemPrompt(prompt: string, updatedBy: string): Promise<void>;
  /** Platform-owner additions to the built-in Eval chat-model catalog. */
  listPlatformEvalModels(): Promise<PlatformEvalModel[]>;
  addPlatformEvalModel(model: PlatformEvalModel): Promise<void>;
  /** Removes one catalog addition; a model already gone is not an error. */
  removePlatformEvalModel(provider: PlatformEvalModel["provider"], modelId: string): Promise<void>;

  // Skills (reusable org-level prompt templates). Plain CRUD lives on
  // `table("skills")` (ADR-0016 stage 3); only the delete stays named, the
  // mock detaches assistant_skills by hand where Postgres cascades.
  deleteSkill(id: string): Promise<void>;
  /** Skills attached to an assistant, in attachment order. */
  listAssistantSkills(assistantId: string): Promise<Skill[]>;
  /** Replaces the assistant's attached-skill set (ordered). */
  setAssistantSkills(assistantId: string, skillIds: string[]): Promise<void>;

  getMemoryEnabled(organizationId: string): Promise<boolean>;
  setMemoryEnabled(organizationId: string, enabled: boolean): Promise<void>;
  upsertMemories(
    subject: MemorySubjectRef,
    items: Array<{
      text: string;
      embedding: number[] | null;
      conversationId?: string | null;
    }>
  ): Promise<number>;
  listMemories(subject: MemorySubjectRef): Promise<Memory[]>;
  getMemory(id: string): Promise<Memory | null>;
  /** Subjects holding memories in the organization, newest activity first. */
  listMemorySubjects(organizationId: string): Promise<MemorySubjectSummary[]>;
  listMemorySubjectsPage(
    organizationId: string,
    input: { limit: number; cursor?: string | null }
  ): Promise<{ items: MemorySubjectSummary[]; nextCursor: string | null }>;
  deleteMemory(id: string): Promise<void>;
  deleteSubjectMemories(subject: MemorySubjectRef): Promise<void>;
  searchMemories(
    subject: MemorySubjectRef,
    query: { embedding: number[] | null; text: string; limit?: number }
  ): Promise<MemorySearchResult[]>;

  // Generic table access (ADR-0016): the seam the plain CRUD passthroughs
  // above migrate onto. Only tables in DbTableMap are reachable; behavioural
  // methods (leases, counters, dedup, sealed credentials) stay first-class.
  table<K extends DbTableName>(name: K): DbTableAccessor<K>;
}
