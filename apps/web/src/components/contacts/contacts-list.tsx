"use client";

import { useEffect, useRef, useState } from "react";
import { ContactRound } from "lucide-react";
import type { ContactsPage } from "@agent-hub/core";
import { Button, Input } from "@agent-hub/ui";
import { readContactsAction } from "@/app/(admin)/contacts/actions";
import { useDates } from "@/components/date-format-provider";
import { EmptyState } from "@/components/ui/empty-state";
import { IntentLink } from "@/components/ui/intent-link";
import { Table, TableBody, TableCard, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { contactName } from "@/lib/contacts";
import { toast } from "@/lib/toast";
import { cn } from "@/lib/utils";
import { attempt } from "@/lib/work/attempt";

const SEARCH_DELAY_MS = 250;

/** The people of the Organization, newest last seen first. */
export function ContactsList({ initialPage }: { initialPage: ContactsPage }) {
  const dates = useDates();
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(initialPage);
  /** The search the rows on screen answer. */
  const [shownFor, setShownFor] = useState("");
  const [loadingMore, setLoadingMore] = useState(false);
  const search = query.trim();
  const latest = useRef(search);

  useEffect(() => {
    latest.current = search;
    if (search === shownFor) return;
    const timer = setTimeout(async () => {
      const result = await attempt(() => readContactsAction(search, null));
      // A slower answer to an older search must not replace a newer one.
      if (latest.current !== search) return;
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      setPage(result.value);
      setShownFor(search);
    }, SEARCH_DELAY_MS);
    return () => clearTimeout(timer);
  }, [search, shownFor]);

  async function loadMore() {
    setLoadingMore(true);
    const result = await attempt(() => readContactsAction(shownFor, page.nextCursor));
    setLoadingMore(false);
    if (!result.ok) {
      toast.error(result.error);
      return;
    }
    if (latest.current !== shownFor) return;
    setPage((current) => {
      // Somebody who wrote in between moves up, and can come back on this page.
      const seen = new Set(current.contacts.map((contact) => contact.id));
      return {
        ...result.value,
        contacts: [...current.contacts, ...result.value.contacts.filter((contact) => !seen.has(contact.id))],
      };
    });
  }

  const { contacts, available, nextCursor } = page;
  return (
    <div className="touch-scroll-clearance h-full space-y-4 overflow-y-auto px-4 py-4 sm:px-6">
      <h1 className="sr-only">Contacts</h1>
      <div className="flex flex-wrap items-center gap-3">
        <p className="text-muted-foreground min-w-0 flex-1 basis-64 text-sm">
          People who signed in or left an email in a conversation.
        </p>
        {available && (
          <Input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search by name or email"
            aria-label="Search by name or email"
            autoComplete="off"
            spellCheck={false}
            maxLength={200}
            className="w-full sm:w-72"
          />
        )}
      </div>

      {contacts.length === 0 ? (
        <div aria-live="polite">
          {!available ? (
            <EmptyState
              icon={<ContactRound size={24} />}
              title="Contacts are not available yet."
              description="Try again in a few minutes."
            />
          ) : shownFor ? (
            <EmptyState icon={<ContactRound size={24} />} title="No contacts match your search." />
          ) : (
            <EmptyState
              icon={<ContactRound size={24} />}
              title="No contacts yet."
              description="A contact appears when a visitor signs in or leaves an email in a help desk form."
            />
          )}
        </div>
      ) : (
        <>
          <TableCard
            title="Contacts"
            results={{ total: contacts.length, noun: "contact shown", pluralNoun: "contacts shown" }}
            className={cn("transition-opacity", search !== shownFor && "opacity-60")}
          >
            <Table aria-label="Contacts">
              <TableHeader>
                <TableRow>
                  <TableHead>Name</TableHead>
                  <TableHead>Email</TableHead>
                  <TableHead>Conversations</TableHead>
                  <TableHead>First seen</TableHead>
                  <TableHead>Last seen</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {contacts.map((contact) => (
                  <TableRow key={contact.id}>
                    <TableCell className="max-w-32 sm:max-w-72">
                      <IntentLink
                        href={`/contacts/${contact.id}`}
                        prefetch={false}
                        className="press-text focus-visible:ring-ring block truncate rounded-sm font-medium underline-offset-4 outline-none hover:underline focus-visible:ring-2"
                      >
                        {contactName(contact)}
                      </IntentLink>
                    </TableCell>
                    <TableCell className="text-muted-foreground max-w-32 truncate sm:max-w-72">
                      {contact.email ?? "No email"}
                    </TableCell>
                    <TableCell className="tabular-nums">{contact.conversationCount}</TableCell>
                    <TableCell>{contact.firstSeenAt ? dates.day(contact.firstSeenAt) : "Not known"}</TableCell>
                    <TableCell>{contact.lastSeenAt ? dates.day(contact.lastSeenAt) : "Not known"}</TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </TableCard>
          {nextCursor && (
            <Button variant="outline" loading={loadingMore} disabled={loadingMore || search !== shownFor} onClick={() => void loadMore()}>
              Load more
            </Button>
          )}
        </>
      )}
    </div>
  );
}
