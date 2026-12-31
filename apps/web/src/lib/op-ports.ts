import { after } from "next/server";
import {
  modelSelector,
  openSecret,
  type Concept,
  type ConceptFrontmatter,
  type UsageSpenders,
  type UsageSurface,
} from "@agent-hub/core";
import { reportError } from "@agent-hub/diagnostics";
import { withMemberAssistantAccess, type Db } from "@agent-hub/db";
import { listMembersWhoCan, type OperationPorts } from "@ciele/ops";
import {
  embedConcept,
  scheduleImprovementReplay,
  enqueueIngestJob,
  enqueueStaleDocumentMemoryExtractions,
  persistConcept,
  restartWebsiteCrawl,
  summariseDocument,
  validateProviderApiKey,
  verifyApifyToken,
  InvalidProviderKeyError,
  enqueueReviewResumptionJob,
  resumeReviewedConversation,
  unsubscribePendingWebhooks,
  getEnterpriseCapabilities,
  enqueueApplicationSyncJob,
  evaluateCase,
  dbConnectorRuntime,
  runFlowTest,
  checkOpenAiCompatibleBaseUrl,
  validateOutboundWebhookUrl,
  runDueJobs,
  emailFileUrl,
  inboundEmailConfig,
  sendConversationEmail,
} from "@agent-hub/agent";
import {
  availableEvaluationModels,
  evaluationModelsForStage,
} from "@/lib/evaluation-models";
import { actionRefusal } from "@/lib/action-error";
import { listPlatformEvalModels } from "@/lib/platform";
import { wakeMemberMail } from "@/lib/member-mail";
import { improvementNotices, raiseMemberNotifications, recordWorkActivity } from "@/lib/work-notify";
import { getWidgetDb, invalidatePublication } from "@/lib/widget-db";
import { orgOwnedRows } from "@/lib/org-owned-rows";
import { sourceAssistantIds } from "@/lib/source-links";
import { getSsoProvider } from "@/lib/sso";
import { discoverScopesKeepingCredentials } from "@/lib/application-discovery";
import { removeKnowledgeOriginals } from "@/lib/storage/assets";
import { removeWorkFiles } from "@/lib/storage/work-files";
import {
  createSupabaseServiceClient,
  isSupabaseServiceConfigured,
  objectStorageClient,
} from "@/lib/supabase/service";

/**
 * The one implementation of the operations layer's host ports (#621–#625),
 * shared by both surfaces: `lib/operations.ts` wires it over the session's
 * RLS-scoped Db, `lib/api-v1/run.ts` over the service-role Db. Operations
 * guard; these effect.
 */
export function webOperationPorts(
  db: Db,
  opts: {
    organizationId: string;
    /**
     * Server Actions keep the default `updateTag` path (read-your-own-writes);
     * Route Handlers must pass the `revalidateTag`-based variant, Next
     * forbids `updateTag` outside an action.
     */
    invalidatePublication?: (assistantId: string) => void;
    /**
     * Who the surface says is asking (#849), so indexing a caller triggered
     * names the caller. Absent on the ingestion pipeline's own jobs.
     */
    usage?: { spenders?: UsageSpenders; surface?: UsageSurface };
    /**
     * The API key behind this call and the Member it delegates for. Only a
     * keyed surface can ask an Assistant (`askAssistant`): the question is the
     * key's, so the Conversation is marked with it and the turn is its spend.
     */
    memberId?: string;
    apiKey?: { keyId: string; memberId: string };
  }
): OperationPorts {
  const memberId = opts.memberId ?? opts.apiKey?.memberId;
  const readDb = memberId ? withMemberAssistantAccess(db,opts.organizationId,{ memberId }) : db;
  const apiKey = opts.apiKey;
  const own = orgOwnedRows(opts.organizationId, getWidgetDb);
  /**
   * The system Db, but only for a row of this Organization: the gate tables
   * have no member write policy, so their writes run here, and the operation's
   * own Organization check is re-asked on the Db that bypasses RLS.
   */
  const systemDbForOwnRow = async (
    table: "reviewRequests" | "actionApprovals",
    id: string
  ): Promise<Db | null> => {
    const current = await own.row<{ organizationId: string }>((system) => system.table(table).get(id));
    return current ? getWidgetDb() : null;
  };
  const email = inboundEmailConfig();
  return {
    sourceAssistantIds,
    ...(isSupabaseServiceConfigured()
      ? {
          twoFactor: {
            usedBy: async (userIds) => (await import("@/lib/two-factor")).twoFactorUsers(userIds),
            reset: async (member) =>
              (await import("@/lib/two-factor")).resetMemberTwoFactor(opts.organizationId, member),
          },
        }
      : {}),
    remoteMcp: {
      discover: async ({ url, encryptedToken }) => {
        const { discoverRemoteMcpTools } = await import("@agent-hub/agent");
        return discoverRemoteMcpTools({ url, token: encryptedToken ? openSecret(encryptedToken) : null });
      },
      refresh: async serverId => {
        const { discoverRemoteMcpTools } = await import("@agent-hub/agent");
        const server = await own.row((system) => system.table("mcpServerConnections").get(serverId));
        if (!server) throw actionRefusal("MCP server not found");
        const sealed = await getWidgetDb().getMcpServerToken(serverId);
        return discoverRemoteMcpTools({ url: server.url, token: sealed ? openSecret(sealed) : null });
      },
    },
    outboundWebhooks: {
      validateUrl: validateOutboundWebhookUrl,
      wakeDeliveries: () => after(async () => { await runDueJobs({ db: getWidgetDb() }, { kinds: ["deliver_outbound_webhook"] }); }),
    },
    async enqueueImprovementReplay() { scheduleImprovementReplay(getWidgetDb()); },
    /**
     * The Application Import lifecycle's host work, on the system Db: the
     * sealed credential discovery needs is hidden from the Member's RLS, and
     * the sync queue lives on the job ledger.
     */
    applicationImports: {
      discoverScopes: async (connectionId) => {
        const connection = await own.row((system) => system.getApplicationConnection(connectionId));
        if (!connection) throw actionRefusal("Application Connection not found");
        return discoverScopesKeepingCredentials(connection);
      },
      enqueueSync: async (input) => {
        await enqueueApplicationSyncJob(input, { db: getWidgetDb() });
      },
      cancelSync: (importId, reason) => getWidgetDb().cancelApplicationSyncJobs(importId, reason),
    },
    /**
     * Runs an action the approval gate stopped, once a Member approved it
     * (#958).
     *
     * On the org-pinned service-role Db, the same one every Teammate action
     * runs on, and deliberately **not** the approving Member's RLS session: a
     * grant is the Teammate's own capability, so narrowing an approval to the
     * approver's Role would make grants able only to narrow and never widen,
     * the opposite of what #770 settled.
     *
     * The tool list is rebuilt here rather than trusted from the row, which
     * re-reads the grants: an admin who revoked a domain between the card
     * being raised and a Member clicking has revoked it.
     */
    afterActionApprovalDecided: async (approval, result) => {
      const { recordRemoteMcpApprovalOutcome } = await import("@agent-hub/agent");
      own.assert("afterActionApprovalDecided", approval);
      await recordRemoteMcpApprovalOutcome(getWidgetDb(), approval.id, result);
    },
    runApprovedTeammateAction: async ({ teammateId, operation, input, requestedBy }) => {
      const { resolveTeammateActions } = await import("@/lib/teammates/actions");
      const teammate = await own.row((system) => system.table("teammates").get(teammateId));
      if (!teammate) throw actionRefusal("That colleague no longer exists");
      const tools = await resolveTeammateActions({
        teammate,
        organizationId: teammate.organizationId,
        userId: requestedBy ?? "",
        // The Role the Teammate acted under, not the approver's: approving
        // un-pauses an action, it does not re-authorise it as somebody else.
        role: null,
      });
      const tool = tools.find((candidate) => candidate.operation === operation);
      if (!tool) {
        throw actionRefusal("That action is no longer granted to this colleague");
      }
      // The Member's yes on the card is the confirmation a tool that promises
      // to wait (Ciele AI's consequential platform calls) requires.
      return tool.run(input, { confirmed: true });
    },

    /**
     * One real Conversation Turn, on the latest Publication exactly as the
     * widget runs it, read back whole (`assistants.ask`).
     *
     * The subject is the Member the key delegates for, the same subject the
     * Preview uses: it keeps the thread out of Insights' Visitor population
     * (ADR-0010) while leaving it in the Inbox to review.
     *
     * A thread continues only when this key started it. The turn itself checks
     * the subject, and every key a Member mints shares that subject with the
     * Member's own Preview, so without the `apiKeyId` check here a key could
     * join its creator's Preview threads, or another of the creator's keys'
     * threads, and be answered from that history.
     * No `keyResolution`, so org connections only, never a personal
     * subscription, and the timeout sits under the route's `maxDuration`.
     */
    askAssistant: apiKey
      ? async ({ assistantId, question, conversationId }) => {
          const [{ answerConversationTurn }, { getLatestPublicationCached }, { getRuntimeDb }] =
            await Promise.all([
              import("@agent-hub/agent"),
              import("@/lib/widget-db"),
              import("@/lib/runtime-db"),
            ]);
          const publication = await getLatestPublicationCached(assistantId);
          if (!publication) return null;
          const config = publication.config;
          own.assert("askAssistant", config.assistant);
          const continued = conversationId ? await db.getConversation(conversationId) : null;
          const ownThread =
            continued?.metadata?.apiKeyId === apiKey.keyId ? continued.id : null;
          const turn = await answerConversationTurn({
            db,
            systemDb: getRuntimeDb(db),
            assistant: {
              ...config.assistant,
              createdAt: publication.createdAt,
              updatedAt: publication.createdAt,
            },
            flows: config.flows,
            skills: config.skills ?? [],
            connections: await db.listProviderConnections(opts.organizationId),
            organizationId: opts.organizationId,
            subjectType: "member",
            subjectId: apiKey.memberId,
            conversationId: ownThread,
            message: question,
            metadata: { apiKeyId: apiKey.keyId },
            usageAttribution: { surface: "api", apiKeyId: apiKey.keyId },
            signal: AbortSignal.timeout(280_000),
          });
          return {
            conversationId: turn.conversationId,
            messageId: turn.messageId,
            flowName: turn.flowName,
            answer: turn.answer,
            sources: turn.sources.map((source) => ({
              documentId: source.conceptId ?? null,
              documentTitle: source.conceptTitle,
              sourceId: source.sourceId ?? null,
              sourceName: source.sourceName,
              collectionName: source.collectionName,
              url: source.url ?? null,
            })),
            error: turn.error,
          };
        }
      : undefined,
    /**
     * Knowledge search with no turn (`knowledge.search`). On this surface's
     * own Db, the service Db over /api/v1, because the chunk search is not on
     * the org-pinned view; pinned to this port's Organization regardless of
     * what the operation passed, the same discipline as `grantSystemTeammate`.
     * Org connections only: whoever holds the key spends the embedding and
     * the rerank, attributed through `usage`.
     */
    findFaqDuplicates: async ({ collectionId, question }) => {
      const { findFaqDuplicates } = await import("@agent-hub/agent");
      return findFaqDuplicates({ db: readDb, organizationId: opts.organizationId, collectionId, question, connections: await db.listProviderConnections(opts.organizationId), usage: opts.usage });
    },
    searchKnowledge: async ({ query, assistantId }) => {
      const { searchKnowledge } = await import("@agent-hub/agent");
      if (assistantId) {
        own.assert("searchKnowledge", await db.getAssistant(assistantId));
      }
      return searchKnowledge({
        db: readDb,
        connections: await db.listProviderConnections(opts.organizationId),
        organizationId: opts.organizationId,
        query,
        assistantId,
        usage: opts.usage,
      });
    },
    /**
     * The Operator Draft. The transcript and the search stay on the Member's
     * own Db; the reservation, the slot and the usage row need the system Db.
     */
    draftOperatorReply: async ({ conversation, memberId: holder, started, signal }) => {
      const [{ draftOperatorReply }, { getRuntimeDb }] = await Promise.all([
        import("@agent-hub/agent"),
        import("@/lib/runtime-db"),
      ]);
      const assistant = conversation.assistantId ? await db.getAssistant(conversation.assistantId) : null;
      if (!assistant) throw new Error("Assistant not found");
      own.assert("draftOperatorReply", assistant);
      return draftOperatorReply({
        db: readDb,
        systemDb: getRuntimeDb(db),
        conversation,
        assistant,
        memberId: holder,
        started,
        signal: signal ?? AbortSignal.timeout(45_000),
      });
    },
    /**
     * The Conversation Summary. The system Db, because the budget reservation
     * and the usage row are service role only; the operation stores the text.
     */
    summariseConversation: async (input) => {
      const { summariseConversation } = await import("@agent-hub/agent");
      return summariseConversation({ ...input, db: getWidgetDb(), organizationId: opts.organizationId });
    },
    /** Tasks suggested for review. The system Db for the same reason; nothing is stored. */
    suggestTasks: async (input) => {
      const { suggestTasks } = await import("@agent-hub/agent");
      return suggestTasks({ ...input, db: getWidgetDb(), organizationId: opts.organizationId });
    },
    /** A Meeting's summary and decisions. The system Db for the same reason. */
    writeMeetingNotes: async (input) => {
      const { writeMeetingNotes } = await import("@agent-hub/agent");
      return writeMeetingNotes({ ...input, db: getWidgetDb(), organizationId: opts.organizationId });
    },
    // Email as Conversations: undefined where the deployment did not set it up,
    // and then no surface offers it. No Member may write its tables.
    inboundEmail: email
      ? {
          domain: email.domain,
          createAddress: async (row) => {
            own.assert("inboundEmail", row);
            return getWidgetDb().table("emailAddresses").insert(row);
          },
          updateAddress: async (id, patch) => {
            own.assert("inboundEmail", await own.row((system) => system.table("emailAddresses").get(id)));
            return getWidgetDb().table("emailAddresses").update(id, patch);
          },
          send: async (messageId) => {
            const message = await getWidgetDb().getMessage(messageId);
            own.assert(
              "inboundEmail",
              message && (await own.row((system) => system.table("emailThreads").get(message.conversationId)))
            );
            return sendConversationEmail({ db: getWidgetDb(), config: email, messageId });
          },
          fileUrl: (file) => emailFileUrl(email, file),
        }
      : undefined,
    /**
     * The Improvements board's dedup and priority decisions (#959). Bound here
     * because `ops` cannot reach a model; the answers come back raw and the
     * derivations that read them live in `@agent-hub/core`, so the weights and
     * thresholds stay in one reviewable place.
     *
     * Org connections only, and a failure returns null rather than throwing:
     * a triage run is unattended, and a board that stops being filed because a
     * backend had a bad minute is worse than one filed the old way.
     */
    triageDecisions: async ({ evidence, candidates, conversation }) => {
      try {
        const { runTriageDecision } = await import("@agent-hub/agent");
        return await runTriageDecision({
          evidence,
          candidates,
          connections: await db.listProviderConnections(opts.organizationId),
          // A guardrail that cannot be read throws into the null below: the
          // routine then dedups on titles and calls no model (#1080).
          db,
          conversation,
        });
      } catch {
        return null;
      }
    },
    // The Flows Agent's creation grant (#838). Only meaningful when `db` is the
    // system Db: the grant table's RLS is admin-only and the canvas is an
    // Editor's surface. Pinned to the caller's Organization regardless of what
    // the operation passed, so a port wired with the wrong org cannot grant
    // across tenants.
    grantSystemTeammate: async (grant) => {
      own.assert("grantSystemTeammate", grant);
      await db.table("teammateGrants").insert(grant);
    },
    // The webhook gate's exit on delete (#842): the subscription table has no
    // member write policy, so the settle-and-unsubscribe runs on the system
    // Db. The operation already checked the Conversation's Organization; the
    // read here checks it again before anything leaves.
    unsubscribeAssistantWebhooks: async (assistantId) => {
      if (!(await own.row((system) => system.getAssistant(assistantId)))) return;
      await unsubscribePendingWebhooks({ db: getWidgetDb() }, { assistantId });
    },
    unsubscribeWebhooks: async (conversationId) => {
      const system = getWidgetDb();
      const assistantId = (await system.getConversation(conversationId))?.assistantId;
      if (!assistantId || !(await own.row((db) => db.getAssistant(assistantId)))) return;
      await unsubscribePendingWebhooks({ db: system }, conversationId);
    },
    // Knowledge originals live in a private bucket written with the service
    // client, so they are removed with it. Paths are already scoped to this
    // Organization's prefix by the operation; re-checked here.
    removeKnowledgeOriginals: async (paths) => {
      if (!isSupabaseServiceConfigured()) return;
      await removeKnowledgeOriginals(createSupabaseServiceClient(), own.paths(paths));
    },
    // The decision write (#841): a compare-and-set on the system Db, because
    // the table has no member write policy; the operation already checked the
    // row's Organization, and the pinned read below checks it again.
    decideReviewRequest: async (id, patch) =>
      (await systemDbForOwnRow("reviewRequests", id))?.decideReviewRequest(id, patch) ?? null,
    // The approval gate's writes (#958), for the same reason: `action_approvals`
    // has no member write policy, so on the Member's RLS session the decision,
    // the run claim and the stamp would each match no row. Every call re-checks
    // that the row is this Organization's before it writes.
    actionApprovalWrites: {
      decideActionApproval: async (id, patch) =>
        (await systemDbForOwnRow("actionApprovals", id))?.decideActionApproval(id, patch) ?? null,
      claimActionApprovalRun: async (id, claim) =>
        (await systemDbForOwnRow("actionApprovals", id))?.claimActionApprovalRun(id, claim) ?? null,
      settleActionApprovalRun: async (id, outcome, claimedAt) => {
        await (await systemDbForOwnRow("actionApprovals", id))?.settleActionApprovalRun(
          id,
          outcome,
          claimedAt
        );
      },
    },
    // Human review continuation (#841). A simulated (Preview) request resumes
    // inline so the transcript shows the next message; a real one rides the
    // job ledger like every other unattended turn. Both run on the system Db
    // the caller wired here: the resumption is a Conversation Turn on a
    // Conversation the deciding Member does not own.
    afterReviewDecided: async (review) => {
      own.assert("afterReviewDecided", review);
      if (review.simulated) {
        return resumeReviewedConversation({ db: getWidgetDb() }, review.id);
      }
      await enqueueReviewResumptionJob({ db: getWidgetDb() }, review);
      return null;
    },
    validateProviderApiKey: async (provider, apiKey) => {
      try {
        await validateProviderApiKey(provider, apiKey);
        return { ok: true };
      } catch (error) {
        if (error instanceof InvalidProviderKeyError) {
          return { ok: false, error: error.message };
        }
        throw error;
      }
    },
    verifyCrawlerToken: async (_provider, token) => {
      try {
        const { accountId } = await verifyApifyToken(token);
        return { ok: true, accountId };
      } catch {
        // Never echo the provider's error body: it can quote the token back.
        return {
          ok: false,
          error: "Apify did not accept that token. Copy it again from Apify Console → Settings → API & Integrations.",
        };
      }
    },
    checkOpenAiCompatibleBaseUrl,
    validateSsoConnection: async (connection) => {
      const provider = getSsoProvider(connection.provider);
      if (!provider?.validate) {
        return { ok: false, error: "This provider can't be validated." };
      }
      // The connection came from the caller's org-pinned Db, so its
      // organizationId is theirs. The secret column is not selectable through
      // that RLS-scoped client, hence the service-role read.
      const sealed = await getWidgetDb().getSsoClientSecret(
        connection.organizationId
      );
      return provider.validate({
        config: connection.config,
        clientSecret: sealed ? openSecret(sealed) : null,
      });
    },
    enqueueIngest: (job) =>
      enqueueIngestJob({ kind: "ingest_source", ...job }, { db }),
    persistFaq: (args) =>
      persistFaqConcept({
        db,
        organizationId: opts.organizationId,
        usage: opts.usage,
        ...args,
      }),
    reembedConcept: async (args) => {
      const connections = await db.listProviderConnections(opts.organizationId);
      await embedConcept({ db, connections, usage: opts.usage, ...args });
    },
    enqueueMemoryExtractions: (args) =>
      enqueueStaleDocumentMemoryExtractions(
        { db },
        { organizationId: opts.organizationId, ...args }
      ),
    summariseDocument: async (args) => {
      const { getRuntimeDb } = await import("@/lib/runtime-db");
      return summariseDocument({ db: getRuntimeDb(db), organizationId: opts.organizationId, ...args });
    },
    restartCrawl: async (sourceId) => {
      await restartWebsiteCrawl({ db, sourceId });
    },
    invalidatePublication: (assistantId) =>
      (opts.invalidatePublication ?? invalidatePublication)(assistantId),
    // The plan's meters (#853). A port because caps are an enterprise concept
    // and the operations layer must stay free of one; unwired, and on every
    // open-source deployment, this answers null and the read says "unmetered".
    readUsageLimits: (organizationId) =>
      getEnterpriseCapabilities().metering.getUsageLimits(organizationId),
    // The work domain's ledger writes run on the system Db (activity and
    // notifications have no member insert policy), so each row's Organization
    // is re-asked here, as every other system-Db port in this file does.
    workLog: {
      recordActivity: (rows) =>
        recordWorkActivity(getWidgetDb(), own.only(rows)),
      notify: async (rows) => {
        await raiseMemberNotifications(getWidgetDb(), own.only(rows));
        wakeMemberMail();
      },
    },
    membersWhoCan: (assistantId, capability) =>
      listMembersWhoCan(getWidgetDb(), opts.organizationId, assistantId, capability),
    // The Trash's table and functions are service role only: a snapshot can
    // hold a sealed secret. Always this Organization, whatever was passed.
    trash: {
      moveToTrash: (_organizationId, kind, id, member) =>
        getWidgetDb().moveToTrash(opts.organizationId, kind, id, member),
      listTrash: () => getWidgetDb().listTrash(opts.organizationId),
      restoreFromTrash: (_organizationId, id) => getWidgetDb().restoreFromTrash(opts.organizationId, id),
      purgeTrash: async (item, limit) => {
        if (!item) throw new Error("An operation purges one item of the Trash, never all of it");
        return getWidgetDb().purgeTrash({ organizationId: opts.organizationId, id: item.id }, limit);
      },
    },
    wakeReindex: () =>
      after(async () => {
        try {
          await runDueJobs({ db: getWidgetDb() }, { kinds: ["reindex_source"], limit: 2 });
        } catch (error) {
          reportError("trash.reindex", error);
        }
      }),
    // Work files sit under `org/{organizationId}/projects/...`; only this
    // Organization's prefix is removed, whatever path a row carried.
    workFiles: {
      remove: (paths) =>
        removeWorkFiles(objectStorageClient(), own.paths(paths)),
    },
    // ADR-0027 rule 3 on the system Db: the caller completed a Task, which an
    // Editor-only Improvement write must not stop, and "every linked Task"
    // counts the ones in private Projects they cannot read. Both halves
    // re-ask the Organization on the Db that bypasses RLS.
    improvementSettlement: {
      read: async (improvementId) => {
        const improvement = await own.row((system) => system.getImprovement(improvementId));
        if (!improvement) return null;
        const linkedTasks = await getWidgetDb().table("tasks").list({ improvementId });
        return { improvement, linkedTasks: own.only(linkedTasks) };
      },
      setStatus: async (improvementId, status) => {
        if (!(await own.row((system) => system.getImprovement(improvementId)))) return;
        await getWidgetDb().updateImprovement(improvementId, { status });
      },
    },
    // The Improvement is saved by now: a notice that cannot be written is
    // reported and never turns the save into an error.
    notifyImprovementUpdate: async (change) => {
      try {
        const system = getWidgetDb();
        const members = await system.listMembers(opts.organizationId);
        await raiseMemberNotifications(system, improvementNotices(change, members.map((member) => member.userId)));
        wakeMemberMail();
      } catch (error) {
        reportError("notifications.improvement", error, { organizationId: opts.organizationId });
      }
    },
    flowTest: async ({ flow, execute, ...test }) =>
      runFlowTest({
        ...test,
        db,
        systemDb: getWidgetDb(),
        draft: flow,
        execute: new Set(execute),
        connections: await db.listProviderConnections(opts.organizationId),
        // As the builder's Run node: the system Db stores a refreshed token. An
        // inbound or event Flow has no Member, so it never uses a personal connection.
        connectorRuntime: dbConnectorRuntime(getWidgetDb(), opts.organizationId, {
          allowPersonal: flow.trigger !== "http_request" && flow.trigger !== "internal_event",
          memberId: opts.memberId ?? null,
        }),
      }),
    evaluation: {
      async prepare({ assistant, stage }) {
        const [flows, connections, platformModels] = await Promise.all([
          db.listFlows(assistant.id),
          db.listProviderConnections(opts.organizationId),
          listPlatformEvalModels(),
        ]);
        const allowedCandidates = evaluationModelsForStage(
          availableEvaluationModels(
            connections,
            Boolean(process.env.AI_GATEWAY_API_KEY),
            platformModels
          ),
          stage,
          assistant.modelProvider
        );
        return {
          allowedCandidates,
          runCase: (example, candidate) =>
            evaluateCase({
              db,
              assistant,
              flows,
              connections,
              example,
              candidate,
              stage,
              modelPrice: platformModels.find(
                (model) => modelSelector(model) === modelSelector(candidate)
              ),
            }),
        };
      },
    },
  };
}

/**
 * One FAQ = one OKF Concept at `faq/<slug>.md`. Reached only through the
 * `persistFaq` port above, which is how the FAQ operations and the
 * Suggested-Fix acceptance in `@ciele/ops` both write one.
 */
async function persistFaqConcept(args: {
  db: Db;
  organizationId: string;
  assistantId: string;
  collectionId: string;
  question: string;
  answer: string;
  /**
   * OKF v0.2 trust + provenance for the Concept this writes (§5.1/§5.2), who
   * authored it, who confirmed it, what it derives from. Required rather than
   * defaulted: callers differ exactly here (a person typing a FAQ is `human:`
   * generated; an accepted Suggested Fix is agent-generated and
   * human-*verified*), and silently defaulting would misattribute one.
   */
  provenance: Pick<ConceptFrontmatter, "generated" | "verified" | "sources">;
  /** Disambiguates bundle paths in bulk imports (e.g. "-3"). */
  pathSuffix?: string;
  /** Who asked for the indexing this triggers (#849). */
  usage?: { spenders?: UsageSpenders; surface?: UsageSurface };
}): Promise<Concept> {
  const question = args.question.trim();
  const slug =
    (question
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 60) || "faq") + (args.pathSuffix ?? "");
  const connections = await args.db.listProviderConnections(args.organizationId);
  // Every FAQ is a first-class `faq` Source (PRD #726): the question is the
  // Source name, the answer stays on the Concept, which is what gives FAQs
  // linked-assistant chips, status, and timestamps in the Library.
  const source = await args.db.createSource({
    collectionId: args.collectionId,
    name: question.slice(0, 500),
    kind: "faq",
  });
  const concept = await persistConcept({
    db: args.db,
    assistantId: args.assistantId,
    collectionId: args.collectionId,
    sourceId: source.id,
    path: `faq/${slug}.md`,
    frontmatter: {
      type: "FAQ",
      title: question,
      description: args.answer.slice(0, 140),
      ...args.provenance,
    },
    body: args.answer,
    connections,
    usage: args.usage,
  });
  await args.db.updateSource(source.id, { status: "ready" });
  return concept;
}
