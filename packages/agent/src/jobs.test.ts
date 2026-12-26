import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";
import type { BackgroundJob } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { enqueueIngestJob, runDueJobs } from "./jobs";
import { ingestSource } from "./ingest";
import { activeTurnClock, timedSync } from "./turn-clock";

vi.mock("./ingest", () => ({
  ingestSource: vi.fn(),
}));

afterEach(() => vi.restoreAllMocks());

function fakeDb(overrides: Partial<Db> = {}): Db {
  return {
    getAssistant: vi.fn().mockResolvedValue({ id: "a1", organizationId: "org1" }),
    getSource: vi.fn().mockResolvedValue({ id: "s1", name: "Doc", kind: "text" }),
    listProviderConnections: vi.fn().mockResolvedValue([]),
    updateSource: vi.fn().mockResolvedValue(undefined),
    claimTerminalBackgroundJobs: vi.fn().mockResolvedValue([]),
    claimBackgroundJobs: vi.fn().mockResolvedValue([]),
    settleBackgroundJob: vi.fn().mockResolvedValue(true),
    getSourceIngestPayload: vi.fn().mockResolvedValue({
      version: 1,
      rawText: "hello",
    }),
    ...overrides,
  } as unknown as Db;
}

function job(overrides: Partial<BackgroundJob> = {}): BackgroundJob {
  return {
    id: "job1",
    organizationId: "org1",
    kind: "ingest_source",
    sourceId: "s1",
    status: "running",
    payload: {
      kind: "ingest_source",
      assistantId: "a1",
      collectionId: "c1",
      sourceId: "s1",
      payloadVersion: 1,
    },
    attempts: 1,
    maxAttempts: 3,
    nextRunAt: "2026-07-09T10:00:00.000Z",
    lockedAt: "2026-07-09T10:00:00.000Z",
    lockedBy: "worker1",
    leaseToken: "00000000-0000-4000-8000-000000000001",
    error: "",
    createdAt: "2026-07-09T10:00:00.000Z",
    updatedAt: "2026-07-09T10:00:00.000Z",
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(ingestSource).mockResolvedValue(true);
});

describe("runDueJobs, ingest_source", () => {
  it("records where an ingest job's time went as an ingest_job event (#1112)", async () => {
    vi.mocked(ingestSource).mockImplementation(async (options) => {
      await options.db.getSource("s1");
      timedSync("parse", () => "hello".split(" "));
      activeTurnClock()?.countConcepts(1);
      return true;
    });
    const recordRuntimeEvent = vi.fn().mockResolvedValue(undefined);
    const db = fakeDb({
      claimBackgroundJobs: vi.fn().mockResolvedValueOnce([job()]) as Db["claimBackgroundJobs"],
      recordRuntimeEvent,
    });
    await runDueJobs({ db }, { kinds: ["ingest_source"], workerId: "worker1" });
    expect(recordRuntimeEvent).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org1",
        assistantId: "a1",
        kind: "ingest_job",
        status: "succeeded",
        timings: expect.objectContaining({ concepts: 1, jobsInFlight: 1, overlap: 1 }),
      })
    );
    const timings = recordRuntimeEvent.mock.calls[0]![0].timings;
    expect(timings.dbMs).toBeGreaterThanOrEqual(0);
    expect(timings.waitMs).toBeGreaterThanOrEqual(timings.parseMs);
  });

  it("records a failed ingest job as a failed ingest_job event", async () => {
    vi.mocked(ingestSource).mockResolvedValue(false);
    const recordRuntimeEvent = vi.fn().mockResolvedValue(undefined);
    const db = fakeDb({
      claimBackgroundJobs: vi.fn().mockResolvedValueOnce([job()]) as Db["claimBackgroundJobs"],
      recordRuntimeEvent,
    });
    await runDueJobs({ db }, { kinds: ["ingest_source"], workerId: "worker1" });
    expect(recordRuntimeEvent).toHaveBeenCalledWith(
      expect.objectContaining({ kind: "ingest_job", status: "failed", errorClass: expect.any(String) })
    );
  });

  it("marks a claimed job succeeded and a second run does not ingest it again", async () => {
    const db = fakeDb({
      claimBackgroundJobs: vi
        .fn()
        .mockResolvedValueOnce([job()])
        .mockResolvedValueOnce([]) as Db["claimBackgroundJobs"],
    });

    await expect(
      runDueJobs(
        { db },
        {
          kinds: ["ingest_source"],
          now: new Date("2026-07-09T10:01:00.000Z"),
          workerId: "worker1",
        }
      )
    ).resolves.toEqual({
      claimed: 1,
      succeeded: 1,
      failed: 0,
      retried: 0,
      superseded: 0,
    });
    await expect(
      runDueJobs(
        { db },
        {
          kinds: ["ingest_source"],
          now: new Date("2026-07-09T10:02:00.000Z"),
          workerId: "worker1",
        }
      )
    ).resolves.toEqual({
      claimed: 0,
      succeeded: 0,
      failed: 0,
      retried: 0,
      superseded: 0,
    });

    expect(ingestSource).toHaveBeenCalledTimes(1);
    expect(db.settleBackgroundJob).toHaveBeenCalledWith({
      id: "job1",
      leaseToken: "00000000-0000-4000-8000-000000000001",
      now: "2026-07-09T10:01:00.000Z",
      outcome: { status: "succeeded" },
    });
  });

  it("converts a legacy application ingest in place and resumes that version", async () => {
    const legacyPayload = {
      kind: "ingest_source" as const,
      assistantId: "a1",
      collectionId: "c1",
      sourceId: "s1",
      rawText: "Large application artifact",
    };
    const firstClaim = job({ payload: legacyPayload });
    const secondClaim = job({
      payload: {
        kind: "ingest_source",
        assistantId: "a1",
        collectionId: "c1",
        sourceId: "s1",
        payloadVersion: 1,
      },
      attempts: 2,
      leaseToken: "00000000-0000-4000-8000-000000000002",
    });
    const upgrade = vi.fn().mockResolvedValue(1);
    const db = fakeDb({
      claimBackgroundJobs: vi
        .fn()
        .mockResolvedValueOnce([firstClaim])
        .mockResolvedValueOnce([secondClaim]) as Db["claimBackgroundJobs"],
      upgradeLegacySourceIngestJob: upgrade as Db["upgradeLegacySourceIngestJob"],
      settleBackgroundJob: vi
        .fn()
        .mockResolvedValueOnce(false)
        .mockResolvedValueOnce(true) as Db["settleBackgroundJob"],
    });

    await expect(
      runDueJobs({ db }, { kinds: ["ingest_source"], now: new Date("2026-07-09T10:01:00Z") })
    ).resolves.toMatchObject({ superseded: 1 });
    await expect(
      runDueJobs({ db }, { kinds: ["ingest_source"], now: new Date("2026-07-09T10:20:00Z") })
    ).resolves.toMatchObject({ succeeded: 1 });

    expect(upgrade).toHaveBeenCalledTimes(1);
    expect(upgrade).toHaveBeenCalledWith(expect.objectContaining({
      jobId: "job1",
      assistantId: "a1",
      collectionId: "c1",
      sourceId: "s1",
      rawText: "Large application artifact",
    }));
    expect(ingestSource).toHaveBeenCalledTimes(2);
  });

  it("executes a schema-lag fallback instead of restaging it forever", async () => {
    const fallback = job({
      payload: {
        kind: "ingest_source",
        assistantId: "a1",
        collectionId: "c1",
        sourceId: "s1",
        rawText: "Fallback payload",
        schemaLagFallback: true,
      },
    });
    const stage = vi.fn();
    const db = fakeDb({
      claimBackgroundJobs: vi.fn().mockResolvedValue([fallback]) as Db["claimBackgroundJobs"],
      stageSourceIngestJob: stage as Db["stageSourceIngestJob"],
    });

    await expect(
      runDueJobs({ db }, { kinds: ["ingest_source"], now: new Date("2026-07-09T10:01:00Z") })
    ).resolves.toMatchObject({ succeeded: 1 });
    expect(stage).not.toHaveBeenCalled();
    expect(ingestSource).toHaveBeenCalledWith(
      expect.objectContaining({ rawText: "Fallback payload" })
    );
  });

  it("executes an existing legacy job when the payload migration is not installed", async () => {
    const legacy = job({
      payload: {
        kind: "ingest_source",
        assistantId: "a1",
        collectionId: "c1",
        sourceId: "s1",
        rawText: "Pre-migration payload",
      },
    });
    const upgrade = vi.fn().mockResolvedValue("schema_lag");
    const db = fakeDb({
      claimBackgroundJobs: vi.fn().mockResolvedValue([legacy]) as Db["claimBackgroundJobs"],
      upgradeLegacySourceIngestJob: upgrade as Db["upgradeLegacySourceIngestJob"],
    });

    await expect(
      runDueJobs({ db }, { kinds: ["ingest_source"], now: new Date("2026-07-09T10:01:00Z") })
    ).resolves.toMatchObject({ succeeded: 1 });
    expect(upgrade).toHaveBeenCalledOnce();
    expect(ingestSource).toHaveBeenCalledWith(
      expect.objectContaining({ rawText: "Pre-migration payload" })
    );
  });

  it("drops an obsolete legacy application revision and upgrades the current one", async () => {
    const rawJob = (rawText: string, leaseToken: string) =>
      job({
        payload: {
          kind: "ingest_source",
          assistantId: "a1",
          collectionId: "c1",
          sourceId: "s1",
          rawText,
        },
        leaseToken,
      });
    const oldRevision = rawJob(
      "Revision one",
      "00000000-0000-4000-8000-000000000001"
    );
    const currentRevision = rawJob(
      "Revision two",
      "00000000-0000-4000-8000-000000000002"
    );
    const currentHash = createHash("sha256")
      .update("Password guide")
      .update("\0")
      .update("Revision two")
      .digest("hex");
    const upgrade = vi.fn().mockResolvedValue(1);
    const db = fakeDb({
      claimBackgroundJobs: vi
        .fn()
        .mockResolvedValueOnce([oldRevision])
        .mockResolvedValueOnce([currentRevision]) as Db["claimBackgroundJobs"],
      getSource: vi.fn().mockResolvedValue({
        id: "s1",
        name: "Password guide",
        kind: "application",
        config: { applicationImportId: "import1" },
      }) as Db["getSource"],
      listApplicationSources: vi.fn().mockResolvedValue([
        { sourceId: "s1", contentHash: currentHash },
      ]) as Db["listApplicationSources"],
      upgradeLegacySourceIngestJob: upgrade as Db["upgradeLegacySourceIngestJob"],
    });

    await runDueJobs({ db }, { kinds: ["ingest_source"], now: new Date("2026-07-09T10:01:00Z") });
    await runDueJobs({ db }, { kinds: ["ingest_source"], now: new Date("2026-07-09T10:02:00Z") });

    expect(upgrade).toHaveBeenCalledTimes(1);
    expect(upgrade).toHaveBeenCalledWith(
      expect.objectContaining({ rawText: "Revision two" })
    );
    expect(ingestSource).toHaveBeenCalledTimes(1);
  });

  it("requeues failed jobs until their final attempt", async () => {
    const db = fakeDb({
      getSource: vi.fn().mockResolvedValue(null) as Db["getSource"],
      claimBackgroundJobs: vi
        .fn()
        .mockResolvedValue([job({ attempts: 1, maxAttempts: 3 })]) as Db["claimBackgroundJobs"],
    });

    await expect(
      runDueJobs(
        { db },
        {
          kinds: ["ingest_source"],
          now: new Date("2026-07-09T10:01:00.000Z"),
          workerId: "worker1",
        }
      )
    ).resolves.toEqual({
      claimed: 1,
      succeeded: 0,
      failed: 0,
      retried: 1,
      superseded: 0,
    });
    expect(db.settleBackgroundJob).toHaveBeenCalledWith({
      id: "job1",
      leaseToken: "00000000-0000-4000-8000-000000000001",
      now: "2026-07-09T10:01:00.000Z",
      outcome: {
        status: "queued",
        error: "Not found",
        nextRunAt: "2026-07-09T10:02:00.000Z",
      },
    });
  });

  it("keeps retry settlement intact when all diagnostic log channels fail", async () => {
    for (const method of ["log", "warn", "error"] as const) {
      vi.spyOn(console, method).mockImplementation(() => { throw new Error("sink down"); });
    }
    const db = fakeDb({
      getSource: vi.fn().mockResolvedValue(null),
      claimBackgroundJobs: vi.fn().mockResolvedValue([job({ attempts: 1, maxAttempts: 3 })]),
    });
    await expect(runDueJobs({ db }, {
      kinds: ["ingest_source"], now: new Date("2026-07-09T10:01:00.000Z"), workerId: "worker1",
    })).resolves.toMatchObject({ retried: 1, failed: 0 });
    expect(db.settleBackgroundJob).toHaveBeenCalledWith(expect.objectContaining({
      id: "job1", outcome: { status: "queued", error: "Not found", nextRunAt: "2026-07-09T10:02:00.000Z" },
    }));
  });

  it("marks the Source error when the last attempt fails", async () => {
    const db = fakeDb({
      getSource: vi.fn().mockResolvedValue(null) as Db["getSource"],
      claimBackgroundJobs: vi
        .fn()
        .mockResolvedValue([job({ attempts: 3, maxAttempts: 3 })]) as Db["claimBackgroundJobs"],
    });

    await expect(
      runDueJobs(
        { db },
        {
          kinds: ["ingest_source"],
          now: new Date("2026-07-09T10:01:00.000Z"),
          workerId: "worker1",
        }
      )
    ).resolves.toEqual({
      claimed: 1,
      succeeded: 0,
      failed: 1,
      retried: 0,
      superseded: 0,
    });
    expect(db.settleBackgroundJob).toHaveBeenCalledWith({
      id: "job1",
      leaseToken: "00000000-0000-4000-8000-000000000001",
      now: "2026-07-09T10:01:00.000Z",
      outcome: { status: "failed", error: "Not found" },
    });
    expect(db.updateSource).toHaveBeenCalledWith("s1", {
      status: "error",
      error: "Not found",
    });
  });

  it("runs terminal cleanup for a lease that crashed on its last attempt", async () => {
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    const errors = vi.spyOn(console, "error").mockImplementation(() => {});
    const terminal = job({
      attempts: 3,
      maxAttempts: 3,
      error: "Worker lease expired after final attempt",
    });
    const db = fakeDb({
      claimTerminalBackgroundJobs: vi
        .fn()
        .mockResolvedValue([terminal]) as Db["claimTerminalBackgroundJobs"],
    });

    await expect(
      runDueJobs({ db }, { kinds: ["ingest_source"], now: new Date("2026-07-09T11:00:00.000Z") })
    ).resolves.toEqual({
      claimed: 0,
      succeeded: 0,
      failed: 1,
      retried: 0,
      superseded: 0,
    });
    expect(ingestSource).not.toHaveBeenCalled();
    expect(db.updateSource).toHaveBeenCalledWith("s1", {
      status: "error",
      error: "Worker lease expired after final attempt",
    });
    expect(db.settleBackgroundJob).toHaveBeenCalledWith({
      id: "job1",
      leaseToken: terminal.leaseToken,
      now: "2026-07-09T11:00:00.000Z",
      outcome: {
        status: "failed",
        error: "Worker lease expired after final attempt",
      },
    });
    expect(JSON.parse(logs.mock.calls[0]![0])).toMatchObject({
      event: "job.terminal_cleanup", status: "started", jobId: "job1", attempt: 3,
    });
    expect(JSON.parse(errors.mock.calls[0]![0])).toMatchObject({
      event: "job.terminal_cleanup", status: "failed", jobId: "job1", durationMs: expect.any(Number),
    });
    expect(JSON.stringify([...logs.mock.calls, ...errors.mock.calls])).not.toContain(terminal.error);
  });

  it("reports a superseded terminal cleanup without changing its settlement fence", async () => {
    const logs = vi.spyOn(console, "log").mockImplementation(() => {});
    const db = fakeDb({
      claimTerminalBackgroundJobs: vi.fn().mockResolvedValue([job({ attempts: 3, maxAttempts: 3 })]),
      settleBackgroundJob: vi.fn().mockResolvedValue(false),
    });
    await expect(runDueJobs({ db }, { kinds: ["ingest_source"] })).resolves.toMatchObject({ superseded: 1, failed: 0 });
    expect(JSON.parse(logs.mock.calls.at(-1)![0])).toMatchObject({
      event: "job.terminal_cleanup", status: "superseded", jobId: "job1",
    });
  });

  it("retries terminal cleanup when its side effect fails transiently", async () => {
    const warnings = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errors = vi.spyOn(console, "error").mockImplementation(() => { throw new Error("sink down"); });
    vi.spyOn(console, "log").mockImplementation(() => {});
    const terminal = job({ attempts: 3, maxAttempts: 3 });
    const db = fakeDb({
      claimTerminalBackgroundJobs: vi
        .fn()
        .mockResolvedValue([terminal]) as Db["claimTerminalBackgroundJobs"],
      updateSource: vi.fn().mockRejectedValue(new Error("database unavailable")),
    });

    await expect(
      runDueJobs({ db }, { kinds: ["ingest_source"], now: new Date("2026-07-09T11:00:00.000Z") })
    ).resolves.toEqual({
      claimed: 0,
      succeeded: 0,
      failed: 0,
      retried: 1,
      superseded: 0,
    });
    expect(db.settleBackgroundJob).not.toHaveBeenCalled();
    expect(JSON.parse(warnings.mock.calls[0]![0])).toMatchObject({
      event: "job.terminal_cleanup", status: "retried", jobId: "job1",
    });
    expect(JSON.stringify(errors.mock.calls)).not.toContain("database unavailable");
  });
});

describe("enqueueIngestJob", () => {
  it("stages large text separately and queues only its version reference", async () => {
    const stageSourceIngestJob = vi.fn().mockResolvedValue(7);
    const db = fakeDb({
      stageSourceIngestJob: stageSourceIngestJob as Db["stageSourceIngestJob"],
    });
    const rawText = "x".repeat(2 * 1024 * 1024);

    await enqueueIngestJob(
      {
        kind: "ingest_source",
        assistantId: "a1",
        collectionId: "c1",
        sourceId: "s1",
        rawText,
      },
      { db }
    );

    expect(stageSourceIngestJob).toHaveBeenCalledOnce();
    expect(stageSourceIngestJob).toHaveBeenCalledWith({
      kind: "ingest_source",
      assistantId: "a1",
      collectionId: "c1",
      sourceId: "s1",
      rawText,
    });
    expect(db.createBackgroundJob).toBeUndefined();
  });
});

describe("runDueJobs (generic ledger)", () => {
  it("reports a superseded result when the claim fence rejects settlement", async () => {
    const settle = vi.fn().mockResolvedValue(false);
    const db = fakeDb({
      claimBackgroundJobs: vi
        .fn()
        .mockResolvedValueOnce([job()])
        .mockResolvedValue([]) as Db["claimBackgroundJobs"],
      settleBackgroundJob: settle as Db["settleBackgroundJob"],
    });
    const { runDueJobs } = await import("./jobs");

    await expect(
      runDueJobs(
        { db },
        { now: new Date("2026-07-09T10:01:00Z"), kinds: ["ingest_source"] }
      )
    ).resolves.toEqual({
      claimed: 1,
      succeeded: 0,
      failed: 0,
      retried: 0,
      superseded: 1,
    });
    expect(settle).toHaveBeenCalledOnce();
  });

  it("drains every registered kind when no kinds are given", async () => {
    const claim = vi.fn().mockResolvedValue([]);
    const db = fakeDb({ claimBackgroundJobs: claim as Db["claimBackgroundJobs"] });
    const { runDueJobs } = await import("./jobs");
    const result = await runDueJobs({ db }, { now: new Date("2026-07-09T10:00:00Z") });
    // Every registered kind is claimed once.
    const kinds = claim.mock.calls.map((call) => call[0].kind).sort();
    expect(kinds).toEqual([
      "answer_slack_mention",
      "deliver_member_mail",
      "deliver_outbound_webhook",
      "deliver_review_request",
      "distill_agent_memory",
      "draft_goal_proposal",
      "draft_improvement_proposal",
      // Knowledge memories, one job per Document of a committed generation
      // (#930). Like every other kind, the cron drain claims it unasked.
      "extract_document_memories",
      "ingest_source",
      "notify_export_ready",
      "promote_memories",
      // A Source restored from the Trash, made searchable again.
      "reindex_source",
      // One bounded synthetic replay of an Improvement's question.
      "replay_improvement",
      "resume_flow_wait",
      "resume_reviewed_conversation",
      "resume_webhook_conversation",
      "run_event_flow",
      "score_assistant_answer",
      "summarize_conversation",
      "sync_application_import",
    ]);
    expect(result).toEqual({
      claimed: 0,
      succeeded: 0,
      failed: 0,
      retried: 0,
      superseded: 0,
    });
  });

  it("applies linear backoff on retry: attempt N reruns N minutes later", async () => {
    vi.mocked(ingestSource).mockRejectedValue(new Error("boom"));
    const settle = vi.fn().mockResolvedValue(true);
    const db = fakeDb({
      claimBackgroundJobs: vi
        .fn()
        .mockResolvedValueOnce([job({ attempts: 2, maxAttempts: 3 })])
        .mockResolvedValue([]) as Db["claimBackgroundJobs"],
      settleBackgroundJob: settle as Db["settleBackgroundJob"],
      getSource: vi
        .fn()
        .mockResolvedValue({ id: "s1", name: "Doc", kind: "text", status: "error", error: "boom" }) as Db["getSource"],
    });
    const { runDueJobs } = await import("./jobs");
    const now = new Date("2026-07-09T10:00:00Z");
    await runDueJobs({ db }, { now });
    expect(settle).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "job1",
        outcome: expect.objectContaining({
          status: "queued",
          nextRunAt: new Date(now.getTime() + 2 * 60_000).toISOString(),
        }),
      })
    );
  });

  it("honors a provider Retry-After when it is longer than generic backoff", async () => {
    vi.mocked(ingestSource).mockRejectedValue(
      Object.assign(new Error("rate limited"), { retryAfterMs: 10 * 60_000 })
    );
    const settle = vi.fn().mockResolvedValue(true);
    const db = fakeDb({
      claimBackgroundJobs: vi
        .fn()
        .mockResolvedValueOnce([job({ attempts: 1, maxAttempts: 3 })])
        .mockResolvedValue([]) as Db["claimBackgroundJobs"],
      settleBackgroundJob: settle as Db["settleBackgroundJob"],
      getSource: vi
        .fn()
        .mockResolvedValue({ id: "s1", name: "Doc", kind: "text" }) as Db["getSource"],
    });
    const { runDueJobs } = await import("./jobs");
    const now = new Date("2026-07-09T10:00:00Z");
    await runDueJobs({ db }, { now });
    expect(settle).toHaveBeenCalledWith(
      expect.objectContaining({
        id: "job1",
        outcome: expect.objectContaining({
          status: "queued",
          nextRunAt: "2026-07-09T10:10:00.000Z",
        }),
      })
    );
  });

  it("fails a non-retryable provider error immediately", async () => {
    vi.mocked(ingestSource).mockRejectedValue(
      Object.assign(new Error("authorization expired"), { retryable: false })
    );
    const settle = vi.fn().mockResolvedValue(true);
    const db = fakeDb({
      claimBackgroundJobs: vi
        .fn()
        .mockResolvedValueOnce([job({ attempts: 1, maxAttempts: 3 })])
        .mockResolvedValue([]) as Db["claimBackgroundJobs"],
      settleBackgroundJob: settle as Db["settleBackgroundJob"],
    });
    const { runDueJobs } = await import("./jobs");

    await expect(runDueJobs({ db }, { now: new Date("2026-07-09T10:00:00Z") }))
      .resolves.toEqual({
        claimed: 1,
        succeeded: 0,
        failed: 1,
        retried: 0,
        superseded: 0,
      });
    expect(settle).toHaveBeenCalledWith(expect.objectContaining({
      id: "job1",
      outcome: expect.objectContaining({
        status: "failed",
        error: "authorization expired",
      }),
    }));
  });

  it("runs the terminal-failure hook exactly once when attempts are exhausted", async () => {
    vi.mocked(ingestSource).mockRejectedValue(new Error("boom"));
    const updateSource = vi.fn().mockResolvedValue(undefined);
    const db = fakeDb({
      claimBackgroundJobs: vi
        .fn()
        .mockResolvedValueOnce([job({ attempts: 3, maxAttempts: 3 })])
        .mockResolvedValue([]) as Db["claimBackgroundJobs"],
      updateSource: updateSource as Db["updateSource"],
      getSource: vi
        .fn()
        .mockResolvedValue({ id: "s1", name: "Doc", kind: "text", status: "error", error: "boom" }) as Db["getSource"],
    });
    const { runDueJobs } = await import("./jobs");
    const result = await runDueJobs({ db }, { now: new Date("2026-07-09T10:00:00Z") });
    expect(result.failed).toBe(1);
    expect(updateSource).toHaveBeenCalledTimes(1);
    expect(updateSource).toHaveBeenCalledWith("s1", {
      status: "error",
      error: expect.stringContaining("boom"),
    });
  });
});
