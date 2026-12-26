"use client";

import { waitLabel, type ConversationMetadata, type StoredMessage } from "@agent-hub/core";
import type { ChatReplyPart } from "@agent-hub/agent/client";
import { Hourglass } from "lucide-react";
import { useDates } from "@/components/date-format-provider";
import { WAIT_TURN_PREFIX } from "@/lib/widget-live";

/** A timed Wait in a transcript: still open, over, or ended before its time. */
export function WaitMarker({
  part,
  pendingWait,
  messages,
}: {
  part: Extract<ChatReplyPart, { type: "wait" }>;
  pendingWait: ConversationMetadata["pendingWait"];
  messages: readonly StoredMessage[];
}) {
  const dates = useDates();
  const { waitId, resumeAt } = part;
  const label = !waitId
    ? `A published flow waits ${waitLabel(part)} here.`
    : messages.some((message) => message.requestId === `${WAIT_TURN_PREFIX}${waitId}`)
      ? `Waited ${waitLabel(part)}`
      : pendingWait?.id === waitId && resumeAt
        ? `Waiting until ${dates.dateTime(resumeAt)}`
        : "Wait stopped";
  return (
    <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
      <Hourglass aria-hidden="true" className="size-3.5" />
      {label}
    </p>
  );
}
