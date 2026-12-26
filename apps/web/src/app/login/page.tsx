import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { isSupabaseConfigured } from "@agent-hub/db";
import { Button } from "@agent-hub/ui";
import { AuthShell } from "@/components/auth/auth-shell";
import { LoginForm } from "@/components/auth/login-form";
import { getSession } from "@/lib/auth";
import { continueLabel, failedLinkPath, resetPath } from "@/lib/auth/links";
import { accountOffer } from "@/lib/auth/registration";
import { internalPath } from "@/lib/internal-path";

/* noindex comes from the root layout. robots.ts leaves /login crawlable so that
   a crawler can read it: every marketing page links here. */
export const metadata: Metadata = { title: "Log in | Ciele" };

const LINK_NOTICE = "That link is not valid any more, or it was opened in another browser.";

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string | string[]; next?: string | string[] }>;
}) {
  // Demo mode has no auth: go straight in.
  if (!isSupabaseConfigured()) redirect("/");

  // Reading the query makes this a request-time render, which the sign-up
  // link needs: the published image is built without the self-host marker.
  const { error, next: asked } = await searchParams;
  const linkFailed = error === "link";
  const next = typeof asked === "string" ? internalPath(asked, "/") : "/";

  // The middleware lets a signed-in visitor through for this notice only.
  const session = linkFailed ? await getSession() : null;
  if (session) {
    return (
      <AuthShell
        title="Link not valid"
        subtitle={`${LINK_NOTICE} You are signed in as ${session.email}.`}
      >
        <Button className="w-full" nativeButton={false} render={<Link href={next} />}>
          {continueLabel(next)}
        </Button>
      </AuthShell>
    );
  }

  const notice = linkFailed && (
    <>
      {LINK_NOTICE} If you confirmed your address, log in. If not,{" "}
      <Link href={failedLinkPath(resetPath(next))} className="font-medium underline hover:no-underline">
        request a new link
      </Link>{" "}
      and set your password again.
    </>
  );

  return (
    <AuthShell title="Log in to Ciele">
      <LoginForm offer={accountOffer()} notice={notice} />
    </AuthShell>
  );
}
