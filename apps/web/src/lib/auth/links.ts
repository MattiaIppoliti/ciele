import { internalPath } from "@/lib/internal-path";
import { mailLinkOrigin } from "@/lib/origins";

type Env = Record<string, string | undefined>;

/** Where a link from an account email lands (`app/auth/confirm/route.ts`). */
export const CONFIRM_PATH = "/auth/confirm";
/** Where a recovery link ends: the page that sets the new password. */
export const RESET_PATH = "/auth/reset";

/** The reset page, continuing to `next` once the password is set. */
export function resetPath(next: string): string {
  const path = internalPath(next, "/");
  return path === "/" ? RESET_PATH : `${RESET_PATH}?next=${encodeURIComponent(path)}`;
}

export function isResetPath(path: string): boolean {
  return path === RESET_PATH || path.startsWith(`${RESET_PATH}?`);
}

/** The link types the auth service mails, as `verifyOtp` names them. */
export const EMAIL_LINK_TYPES = [
  "signup",
  "invite",
  "magiclink",
  "recovery",
  "email_change",
  "email",
] as const;
export type EmailLinkType = (typeof EMAIL_LINK_TYPES)[number];

export function emailLinkType(value: string | null): EmailLinkType | null {
  return (EMAIL_LINK_TYPES as readonly string[]).includes(value ?? "")
    ? (value as EmailLinkType)
    : null;
}

/**
 * The origin to put in an account email, or null when this deployment cannot
 * name itself. Never the request's `Host` on its own: the link carries a
 * token (see `mailLinkOrigin`). A self-hosted install always has `PUBLIC_URL`,
 * the same value its auth service allows as a redirect target.
 */
export function authLinkOrigin(
  requestHeaders: Pick<Headers, "get">,
  env: Env = process.env,
): string | null {
  const known = mailLinkOrigin(requestHeaders, env);
  if (known) return known;
  const configured = env.PUBLIC_URL?.trim();
  if (!configured || !URL.canParse(configured)) return null;
  const url = new URL(configured);
  return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
}

/** The address mailed for a confirmation or a recovery, or undefined. */
export function confirmLink(origin: string | null, next: string): string | undefined {
  if (!origin) return undefined;
  return `${origin}${CONFIRM_PATH}?next=${encodeURIComponent(internalPath(next, "/"))}`;
}

/**
 * Where a followed email link goes once it is verified. Always a path on this
 * site: `next` is resolved the way sign-in resolves it, and a `redirect_to`
 * the auth service appended is read only for the `next` it carries, never for
 * its origin. A recovery always ends on the reset page, whatever the link
 * says, so a crafted `next` cannot skip the new password. The reset page may
 * itself carry where to continue (`resetPath`), and that is kept.
 */
export function confirmDestination(input: {
  next: string | null;
  redirectTo: string | null;
  recovery: boolean;
}): string {
  const carried =
    input.redirectTo && URL.canParse(input.redirectTo)
      ? new URL(input.redirectTo).searchParams.get("next")
      : null;
  const asked = internalPath(input.next || carried || "/", "/");
  return input.recovery && !isResetPath(asked) ? RESET_PATH : asked;
}

/**
 * Where a link that did not verify sends its reader: the page that can send a
 * new one, or log in, with the place the link was going to. Without that, an
 * invited person who logs in from here loses the invitation and is asked to
 * create an Organization instead.
 */
export function failedLinkPath(destination: string): string {
  const reset = isResetPath(destination);
  const next = reset
    ? internalPath(new URLSearchParams(destination.split("?")[1]).get("next") ?? "/", "/")
    : destination;
  const page = reset ? "/login/forgot?error=link" : "/login?error=link";
  return next === "/" ? page : `${page}&next=${encodeURIComponent(next)}`;
}

/**
 * Where a visitor who is already signed in goes from a log-in page: the page
 * they were on the way to, or null to stay. They stay on the notice of a link
 * that did not verify (`failedLinkPath`), because leaving it without a word is
 * how an invited person ended up creating an Organization.
 */
export function signedInLoginDestination(query: URLSearchParams): string | null {
  if (query.get("error") === "link") return null;
  return internalPath(query.get("next") ?? "/", "/");
}

/** The way on from that notice, for somebody who is signed in. */
export function continueLabel(next: string): string {
  return next.startsWith("/join/") ? "Continue to your invitation" : "Continue to Ciele";
}

/** What every password-recovery request answers, whoever the address is. */
export const RECOVERY_NOTICE =
  "If an account exists for that address, we sent a link to set a new password. The link works for a limited time.";

export const MIN_PASSWORD_LENGTH = 8;

/** The one check this app makes itself; the auth service applies its own. */
export function passwordProblem(password: string, confirmation?: string): string | null {
  if (password.length < MIN_PASSWORD_LENGTH) {
    return `Use at least ${MIN_PASSWORD_LENGTH} characters.`;
  }
  if (confirmation !== undefined && confirmation !== password) {
    return "The two passwords are not the same.";
  }
  return null;
}

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeEmail(value: string): string | null {
  const email = value.trim().toLowerCase();
  return email.length <= 254 && EMAIL.test(email) ? email : null;
}

/**
 * A sign-up refusal in words a person can act on. The auth service reports a
 * database refusal (the rule against personal mail domains) as a generic
 * failure, and "already registered" would tell a stranger who has an account,
 * so neither is passed through.
 */
export function signUpProblem(error: { code?: string; message?: string }): string {
  switch (error.code) {
    case "weak_password":
      return error.message || "Choose a stronger password.";
    case "signup_disabled":
      return "Account creation is closed here. Ask an admin of your Organization for an invitation.";
    case "over_email_send_rate_limit":
    case "over_request_rate_limit":
      return "Too many requests. Wait a few minutes and try again.";
    case "user_already_exists":
    case "email_exists":
      return "This address cannot be used to create an account. If you already have one, log in.";
    case "validation_failed":
    case "email_address_invalid":
      return "Enter a valid email address.";
    default:
      return "The account was not created. Use the email address of your company or institution. If you already have an account, log in.";
  }
}
