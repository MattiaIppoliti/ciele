import { withMemberAssistantAccess } from "./member-assistant-access";
import { assistantAccessRank, memberRoleRank } from "@agent-hub/core";
import type { DbTableMap } from "./table-access";
import type { Db } from "./types";

/**
 * The org-pinning wrapper for API-key requests (#619, grown per-domain from
 * #620 on).
 *
 * A key-authenticated request has no Supabase session, so it runs on a
 * service-role client and RLS cannot be the tenancy boundary the way it is
 * for signed-in Members. This wrapper takes RLS's place, and it, not the
 * call sites, owns the scoping:
 *
 * - **Fail-closed**: only methods explicitly listed here are callable;
 *   everything else throws `OrgPinnedDbError`. A new /api/v1 route earns its
 *   Db surface by extending these lists in the same PR, and the contract
 *   suite pins the wrapper's behavior over both adapters.
 * - **Pinned or resolved, never trusted**: org-scoped methods get the
 *   caller's organizationId argument *replaced*; id-addressed methods are
 *   resolved to their owning row first and refused (`cross_org`) when it
 *   belongs to another Organization. A route can therefore never leak or
 *   mutate another tenant's rows by forwarding unvalidated input.
 *
 * Id-addressed methods come in exactly two behaviors, each a resolver-keyed
 * table below:
 * - `GUARDED_METHODS` ("resolve owner → throw"): the id is resolved to its
 *   owning Organization and a foreign or missing row throws `cross_org`.
 * - `NULL_READ_METHODS` ("post-check read → null"): single-row reads where a
 *   foreign row reads as absent, not as an error, the API surface must not
 *   disclose that the id exists elsewhere.
 */

/** Methods whose first parameter is an organizationId, pinned on call. */
const ORG_SCOPED_METHODS = new Set<keyof Db>([
  "listAuditEntries",
  "createExportJob",
  "getSourceUsage",
  "setDocumentReview",
  "saveBusinessHours", "deleteBusinessHours", "setDefaultTimezone",
  // Usage over /api/v1 (#853). Takes the organization id as its first argument
  // like every other read here, so pinning it is the whole enforcement.
  "getOrgUsageSpenders",
  "listApplicationConnections",
  // Filing an Improvement from an unattended triage run (#772).
  "createImprovement",
  "createImprovementValidation",
  "listAssistants",
  "listAssistantsPage",
  "listAssistantShellSummaries",
  "createAssistant",
  "getInboxPage",
  "getInboxFacets",
  "listImprovements",
  "listImprovementsPage",
  "listImprovementsAssignedTo",
  "countImprovementsByStatus",
  "getMemoryEnabled",
  "setMemoryEnabled",
  "listMemorySubjects",
  "listMemorySubjectsPage",
  "getSsoConnection",
  "getSsoClientSecret",
  "setSsoConnection",
  "setSsoConnectionValidation",
  "createOutboundWebhookSubscription",
  "createMcpServerConnection",
  "compareAndSetMcpTools",
  "queueOutboundWebhookEvent",
  "listHelpDesks",
  "getEscalationTicket",
  "createHelpDesk",
  "listAlerts",
  // Clearing the retired-ticketing Alert when a desk gets a target (#1089).
  "resolveAlertsByKey",
  "listMembers",
  // A Member's Assistant scope (20261104132000): organization-first.
  "listMemberAssistantAccess",
  "setMemberAssistantScope",
  "updateMemberRole",
  // Roles (#1164): every method takes the organization first.
  "getMemberGrant",
  "listOrgRoles",
  "createOrgRole",
  "updateOrgRole",
  "deleteOrgRole",
  "setRoleDefaults",
  "getMemberAssistantGrant",
  "removeMember",
  "listInvites",
  "createInvite",
  "updateOrganization",
  "getOrganizationBrand",
  "listApiKeys",
  "createApiKey",
  "listOrgKnowledgeSources",
  "listOrgKnowledgeSourceOptions",
  "listOrgCollections",
  "searchCollectionChunks",
  "searchSourceChunks",
  "listOrgFaqs",
  "getOrCreateOrgLibraryCollection",
  "getOrgLibraryCollection",
  "clearSsoConnection",
  "listProviderConnections",
  "createProviderConnection",
  "setEmbeddingConnectionId",
  // Memory-document reads (#771), see the `writeMemoryDocument` branch below.
  "getMemoryDocument",
  // Organization-first, so it is substituted like every other org-scoped
  // read. It was briefly a bare passthrough on the reasoning that a document
  // id only ever arrives from a read this proxy already pinned; that is true
  // of today's callers and is not a property of the seam, which is the only
  // thing a fail-closed boundary may rely on.
  "listMemoryDocumentEntries",
]);

/**
 * Resolves the Organization that owns the row an id addresses; null when the
 * row (or anything on its ownership chain) does not exist.
 */
type OwnerResolver = (
  inner: Db,
  id: string,
  organizationId: string
) => Promise<string | null>;

const assistantOwner: OwnerResolver = async (inner, id) =>
  (await inner.getAssistant(id))?.organizationId ?? null;

const flowOwner: OwnerResolver = async (inner, id, organizationId) => {
  const flow = await inner.getFlow(id);
  return flow ? assistantOwner(inner, flow.assistantId, organizationId) : null;
};

/**
 * Collection ownership (PRD #726 contract): Collections are org-owned, so
 * the `organization_id` stamp is the whole check.
 */
const collectionOwner: OwnerResolver = async (inner, id) =>
  (await inner.getCollection(id))?.organizationId ?? null;

const sourceOwner: OwnerResolver = async (inner, id, organizationId) => {
  const source = await inner.getSource(id);
  return source
    ? collectionOwner(inner, source.collectionId, organizationId)
    : null;
};

const conceptOwner: OwnerResolver = async (inner, id, organizationId) => {
  const concept = await inner.getConcept(id);
  return concept ? collectionOwner(inner, concept.collectionId, organizationId) : null;
};

/**
 * proposalId → organization. A Suggested Fix carries its own stamp, so this is
 * one read rather than a walk through the Improvement the caller named.
 */
const improvementProposalOwner: OwnerResolver = async (inner, id) =>
  (await inner.getImprovementProposalById(id))?.organizationId ?? null;

/**
 * conversationId → owner → organization.
 *
 * A Conversation is owned by an Assistant **or** by a Teammate (#768), never
 * both, so ownership is whichever of the two the row points at. A row pointing
 * at neither resolves to null and is unreachable through this view, rather than
 * quietly visible to every tenant.
 */
const conversationOwner: OwnerResolver = async (
  inner,
  id,
  organizationId
) => {
  const conversation = await inner.getConversation(id);
  if (!conversation) return null;
  return conversationRowOwner(inner, conversation, organizationId);
};

async function conversationRowOwner(
  inner: Db,
  conversation: { assistantId: string | null; teammateId: string | null },
  organizationId: string
): Promise<string | null> {
  if (conversation.assistantId) {
    return assistantOwner(inner, conversation.assistantId, organizationId);
  }
  if (conversation.teammateId) {
    const teammate = await inner.table("teammates").get(conversation.teammateId);
    return teammate?.organizationId ?? null;
  }
  return null;
}

/** messageId → conversation → its owner → organization. */
const messageOwner: OwnerResolver = async (inner, id, organizationId) => {
  const conversation = await inner.getConversationForMessage(id);
  return conversation
    ? conversationRowOwner(inner, conversation, organizationId)
    : null;
};

const helpDeskOwner: OwnerResolver = async (inner, id) =>
  (await inner.getHelpDesk(id))?.organizationId ?? null;

/** Improvements carry their organizationId directly: one resolve (#625). */
const improvementOwner: OwnerResolver = async (inner, id) =>
  (await inner.getImprovement(id))?.organizationId ?? null;

const memoryOwner: OwnerResolver = async (inner, id) =>
  (await inner.getMemory(id))?.organizationId ?? null;

const publicationOwner: OwnerResolver = async (inner, id, organizationId) => {
  const publication = await inner.getPublication(id);
  return publication
    ? assistantOwner(inner, publication.assistantId, organizationId)
    : null;
};

const skillOwner: OwnerResolver = async (inner, id) =>
  (await inner.table("skills").get(id))?.organizationId ?? null;

/**
 * teammateId → organization (#768). The row carries the stamp, so this is one
 * read rather than a walk.
 */
const teammateOwner: OwnerResolver = async (inner, id) =>
  (await inner.table("teammates").get(id))?.organizationId ?? null;

/** channelId → organization (#778). Same shape: the row is stamped. */
const channelOwner: OwnerResolver = async (inner, id) =>
  (await inner.table("teammateChannels").get(id))?.organizationId ?? null;

/** Rows only reachable by membership in an org-scoped list. */
const listedIn =
  (
    list: (inner: Db, organizationId: string) => Promise<Array<{ id: string }>>
  ): OwnerResolver =>
  async (inner, id, organizationId) =>
    (await list(inner, organizationId)).some((row) => row.id === id)
      ? organizationId
      : null;

const inviteOwner = listedIn((inner, org) => inner.listInvites(org));
const apiKeyOwner = listedIn((inner, org) => inner.listApiKeys(org));
const providerConnectionOwner = listedIn((inner, org) =>
  inner.listProviderConnections(org)
);

/** Application Connections carry their organizationId directly (#839). */
const applicationConnectionOwner: OwnerResolver = async (inner, id) =>
  (await inner.getSafeApplicationConnection(id))?.organizationId ?? null;

/** Human review requests carry their organizationId directly (#841). */
const reviewRequestOwner: OwnerResolver = async (inner, id) =>
  (await inner.table("reviewRequests").get(id))?.organizationId ?? null;

const alertOwner = listedIn((inner, org) => inner.listAlerts(org));

const supportChannelOwner: OwnerResolver = async (
  inner,
  id,
  organizationId
) => {
  for (const desk of await inner.listHelpDesks(organizationId)) {
    const channels = await inner.listSupportChannels(desk.id);
    if (channels.some((channel) => channel.id === id)) return organizationId;
  }
  return null;
};

/**
 * "Resolve owner → throw" family: the first argument is an id whose owning
 * Organization must be the pinned one, otherwise `cross_org`.
 */
const GUARDED_METHODS: Partial<Record<keyof Db, OwnerResolver>> = {
  listAssistantAccess: assistantOwner,
  setAssistantAccess: assistantOwner,
  clearAssistantAccess: assistantOwner,
  // projectId-addressed (#1061)
  nextTaskSeq: async (inner, id) =>
    (await inner.table("projects").get(id))?.organizationId ?? null,
  // assistantId-addressed
  listFlows: assistantOwner,
  createFlow: assistantOwner,
  reorderFlows: assistantOwner,
  listCollections: assistantOwner,
  listAssistantSkills: assistantOwner,
  setAssistantSkills: assistantOwner,
  createPublication: assistantOwner,
  deletePublications: assistantOwner,
  getLatestPublication: assistantOwner,
  createAssistantGoal: assistantOwner,
  getApiIntegration: assistantOwner,
  deleteApiIntegration: assistantOwner,
  updateAssistant: assistantOwner,
  deleteAssistant: assistantOwner,
  getAssistantValidationSnapshot: assistantOwner,
  // flow → assistant → organization
  updateFlow: flowOwner,
  deleteFlow: flowOwner,
  // collection → organization (#622)
  listSources: collectionOwner,
  listConcepts: collectionOwner,
  // source → collection → organization (#622). The link mutations (#726)
  // get an extra assistant-side check in their dedicated branch below.
  updateSource: sourceOwner,
  listSourceDocuments: sourceOwner,
  listConceptsBySource: sourceOwner,
  countLiveMemoriesByPath: sourceOwner,
  updateConcept: conceptOwner,
  deleteChunksByConcept: conceptOwner,
  deleteSource: sourceOwner,
  listSourceAssistantLinks: sourceOwner,
  // teammate → organization (#768). Without this the Teammates domain's thread
  // reads are unreachable over a key, which is how they shipped: the drift
  // tests check that the CLI, the MCP tool and the route agree about a name,
  // and none of them calls the operation, so a Db surface nobody exposed
  // failed at runtime and nowhere else.
  listTeammateConversations: teammateOwner,
  // channel → organization (#778): the transcript reads. `appendChannelMessage`
  // is deliberately absent, and that absence is the reason posting into a
  // channel has no /api/v1 route: a message starts a chain, and a chain is a
  // streamed, model-driven thing rather than a request/response one.
  listChannelMessages: channelOwner,
  listChannelChainMessages: channelOwner,
  // conversation → assistant → organization (#624)
  listMessages: conversationOwner,
  listRecentMessages: conversationOwner,
  getInboxConversationReview: conversationOwner,
  // The feedback-triage template's dedup walk (#772).
  listConversationImprovementLinks: conversationOwner,
  setConversationPinned: conversationOwner,
  updateConversationMetadata: conversationOwner,
  deleteConversation: conversationOwner,
  setMessageFeedback: messageOwner,
  // improvements (#625)
  updateImprovement: improvementOwner,
  linkImprovementMessage: improvementOwner,
  // Addressed by the proposal's own id, not by its Improvement's.
  updateImprovementProposal: improvementProposalOwner,
  listImprovementMessages: improvementOwner,
  getImprovementAssociationPage: improvementOwner,
  getImprovementProposal: improvementOwner,
  // generic-table rows
  deleteSkill: skillOwner,
  // help desks + support channels
  updateHelpDesk: helpDeskOwner,
  deleteHelpDesk: helpDeskOwner,
  listSupportChannels: helpDeskOwner,
  createSupportChannel: helpDeskOwner,
  reorderSupportChannels: helpDeskOwner,
  setTicketingIntegration: helpDeskOwner,
  clearTicketingIntegration: helpDeskOwner,
  setTicketingTarget: helpDeskOwner,
  updateSupportChannel: supportChannelOwner,
  deleteSupportChannel: supportChannelOwner,
  // goals
  // rows found by membership in an org-scoped list
  revokeInvite: inviteOwner,
  renewInvite: inviteOwner,
  revokeApiKey: apiKeyOwner,
  deleteRevokedApiKey: apiKeyOwner,
  deleteProviderConnection: providerConnectionOwner,
  resolveAlert: alertOwner,
  updateAlert: alertOwner,
  deleteMemory: memoryOwner,
};

/**
 * "Post-check read → null" family: single-row reads where a foreign (or
 * broken-chain) row reads as absent rather than erroring.
 */
const NULL_READ_METHODS: Partial<Record<keyof Db, OwnerResolver>> = {
  getAssistant: assistantOwner,
  // Applications domain (#839): the safe read only, never the sealed
  // credential, which no key surface returns.
  getSafeApplicationConnection: applicationConnectionOwner,
  decideReviewRequest: reviewRequestOwner,
  getFlow: flowOwner,
  getCollection: collectionOwner,
  getSource: sourceOwner,
  getConcept: conceptOwner,
  getConversation: conversationOwner,
  getMessage: messageOwner,
  getConversationForMessage: messageOwner,
  getPublication: publicationOwner,
  getHelpDesk: helpDeskOwner,
  getImprovement: improvementOwner,
  getImprovementProposalById: improvementProposalOwner,
  getMemory: memoryOwner,
};

/** A table the API-key surface may not reach, and why. */
interface Hidden {
  hidden: string;
}

/**
 * One decision per `DbTableMap` table. `"pinned"` exposes it through the
 * generic accessor, with every list filtered, insert stamped and id write
 * owner-checked by the rows' own `organizationId`, so it is only allowed where
 * the row type carries one. Every other table says why it stays out.
 *
 * A mapped type rather than a Set on purpose: a new table in `DbTableMap` does
 * not compile until somebody decides here. The Set it replaced had to be
 * remembered, and `teammates` shipped without it, so every Teammate endpoint
 * threw `not_exposed` on its first real call while the drift tests passed.
 * Fail-closed still holds: a table earns `"pinned"` from a route (or the
 * api-surface gate), never from being adjacent to one.
 */
export type TableExposureMap = {
  [K in keyof DbTableMap]: DbTableMap[K]["row"] extends { organizationId: string }
    ? "pinned" | Hidden
    : Hidden;
};

export const TABLE_EXPOSURE: TableExposureMap = {
  flowContinuations: { hidden: "Protected admitted execution state. Only the runtime system Db may read or write it." },
  evaluationDatasets: {
    hidden: "Console-only uploads. The API-key surface has no evaluation dataset operation.",
  },
  evaluationRuns: {
    hidden: "Console-only synthetic experiments. API keys cannot start model spend through the generic table accessor.",
  },
  skills: "pinned",
  projects: "pinned",
  // The work domain (#1061). `/api/v1/projects` reaches two of its tables
  // already: who sits on a private Project (the visibility check every
  // Project read makes) and the activity a Project write records. The rest
  // stay hidden until `/api/v1/tasks` ships (#1069): a table earns "pinned"
  // from a route, never from being adjacent to one.
  projectMembers: "pinned",
  // The tasks domain on /api/v1 and the Teammate `tasks` grant (#1069).
  projectMilestones: "pinned",
  // `DELETE /projects/{id}` reports how many Tasks went with the Project.
  tasks: "pinned",
  taskDependencies: "pinned",
  taskLabels: "pinned",
  outboundWebhookSubscriptions: "pinned",
  faqHistory: "pinned",
  businessHours: "pinned",
  mcpServerConnections: "pinned",
  webhookDeliveries: "pinned",
  // `/api/v1/quick-texts` (#1085): Organization-level saved replies.
  quickTexts: "pinned",
  helpDeskOperators: { hidden: "Console-only desk staffing (#1084); no /api/v1 route reaches it." },
  operatorPresence: { hidden: "A Member's own Available/Away status (#1084); an Organization key has no Member to set it for." },
  taskLabelLinks: "pinned",
  taskComments: "pinned",
  // `DELETE /projects/{id}` collects the objects of the files that go with it (#1068).
  projectFiles: "pinned",
  // Ciele AI reads and adds Meetings with the Member's own Role, and `tasks.get`
  // names the Meeting a Task came from. No /api/v1 route returns a transcript.
  projectMeetings: "pinned",
  meetingTranscripts: "pinned",
  workActivity: "pinned",
  contacts: { hidden: "Console-only: personal data, no API-key surface." },
  contactNotes: { hidden: "Console-only: personal data, no API-key surface." },
  contactConversations: { hidden: "Console-only: personal data, no API-key surface." },
  conversationNotes: { hidden: "Console-only: colleagues' notes, no API-key surface." },
  emailAddresses: { hidden: "Console-only: set on the Publish page and written by the system Db." },
  emailThreads: { hidden: "Holds the reply tokens that let a sender write into a Conversation; system Db only." },
  emailMessages: { hidden: "Console-only: answering a Visitor has no API-key surface." },
  savedViews: { hidden: "Console-only: a Saved View is a tab in the Project page, no API-key surface (#1051)." },
  workFavorites: { hidden: "A Member's own stars; an Organization key has no Member to star for." },
  // Read with a comment thread (tasks.comments.list); reacting stays console-only.
  taskCommentReactions: "pinned",
  memberNotifications: { hidden: "Addressed to one Member and written only by the system Db (#1048)." },
  notificationPreferences: { hidden: "A Member's own email switches; no API-key caller has a reason to see them." },
  // AI Teammates (#768), their governance (#770), their routines (#772) and
  // their channels (#778). Grants and routines earned exposure when
  // `/teammates/{id}/grants` and `/teammates/{id}/routines` shipped.
  teammates: "pinned",
  teammateGrants: "pinned",
  teammateRoutines: "pinned",
  teammateChannels: "pinned",
  teammateChannelParticipants: "pinned",
  threadPreferences: { hidden: "Member-only console triage preferences; no API-key surface." },
  conversationShares: { hidden: "A Member's own links to their chats; an Organization key has no Member to share as." },
  teammateRosterHidden: {
    hidden: "No /api/v1 route reaches it: a Member's own roster preference, adjacent to the Teammates routes but not part of them.",
  },
  exportSchedules: "pinned",
  assistantGoals: "pinned",
  improvementValidations: "pinned",
  // Human review requests (#841): `/api/v1/reviews` lists and decides them.
  reviewRequests: "pinned",
  // Inbound HTTP Flow runs (#843), from `GET /flows/{id}/runs`: an operator
  // watching a webhook from a script has nowhere else to look, and a run is
  // not a Conversation, so the Inbox endpoints do not cover it.
  httpFlowRuns: "pinned",
  // Knowledge memories (#926). No /api/v1 route yet: exposed because the three
  // operations that own them run on this view in `api-surface.test.ts`, so the
  // day a route arrives it arrives already proven.
  knowledgeMemories: "pinned",
  cookieConsentRecords: {
    hidden: "Visitor consent evidence for the marketing site, not an Organization's row: nothing to pin it on.",
  },
  localConnectorPairings: {
    hidden: "A Member's device pairing, reached only by the connector relay routes, never by an Organization API key.",
  },
  localConnectorDevices: {
    hidden: "A Member's paired devices, reached only by the connector relay routes, never by an Organization API key.",
  },
  localInferenceJobs: {
    hidden: "Relay jobs between a Member's Preview and their own device; no API-key caller has a reason to see them.",
  },
  actionApprovals: {
    hidden: "Written by the runtime's approval gate (#958) and decided in the console on the Member's own session; no /api/v1 route reaches it.",
  },
  webhookSubscriptions: {
    hidden: "Opened and settled by the Flow runtime and its callback route; a key reading or writing them could forge a callback.",
  },
};

type PinnedTableName = {
  [K in keyof TableExposureMap]: TableExposureMap[K] extends "pinned" | Hidden
    ? "pinned" extends TableExposureMap[K]
      ? K
      : never
    : never;
}[keyof TableExposureMap];

/** The tables `TABLE_EXPOSURE` pins, as the accessor branch below checks them. */
export function pinnedTableNames(): ReadonlySet<string> {
  return new Set(
    Object.entries(TABLE_EXPOSURE)
      .filter(([, exposure]) => exposure === "pinned")
      .map(([name]) => name),
  );
}

const PINNED_TABLES = pinnedTableNames();

/**
 * The org-pinning rules for one generic table accessor: lists are filtered
 * and inserts stamped with the pinned Organization; id-addressed reads
 * resolve foreign rows to null; id-addressed writes refuse them (`cross_org`).
 */
function pinTableAccessor<
  T extends {
    list(filter?: object, options?: object): Promise<Array<{ organizationId?: string }>>;
    count(filter?: object): Promise<number>;
    get(id: string): Promise<{ organizationId?: string } | null>;
    insert(values: object): Promise<unknown>;
    update(id: string, patch: never): Promise<unknown>;
    delete(id: string): Promise<void>;
  },
>(name: string, table: T, organizationId: string): T {
  const assertOwned = async (operation: string, id: string) => {
    const row = await table.get(id);
    if (!row || row.organizationId !== organizationId) {
      throw new OrgPinnedDbError(operation, "cross_org");
    }
  };
  return {
    ...table,
    list: (filter: object = {}, options?: object) =>
      table.list({ ...filter, organizationId }, options),
    count: (filter: object = {}) => table.count({ ...filter, organizationId }),
    get: async (id: string) => {
      const row = await table.get(id);
      return row?.organizationId === organizationId ? row : null;
    },
    insert: (values: object) => table.insert({ ...values, organizationId }),
    update: async (id: string, patch: never) => {
      await assertOwned(`table(${name}).update`, id);
      return table.update(id, patch);
    },
    delete: async (id: string) => {
      await assertOwned(`table(${name}).delete`, id);
      await table.delete(id);
    },
  } as T;
}

export type OrgPinnedDbErrorReason = "not_exposed" | "cross_org";

export class OrgPinnedDbError extends Error {
  readonly reason: OrgPinnedDbErrorReason;
  constructor(method: string, reason: OrgPinnedDbErrorReason) {
    super(
      reason === "not_exposed"
        ? `Db.${method} is not exposed over the API-key surface`
        : `Db.${method}: row does not belong to the pinned Organization`
    );
    this.name = "OrgPinnedDbError";
    this.reason = reason;
  }
}

/**
 * A `Db` view locked to one Organization. Structurally still a `Db` so route
 * code and the operations layer type-check, but any method outside the
 * allow-lists throws, and every id argument is resolved before it is trusted.
 */
export function createOrgPinnedDb(inner: Db, organizationId: string, actor?: { memberId: string }): Db {
  const actorDb = inner;
  async function assertAssistantRank(method: string,assistantId: string,minimum: number) {
    if (!actor) return;
    const role = await actorDb.getMemberRole(organizationId,actor.memberId);
    if (role === "owner") return;
    const override = (await actorDb.listAssistantAccess(assistantId)).find(row => row.userId === actor.memberId)?.role;
    const scope = override ? undefined : (await actorDb.listMembers(organizationId)).find(row => row.userId === actor.memberId)?.assistantScope;
    if (assistantAccessRank({ orgRole: role, override, scope }) < minimum) throw new OrgPinnedDbError(method,"cross_org");
  }
  if (actor) inner = withMemberAssistantAccess(inner,organizationId,actor);
  async function assertOwner(
    method: string,
    resolver: OwnerResolver,
    id: unknown
  ) {
    if ((await resolver(inner, String(id), organizationId)) !== organizationId) {
      throw new OrgPinnedDbError(method, "cross_org");
    }
    if (resolver === assistantOwner) {
      const adminWrite = ["createPublication","deletePublications","deleteAssistant"].includes(method);
      const editorWrite = /^(create|update|delete|set|clear|reorder)/.test(method) && !["setAssistantAccess","clearAssistantAccess"].includes(method);
      await assertAssistantRank(method,String(id),adminWrite ? 3 : editorWrite ? 2 : 1);
    } else if ((resolver === sourceOwner || resolver === conceptOwner) && /^(update|delete)/.test(method)) {
      const sourceId = resolver === sourceOwner ? String(id) : (await actorDb.getConcept(String(id)))?.sourceId;
      if (actor && sourceId) {
        const links = await actorDb.listSourceAssistantLinks(sourceId);
        if (!links.length && memberRoleRank(await actorDb.getMemberRole(organizationId, actor.memberId)) < 2) throw new OrgPinnedDbError(method, "cross_org");
        for (const link of links) await assertAssistantRank(method, link.assistantId, 2);
      }
    } else if (resolver === flowOwner && /^(update|delete)/.test(method)) {
      const flow = await actorDb.getFlow(String(id));
      if (flow) await assertAssistantRank(method,flow.assistantId,2);
    }
  }

  return new Proxy(inner, {
    get(target, prop, receiver) {
      const value = Reflect.get(target, prop, receiver);
      if (typeof value !== "function") return value;
      const method = prop as keyof Db;
      const call = (...args: unknown[]) =>
        (value as (...a: unknown[]) => unknown).call(target, ...args);

      if (method === "recordAuditEntry") {
        return (entry: Parameters<Db["recordAuditEntry"]>[0]) => inner.recordAuditEntry({ ...entry, organizationId });
      }
      if (method === "setDocumentReview" && actor) {
        return async (...args: Parameters<Db["setDocumentReview"]>) => {
          await assertOwner("updateConcept", conceptOwner, args[1].documentId);
          return inner.setDocumentReview(organizationId, { ...args[1], memberId: actor.memberId });
        };
      }
      if (ORG_SCOPED_METHODS.has(method)) {
        return (...args: unknown[]) => call(organizationId, ...args.slice(1));
      }

      if (method === "table") {
        return (name: unknown) => {
          if (typeof name !== "string" || !PINNED_TABLES.has(name)) {
            throw new OrgPinnedDbError(`table(${String(name)})`, "not_exposed");
          }
          if (name === "assistantGoals" && actor) {
            const table = pinTableAccessor(name, inner.table("assistantGoals"), organizationId);
            const assertGoal = async (id: string, rank: number) => {
              const row = await table.get(id);
              if (!row) throw new OrgPinnedDbError(`assistantGoals(${id})`, "cross_org");
              await assertOwner("getAssistant", assistantOwner, row.assistantId);
              await assertAssistantRank("assistantGoals", row.assistantId, rank);
              return row;
            };
            const list: typeof table.list = async (filter, options) => {
              const rows = await table.list(filter, options);
              const visible = await Promise.all(rows.map(row => inner.getAssistant(row.assistantId)));
              return rows.filter((_row, index) => visible[index]);
            };
            return { ...table, list, count: async (filter: Parameters<typeof table.count>[0]) => (await list(filter)).length,
              get: async (id: string) => { const row = await table.get(id); return row && await inner.getAssistant(row.assistantId) ? row : null; },
              insert: async (input: Parameters<typeof table.insert>[0]) => { await assertOwner("updateAssistant", assistantOwner, input.assistantId); return table.insert(input); },
              update: async (id: string, patch: Parameters<typeof table.update>[1]) => { await assertGoal(id, 2); return table.update(id, patch); },
              delete: async (id: string) => { await assertGoal(id, 2); return table.delete(id); },
            };
          }
          return pinTableAccessor(
            String(name),
            inner.table(name as PinnedTableName),
            organizationId
          );
        };
      }

      if (method === "listMemories" || method === "deleteSubjectMemories") {
        return (...args: unknown[]) => {
          const subject = (args[0] ?? {}) as { subjectId?: unknown };
          return call({
            ...subject,
            organizationId,
            subjectId: String(subject.subjectId ?? ""),
          });
        };
      }

      if (method === "listOrganizations") {
        return async () =>
          (await inner.listOrganizations()).filter(
            (organization) => organization.id === organizationId
          );
      }

      if (method === "setApiIntegration") {
        return async (...args: unknown[]) => {
          const input = args[0] as { assistantId?: unknown; organizationId?: unknown };
          await assertOwner(String(prop), assistantOwner, input.assistantId);
          return call({ ...input, organizationId });
        };
      }

      // Link mutations address a Source AND name Assistants: both sides are
      // resolved before the call, so an API key can never link an Organization's
      // Source to somebody else's Assistant (PRD #726).
      if (
        method === "setSourceAssistantLinks" ||
        method === "setSourceDirectAccess"
      ) {
        return async (...args: unknown[]) => {
          await assertOwner(String(prop), sourceOwner, args[0]);
          const assistantIds =
            method === "setSourceAssistantLinks"
              ? (args[1] as string[])
              : [String(args[1])];
          if (method === "setSourceAssistantLinks" && actor) {
            // Hidden links are outside this Member's editable projection. Keep
            // them, while permitting the same per-link unlink escape hatch as RLS.
            const existing = await actorDb.listSourceAssistantLinks(String(args[0]));
            const editable = await inner.listSourceAssistantLinks(String(args[0]));
            const wanted = new Set([...assistantIds, ...existing.filter(link => !editable.some(row => row.assistantId === link.assistantId)).map(link => link.assistantId)]);
            for (const id of new Set([...existing.map(link => link.assistantId), ...wanted])) {
              if (existing.some(link => link.assistantId === id) !== wanted.has(id)) await assertOwner(String(prop), assistantOwner, id);
            }
            return call(args[0], [...wanted]);
          }
          for (const assistantId of assistantIds) await assertOwner(String(prop), assistantOwner, assistantId);
          return call(...args);
        };
      }

      /**
       * The memory-document layers (#771). The write takes its Organization
       * inside the input object rather than as the first argument, so it is
       * stamped the way `listMemories` is, and a forged one in the payload
       * cannot place a document in another tenant. The read takes it as the
       * first argument, so it is in `ORG_SCOPED_METHODS`.
       *
       * Reading arrived with the Projects and Agent-memory endpoints: both
       * serve the document *and* its history, so `getMemoryDocument` and
       * `listMemoryDocumentEntries` are now reachable by a key, and the latter
       * took an `organizationId` first argument in the same change so that it
       * could be. The User layer
       * is not, and cannot become so through here: its operations derive the
       * member id from the session context, and a key has none.
       *
       * `revertMemoryDocument` stays out. Reverting is a console affordance on
       * a Member's own screen, and no /api/v1 route reaches it.
       */
      if (method === "writeMemoryDocument") {
        return (...args: unknown[]) =>
          call({ ...((args[0] ?? {}) as object), organizationId });
      }

      /**
       * A Suggested Fix is created against an Improvement, and its own
       * `organizationId` arrives inside the input object rather than as the
       * first argument. Resolve the Improvement, then stamp the org, so a
       * forged organizationId in the payload cannot place a proposal in
       * somebody else's tenant.
       */
      if (method === "createImprovementProposal") {
        return async (...args: unknown[]) => {
          const input = (args[0] ?? {}) as { improvementId?: unknown };
          await assertOwner(String(prop), improvementOwner, input.improvementId);
          return call({ ...(args[0] as object), organizationId });
        };
      }

      if (method === "createSource") {
        return async (...args: unknown[]) => {
          const input = args[0] as { collectionId?: unknown };
          await assertOwner(String(prop), collectionOwner, input?.collectionId);
          return call(...args);
        };
      }

      if (method === "createConversation") {
        return async (...args: unknown[]) => {
          const input = args[0];
          if (!input || typeof input !== "object" || !("teammateId" in input) || !("subjectType" in input) || input.subjectType !== "member" || ("assistantId" in input && input.assistantId)) {
            throw new OrgPinnedDbError(String(prop), "cross_org");
          }
          await assertOwner(String(prop), teammateOwner, input.teammateId);
          return call(input);
        };
      }

      if (method === "searchMemories") {
        return async (...args: unknown[]) => {
          const subject = args[0];
          if (!subject || typeof subject !== "object") throw new OrgPinnedDbError(String(prop), "cross_org");
          return call({ ...subject, organizationId }, ...args.slice(1));
        };
      }

      if (method === "appendMessage" || method === "mergeConversationSessionState") {
        return async (...args: unknown[]) => {
          const input = args[0];
          if (!input || typeof input !== "object") throw new OrgPinnedDbError(String(prop), "cross_org");
          const id = method === "appendMessage" && "conversationId" in input ? input.conversationId : "id" in input ? input.id : undefined;
          await assertOwner(String(prop), conversationOwner, id);
          return call(input);
        };
      }

      if (method === "triageConversations") {
        return async (...args: unknown[]) => {
          const input = args[0];
          if (!input || typeof input !== "object" || !("ids" in input) || !Array.isArray(input.ids)) {
            throw new OrgPinnedDbError(String(prop), "cross_org");
          }
          await Promise.all(input.ids.map((id) => assertOwner(String(prop), conversationOwner, id)));
          return call(input);
        };
      }

      if (method === "mergeChannelRuntimeState") {
        return async (...args: unknown[]) => {
          const input = args[0];
          if (!input || typeof input !== "object" || !("channelId" in input)) throw new OrgPinnedDbError(String(prop), "cross_org");
          await assertOwner(String(prop), channelOwner, input.channelId);
          return call({ ...input, organizationId });
        };
      }

      if (method === "listChannelMessageWindows") {
        return async (...args: unknown[]) => {
          const channelIds = Array.isArray(args[0])
            ? (args[0] as string[])
            : [];
          const organizationChannels = await inner
            .table("teammateChannels")
            .list({ organizationId });
          const allowed = new Set(organizationChannels.map((channel) => channel.id));
          for (const channelId of channelIds) {
            if (!allowed.has(channelId)) {
              throw new OrgPinnedDbError(String(prop), "cross_org");
            }
          }
          return call(...args);
        };
      }

      const guard = GUARDED_METHODS[method];
      if (guard) {
        return async (...args: unknown[]) => {
          await assertOwner(String(prop), guard, args[0]);
          return call(...args);
        };
      }

      const readOwner = NULL_READ_METHODS[method];
      if (readOwner) {
        return async (...args: unknown[]) => {
          const owner = await readOwner(inner, String(args[0]), organizationId);
          return owner === organizationId ? call(...args) : null;
        };
      }

      return () => {
        throw new OrgPinnedDbError(String(prop), "not_exposed");
      };
    },
  });
}
