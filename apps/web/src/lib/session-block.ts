/**
 * A sign-in the database refuses. `private.check_session`
 * (20261229120000_two_factor_sessions.sql) runs before every PostgREST request
 * a Member's token makes and answers one of these codes with a 403.
 */
export const SESSION_BLOCKS = ["session_ended", "two_factor", "two_factor_setup"] as const;
export type SessionBlock = (typeof SESSION_BLOCKS)[number];

/** The block a PostgREST error carries, or null for any other failure. */
export function sessionBlockOf(error: unknown): SessionBlock | null {
  const code = (error as { code?: unknown } | null)?.code;
  return SESSION_BLOCKS.find((block) => block === code) ?? null;
}

/** Where a blocked person goes. An ended session has nothing to come back to. */
export function sessionBlockPath(block: SessionBlock, next?: string): string {
  if (block === "session_ended") return "/auth/ended";
  return next ? `/two-factor?${new URLSearchParams({ next })}` : "/two-factor";
}

/**
 * supabase-js names its cookies `sb-<project-ref>-auth-token`, and splits a
 * large session across `…auth-token.0`, `…auth-token.1`. The legacy name from
 * the pre-SSR client is matched too, so an old tab keeps being validated
 * rather than silently treated as signed out.
 */
const AUTH_COOKIE = /^(sb-.+-auth-token(\.\d+)?|supabase-auth-token)$/;

export function isAuthCookie(name: string): boolean {
  return AUTH_COOKIE.test(name);
}
