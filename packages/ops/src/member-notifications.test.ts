import { beforeEach, describe, expect, it } from "vitest";
import type { Role } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb, resetMockDb } from "@agent-hub/db";
import { triageConversationsOp } from "./conversation-triage";
import {
  countUnreadNotificationsOp,
  getNotificationPreferencesOp,
  markNotificationsOp,
  notificationPulseOp,
  notificationTriageOp,
  setNotificationPreferencesOp,
} from "./member-notifications";
import type { OperationContext } from "./operation";

const db = getMockDb();
const EDITOR = "u-martina";
const COLLEAGUE = "u-andrea";

const as = (userId: string, role: Role = "editor", extra: Partial<OperationContext> = {}): OperationContext => ({
  organizationId: DEMO_ORG.id,
  userId,
  role,
  db,
  ports: {},
  ...extra,
});

beforeEach(() => resetMockDb());

async function conversations(count: number): Promise<string[]> {
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Notices" });
  const rows = await Promise.all(
    Array.from({ length: count }, (_, at) =>
      db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: `v${at}`, title: `Fees ${at}` })
    )
  );
  return rows.map((row) => row.id);
}

describe("an assigned Conversation", () => {
  it("tells the assignee, never the actor, and a batch counts as one line", async () => {
    const ids = await conversations(3);
    await triageConversationsOp.run(as(EDITOR), { ids, patch: { assigneeId: COLLEAGUE } });
    const rows = await notificationTriageOp.run(as(COLLEAGUE), {});
    expect(rows.map((row) => [row.kind, row.actorMemberId])).toEqual(ids.map(() => ["conversation_given", EDITOR]));
    expect(rows[0]?.subject).toMatch(/^Fees/);
    expect(await countUnreadNotificationsOp.run(as(COLLEAGUE), {})).toBe(1);
    await triageConversationsOp.run(as(EDITOR), { ids, patch: { assigneeId: EDITOR } });
    expect(await notificationTriageOp.run(as(EDITOR), {})).toEqual([]);
    await triageConversationsOp.run(as(EDITOR), { ids, patch: { assigneeId: null } });
    expect(await notificationTriageOp.run(as(COLLEAGUE), {})).toHaveLength(3);
  });

  it("saves the assignment when its notice cannot be written", async () => {
    const [id] = await conversations(1);
    const ports = {
      workLog: { recordActivity: async () => {}, notify: async () => Promise.reject(new Error("down")) },
    };
    const result = await triageConversationsOp.run(as(EDITOR, "editor", { ports }), { ids: [id!], patch: { assigneeId: COLLEAGUE } });
    expect(result.assignments).toHaveLength(1);
  });
});

describe("switches", () => {
  it("resolves the defaults, keeps the other switches, and refuses the locked one", async () => {
    const me = as(COLLEAGUE);
    expect((await getNotificationPreferencesOp.run(me, {})).channels).toMatchObject({
      task_assigned: { inApp: true, email: true },
      alerts: { inApp: true, email: false },
    });
    await setNotificationPreferencesOp.run(me, { event: "alerts", channel: "email", on: true });
    await setNotificationPreferencesOp.run(me, { emailCadence: "daily" });
    expect(await setNotificationPreferencesOp.run(me, { event: "alerts", channel: "inApp", on: false })).toMatchObject({
      channels: { alerts: { inApp: false, email: true } },
      emailCadence: "daily",
    });
    await expect(
      setNotificationPreferencesOp.run(me, { event: "visitor_waiting", channel: "inApp", on: false })
    ).rejects.toThrow("Set yourself to Away");
  });

  it("keeps an email-only notice off the page, the badge, the pulse and mark all read", async () => {
    const me = as(COLLEAGUE);
    await setNotificationPreferencesOp.run(me, { event: "conversation_given", channel: "inApp", on: false });
    const [id] = await conversations(1);
    await triageConversationsOp.run(as(EDITOR), { ids: [id!], patch: { assigneeId: COLLEAGUE } });
    expect(await notificationTriageOp.run(me, {})).toEqual([]);
    expect(await countUnreadNotificationsOp.run(me, {})).toBe(0);
    expect(await notificationPulseOp.run(me, {})).toEqual({ newestId: null });
    // Marked read, it would lose the email its Member asked for.
    expect(await markNotificationsOp.run(me, { all: true, read: true })).toBe(0);
    const [row] = await db.table("memberNotifications").list({ recipientId: COLLEAGUE });
    expect(row).toMatchObject({ inApp: false, readAt: null, emailDueAt: expect.any(String) });
  });
});

describe("the page's read", () => {
  it("joins an Alert, an approval without its arguments, and an Improvement", async () => {
    const me = as(DEMO_MEMBER.userId, "owner");
    const alert = await db.raiseAlert(DEMO_ORG.id, { type: "system", title: "Crawl failed", detail: "" });
    const teammate = await db.table("teammates").insert({ ownerId: EDITOR, organizationId: DEMO_ORG.id, name: "Nora" });
    const [conversationId] = await conversations(1);
    const approval = await db.table("actionApprovals").insert({
      organizationId: DEMO_ORG.id, conversationId: conversationId!, teammateId: teammate.id, requestedBy: null,
      operation: "improvements.create", input: { title: "zebra-quartz" }, label: "Create an improvement",
      reversibility: null, reason: "unsure", backend: null, calibrated: null, confidence: {}, mapVersion: 1,
      expiresAt: new Date(Date.now() + 86_400_000).toISOString(),
    });
    const [improvement] = await db.listImprovements(DEMO_ORG.id);
    await db.table("memberNotifications").insert({
      organizationId: DEMO_ORG.id, recipientId: me.userId, kind: "improvement_assigned",
      improvementId: improvement!.id, projectId: null, taskId: null, actorMemberId: EDITOR,
    });
    const rows = await notificationTriageOp.run(me, {});
    expect(rows.find((row) => row.kind === "alert_raised")).toMatchObject({ alertId: alert.id, subject: "Crawl failed" });
    expect(rows.find((row) => row.kind === "approval_requested")).toMatchObject({
      approvalId: approval.id, subject: "Create an improvement", actorName: teammate.name,
      approval: { status: "pending", requestedBy: null, remote: false },
    });
    expect(rows.find((row) => row.kind === "improvement_assigned")).toMatchObject({ improvementSeq: improvement!.seq });
    expect(JSON.stringify(rows)).not.toContain("zebra-quartz");
    // A Role without the Capability keeps neither the row nor its count.
    const limited = { ...me, capabilities: ["inbox:view" as const] };
    expect((await notificationTriageOp.run(limited, {})).some((row) => row.kind === "alert_raised")).toBe(false);
  });
});
