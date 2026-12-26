import { beforeEach, describe, expect, it, vi } from "vitest";
import type { DueRecrawlClaim } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";

const mocks = vi.hoisted(() => ({
  restartWebsiteCrawl: vi.fn(),
  finalizeWebsiteCrawl: vi.fn(),
  runDueGoalEvals: vi.fn(),
  runDueAnswerVerifications: vi.fn(),
  runTrustMaterialization: vi.fn(),
  runCompostPass: vi.fn(),
  drainTurnEffects: vi.fn(),
}));

vi.mock("./ingest", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./ingest")>();
  return {
    ...actual,
    restartWebsiteCrawl: mocks.restartWebsiteCrawl,
    finalizeWebsiteCrawl: mocks.finalizeWebsiteCrawl,
  };
});
vi.mock("./goal-runner", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./goal-runner")>()),
  runDueGoalEvals: mocks.runDueGoalEvals,
}));
vi.mock("./verifier", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./verifier")>()),
  runDueAnswerVerifications: mocks.runDueAnswerVerifications,
}));
vi.mock("./trust", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./trust")>()),
  runTrustMaterialization: mocks.runTrustMaterialization,
}));
vi.mock("./compost", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./compost")>()),
  runCompostPass: mocks.runCompostPass,
}));
vi.mock("./effects", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./effects")>()),
  drainTurnEffects: mocks.drainTurnEffects,
}));

import {
  CRAWL_FINALIZE_BATCH_SIZE,
  GOAL_EVAL_BATCH_SIZE,
  RECRAWL_SWEEP_BATCH_SIZE,
  drainRetentionBatches,
  RETENTION_SWEEP_BATCH,
  finalizeDueCrawls,
  runDueAgenticOps,
  sweepDueRecrawls,
  sweepDeletedTaskComments,
  sweepExpiredMemberNotifications,
  sweepExpiredObjectAccess,
  sweepExpiredTraces,
  sweepExpiredTrash,
  sweepExpiredTranscripts,
  sweepDataRetention,
  MEMBER_NOTIFICATION_RETENTION_DAYS,
  DELETED_COMMENT_GRACE_DAYS,
  OBJECT_ACCESS_RETENTION_DAYS,
} from "./scheduled";

/**
 * The policy of one scheduled tick: how much it claims, that a single failure
 * never takes the batch down, and what it reports. These assertions used to run
 * through apps/web's cron route handlers; they live here because the behavior
 * does, and a tick no longer needs a Request to be exercised.
 *
 * The crawl pipeline itself is faked: this is the orchestration's rules, not
 * the provider seam. `recrawl.scheduled.test.ts` drives the real lifecycle.
 */

const NO_JOBS = {
  claimed: 0,
  succeeded: 0,
  failed: 0,
  retried: 0,
  superseded: 0,
};
const NO_EFFECTS = {
  claimed: 0,
  succeeded: 0,
  failed: 0,
  superseded: 0,
};

/** A Db stub with the claim methods a tick touches; everything else is absent. */
function stubDb(overrides: Partial<Db>): Db {
  return {
    deleteExpiredMemories: vi.fn().mockResolvedValue(0),
    deleteExpiredWorkActivity: vi.fn().mockResolvedValue(0),
    deleteExpiredContacts: vi.fn().mockResolvedValue(0),
    claimDueRecrawlSources: vi.fn().mockResolvedValue([]),
    claimProcessingCrawlSources: vi.fn().mockResolvedValue([]),
    claimBackgroundJobs: vi.fn().mockResolvedValue([]),
    claimTerminalBackgroundJobs: vi.fn().mockResolvedValue([]),
    raiseResponseTargetNotices: vi.fn().mockResolvedValue(0),
    getWorkQueueHealth: vi.fn().mockResolvedValue({
      backgroundJobs: {},
      turnEffects: { due: 0, oldestDueAt: null },
    }),
    sweepRuntimeLedgers: vi.fn().mockResolvedValue({
      backgroundJobs: 0,
      conversationTurns: 0,
      turnEffects: 0,
      apiIdempotencyKeys: 0,
      sourceGenerations: 0,
    }),
    listDueApplicationImports: vi.fn().mockResolvedValue([]),
    // Routines are the tick's fifth drain (#772); nothing due by default.
    listDueRoutineCandidates: vi.fn().mockResolvedValue([]),
    // The retention audit (#801, CYB-12); asserted where a sweep runs.
    recordRetentionSweep: vi.fn().mockResolvedValue(undefined),
    ...overrides,
  } as unknown as Db;
}

const dueSource = (n: number) => ({
  sourceId: `source-${n}`,
  collectionId: `collection-${n}`,
  assistantId: `assistant-${n}`,
});

beforeEach(() => {
  mocks.restartWebsiteCrawl.mockReset();
  mocks.finalizeWebsiteCrawl.mockReset();
  mocks.drainTurnEffects.mockReset();
  mocks.drainTurnEffects.mockResolvedValue({
    claimed: 0,
    succeeded: 0,
    failed: 0,
    superseded: 0,
  });
  // The start op reports whether a run actually began (#510).
  mocks.restartWebsiteCrawl.mockResolvedValue({ started: true });
  mocks.finalizeWebsiteCrawl.mockResolvedValue("processing");
});

describe("sweepDueRecrawls", () => {
  it("claims a bounded batch and starts each due Source through the manual pipeline", async () => {
    const batch = Array.from({ length: RECRAWL_SWEEP_BATCH_SIZE }, (_, i) => dueSource(i));
    const claim = vi.fn().mockResolvedValue(batch);
    const db = stubDb({ claimDueRecrawlSources: claim });

    const report = await sweepDueRecrawls({ db });

    expect(claim).toHaveBeenCalledWith(
      expect.objectContaining({ limit: RECRAWL_SWEEP_BATCH_SIZE })
    );
    expect(mocks.restartWebsiteCrawl).toHaveBeenCalledTimes(RECRAWL_SWEEP_BATCH_SIZE);
    expect(mocks.restartWebsiteCrawl).toHaveBeenCalledWith(
      expect.objectContaining({ sourceId: "source-0" })
    );
    expect(report).toMatchObject({
      recrawls: { swept: RECRAWL_SWEEP_BATCH_SIZE, launched: RECRAWL_SWEEP_BATCH_SIZE },
    });
  });

  it("does not double-crawl when the sweep runs twice in a window", async () => {
    // The claim flips a due Source to `processing`, so the same Source is not
    // returned again within the window, mirror that state transition here.
    const due = [dueSource(1)];
    const claimed = new Set<string>();
    const db = stubDb({
      claimDueRecrawlSources: vi.fn(async ({ limit }: DueRecrawlClaim) =>
        due
          .filter((row) => !claimed.has(row.sourceId))
          .slice(0, limit)
          .map((row) => {
            claimed.add(row.sourceId);
            return row;
          })
      ),
    });

    await sweepDueRecrawls({ db });
    const second = await sweepDueRecrawls({ db });

    expect(mocks.restartWebsiteCrawl).toHaveBeenCalledTimes(1);
    expect(second.recrawls.swept).toBe(0);
  });

  it("reports a re-crawl refused for budget as skipped, not as launched", async () => {
    // A crawl the scraping allowance refused (#510) is neither a run nor a
    // failure; a sweep that counted it as launched would claim work it never did.
    const db = stubDb({
      claimDueRecrawlSources: vi.fn().mockResolvedValue([
        { sourceId: "ok", collectionId: "c", assistantId: "a" },
        { sourceId: "capped", collectionId: "c", assistantId: "a" },
      ]),
    });
    mocks.restartWebsiteCrawl.mockImplementation(
      async ({ sourceId }: { sourceId: string }) =>
        sourceId === "capped"
          ? {
              started: false,
              outcome: "refused",
              reason: "Crawling is paused until the allowance resets.",
            }
          : { started: true }
    );

    const report = await sweepDueRecrawls({ db });

    expect(report).toMatchObject({
      recrawls: {
        swept: 2,
        launched: 1,
        results: expect.arrayContaining([
          expect.objectContaining({
            sourceId: "capped",
            status: "skipped",
            message: expect.stringMatching(/paused/i),
          }),
        ]),
      },
    });
  });

  it("reports a failed start without aborting the rest of the batch", async () => {
    const db = stubDb({
      claimDueRecrawlSources: vi.fn().mockResolvedValue([
        { sourceId: "ok", collectionId: "c", assistantId: "a" },
        { sourceId: "boom", collectionId: "c", assistantId: "a" },
      ]),
    });
    mocks.restartWebsiteCrawl.mockImplementation(
      async ({ sourceId }: { sourceId: string }) => {
        if (sourceId === "boom") throw new Error("Not found");
        return { started: true };
      }
    );

    const report = await sweepDueRecrawls({ db });

    expect(report).toMatchObject({
      recrawls: {
        swept: 2,
        launched: 1,
        results: expect.arrayContaining([
          expect.objectContaining({
            sourceId: "boom",
            status: "error",
            message: "Not found",
          }),
        ]),
      },
    });
  });

  it("honours an explicit batch limit", async () => {
    const claim = vi.fn().mockResolvedValue([]);
    await sweepDueRecrawls({ db: stubDb({ claimDueRecrawlSources: claim }) }, { limit: 2 });
    expect(claim).toHaveBeenCalledWith(expect.objectContaining({ limit: 2 }));
  });
});

describe("finalizeDueCrawls", () => {
  it("raises response target notices for every Organization, and never fails on them", async () => {
    const now = new Date("2026-07-09T10:00:00.000Z");
    const raise = vi.fn().mockResolvedValue(3);
    expect((await finalizeDueCrawls({ db: stubDb({ raiseResponseTargetNotices: raise }) }, { now })).responseTargetNotices).toEqual({ raised: 3 });
    expect(raise).toHaveBeenCalledWith(null, now.toISOString());
    raise.mockRejectedValue(new Error("down"));
    expect((await finalizeDueCrawls({ db: stubDb({ raiseResponseTargetNotices: raise }) }, { now })).responseTargetNotices).toEqual({ raised: 0 });
  });

  it("keeps draining bounded queue windows until a pass is empty", async () => {
    mocks.drainTurnEffects
      .mockResolvedValueOnce({
        claimed: 50,
        succeeded: 50,
        failed: 0,
        superseded: 0,
      })
      .mockResolvedValueOnce(NO_EFFECTS);

    const report = await finalizeDueCrawls({ db: stubDb({}) });

    expect(mocks.drainTurnEffects).toHaveBeenCalledTimes(2);
    expect(report.effects).toEqual({
      claimed: 50,
      succeeded: 50,
      failed: 0,
      superseded: 0,
    });
  });

  // Each of these once relied on its after-response run alone; 68 document
  // extractions sat queued for weeks because no tick claimed their kind.
  it.each(["extract_document_memories", "draft_goal_proposal", "score_assistant_answer"])(
    "claims %s jobs their after-response run left behind",
    async (kind) => {
      const claimBackgroundJobs = vi.fn().mockResolvedValue([]);

      await finalizeDueCrawls({ db: stubDb({ claimBackgroundJobs }) });

      expect(claimBackgroundJobs).toHaveBeenCalledWith(expect.objectContaining({ kind }));
    }
  );

  it("leaves document extractions for the next tick once this one has run too long", async () => {
    const claimBackgroundJobs = vi.fn().mockResolvedValue([]);
    const clock = vi.spyOn(Date, "now").mockReturnValue(1_000_000);
    const claimProcessingCrawlSources = vi.fn(async () => {
      clock.mockReturnValue(1_000_000 + 200_000);
      return [];
    });

    const report = await finalizeDueCrawls({
      db: stubDb({ claimBackgroundJobs, claimProcessingCrawlSources }),
    });
    clock.mockRestore();

    expect(claimBackgroundJobs).not.toHaveBeenCalledWith(
      expect.objectContaining({ kind: "extract_document_memories" })
    );
    expect(report.memoryExtractions).toEqual({ claimed: 0 });
  });

  it("runs bounded runtime-ledger retention on every durable queue tick", async () => {
    const sweepRuntimeLedgers = vi.fn().mockResolvedValue({
      backgroundJobs: 3,
      conversationTurns: 4,
      turnEffects: 5,
      apiIdempotencyKeys: 6,
      sourceGenerations: 7,
    });
    const now = new Date("2026-08-29T12:00:00.000Z");

    const report = await finalizeDueCrawls(
      { db: stubDb({ sweepRuntimeLedgers }) },
      { now }
    );

    expect(sweepRuntimeLedgers).toHaveBeenCalledWith(now.toISOString(), 500);
    expect(report.ledgerSweep).toEqual({
      backgroundJobs: 3,
      conversationTurns: 4,
      turnEffects: 5,
      apiIdempotencyKeys: 6,
      sourceGenerations: 7,
    });
  });

  it("raises an operational error when durable work exceeds the queue-age SLO", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const now = new Date("2026-08-29T12:00:00.000Z");

    await finalizeDueCrawls(
      {
        db: stubDb({
          getWorkQueueHealth: vi.fn().mockResolvedValue({
            backgroundJobs: {
              ingest: { due: 7, oldestDueAt: "2026-08-29T11:30:00.000Z" },
            },
            turnEffects: { due: 0, oldestDueAt: null },
          }),
        }),
      },
      { now }
    );

    expect(error.mock.calls.map(([record]) => JSON.parse(record))).toContainEqual(expect.objectContaining({
      event: "jobs.queue_overdue", level: "error", queue: "background:ingest", count: 7, ageSeconds: 1800,
    }));
    error.mockRestore();
  });

  it("reports terminally failed jobs, which the queue-age check never sees", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => undefined);
    await finalizeDueCrawls(
      {
        db: stubDb({
          getWorkQueueHealth: vi.fn().mockResolvedValue({
            backgroundJobs: {
              draft_improvement_proposal: { due: 0, failed: 2, oldestDueAt: null },
              ingest_source: { due: 0, failed: 0, oldestDueAt: null },
            },
            turnEffects: { due: 0, failed: 1, oldestDueAt: null },
          }),
        }),
      },
      { now: new Date("2026-08-29T12:00:00.000Z") }
    );
    expect(error.mock.calls.map(([record]) => JSON.parse(record))).toEqual(expect.arrayContaining([
      expect.objectContaining({ event: "jobs.terminal_failures", queue: "background:draft_improvement_proposal", count: 2 }),
      expect.objectContaining({ event: "jobs.terminal_failures", queue: "turn-effects", count: 1 }),
    ]));
    error.mockRestore();
  });

  it("finalizes only one bounded batch, leaving later crawls for another tick", async () => {
    const batch = Array.from({ length: CRAWL_FINALIZE_BATCH_SIZE }, (_, i) => dueSource(i));
    const claim = vi.fn().mockResolvedValue(batch);
    const db = stubDb({ claimProcessingCrawlSources: claim });

    const report = await finalizeDueCrawls({ db });

    expect(claim).toHaveBeenCalledWith(
      expect.objectContaining({ limit: CRAWL_FINALIZE_BATCH_SIZE })
    );
    expect(mocks.finalizeWebsiteCrawl).toHaveBeenCalledTimes(CRAWL_FINALIZE_BATCH_SIZE);
    expect(report).toMatchObject({
      effects: NO_EFFECTS,
      jobs: NO_JOBS,
      proposals: NO_JOBS,
      memories: NO_JOBS,
      applicationSyncs: { ...NO_JOBS, enqueued: 0 },
      crawls: { swept: CRAWL_FINALIZE_BATCH_SIZE, settled: 0 },
    });
  });

  it("leases the batch under one worker id and a stale-before window", async () => {
    const claim = vi.fn().mockResolvedValue([]);
    const now = new Date("2026-03-01T12:00:00.000Z");

    await finalizeDueCrawls({ db: stubDb({ claimProcessingCrawlSources: claim }) }, { now });

    const [args] = claim.mock.calls[0]!;
    expect(args.now).toBe(now.toISOString());
    // A stale lease is reclaimable: the window must open strictly before now.
    expect(new Date(args.staleBefore).getTime()).toBeLessThan(now.getTime());
    expect(args.workerId).toMatch(/^cron-finalize-crawls-/);
  });

  it("reports a finalize failure per Source and still settles the others", async () => {
    const db = stubDb({
      claimProcessingCrawlSources: vi.fn().mockResolvedValue([
        { sourceId: "ok", collectionId: "c", assistantId: "a" },
        { sourceId: "boom", collectionId: "c", assistantId: "a" },
      ]),
    });
    mocks.finalizeWebsiteCrawl.mockImplementation(
      async ({ sourceId }: { sourceId: string }) => {
        if (sourceId === "boom") throw new Error("run vanished");
        return "ready";
      }
    );

    const report = await finalizeDueCrawls({ db });

    expect(report.crawls).toMatchObject({
      swept: 2,
      // "ready" and "error" both count as settled; only "processing" does not.
      settled: 2,
      results: expect.arrayContaining([
        expect.objectContaining({ sourceId: "ok", status: "ready" }),
        expect.objectContaining({
          sourceId: "boom",
          status: "error",
          message: "run vanished",
        }),
      ]),
    });
  });
});

describe("sweepExpiredTraces", () => {
  it("computes each org's cutoff from its own window and reports totals", async () => {
    const now = new Date("2026-07-30T12:00:00.000Z");
    const clearExpiredTraces = vi
      .fn()
      .mockResolvedValueOnce(3)
      .mockResolvedValueOnce(0);
    const db = stubDb({
      listTraceRetentionPolicies: async () => [
        { organizationId: "org-30", retentionDays: 30 },
        { organizationId: "org-7", retentionDays: 7 },
      ],
      clearExpiredTraces,
    });

    const report = await sweepExpiredTraces({ db }, { now });

    expect(clearExpiredTraces).toHaveBeenCalledWith(
      "org-30",
      "2026-06-30T12:00:00.000Z",
      RETENTION_SWEEP_BATCH
    );
    expect(clearExpiredTraces).toHaveBeenCalledWith(
      "org-7",
      "2026-07-23T12:00:00.000Z",
      RETENTION_SWEEP_BATCH
    );
    expect(report.traces).toMatchObject({
      organizations: 2,
      cleared: 3,
      results: expect.arrayContaining([
        { organizationId: "org-30", retentionDays: 30, cleared: 3 },
        { organizationId: "org-7", retentionDays: 7, cleared: 0 },
      ]),
    });
  });

  it("one org failing never aborts the rest of the tick", async () => {
    const db = stubDb({
      listTraceRetentionPolicies: async () => [
        { organizationId: "boom", retentionDays: 30 },
        { organizationId: "fine", retentionDays: 30 },
      ],
      clearExpiredTraces: vi
        .fn()
        .mockRejectedValueOnce(new Error("db offline"))
        .mockResolvedValueOnce(2),
    });

    const report = await sweepExpiredTraces({ db });

    expect(report.traces.cleared).toBe(2);
    expect(report.traces.results).toEqual(
      expect.arrayContaining([
        { organizationId: "boom", retentionDays: 30, error: "db offline" },
        { organizationId: "fine", retentionDays: 30, cleared: 2 },
      ])
    );
  });

  it("does nothing when no organization opted into retention", async () => {
    const clearExpiredTraces = vi.fn();
    const db = stubDb({
      listTraceRetentionPolicies: async () => [],
      clearExpiredTraces,
    });
    const report = await sweepExpiredTraces({ db });
    expect(clearExpiredTraces).not.toHaveBeenCalled();
    expect(report.traces).toEqual({ organizations: 0, cleared: 0, results: [] });
  });
});

describe("runDueAgenticOps", () => {
  beforeEach(() => {
    const order: string[] = [];
    mocks.runDueGoalEvals.mockImplementation(async () => {
      order.push("goals");
      return { processed: 2, failed: 1 };
    });
    mocks.runDueAnswerVerifications.mockImplementation(async () => {
      order.push("verification");
      return { graded: 3 };
    });
    mocks.runTrustMaterialization.mockImplementation(async () => {
      order.push("trust");
      return { materialized: 1 };
    });
    mocks.runCompostPass.mockImplementation(async () => {
      order.push("compost");
      return { proposals: 0 };
    });
    (mocks as unknown as { order: string[] }).order = order;
  });

  it("runs goals → verification → trust → compost, in that order", async () => {
    const db = stubDb({});
    const report = await runDueAgenticOps({ db });
    // Trust materializes AFTER verification (tonight's verdicts feed tonight's
    // tiers) and compost digests last, the sequencing is the drain's policy.
    expect((mocks as unknown as { order: string[] }).order).toEqual([
      "goals",
      "verification",
      "trust",
      "compost",
    ]);
    expect(report).toEqual({
      goals: { processed: 2, failed: 1 },
      verification: { graded: 3 },
      trust: { materialized: 1 },
      compost: { proposals: 0 },
    });
  });

  it("bounds the goal batch by default and honors an override", async () => {
    const db = stubDb({});
    await runDueAgenticOps({ db });
    expect(mocks.runDueGoalEvals).toHaveBeenCalledWith(
      { db },
      { limit: GOAL_EVAL_BATCH_SIZE }
    );
    await runDueAgenticOps({ db }, { goalLimit: 3 });
    expect(mocks.runDueGoalEvals).toHaveBeenLastCalledWith(
      { db },
      { limit: 3 }
    );
  });
});

describe("sweepExpiredObjectAccess", () => {
  it("purges at exactly the retention cutoff and reports the count", async () => {
    const purgeExpiredObjectAccessEvents = vi.fn().mockResolvedValue(7);
    const db = stubDb({ purgeExpiredObjectAccessEvents });
    const now = new Date("2026-08-30T12:00:00.000Z");

    const report = await sweepExpiredObjectAccess({ db }, { now });

    const expectedCutoff = new Date(
      now.getTime() - OBJECT_ACCESS_RETENTION_DAYS * 24 * 60 * 60 * 1000
    ).toISOString();
    expect(purgeExpiredObjectAccessEvents).toHaveBeenCalledWith(expectedCutoff);
    expect(report).toEqual({ objectAccess: { purged: 7 } });
  });
});

describe("sweepExpiredTrash", () => {
  it("goes on until a batch is not full, and hands the uploads to the host", async () => {
    const purgeTrash = vi.fn()
      .mockResolvedValueOnce({ removed: 200, objectPaths: ["org/o/knowledge/a.pdf"] })
      .mockResolvedValueOnce({ removed: 3, objectPaths: [] });
    const removeObjects = vi.fn().mockResolvedValue(undefined);
    expect(await sweepExpiredTrash({ db: stubDb({ purgeTrash }) }, removeObjects)).toEqual({ trash: { removed: 203, files: 1 } });
    expect(purgeTrash).toHaveBeenCalledWith(null, 200);
    expect(removeObjects).toHaveBeenCalledExactlyOnceWith(["org/o/knowledge/a.pdf"]);
  });

  it("does not fail the night when Storage does", async () => {
    const purgeTrash = vi.fn().mockResolvedValue({ removed: 1, objectPaths: ["org/o/knowledge/a.pdf"] });
    const removeObjects = vi.fn().mockRejectedValue(new Error("down"));
    expect(await sweepExpiredTrash({ db: stubDb({ purgeTrash }) }, removeObjects)).toEqual({ trash: { removed: 1, files: 0 } });
  });
});

describe("sweepExpiredMemberNotifications", () => {
  it("purges a bounded batch at exactly the 90-day cutoff", async () => {
    const purgeExpiredMemberNotifications = vi.fn().mockResolvedValue(3);
    const db = stubDb({ purgeExpiredMemberNotifications });
    const now = new Date("2026-10-09T02:30:00.000Z");

    const report = await sweepExpiredMemberNotifications({ db }, { now });

    expect(MEMBER_NOTIFICATION_RETENTION_DAYS).toBe(90);
    expect(purgeExpiredMemberNotifications).toHaveBeenCalledWith("2026-07-11T02:30:00.000Z", 5000);
    expect(report).toEqual({ memberNotifications: { purged: 3 } });
  });
});

describe("sweepDeletedTaskComments", () => {
  it("hard-deletes comments and internal notes deleted more than a day ago", async () => {
    const purgeDeletedTaskComments = vi.fn().mockResolvedValue(2);
    const purgeDeletedConversationNotes = vi.fn().mockResolvedValue(1);
    const db = stubDb({ purgeDeletedTaskComments, purgeDeletedConversationNotes });
    const now = new Date("2026-10-09T02:30:00.000Z");

    const report = await sweepDeletedTaskComments({ db }, { now });

    expect(DELETED_COMMENT_GRACE_DAYS).toBe(1);
    expect(purgeDeletedTaskComments).toHaveBeenCalledWith("2026-10-08T02:30:00.000Z", 5000);
    expect(purgeDeletedConversationNotes).toHaveBeenCalledWith("2026-10-08T02:30:00.000Z", 5000);
    expect(report).toEqual({ deletedComments: { purged: 2 }, deletedNotes: { purged: 1 } });
  });
});

describe("sweepExpiredTranscripts", () => {
  it("sweeps Work Activity under the transcript window (#1051)", async () => {
    const now = new Date("2026-08-30T12:00:00.000Z");
    const deleteExpiredWorkActivity = vi.fn().mockResolvedValue(5);
    const db = stubDb({
      listTranscriptRetentionPolicies: async () => [{ organizationId: "org-30", retentionDays: 30 }],
      deleteExpiredConversations: vi.fn().mockResolvedValue(1),
      deleteExpiredWorkActivity,
    });
    const report = await sweepExpiredTranscripts({ db }, { now });
    expect(deleteExpiredWorkActivity).toHaveBeenCalledWith("org-30", "2026-07-31T12:00:00.000Z", RETENTION_SWEEP_BATCH);
    expect(report.transcripts.deleted).toBe(6);
  });

  it("sweeps the Contacts left with no Conversation, after the Conversations", async () => {
    const order: string[] = [];
    const db = stubDb({
      listTranscriptRetentionPolicies: async () => [{ organizationId: "org-30", retentionDays: 30 }],
      deleteExpiredConversations: vi.fn(async () => { order.push("conversations"); return 1; }),
      deleteExpiredContacts: vi.fn(async () => { order.push("contacts"); return 2; }),
    });
    const report = await sweepExpiredTranscripts({ db }, { now: new Date("2026-08-30T12:00:00.000Z") });
    expect(db.deleteExpiredContacts).toHaveBeenCalledWith("org-30", "2026-07-31T12:00:00.000Z", RETENTION_SWEEP_BATCH);
    expect(order).toEqual(["conversations", "contacts"]);
    expect(report.transcripts.deleted).toBe(3);
  });

  it("sweeps the Visitor memories distilled from transcripts under the same window", async () => {
    const now = new Date("2026-08-30T12:00:00.000Z");
    const deleteExpiredMemories = vi.fn().mockResolvedValue(4);
    const db = stubDb({
      listTranscriptRetentionPolicies: async () => [
        { organizationId: "org-30", retentionDays: 30 },
      ],
      deleteExpiredConversations: vi.fn().mockResolvedValue(2),
      deleteExpiredMemories,
    });
    const report = await sweepExpiredTranscripts({ db }, { now });
    expect(deleteExpiredMemories).toHaveBeenCalledWith(
      "org-30",
      "2026-07-31T12:00:00.000Z",
      RETENTION_SWEEP_BATCH
    );
    expect(report.transcripts.deleted).toBe(6);
  });

  it("computes each org's cutoff from its own window and reports totals", async () => {
    const now = new Date("2026-08-30T12:00:00.000Z");
    const deleteExpiredConversations = vi
      .fn()
      .mockResolvedValueOnce(12)
      .mockResolvedValueOnce(0);
    const db = stubDb({
      listTranscriptRetentionPolicies: async () => [
        { organizationId: "org-90", retentionDays: 90 },
        { organizationId: "org-30", retentionDays: 30 },
      ],
      deleteExpiredConversations,
    });

    const report = await sweepExpiredTranscripts({ db }, { now });

    expect(deleteExpiredConversations).toHaveBeenCalledWith(
      "org-90",
      "2026-06-01T12:00:00.000Z",
      RETENTION_SWEEP_BATCH
    );
    expect(deleteExpiredConversations).toHaveBeenCalledWith(
      "org-30",
      "2026-07-31T12:00:00.000Z",
      RETENTION_SWEEP_BATCH
    );
    expect(report.transcripts).toMatchObject({
      organizations: 2,
      deleted: 12,
      results: expect.arrayContaining([
        { organizationId: "org-90", retentionDays: 90, deleted: 12 },
        { organizationId: "org-30", retentionDays: 30, deleted: 0 },
      ]),
    });
  });

  it("one org failing never aborts the rest of the tick", async () => {
    const db = stubDb({
      listTranscriptRetentionPolicies: async () => [
        { organizationId: "boom", retentionDays: 30 },
        { organizationId: "fine", retentionDays: 30 },
      ],
      deleteExpiredConversations: vi
        .fn()
        .mockRejectedValueOnce(new Error("db offline"))
        .mockResolvedValueOnce(4),
    });

    const report = await sweepExpiredTranscripts({ db });

    expect(report.transcripts.deleted).toBe(4);
    expect(report.transcripts.results).toEqual(
      expect.arrayContaining([
        { organizationId: "boom", retentionDays: 30, error: "db offline" },
        { organizationId: "fine", retentionDays: 30, deleted: 4 },
      ])
    );
  });

  it("records one durable audit row per tick, failures included (CYB-12)", async () => {
    const recordRetentionSweep = vi.fn().mockResolvedValue(undefined);
    const now = new Date("2026-08-30T12:00:00.000Z");
    const db = stubDb({
      listTranscriptRetentionPolicies: async () => [
        { organizationId: "org-30", retentionDays: 30 },
        { organizationId: "boom", retentionDays: 7 },
      ],
      deleteExpiredConversations: vi
        .fn()
        .mockResolvedValueOnce(3)
        .mockRejectedValueOnce(new Error("db offline")),
      recordRetentionSweep,
    });

    await sweepExpiredTranscripts({ db }, { now });

    // The cron response is read once and stored nowhere; the audit row is the
    // deletion's evidence, so it carries the same cutoff the delete used.
    expect(recordRetentionSweep).toHaveBeenCalledWith({
      organizationId: "org-30",
      policy: "transcripts",
      retentionDays: 30,
      cutoff: "2026-07-31T12:00:00.000Z",
      deleted: 3,
    });
    expect(recordRetentionSweep).toHaveBeenCalledWith({
      organizationId: "boom",
      policy: "transcripts",
      retentionDays: 7,
      cutoff: "2026-08-23T12:00:00.000Z",
      error: "db offline",
    });
  });

  it("an audit write failing never turns a completed deletion into a failure", async () => {
    const db = stubDb({
      listTranscriptRetentionPolicies: async () => [
        { organizationId: "org-30", retentionDays: 30 },
      ],
      deleteExpiredConversations: vi.fn().mockResolvedValue(5),
      recordRetentionSweep: vi.fn().mockRejectedValue(new Error("ledger down")),
    });

    const report = await sweepExpiredTranscripts({ db });

    expect(report.transcripts.results).toEqual([
      { organizationId: "org-30", retentionDays: 30, deleted: 5 },
    ]);
  });

  it("deletes nothing for an organization that kept the default", async () => {
    // Null is the default and it means keep forever: an existing tenant's
    // history must never start disappearing without an admin opting in.
    const deleteExpiredConversations = vi.fn();
    const db = stubDb({
      listTranscriptRetentionPolicies: async () => [],
      deleteExpiredConversations,
    });
    const report = await sweepExpiredTranscripts({ db });
    expect(deleteExpiredConversations).not.toHaveBeenCalled();
    expect(report.transcripts).toEqual({
      organizations: 0,
      deleted: 0,
      results: [],
    });
  });
});

describe("drainRetentionBatches", () => {
  it("keeps calling while a batch comes back full, and stops on a short one", async () => {
    const answers = [3, 3, 1, 3];
    const calls: number[] = [];
    const total = await drainRetentionBatches(
      async (limit) => {
        calls.push(limit);
        return answers.shift() ?? 0;
      },
      { batch: 3 }
    );
    expect(total).toBe(7);
    expect(calls).toEqual([3, 3, 3]);
  });

  it("stops at the batch cap, leaving the rest for the next tick", async () => {
    let calls = 0;
    const total = await drainRetentionBatches(
      async () => {
        calls += 1;
        return 2;
      },
      { batch: 2, maxBatches: 4 }
    );
    expect(calls).toBe(4);
    expect(total).toBe(8);
  });
});

describe("sweepDataRetention", () => {
  it("runs each window from its own policy list and records the tick", async () => {
    const now = new Date("2026-11-04T02:00:00.000Z");
    const deleteExpiredMessages = vi.fn().mockResolvedValue(3);
    const deleteExpiredImprovements = vi.fn().mockResolvedValue(1);
    const recordRetentionSweep = vi.fn().mockResolvedValue(undefined);
    const db = stubDb({
      listRetentionPolicies: async (kind: "messages" | "improvements") =>
        kind === "messages"
          ? [{ organizationId: "org-msg", retentionDays: 30 }]
          : [{ organizationId: "org-imp", retentionDays: 365 }],
      deleteExpiredMessages,
      deleteExpiredImprovements,
      recordRetentionSweep,
    });

    const report = await sweepDataRetention({ db }, { now });

    expect(deleteExpiredMessages).toHaveBeenCalledWith(
      "org-msg",
      "2026-10-05T02:00:00.000Z",
      RETENTION_SWEEP_BATCH
    );
    expect(deleteExpiredImprovements).toHaveBeenCalledWith(
      "org-imp",
      "2025-11-04T02:00:00.000Z",
      RETENTION_SWEEP_BATCH
    );
    expect(report.messages.deleted).toBe(3);
    expect(report.improvements.deleted).toBe(1);
    expect(recordRetentionSweep).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org-msg", policy: "messages", deleted: 3 })
    );
    expect(recordRetentionSweep).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org-imp", policy: "improvements", deleted: 1 })
    );
  });

  it("records a failed organization and still sweeps the other window", async () => {
    const recordRetentionSweep = vi.fn().mockResolvedValue(undefined);
    const db = stubDb({
      listRetentionPolicies: async (kind: "messages" | "improvements") =>
        kind === "messages"
          ? [{ organizationId: "org-msg", retentionDays: 30 }]
          : [{ organizationId: "org-imp", retentionDays: 30 }],
      deleteExpiredMessages: vi.fn().mockRejectedValue(new Error("db offline")),
      deleteExpiredImprovements: vi.fn().mockResolvedValue(2),
      recordRetentionSweep,
    });
    const report = await sweepDataRetention({ db });
    expect(report.messages.results[0]).toMatchObject({ organizationId: "org-msg", error: "db offline" });
    expect(report.improvements.deleted).toBe(2);
    expect(recordRetentionSweep).toHaveBeenCalledWith(
      expect.objectContaining({ organizationId: "org-msg", policy: "messages", error: "db offline" })
    );
  });
});
