import type { MemberNotificationKind } from "@agent-hub/core";
import { addDays, taskKey } from "@agent-hub/core";
import type { NotificationItem, WorkNotificationItem } from "@ciele/ops";

/**
 * How the Notifications page sorts a Member's Notifications (#1067), pure so
 * it is tested: which tab holds which kinds, and how the list is grouped by
 * age. What a row says is core's `notificationLine`, shared with the emails.
 */

export type NotificationTab = "all" | "mentions" | "assigned" | "comments" | "updates" | "alerts";

export const NOTIFICATION_TABS: { key: NotificationTab; label: string; kinds: MemberNotificationKind[] | null }[] = [
  { key: "all", label: "All", kinds: null },
  { key: "mentions", label: "Mentions", kinds: ["mentioned", "conversation_mentioned"] },
  { key: "assigned", label: "Assigned", kinds: ["assigned", "improvement_assigned", "conversation_assigned", "conversation_given", "approval_requested"] },
  { key: "comments", label: "Comments", kinds: ["commented"] },
  { key: "updates", label: "Updates", kinds: ["status_changed", "improvement_closed", "export_ready"] },
  { key: "alerts", label: "Alerts", kinds: ["alert_raised", "response_target_due_soon", "response_target_missed"] },
];

export function inTab(item: Pick<NotificationItem, "kind">, tab: NotificationTab): boolean {
  const kinds = NOTIFICATION_TABS.find((t) => t.key === tab)?.kinds;
  return !kinds || kinds.includes(item.kind);
}

export function notificationKey(item: Pick<WorkNotificationItem, "project" | "task">): string {
  return taskKey(item.project.key, item.task.seq);
}

/** The second line, when it says more than the first: an Alert's title is in its line, and many Conversations have many titles. */
export function notificationDetail(item: Pick<NotificationItem, "kind" | "event" | "subject"> & { count: number }): string | undefined {
  if (item.kind === "alert_raised" && item.event !== "routine_failed") return undefined;
  if (item.kind === "conversation_given" && item.count > 1) return undefined;
  return item.subject || undefined;
}

/** Where the row's subject lives, for the row's small print. */
export function notificationPlace(item: Pick<NotificationItem, "kind" | "project" | "event">): string {
  if (item.project) return item.project.name;
  switch (item.kind) {
    case "improvement_assigned":
    case "improvement_closed":
      return "Improvements";
    case "approval_requested":
      return "Teammates";
    case "alert_raised":
      return item.event === "routine_failed" ? "Teammates" : "Alerts";
    case "export_ready":
      return "Exports";
    default:
      return "Inbox";
  }
}

export type AgeGroup = "Today" | "Yesterday" | "This week" | "Earlier";

/** Newest first, grouped Today / Yesterday / This week / Earlier by UTC day. */
export function groupByAge<T extends { createdAt: string }>(items: readonly T[], today: string): { title: AgeGroup; items: T[] }[] {
  const yesterday = addDays(today, -1);
  const weekAgo = addDays(today, -7);
  const bucket = (createdAt: string): AgeGroup => {
    const d = createdAt.slice(0, 10);
    if (d >= today) return "Today";
    if (d === yesterday) return "Yesterday";
    if (d > weekAgo) return "This week";
    return "Earlier";
  };
  const order: AgeGroup[] = ["Today", "Yesterday", "This week", "Earlier"];
  const groups = new Map<AgeGroup, T[]>();
  for (const item of [...items].sort((a, b) => b.createdAt.localeCompare(a.createdAt))) {
    const title = bucket(item.createdAt);
    groups.set(title, [...(groups.get(title) ?? []), item]);
  }
  return order.filter((title) => groups.has(title)).map((title) => ({ title, items: groups.get(title)! }));
}
