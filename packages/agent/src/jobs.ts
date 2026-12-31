import { exportReadyMailHandler } from "./export-ready-mail";
import { memberMailHandler } from "./member-mail";
import type { EmailTransport } from "./email";
import { answerModerationHandler } from "./answer-moderation";
import { improvementReplayHandler } from "./improvement-replay";
import type { BackgroundJob, BackgroundJobKind } from "@agent-hub/core";
import { thrownMessage } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { observe, reportError } from "@agent-hub/diagnostics";
import { createHash } from "node:crypto";

import { summarizeConversation } from "./conversation-history";
import { SpendRefusedError } from "./gated-call";
import { getRuntimeHost } from "./host";
import {
  draftGoalProposal,
  draftImprovementProposal,
} from "./improvement-proposal";
import { embedConcept, ingestSource, type SourceConceptDraft } from "./ingest";
import { errorClassOf, recordRuntimeEvent } from "./telemetry";
import { TurnClock, activeTurnClock, timedDb, withTurnClock } from "./turn-clock";
import { MEMORY_QUIET_MS, promoteConversationMemories } from "./memories";
import { distillAgentLearning } from "./agent-learnings";
import {
  type ApplicationConnectorRegistry,
} from "./application-connectors";
import { APPLICATION_CONNECTORS } from "./application-provider-connectors";
import { syncApplicationImport } from "./application-sync";
import {
  deliverReviewRequestHandler,
  resumeReviewedConversationHandler,
} from "./review-runtime";
import { resumeWebhookConversationHandler } from "./webhook-runtime";
import { resumeFlowWaitHandler } from "./wait-runtime";
import { eventFlowHandler } from "./event-flow-run";
import { answerSlackMentionHandler } from "./slack-mentions";
import { outboundWebhookHandler } from "./outbound-webhooks";
import type { ApplicationHttpClient } from "./application-provider-http";
import type { streamConversationTurn } from "./turn";

/**
 * The durable job ledger (ADR-0008), generic over `kind`: claim/lease,
 * backoff, retry and terminal-failure handling live HERE, once, a job type
 * contributes only a JobHandler (perform + optional terminal-failure hook)
 * registered in JOB_HANDLERS, mirroring the ACTION_HANDLERS and
 * website-crawler registries. Adding a job kind = one handler + one
 * BackgroundJobKind member; the lifecycle is never reimplemented.
 *
 * Payloads are JSON-serializable on purpose: today's accelerator is
 * in-process (`after()`, runs once the response is sent) with cron as the
 * durable backstop, and a queue-backed adapter can replace the enqueue
 * without touching handlers.
 *
 * Website crawls are Ingestion Jobs in domain language, but their current
 * execution path is separate from `background_jobs`: `beginWebsiteCrawl`
 * records the selected provider run, and `finalizeWebsiteCrawl` (polled by
 * the client and swept by cron) advances it through the shared Source
 * lifecycle. Folding them into this ledger is the planned contract step.
 */

export interface JobDeps {
  emailTransport?: EmailTransport;
  db: Db;
  applicationConnectors?: ApplicationConnectorRegistry;
  /** Provider HTTP transport override (tests); defaults to the guarded egress client. */
  applicationHttpClient?: ApplicationHttpClient;
  /** Conversation runtime override (tests); defaults to `streamConversationTurn`. */
  runTurn?: typeof streamConversationTurn;
}

/** One job kind's contribution to the ledger: how to run a claimed job. */
export interface JobHandler {
  /** Executes one claimed job to completion; throwing triggers backoff/retry. */
  perform(record: BackgroundJob, deps: JobDeps): Promise<void>;
  settleSuccess?(record: BackgroundJob, deps: JobDeps, now: Date): Promise<boolean>;
  /** A domain deadline or backoff; null ends retrying. Omitted uses the default policy. */
  retryAt?(record: BackgroundJob, now: Date): Date | null;
  /**
   * Runs once when attempts are exhausted (after the ledger marks the job
   * failed): surface the failure on the job's own domain object (Source
   * status, Alert, …).
   */
  onTerminalFailure?(
    record: BackgroundJob,
    deps: JobDeps,
    message: string
  ): Promise<void>;
}

export type JobOutcome = "succeeded" | "failed" | "retried" | "superseded";

export interface RunDueJobsResult {
  claimed: number;
  succeeded: number;
  failed: number;
  retried: number;
  /** Work finished after another worker reclaimed its lease. */
  superseded: number;
}

/** Linear backoff base: attempt N retries N minutes later. */
const RETRY_BACKOFF_MS = 60_000;

/** After this long with no budget to run on, a job fails like any other. */
const MAX_POSTPONED_MS = 7 * 24 * 3_600_000;

/** The daily AI budget counts UTC days, so it is whole again at the next one. */
function nextUtcDay(now: Date): Date {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + 1));
}

// ---------------------------------------------------------------------------
// ingest_source, runs the knowledge-ingestion pipeline (enrich → persist
// Concepts → embed) off the request path, tracked by the Source `status`
// lifecycle (`processing` → `ready`/`error`) the UI already renders.
// ---------------------------------------------------------------------------

export type IngestJob = {
  kind: "ingest_source";
  assistantId: string;
  collectionId: string;
  sourceId: string;
  rawText: string;
};

type StoredIngestJob =
  | (Omit<IngestJob, "rawText"> & { payloadVersion: number })
  | (IngestJob & { schemaLagFallback?: boolean });

/** Executes one job to completion. Rehydrates everything from the Db so the
 *  payload stays serializable; any failure lands in the Source's `error`. */
async function performIngest(
  job: Omit<IngestJob, "rawText"> & {
    payloadVersion?: number;
    jobId?: string;
    leaseToken?: string;
  },
  rawText: string,
  deps: JobDeps,
  renewLease?: () => Promise<boolean>,
  drafts?: SourceConceptDraft[] | null
): Promise<void> {
  const { db } = deps;
  const [assistant, source] = await Promise.all([
    db.getAssistant(job.assistantId),
    db.getSource(job.sourceId),
  ]);
  if (!assistant || !source) throw new Error("Not found");
  const connections = await db.listProviderConnections(assistant.organizationId);
  // The durable job's fence; a legacy payload with no version runs unfenced.
  const fence =
    job.payloadVersion === undefined
      ? undefined
      : { jobId: job.jobId!, leaseToken: job.leaseToken!, version: job.payloadVersion };
  const completed = await ingestSource({
    db,
    assistantId: job.assistantId,
    collectionId: job.collectionId,
    source,
    rawText,
    connections,
    renewLease,
    drafts,
    initializeAttempt:
      fence &&
      ((nextDrafts) =>
        db.initializeSourceIngestAttempt({ ...fence, sourceId: job.sourceId, drafts: nextDrafts })),
    persistCursor:
      fence &&
      ((generationId, cursor) =>
        db.checkpointSourceIngestCursor({
          ...fence,
          sourceId: job.sourceId,
          generationId,
          cursor,
        })),
    commitGeneration:
      fence && ((generation) => db.commitSourceIngestGeneration({ ...fence, ...generation })),
  });

  if (!completed) {
    const updated = await db.getSource(job.sourceId);
    throw new Error(updated?.error || "Ingest job did not complete");
  }

  const updated = await db.getSource(job.sourceId);
  if (updated?.status === "error") {
    throw new Error(updated.error || "Ingestion failed");
  }
}

function jobFromRecord(record: BackgroundJob): StoredIngestJob {
  const payload = record.payload as Partial<IngestJob> & {
    payloadVersion?: number;
    schemaLagFallback?: boolean;
  };
  if (
    payload.kind !== "ingest_source" ||
    !payload.assistantId ||
    !payload.collectionId ||
    !payload.sourceId ||
    (typeof payload.payloadVersion !== "number" && typeof payload.rawText !== "string")
  ) {
    throw new Error("Invalid ingest job payload");
  }
  return {
    kind: "ingest_source",
    assistantId: payload.assistantId,
    collectionId: payload.collectionId,
    sourceId: payload.sourceId,
    ...(typeof payload.payloadVersion === "number"
      ? { payloadVersion: payload.payloadVersion }
      : {
          rawText: payload.rawText!,
          schemaLagFallback: payload.schemaLagFallback === true,
        }),
  } as StoredIngestJob;
}

async function legacyApplicationIngestIsCurrent(
  db: Db,
  job: IngestJob
): Promise<boolean> {
  const source = await db.getSource(job.sourceId);
  if (source?.kind !== "application") return true;
  const importId = source.config.applicationImportId;
  if (typeof importId !== "string") return true;
  const mapping = (await db.listApplicationSources(importId)).find(
    (candidate) => candidate.sourceId === source.id
  );
  if (!mapping) return true;
  const contentHash = createHash("sha256")
    .update(source.name)
    .update("\0")
    .update(job.rawText)
    .digest("hex");
  return mapping.contentHash === contentHash;
}

/**
 * One ingest job, with where its time went recorded as an `ingest_job` event
 * (#1112): parse, chunk, embed and the job's own `Db` calls. The job layer has
 * already opened a `job` clock for it (`runClaimedJob`); a caller outside the
 * layer gets one of its own.
 */
async function clockedIngest(
  record: BackgroundJob,
  deps: JobDeps,
  run: (deps: JobDeps) => Promise<void>
): Promise<void> {
  const own = activeTurnClock();
  const clock = own?.kind === "job" ? own : new TurnClock(undefined, "job");
  const startedAt = Date.now();
  const timedDeps: JobDeps = { ...deps, db: timedDb(deps.db) };
  let failure: { error: unknown } | null = null;
  try {
    await (clock === own ? run(timedDeps) : withTurnClock(clock, () => run(timedDeps)));
  } catch (error) {
    failure = { error };
    throw error;
  } finally {
    await recordRuntimeEvent(deps.db, {
      organizationId: record.organizationId,
      assistantId: (record.payload as Partial<IngestJob> | null)?.assistantId ?? null,
      kind: "ingest_job",
      status: failure ? "failed" : "succeeded",
      durationMs: Date.now() - startedAt,
      timings: clock.ingestSummary(),
      ...(failure ? { errorClass: errorClassOf(failure.error) } : {}),
    });
  }
}

const ingestSourceHandler: JobHandler = {
  perform: (record, deps) => clockedIngest(record, deps, (timed) => performIngestJob(record, timed)),
  async onTerminalFailure(record, deps, message) {
    const payloadSourceId = (record.payload as Partial<IngestJob>).sourceId;
    const sourceId = payloadSourceId ?? record.sourceId;
    if (sourceId) {
      await deps.db.updateSource(sourceId, { status: "error", error: message });
    }
  },
};

/**
 * Makes a Source that came back from the Trash searchable again: the snapshot
 * keeps its text and not its chunks (`20261230100000_trash.sql`). A Document
 * that has chunks is left alone, so an attempt that stopped half way goes on.
 */
const reindexSourceHandler: JobHandler = {
  perform: async (record, { db }) => {
    const source = record.sourceId ? await db.getSource(record.sourceId) : null;
    if (!source) return;
    const [links, connections, documents] = await Promise.all([
      db.listSourceAssistantLinks(source.id),
      db.listProviderConnections(record.organizationId),
      listAllSourceDocuments(db, source.id),
    ]);
    for (const { id } of documents) {
      if ((await db.countConceptChunks(id)) > 0) continue;
      const document = await db.getConcept(id);
      if (!document) continue;
      const held = await db.renewBackgroundJobLease({
        id: record.id,
        leaseToken: record.leaseToken!,
        now: new Date().toISOString(),
      });
      if (!held) return;
      await embedConcept({
        db,
        assistantId: links[0]?.assistantId ?? "",
        organizationId: record.organizationId,
        collectionId: source.collectionId,
        conceptId: id,
        sourceId: source.id,
        title: document.frontmatter.title ?? document.path,
        body: document.body,
        connections,
      });
    }
    await enqueueStaleDocumentMemoryExtractions(
      { db },
      { organizationId: record.organizationId, collectionId: source.collectionId, sourceId: source.id }
    );
  },
  async onTerminalFailure(record, { db }) {
    if (!record.sourceId) return;
    await db.updateSource(record.sourceId, {
      status: "error",
      error: "It was restored, but it could not be made searchable again. Refresh it, or add it again.",
    });
  },
};

async function performIngestJob(record: BackgroundJob, deps: JobDeps): Promise<void> {
  const job = jobFromRecord(record);
  const renewLease = () =>
    deps.db.renewBackgroundJobLease({
      id: record.id,
      leaseToken: record.leaseToken!,
      now: new Date().toISOString(),
    });
  if ("rawText" in job) {
    if (job.schemaLagFallback) {
      await performIngest(job, job.rawText, deps, renewLease);
      return;
    }
    if (!(await legacyApplicationIngestIsCurrent(deps.db, job))) return;
    const payloadVersion = await deps.db.upgradeLegacySourceIngestJob({
      jobId: record.id,
      leaseToken: record.leaseToken!,
      assistantId: job.assistantId,
      collectionId: job.collectionId,
      sourceId: job.sourceId,
      rawText: job.rawText,
      now: new Date().toISOString(),
    });
    if (payloadVersion === "schema_lag") {
      await performIngest(job, job.rawText, deps, renewLease);
      return;
    }
    if (payloadVersion === null) return;
    await performIngest(
      {
        ...job,
        jobId: record.id,
        leaseToken: record.leaseToken!,
        payloadVersion,
      },
      job.rawText,
      deps,
      renewLease
    );
    return;
  }
  const payload = await deps.db.getSourceIngestPayload(
    job.sourceId,
    job.payloadVersion
  );
  if (!payload) throw new Error("Ingest payload not found");
  if (!record.leaseToken) throw new Error("Claimed ingest job has no lease token");
  await performIngest(
    { ...job, jobId: record.id, leaseToken: record.leaseToken },
    payload.rawText,
    deps,
    renewLease,
    payload.drafts
  );
}

// ---------------------------------------------------------------------------
// draft_improvement_proposal, drafts a Suggested Fix for an Improvement
// (ADR-0017 / #390). Best-effort: drafting failure leaves a "no proposal"
// state, so the handler never surfaces a terminal failure on the Improvement.
// ---------------------------------------------------------------------------

const DRAFT_PROPOSAL_KIND = "draft_improvement_proposal" as const;

type DraftProposalJob = {
  kind: typeof DRAFT_PROPOSAL_KIND;
  improvementId: string;
  messageId: string;
};

const draftProposalHandler: JobHandler = {
  async perform(record, deps) {
    const payload = record.payload as Partial<DraftProposalJob>;
    if (!payload.improvementId || !payload.messageId) {
      throw new Error("Invalid draft-proposal job payload");
    }
    await draftImprovementProposal({
      db: deps.db,
      improvementId: payload.improvementId,
      messageId: payload.messageId,
    });
  },
};

const GOAL_PROPOSAL_KIND = "draft_goal_proposal" as const;

/**
 * The Goal producer's twin of {@link DraftProposalJob} (#903).
 *
 * It carries its own inputs rather than a goal id, for two reasons. A goal
 * eval persists no Conversation and no message, so there is nothing to
 * rehydrate from; and the goal row is rewritten every night, so re-reading it
 * at drain time could draft against a different answer than the one that
 * failed. A durable job that carries what it needs is replayable; one that
 * re-reads a moving row is not.
 */
type GoalProposalJob = {
  kind: typeof GOAL_PROPOSAL_KIND;
  improvementId: string;
  assistantId: string;
  question: string;
  answer: string;
};

const goalProposalHandler: JobHandler = {
  async perform(record, deps) {
    const payload = record.payload as Partial<GoalProposalJob>;
    if (!payload.improvementId || !payload.assistantId || !payload.question) {
      throw new Error("Invalid goal-proposal job payload");
    }
    await draftGoalProposal({
      db: deps.db,
      improvementId: payload.improvementId,
      assistantId: payload.assistantId,
      question: payload.question,
      answer: payload.answer ?? "",
    });
  },
};

/**
 * Enqueue the Suggested Fix draft for a newly filed Goal Improvement (#903).
 *
 * The organization is known from the goal, so this does not go through
 * `enqueueDraftProposalJob`, whose whole body is deriving an organization from
 * a message that a goal eval never wrote.
 */
export async function enqueueGoalProposalJob(
  db: Db,
  goal: { organizationId: string; assistantId: string; question: string },
  improvementId: string,
  answer: string
): Promise<void> {
  try {
    await db.createBackgroundJob({
      organizationId: goal.organizationId,
      kind: GOAL_PROPOSAL_KIND,
      payload: {
        kind: GOAL_PROPOSAL_KIND,
        improvementId,
        assistantId: goal.assistantId,
        question: goal.question,
        answer,
      },
    });
  } catch (error) {
    // The Improvement is filed and the Alert is up; a missing draft leaves the
    // reviewer the "no proposal" state they already handle.
    reportError("job.goal_proposal.enqueue", error, {
      organizationId: goal.organizationId,
      assistantId: goal.assistantId,
    });
  }
}

// ---------------------------------------------------------------------------
// promote_memories, extracts durable per-user facts from a Conversation that
// went quiet (#664). Best-effort: the handler itself resolves every gate
// (SSO subject, org toggle, superseded-by-a-later-turn) into a no-op success,
// so only genuine model/db failures retry.
// ---------------------------------------------------------------------------

const PROMOTE_MEMORIES_KIND = "promote_memories" as const;

type PromoteMemoriesJob = {
  kind: typeof PROMOTE_MEMORIES_KIND;
  conversationId: string;
  organizationId: string;
};

const promoteMemoriesHandler: JobHandler = {
  async perform(record, deps) {
    const payload = record.payload as Partial<PromoteMemoriesJob>;
    if (!payload.conversationId || !payload.organizationId) {
      throw new Error("Invalid promote-memories job payload");
    }
    await promoteConversationMemories({
      db: deps.db,
      conversationId: payload.conversationId,
      organizationId: payload.organizationId,
      enqueuedAt: record.createdAt,
    });
  },
  // No onTerminalFailure: memories are additive and re-derivable, the next
  // conversation's job extracts again; the ledger row is the signal.
};

// ---------------------------------------------------------------------------
// distill_agent_memory, appends one distilled learning to a Teammate's Agent
// layer after a turn (#771). Modelled on promote_memories: durable row first,
// `after()` accelerates it, cron is the backstop. The handler resolves every
// gate (retired Teammate, no exchange, no credential, nothing worth keeping)
// into a no-op success, so only real model/db failures retry.
// ---------------------------------------------------------------------------

const DISTILL_AGENT_MEMORY_KIND = "distill_agent_memory" as const;

type DistillAgentMemoryJob = {
  kind: typeof DISTILL_AGENT_MEMORY_KIND;
  organizationId: string;
  teammateId: string;
  conversationId: string;
};

const distillAgentMemoryHandler: JobHandler = {
  async perform(record, deps) {
    const payload = record.payload as Partial<DistillAgentMemoryJob>;
    if (!payload.organizationId || !payload.teammateId || !payload.conversationId) {
      throw new Error("Invalid distill-agent-memory job payload");
    }
    await distillAgentLearning({
      db: deps.db,
      organizationId: payload.organizationId,
      teammateId: payload.teammateId,
      conversationId: payload.conversationId,
    });
  },
  // No onTerminalFailure: a learning is additive and the next turn distils
  // again. Losing one is a note the Teammate does not have, not a broken state.
};

/**
 * Queue the end-of-turn distillation. Delayed like memory promotion, so a
 * fast back-and-forth distils the exchange once rather than once per message.
 */
export async function enqueueAgentMemoryJob(
  job: { organizationId: string; teammateId: string; conversationId: string },
  deps: JobDeps
): Promise<void> {
  await deps.db.createBackgroundJob({
    organizationId: job.organizationId,
    kind: DISTILL_AGENT_MEMORY_KIND,
    payload: { kind: DISTILL_AGENT_MEMORY_KIND, ...job },
    nextRunAt: new Date(Date.now() + MEMORY_QUIET_MS).toISOString(),
  });
  getRuntimeHost().scheduleAfterResponse(() =>
    runDueJobs(deps, { kinds: [DISTILL_AGENT_MEMORY_KIND], limit: 5 })
  );
}

// ---------------------------------------------------------------------------
// summarize_conversation, folds what left a long thread's recent window into
// its rolling summary (conversation-history.ts). Same shape as the Agent-layer
// distillation: durable row first, `after()` accelerates it, cron backstops it,
// and every gate resolves to a no-op success.
// ---------------------------------------------------------------------------

const SUMMARIZE_CONVERSATION_KIND = "summarize_conversation" as const;

const summarizeConversationHandler: JobHandler = {
  async perform(record, deps) {
    const payload = record.payload as { organizationId?: string; conversationId?: string };
    if (!payload.organizationId || !payload.conversationId) {
      throw new Error("Invalid summarize-conversation job payload");
    }
    await summarizeConversation({
      db: deps.db,
      organizationId: payload.organizationId,
      conversationId: payload.conversationId,
    });
  },
  // No onTerminalFailure: the next long turn queues the fold again, and a
  // missing summary only means the turn sees less of the thread.
};

/** Queue the summary fold, delayed like the memory jobs so a burst folds once. */
export async function enqueueConversationSummaryJob(
  job: { organizationId: string; conversationId: string },
  deps: JobDeps
): Promise<void> {
  await deps.db.createBackgroundJob({
    organizationId: job.organizationId,
    kind: SUMMARIZE_CONVERSATION_KIND,
    payload: { kind: SUMMARIZE_CONVERSATION_KIND, ...job },
    nextRunAt: new Date(Date.now() + MEMORY_QUIET_MS).toISOString(),
  });
  getRuntimeHost().scheduleAfterResponse(() =>
    runDueJobs(deps, { kinds: [SUMMARIZE_CONVERSATION_KIND], limit: 5 })
  );
}

// ---------------------------------------------------------------------------
// sync_application_import, materializes external read-only content as Sources.
// Provider pagination/normalization belongs to the Connector; this handler
// contributes the operation to the one durable ledger lifecycle.
// ---------------------------------------------------------------------------

const APPLICATION_SYNC_KIND = "sync_application_import" as const;

function applicationSyncConcurrencyLimit(): number {
  const configured = Number(process.env.APPLICATION_IMPORT_MAX_CONCURRENT ?? 3);
  return Number.isInteger(configured) ? Math.max(1, Math.min(configured, 20)) : 3;
}

type ApplicationSyncJob = {
  kind: typeof APPLICATION_SYNC_KIND;
  importId: string;
  organizationId: string;
};

const applicationSyncHandler: JobHandler = {
  async perform(record, deps) {
    const payload = record.payload as Partial<ApplicationSyncJob>;
    if (!payload.importId || !payload.organizationId) {
      throw new Error("Invalid application-sync job payload");
    }
    const applicationImport = await deps.db.getApplicationImport(payload.importId);
    if (!applicationImport?.enabled) return;
    let lastHeartbeatAt = 0;
    await syncApplicationImport({
      db: deps.db,
      importId: payload.importId,
      organizationId: payload.organizationId,
      connectors: deps.applicationConnectors ?? APPLICATION_CONNECTORS,
      onProgress: async () => {
        const now = Date.now();
        if (now - lastHeartbeatAt < 30_000) return;
        lastHeartbeatAt = now;
        const renewed = await deps.db.renewBackgroundJobLease({
          id: record.id,
          leaseToken: record.leaseToken!,
          now: new Date(now).toISOString(),
        });
        if (!renewed) {
          throw Object.assign(new Error("Application sync lease was lost"), {
            retryable: false,
          });
        }
        const currentImport = await deps.db.getApplicationImport(payload.importId!);
        if (!currentImport?.enabled) {
          throw Object.assign(new Error("Application Import is paused"), {
            name: "ApplicationImportPausedError",
            retryable: false,
          });
        }
      },
    });
  },
  async settleSuccess(record, deps, now) {
    const payload = record.payload as Partial<ApplicationSyncJob>;
    if (!payload.importId || !payload.organizationId || !record.leaseToken) {
      return false;
    }
    return deps.db.settleApplicationSyncJobSuccess({
      id: record.id,
      leaseToken: record.leaseToken,
      importId: payload.importId,
      organizationId: payload.organizationId,
      now: now.toISOString(),
      maxConcurrent: applicationSyncConcurrencyLimit(),
    });
  },
};

// ---------------------------------------------------------------------------
// extract_document_memories, one per Document of a committed generation
// (#930). Its own kind and its own job per Document so the crawl finaliser
// never holds its claim open for a model call per page. Every gate the
// extractor can resolve (no provider, unchanged body, the page left the site)
// is a recorded success, so only real model/db failures retry.
// ---------------------------------------------------------------------------

const EXTRACT_MEMORIES_KIND = "extract_document_memories" as const;

type ExtractMemoriesJob = {
  kind: typeof EXTRACT_MEMORIES_KIND;
  organizationId: string;
  collectionId: string;
  sourceId: string;
  documentPath: string;
};

function extractMemoriesPayload(
  input: { organizationId: string; collectionId: string; sourceId: string },
  documentPath: string
): ExtractMemoriesJob {
  return {
    kind: EXTRACT_MEMORIES_KIND,
    organizationId: input.organizationId,
    collectionId: input.collectionId,
    sourceId: input.sourceId,
    documentPath,
  };
}

const extractMemoriesHandler: JobHandler = {
  async perform(record, deps) {
    const payload = record.payload as Partial<ExtractMemoriesJob>;
    if (
      !payload.organizationId ||
      !payload.collectionId ||
      !payload.sourceId ||
      !payload.documentPath
    ) {
      throw new Error("Invalid extract-document-memories job payload");
    }
    const { extractDocumentMemories, signalExtractionHealth } = await import(
      "./extract-document-memories"
    );
    await extractDocumentMemories({
      db: deps.db,
      organizationId: payload.organizationId,
      collectionId: payload.collectionId,
      sourceId: payload.sourceId,
      documentPath: payload.documentPath,
      attempt: record.attempts + 1,
    });
    // A success clears the Source's Alert the moment none of its Documents is
    // failed, without anybody clicking, the way a recovered crawl does.
    await signalExtractionHealth(
      deps.db,
      payload.organizationId,
      payload.sourceId
    );
  },
  async onTerminalFailure(record, deps, message) {
    const payload = record.payload as Partial<ExtractMemoriesJob>;
    if (
      !payload.organizationId ||
      !payload.collectionId ||
      !payload.sourceId ||
      !payload.documentPath
    ) {
      return;
    }
    const { recordFailedExtraction } = await import("./extract-document-memories");
    await recordFailedExtraction({
      db: deps.db,
      organizationId: payload.organizationId,
      collectionId: payload.collectionId,
      sourceId: payload.sourceId,
      documentPath: payload.documentPath,
      attempts: record.attempts,
      error: message,
    });
  },
};

/** How many Documents one enqueue reads per round trip. */
const EXTRACT_MEMORIES_ENQUEUE_PAGE = 500;

/**
 * The ledger id for one (Source, generation, page): what makes a second
 * enqueue of the same commit a no-op. A crawl finaliser that resumes after
 * its cutover was committed runs this again, and without a stable id every
 * Document would get a second job, two workers could claim both, and the same
 * fact would be inserted twice. The next crawl has a new generation id, so it
 * enqueues afresh. The path is hashed because it is free text.
 */
export function extractMemoriesJobId(input: {
  sourceId: string;
  generationId: string;
  documentPath: string;
}): string {
  const path = createHash("sha256").update(input.documentPath).digest("hex");
  return `memx_${input.sourceId}_${input.generationId}_${path.slice(0, 24)}`;
}

/**
 * One extraction job per Document of a Source's committed generation (#930).
 *
 * Called right after the cutover, swallowing its own failures: memories are
 * derived, and an ingest
 * that succeeded must not be reported as failed because a queue write did not.
 * Pages through the whole Source: a site with ten thousand pages gets ten
 * thousand jobs, not the first page of them.
 */
export async function enqueueDocumentMemoryExtractions(
  deps: JobDeps,
  input: {
    organizationId: string;
    collectionId: string;
    sourceId: string;
    generationId: string;
  }
): Promise<void> {
  try {
    for (let page = 1; ; page += 1) {
      const documents = await deps.db.listSourceDocuments(input.sourceId, {
        page,
        pageSize: EXTRACT_MEMORIES_ENQUEUE_PAGE,
        ascending: true,
      });
      for (const document of documents.items) {
        await deps.db.createBackgroundJob({
          id: extractMemoriesJobId({
            sourceId: input.sourceId,
            generationId: input.generationId,
            documentPath: document.path,
          }),
          organizationId: input.organizationId,
          kind: EXTRACT_MEMORIES_KIND,
          sourceId: input.sourceId,
          payload: extractMemoriesPayload(input, document.path),
        });
      }
      if (documents.items.length < EXTRACT_MEMORIES_ENQUEUE_PAGE) break;
    }
    drainMemoryExtractionsAfterResponse(deps);
  } catch (error) {
    // Cron is the backstop; the next commit enqueues again.
    reportError("job.memory_extraction.enqueue", error, {
      organizationId: input.organizationId,
      sourceId: input.sourceId,
    });
  }
}

/** Every Document of the Source, paged; a Source is not its first page. */
async function listAllSourceDocuments(
  db: Db,
  sourceId: string
): Promise<Array<{ id: string; path: string }>> {
  const all: Array<{ id: string; path: string }> = [];
  for (let page = 1; ; page += 1) {
    const { items } = await db.listSourceDocuments(sourceId, {
      page,
      pageSize: EXTRACT_MEMORIES_ENQUEUE_PAGE,
      ascending: true,
    });
    all.push(...items);
    if (items.length < EXTRACT_MEMORIES_ENQUEUE_PAGE) return all;
  }
}

/**
 * The by-hand backfill (#933): queue extraction for the Documents of one Source
 * that need it, and only those.
 *
 * Nothing backfills automatically across tenants, because one model call per
 * existing Document for every Organization at once is a bill nobody asked for.
 * This is the lever an Editor pulls instead, and it is **idempotent while the
 * work is pending**: a Document with a job already queued is skipped, so a
 * second press queues nothing rather than doubling the spend.
 *
 * Returns how many it queued, which is what the button reports back.
 */
export async function enqueueStaleDocumentMemoryExtractions(
  deps: JobDeps,
  input: { organizationId: string; collectionId: string; sourceId: string }
): Promise<number> {
  const { hashDocumentBody } = await import("./extract-document-memories");
  const [documents, records, queued] = await Promise.all([
    listAllSourceDocuments(deps.db, input.sourceId),
    deps.db.listMemoryExtractions(input.sourceId),
    deps.db.listBackgroundJobsForSource(input.sourceId, EXTRACT_MEMORIES_KIND),
  ]);
  const byPath = new Map(records.map((record) => [record.documentPath, record]));
  const pending = new Set(
    queued
      .filter((job) => job.status === "queued" || job.status === "running")
      .map((job) => (job.payload as { documentPath?: string }).documentPath)
  );

  let count = 0;
  for (const listed of documents) {
    if (pending.has(listed.path)) continue;
    const record = byPath.get(listed.path);
    if (record?.status === "done") {
      // The hash gate again, read here so the button does not queue work the
      // job itself would decline: an unchanged page costs nothing twice. One
      // row read per extracted page, to save one model call per page; the
      // list read above carries no bodies on purpose.
      const document = await deps.db.getConcept(listed.id);
      if (document && record.bodyHash === hashDocumentBody(document.body)) continue;
    }
    await deps.db.createBackgroundJob({
      organizationId: input.organizationId,
      kind: EXTRACT_MEMORIES_KIND,
      sourceId: input.sourceId,
      payload: extractMemoriesPayload(input, listed.path),
    });
    count += 1;
  }
  if (count > 0) drainMemoryExtractionsAfterResponse(deps);
  return count;
}

/** How long one after-response drain may keep extracting before it yields. */
export const MEMORY_DRAIN_BUDGET_MS = 45_000;
const MEMORY_DRAIN_BATCH = 5;

/**
 * Extracts queued document memories once the response is sent: on the host's
 * system Db (the claim functions are service-role only, see `getSystemDb`),
 * and batch after batch until the queue is empty or the time budget is spent,
 * so a 40-page crawl is not 5 pages now and 35 at the nightly cron. Whatever
 * is left when the budget runs out is still on the ledger for the next drain.
 */
function drainMemoryExtractionsAfterResponse(deps: JobDeps): void {
  getRuntimeHost().scheduleAfterResponse(() => drainMemoryExtractions(deps));
}

/** The drain itself, exported for tests. */
export async function drainMemoryExtractions(
  deps: JobDeps,
  options: { budgetMs?: number } = {}
): Promise<number> {
  const deadline = Date.now() + (options.budgetMs ?? MEMORY_DRAIN_BUDGET_MS);
  const db = getRuntimeHost().getSystemDb() ?? deps.db;
  let claimed = 0;
  while (Date.now() < deadline) {
    const batch = await runDueJobs(
      { ...deps, db },
      { kinds: [EXTRACT_MEMORIES_KIND], limit: MEMORY_DRAIN_BATCH }
    );
    claimed += batch.claimed;
    if (batch.claimed < MEMORY_DRAIN_BATCH) break;
  }
  return claimed;
}

// ---------------------------------------------------------------------------
// The registry + the generic lifecycle.
// ---------------------------------------------------------------------------

const JOB_HANDLERS: Record<BackgroundJobKind, JobHandler> = {
  replay_improvement: improvementReplayHandler,
  ingest_source: ingestSourceHandler,
  reindex_source: reindexSourceHandler,
  draft_improvement_proposal: draftProposalHandler,
  draft_goal_proposal: goalProposalHandler,
  promote_memories: promoteMemoriesHandler,
  distill_agent_memory: distillAgentMemoryHandler,
  summarize_conversation: summarizeConversationHandler,
  sync_application_import: applicationSyncHandler,
  // Human review (#841): delivery, then continuation or halt.
  deliver_review_request: deliverReviewRequestHandler,
  resume_reviewed_conversation: resumeReviewedConversationHandler,
  // The callback gate (#842): continuation or halt. No delivery twin, the
  // subscribe call runs inline in the action.
  resume_webhook_conversation: resumeWebhookConversationHandler,
  resume_flow_wait: resumeFlowWaitHandler,
  run_event_flow: eventFlowHandler,
  // Slack mention replies (#857): queued by the signed event route, drained by
  // its after-response hook and the run-slack cron tick.
  answer_slack_mention: answerSlackMentionHandler,
  deliver_outbound_webhook: outboundWebhookHandler,
  score_assistant_answer: answerModerationHandler,
  notify_export_ready: exportReadyMailHandler,
  deliver_member_mail: memberMailHandler,
  // Knowledge memories, one job per Document of a committed generation (#930).
  extract_document_memories: extractMemoriesHandler,
};

async function runClaimedJob(
  record: BackgroundJob,
  deps: JobDeps,
  now: Date
): Promise<JobOutcome> {
  // Every job runs under a `job` clock, so a turn's `overlap` counts the jobs
  // burning the same process's CPU beside it (#1112).
  return withTurnClock(new TurnClock(undefined, "job"), () => observe({
    name: "job",
    context: {
      surface: "background", organizationId: record.organizationId,
      jobId: record.id, jobKind: record.kind, sourceId: record.sourceId ?? undefined,
      attempt: record.attempts,
    },
    outcome: (status) => ({ status }),
  }, async () => {
    const handler = JOB_HANDLERS[record.kind];
    if (!record.leaseToken) throw new Error("Claimed job has no lease token");
    try {
      await handler.perform(record, deps);
      const settled = handler.settleSuccess
        ? await handler.settleSuccess(record, deps, now)
        : await deps.db.settleBackgroundJob({
            id: record.id,
            leaseToken: record.leaseToken,
            now: now.toISOString(),
            outcome: { status: "succeeded" },
          });
      if (!settled) return "superseded";
      return "succeeded";
    } catch (error) {
      const message = thrownMessage(error, "Job failed");
      const refused = error instanceof SpendRefusedError;
      if (refused && now.getTime() - Date.parse(record.createdAt) < MAX_POSTPONED_MS) {
        // Not a failure: the work never started, so the attempt is given back.
        const settled = await deps.db.settleBackgroundJob({
          id: record.id,
          leaseToken: record.leaseToken,
          now: now.toISOString(),
          outcome: { status: "postponed", error: message, nextRunAt: nextUtcDay(now).toISOString() },
        });
        return settled ? "retried" : "superseded";
      }
      reportError("job.perform", error);
      const retryable =
        !refused &&
        (typeof error !== "object" ||
          error === null ||
          !("retryable" in error) ||
          error.retryable !== false);
      const scheduledRetry = handler.retryAt?.(record, now);
      if (!retryable || record.attempts >= record.maxAttempts || scheduledRetry === null) {
        // Cleanup must complete before the durable terminal transition. If the
        // hook fails, the running lease eventually becomes eligible for the
        // retryable terminal-cleanup claim path.
        await handler.onTerminalFailure?.(record, deps, message);
        const settled = await deps.db.settleBackgroundJob({
          id: record.id,
          leaseToken: record.leaseToken,
          now: now.toISOString(),
          outcome: { status: "failed", error: message },
        });
        if (!settled) return "superseded";
        return "failed";
      }

      const requestedRetryMs =
        typeof error === "object" &&
        error !== null &&
        "retryAfterMs" in error &&
        typeof error.retryAfterMs === "number"
          ? error.retryAfterMs
          : 0;
      const retryAt = scheduledRetry ?? new Date(
        now.getTime() +
          Math.max(RETRY_BACKOFF_MS * record.attempts, requestedRetryMs)
      );
      const settled = await deps.db.settleBackgroundJob({
        id: record.id,
        leaseToken: record.leaseToken,
        now: now.toISOString(),
        outcome: {
          status: "queued",
          error: message,
          nextRunAt: retryAt.toISOString(),
        },
      });
      return settled ? "retried" : "superseded";
    }
  }));
}

/**
 * Drains a bounded batch of due jobs per kind: atomically claims (leasing
 * against worker death via staleBefore) and runs each claimed job through its
 * registered handler. The one entry point every cron/accelerator tick uses.
 */
export async function runDueJobs(
  deps: JobDeps,
  options: {
    kinds?: BackgroundJobKind[];
    now?: Date;
    limit?: number;
    workerId?: string;
    staleAfterMs?: number;
  } = {}
): Promise<RunDueJobsResult> {
  const now = options.now ?? new Date();
  const staleAfterMs = options.staleAfterMs ?? 15 * 60_000;
  const kinds =
    options.kinds ?? (Object.keys(JOB_HANDLERS) as BackgroundJobKind[]);

  const result: RunDueJobsResult = {
    claimed: 0,
    succeeded: 0,
    failed: 0,
    retried: 0,
    superseded: 0,
  };
  for (const kind of kinds) {
    const limit = options.limit ?? 5;
    const workerId = options.workerId ?? `${kind}-${crypto.randomUUID()}`;
    const staleBefore = new Date(now.getTime() - staleAfterMs).toISOString();
    const terminal = await deps.db.claimTerminalBackgroundJobs({
      kind,
      workerId,
      now: now.toISOString(),
      staleBefore,
      limit,
    });
    for (const record of terminal) {
      const outcome = await withTurnClock(new TurnClock(undefined, "job"), () => observe<JobOutcome>({
        name: "job.terminal_cleanup",
        context: {
          surface: "background", organizationId: record.organizationId,
          jobId: record.id, jobKind: record.kind, sourceId: record.sourceId ?? undefined,
          attempt: record.attempts,
        },
        outcome: (status) => ({ status }),
      }, async () => {
        if (!record.leaseToken) throw new Error("Terminal cleanup job has no lease token");
        const message = record.error || "Worker lease expired after final attempt";
        try {
          await JOB_HANDLERS[kind].onTerminalFailure?.(record, deps, message);
          const settled = await deps.db.settleBackgroundJob({
            id: record.id,
            leaseToken: record.leaseToken,
            now: now.toISOString(),
            outcome: { status: "failed", error: message },
          });
          return settled ? "failed" : "superseded";
        } catch (error) {
          // Keep the row running under this lease. A later drain reclaims it
          // after staleAfterMs and retries cleanup before terminal settlement.
          reportError("job.terminal_cleanup", error);
          return "retried";
        }
      }));
      result[outcome] += 1;
    }
    const remaining = Math.max(limit - terminal.length, 0);
    if (remaining === 0) continue;
    const claimed = await deps.db.claimBackgroundJobs({
      kind,
      workerId,
      now: now.toISOString(),
      staleBefore,
      limit: remaining,
    });
    for (const record of claimed) {
      result.claimed += 1;
      const outcome = await runClaimedJob(record, deps, now);
      result[outcome] += 1;
    }
  }
  return result;
}

/**
 * Durable adapter: creates the ledger row first, then asks the host to run the
 * drain after the response only as an accelerator. If the instance dies before
 * that work runs, or the host registered no scheduler at all, cron can still
 * claim the queued job later.
 */
export async function enqueueIngestJob(
  job: IngestJob,
  deps: JobDeps
): Promise<void> {
  await deps.db.stageSourceIngestJob(job);
  getRuntimeHost().scheduleAfterResponse(() =>
    runDueJobs(deps, { kinds: ["ingest_source"], limit: 1 })
  );
}

/** What {@link enqueueVerbatimReingests} did with each Source it looked at. */
export interface VerbatimReingestReport {
  /**
   * Pass as `after` on the next call; null once the listing is exhausted.
   * Skipped Sources stay enriched, so without the cursor they would fill the
   * same page on every call.
   */
  next: string | null;
  enqueued: string[];
  skipped: Array<{
    sourceId: string;
    reason: "missing" | "processing" | "no_source_text" | "unlinked";
  }>;
}

/**
 * The one-off step that retires model-rewritten Concepts (ADR-0025).
 *
 * Ingestion used to store a file or text Source twice: the model's rewrite and
 * a "Source Text" companion holding the extracted text unedited. This rebuilds
 * each such Source from its own companions, through the ordinary ingest job,
 * so the swap is the same atomic generation replacement a re-upload gets: the
 * old Concepts answer until the new set commits.
 *
 * No model runs and no original file is needed, because the companions already
 * are the text. A Source without companions (ingested before they existed) is
 * reported, not guessed at: its owner re-processes or re-uploads it.
 *
 * Bounded and idempotent: each call walks one page in source id order and
 * returns the cursor for the next, so running it until `next` is null walks
 * the whole platform even when a page holds only skipped Sources.
 */
export async function enqueueVerbatimReingests(
  deps: JobDeps,
  options: { limit?: number; after?: string } = {}
): Promise<VerbatimReingestReport> {
  const limit = options.limit ?? 25;
  const listed = await deps.db.listEnrichedSources(limit, options.after);
  const report: VerbatimReingestReport = {
    next: listed.length > 0 && listed.length >= limit ? listed[listed.length - 1].sourceId : null,
    enqueued: [],
    skipped: [],
  };
  for (const { sourceId, collectionId } of listed) {
    const source = await deps.db.getSource(sourceId);
    if (!source) {
      report.skipped.push({ sourceId, reason: "missing" });
      continue;
    }
    if (source.status === "processing") {
      report.skipped.push({ sourceId, reason: "processing" });
      continue;
    }
    const companions = (await deps.db.listConcepts(collectionId))
      .filter((c) => c.sourceId === sourceId && c.frontmatter.type === "Source Text")
      // `…-part-2` before `…-part-10`.
      .sort((a, b) => a.path.localeCompare(b.path, undefined, { numeric: true }));
    if (companions.length === 0) {
      report.skipped.push({ sourceId, reason: "no_source_text" });
      continue;
    }
    const [link] = await deps.db.listSourceAssistantLinks(sourceId);
    if (!link) {
      report.skipped.push({ sourceId, reason: "unlinked" });
      continue;
    }
    await deps.db.updateSource(sourceId, { status: "processing", error: "" });
    await enqueueIngestJob(
      {
        kind: "ingest_source",
        assistantId: link.assistantId,
        collectionId,
        sourceId,
        rawText: companions.map((c) => c.body).join("\n\n"),
      },
      deps
    );
    report.enqueued.push(sourceId);
  }
  return report;
}

/**
 * Enqueues a Suggested Fix drafting job for an Improvement raised from a flagged
 * message. Durable row first, host after-response accelerator, cron backstop. Best-effort
 * drafting means a failed job just leaves the Improvement without a proposal.
 */
export async function enqueueDraftProposalJob(
  job: { improvementId: string; messageId: string },
  deps: JobDeps
): Promise<void> {
  const message = await deps.db.getMessage(job.messageId);
  const conversation = message
    ? await deps.db.getConversation(message.conversationId)
    : null;
  const owner = conversation?.assistantId
    ? await deps.db.getAssistant(conversation.assistantId)
    : conversation?.teammateId
      ? await deps.db.table("teammates").get(conversation.teammateId)
      : null;
  if (!owner) throw new Error("Draft proposal organization not found");
  await deps.db.createBackgroundJob({
    organizationId: owner.organizationId,
    kind: DRAFT_PROPOSAL_KIND,
    payload: { kind: DRAFT_PROPOSAL_KIND, ...job },
  });
  getRuntimeHost().scheduleAfterResponse(() =>
    runDueJobs(deps, { kinds: [DRAFT_PROPOSAL_KIND], limit: 1 })
  );
}

/**
 * Enqueues a memory-promotion job for a Conversation, due once the quiet
 * window elapses (#664). Every SSO turn enqueues one; the handler defers to
 * the freshest job when later messages exist, so re-enqueueing is cheap and
 * only the conversation's final turn extracts. Durable row first; the
 * `after()` accelerator also drains any older job whose window has elapsed.
 */
export async function enqueueMemoryPromotionJob(
  job: { conversationId: string; organizationId: string },
  deps: JobDeps
): Promise<void> {
  await deps.db.createBackgroundJob({
    organizationId: job.organizationId,
    kind: PROMOTE_MEMORIES_KIND,
    payload: { kind: PROMOTE_MEMORIES_KIND, ...job },
    nextRunAt: new Date(Date.now() + MEMORY_QUIET_MS).toISOString(),
  });
  getRuntimeHost().scheduleAfterResponse(() =>
    runDueJobs(deps, { kinds: [PROMOTE_MEMORIES_KIND], limit: 5 })
  );
}

/** Enqueues one manual or scheduled Application Import sync. */
export async function enqueueApplicationSyncJob(
  job: { importId: string; organizationId: string },
  deps: JobDeps
): Promise<boolean> {
  const nextRunAt = new Date().toISOString();
  const enqueued = await deps.db.createApplicationSyncJobIfAbsent({
    ...job,
    nextRunAt,
    maxConcurrent: applicationSyncConcurrencyLimit(),
  });
  if (!enqueued) {
    const applicationImport = await deps.db.getApplicationImport(job.importId);
    if (applicationImport?.enabled) {
      await deps.db.updateApplicationImport(job.importId, {
        status: "syncing",
        nextSyncAt: nextRunAt,
      });
    }
  }
  getRuntimeHost().scheduleAfterResponse(() =>
    runDueJobs(deps, { kinds: [APPLICATION_SYNC_KIND], limit: 3 })
  );
  return enqueued;
}

/** Enqueues every daily Application Import whose next run is due. */
export async function enqueueDueApplicationSyncs(
  deps: JobDeps,
  now: Date = new Date()
): Promise<{ enqueued: number }> {
  const due = await deps.db.listDueApplicationImports(now.toISOString(), 50);
  let enqueued = 0;
  for (const applicationImport of due) {
    if (await deps.db.createApplicationSyncJobIfAbsent({
      importId: applicationImport.id,
      organizationId: applicationImport.organizationId,
      nextRunAt: now.toISOString(),
      maxConcurrent: applicationSyncConcurrencyLimit(),
    })) {
      enqueued += 1;
    }
  }
  return { enqueued };
}

/** Durable row first; scoring itself only runs after the response or on cron. */
export async function enqueueAnswerModerationJob(organizationId: string, messageId: string, guardrails: ReturnType<typeof import("./answer-moderation").answerModerationRules>, deps: JobDeps) {
  await deps.db.createBackgroundJob({ id: `answer-moderation:${messageId}`, organizationId, kind: "score_assistant_answer", payload: { messageId, guardrails } });
  getRuntimeHost().scheduleAfterResponse(() => runDueJobs(deps, { kinds: ["score_assistant_answer"], limit: 1 }));
}

/** The insert already queued the durable job atomically; this only accelerates it. */
export function scheduleImprovementReplay(db: Db): void {
  getRuntimeHost().scheduleAfterResponse(() => runDueJobs({ db }, { kinds: ["replay_improvement"], limit: 1 }));
}
