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

/** Where the public site sends a visitor who wants to try the product. */
export const LIVE_DEMO_URL = "https://demo.ciele.app";

/** Where the demo's own bar sends a visitor who wants the real thing. */
export const DEMO_CONTACT_URL = "https://ciele.app/contact/sales";
