"use client";

import dynamic from "next/dynamic";
import Link from "next/link";
import { useState, useTransition, type ReactNode } from "react";
import { Pencil, Plus, X } from "lucide-react";
import { CONNECTOR_PROVIDER_LABELS, CONTACT_FIELD_CAP, type ContactField } from "@agent-hub/core";
import type { ContactDetail, ContactNoteView } from "@ciele/ops";
import { Badge, Button, Card, Input } from "@agent-hub/ui";
import { updateContactAction } from "@/app/(admin)/contacts/actions";
import { ContactNotes } from "@/components/contacts/contact-notes";
import { useDates } from "@/components/date-format-provider";
import { contactInitials, contactName, countOf, languageName } from "@/lib/contacts";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";

const MergeDialog = dynamic(() => import("@/components/contacts/merge-dialog").then((module) => module.MergeDialog), {
  loading: () => null,
});
const EraseDialog = dynamic(() => import("@/components/contacts/erase-dialog").then((module) => module.EraseDialog), {
  loading: () => null,
});

/** One row of the Conversations card. */
export interface ContactConversationRow {
  id: string;
  title: string;
  assistantTitle: string;
  updatedAt: string;
  rating: number | null;
  escalated: boolean;
}

const LINK = "press-text underline underline-offset-4";

/** One person: who they are, how it went, and what the team knows. */
export function ContactPage({
  detail,
  conversations,
  notes,
}: {
  detail: ContactDetail;
  conversations: ContactConversationRow[];
  notes: ContactNoteView[];
}) {
  const dates = useDates();
  const { contact, canEdit, canErase, facts } = detail;
  const name = contactName(contact);
  const [dialog, setDialog] = useState<"merge" | "erase" | null>(null);
  const [mergeSearch, setMergeSearch] = useState("");
  const openMerge = (search: string) => {
    setMergeSearch(search);
    setDialog("merge");
  };

  return (
    <div className="touch-scroll-clearance h-full overflow-y-auto">
      <div className="mx-auto w-full max-w-6xl space-y-6 px-4 py-6 sm:px-6">
        <header className="flex flex-wrap items-start gap-3">
          <span
            aria-hidden="true"
            className="bg-primary/10 text-primary flex size-12 shrink-0 items-center justify-center rounded-full font-semibold"
          >
            {contactInitials(name)}
          </span>
          <div className="min-w-0 flex-1 basis-60 space-y-1.5">
            <ContactNameField key={contact.name} contactId={contact.id} name={name} stored={contact.name} canEdit={canEdit} />
            <div className="flex flex-wrap items-center gap-2 text-sm">
              {contact.email && <span className="[overflow-wrap:anywhere]">{contact.email}</span>}
              {detail.signedIn ? <Badge tone="green">Signed in</Badge> : <Badge tone="amber">Email not verified</Badge>}
            </div>
            <p className="text-muted-foreground flex flex-wrap gap-x-4 gap-y-1 text-sm">
              {detail.language && <span>Language: {languageName(detail.language)}</span>}
              <span>First seen: {detail.firstSeenAt ? dates.day(detail.firstSeenAt) : "Not known"}</span>
              <span>Last seen: {detail.lastSeenAt ? dates.day(detail.lastSeenAt) : "Not known"}</span>
            </p>
          </div>
          {canErase && (
            <div className="flex flex-wrap gap-2">
              <Button variant="outline" size="sm" onClick={() => openMerge("")}>
                Merge with another contact
              </Button>
              <Button variant="destructive" size="sm" onClick={() => setDialog("erase")}>
                Erase contact
              </Button>
            </div>
          )}
        </header>

        {detail.sameEmailContactId && (
          <p className="flex flex-wrap items-center gap-3 rounded-xl border px-4 py-2.5 text-sm">
            Another contact has the same email.
            {canErase ? (
              <Button variant="outline" size="sm" onClick={() => openMerge(contact.email ?? "")}>
                Review
              </Button>
            ) : (
              <Link href={`/contacts/${detail.sameEmailContactId}`} className={LINK}>
                Review
              </Link>
            )}
          </p>
        )}
        {!detail.seesEveryAssistant && (
          <p className="text-muted-foreground text-sm">You see only conversations from assistants you can open.</p>
        )}

        <dl className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          <Stat label="Conversations">{detail.conversationCount}</Stat>
          <Stat label="Average rating">
            {detail.ratingAverage === null
              ? "No ratings"
              : `${Math.round(detail.ratingAverage * 10) / 10} of 5, ${countOf(detail.ratingCount, "rating")}`}
          </Stat>
          <Stat label="Escalated">{detail.escalatedCount}</Stat>
          <Stat label="Answers rated">
            {detail.thumbsUp + detail.thumbsDown === 0 ? "None" : `${detail.thumbsUp} up, ${detail.thumbsDown} down`}
          </Stat>
        </dl>

        <div className="grid items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
          <div className="min-w-0 space-y-6">
            <Section title="Conversations">
              {conversations.length === 0 ? (
                <Muted>No conversations left.</Muted>
              ) : (
                <ul className="divide-y">
                  {conversations.map((row) => (
                    <li key={row.id}>
                      <Link
                        href={`/inbox?conversation=${encodeURIComponent(row.id)}`}
                        prefetch={false}
                        className="press-control hover:bg-muted focus-visible:ring-ring -mx-2 flex flex-wrap items-center gap-x-3 gap-y-1 rounded-lg px-2 py-2.5 outline-none focus-visible:ring-2"
                      >
                        <span className="min-w-0 flex-1 basis-48">
                          <span className="block truncate font-medium">{row.title || "Untitled conversation"}</span>
                          <span className="text-muted-foreground block truncate text-xs">
                            {row.assistantTitle}, {dates.day(row.updatedAt)}
                          </span>
                        </span>
                        {row.rating !== null && <span className="text-xs tabular-nums">{row.rating} of 5</span>}
                        {row.escalated && <Badge tone="amber">Escalated</Badge>}
                      </Link>
                    </li>
                  ))}
                </ul>
              )}
              {detail.conversationCount > conversations.length && conversations.length > 0 && (
                <Muted>Showing the {conversations.length} most recent conversations.</Muted>
              )}
            </Section>

            {detail.tickets.length > 0 && (
              <Section title="Tickets">
                <ul className="divide-y">
                  {detail.tickets.map((ticket) => (
                    <li key={`${ticket.provider}-${ticket.number}`} className="flex flex-wrap items-center gap-x-3 py-2">
                      <a href={ticket.url} target="_blank" rel="noreferrer" className={`${LINK} font-medium`}>
                        {ticket.number}
                      </a>
                      <span className="text-muted-foreground">
                        {CONNECTOR_PROVIDER_LABELS[ticket.provider]}, {dates.day(ticket.createdAt)}
                      </span>
                    </li>
                  ))}
                </ul>
              </Section>
            )}

            {facts && (
              <Section title="Remembered facts">
                {facts.length === 0 ? (
                  <Muted>Nothing remembered.</Muted>
                ) : (
                  <ul className="list-disc space-y-1 pl-5">
                    {facts.map((fact) => (
                      <li key={fact.id} className="[overflow-wrap:anywhere]">
                        {fact.text}
                      </li>
                    ))}
                  </ul>
                )}
                <Link href="/settings/ai" className={`${LINK} self-start`}>
                  Manage in AI Provider settings
                </Link>
              </Section>
            )}
          </div>

          <div className="min-w-0 space-y-6">
            <ContactFields key={JSON.stringify(contact.fields)} contactId={contact.id} fields={contact.fields} canEdit={canEdit} />
            <ContactNotes contactId={contact.id} notes={notes} canEdit={canEdit} />
          </div>
        </div>
      </div>
      {dialog === "merge" && (
        <MergeDialog contactId={contact.id} name={name} initialSearch={mergeSearch} onClose={() => setDialog(null)} />
      )}
      {dialog === "erase" && <EraseDialog contact={contact} onClose={() => setDialog(null)} />}
    </div>
  );
}

function Stat({ label, children }: { label: string; children: ReactNode }) {
  return (
    <Card size="sm" className="gap-1 px-4">
      <dt className="text-muted-foreground text-xs">{label}</dt>
      <dd className="text-lg font-semibold tabular-nums">{children}</dd>
    </Card>
  );
}

function Section({ title, action, children }: { title: string; action?: ReactNode; children: ReactNode }) {
  return (
    <Card size="sm" className="gap-3 p-4">
      <div className="flex min-h-7 items-center justify-between gap-2">
        <h2 className="font-semibold">{title}</h2>
        {action}
      </div>
      {children}
    </Card>
  );
}

const Muted = ({ children }: { children: ReactNode }) => <p className="text-muted-foreground text-sm">{children}</p>;

/** Saves part of the person; true once the page shows the new value. */
function useSaveContact(contactId: string) {
  const [pending, startTransition] = useTransition();
  const save = (patch: { name?: string; fields?: ContactField[] }, onSaved: () => void) =>
    startTransition(async () => {
      const result = await attempt(() => updateContactAction(contactId, patch));
      if (!result.ok) {
        toast.error(result.error);
        return;
      }
      toast.success("Contact saved");
      onSaved();
    });
  return { pending, save };
}

function ContactNameField({
  contactId,
  name,
  stored,
  canEdit,
}: {
  contactId: string;
  name: string;
  stored: string | null;
  canEdit: boolean;
}) {
  const [draft, setDraft] = useState<string | null>(null);
  const { pending, save } = useSaveContact(contactId);
  if (draft === null) {
    return (
      <div className="flex items-center gap-1">
        <h1 className="text-2xl font-semibold [overflow-wrap:anywhere]">{name}</h1>
        {canEdit && (
          <Button size="icon-sm" variant="ghost" aria-label="Edit name" onClick={() => setDraft(stored ?? "")}>
            <Pencil className="size-3.5" />
          </Button>
        )}
      </div>
    );
  }
  return (
    <form
      className="flex flex-wrap items-center gap-2"
      onSubmit={(event) => {
        event.preventDefault();
        if (!pending) save({ name: draft }, () => setDraft(null));
      }}
    >
      <h1 className="sr-only">{name}</h1>
      <Input
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") setDraft(null);
        }}
        aria-label="Name"
        placeholder="Name"
        maxLength={200}
        autoFocus
        className="max-w-72"
      />
      <Button type="submit" size="sm" variant="primary" loading={pending} disabled={pending}>
        Save
      </Button>
      <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setDraft(null)}>
        Cancel
      </Button>
    </form>
  );
}

const EMPTY_FIELD: ContactField = { label: "", value: "" };

/** Free label and value pairs, edited together and saved in one write. */
function ContactFields({ contactId, fields, canEdit }: { contactId: string; fields: ContactField[]; canEdit: boolean }) {
  const [draft, setDraft] = useState<ContactField[] | null>(null);
  const { pending, save } = useSaveContact(contactId);

  if (draft === null) {
    return (
      <Section
        title="Details"
        action={
          canEdit &&
          fields.length > 0 && (
            <Button size="icon-sm" variant="ghost" aria-label="Edit details" onClick={() => setDraft(fields)}>
              <Pencil className="size-3.5" />
            </Button>
          )
        }
      >
        {fields.length === 0 ? (
          <Muted>No details yet.</Muted>
        ) : (
          <dl className="space-y-2">
            {fields.map((field, index) => (
              <div key={`${index}-${field.label}`}>
                <dt className="text-muted-foreground text-xs">{field.label}</dt>
                <dd className="[overflow-wrap:anywhere]">{field.value}</dd>
              </div>
            ))}
          </dl>
        )}
        {canEdit && fields.length < CONTACT_FIELD_CAP && (
          <Button size="sm" variant="outline" className="self-start" onClick={() => setDraft([...fields, EMPTY_FIELD])}>
            <Plus className="size-4" /> Add field
          </Button>
        )}
      </Section>
    );
  }

  const change = (index: number, patch: Partial<ContactField>) =>
    setDraft(draft.map((field, at) => (at === index ? { ...field, ...patch } : field)));
  return (
    <Section title="Details">
      <form
        className="space-y-3"
        onSubmit={(event) => {
          event.preventDefault();
          if (!pending) save({ fields: draft }, () => setDraft(null));
        }}
      >
        <ul className="space-y-3">
          {draft.map((field, index) => (
            <li key={index} className="flex items-start gap-1">
              <div className="min-w-0 flex-1 space-y-1.5">
                <Input
                  value={field.label}
                  onChange={(event) => change(index, { label: event.target.value })}
                  aria-label={`Label ${index + 1}`}
                  placeholder="Label"
                  maxLength={40}
                  required
                  autoFocus={index === draft.length - 1}
                />
                <Input
                  value={field.value}
                  onChange={(event) => change(index, { value: event.target.value })}
                  aria-label={`Value ${index + 1}`}
                  placeholder="Value"
                  maxLength={500}
                  required
                />
              </div>
              <Button
                type="button"
                size="icon-sm"
                variant="ghost"
                aria-label={`Remove ${field.label || "field"}`}
                onClick={() => setDraft(draft.filter((_field, at) => at !== index))}
              >
                <X className="size-4" />
              </Button>
            </li>
          ))}
        </ul>
        {draft.length < CONTACT_FIELD_CAP && (
          <Button type="button" size="sm" variant="outline" onClick={() => setDraft([...draft, EMPTY_FIELD])}>
            <Plus className="size-4" /> Add field
          </Button>
        )}
        <div className="flex justify-end gap-2">
          <Button type="button" size="sm" variant="ghost" disabled={pending} onClick={() => setDraft(null)}>
            Cancel
          </Button>
          <Button type="submit" size="sm" variant="primary" loading={pending} disabled={pending}>
            Save
          </Button>
        </div>
      </form>
    </Section>
  );
}
