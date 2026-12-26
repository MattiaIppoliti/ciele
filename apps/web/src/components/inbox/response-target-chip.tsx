"use client";

import { useEffect } from "react";
import { mostUrgentTarget, type ResponseTarget } from "@agent-hub/core";
import { Badge, Card } from "@agent-hub/ui";
import { listResponseTargetsAction } from "@/app/(admin)/inbox/operator-actions";
import { useDates } from "@/components/date-format-provider";
import { RollInText } from "@/components/motion/roll-in-text";
import { newestTarget, responseTargetChip, responseTargetSummary } from "@/lib/inbox/response-target";
import { startPolling } from "@/lib/poll-loop";

const REFRESH_MS = 60_000;

/** The response clocks as last read, and when: a chip counts from `now`. */
export interface ReadTargets {
  rows: ResponseTarget[];
  now: number;
}

/**
 * Keeps the clocks of the loaded Conversations current: at once when the list
 * or `version` changes, then every minute. It draws nothing, and it is here so
 * the Inbox loads it with the chip.
 */
export function ResponseTargetReader({
  conversationIds,
  version,
  onRead,
}: {
  conversationIds: string[];
  version: number;
  /** A stable setter. */
  onRead: (read: ReadTargets) => void;
}) {
  const key = conversationIds.join(" ");
  useEffect(() => {
    if (!key) return;
    return startPolling(async (signal) => {
      const result = await listResponseTargetsAction(key.split(" ")).catch(() => null);
      if (signal.aborted) return null;
      if (result?.ok) onRead({ rows: result.value, now: Date.now() });
      return REFRESH_MS;
    });
  }, [key, version, onRead]);
  return null;
}

/** The running clock that is due first; nothing when none runs. */
export function ResponseTargetChip({ targets, now }: { targets: ResponseTarget[]; now: number }) {
  const dates = useDates();
  const target = mostUrgentTarget(targets);
  if (!target) return null;
  const { text, tone } = responseTargetChip(target, now, dates.dateTime);
  return (
    <span className="mt-1 flex h-5 items-center">
      <Badge tone={tone}>
        <RollInText text={text} />
      </Badge>
    </span>
  );
}

const ROWS = [
  ["first_reply", "First reply"],
  ["solve", "Solved"],
] as const;

/** The details rail's card, only for a Conversation that has a clock. */
export function ResponseTargetCard({ targets, now }: { targets: ResponseTarget[]; now: number }) {
  const dates = useDates();
  if (targets.length === 0) return null;
  return (
    <Card size="sm" className="gap-3 p-4">
      <h3 className="font-semibold">Response targets</h3>
      {ROWS.map(([kind, label]) => {
        const target = newestTarget(targets, kind);
        return (
          target && (
            <div key={kind} className="min-w-0">
              <p className="text-muted-foreground text-xs">{label}</p>
              <p className="text-sm">
                <RollInText text={responseTargetSummary(target, now, dates.dateTime)} />
              </p>
            </div>
          )
        );
      })}
    </Card>
  );
}
