import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import type { NextRequest } from "next/server";
import { isSupabaseConfigured } from "@agent-hub/db";
import { confirmDestination, emailLinkType, failedLinkPath, isResetPath } from "@/lib/auth/links";
import { resetMarker } from "@/lib/auth/reset-marker";
import { createSupabaseServerClient } from "@/lib/supabase/server";

/**
 * Where a link from an account email lands: a confirmation after sign-up, or
 * a password recovery. It turns the link into a session and sends the browser
 * to a path on this site.
 *
 * Two link shapes reach it. The auth service's own verify endpoint redirects
 * here with `?code=`, which only the browser that asked can exchange. A
 * self-hosted install mails this address directly with `?token=&type=`, and
 * an email template can do the same with `?token_hash=&type=`; both work in any
 * browser. Either way the destination is resolved on this site only
 * (`confirmDestination`), a recovery always ends on the reset page, and a link
 * that ends there leaves the marker the page asks for (`reset-marker.ts`).
 */
export async function GET(request: NextRequest) {
  if (!isSupabaseConfigured()) redirect("/");

  const params = request.nextUrl.searchParams;
  const code = params.get("code");
  const tokenHash = params.get("token_hash") ?? params.get("token");
  const type = emailLinkType(params.get("type"));
  const supabase = await createSupabaseServerClient();

  let verified = false;
  let userId: string | undefined;
  let recovery = type === "recovery";
  if (code) {
    const { data, error } = await supabase.auth.exchangeCodeForSession(code);
    verified = !error;
    userId = data?.user?.id;
    // Not every client version reports the link type; `next` covers the rest.
    const redirectType = (data as { redirectType?: string | null } | null)?.redirectType;
    recovery = recovery || redirectType === "recovery";
  } else if (tokenHash && type) {
    const { data, error } = await supabase.auth.verifyOtp({ token_hash: tokenHash, type });
    verified = !error;
    userId = data?.user?.id;
  }

  const destination = confirmDestination({
    next: params.get("next"),
    redirectTo: params.get("redirect_to"),
    recovery,
  });
  if (!verified) redirect(failedLinkPath(destination));
  if (userId && isResetPath(destination)) {
    (await cookies()).set(resetMarker(userId, request.nextUrl.protocol === "https:"));
  }
  redirect(destination);
}
