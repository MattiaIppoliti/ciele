"use client";

import { useState } from "react";
import { ExternalLink } from "lucide-react";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogSection,
  DialogTitle,
  Input,
} from "@agent-hub/ui";
import {
  createChatShareAction,
  deleteChatShareAction,
  refreshChatShareAction,
} from "@/app/(admin)/teammates/actions";
import { useDates } from "@/components/date-format-provider";
import type { ShareChatProps } from "@/components/teammates/share-chat-button";
import { actionErrorMessage } from "@/lib/action-error";
import { copyToClipboard } from "@/lib/clipboard";
import { toast } from "@/lib/toast";

const shareUrl = (id: string) => new URL(`/teammates/shared/${id}`, window.location.origin).toString();

/** Makes, shows and stops the link to one of the Member's own chats. */
export function ShareChatDialog({
  teammate,
  organizationName,
  conversationId,
  share,
  hasNewerMessages,
  onChange,
  onClose,
}: ShareChatProps & { onClose: () => void }) {
  const dates = useDates();
  const [pending, setPending] = useState<"create" | "refresh" | "stop" | null>(null);
  const chat = { id: teammate.id, conversationId };
  const isPrivate = teammate.visibility !== "org";

  async function run(step: NonNullable<typeof pending>, work: () => Promise<void>, failure: string) {
    if (pending) return;
    setPending(step);
    try {
      await work();
    } catch (error) {
      toast.error(actionErrorMessage(error, failure));
    } finally {
      setPending(null);
    }
  }

  const create = () =>
    run(
      "create",
      async () => {
        const created = await createChatShareAction(chat);
        onChange(created);
        await copyToClipboard(shareUrl(created.id), "Link copied", "The link is ready. Copy it from the field.");
      },
      "Could not share this chat. Try again.",
    );
  const refresh = () =>
    run(
      "refresh",
      async () => {
        onChange(await refreshChatShareAction(chat));
        toast.success("Newer messages shared");
      },
      "Could not share the newer messages. Try again.",
    );
  const stop = () =>
    run(
      "stop",
      async () => {
        await deleteChatShareAction(chat);
        onChange(null);
        toast.success("The link no longer works");
      },
      "Could not stop sharing. Try again.",
    );

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>Share this chat</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogSection>
            <p className="text-sm">
              Anyone in {organizationName} who has the link and can see Teammates can read this chat. They cannot reply or
              change it.
            </p>
            <p className="text-muted-foreground text-sm">
              Answers can include information that some colleagues cannot open themselves. Read the chat before you share it.
              Tool activity, reasoning and attached files are not included.
            </p>
          </DialogSection>
          {isPrivate && (
            <DialogSection>
              <p role="note" className="text-sm font-medium">
                This Teammate is private, so its chats cannot be shared.
                {share ? " The link shows nothing until it is visible again." : ""}
              </p>
            </DialogSection>
          )}
          {share && (
            <DialogSection>
              <div className="flex flex-wrap items-center gap-2">
                <Input
                  readOnly
                  value={shareUrl(share.id)}
                  aria-label="Link to this chat"
                  className="min-w-0 flex-1 basis-48"
                  onFocus={(event) => event.currentTarget.select()}
                />
                <Button onClick={() => void copyToClipboard(shareUrl(share.id), "Link copied")}>Copy link</Button>
                <Button
                  variant="outline"
                  render={<a href={`/teammates/shared/${share.id}`} target="_blank" rel="noopener noreferrer" />}
                >
                  Open <ExternalLink aria-hidden="true" className="size-3.5" />
                </Button>
              </div>
              <p className="text-muted-foreground text-sm">Shared up to {dates.dateTime(share.sharedThrough, "local")}.</p>
              {hasNewerMessages && !isPrivate && (
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="text-sm">Newer messages are not shared.</p>
                  <Button
                    variant="secondary"
                    size="sm"
                    loading={pending === "refresh"}
                    disabled={pending !== null}
                    onClick={() => void refresh()}
                  >
                    Share newer messages
                  </Button>
                </div>
              )}
            </DialogSection>
          )}
          <DialogSection>
            <p className="text-muted-foreground text-xs">
              To work on it together, start a group with the Teammate instead.
            </p>
          </DialogSection>
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" disabled={pending !== null} onClick={onClose}>
            Close
          </Button>
          {share ? (
            <Button
              variant="destructive"
              loading={pending === "stop"}
              disabled={pending !== null}
              onClick={() => void stop()}
            >
              Stop sharing
            </Button>
          ) : (
            <Button loading={pending === "create"} disabled={isPrivate || pending !== null} onClick={() => void create()}>
              Create link
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
