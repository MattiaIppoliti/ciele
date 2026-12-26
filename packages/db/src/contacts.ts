import type {
  Contact,
  ContactErasurePreview,
  ContactListItem,
  ContactSummary,
  ContactTicket,
  Conversation,
} from "@agent-hub/core";
import { CONTACT_FIELD_CAP, shortId } from "@agent-hub/core";
import type { MockStore } from "./mock";

/**
 * Contacts (20261228160000_contacts.sql): the page cursor both adapters share,
 * and the demo Db's mirror of the SQL rules. The mock has no RLS, so its reader
 * always sees every Assistant.
 */

export const CONTACTS_PAGE_SIZE = 50;

export function encodeContactCursor(sortAt: string, id: string): string {
  return encodeURIComponent(`${sortAt}\n${id}`);
}

export function decodeContactCursor(cursor?: string | null): { sortAt: string; id: string } | null {
  if (!cursor) return null;
  try {
    const [sortAt, id, ...rest] = decodeURIComponent(cursor).split("\n");
    if (rest.length > 0 || !sortAt || !id || Number.isNaN(Date.parse(sortAt))) return null;
    return { sortAt, id };
  } catch {
    return null;
  }
}

/** A sign-in or an email that names a Contact. */
export interface MockContactIdentity {
  organizationId: string;
  kind: "sso" | "email";
  value: string;
  contactId: string;
  verified: boolean;
}

/** Mirrors `private.contact_email`. */
function contactEmail(email: string | null | undefined): string | null {
  const value = (email ?? "").trim();
  return value.length <= 320 && /^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(value) ? value.toLowerCase() : null;
}

const identityKey = (organizationId: string, kind: "sso" | "email", value: string) =>
  JSON.stringify([organizationId, kind, value]);

const identitiesOf = (store: MockStore, contactId: string) =>
  [...store.contactIdentities.values()].filter((row) => row.contactId === contactId);
const linksOf = (store: MockStore, contactId: string) =>
  [...store.contactConversations.values()].filter((row) => row.contactId === contactId);

/** Mirrors `private.attach_contact`. */
function attachContact(
  store: MockStore,
  conversation: Conversation,
  person: { subject: string | null; email: string | null; verified: boolean; name: string | null }
): void {
  const assistant = conversation.assistantId ? store.assistants.get(conversation.assistantId) : undefined;
  const email = contactEmail(person.email);
  if (!assistant || (!person.subject && !email)) return;
  const organizationId = assistant.organizationId;
  const known = (kind: "sso" | "email", value: string | null) =>
    value ? store.contactIdentities.get(identityKey(organizationId, kind, value))?.contactId : undefined;
  const now = new Date().toISOString();
  const id = known("sso", person.subject) ?? known("email", email) ?? shortId();
  const current: Contact = store.contacts.get(id) ?? {
    id, organizationId, name: null, email: null, fields: [], createdAt: now, updatedAt: now,
  };
  if (person.subject && !known("sso", person.subject)) {
    store.contactIdentities.set(identityKey(organizationId, "sso", person.subject), {
      organizationId, kind: "sso", value: person.subject, contactId: id, verified: true,
    });
  }
  if (email) {
    const key = identityKey(organizationId, "email", email);
    const existing = store.contactIdentities.get(key);
    if (!existing) {
      store.contactIdentities.set(key, { organizationId, kind: "email", value: email, contactId: id, verified: person.verified });
    } else if (person.verified && existing.contactId === id) {
      store.contactIdentities.set(key, { ...existing, verified: true });
    }
  }
  const mayName = person.verified || !identitiesOf(store, id).some((row) => row.kind === "sso");
  store.contacts.set(id, {
    ...current,
    name: current.name ?? (mayName ? person.name?.trim().slice(0, 200) || null : null),
    email: current.email ?? email,
    updatedAt: now,
  });
  if (store.contactConversations.has(conversation.id)) return;
  const wrote = [...store.messages.values()]
    .filter((message) => message.conversationId === conversation.id && message.role === "user")
    .map((message) => message.createdAt)
    .sort()
    .at(-1);
  store.contactConversations.set(conversation.id, {
    conversationId: conversation.id,
    organizationId,
    contactId: id,
    assistantId: assistant.id,
    matchedBy: person.subject ? "sso" : "typed_email",
    firstSeenAt: conversation.createdAt,
    lastSeenAt: wrote ?? conversation.createdAt,
  });
}

/** Mirrors the two triggers on `conversations`. */
export function linkMockSsoConversation(store: MockStore, after: Conversation, before?: Conversation): void {
  if (after.subjectType !== "sso" || !after.assistantId) return;
  const { userEmail, userName, ssoClaimName, ssoClaimValue } = after.metadata;
  if (before && before.metadata.userEmail === userEmail && before.metadata.ssoClaimValue === ssoClaimValue) return;
  attachContact(store, after, {
    subject: after.subjectId,
    email: userEmail ?? null,
    verified: true,
    name: userName || (ssoClaimName && ssoClaimName !== "email" ? ssoClaimValue ?? null : null),
  });
}

/** Mirrors `messages_touch_contact_link`. */
export function touchMockContactLink(store: MockStore, conversationId: string, at: string): void {
  const link = store.contactConversations.get(conversationId);
  if (link && link.lastSeenAt < at) store.contactConversations.set(conversationId, { ...link, lastSeenAt: at });
}

/** Mirrors `identify_conversation_contact`. */
export function identifyMockContact(store: MockStore, conversationId: string, email: string, name: string | null): void {
  const conversation = store.conversations.get(conversationId);
  if (conversation?.subjectType !== "visitor" || !contactEmail(email) || store.contactConversations.has(conversationId)) return;
  attachContact(store, conversation, { subject: null, email, verified: false, name });
}

const firstOf = (values: string[]) => values.sort()[0] ?? null;
const lastOf = (values: string[]) => values.sort().at(-1) ?? null;

/** Mirrors `get_contacts_page`, unpaged and newest first. */
export function listMockContacts(
  store: MockStore,
  organizationId: string,
  search: string
): (ContactListItem & { sortAt: string })[] {
  const needle = search.toLowerCase();
  return [...store.contacts.values()]
    .filter((contact) =>
      contact.organizationId === organizationId &&
      (!needle || [contact.name, contact.email].some((value) => value?.toLowerCase().includes(needle))))
    .map((contact) => {
      const links = linksOf(store, contact.id);
      const lastSeenAt = lastOf(links.map((link) => link.lastSeenAt));
      return {
        id: contact.id,
        name: contact.name,
        email: contact.email,
        signedIn: identitiesOf(store, contact.id).some((row) => row.kind === "sso"),
        conversationCount: links.length,
        firstSeenAt: firstOf(links.map((link) => link.firstSeenAt)),
        lastSeenAt,
        sortAt: lastSeenAt ?? contact.createdAt,
      };
    })
    .sort((a, b) => (a.sortAt === b.sortAt ? (a.id < b.id ? 1 : -1) : a.sortAt < b.sortAt ? 1 : -1));
}

function ticketsOf(store: MockStore, conversationIds: ReadonlySet<string>): ContactTicket[] {
  return [...store.escalationTickets.values()]
    .filter((row) => row.status === "filed" && row.ticket && row.conversationId && conversationIds.has(row.conversationId))
    .sort((a, b) => b.createdAt.localeCompare(a.createdAt))
    .map((row) => ({
      provider: row.provider,
      number: row.ticket!.number,
      url: row.ticket!.url,
      conversationId: row.conversationId!,
      createdAt: row.createdAt,
    }));
}

/** Mirrors `get_contact_summary`. */
export function mockContactSummary(store: MockStore, contactId: string): ContactSummary | null {
  const contact = store.contacts.get(contactId);
  if (!contact) return null;
  const links = linksOf(store, contactId).sort((a, b) => b.lastSeenAt.localeCompare(a.lastSeenAt));
  const ids = new Set(links.map((link) => link.conversationId));
  const metadata = links.map((link) => store.conversations.get(link.conversationId)?.metadata ?? {});
  const ratings = metadata.map((row) => row.csatScore).filter((score) => score != null);
  const thumbs = (feedback: number) =>
    [...store.messages.values()].filter(
      (message) => ids.has(message.conversationId) && message.role === "assistant" && message.feedback === feedback
    ).length;
  return {
    contact,
    subjects: identitiesOf(store, contactId).filter((row) => row.kind === "sso").map((row) => row.value).sort(),
    seesEveryAssistant: true,
    sameEmailContactId: contact.email
      ? [...store.contacts.values()].find((other) =>
          other.id !== contactId && other.organizationId === contact.organizationId && other.email === contact.email)?.id ?? null
      : null,
    conversationCount: links.length,
    firstSeenAt: firstOf(links.map((link) => link.firstSeenAt)),
    lastSeenAt: links[0]?.lastSeenAt ?? null,
    ratingAverage: ratings.length
      ? Math.round((ratings.reduce((sum, score) => sum + score, 0) / ratings.length) * 10) / 10
      : null,
    ratingCount: ratings.length,
    escalatedCount: metadata.filter((row) => row.escalated === true).length,
    thumbsUp: thumbs(1),
    thumbsDown: thumbs(-1),
    language: metadata.map((row) => row.preflight?.spokenLanguage || row.language).find(Boolean) ?? null,
    tickets: ticketsOf(store, ids),
  };
}

/** Mirrors `private.contact_erasure_conversations`. */
export function mockErasureConversations(store: MockStore, contactId: string): Conversation[] {
  const contact = store.contacts.get(contactId);
  if (!contact) return [];
  const linked = new Set(linksOf(store, contactId).map((link) => link.conversationId));
  const subjects = new Set(mockContactSummary(store, contactId)!.subjects);
  return [...store.conversations.values()].filter((conversation) =>
    linked.has(conversation.id) ||
    (conversation.subjectType === "sso" &&
      subjects.has(conversation.subjectId) &&
      store.assistants.get(conversation.assistantId ?? "")?.organizationId === contact.organizationId));
}

/** Mirrors `preview_contact_erasure`. */
export function mockErasurePreview(store: MockStore, contactId: string): ContactErasurePreview | null {
  const summary = mockContactSummary(store, contactId);
  if (!summary) return null;
  const conversations = mockErasureConversations(store, contactId);
  const ids = new Set(conversations.map((conversation) => conversation.id));
  const quoted = new Set(
    [...store.improvementMessages.values()]
      .filter((link) => ids.has(store.messages.get(link.messageId)?.conversationId ?? ""))
      .map((link) => link.improvementId)
  );
  return {
    conversations: conversations.length,
    held: conversations.filter((conversation) => conversation.legalHold).length,
    memories: [...store.memories.values()].filter((memory) =>
      memory.organizationId === summary.contact.organizationId && summary.subjects.includes(memory.subjectId)).length,
    notes: [...store.contactNotes.values()].filter((note) => note.contactId === contactId).length,
    webhookConversationIds: conversations.filter((conversation) => conversation.metadata.pendingWebhookId).map((conversation) => conversation.id),
    tickets: ticketsOf(store, ids),
    improvements: [...quoted]
      .flatMap((id) => store.improvements.get(id) ?? [])
      .map(({ id, seq }) => ({ id, seq }))
      .sort((a, b) => a.seq - b.seq),
  };
}

/** Mirrors `on delete cascade` from a Contact. */
export function dropMockContact(store: MockStore, contactId: string): void {
  store.contacts.delete(contactId);
  for (const [key, row] of store.contactIdentities) if (row.contactId === contactId) store.contactIdentities.delete(key);
  for (const [key, row] of store.contactConversations) if (row.contactId === contactId) store.contactConversations.delete(key);
  for (const [key, row] of store.contactNotes) if (row.contactId === contactId) store.contactNotes.delete(key);
}

/** Mirrors `merge_contacts`. */
export function mergeMockContacts(store: MockStore, keepId: string, droppedId: string): void {
  const keep = store.contacts.get(keepId);
  const dropped = store.contacts.get(droppedId);
  if (keepId === droppedId) throw new Error("A contact cannot be merged with itself");
  if (!keep || !dropped || keep.organizationId !== dropped.organizationId) throw new Error("Contact not found");
  const label = (field: { label: string }) => field.label.trim().toLowerCase();
  const labels = new Set(keep.fields.map(label));
  const fields = [...keep.fields, ...dropped.fields.filter((field) => !labels.has(label(field)))];
  if (fields.length > CONTACT_FIELD_CAP) {
    throw new Error("These contacts have more than 20 fields together. Remove some first.");
  }
  for (const rows of [store.contactIdentities, store.contactConversations, store.contactNotes] as Map<string, { contactId: string }>[]) {
    for (const [key, row] of rows) if (row.contactId === droppedId) rows.set(key, { ...row, contactId: keepId });
  }
  store.contacts.delete(droppedId);
  store.contacts.set(keepId, {
    ...keep,
    name: keep.name ?? dropped.name,
    email: keep.email ?? dropped.email,
    fields,
    createdAt: keep.createdAt < dropped.createdAt ? keep.createdAt : dropped.createdAt,
    updatedAt: new Date().toISOString(),
  });
}

/** Mirrors `delete_expired_contacts`. */
export function deleteExpiredMockContacts(store: MockStore, organizationId: string, cutoffIso: string, limit: number): number {
  const cutoff = Date.parse(cutoffIso);
  const expired = [...store.contacts.values()]
    .filter((contact) =>
      contact.organizationId === organizationId &&
      Date.parse(contact.updatedAt) < cutoff &&
      linksOf(store, contact.id).length === 0 &&
      ![...store.contactNotes.values()].some((note) =>
        note.contactId === contact.id && Date.parse(note.editedAt ?? note.createdAt) >= cutoff))
    .sort((a, b) => a.updatedAt.localeCompare(b.updatedAt))
    .slice(0, limit);
  for (const contact of expired) dropMockContact(store, contact.id);
  return expired.length;
}
