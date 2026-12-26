/**
 * Presence: which Members have the same thing open right now, and who of them
 * is writing. It informs and never locks. Not the Operator Presence Lease,
 * which says who may be assigned a Visitor.
 */

/** What the database can hold. The console sends `conversation` only, so far. */
export type PresenceTargetKind = "conversation" | "flow" | "task" | "project";
export type PresenceWriting = "reply" | "note" | "edit" | "comment";

/** Another Member on the same target. */
export interface PresentMember {
  userId: string;
  name: string;
  writing: PresenceWriting | null;
}

/** A Member who stopped answering is gone after this. `touch_member_presence` holds the same number. */
export const PRESENCE_LEASE_MS = 90_000;
/** How long one writing beat counts. The same function holds it too. */
export const PRESENCE_WRITING_MS = 25_000;

/** The wait before the next beat: slow while alone, faster in company. */
export function presenceDelay(others: number): number {
  return others > 0 ? 8_000 : 20_000;
}

const WRITING: Record<PresenceWriting, string> = {
  reply: "writing a reply",
  note: "writing an internal note",
  edit: "editing",
  comment: "writing a comment",
};

function namesOf(people: readonly { name: string }[]): string {
  const [first, second] = people;
  if (people.length === 1) return first!.name;
  if (people.length === 2) return `${first!.name} and ${second!.name}`;
  return `${first!.name} and ${people.length - 1} others`;
}

/** Who else has this Conversation open, in one sentence, or null for nobody. Writing wins. */
export function conversationPresenceSentence(others: readonly PresentMember[]): string | null {
  if (others.length === 0) return null;
  const writers = others.filter((person) => person.writing);
  if (writers.length > 1) return `${writers.length} people are writing.`;
  if (writers.length === 1) return `${writers[0]!.name} is ${WRITING[writers[0]!.writing!]}.`;
  return `${namesOf(others)} ${others.length === 1 ? "has" : "have"} this conversation open.`;
}
