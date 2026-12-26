import { CONNECTOR_PROVIDER_LABELS, type ContactErasurePreview } from "@agent-hub/core";

/** Pure wording for the Contacts pages. */

export const CONTACT_FALLBACK_NAME = "Signed-in user";

export function contactName(contact: { name: string | null; email: string | null }): string {
  return contact.name || contact.email || CONTACT_FALLBACK_NAME;
}

/** Two letters for the avatar circle. */
export function contactInitials(name: string): string {
  const words = name.split(/[\s@.]+/).filter(Boolean);
  return ((words[0]?.[0] ?? "") + (words[1]?.[0] ?? "")).toUpperCase() || "?";
}

export function countOf(count: number, noun: string): string {
  return `${count} ${noun}${count === 1 ? "" : "s"}`;
}

/** "a", "a and b", "a, b and c". */
function listed(parts: string[]): string {
  return parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`;
}

export type ErasurePreview = Omit<ContactErasurePreview, "webhookConversationIds">;

/** What erasing deletes, counted. */
export function erasureText(name: string, preview: ErasurePreview): string {
  const parts = [
    name,
    countOf(preview.conversations, "conversation"),
    countOf(preview.memories, "remembered fact"),
    countOf(preview.notes, "note"),
  ];
  return `This deletes ${listed(parts)}. This cannot be undone.`;
}

/** What stays: records in other systems and copies already made. */
export function erasureLeavesText(preview: ErasurePreview): string {
  const byProvider = new Map<string, number>();
  for (const ticket of preview.tickets) {
    const label = CONNECTOR_PROVIDER_LABELS[ticket.provider];
    byProvider.set(label, (byProvider.get(label) ?? 0) + 1);
  }
  const quoting = preview.improvements.length;
  const parts = [
    ...[...byProvider].map(([provider, count]) => `${countOf(count, "ticket")} in ${provider}`),
    ...(quoting > 0 ? [`${countOf(quoting, "improvement")} that ${quoting === 1 ? "quotes" : "quote"} this person`] : []),
    "emails already sent",
    "files already exported",
  ];
  return `Not deleted: ${listed(parts)}.`;
}

/** The refusal, or null when nothing is held. */
export function legalHoldText(held: number): string | null {
  if (held === 0) return null;
  return held === 1
    ? "1 conversation is under legal hold. Release it first."
    : `${held} conversations are under legal hold. Release them first.`;
}

/** Whether what was typed names this person: their name or their email. */
export function confirmsContact(typed: string, contact: { name: string | null; email: string | null }): boolean {
  const said = typed.trim().toLowerCase();
  const names = [contact.name, contact.email].filter((value): value is string => Boolean(value));
  return (names.length > 0 ? names : [CONTACT_FALLBACK_NAME]).some((value) => value.trim().toLowerCase() === said);
}

/** "it-IT" as "Italian (Italy)". A tag no browser knows is shown as it is. */
export function languageName(tag: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "language" }).of(tag) ?? tag;
  } catch {
    return tag;
  }
}
