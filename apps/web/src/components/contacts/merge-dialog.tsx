"use client";

import { useEffect, useState, useTransition } from "react";
import type { ContactListItem } from "@agent-hub/core";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  Input,
} from "@agent-hub/ui";
import { mergeContactsAction, readContactsAction } from "@/app/(admin)/contacts/actions";
import { contactName, countOf } from "@/lib/contacts";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";

/** Find the other record of the same person, then move it into this one. */
export function MergeDialog({
  contactId,
  name,
  initialSearch,
  onClose,
}: {
  contactId: string;
  name: string;
  /** The shared email, when the page noticed the double. */
  initialSearch: string;
  onClose: () => void;
}) {
  const [search, setSearch] = useState(initialSearch);
  const [found, setFound] = useState<ContactListItem[] | null>(null);
  const [failed, setFailed] = useState(false);
  const [chosen, setChosen] = useState<ContactListItem | null>(null);
  const [pending, startTransition] = useTransition();

  useEffect(() => {
    let stale = false;
    const timer = setTimeout(async () => {
      const result = await attempt(() => readContactsAction(search.trim(), null));
      if (stale) return;
      setFailed(!result.ok);
      setFound(result.ok ? result.value.contacts.filter((contact) => contact.id !== contactId) : []);
    }, 250);
    return () => {
      stale = true;
      clearTimeout(timer);
    };
  }, [search, contactId]);

  function merge(other: ContactListItem) {
    startTransition(async () => {
      const result = await attempt(() => mergeContactsAction(contactId, other.id));
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Contacts merged");
      onClose();
    });
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open && !pending) onClose(); }}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{chosen ? "Merge these contacts?" : "Merge with another contact"}</DialogTitle>
        </DialogHeader>
        <DialogBody>
          {chosen ? (
            <div className="space-y-3 text-sm">
              <p>All conversations, notes and fields move to {name}. This cannot be undone.</p>
              <p className="text-muted-foreground [overflow-wrap:anywhere]">
                From {contactName(chosen)}
                {chosen.email && chosen.name ? `, ${chosen.email}` : ""}, {countOf(chosen.conversationCount, "conversation")}.
              </p>
            </div>
          ) : (
            <div className="space-y-3">
              <Input
                type="search"
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search by name or email"
                aria-label="Search by name or email"
                autoComplete="off"
                spellCheck={false}
                maxLength={200}
              />
              <div aria-live="polite">
                {found === null ? (
                  <p className="text-muted-foreground text-sm">Loading…</p>
                ) : found.length === 0 ? (
                  <p className="text-muted-foreground text-sm">
                    {failed
                      ? "Could not load the contacts. Try again."
                      : search.trim()
                        ? "No contacts match your search."
                        : "There is no other contact to merge with."}
                  </p>
                ) : (
                  <ul className="max-h-72 divide-y overflow-y-auto rounded-lg border">
                    {found.map((contact) => (
                      <li key={contact.id}>
                        <button
                          type="button"
                          onClick={() => setChosen(contact)}
                          className="press-control hover:bg-muted focus-visible:ring-ring flex w-full items-center gap-3 px-3 py-2 text-left text-sm outline-none focus-visible:ring-2 focus-visible:ring-inset"
                        >
                          <span className="min-w-0 flex-1">
                            <span className="block truncate font-medium">{contactName(contact)}</span>
                            <span className="text-muted-foreground block truncate text-xs">{contact.email ?? "No email"}</span>
                          </span>
                          <span className="text-muted-foreground shrink-0 text-xs">
                            {countOf(contact.conversationCount, "conversation")}
                          </span>
                        </button>
                      </li>
                    ))}
                  </ul>
                )}
              </div>
            </div>
          )}
        </DialogBody>
        <DialogFooter>
          <Button variant="ghost" disabled={pending} onClick={() => (chosen ? setChosen(null) : onClose())}>
            {chosen ? "Back" : "Cancel"}
          </Button>
          {chosen && (
            <Button variant="destructive" loading={pending} disabled={pending} onClick={() => merge(chosen)}>
              Merge
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
