"use client";

import { ChevronLeft, Link2, MessageSquareDashed } from "lucide-react";
import { Button, Hint } from "@agent-hub/ui";
import { EmptyState } from "@/components/ui/empty-state";
import { copyToClipboard } from "@/lib/clipboard";

/** Copies the Conversation's own address, without the filters around it. */
export function CopyConversationLink({ href }: { href: string }) {
  return (
    <Hint label="Copy link">
      <Button
        variant="ghost"
        size="icon-sm"
        aria-label="Copy link"
        onClick={() => void copyToClipboard(new URL(href, window.location.origin).toString(), "Link copied")}
      >
        <Link2 className="size-4" />
      </Button>
    </Hint>
  );
}

/** What a link to a Conversation shows when this Member cannot open it. */
export function ConversationUnavailable({ onBack }: { onBack: () => void }) {
  return (
    <EmptyState
      className="h-full justify-center"
      icon={<MessageSquareDashed size={24} />}
      title="This conversation is not available"
      description="It was deleted, or you do not have access to its assistant."
      action={
        <Button variant="outline" size="sm" className="lg:hidden" onClick={onBack}>
          <ChevronLeft className="size-4" /> All conversations
        </Button>
      }
    />
  );
}
