import type { Metadata } from "next";
import { redirect } from "next/navigation";
import { isSupabaseConfigured } from "@agent-hub/db";
import { AuthShell } from "@/components/auth/auth-shell";
import { ForgotPasswordForm } from "@/components/auth/forgot-password-form";
import { getSession } from "@/lib/auth";
import { continueLabel } from "@/lib/auth/links";
import { internalPath } from "@/lib/internal-path";

export const metadata: Metadata = { title: "Forgot password | Ciele" };

const LINK_NOTICE =
  "That link is not valid any more, or it was opened in another browser. Request a new one here.";

export default async function ForgotPasswordPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; next?: string | string[] }>;
}) {
  // Demo mode has no accounts.
  if (!isSupabaseConfigured()) redirect("/");
  const { error, next: asked } = await searchParams;
  const next = typeof asked === "string" ? internalPath(asked, "") : "";
  const linkFailed = error === "link";
  // The middleware lets a signed-in visitor through for this notice only.
  const session = linkFailed ? await getSession() : null;

  return (
    <AuthShell
      title="Forgot your password?"
      subtitle="Enter the email address of your account. We send a link to set a new password."
    >
      <ForgotPasswordForm
        notice={
          linkFailed
            ? `${LINK_NOTICE}${session ? ` You are signed in as ${session.email}.` : ""}`
            : null
        }
        wayOn={session ? { href: next || "/", label: continueLabel(next) } : undefined}
        next={next}
      />
    </AuthShell>
  );
}
