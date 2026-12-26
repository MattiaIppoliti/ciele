/**
 * The public demo (demo.ciele.app): this app with no database, no keys and no
 * sign-in, showing one invented company to everybody.
 *
 * Every visitor shares the same in-memory rows, so nothing a visitor does may
 * change them: reads work, a change is refused with {@link DEMO_NOTICE}, and
 * every chat answers from the scripts in this folder instead of a model.
 *
 * Client-safe: the variable is inlined into the bundle. It is ignored when a
 * database is configured, and `instrumentation.ts` refuses to start with both.
 */
export function isPublicDemo(): boolean {
  return process.env.NEXT_PUBLIC_CIELE_DEMO === "1" && !process.env.NEXT_PUBLIC_SUPABASE_URL;
}

/** What a visitor reads when they save something. */
export const DEMO_NOTICE = "Demo: changes are not saved";

/**
 * The demo's address, for the home page's "Try the live demo". Null until
 * `NEXT_PUBLIC_DEMO_URL` is set, so the button never leads to a page that is
 * not there yet, and a self-hosted copy never shows it.
 */
export function liveDemoUrl(): string | null {
  return process.env.NEXT_PUBLIC_DEMO_URL?.trim() || null;
}

/** Where the demo's own bar sends a visitor who wants the real thing. */
export const DEMO_CONTACT_URL = "https://ciele.app/contact/sales";
