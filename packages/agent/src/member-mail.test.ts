import { beforeEach, expect, it, vi } from "vitest";
import type { NotificationChannels } from "@agent-hub/core";
import { DEMO_ORG, getMockDb, resetMockDb } from "@agent-hub/db";
import type { EmailDelivery, EmailMessage } from "./email";
import { runDueJobs } from "./jobs";

const db = getMockDb();
const organizationId = DEMO_ORG.id;
const MEMBER = "u-andrea";
const TO = "andrea.bell@example.com";
const transport = vi.fn<(message: EmailMessage, options?: { idempotencyKey?: string }) => Promise<EmailDelivery>>();
const deliver = (now = new Date()) => runDueJobs({ db, emailTransport: transport }, { kinds: ["deliver_member_mail"], limit: 10, now });
/** When the second email of the window is due. */
const later = () => new Date(Date.now() + 20 * 60_000);
const rows = () => db.table("memberNotifications").list({ recipientId: MEMBER });

let assign: (title: string) => Promise<string>;

beforeEach(async () => {
  resetMockDb();
  transport.mockReset().mockResolvedValue({ delivered: true });
  const project = await db.table("projects").insert({ organizationId, name: "Website", key: "WEB", createdBy: "u-martina" });
  let seq = 0;
  assign = async (title) => {
    const task = await db.table("tasks").insert({ organizationId, projectId: project.id, seq: ++seq, title, rank: "a", createdBy: "u-martina" });
    return (await db.table("memberNotifications").insert({
      organizationId, recipientId: MEMBER, kind: "assigned", projectId: project.id, taskId: task.id, actorMemberId: "u-martina",
    })).id;
  };
});

const setChannels = (channels: NotificationChannels) =>
  db.table("notificationPreferences").insert({ organizationId, userId: MEMBER, channels });

it("sends one notice under its own subject, once", async () => {
  await assign("Fix the footer");
  await deliver();
  await deliver(later());
  expect(transport).toHaveBeenCalledTimes(1);
  const [message, options] = transport.mock.calls[0]!;
  expect(message).toMatchObject({ to: TO, subject: "WEB-1 was assigned to you: Fix the footer" });
  expect(message.body).toMatch(/assigned WEB-1 \("Fix the footer"\) to you\.\n\nOpen the task: .*\/tasks\//);
  expect(options?.idempotencyKey).toMatch(/^member-mail:.*:first:[0-9a-f]{16}$/);
  expect((await rows())[0]?.emailedAt).toBeTruthy();
});

it("bundles what follows, without what was read in the meantime", async () => {
  await assign("One");
  await deliver();
  const [, read] = [await assign("Two"), await assign("Three"), await assign("Four")];
  await db.table("memberNotifications").update(read!, { readAt: new Date().toISOString() });
  await deliver();
  expect(transport).toHaveBeenCalledTimes(1);
  await deliver(later());
  expect(transport).toHaveBeenCalledTimes(2);
  const [message] = transport.mock.calls[1]!;
  expect(message.subject).toBe("2 new notifications in Ciele");
  expect(message.body).toContain("assigned you WEB-4: Four\n");
  expect(message.body).not.toContain("Three");
  expect(message.body).toMatch(/Open notifications: .*\/notifications$/);
  expect((await rows()).every((row) => row.emailedAt)).toBe(true);
});

it("sends nothing once the switch is off, and does not catch up when it is on again", async () => {
  await assign("One");
  const prefs = await setChannels({ task_assigned: { email: false } });
  await deliver();
  expect(transport).not.toHaveBeenCalled();
  await db.table("notificationPreferences").update(prefs.id, { channels: {} });
  await assign("Two");
  await deliver(later());
  expect(transport).toHaveBeenCalledTimes(1);
  expect(transport.mock.calls[0]![0].subject).toContain("Two");
});

it("sends nothing to a former Member, or about something the Member can no longer open", async () => {
  const assistant = await db.createAssistant(organizationId, { title: "A" });
  const conversation = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "v", title: "Visitor words" });
  await db.table("memberNotifications").insert({
    organizationId, recipientId: MEMBER, kind: "conversation_given", conversationId: conversation.id, projectId: null, taskId: null,
  });
  await db.table("memberNotifications").insert({
    organizationId, recipientId: "gone", kind: "conversation_given", conversationId: conversation.id, projectId: null, taskId: null,
  });
  await db.setAssistantAccess(assistant.id, MEMBER, "denied");
  await deliver();
  expect(transport).not.toHaveBeenCalled();
});

it("says nothing a Visitor wrote", async () => {
  const assistant = await db.createAssistant(organizationId, { title: "A" });
  const conversation = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "v", title: "Visitor words" });
  for (let at = 0; at < 2; at += 1) {
    await db.table("memberNotifications").insert({
      organizationId, recipientId: MEMBER, kind: "conversation_given", conversationId: conversation.id, projectId: null, taskId: null,
      actorMemberId: "u-martina",
    });
    if (at === 0) await deliver();
  }
  await assign("One");
  await deliver(later());
  expect(transport).toHaveBeenCalledTimes(2);
  expect(transport.mock.calls[0]![0].body).toContain(`/inbox?conversation=${conversation.id}`);
  expect(JSON.stringify(transport.mock.calls)).not.toContain("Visitor words");
});

it("tries again after a failed send with the same key, and gives up quietly without a transport", async () => {
  await assign("One");
  transport.mockResolvedValueOnce({ delivered: false, reason: "send_failed" });
  await deliver();
  expect((await rows())[0]?.emailedAt).toBeNull();
  await deliver(later());
  expect(transport.mock.calls[0]![1]).toEqual(transport.mock.calls[1]![1]);
  expect((await rows())[0]?.emailedAt).toBeTruthy();
  await deliver(later());
  expect(transport).toHaveBeenCalledTimes(2);

  await assign("Two");
  transport.mockResolvedValueOnce({ delivered: false, reason: "not_configured" });
  expect(await deliver(later())).toMatchObject({ succeeded: 1, retried: 0 });
  expect((await rows()).every((row) => row.emailedAt)).toBe(true);
});

it("collects a day's notices for whoever asked for one email a day", async () => {
  await db.table("notificationPreferences").insert({ organizationId, userId: MEMBER, channels: {}, emailCadence: "daily" });
  await assign("One");
  await assign("Two");
  await deliver();
  expect(transport).not.toHaveBeenCalled();
  await deliver(new Date(Date.now() + 86_400_000));
  expect(transport).toHaveBeenCalledTimes(1);
  expect(transport.mock.calls[0]![0].subject).toBe("2 new notifications in Ciele");
});
