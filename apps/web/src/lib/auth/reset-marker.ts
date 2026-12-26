import { RESET_PATH } from "./links";

/**
 * Proof that this browser just followed a verified link from an account
 * email. `/auth/confirm` sets it on the way to the reset page, and both the
 * page and its action ask for it: a session alone is not enough to set a new
 * password, or anyone at an unlocked browser could take the account over
 * without knowing the old one.
 *
 * The value is the account the link was for, so the marker of one account
 * does nothing for another that signs in on the same browser. It is no
 * secret, only `httpOnly` and short-lived.
 */
export const RESET_MARKER_COOKIE = "ciele_password_reset";

const MAX_AGE_SECONDS = 30 * 60;

export function resetMarker(userId: string, secure: boolean) {
  return {
    name: RESET_MARKER_COOKIE,
    value: userId,
    path: RESET_PATH,
    httpOnly: true,
    sameSite: "lax" as const,
    secure,
    maxAge: MAX_AGE_SECONDS,
  };
}

export function mayResetPassword(marker: string | undefined, userId: string): boolean {
  return Boolean(marker) && marker === userId;
}
