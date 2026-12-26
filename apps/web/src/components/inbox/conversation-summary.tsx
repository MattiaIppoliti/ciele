"use client";

import { useEffect, useRef, useState, type ReactNode } from "react";
import {
  canSummarizeConversation,
  isSummaryOutOfDate,
  type ConversationSummary,
  type StoredMessage,
} from "@agent-hub/core";
import { Badge, Button } from "@agent-hub/ui";
import { useDates } from "@/components/date-format-provider";
import { RollInText } from "@/components/motion/roll-in-text";

const FAILED = "Could not write the summary. Try again.";

/**
 * The Conversation Summary above an Inbox transcript: written only when a
 * Member asks, offered again only once newer messages arrived. Mount it keyed
 * by Conversation, with the transcript already loaded.
 */
export function ConversationSummaryCard({
  conversationId,
  messages,
  initialSummary,
  canSummarize,
  openAction,
  children,
}: {
  conversationId: string;
  messages: StoredMessage[];
  initialSummary: ConversationSummary | null;
  canSummarize: boolean;
  /** What a reader can do with the "Still open" text, drawn under it. */
  openAction?: (open: string) => ReactNode;
  /** Another action beside the summary's own button. */
  children?: ReactNode;
}) {
  const dates = useDates();
  const [summary, setSummary] = useState(initialSummary);
  const [writing, setWriting] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const outOfDate = summary !== null && isSummaryOutOfDate(summary, messages);
  const offered =
    canSummarize && (summary === null || outOfDate) && canSummarizeConversation(messages);
  if (!summary && !offered && !children) return null;

  async function write() {
    const controller = new AbortController();
    request.current = controller;
    setWriting(true);
    setError(null);
    let next: ConversationSummary | null = null;
    let failure = FAILED;
    try {
      const response = await fetch(
        `/api/inbox/conversations/${encodeURIComponent(conversationId)}/summary`,
        { method: "POST", signal: controller.signal }
      );
      // A gateway timeout answers HTML, not our JSON.
      const body = (await response.json().catch(() => null)) as {
        summary?: ConversationSummary;
        error?: string;
      } | null;
      if (response.ok && body?.summary) next = body.summary;
      else failure = body?.error ?? FAILED;
    } catch {
      failure = "Check your connection, then try again.";
    }
    if (controller.signal.aborted) return;
    setWriting(false);
    if (next) setSummary(next);
    else setError(failure);
  }

  return (
    <section aria-label="Summary" className="space-y-3">
      {summary && (
        <div className="space-y-3 rounded-xl border px-4 py-3">
          <div className="flex items-center gap-2">
            <h3 className="text-sm font-medium">Summary</h3>
            {outOfDate && <Badge tone="amber">Out of date</Badge>}
          </div>
          <dl className="space-y-2 text-sm">
            {(
              [
                ["What the Visitor wants", summary.wants],
                ["What was answered", summary.answered || "Not answered yet"],
                ["Still open", summary.open || "Nothing open", summary.open && openAction?.(summary.open)],
              ] as [string, string, ReactNode?][]
            ).map(([label, value, action]) => (
              <div key={label}>
                <dt className="text-muted-foreground text-xs font-medium">{label}</dt>
                <dd className="leading-relaxed break-words whitespace-pre-wrap">{value}</dd>
                {action && <dd className="mt-2">{action}</dd>}
              </div>
            ))}
          </dl>
          <p className="text-muted-foreground text-xs">
            Written by AI on {dates.dateTime(summary.generatedAt)}
            {summary.partial && ". This conversation is long. The summary skips part of the middle."}
          </p>
          {outOfDate && (
            <p className="text-muted-foreground text-xs">
              New messages arrived after this summary was written.
            </p>
          )}
        </div>
      )}
      {(offered || children) && (
        <div className="flex flex-wrap gap-2">
          {offered && (
            <Button type="button" variant="outline" size="sm" disabled={writing} onClick={() => void write()}>
              <RollInText
                text={writing ? "Writing summary…" : summary ? "Refresh summary" : "Summarize conversation"}
              />
            </Button>
          )}
          {children}
        </div>
      )}
      <p role="status" className="sr-only">
        {writing ? "Writing summary…" : ""}
      </p>
      {error && (
        <p role="alert" className="text-destructive text-sm">
          {error}
        </p>
      )}
    </section>
  );
}
