import type { Metadata } from "next";
import { permanentRedirect, redirect } from "next/navigation";
import { isSupabaseConfigured } from "@agent-hub/db";
import { AuthShell } from "@/components/auth/auth-shell";
import { SignupForm } from "@/components/auth/signup-form";
import { isSelfHosted, registrationOpen } from "@/lib/auth/registration";
import { internalPath } from "@/lib/internal-path";

export const metadata: Metadata = { title: "Create account | Ciele" };

/**
 * Account creation without an invitation exists on a self-hosted install
 * only (`registrationOpen`): its operator has to be able to create the first
 * account from the browser. On the hosted product access is by invitation,
 * and anyone who lands here (old links, bookmarks) goes to the sales form,
 * as before. An invited person creates the account on the invitation page.
 */
export default async function SignupPage({
  searchParams,
}: {
  searchParams: Promise<{ next?: string | string[] }>;
}) {
  // Reading the query makes this a request-time render: the published image
  // is built without the self-host marker, so a prerender would read "closed".
  const { next } = await searchParams;
  if (!isSupabaseConfigured()) redirect("/");
  if (!registrationOpen()) {
    // An install whose operator closed sign-up has no sales form to offer.
    if (isSelfHosted()) redirect("/login");
    permanentRedirect("/contact/sales");
  }

  return (
    <AuthShell
      title="Create your account"
      subtitle="The first account creates the Organization and becomes its Owner."
    >
      <SignupForm next={typeof next === "string" ? internalPath(next, "") : ""} />
    </AuthShell>
  );
}
