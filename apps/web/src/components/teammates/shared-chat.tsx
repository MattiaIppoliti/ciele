"use client";

import Link from "next/link";
import type { SharedChat as SharedChatData } from "@ciele/ops";
import { isCieleAi } from "@agent-hub/core";
import { Button } from "@agent-hub/ui";
import { MessageScroller } from "@/components/agents/message";
import { ChatThread, type ChatMsg } from "@/components/chat/chat-thread";
import { chatMessagesFromStored } from "@/components/chat/stored-messages";
import { useDates } from "@/components/date-format-provider";
import { TeammateAvatar } from "@/components/teammates/teammate-avatar";
import { sharedChatRows } from "@/lib/teammates/shared-chat";

/** A colleague's chat, read through its link: the words and no composer. */
export function SharedChat({ chat }: { chat: SharedChatData }) {
  const dates = useDates();
  const { teammate, ownerName } = chat;
  const messages = sharedChatRows(chat.messages).flatMap((row): ChatMsg[] => {
    if (row.kind === "omitted") return [{ role: "notice", id: row.id, text: "An action in this reply is not shown." }];
    return chatMessagesFromStored([row.message]).map((message) =>
      message.role === "user" ? { ...message, author: { name: ownerName, avatarSeed: ownerName } } : message,
    );
  });
  return (
    <div className="mx-auto flex h-full min-h-0 w-full max-w-3xl flex-col px-4 py-4 sm:px-5">
      <article aria-label="Shared chat" className="bg-card flex min-h-0 flex-1 flex-col overflow-hidden rounded-xl border">
        <header className="flex shrink-0 items-center gap-3 border-b px-4 py-3">
          <TeammateAvatar teammate={teammate} className="size-10 shrink-0" />
          <div className="min-w-0 flex-1">
            <h2 className="truncate text-base font-semibold">{chat.title || "Untitled conversation"}</h2>
            <p className="text-muted-foreground text-sm [overflow-wrap:anywhere]">
              {teammate.name} · Shared by {ownerName}, {dates.day(chat.sharedAt)}
            </p>
          </div>
        </header>
        <MessageScroller className="min-h-0 flex-1" viewportClassName="px-4 py-5" contentClassName="space-y-4">
          {chat.messagesDeletedThrough && (
            <p role="note" className="text-muted-foreground rounded-xl border border-dashed px-4 py-3 text-center text-sm">
              Earlier messages were deleted by this organization&apos;s data retention policy.
            </p>
          )}
          <ChatThread messages={messages} pending={false} />
        </MessageScroller>
        <footer className="flex shrink-0 flex-wrap items-center justify-between gap-3 border-t px-4 py-3">
          <p className="text-muted-foreground min-w-0 flex-1 basis-64 text-sm">
            This is a read only copy of the chat up to {dates.day(chat.sharedThrough)}. Sources you cannot open are left out.
          </p>
          {!teammate.retired && (
            <Button
              variant="secondary"
              size="sm"
              render={<Link href={isCieleAi(teammate) ? "/teammates" : `/teammates/${teammate.id}`} />}
            >
              Start your own chat with {teammate.name}
            </Button>
          )}
        </footer>
      </article>
    </div>
  );
}
