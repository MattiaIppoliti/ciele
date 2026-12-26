import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { cache } from "react";
import type { InvitePreview } from "@agent-hub/core";
import { isSupabaseConfigured } from "@agent-hub/db";
import { signOutAction } from "@/app/actions";
import { AuthShell } from "@/components/auth/auth-shell";
import { InviteSignupForm, JoinButton } from "@/components/auth/join-forms";
import { Button } from "@agent-hub/ui";
import { getSession } from "@/lib/auth";
import { isInviteToken, joinState } from "@/lib/auth/join-state";
import { accountsConfirmWithoutMail } from "@/lib/auth/registration";
import { leaveIfBlocked } from "@/lib/authz";
import { brandLogoUrl, brandedLinkMetadata, getActiveInviteBrand } from "@/lib/branding";
import { getDb } from "@/lib/data";

/** Once per request: the metadata and the page both ask. */
const inviteBrand = cache(async (token: string) =>
  isInviteToken(token) ? getActiveInviteBrand(token) : null
);

const INVITED = "You have been invited to join this organization on Ciele.";

export async function generateMetadata({ params }: { params: Promise<{ token: string }> }): Promise<Metadata> {
  const brand = await inviteBrand((await params).token);
  return brand
    ? brandedLinkMetadata(brand, { title: `Join ${brand.name}`, description: INVITED })
    : { title: "Invitation | Ciele" };
}

/**
 * `undefined` when the database cannot describe the link yet (it is one
 * migration behind this page); the page then still offers sign-in and Join.
 */
async function readPreview(token: string): Promise<InvitePreview | null | undefined> {
  if (!isInviteToken(token)) return null;
  try {
    const db = await getDb();
    return await db.previewInvite(token);
  } catch {
    return undefined;
  }
}

const ASK_ADMIN = "Ask an admin of the Organization to send you a new invitation.";

/**
 * The invitation page. It only reads: opening the link changes nothing, and
 * the person joins by pressing Join (`acceptInviteAction`). A signed-out
 * visitor can log in or create the account the invitation is waiting for.
 */
export default async function JoinPage({
  params,
}: {
  params: Promise<{ token: string }>;
}) {
  const { token } = await params;
  // Demo mode has no accounts to invite.
  if (!isSupabaseConfigured()) redirect("/");
  // Signed in, but not through yet: finish that first, then come back here.
  await leaveIfBlocked(`/join/${token}`);

  const [session, preview, brand] = await Promise.all([
    getSession(),
    readPreview(token),
    inviteBrand(token),
  ]);
  const logo = brand && brandLogoUrl(brand);
  const mark = logo && (
    // eslint-disable-next-line @next/next/no-img-element
    <img src={logo} alt="" className="mb-5 h-12 w-auto max-w-58 object-contain object-left" />
  );
  const state = joinState(preview, session ? session.email : null);
  const loginHref = `/login?next=${encodeURIComponent(`/join/${token}`)}`;

  switch (state.kind) {
    case "missing":
      return (
        <AuthShell
          mark={mark}
          title="Invitation not valid"
          subtitle="This invitation link is not valid or was already used."
        >
          <p className="text-muted-foreground text-sm">{ASK_ADMIN}</p>
        </AuthShell>
      );

    case "expired":
      return (
        <AuthShell
          mark={mark}
          title="Invitation expired"
          subtitle={`This invitation to ${state.organizationName} has expired. An invitation works for 7 days.`}
        >
          <p className="text-muted-foreground text-sm">
            Ask an admin of {state.organizationName} to send it again. The same link then works
            for 7 more days.
          </p>
        </AuthShell>
      );

    case "wrong_email":
      return (
        <AuthShell
          mark={mark}
          title="Invitation for another address"
          subtitle={`This invitation to ${state.organizationName} is for ${state.invitedEmail}. You are signed in as ${state.accountEmail}.`}
        >
          <div className="space-y-4">
            <p className="text-muted-foreground text-sm">
              Sign out, then open the link again and log in with {state.invitedEmail}.
            </p>
            <form action={signOutAction}>
              <Button type="submit" variant="outline" className="w-full">
                Sign out
              </Button>
            </form>
          </div>
        </AuthShell>
      );

    case "ready":
      return (
        <AuthShell
          mark={mark}
          title={`Join ${state.organizationName}`}
          subtitle={`You are invited as ${state.roleName}. You are signed in as ${state.accountEmail}.`}
        >
          <JoinButton token={token} label={`Join ${state.organizationName}`} />
        </AuthShell>
      );

    case "signed_out":
      return (
        <AuthShell
          mark={mark}
          title={`Join ${state.organizationName}`}
          subtitle={
            state.invitedEmail
              ? `You are invited as ${state.roleName}. This invitation is for ${state.invitedEmail}.`
              : `You are invited as ${state.roleName}.`
          }
        >
          <div className="space-y-6">
            <div className="space-y-3">
              <p className="text-sm font-medium">Already have an account?</p>
              <Button variant="outline" className="w-full" nativeButton={false} render={<Link href={loginHref} />}>
                Log in to accept
              </Button>
            </div>
            <div className="space-y-3">
              <p className="text-sm font-medium">New to Ciele? Create your account</p>
              <InviteSignupForm
                token={token}
                invitedEmail={state.invitedEmail}
                byMail={state.invitedEmail !== null && !accountsConfirmWithoutMail()}
              />
            </div>
          </div>
        </AuthShell>
      );

    case "unknown":
      return (
        <AuthShell mark={mark} title="Accept your invitation">
          {state.accountEmail ? (
            <JoinButton token={token} label="Join the Organization" />
          ) : (
            <Button className="w-full" nativeButton={false} render={<Link href={loginHref} />}>
              Log in to accept
            </Button>
          )}
        </AuthShell>
      );
  }
}
