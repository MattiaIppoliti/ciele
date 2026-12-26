import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Flow, ReviewRequest } from "@agent-hub/core";
import { sealSecret } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb, resetMockDb } from "@agent-hub/db";
import { admitFlowContinuations } from "./flow-continuation";
import { resetRuntimeHost } from "./host";
import type { Db } from "@agent-hub/db";
import type { ApplicationHttpClient, ApplicationHttpResponse } from "./application-provider-http";
import { ACTION_HANDLERS } from "./actions";
import {
  DELIVER_REVIEW_KIND,
  RESUME_REVIEW_KIND,
  dbReviewRuntime,
  deliverReviewRequest,
  deliverReviewRequestHandler,
  expireDueReviews,
  mintReviewLinkToken,
  resumeReviewedConversation,
  reviewLinkUrl,
  reviewPart,
  verifyReviewLinkToken,
} from "./review-runtime";
import type { ActionContext, ReviewRuntime } from "./types";

process.env.APP_ENCRYPTION_KEY ??= "review-test-key";

const NOW = new Date("2026-09-09T10:00:00Z");

/**
 * NOW is the review domain's clock: expiries, decision times, link validity.
 * A job row's `nextRunAt` is not on it, the ledger stamps that from the wall
 * clock, so a claim has to be made at a wall-clock-or-later instant or nothing
 * is ever due. Keeping the two apart is what stops these tests expiring on the
 * day NOW names.
 */
const claimAt = (): string => new Date(Date.now() + 60_000).toISOString();

function response(status: number, body: unknown = {}): ApplicationHttpResponse {
  return {
    status,
    ok: status >= 200 && status < 300,
    headers: new Headers(),
    text: typeof body === "string" ? body : JSON.stringify(body),
  };
}

async function seed(db: Db, over: Partial<ReviewRequest> = {}) {
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Gate" });
  const flow = await db.createFlow(assistant.id, {
    name: "Refunds",
    actions: ["human_review", "custom_message"],
    customMessage: "Approved by {{review.decidedBy}} for {{review.amount}}.",
    actionSettings: {
      human_review: {
        title: "Approve a refund",
        assignees: [DEMO_MEMBER.email],
        channel: "email",
        senderConnectionId: "mail-1",
        inputs: [{ id: "amount", label: "Amount", type: "short_text" }],
      },
    },
  });
  const conversation = await db.createConversation({
    assistantId: assistant.id,
    subjectType: "visitor",
    subjectId: "visitor-1",
    title: "Refund",
    metadata: {},
  });
  const gateInput: import("@agent-hub/core").ReviewRequestInput = {
    organizationId: DEMO_ORG.id,
    assistantId: assistant.id,
    conversationId: conversation.id,
    flowId: flow.id,
    actionIndex: 0,
    title: "Approve a refund",
    message: "Please decide.",
    summary: "Visitor: refund please",
    channel: "email",
    assignees: [DEMO_MEMBER.email],
    inputs: [{ id: "amount", label: "Amount", type: "short_text" }],
    expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString(),
    haltMessage: "",
    simulated: false,
    ...over,
  };
  const originRequestId = "admitted-review-origin";
  const claim = await db.claimConversationTurn({ conversationId: conversation.id, requestId: originRequestId, workerId: "test", staleBefore: new Date(0).toISOString(), now: new Date().toISOString() });
  if (claim.status !== "claimed" || !claim.leaseToken) throw new Error("Origin not claimed");
  const factory = await admitFlowContinuations({ db, assistant, skills: [], conversationId: conversation.id, originRequestId });
  const opened = await db.openFlowGate({ kind: "review", gate: gateInput, continuation: factory("review", { flow, message: "refund", variables: {} }) });
  if (opened.kind !== "review") throw new Error("Wrong gate kind");
  const review = await db.table("reviewRequests").update(opened.gate.id, over) ?? opened.gate;
  await db.commitConversationTurn({ conversationId: conversation.id, requestId: originRequestId, leaseToken: claim.leaseToken, content: [], now: new Date().toISOString() });
  return { assistant, flow, conversation, review };
}

beforeEach(() => {
  resetMockDb();
  // And the runtime host, which is a module singleton (`host.ts`). Raising a
  // request queues a delivery job *and* asks the host to drain it after the
  // response; the default host drops that work, which is what lets the two
  // assertions below read the ledger. A host another test file registered and
  // did not reset would drain the job first, and this file would fail
  // depending only on which tests share its worker.
  resetRuntimeHost();
});

describe("signed links", () => {
  it("round-trips and binds the review id and expiry", () => {
    const review = { id: "rev_1", expiresAt: new Date(NOW.getTime() + 3_600_000).toISOString() };
    const token = mintReviewLinkToken(review);
    expect(verifyReviewLinkToken(token, { now: NOW })).toEqual({ ok: true, reviewId: "rev_1" });
    expect(reviewLinkUrl(review)).toContain(`/reviews/rev_1?t=${token}`);
    expect(verifyReviewLinkToken(`${token}x`, { now: NOW })).toEqual({ ok: false, reason: "bad_signature" });
    expect(verifyReviewLinkToken("nonsense", { now: NOW })).toEqual({ ok: false, reason: "malformed" });
    expect(
      verifyReviewLinkToken(token, { now: new Date(NOW.getTime() + 30 * 24 * 3_600_000) })
    ).toEqual({ ok: false, reason: "expired" });
  });
});

describe("the human_review action", () => {
  const ctx = (runtime: ReviewRuntime | undefined, flow: Flow): ActionContext =>
    ({
      assistant: { id: flow.assistantId, title: "Gate" },
      platformPrompt: "",
      flow,
      message: "refund please",
      history: [{ role: "assistant", text: "Hi" }],
      templateContext: {},
      chatModel: null,
      session: { get: () => undefined, set: () => undefined, snapshot: () => ({}) },
      skills: [],
      priorParts: [],
      emit: () => undefined,
      reviewRuntime: runtime,
      actionIndex: 0,
      previewSurface: true,
    }) as unknown as ActionContext;

  it("raises a request through the port, tells the Visitor, and halts", async () => {
    const db = getMockDb();
    const { flow } = await seed(db);
    const created: unknown[] = [];
    const runtime: ReviewRuntime = {
      simulated: true,
      conversationId: "c1",
      create: async (input) => {
        created.push(input);
        return { ...(input as ReviewRequest), id: "rev_x", status: "pending", simulated: true } as ReviewRequest;
      },
    };
    const result = await ACTION_HANDLERS.human_review(ctx(runtime, flow));
    expect(result.halt).toBe(true);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({
      flowId: flow.id,
      actionIndex: 0,
      title: "Approve a refund",
      assignees: [DEMO_MEMBER.email],
      summary: "Assistant: Hi\nVisitor: refund please",
    });
    expect(result.parts.map((part) => part.type)).toEqual(["text", "human_review"]);
    expect(result.parts[1]).toMatchObject({ reviewId: "rev_x", status: "pending", simulated: true });
  });

  it("halts with a diagnostic when the settings are incomplete or the surface has no port", async () => {
    const db = getMockDb();
    const { flow } = await seed(db);
    const broken = { ...flow, actionSettings: { human_review: { title: "" } } };
    const result = await ACTION_HANDLERS.human_review(ctx(undefined, broken));
    expect(result.halt).toBe(true);
    expect(result.parts[0]).toMatchObject({ action: "fallback" });
    const noPort = await ACTION_HANDLERS.human_review(ctx(undefined, flow));
    expect(noPort.parts[0]).toMatchObject({ text: expect.stringMatching(/not available/) });
  });

  it("the Db port inserts the row, marks the conversation waiting, and queues delivery unless simulated", async () => {
    const db = getMockDb();
    const { assistant, conversation } = await seed(db);
    const live = dbReviewRuntime(db, { conversation, assistant, simulated: false });
    const review = await live.create({
      flowId: "f",
      actionIndex: 0,
      title: "T",
      message: "",
      summary: "",
      channel: "email",
      assignees: [DEMO_MEMBER.email],
      inputs: [],
      expiresAt: new Date(NOW.getTime() + 1000).toISOString(),
      haltMessage: "",
    });
    expect((await db.getConversation(conversation.id))?.metadata.pendingReviewId).toBe(review.id);
    const jobs = await db.claimBackgroundJobs({
      kind: DELIVER_REVIEW_KIND,
      workerId: "t",
      now: claimAt(),
      staleBefore: claimAt(),
      limit: 5,
    });
    expect(jobs.map((job) => job.payload.reviewId)).toEqual([review.id]);

    const simulated = dbReviewRuntime(db, { conversation, assistant, simulated: true });
    await simulated.create({
      flowId: "f",
      actionIndex: 0,
      title: "T",
      message: "",
      summary: "",
      channel: "email",
      assignees: [],
      inputs: [],
      expiresAt: new Date(NOW.getTime() + 1000).toISOString(),
      haltMessage: "",
    });
    // The first claim still holds its lease, so only a *new* row would show.
    const more = await db.claimBackgroundJobs({
      kind: DELIVER_REVIEW_KIND,
      workerId: "t",
      now: claimAt(),
      staleBefore: new Date(Date.parse(claimAt()) - 120_000).toISOString(),
      limit: 5,
    });
    expect(more).toEqual([]);
  });
});

describe("delivery", () => {
  it("does not disclose a queued review to an assignee removed after admission", async () => {
    const db = getMockDb();
    const { review } = await seed(db);
    vi.spyOn(db, "listMembers").mockResolvedValueOnce([]);
    const client = vi.fn<ApplicationHttpClient>();
    await expect(deliverReviewRequest(review, {}, { db, client })).rejects.toMatchObject({ retryable: false, message: /no longer a Member/ });
    expect(client).not.toHaveBeenCalled();
  });

  for (const revoked of ["scope", "connection", "owner"] as const) {
    it(`rechecks the sender's current ${revoked} before email delivery`, async () => {
      const db = getMockDb();
      const { review } = await seed(db);
      const sender = await db.createApplicationConnection({
        organizationId: DEMO_ORG.id,
        ownerMemberId: DEMO_MEMBER.userId,
        provider: "microsoft_mail",
        name: "Review sender",
        sealedCredentials: sealSecret(JSON.stringify({ accessToken: "tok", expiresAt: "2099-01-01T00:00:00Z" })),
        scopes: ["Mail.Send"],
      });
      await db.updateApplicationConnection(sender.id, { status: "connected" });
      if (revoked === "scope") await db.updateApplicationConnection(sender.id, { scopes: [] });
      if (revoked === "connection") await db.updateApplicationConnection(sender.id, { status: "reauthorization_required" });
      if (revoked === "owner") vi.spyOn(db, "getMemberRole").mockResolvedValueOnce(null);
      const client = vi.fn<ApplicationHttpClient>();
      await expect(deliverReviewRequest(review, { senderConnectionId: sender.id }, { db, client })).rejects.toMatchObject({ retryable: false });
      expect(client).not.toHaveBeenCalled();
    });
  }

  it("sends the email through the sender mailbox with the signed link, and marks a revoked mailbox broken", async () => {
    const db = getMockDb();
    const { review } = await seed(db);
    const sender = await db.createApplicationConnection({
      organizationId: DEMO_ORG.id,
      ownerMemberId: DEMO_MEMBER.userId,
      provider: "microsoft_mail",
      name: "ann@campus.edu",
      sealedCredentials: sealSecret(JSON.stringify({ accessToken: "tok", expiresAt: "2099-01-01T00:00:00Z" })),
      scopes: ["Mail.Send"],
    });
    await db.updateApplicationConnection(sender.id, { status: "connected" });
    const calls: { url: string; body: unknown }[] = [];
    const client: ApplicationHttpClient = async (url, options) => {
      calls.push({ url, body: JSON.parse(options.body ?? "{}") });
      return response(202, "");
    };
    await deliverReviewRequest(review, { senderConnectionId: sender.id }, { db, client });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://graph.microsoft.com/v1.0/me/sendMail");
    const body = calls[0]!.body as { message: { subject: string; body: { content: string }; toRecipients: { emailAddress: { address: string } }[] } };
    expect(body.message.subject).toBe("[Review] Approve a refund");
    expect(body.message.toRecipients).toEqual([{ emailAddress: { address: DEMO_MEMBER.email } }]);
    expect(body.message.body.content).toContain(`/reviews/${review.id}?t=`);
    expect(body.message.body.content).toContain("Visitor: refund please");

    const revoked: ApplicationHttpClient = async () => response(401, "");
    await expect(
      deliverReviewRequest(review, { senderConnectionId: sender.id }, { db, client: revoked })
    ).rejects.toMatchObject({ retryable: false });
    expect((await db.getApplicationConnection(sender.id))?.status).toBe("reauthorization_required");
  });

  it("posts to Slack through the organization's bot and refuses without one", async () => {
    const db = getMockDb();
    const { review } = await seed(db, { channel: "slack" });
    // The demo data ships a connected Slack row with placeholder credentials;
    // take it out of the running so the one created below is the bot.
    for (const existing of await db.listApplicationConnections(DEMO_ORG.id)) {
      if (existing.provider === "slack") {
        await db.updateApplicationConnection(existing.id, { status: "error" });
      }
    }
    await expect(
      deliverReviewRequest(review, { slackTarget: "C1" }, { db, client: async () => response(200) })
    ).rejects.toMatchObject({ retryable: false, message: /No Slack connection/ });
    const bot = await db.createApplicationConnection({
      organizationId: DEMO_ORG.id,
      provider: "slack",
      name: "Campus Slack",
      sealedCredentials: sealSecret(JSON.stringify({ accessToken: "xoxb", expiresAt: "2099-01-01T00:00:00Z" })),
      scopes: ["chat:write"],
    });
    await db.updateApplicationConnection(bot.id, { status: "connected" });
    const calls: { url: string; body: unknown }[] = [];
    await deliverReviewRequest(review, { slackTarget: "C1" }, {
      db,
      client: async (url, options) => {
        calls.push({ url, body: JSON.parse(options.body ?? "{}") });
        return response(200, { ok: true });
      },
    });
    expect(calls[0]!.url).toBe("https://slack.com/api/chat.postMessage");
    expect(calls[0]!.body).toMatchObject({ channel: "C1" });
  });
});

describe("delivery happens at most once", () => {
  const job = (reviewId: string) =>
    ({ payload: { reviewId, organizationId: DEMO_ORG.id } }) as unknown as Parameters<
      typeof deliverReviewRequestHandler.perform
    >[0];

  it("does nothing for a request already delivered", async () => {
    const db = getMockDb();
    const { review } = await seed(db);
    await db.table("reviewRequests").update(review.id, {
      deliveryAttemptedAt: NOW.toISOString(),
      deliveredAt: NOW.toISOString(),
    });
    // No sender mailbox is connected, so any send attempt would throw.
    await expect(deliverReviewRequestHandler.perform(job(review.id), { db })).resolves.toBeUndefined();
  });

  it("raises an Alert instead of resending when a previous run never confirmed", async () => {
    const db = getMockDb();
    const { review } = await seed(db);
    await db.table("reviewRequests").update(review.id, {
      deliveryAttemptedAt: NOW.toISOString(),
    });
    await deliverReviewRequestHandler.perform(job(review.id), { db });
    const alerts = await db.listAlerts(DEMO_ORG.id);
    expect(alerts.some((a) => a.sourceKey === `review-delivery:${review.id}`)).toBe(true);
  });

  it("clears the attempt when the send itself fails, so the retry may send", async () => {
    const db = getMockDb();
    const { review } = await seed(db);
    await expect(deliverReviewRequestHandler.perform(job(review.id), { db })).rejects.toThrow();
    const after = await db.table("reviewRequests").get(review.id);
    expect(after?.deliveryAttemptedAt ?? null).toBeNull();
    expect(after?.deliveredAt ?? null).toBeNull();
  });
});

describe("the clock and the continuation", () => {
  it("expires overdue requests and queues their halt, leaving fresh ones alone", async () => {
    const db = getMockDb();
    const { review: fresh } = await seed(db);
    const { review: overdue } = await seed(db, {
      expiresAt: new Date(NOW.getTime() - 1000).toISOString(),
    });
    const result = await expireDueReviews({ db, now: () => NOW });
    expect(result).toEqual({ expired: 1 });
    expect((await db.table("reviewRequests").get(overdue.id))?.status).toBe("expired");
    expect((await db.table("reviewRequests").get(fresh.id))?.status).toBe("pending");
    const jobs = await db.claimBackgroundJobs({
      kind: RESUME_REVIEW_KIND,
      workerId: "t",
      now: claimAt(),
      staleBefore: claimAt(),
      limit: 5,
    });
    expect(jobs.map((job) => job.payload.reviewId)).toEqual([overdue.id]);
  });

  /**
   * The sweep reads a bounded window of pending rows and decides expiry in JS.
   * The window was the table's default order — newest first — so once more than
   * `limit` requests were pending, the oldest, which are precisely the ones
   * that are due, were never in it. The cron tick is the only place expiry
   * happens, so those requests would have waited forever. Due-ness order is
   * `expires_at` ascending, which is also exactly what the partial index on the
   * table is built for.
   */
  it("reads the window in due order, not newest first", async () => {
    const db = getMockDb();
    const seen: unknown[] = [];
    const table = db.table.bind(db);
    db.table = ((name: Parameters<Db["table"]>[0]) => {
      const accessor = table(name);
      if (name !== "reviewRequests") return accessor;
      return {
        ...accessor,
        list: async (
          filter?: Parameters<typeof accessor.list>[0],
          options?: Parameters<typeof accessor.list>[1]
        ) => {
          seen.push(options);
          return accessor.list(filter, options);
        },
      };
    }) as Db["table"];

    await expireDueReviews({ db, now: () => NOW });
    expect(seen[0]).toMatchObject({ orderBy: "expiresAt", ascending: true });
  });

  it("expires the oldest overdue request even when newer ones fill the window", async () => {
    const db = getMockDb();
    const overdue = await seed(db, {
      expiresAt: new Date(NOW.getTime() - 60_000).toISOString(),
    });
    // Enough fresher pending rows to push the overdue one out of a newest-first
    // window; the sweep must still find it.
    for (let i = 0; i < 12; i += 1) {
      await seed(db, { expiresAt: new Date(NOW.getTime() + 3_600_000 + i).toISOString() });
    }

    expect(await expireDueReviews({ db, now: () => NOW, limit: 4 })).toEqual({ expired: 1 });
    expect((await db.table("reviewRequests").get(overdue.review.id))?.status).toBe("expired");
  });

  it("does not overwrite a decision that landed while the sweep was deciding", async () => {
    // The sweep lists pending rows, then writes. A Member who approved in
    // between has closed the row; the sweep's write is a compare-and-set that
    // finds nothing pending, so the approval stands and its continuation is
    // the one that runs.
    const db = getMockDb();
    const { review } = await seed(db, {
      expiresAt: new Date(NOW.getTime() - 1000).toISOString(),
    });
    const list = db.table.bind(db);
    db.table = ((name: Parameters<Db["table"]>[0]) => {
      const accessor = list(name);
      if (name !== "reviewRequests") return accessor;
      return {
        ...accessor,
        list: async (...args: Parameters<typeof accessor.list>) => {
          const rows = await accessor.list(...args);
          await db.decideReviewRequest(review.id, {
            status: "approved",
            decision: { amount: "5" },
            decidedBy: "u-ann",
            decidedByName: "Ann",
            decidedAt: NOW.toISOString(),
          });
          return rows;
        },
      };
    }) as Db["table"];
    expect(await expireDueReviews({ db, now: () => NOW })).toEqual({ expired: 0 });
    expect((await db.table("reviewRequests").get(review.id))?.status).toBe("approved");
  });

  it("a rejection persists the halt message with the closed card once, and clears the waiting marker", async () => {
    const db = getMockDb();
    const { review, conversation } = await seed(db);
    await db.updateConversationMetadata(conversation.id, { pendingReviewId: review.id });
    await db.decideReviewRequest(review.id, {
      status: "rejected",
      decision: {},
      decidedBy: "u-ann",
      decidedByName: "ann@campus.edu",
      decidedAt: NOW.toISOString(),
    });
    const first = await resumeReviewedConversation({ db, now: () => NOW }, review.id);
    expect(first?.content).toEqual([
      expect.objectContaining({ type: "human_review", status: "rejected", decidedByName: null }),
      expect.objectContaining({ type: "text", text: expect.stringMatching(/not approved/) }),
    ]);
    expect((await db.getConversation(conversation.id))?.metadata.pendingReviewId).toBeNull();
    expect((await db.table("reviewRequests").get(review.id))?.resumedAt).toBe(NOW.toISOString());
    // A retried job replays the same message rather than writing a second one.
    const again = await resumeReviewedConversation({ db, now: () => NOW }, review.id);
    expect(again?.messageId).toBe(first?.messageId);
    expect((await db.listMessages(conversation.id)).filter((m) => m.role === "assistant" && m.content.length)).toHaveLength(1);
  });

  it("an approval runs the rest of the Flow with the reviewer's inputs and no Visitor message", async () => {
    const db = getMockDb();
    const { review, conversation } = await seed(db);
    await db.decideReviewRequest(review.id, {
      status: "approved",
      decision: { amount: "50" },
      decidedBy: "u-ann",
      decidedByName: "Ann",
      decidedAt: NOW.toISOString(),
    });
    const resumed = await resumeReviewedConversation({ db, now: () => NOW }, review.id);
    const texts = (resumed?.content ?? []).flatMap((part) =>
      part.type === "text" ? [part.text] : []
    );
    expect(texts).toContain("Approved by Ann for 50.");
    expect(resumed?.content[0]).toMatchObject({ type: "human_review", status: "approved" });
    const messages = await db.listMessages(conversation.id);
    expect(messages.filter((m) => m.role === "user")).toHaveLength(0);
    expect(messages.filter((m) => m.role === "assistant" && m.content.length)).toHaveLength(1);
  });

  it("uses the admitted reply after ordinary Flow edits", async () => {
    const db = getMockDb();
    const { flow, review } = await seed(db);
    await db.updateFlow(flow.id, { customMessage: "Edited behavior" });
    await db.decideReviewRequest(review.id, { status: "approved", decision: { amount: "25" }, decidedBy: "u-ann", decidedByName: "Ann", decidedAt: NOW.toISOString() });
    const reply = await resumeReviewedConversation({ db, now: () => NOW }, review.id);
    expect(reply?.content).toContainEqual(expect.objectContaining({ type: "text", text: "Approved by Ann for 25." }));
    expect(JSON.stringify(reply)).not.toContain("Edited behavior");
  });

  it("halts permanently after disable and re-enable, preserving the decision", async () => {
    const db = getMockDb();
    const { flow, review } = await seed(db);
    await db.updateFlow(flow.id, { enabled: false });
    await db.updateFlow(flow.id, { enabled: true });
    await db.decideReviewRequest(review.id, { status: "approved", decision: { amount: "25" }, decidedBy: "u-ann", decidedByName: "Ann", decidedAt: NOW.toISOString() });
    const reply = await resumeReviewedConversation({ db, now: () => NOW }, review.id);
    expect(JSON.stringify(reply)).toContain("Flow disabled");
    expect(JSON.stringify(reply)).not.toContain("Approved by Ann");
    expect(await db.table("reviewRequests").get(review.id)).toMatchObject({ status: "approved", decision: { amount: "25" }, resumedAt: NOW.toISOString() });
  });

  it("recovers a settled legacy gate into a clear halt without executing its tail", async () => {
    const db = getMockDb();
    const { review, conversation } = await seed(db);
    const legacy = await db.table("reviewRequests").insert({ ...review, id: undefined });
    await db.decideReviewRequest(legacy.id, { status: "approved", decision: {}, decidedBy: null, decidedByName: null, decidedAt: NOW.toISOString() });
    await db.recoverFlowContinuations();
    const jobs = await db.claimBackgroundJobs({ kind: RESUME_REVIEW_KIND, workerId: "legacy", now: claimAt(), staleBefore: claimAt(), limit: 20 });
    expect(jobs.some(job => job.payload.reviewId === legacy.id)).toBe(true);
    const reply = await resumeReviewedConversation({ db, now: () => NOW }, legacy.id);
    expect(JSON.stringify(reply)).toContain("predates saved Flow continuations");
    expect((await db.listMessages(conversation.id)).filter(message => JSON.stringify(message.content).includes("Approved by"))).toHaveLength(0);
  });

  it("keeps a Member's name out of a Visitor-facing card", () => {
    const base = {
      id: "r",
      title: "T",
      status: "approved",
      decidedByName: "ann@campus.edu",
    } as ReviewRequest;
    expect(reviewPart({ ...base, simulated: false }).decidedByName).toBeNull();
    expect(reviewPart({ ...base, simulated: true }).decidedByName).toBe("ann@campus.edu");
  });
});

vi.mock("./host", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./host")>();
  return {
    ...actual,
    getRuntimeHost: () => ({
      ...actual.getRuntimeHost(),
      // Never run the after-response drain inside a test: the ledger rows are
      // what the assertions read.
      scheduleAfterResponse: () => undefined,
    }),
  };
});

/**
 * The gated mode (#958, criterion 4). A Human review step somebody clicks
 * through every time stops being read; one that appears when the next action
 * is actually risky means something. The gate decides which this is.
 */
describe("the human_review action in gated mode", () => {
  function gatedFlow(flow: Flow): Flow {
    return {
      ...flow,
      actionSettings: {
        ...flow.actionSettings,
        human_review: { ...flow.actionSettings?.human_review, mode: "gated" as const },
      },
    };
  }

  const ctx = (
    flow: Flow,
    runtime: ReviewRuntime,
    judgeAction?: ActionContext["judgeAction"]
  ): ActionContext =>
    ({
      assistant: { id: flow.assistantId, title: "Gate" },
      platformPrompt: "",
      flow,
      message: "refund please",
      history: [{ role: "assistant", text: "Hi" }],
      templateContext: {},
      chatModel: null,
      session: { get: () => undefined, set: () => undefined, snapshot: () => ({}) },
      skills: [],
      priorParts: [],
      emit: () => undefined,
      reviewRuntime: runtime,
      actionIndex: 0,
      previewSurface: true,
      judgeAction,
    }) as unknown as ActionContext;

  function recordingRuntime() {
    const created: unknown[] = [];
    const runtime: ReviewRuntime = {
      simulated: true,
      conversationId: "c1",
      create: async (input) => {
        created.push(input);
        return {
          ...(input as ReviewRequest),
          id: "rev_x",
          status: "pending",
          simulated: true,
        } as ReviewRequest;
      },
    };
    return { runtime, created };
  }

  it("skips the review, and does not halt, when the gate is sure the next action is safe", async () => {
    const db = getMockDb();
    const { flow } = await seed(db);
    const { runtime, created } = recordingRuntime();

    const result = await ACTION_HANDLERS.human_review(
      ctx(gatedFlow(flow), runtime, async () => ({
        kind: "allow" as const,
        reversibility: "reversible" as const,
      }))
    );

    expect(created).toHaveLength(0);
    expect(result.halt).toBeFalsy();
  });

  it("raises the review when the gate is not sure", async () => {
    const db = getMockDb();
    const { flow } = await seed(db);
    const { runtime, created } = recordingRuntime();

    const result = await ACTION_HANDLERS.human_review(
      ctx(gatedFlow(flow), runtime, async () => ({
        kind: "review" as const,
        reversibility: "irreversible" as const,
        reason: "irreversible" as const,
      }))
    );

    expect(created).toHaveLength(1);
    expect(result.halt).toBe(true);
  });

  it("raises the review when there is no decision backend at all", async () => {
    // Nothing is approved by absence: an unwired gate is the cautious branch,
    // which for this action is the behaviour it shipped with.
    const db = getMockDb();
    const { flow } = await seed(db);
    const { runtime, created } = recordingRuntime();

    const result = await ACTION_HANDLERS.human_review(ctx(gatedFlow(flow), runtime, undefined));
    expect(created).toHaveLength(1);
    expect(result.halt).toBe(true);
  });

  it("still always raises the review when the mode is left at its default", async () => {
    const db = getMockDb();
    const { flow } = await seed(db);
    const { runtime, created } = recordingRuntime();

    // A Flow with a Human review step wants one; the gate only ever removes
    // the step for somebody who opted into that.
    await ACTION_HANDLERS.human_review(
      ctx(flow, runtime, async () => ({ kind: "allow" as const, reversibility: "read_only" as const }))
    );
    expect(created).toHaveLength(1);
  });
});
