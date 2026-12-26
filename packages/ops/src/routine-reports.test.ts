import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_MEMBER, DEMO_ORG, createOrgPinnedDb, getMockDb, resetMockDb } from "@agent-hub/db";
import type { TeammateGrantDomain } from "@agent-hub/core";
import type { OperationContext } from "./operation";
import { knowledgeGapsOp, openConversationsDigestOp, overdueTasksOp } from "./routine-reports";
import { runTeammateAction } from "./teammate-actions";

/**
 * The reports a Routine reads, on the context a Routine has: the pinned Db, no
 * Member, the Viewer Role and the Teammate's own grants.
 */

const NOW = new Date("2026-12-16T10:00:00.000Z");
const OTHER_ORG = "00000000-0000-0000-0000-00000000dead";
const LIMIT = 7_500;

const db = () => getMockDb();
const notified: string[] = [];
const run = (grants: TeammateGrantDomain[]): OperationContext => ({
  organizationId: DEMO_ORG.id,
  userId: "",
  role: "viewer",
  db: createOrgPinnedDb(getMockDb(), DEMO_ORG.id),
  // The host's own log: notifications have no place on the pinned Db.
  ports: { workLog: { recordActivity: async () => undefined, notify: async (rows) => void notified.push(...rows.map((row) => row.recipientId)) } },
  teammate: { id: "tm-report", name: "Sam", ceiling: "member", grants, approvalBypass: false, projectId: null },
});

beforeEach(() => {
  resetMockDb();
  vi.useFakeTimers({ now: NOW, toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
  resetMockDb();
});

async function assistant(organizationId = DEMO_ORG.id) {
  return db().createAssistant(organizationId, { title: `Assistant of ${organizationId}` });
}

/** One Conversation, `daysAgo` old: a question, an answer, and what became of it. */
async function conversation(
  assistantId: string,
  { title, question = "Where is my order?", daysAgo = 1, down, escalated, open, later }: {
    title: string; question?: string; daysAgo?: number; down?: boolean; escalated?: boolean; open?: boolean; later?: string;
  }
) {
  vi.setSystemTime(NOW.getTime() - daysAgo * 86_400_000);
  const row = await db().createConversation({
    assistantId, subjectType: "visitor", subjectId: `visitor-${title}`, title,
    ...(escalated ? { metadata: { escalated: true, escalatedAt: new Date().toISOString() } } : {}),
  });
  await db().appendMessage({ conversationId: row.id, role: "user", content: [{ type: "text", text: question }] });
  const answer = await db().appendMessage({ conversationId: row.id, role: "assistant", content: [{ type: "text", text: "I do not know." }] });
  if (down) await db().setMessageFeedback(answer!.id, -1);
  if (later) await db().appendMessage({ conversationId: row.id, role: "user", content: [{ type: "text", text: later }] });
  if (open) await db().triageConversations({ ids: [row.id], patch: { status: "open" }, actorId: null });
  vi.setSystemTime(NOW);
  return { id: row.id, answerId: answer!.id };
}

describe("the open conversations digest", () => {
  it("counts the last 7 days and lists open work of any age, oldest first", async () => {
    const before = await openConversationsDigestOp.run(run(["inbox"]), {});
    const { id } = await assistant();
    const foreign = await assistant(OTHER_ORG);
    const old = await conversation(id, { title: "Old and open", daysAgo: 300, open: true });
    await conversation(id, { title: "New and rated down", down: true });
    await conversation(id, { title: "Escalated", escalated: true, open: true, daysAgo: 2 });
    await conversation(foreign.id, { title: "Somebody else's", open: true, down: true, escalated: true });

    const report = await openConversationsDigestOp.run(run(["inbox"]), {});
    expect(report.asOf).toBe(NOW.toISOString());
    expect(report.total - before.total).toBe(2);
    expect(report.newInPeriod - before.newInPeriod).toBe(2);
    expect(report.escalatedInPeriod - before.escalatedInPeriod).toBe(1);
    expect(report.ratedDownInPeriod - before.ratedDownInPeriod).toBe(1);
    expect(report.items[0]).toMatchObject({ title: "Old and open", reason: "open", link: `/inbox?conversation=${old.id}` });
    expect(report.items.find((item) => item.title === "Escalated")?.reason).toBe("escalated");
    expect(JSON.stringify(report)).not.toContain("Somebody else");
  });

  it("stays short enough for the model to read whole", async () => {
    const { id } = await assistant();
    for (let i = 0; i < 1_000; i += 1) await conversation(id, { title: `${i} ${"long title \"quoted\" ".repeat(30)}`, open: true });
    const { result } = await runTeammateAction(run(["inbox"]), "inbox.conversations.digest", {});
    const report = result as Awaited<ReturnType<typeof openConversationsDigestOp.run>>;
    expect(JSON.stringify(report).length).toBeLessThanOrEqual(LIMIT);
    expect(report.items.length).toBeGreaterThan(5);
    expect(report.omitted).toBe(report.total - report.items.length);
  });
});

describe("the knowledge gaps report", () => {
  it("names the question behind each gap once, with the Improvement already open on it", async () => {
    const { id } = await assistant();
    const foreign = await assistant(OTHER_ORG);
    const both = await conversation(id, { title: "Both", question: "Do you ship to Malta?", down: true, escalated: true, later: "Hello?" });
    const talk = await conversation(id, { title: "Escalated", question: "First", escalated: true, later: "Can I talk to a person?", daysAgo: 2 });
    await conversation(id, { title: "Too old", question: "Ancient question", down: true, daysAgo: 20 });
    await conversation(foreign.id, { title: "Foreign", question: "Foreign question", down: true });
    const improvement = await db().createImprovement(DEMO_ORG.id, { title: "Shipping to Malta", source: "system", messageId: both.answerId });

    const report = await knowledgeGapsOp.run(run(["improvements"]), {});
    const byLink = (conversationId: string) => report.items.filter((item) => item.link.endsWith(conversationId));
    expect(byLink(both.id)).toEqual([
      { question: "Do you ship to Malta?", reason: "rated_down", improvement: `IMP-${improvement.seq}`, link: `/inbox?conversation=${both.id}` },
    ]);
    expect(byLink(talk.id)[0]).toMatchObject({ question: "Can I talk to a person?", reason: "escalated", improvement: null });
    expect(JSON.stringify(report)).not.toMatch(/Ancient|Foreign/);
  });

  it("lists the newest 20 and stays under the limit", async () => {
    const { id } = await assistant();
    for (let i = 0; i < 60; i += 1) await conversation(id, { title: `Gap ${i}`, question: "why \"oh\" why ".repeat(60), down: true });
    const report = await knowledgeGapsOp.run(run(["improvements"]), {});
    expect(report.items.length).toBeLessThanOrEqual(20);
    expect(report.items.every((item) => item.question.length <= 200)).toBe(true);
    expect(JSON.stringify(report).length).toBeLessThanOrEqual(LIMIT);
    expect(report.total).toBe(report.items.length + report.omitted);
  });
});

describe("the overdue Tasks report", () => {
  async function project(name: string, key: string, extra: object = {}) {
    return db().table("projects").insert({ organizationId: DEMO_ORG.id, name, key, createdBy: DEMO_MEMBER.userId, ...extra });
  }
  let rank = 0;
  const task = async (projectId: string, title: string, dueDate: string | null, extra: object = {}) =>
    db().table("tasks").insert({
      organizationId: DEMO_ORG.id, projectId, seq: await db().nextTaskSeq(projectId), title, dueDate,
      rank: `V${String((rank += 1)).padStart(6, "0")}`, ...extra,
    });

  it("lists what is late, and nothing private, done or due today", async () => {
    const web = await project("Website", "WEB");
    const secret = await project("Secret", "SEC", { visibility: "private" });
    await db().table("projectMembers").insert({ organizationId: DEMO_ORG.id, projectId: secret.id, userId: DEMO_MEMBER.userId });
    const late = await task(web.id, "Fix the header", "2026-12-13", { assigneeMemberId: DEMO_MEMBER.userId });
    await task(web.id, "Due today", "2026-12-16");
    await task(web.id, "Finished", "2026-12-01", { status: "done" });
    await task(secret.id, "Hidden task", "2026-12-01");

    const report = await overdueTasksOp.run(run(["tasks"]), {});
    const titles = report.items.map((item) => item.title);
    expect(report.items.find((item) => item.id === late.id)).toMatchObject({
      key: `WEB-${late.seq}`, project: "Website", daysOverdue: 3, remind: true, link: `/tasks/${late.id}`,
    });
    expect(report.items.find((item) => item.id === late.id)?.assignee).toBeTruthy();
    for (const absent of ["Due today", "Finished", "Hidden task"]) expect(titles).not.toContain(absent);
  });

  it("asks for a reminder once a week for each Task, and at most 10 in one run", async () => {
    const web = await project("Website", "WEB");
    const rows = [];
    for (let i = 0; i < 12; i += 1) {
      rows.push(await task(web.id, `Late ${i}`, "2026-01-01", { assigneeMemberId: DEMO_MEMBER.userId }));
    }
    const nobody = await task(web.id, "Nobody's", "2025-12-01");
    const first = await overdueTasksOp.run(run(["tasks"]), {});
    const marked = first.items.filter((item) => item.remind);
    expect(marked).toHaveLength(10);
    expect(first.items.find((item) => item.id === nobody.id)?.remind).toBe(false);

    // The Routine's own path: the comment the reminder is.
    for (const item of marked) await runTeammateAction(run(["tasks"]), "tasks.comments.create", { taskId: item.id, body: "A new due date?" });
    // Which is what makes a reminder reach somebody.
    expect(notified.filter((userId) => userId === DEMO_MEMBER.userId)).toHaveLength(10);
    const second = await overdueTasksOp.run(run(["tasks"]), {});
    const again = second.items.filter((item) => item.remind).map((item) => item.id);
    expect(again.filter((id) => marked.some((item) => item.id === id))).toEqual([]);
    expect(rows.filter((row) => again.includes(row.id))).toHaveLength(2);

    vi.setSystemTime(NOW.getTime() + 8 * 86_400_000);
    expect((await overdueTasksOp.run(run(["tasks"]), {})).items.filter((item) => item.remind)).toHaveLength(10);
  });

  it("stays under the limit with a thousand late Tasks and long titles", async () => {
    const web = await project("Website ".repeat(10), "WEB");
    for (let i = 0; i < 1_000; i += 1) {
      await task(web.id, `${i} ${"a long title ".repeat(20)}`, "2026-06-01", { assigneeMemberId: DEMO_MEMBER.userId });
    }
    const report = await overdueTasksOp.run(run(["tasks"]), {});
    expect(JSON.stringify(report).length).toBeLessThanOrEqual(LIMIT);
    expect(report.items.length).toBeGreaterThan(10);
    expect(report.total).toBe(report.items.length + report.omitted);
  });
});
