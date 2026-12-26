"use client";

import { useEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { OperatorStatus } from "@agent-hub/core";
import { Button } from "@agent-hub/ui";
import { RollInText } from "@/components/motion/roll-in-text";
import {
  hasNewAssignment,
  renewOperatorPresence,
  shouldRefreshSidebar,
  type SidebarCounts,
} from "@/lib/operator-presence";
import { startPolling } from "@/lib/poll-loop";
import { toast } from "@/lib/toast";
import { setOperatorStatusAction } from "@/app/(admin)/inbox/operator-actions";

/** Keep the Available lease alive while the authenticated console is open. */
const PRESENCE_HEARTBEAT_MS = 15_000;

/**
 * An operator's Available/Away switch in the console shell (#1084). Stored
 * server-side, so it survives a reload; signing out sets Away. Shown only to
 * Members who may answer Visitors. While Available it renews a short lease on
 * any console page, and refreshes the shell when an assignment notice arrived
 * or a sidebar badge is no longer the number it shows.
 *
 * Nothing here calls a Server Action on its own. The status it opens with is
 * read by the layout and handed down, and the heartbeat is a request to a
 * route handler (`lib/operator-presence.ts` says why). The one action left is
 * the click.
 */
export function OperatorStatusToggle({
  memberId,
  initialStatus,
  sidebarCounts,
}: {
  memberId: string;
  /** Read with the shell. Null when that read failed: no switch is shown. */
  initialStatus: OperatorStatus | null;
  /** The badges the shell rendered with; a new promise after each refresh. */
  sidebarCounts: Promise<SidebarCounts> | null;
}) {
  const router = useRouter();
  const seen = useRef(new Set<string>());
  // In a ref, so a refreshed shell does not restart the heartbeat.
  const shownCounts = useRef(sidebarCounts);
  useEffect(() => {
    shownCounts.current = sidebarCounts;
  }, [sidebarCounts]);
  const askedCounts = useRef<SidebarCounts | null>(null);
  const [status, setStatus] = useState<OperatorStatus | null>(initialStatus);
  const [reconnecting, setReconnecting] = useState(false);
  const [isPending, startTransition] = useTransition();

  // Durable assignment notices arrive through the Member notification inbox.
  // This heartbeat never revives an explicit Away status.
  useEffect(() => {
    if (status !== "available") return;
    return startPolling(async (signal) => {
      const presence = await renewOperatorPresence(signal);
      if (signal.aborted) return null;
      if (!presence) {
        setReconnecting(true);
        return PRESENCE_HEARTBEAT_MS;
      }
      setReconnecting(false);
      if (presence.status !== "available") { setStatus("away"); return null; }
      const shown = await Promise.resolve(shownCounts.current).catch(() => null);
      if (signal.aborted) return null;
      const assigned =
        presence.notificationIds !== null && hasNewAssignment(seen.current, presence.notificationIds);
      if (presence.notificationIds) seen.current = new Set(presence.notificationIds);
      const moved = shouldRefreshSidebar({ shown, asked: askedCounts.current, current: presence.counts });
      if (assigned || moved) {
        askedCounts.current = presence.counts;
        router.refresh();
      }
      return PRESENCE_HEARTBEAT_MS;
    });
  }, [status, memberId, router]);

  if (!status) return null;
  const available = status === "available";

  return (
    <Button
      variant="outline"
      size="sm"
      disabled={isPending}
      aria-pressed={available}
      title={available ? "You receive waiting Visitors. Select to go Away." : "Select to receive waiting Visitors."}
      onClick={() =>
        startTransition(async () => {
          const next: OperatorStatus = available ? "away" : "available";
          const result = await setOperatorStatusAction(next);
          if (!result.ok) {
            toast.error(result.error);
            return;
          }
          setReconnecting(false);
          setStatus(result.value);
        })
      }
    >
      <span
        aria-hidden
        className={`size-2 rounded-full ${available ? "bg-emerald-500" : "bg-muted-foreground/50"}`}
      />
      <RollInText text={reconnecting ? "Reconnecting…" : available ? "Available" : "Away"} />
    </Button>
  );
}
