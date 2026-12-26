import { inviteMatchesEmail, thrownMessage, type InvitePreview } from "@agent-hub/core";

/**
 * What the invitation page shows. Derived from two reads and nothing else, so
 * rendering the page never changes anything: joining is a button the person
 * presses (`acceptInviteAction`), not a side effect of opening a link that a
 * mail scanner or a link preview may open first.
 */
export type JoinState =
  /** Unknown, already used, or withdrawn. The three are not told apart. */
  | { kind: "missing" }
  | { kind: "expired"; organizationName: string }
  | { kind: "wrong_email"; organizationName: string; invitedEmail: string; accountEmail: string }
  | { kind: "ready"; organizationName: string; roleName: string; accountEmail: string }
  | {
      kind: "signed_out";
      organizationName: string;
      roleName: string;
      /** Null for a link that names no address. */
      invitedEmail: string | null;
    }
  /**
   * The database is one migration behind and cannot describe the link yet.
   * The page still offers sign-in and Join; the database decides on submit.
   */
  | { kind: "unknown"; accountEmail: string | null };

export function joinState(
  /** `undefined` when the preview could not be read at all. */
  preview: InvitePreview | null | undefined,
  accountEmail: string | null,
): JoinState {
  if (preview === undefined) return { kind: "unknown", accountEmail };
  if (preview === null) return { kind: "missing" };
  const { organizationName, roleName } = preview;
  // Expiry first: an expired invitation is expired for everyone.
  if (preview.expired) return { kind: "expired", organizationName };
  if (accountEmail === null) {
    return {
      kind: "signed_out",
      organizationName,
      roleName,
      invitedEmail: preview.email.trim() || null,
    };
  }
  if (!inviteMatchesEmail(preview, accountEmail)) {
    return {
      kind: "wrong_email",
      organizationName,
      invitedEmail: preview.email.trim(),
      accountEmail,
    };
  }
  return { kind: "ready", organizationName, roleName, accountEmail };
}

/** An invitation token as this app mints it; anything else is not looked up. */
export function isInviteToken(value: string): boolean {
  return /^[A-Za-z0-9_-]{8,128}$/.test(value);
}

const KNOWN_REFUSALS = [
  "This invitation has expired. Ask an admin of the organization to send it again",
  "This invitation is for another email address",
  "This invitation is not valid or was already used",
];

/**
 * The database's own refusal when it is one of the three it words for a
 * person, and one fixed sentence otherwise, so an internal error never
 * reaches the page.
 */
export function acceptRefusal(error: unknown): string {
  const message = thrownMessage(error, "");
  const known = KNOWN_REFUSALS.find((refusal) => message.includes(refusal));
  if (known) return `${known.replace("the organization", "the Organization")}.`;
  return "This invitation could not be accepted. Ask an admin of the Organization to send it again.";
}
