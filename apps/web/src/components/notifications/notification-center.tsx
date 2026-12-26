"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { collapseNotifications, notificationHref, notificationLine } from "@agent-hub/core";
import type { ChannelMention, NotificationItem } from "@ciele/ops";
import { useFeedback } from "@agent-hub/ui/feedback";
import { NotificationStack } from "@/components/motion/notification-stack";
import {
  isOnPage,
  mentionNotification,
  visibleNotifications,
  workNotification,
} from "@/lib/notifications";
import { startPolling } from "@/lib/poll-loop";
import { notificationDetail } from "@/lib/work/notification-groups";
import { formatCount } from "@/lib/format";

/** Cards the banner shows at once; the rest wait behind the count badge. */
const VISIBLE_LIMIT = 3;
const PULSE_MS = 60_000;

/**
 * The admin shell's bottom-right notification banner. It merges two streams:
 *
 * - **Mentions** that point to a group where this Member was named.
 * - **Work**: unread Member Notifications (#1067) that arrived after the page
 *   loaded. The sidebar badge already counts the older ones, so a card is
 *   news, not a backlog; "View all" opens `/notifications`.
 *
 * Once a minute a visible tab asks whether something newer arrived, and only
 * then reads the shell again. A card steps aside on the page it points to.
 */
export function NotificationCenter({
  mentions = [],
  work = [],
  viewerId,
}: {
  /**
   * Groups where this Member was named and has not read it (#778): one card
   * each, never one per mention. They step aside inside the group they point
   * at, where the transcript is the notification.
   */
  mentions?: ChannelMention[];
  /** Unread Member Notifications, newest first (#1067). */
  work?: NotificationItem[];
  viewerId: string;
}) {
  const router = useRouter();
  const pathname = usePathname();
  const search = useSearchParams().toString();
  const [dismissed, setDismissed] = useState<ReadonlySet<string>>(
    () => new Set(),
  );
  // Rows already there when the shell loaded are the badge's to count.
  const [loadedAt] = useState(() => Date.now());
  const lines = useMemo(
    () => collapseNotifications(work).filter((line) => Date.parse(line.createdAt) >= loadedAt),
    [work, loadedAt],
  );

  // The first answer is the baseline; a different one later is something new.
  useEffect(() => {
    let known: string | null | undefined;
    return startPolling(async (signal) => {
      if (document.hidden) return PULSE_MS;
      const response = await fetch("/api/notifications/pulse", { signal }).catch(() => null);
      // Signed out: nothing more to follow.
      if (signal.aborted || response?.status === 401) return null;
      const pulse = response?.ok
        ? ((await response.json().catch(() => null)) as { newestId: string | null } | null)
        : null;
      if (signal.aborted) return null;
      if (pulse) {
        if (known !== undefined && pulse.newestId !== known) router.refresh();
        known = pulse.newestId;
      }
      return PULSE_MS;
    });
  }, [router]);

  // A notification or mention *arriving* while the page is open gets one
  // `chime` (#817). The initial render is not an arrival, and neither is a
  // re-render that carries the same ids, so the set of seen ids is the whole rule.
  const { play } = useFeedback();
  const seen = useRef<Set<string> | null>(null);
  // The chime is not heard by everyone; this is what a screen reader hears.
  const [announcement, setAnnouncement] = useState("");
  useEffect(() => {
    const ids = [
      // One card per group, so a *new* mention in an already-mentioned group
      // shows as the same card with a newer `at`; the key carries it.
      ...mentions.map((mention) => `mention:${mention.channelId}:${mention.at}`),
      ...lines.map((line) => `work:${line.id}`),
    ];
    if (seen.current === null) {
      seen.current = new Set(ids);
      return;
    }
    const fresh = ids.filter((id) => !seen.current!.has(id));
    seen.current = new Set(ids);
    if (fresh.length === 0) return;
    play("arrive");
    setAnnouncement(
      arrivalAnnouncement({
        mentionCount: fresh.filter((id) => id.startsWith("mention:")).length,
        workCount: fresh.filter((id) => id.startsWith("work:")).length,
      }),
    );
  }, [mentions, lines, play]);

  const items = useMemo(() => {
    // A card pointing at the group you are already reading is noise, and the
    // read marker is about to clear it anyway.
    const mentionItems = mentions
      .filter(
        (mention) => !pathname.startsWith(`/teammates/channels/${mention.channelId}`)
      )
      .map(mentionNotification);
    const workItems = pathname.startsWith("/notifications")
      ? []
      : lines
          .filter((line) => !isOnPage(notificationHref(line, viewerId, line.count), pathname, search))
          .map((line) =>
            workNotification({
              id: line.id,
              kind: line.kind,
              createdAt: line.createdAt,
              text: notificationLine(line, line.count),
              detail: notificationDetail(line),
              excerpt: line.count === 1 ? line.excerpt : null,
              alertType: "alertType" in line ? line.alertType : undefined,
            }),
          );
    return visibleNotifications([...mentionItems, ...workItems], {
      limit: VISIBLE_LIMIT,
      dismissed,
    });
  }, [mentions, lines, viewerId, dismissed, pathname, search]);

  // Mounted before anything arrives: a live region that appears together with
  // its text is not announced.
  const liveRegion = (
    <p role="status" aria-live="polite" className="sr-only">
      {announcement}
    </p>
  );

  if (items.length === 0) return liveRegion;

  const viewAllHref = items.some((item) => item.source === "work") ? "/notifications" : undefined;

  const closeAll = () => {
    setDismissed((current) => {
      const next = new Set(current);
      for (const item of items) next.add(item.id);
      return next;
    });
  };

  return (
    // The dock owns the corner and the right-rail offset (see
    // `notification-dock.tsx`); this is one occupant of it, so all it does here
    // is hold the stack's own width. It still floats over the workspace, hence
    // pointer-events-auto on the stack itself.
    <div className="flex w-full justify-end">
      {liveRegion}
      <NotificationStack
        items={items.map((item) => ({
          id: item.id,
          status: item.status,
          title: item.title,
          description: item.description,
          trailing: item.tag,
        }))}
        // The count badge next to this label already carries the number.
        collapsedLabel={items.length === 1 ? "notification" : "notifications"}
        expandedLabel={viewAllHref ? "View all" : "Dismiss"}
        onViewAll={viewAllHref ? () => router.push(viewAllHref) : closeAll}
        // A real link under the pointer, so Cmd-click and middle-click open
        // the page in a new tab. The keyboard keeps `onViewAll`.
        viewAllHref={viewAllHref}
        onClose={closeAll}
        // On a phone the resting card covered the bottom third of the page,
        // so there it rests as its count and opens on a tap.
        compactBelowSm
        className="pointer-events-auto shadow-strong"
      />
    </div>
  );
}

/** "1 new mention. 2 new notifications", for the polite live region. */
function arrivalAnnouncement({
  mentionCount,
  workCount,
}: {
  mentionCount: number;
  workCount: number;
}): string {
  const parts: string[] = [];
  if (mentionCount > 0) {
    parts.push(
      mentionCount === 1
        ? "1 new mention"
        : `${formatCount(mentionCount)} new mentions`,
    );
  }
  if (workCount > 0) {
    parts.push(
      workCount === 1
        ? "1 new notification"
        : `${formatCount(workCount)} new notifications`,
    );
  }
  return parts.join(". ");
}
