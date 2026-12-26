import type { Alert, MemberNotificationKind } from "@agent-hub/core";

/**
 * The bottom-right notification banner shows new **Member Notifications** and
 * **mentions** that point to unread group messages. This module holds the pure
 * projection and ordering. The banner lives in
 * `components/notifications/notification-center.tsx`.
 */

export type NotificationStatus = "success" | "error" | "warning" | "info";

/**
 * `mention`: somebody named this Member in a group (#778). It does not clear
 * itself, opening the group does. `work`: a Member Notification (#1067).
 */
export type NotificationSource = "mention" | "work";

export interface AppNotification {
  id: string;
  status: NotificationStatus;
  title: string;
  description?: string;
  /** Small right-aligned label on the card (the kind, elapsed time, …). */
  tag?: string;
  /** Epoch ms, newest sorts first. */
  createdAt: number;
  source: NotificationSource;
}

const ALERT_STATUS: Record<Alert["type"], NotificationStatus> = {
  integration: "error",
  provider: "error",
  crawl: "warning",
  ingestion: "warning",
  // A dangling Knowledge Scope answers nothing, but it breaks no pipeline and
  // no credential: it waits for a person to decide what the scope should say.
  knowledge: "warning",
  system: "warning",
};

/**
 * Somebody named this Member in a group, as one card.
 *
 * Keyed by the group and nothing else, which is the whole point: whoever named
 * you and however often, this is one card saying to go and look there. The id
 * therefore stays stable across renders, so dismissing it dismisses the group's
 * card rather than one mention inside it.
 */
export function mentionNotification(mention: {
  channelId: string;
  channelName: string;
  at: string;
}): AppNotification {
  return {
    id: `mention:${mention.channelId}`,
    status: "info",
    title: `You were mentioned in ${mention.channelName}`,
    description: "Open the group to read what was asked.",
    tag: "Group",
    createdAt: Date.parse(mention.at),
    source: "mention",
  };
}

const WORK_TAGS: Record<MemberNotificationKind, string> = {
  assigned: "Assigned",
  conversation_assigned: "Waiting Visitor",
  conversation_given: "Assigned",
  response_target_due_soon: "Due soon",
  response_target_missed: "Late",
  mentioned: "Mention",
  conversation_mentioned: "Mention",
  commented: "Comment",
  status_changed: "Update",
  improvement_assigned: "Assigned",
  improvement_closed: "Update",
  approval_requested: "Approval",
  alert_raised: "Alert",
  export_ready: "Export",
};

interface WorkCardInput {
  id: string;
  kind: MemberNotificationKind;
  createdAt: string;
  /** "Ada assigned you WEB-12", from core's `notificationLine`. */
  text: string;
  /** The second line, when it adds something to the first. */
  detail?: string;
  excerpt: string | null;
  alertType?: Alert["type"];
}

function workStatus({ kind, alertType }: Pick<WorkCardInput, "kind" | "alertType">): NotificationStatus {
  if (alertType) return ALERT_STATUS[alertType];
  if (kind === "response_target_missed") return "error";
  return kind === "response_target_due_soon" ? "warning" : "info";
}

/**
 * Member Notifications (#1067), one card per line of the Notifications page,
 * keyed by the line's newest row, so marking it read there is what clears it.
 */
export function workNotification(item: WorkCardInput): AppNotification {
  return {
    id: `work:${item.id}`,
    status: workStatus(item),
    title: item.text,
    description: item.excerpt ? `“${item.excerpt}”` : item.detail,
    tag: WORK_TAGS[item.kind],
    createdAt: Date.parse(item.createdAt),
    source: "work",
  };
}

/**
 * Whether a card's link is the page already open: the same path, and every
 * query the link names. `notes` only opens a sheet on that page.
 */
export function isOnPage(href: string | null, pathname: string, search: string): boolean {
  if (!href) return false;
  const [path, query] = href.split("?");
  if (path !== pathname) return false;
  const here = new URLSearchParams(search);
  return [...new URLSearchParams(query)].every(([key, value]) => key === "notes" || here.get(key) === value);
}

/** The cards the banner renders: newest first, dismissed ids dropped, capped at `limit`. */
export function visibleNotifications(
  notifications: AppNotification[],
  { limit, dismissed }: { limit: number; dismissed?: ReadonlySet<string> },
): AppNotification[] {
  return notifications
    .filter((n) => !dismissed?.has(n.id))
    .slice()
    .sort((a, b) => b.createdAt - a.createdAt)
    .slice(0, limit);
}
