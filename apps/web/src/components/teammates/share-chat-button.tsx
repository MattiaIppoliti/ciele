"use client";

import { useState } from "react";
import dynamic from "next/dynamic";
import { Link2, Share } from "lucide-react";
import type { ConversationShare, Teammate } from "@agent-hub/core";
import { Button, Hint } from "@agent-hub/ui";

const ShareChatDialog = dynamic(
  () => import("@/components/teammates/share-chat-dialog").then((module) => module.ShareChatDialog),
  { loading: () => null },
);

export interface ShareChatProps {
  teammate: Pick<Teammate, "id" | "visibility">;
  organizationName: string;
  conversationId: string;
  /** The active link, or null. */
  share: ConversationShare | null;
  /** The chat went on after it was shared. */
  hasNewerMessages: boolean;
  onChange: (share: ConversationShare | null) => void;
}

/** The chat header's share control. The dialog loads when it is asked for. */
export function ShareChatButton({ busy, ...props }: ShareChatProps & { busy: boolean }) {
  const [open, setOpen] = useState(false);
  const label = props.share ? "Chat shared" : "Share chat";
  return (
    <>
      <Hint label={label}>
        <Button
          variant="ghost"
          size="icon"
          aria-label={label}
          aria-haspopup="dialog"
          disabled={busy}
          onClick={() => setOpen(true)}
        >
          {props.share ? <Link2 className="text-primary size-4" /> : <Share className="text-primary size-4" />}
        </Button>
      </Hint>
      {open && <ShareChatDialog {...props} onClose={() => setOpen(false)} />}
    </>
  );
}
