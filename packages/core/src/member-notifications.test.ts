import { describe, expect, it } from "vitest";
import {
  NOTIFICATION_EVENTS,
  collapseNotifications,
  notificationEventOf,
  notificationHref,
  notificationLine,
  notificationWants,
  type NotificationLineItem,
} from "./member-notifications";
import { MEMBER_NOTIFICATION_KINDS } from "./types";

const legacy = { emailAssigned: true, emailMentioned: true };
const item = (over: Partial<NotificationLineItem> & Pick<NotificationLineItem, "kind">): NotificationLineItem => ({
  actorName: "Ada",
  actorTeammateId: null,
  project: { key: "WEB" },
  task: { seq: 12 },
  ...over,
});

describe("events", () => {
  it("has a switch for every kind, and a kind or a Routine for every switch", () => {
    const keys = NOTIFICATION_EVENTS.map((event) => event.key);
    const reached = MEMBER_NOTIFICATION_KINDS.map((kind) => notificationEventOf({ kind }));
    expect(reached.every((key) => keys.includes(key))).toBe(true);
    expect(keys.filter((key) => !reached.includes(key))).toEqual(["routine_failed"]);
    expect(notificationEventOf({ kind: "alert_raised", event: "routine_failed" })).toBe("routine_failed");
  });

  it("follows the Member's switch, else the default, and never the locked one", () => {
    expect(notificationWants(null, "task_commented", "email")).toBe(false);
    const prefs = { ...legacy, channels: { task_commented: { email: true }, alerts: { in_app: false }, visitor_waiting: { in_app: false } } };
    expect(notificationWants(prefs, "task_commented", "email")).toBe(true);
    expect(notificationWants(prefs, "alerts", "inApp")).toBe(false);
    expect(notificationWants(prefs, "visitor_waiting", "inApp")).toBe(true);
  });

  it("reads the two old switches one migration behind", () => {
    const prefs = { emailAssigned: false, emailMentioned: true };
    expect(notificationWants(prefs, "task_assigned", "email")).toBe(false);
    expect(notificationWants(prefs, "mentioned", "email")).toBe(true);
    expect(notificationWants(prefs, "task_assigned", "inApp")).toBe(true);
  });
});

describe("lines", () => {
  it.each([
    [item({ kind: "assigned" }), 1, "Ada assigned you WEB-12"],
    [item({ kind: "commented" }), 3, "3 new comments on WEB-12"],
    [item({ kind: "status_changed" }), 3, "WEB-12 changed status 3 times"],
    [item({ kind: "conversation_given" }), 1, "Ada assigned you a conversation"],
    [item({ kind: "conversation_given" }), 12, "Ada assigned you 12 conversations"],
    [item({ kind: "improvement_closed", improvementSeq: 12 }), 1, "Ada marked IMP-12 as done"],
    [item({ kind: "approval_requested", actorName: "Nora", actorTeammateId: "tm" }), 1, "Nora needs your approval"],
    [item({ kind: "approval_requested", actorName: null, actorTeammateId: "tm" }), 1, "A Teammate needs your approval"],
    [item({ kind: "alert_raised", subject: "Crawl failed" }), 1, "Alert: Crawl failed"],
    [item({ kind: "alert_raised", event: "routine_failed", subject: "Crawl failed" }), 1, "Your routine failed"],
    [item({ kind: "response_target_due_soon", targetKind: "first_reply" }), 1, "First reply is due soon"],
    [item({ kind: "response_target_missed", targetKind: "solve" }), 1, "Solve time is late"],
  ])("%#", (row, count, line) => {
    expect(notificationLine(row, count)).toBe(line);
  });
});

describe("links", () => {
  const approval = {
    status: "pending" as const, decidedByName: null, expiresAt: "", requestedBy: "me",
    conversationId: "c1", channelId: null, teammateId: "tm", ran: false, remote: false,
  };
  it.each([
    [{ kind: "assigned" as const, taskId: "t1" }, 1, "/tasks/t1"],
    [{ kind: "conversation_given" as const, conversationId: "c1" }, 1, "/inbox?conversation=c1"],
    [{ kind: "conversation_given" as const, conversationId: "c1" }, 2, "/inbox?assignee=me"],
    [{ kind: "conversation_mentioned" as const, conversationId: "c1" }, 1, "/inbox?conversation=c1&notes=1"],
    [{ kind: "improvement_assigned" as const, improvementId: "i1" }, 1, "/improvements/i1"],
    [{ kind: "alert_raised" as const, alertId: "a1" }, 1, "/alerts"],
    [{ kind: "alert_raised" as const, event: "routine_failed" as const, alertId: "a1", routineTeammateId: "tm" }, 1, "/teammates/tm/settings"],
    [{ kind: "export_ready" as const, exportJobId: "j1" }, 1, "/insights/exports?job=j1"],
    [{ kind: "approval_requested" as const, approvalId: "p1", approval }, 1, "/teammates/tm?c=c1"],
    // An Admin cannot open the author's private chat.
    [{ kind: "approval_requested" as const, approvalId: "p1", approval: { ...approval, requestedBy: null } }, 1, null],
  ])("%#", (target, count, href) => {
    expect(notificationHref(target, "me", count)).toBe(href);
  });
});

describe("collapse", () => {
  const row = (id: string, over: object) => ({
    id, kind: "commented" as const, taskId: "t1", createdAt: "2026-01-01T10:00:00.000Z", readAt: null, actorMemberId: "a", ...over,
  });

  it("joins the same kind, target and read time, and keeps the newest in place", () => {
    const lines = collapseNotifications([
      row("3", {}), row("2", { taskId: "t2" }), row("1", {}), row("0", { readAt: "2026-01-01T11:00:00.000Z" }),
    ]);
    expect(lines.map((line) => [line.id, line.ids, line.count])).toEqual([
      ["3", ["3", "1"], 2],
      ["2", ["2"], 1],
      ["0", ["0"], 1],
    ]);
  });

  it("joins the Conversations one person assigned within a minute, counting each once", () => {
    const given = (id: string, conversationId: string, over = {}) =>
      row(id, { kind: "conversation_given", taskId: null, conversationId, ...over });
    const lines = collapseNotifications([
      given("4", "c1", { createdAt: "2026-01-01T10:05:00.000Z" }),
      given("3", "c1"), given("2", "c2"), given("1", "c1"), given("0", "c3", { actorMemberId: "b" }),
    ]);
    expect(lines.map((line) => [line.ids.length, line.count])).toEqual([[1, 1], [3, 2], [1, 1]]);
  });
});
