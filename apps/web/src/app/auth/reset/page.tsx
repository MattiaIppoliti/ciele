import type { Metadata } from "next";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { isSupabaseConfigured } from "@agent-hub/db";
import { AuthShell } from "@/components/auth/auth-shell";
import { ResetPasswordForm } from "@/components/auth/reset-password-form";
import { getSession } from "@/lib/auth";
import { leaveIfBlocked } from "@/lib/authz";
import { failedLinkPath, resetPath } from "@/lib/auth/links";
import { RESET_MARKER_COOKIE, mayResetPassword } from "@/lib/auth/reset-marker";
import { internalPath } from "@/lib/internal-path";

export const metadata: Metadata = { title: "Set a new password | Ciele" };

/**
 * Where a recovery link ends (`/auth/confirm` signs the account in and sends
 * it here). Outside `/login` on purpose: the auth gate sends a signed-in
 * visitor away from `/login`, and this page needs the session. It needs the
 * marker of a link just followed too (`reset-marker.ts`): a session alone
 * does not open it.
 */
export default async function ResetPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  if (!isSupabaseConfigured()) redirect("/");
  const [session, cookieStore, { next }] = await Promise.all([
    getSession(),
    cookies(),
    searchParams,
  ]);
  const here = resetPath(typeof next === "string" ? next : "");
  // An email link is one factor: whoever uses a second one enters its code first.
  if (!session) await leaveIfBlocked(here);
  if (!session || !mayResetPassword(cookieStore.get(RESET_MARKER_COOKIE)?.value, session.userId)) {
    redirect(failedLinkPath(here));
  }

  return (
    <AuthShell title="Set a new password" subtitle={`For the account ${session.email}.`}>
      <ResetPasswordForm next={typeof next === "string" ? internalPath(next, "") : ""} />
    </AuthShell>
  );
}
