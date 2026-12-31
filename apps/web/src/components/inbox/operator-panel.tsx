"use client";

import { useEffect, useRef, useState } from "react";
import type { Conversation, ConversationOperator, StoredMessage } from "@agent-hub/core";
import { conversationPresenceSentence, effectiveOperatorState } from "@agent-hub/core";
import { Button } from "@agent-hub/ui";
import { Headphones } from "lucide-react";
import { toast } from "@/lib/toast";
import { bottomBarRef } from "@/components/shell/bottom-bar";
import { RollInText } from "@/components/motion/roll-in-text";
import {
  readConversationLiveAction,
  releaseConversationAction,
  replyToConversationAction,
  takeOverConversationAction,
} from "@/app/(admin)/inbox/operator-actions";
import { startPolling } from "@/lib/poll-loop";
import { LIVE_POLL_MS } from "@/lib/widget-live";
import { answeringLine, correspondentOf, type ReadEmails } from "@/lib/inbox/email";
import { usePresence } from "@/lib/presence/use-presence";
import { ReplyBox } from "@/components/inbox/reply-box";

/** A call that never reached the server. Without it the buttons stay disabled. */
const UNREACHABLE = { ok: false as const, error: "Check your connection, then try again." };

/**
 * Answering a Visitor from the Inbox (#1082): Take over, a reply box while you
 * hold the Conversation, and Release. While the Conversation is held or
 * waiting it polls for what the Visitor writes, and hands new messages to the
 * transcript through `onMessages`.
 */
export function OperatorPanel({
  conversationId,
  canOperate,
  currentUserId,
  onMessages,
  onOperator,
  onConversation,
  byEmail,
  emails,
}: {
  conversationId: string;
  canOperate: boolean;
  currentUserId: string;
  onMessages: (messages: StoredMessage[]) => void;
  /** A stable setter: who answers, as this panel last read it. */
  onOperator: (conversationId: string, operator: ConversationOperator | null) => void;
  /** What a takeover or a release left, which also changes the triage. */
  onConversation: (conversation: Conversation) => void;
  /** The Conversation came by email, so a reply leaves as one. */
  byEmail: boolean;
  emails: ReadEmails | null;
}) {
  const [operator, setOperator] = useState<ConversationOperator | null>(null);
  const [busy, setBusy] = useState(false);
  const cursor = useRef(new Date().toISOString());
  const onMessagesRef = useRef(onMessages);
  useEffect(() => {
    onMessagesRef.current = onMessages;
  }, [onMessages]);

  useEffect(() => onOperator(conversationId, operator), [conversationId, operator, onOperator]);

  const company = conversationPresenceSentence(usePresence("conversation", conversationId));
  const state = effectiveOperatorState(operator, new Date());
  const holdsIt = state === "held" && operator?.memberId === currentUserId;

  // A new Conversation starts its own cursor, a little in the past so a clock
  // ahead of the server's never skips a message; the transcript de-duplicates.
  useEffect(() => {
    cursor.current = new Date(Date.now() - 120_000).toISOString();
  }, [conversationId]);

  // First read, then a poll while somebody answers it or is awaited.
  useEffect(() => {
    // What this effect started from; a failed read keeps it, so one lost
    // request never ends the poll while somebody waits for an answer.
    let live = state;
    return startPolling(async (signal) => {
      const result = await readConversationLiveAction(conversationId, cursor.current).catch(() => null);
      if (signal.aborted) return null;
      if (result?.ok) {
        setOperator(result.value.operator ?? null);
        const latest = result.value.messages.at(-1)?.createdAt;
        if (latest) cursor.current = latest;
        if (result.value.messages.length > 0) onMessagesRef.current(result.value.messages);
        live = effectiveOperatorState(result.value.operator, new Date());
      }
      return live === "ai" ? null : LIVE_POLL_MS;
    });
  }, [conversationId, state]);

  async function takeOver() {
    setBusy(true);
    const result = await takeOverConversationAction(conversationId).catch(() => UNREACHABLE);
    setBusy(false);
    if (!result.ok) return void toast.error(result.error);
    setOperator(result.value.conversation.operator ?? null);
    onConversation(result.value.conversation);
    onMessagesRef.current([result.value.line]);
  }

  async function release() {
    setBusy(true);
    const result = await releaseConversationAction(conversationId).catch(() => UNREACHABLE);
    setBusy(false);
    if (!result.ok) return void toast.error(result.error);
    setOperator(result.value.conversation.operator ?? null);
    onConversation(result.value.conversation);
    onMessagesRef.current([result.value.line]);
  }

  async function send(text: string): Promise<boolean> {
    setBusy(true);
    const result = await replyToConversationAction(conversationId, text).catch(() => UNREACHABLE);
    setBusy(false);
    if (!result.ok) {
      toast.error(result.error);
      return false;
    }
    onMessagesRef.current([result.value]);
    // The text is saved either way; the message below offers Try again.
    if (result.value.emailStatus === "failed") toast.error("Your reply is saved, but it was not sent.");
    return true;
  }

  if (!operator) return null;

  const read = byEmail && emails?.conversationId === conversationId ? emails : null;
  const correspondent = correspondentOf(read);
  const emailNote =
    read &&
    (read.canSend
      ? `Sent by email${correspondent ? ` to ${correspondent}` : ""}.`
      : "Email is not set up here, so a reply cannot be sent.");

  return (
    // A sticky bottom bar: it publishes its height, or the notification banner
    // sits on Take over and Release.
    <div ref={bottomBarRef} className="bg-background sticky bottom-0 space-y-2 border-t px-4 py-3">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <Headphones className="text-muted-foreground size-4" aria-hidden />
        <span className="text-muted-foreground min-w-0 flex-1">
          <RollInText
            text={
              byEmail
                ? answeringLine(state, holdsIt, operator.memberName)
                : state === "held"
                  ? holdsIt
                    ? "You are answering this conversation. The assistant is paused."
                    : `${operator.memberName ?? "A Member"} is answering this conversation.`
                  : state === "waiting"
                    ? "The Visitor is waiting for a person."
                    : "The assistant is answering this conversation."
            }
          />
        </span>
        {canOperate && state !== "held" && (
          <Button variant="primary" size="sm" type="button" disabled={busy} onClick={() => void takeOver()}>
            Take over
          </Button>
        )}
        {canOperate && holdsIt && (
          <Button variant="outline" size="sm" type="button" disabled={busy} onClick={() => void release()}>
            Release
          </Button>
        )}
      </div>
      {company && (
        <p className="text-muted-foreground text-xs">
          <RollInText text={company} />
        </p>
      )}
      {holdsIt && (
        <ReplyBox conversationId={conversationId} busy={busy} onSend={send} />
      )}
      {holdsIt && emailNote && <p className="text-muted-foreground text-xs">{emailNote}</p>}
    </div>
  );
}
