import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isSupabaseConfigured } from "@agent-hub/db";
import { AuthShell } from "@/components/auth/auth-shell";
import { TwoFactorForm } from "@/components/auth/two-factor-form";
import { getSessionState } from "@/lib/auth";
import { sessionBlockPath } from "@/lib/session-block";
import { twoFactorRequiredBy } from "@/lib/two-factor";
import { afterTwoFactor } from "@/lib/two-factor-next";

export const metadata: Metadata = { title: "Two-factor sign-in | Ciele" };

/**
 * The second step of signing in, and the setup an Organization asked for.
 *
 * A finished sign-in still renders the form instead of redirecting: turning
 * the app on changes the cookies, this page renders again as finished, and a
 * redirect here would take away the recovery codes on the screen. The form
 * itself leaves when there is nothing to do.
 */
export default async function TwoFactorPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  if (!isSupabaseConfigured()) redirect("/");
  const { next } = await searchParams;
  const state = await getSessionState();
  if (state.status === "signed_out") redirect("/login");
  if (state.status === "blocked" && state.block === "session_ended") redirect(sessionBlockPath(state.block));

  const step = state.status === "active" ? "done" : state.block === "two_factor" ? "code" : "setup";
  const [organization] = state.status === "blocked" && step === "setup" ? await twoFactorRequiredBy(state.userId) : [];
  return (
    <AuthShell
      title={
        step === "code" ? "Enter your code" : organization ? `${organization} requires two-factor sign-in` : "Two-factor sign-in"
      }
    >
      <TwoFactorForm step={step} next={afterTwoFactor(typeof next === "string" ? next : "")} />
    </AuthShell>
  );
}
