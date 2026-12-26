import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { getSessionState } from "@/lib/auth";
import { isAuthCookie } from "@/lib/session-block";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Where a signed-out device lands. Its token still looks valid until it
 * expires, so /login would send it back into the console: the cookies have to
 * go first, and a page render cannot clear them. It does nothing to a session
 * that is alive, so following a link here signs nobody out.
 */
export async function GET() {
  const state = await getSessionState();
  if (state.status !== "blocked" || state.block !== "session_ended") redirect("/");
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: "local" });
  // Also when Auth could not be reached: leaving them would loop.
  const store = await cookies();
  for (const { name } of store.getAll()) if (isAuthCookie(name)) store.delete(name);
  redirect("/login");
}
