"use client";

import Link from "next/link";
import { useEffect, useState, useTransition } from "react";
import { CONNECTOR_PROVIDER_LABELS, type Contact } from "@agent-hub/core";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
  Label,
} from "@agent-hub/ui";
import { eraseContactAction, previewContactErasureAction } from "@/app/(admin)/contacts/actions";
import {
  confirmsContact,
  contactName,
  erasureLeavesText,
  erasureText,
  legalHoldText,
  type ErasurePreview,
} from "@/lib/contacts";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";

const LINK = "press-text underline underline-offset-4";

/** Counts first, then asks for the person's name before deleting everything. */
export function EraseDialog({ contact, onClose }: { contact: Contact; onClose: () => void }) {
  const [preview, setPreview] = useState<ErasurePreview | null>(null);
  const [failure, setFailure] = useState<string | null>(null);
  const [typed, setTyped] = useState("");
  const [pending, startTransition] = useTransition();
  const name = contactName(contact);

  useEffect(() => {
    let stale = false;
    void attempt(() => previewContactErasureAction(contact.id)).then((result) => {
      if (stale) return;
      if (result.ok) setPreview(result.value);
      else setFailure(result.error);
    });
    return () => {
      stale = true;
    };
  }, [contact.id]);

  const held = preview ? legalHoldText(preview.held) : null;
  const ready = preview !== null && held === null && confirmsContact(typed, contact);

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>Erase contact</DialogTitle>
        </DialogHeader>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!ready || pending) return;
            startTransition(async () => {
              // On success the action goes to the list and nothing returns here.
              const result = await attempt(() => eraseContactAction(contact.id));
              if (!result.ok) toast.error(result.error);
            });
          }}
        >
          <DialogBody>
            <div className="space-y-3 text-sm [overflow-wrap:anywhere]" aria-live="polite">
              {failure ? (
                <p>{failure}</p>
              ) : !preview ? (
                <p className="text-muted-foreground">Counting what this deletes…</p>
              ) : held ? (
                <p>{held}</p>
              ) : (
                <>
                  <p>{erasureText(name, preview)}</p>
                  <p className="text-muted-foreground">{erasureLeavesText(preview)}</p>
                  {(preview.tickets.length > 0 || preview.improvements.length > 0) && (
                    <ul className="flex flex-wrap gap-x-3 gap-y-1" aria-label="Not deleted">
                      {preview.tickets.map((ticket) => (
                        <li key={`${ticket.provider}-${ticket.number}`}>
                          <a href={ticket.url} target="_blank" rel="noreferrer" className={LINK}>
                            {CONNECTOR_PROVIDER_LABELS[ticket.provider]} {ticket.number}
                          </a>
                        </li>
                      ))}
                      {preview.improvements.map((improvement) => (
                        <li key={improvement.id}>
                          <Link href={`/improvements/${improvement.id}`} className={LINK}>
                            IMP-{improvement.seq}
                          </Link>
                        </li>
                      ))}
                    </ul>
                  )}
                  <div className="space-y-1.5">
                    <Label htmlFor="erase-contact-name">
                      Type {contact.name && contact.email ? "the name or email" : name} to confirm
                    </Label>
                    <Input
                      id="erase-contact-name"
                      value={typed}
                      onChange={(event) => setTyped(event.target.value)}
                      autoComplete="off"
                      spellCheck={false}
                    />
                  </div>
                </>
              )}
            </div>
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
              {failure || held ? "Close" : "Cancel"}
            </Button>
            {!failure && !held && (
              <Button type="submit" variant="destructive" loading={pending} disabled={!ready || pending}>
                Erase contact
              </Button>
            )}
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
