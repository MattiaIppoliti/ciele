import { cache } from "react";
import { countUnreadNotificationsOp, listChannelMentionsOp, listWaitingConversationsOp } from "@ciele/ops";
import type { SidebarCounts } from "@/lib/operator-presence";
import { runOperation } from "@/lib/operations";

/**
 * The reads behind the console shell's badges, once per request: the sidebar,
 * the notification stack and the operator switch ask for the same ones from
 * separate Suspense boundaries, and `cache()` is what keeps that one read.
 * In a route handler there is no request cache, and each call reads.
 */

/** Groups where somebody named this Member (#778). */
export const channelMentions = cache(() => runOperation(listChannelMentionsOp, {}));

/** Visitors waiting for a person (#1083). */
export const waitingConversations = cache(() => runOperation(listWaitingConversationsOp, {}));

/** Unread Member Notifications (#1067). */
export const unreadNotificationCount = cache(() => runOperation(countUnreadNotificationsOp, {}));

/**
 * The counts as one value, for the presence heartbeat to compare. The layout
 * reads them with the shell and the heartbeat reads them again, through this
 * one function, so the two cannot count different things. A failed read is
 * null, which is never a change.
 */
export async function readSidebarCounts(activeAlertCount: () => Promise<number>): Promise<SidebarCounts> {
  const [waiting, alerts, mentions, notifications] = await Promise.all([
    waitingConversations().then((rows) => rows.length, () => null),
    activeAlertCount().catch(() => null),
    channelMentions().then((rows) => rows.length, () => null),
    unreadNotificationCount().catch(() => null),
  ]);
  return { waiting, alerts, mentions, notifications };
}
