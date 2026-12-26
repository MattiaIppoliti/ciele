/**
 * What a Member is told about, on which channel, and how a notice reads. Pure:
 * the triggers in 20261228133000_member_notification_events.sql decide who gets
 * a row, and the page, the corner cards and the email all say it through here.
 */
import type { Capability } from "./capabilities";
import type {
  ActionApproval,
  ConversationNotificationKind,
  MemberNotificationKind,
  NotificationChannel,
  NotificationEvent,
  NotificationPreferences,
  WorkMemberNotificationKind,
} from "./types";
import { taskKey } from "./work";

export interface NotificationEventInfo {
  key: NotificationEvent;
  /** The channels it uses until the Member says otherwise. */
  inApp: boolean;
  email: boolean;
  /** Without this Capability the event can never reach the Member. Absent where one Assistant's Role can be enough. */
  capability?: Capability;
  /** The in-app switch cannot be turned off. */
  locked?: boolean;
}

/**
 * Every event with its defaults. `private.notification_channel` repeats the
 * defaults in SQL, and member-notification-events.security.test.ts compares them.
 */
export const NOTIFICATION_EVENTS: readonly NotificationEventInfo[] = [
  // Locked: the row is how an Available operator learns that a Visitor waits.
  { key: "visitor_waiting", inApp: true, email: false, capability: "inbox:operate", locked: true },
  { key: "conversation_given", inApp: true, email: true },
  { key: "target_warning", inApp: true, email: true },
  { key: "mentioned", inApp: true, email: true },
  { key: "task_assigned", inApp: true, email: true },
  { key: "task_commented", inApp: true, email: false },
  { key: "task_updated", inApp: true, email: false },
  { key: "improvement_assigned", inApp: true, email: true, capability: "improvements:view" },
  { key: "improvement_closed", inApp: true, email: true, capability: "improvements:view" },
  { key: "approval_waiting", inApp: true, email: true },
  { key: "alerts", inApp: true, email: false, capability: "alerts:edit" },
  { key: "routine_failed", inApp: true, email: true },
  { key: "export_ready", inApp: true, email: false, capability: "insights:view" },
];

const EVENT_OF_KIND: Record<MemberNotificationKind, NotificationEvent> = {
  conversation_assigned: "visitor_waiting",
  conversation_given: "conversation_given",
  conversation_mentioned: "mentioned",
  response_target_due_soon: "target_warning",
  response_target_missed: "target_warning",
  assigned: "task_assigned",
  mentioned: "mentioned",
  commented: "task_commented",
  status_changed: "task_updated",
  improvement_assigned: "improvement_assigned",
  improvement_closed: "improvement_closed",
  approval_requested: "approval_waiting",
  // A failed Routine's author gets the same kind under `routine_failed`.
  alert_raised: "alerts",
  export_ready: "export_ready",
};

export function notificationEventOf(row: {
  kind: MemberNotificationKind;
  event?: NotificationEvent | null;
}): NotificationEvent {
  return row.event ?? EVENT_OF_KIND[row.kind];
}

/** Whether a Member wants an event on a channel: their switch, else the default. */
export function notificationWants(
  preferences: Pick<NotificationPreferences, "emailAssigned" | "emailMentioned" | "channels"> | null | undefined,
  event: NotificationEvent,
  channel: NotificationChannel
): boolean {
  const info = NOTIFICATION_EVENTS.find((row) => row.key === event)!;
  if (channel === "inApp" && info.locked) return true;
  if (preferences && !preferences.channels && channel === "email") {
    // One migration behind: the two switches there were.
    if (event === "task_assigned") return preferences.emailAssigned;
    if (event === "mentioned") return preferences.emailMentioned;
  }
  const stored = preferences?.channels?.[event]?.[channel === "inApp" ? "in_app" : "email"];
  return typeof stored === "boolean" ? stored : info[channel];
}

const WORK_KINDS: ReadonlySet<string> = new Set<WorkMemberNotificationKind>([
  "assigned",
  "mentioned",
  "commented",
  "status_changed",
]);

/** Whether a notification points at a Task. */
export function isWorkNotification<T extends { kind: MemberNotificationKind }>(
  row: T
): row is Extract<T, { kind: WorkMemberNotificationKind }> {
  return WORK_KINDS.has(row.kind);
}

/** Whether a notification points at a Conversation. */
export function isConversationNotification<T extends { kind: MemberNotificationKind }>(
  row: T
): row is Extract<T, { kind: ConversationNotificationKind }> {
  return row.kind.startsWith("conversation_") || row.kind.startsWith("response_target_");
}

/** What the preview of a stopped action needs, and never its arguments. */
export interface NotificationApproval {
  status: ActionApproval["status"];
  decidedByName: string | null;
  expiresAt: string;
  requestedBy: string | null;
  conversationId: string | null;
  channelId: string | null;
  teammateId: string | null;
  /** The approved action has run. Approved and not run is a run that failed, or is going. */
  ran: boolean;
  /** A remote tool's call: its arguments show in the chat only. */
  remote: boolean;
}

/** The ids of whatever a row points at; at most one of the targets is set. */
export interface NotificationTarget {
  kind: MemberNotificationKind;
  event?: NotificationEvent | null;
  taskId?: string | null;
  conversationId?: string | null;
  responseTargetId?: string | null;
  improvementId?: string | null;
  alertId?: string | null;
  approvalId?: string | null;
  exportJobId?: string | null;
}

/** What a line needs beside the row itself. */
export interface NotificationLineItem extends NotificationTarget {
  actorName: string | null;
  actorTeammateId: string | null;
  project?: { key: string } | null;
  task?: { seq: number } | null;
  /** The second line: a title, an action's label, an export's name. */
  subject?: string;
  improvementSeq?: number;
  targetKind?: "first_reply" | "solve";
}

/** "Ada assigned you WEB-12": what a row, a card and an email all lead with. */
export function notificationLine(item: NotificationLineItem, count = 1): string {
  const who = item.actorName ?? (item.actorTeammateId ? "A Teammate" : "Someone");
  const key = item.project && item.task ? taskKey(item.project.key, item.task.seq) : "a task";
  const improvement = item.improvementSeq ? `IMP-${item.improvementSeq}` : "an improvement";
  const clock = item.targetKind === "solve" ? "Solve time" : "First reply";
  switch (item.kind) {
    case "assigned":
      return `${who} assigned you ${key}`;
    case "mentioned":
      return count > 1 ? `You were mentioned ${count} times on ${key}` : `${who} mentioned you on ${key}`;
    case "commented":
      return count > 1 ? `${count} new comments on ${key}` : `${who} commented on ${key}`;
    case "status_changed":
      return count > 1 ? `${key} changed status ${count} times` : `${who} changed the status of ${key}`;
    case "conversation_assigned":
      return "A Visitor is waiting for you";
    case "conversation_given":
      return `${who} assigned you ${count > 1 ? `${count} conversations` : "a conversation"}`;
    case "conversation_mentioned":
      return count > 1 ? `You were mentioned ${count} times in internal notes` : `${who} mentioned you in an internal note`;
    case "response_target_due_soon":
      return `${clock} is due soon`;
    case "response_target_missed":
      return `${clock} is late`;
    case "improvement_assigned":
      return `${who} assigned you ${improvement}`;
    case "improvement_closed":
      return `${who} marked ${improvement} as done`;
    case "approval_requested":
      return `${who} needs your approval`;
    case "alert_raised":
      return item.event === "routine_failed" ? "Your routine failed" : `Alert: ${item.subject || "something needs attention"}`;
    case "export_ready":
      return "Your export is ready";
  }
}

/**
 * Where a notice leads, as a console path. Null for an approval somebody other
 * than the reader asked for: its card sits in a private chat they cannot open.
 */
export function notificationHref(
  item: NotificationTarget & { routineTeammateId?: string | null; approval?: NotificationApproval },
  viewerId: string,
  count = 1
): string | null {
  if (item.taskId) return `/tasks/${item.taskId}`;
  if (item.conversationId) {
    if (item.kind === "conversation_given" && count > 1) return "/inbox?assignee=me";
    // `notes=1` opens the Details sheet where the notes are not on screen.
    const notes = item.kind === "conversation_mentioned" ? "&notes=1" : "";
    return `/inbox?conversation=${encodeURIComponent(item.conversationId)}${notes}`;
  }
  if (item.improvementId) return `/improvements/${item.improvementId}`;
  if (item.alertId) {
    return item.event === "routine_failed" && item.routineTeammateId
      ? `/teammates/${item.routineTeammateId}/settings`
      : "/alerts";
  }
  if (item.exportJobId) return `/insights/exports?job=${encodeURIComponent(item.exportJobId)}`;
  const approval = item.approval;
  if (!approval || approval.requestedBy !== viewerId) return null;
  if (approval.channelId) return `/teammates/channels/${approval.channelId}`;
  return approval.teammateId && approval.conversationId
    ? `/teammates/${approval.teammateId}?c=${encodeURIComponent(approval.conversationId)}`
    : null;
}

/**
 * Rows that say the same thing, as one line: the same kind and target with the
 * same read time. Conversations one person assigned within one minute are one
 * line too. The newest row stands for the line and keeps its place; `ids` is
 * what an action on the line applies to.
 */
export function collapseNotifications<
  T extends NotificationTarget & { id: string; createdAt: string; readAt: string | null; actorMemberId: string | null },
>(newestFirst: readonly T[]): (T & { ids: string[]; count: number })[] {
  const lines = new Map<string, T & { ids: string[]; count: number }>();
  const conversations = new Map<string, Set<string>>();
  for (const row of newestFirst) {
    const target =
      row.kind === "conversation_given"
        ? `${row.actorMemberId}:${row.createdAt.slice(0, 16)}`
        : (row.taskId ?? row.responseTargetId ?? row.conversationId ?? row.improvementId ?? row.alertId ?? row.approvalId ?? row.exportJobId);
    const key = `${row.kind}:${target}:${row.readAt}`;
    const line = lines.get(key) ?? { ...row, ids: [], count: 0 };
    lines.set(key, line);
    line.ids.push(row.id);
    if (row.kind === "conversation_given") {
      const seen = conversations.get(key) ?? new Set();
      conversations.set(key, seen.add(row.conversationId!));
      line.count = seen.size;
    } else line.count = line.ids.length;
  }
  return [...lines.values()];
}
