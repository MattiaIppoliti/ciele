import type { Invite } from "./types";

/**
 * An invitation's two rules as pure functions (the database enforces both in
 * `accept_invite`, migration `20261226140050`; these are the same rules for
 * every caller that has to say something before, or instead of, asking it):
 *
 * 1. An invitation expires `INVITE_LIFETIME_DAYS` after it was sent, and
 *    sending it again renews it.
 * 2. An invitation that names an address is accepted only by the account whose
 *    email is that address, compared without case. One with no address is a
 *    bearer link ("anyone with the link"): that is what the admin created.
 *
 * Clock-free: the caller passes `now`.
 */

export const INVITE_LIFETIME_DAYS = 7;

const DAY_MS = 24 * 60 * 60 * 1000;

/** When an invitation sent (or renewed) at `sentAt` stops being accepted. */
export function inviteExpiry(sentAt: Date): Date {
  return new Date(sentAt.getTime() + INVITE_LIFETIME_DAYS * DAY_MS);
}

/**
 * Whether the invitation can no longer be accepted. An invitation with no
 * `expiresAt` was read from a schema one migration behind this rule, where
 * nothing expires yet, so it reads as not expired rather than as broken.
 */
export function isInviteExpired(
  invite: Pick<Invite, "expiresAt">,
  now: Date
): boolean {
  if (!invite.expiresAt) return false;
  const expiresAt = Date.parse(invite.expiresAt);
  return Number.isFinite(expiresAt) && expiresAt <= now.getTime();
}

/** Whole days left, rounded up: an invitation with one hour left has 1 day. */
export function inviteDaysLeft(
  invite: Pick<Invite, "expiresAt">,
  now: Date
): number | null {
  if (!invite.expiresAt) return null;
  const expiresAt = Date.parse(invite.expiresAt);
  if (!Number.isFinite(expiresAt)) return null;
  return Math.max(0, Math.ceil((expiresAt - now.getTime()) / DAY_MS));
}

/** "Expires in 3 days", "Expires today", "Expired". Null with no expiry. */
export function inviteExpiryLabel(
  invite: Pick<Invite, "expiresAt">,
  now: Date
): string | null {
  const days = inviteDaysLeft(invite, now);
  if (days === null) return null;
  if (isInviteExpired(invite, now)) return "Expired";
  if (days <= 1) return "Expires today";
  return `Expires in ${days} days`;
}

/** Whether the account with `accountEmail` is the one the invitation names. */
export function inviteMatchesEmail(
  invite: Pick<Invite, "email">,
  accountEmail: string | null | undefined
): boolean {
  const invited = invite.email.trim().toLowerCase();
  if (!invited) return true;
  return invited === (accountEmail ?? "").trim().toLowerCase();
}

export type InviteRefusal = "expired" | "wrong_email";

/**
 * Why this account may not accept this invitation now, or null when it may.
 * Expiry is checked first: an expired invitation is expired for everyone, and
 * saying "wrong address" about one would send the right person to sign in
 * again for nothing.
 */
export function inviteRefusal(
  invite: Pick<Invite, "email" | "expiresAt">,
  accountEmail: string | null | undefined,
  now: Date
): InviteRefusal | null {
  if (isInviteExpired(invite, now)) return "expired";
  if (!inviteMatchesEmail(invite, accountEmail)) return "wrong_email";
  return null;
}
