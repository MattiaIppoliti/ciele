"use client";

import { useState, useTransition } from "react";
import type { EmailAddressState } from "@ciele/ops";
import { Badge, Button, Card, CopyFeedbackIcon, useCopyFeedback } from "@agent-hub/ui";
import { replaceEmailAddressAction, setEmailAddressAction } from "@/app/actions";
import { RollInText } from "@/components/motion/roll-in-text";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";

/** Publish > Email: the address whose mail becomes Conversations of this Assistant. */
export function EmailChannel({
  assistantId,
  state,
  canPublish,
}: {
  assistantId: string;
  state: Extract<EmailAddressState, { available: true }>;
  canPublish: boolean;
}) {
  const [pending, startTransition] = useTransition();
  const [moving, setMoving] = useState<boolean | null>(null);
  const { copyText, isCopied } = useCopyFeedback<string>();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const { address } = state;
  const enabled = moving ?? state.enabled;

  function setEnabled(next: boolean) {
    setMoving(next);
    startTransition(async () => {
      const result = await attempt(() => setEmailAddressAction(assistantId, next));
      setMoving(null);
      if (!result.ok) toast.error(result.error);
      else if (!address) toast.success("Email is on");
      else toast.success(next ? "New emails are received" : "New emails are no longer received");
    });
  }

  function replace() {
    confirmDelete({
      title: "Get a new address?",
      description:
        "The old address stops receiving new emails. Replies to existing conversations still arrive. Change the forwarding rule of your support address to the new one.",
      confirmLabel: "Get a new address",
      onConfirm: async () => {
        const result = await attempt(() => replaceEmailAddressAction(assistantId));
        if (!result.ok) return void toast.error(result.error);
        toast.success("The address is changed");
      },
    });
  }

  async function copy() {
    if (address && (await copyText(address, address))) toast.success("Copied");
    else toast.error("Could not copy the address");
  }

  return (
    <Card size="sm" className="gap-4 p-4">
      <p className="text-muted-foreground text-sm">
        Receive support emails in the Inbox. Your team reads and answers them there. Nothing is sent
        automatically: a Member writes or approves every reply.
      </p>
      {address ? (
        <>
          <div className="space-y-1">
            <div className="flex flex-wrap items-center gap-2">
              <code className="bg-muted min-w-0 rounded-xl px-3 py-2 text-xs [overflow-wrap:anywhere]">{address}</code>
              <Button variant="ghost" size="sm" type="button" aria-label="Copy the address" onClick={() => void copy()}>
                <CopyFeedbackIcon copied={isCopied(address)} className="size-3.5" />
                <RollInText text={isCopied(address) ? "Copied" : "Copy"} />
              </Button>
            </div>
            <p className="text-muted-foreground text-sm">
              Forward your support address to this one. Replies to customers come from this address, not from yours.
            </p>
          </div>
          <div className="flex items-center justify-between gap-6">
            <p className="text-sm">Receive new emails</p>
            <Switch
              checked={enabled}
              disabled={!canPublish || pending}
              aria-label="Receive new emails"
              onCheckedChange={setEnabled}
            />
          </div>
          {canPublish && (
            <Button variant="outline" size="sm" type="button" className="w-fit" disabled={pending} onClick={replace}>
              Get a new address
            </Button>
          )}
        </>
      ) : canPublish ? (
        <Button size="sm" type="button" className="w-fit" disabled={pending} onClick={() => setEnabled(true)}>
          <RollInText text={pending ? "Turning on…" : "Turn on email"} />
        </Button>
      ) : null}
      {!canPublish && (
        <Badge variant="secondary" className="w-fit">
          Only Members who can publish may change this
        </Badge>
      )}
      {confirmDeleteModal}
    </Card>
  );
}
