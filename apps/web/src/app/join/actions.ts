"use server";

import { randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { revalidatePath } from "next/cache";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/app/auth/form-state";
import { ACTIVE_ORG_COOKIE, getSession } from "@/lib/auth";
import { acceptRefusal, isInviteToken } from "@/lib/auth/join-state";
import {
  authLinkOrigin,
  confirmLink,
  normalizeEmail,
  passwordProblem,
  resetPath,
  signUpProblem,
} from "@/lib/auth/links";
import { accountsConfirmWithoutMail } from "@/lib/auth/registration";
import { getDb } from "@/lib/data";
import { recordAuditOutcome } from "@ciele/ops";
import { clientAddress, createRateLimiter } from "@/lib/rate-limit";
import { resolveHome } from "@/lib/server-start-page";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  createSupabaseServiceClient,
  isSupabaseServiceConfigured,
} from "@/lib/supabase/service";

const NOT_VALID = "This invitation is not valid or was already used.";

/**
 * Join the invitation's Organization as the signed-in account. The database
 * decides (expiry, the invited address, single use); this only carries its
 * answer back and points the console at the Organization just joined.
 */
export async function acceptInviteAction(
  _previous: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const token = String(formData.get("token") ?? "");
  if (!isInviteToken(token)) return { error: NOT_VALID };
  const session = await getSession();
  if (!session) redirect(`/login?next=${encodeURIComponent(`/join/${token}`)}`);

  let organizationId: string;
  try {
    const db = await getDb();
    organizationId = await db.acceptInvite(token);
  } catch (error) {
    return { error: acceptRefusal(error) };
  }
  await recordJoin(organizationId, session.userId, session.email);
  if (!session.demo && organizationId) {
    (await cookies()).set(ACTIVE_ORG_COOKIE, organizationId, {
      path: "/",
      httpOnly: true,
      sameSite: "lax",
    });
  }
  revalidatePath("/", "layout");
  redirect(await resolveHome());
}

/**
 * A join is a membership change, so it goes in the joined Organization's
 * audit log like the invitation that led to it. Best effort, as every audit
 * write is: the person has joined whether or not the line was recorded.
 */
async function recordJoin(organizationId: string, userId: string, email: string) {
  try {
    const db = await getDb();
    const member = (await db.listMembers(organizationId)).find((row) => row.userId === userId);
    await recordAuditOutcome(
      { organizationId, userId, role: member?.role ?? "viewer", actorEmail: email, db },
      {
        operation: "invites.accept",
        effect: "write",
        entities: [{ kind: "members" }],
        outcome: "ok",
      },
      { targetLabel: email }
    );
  } catch {
    /* recordAuditOutcome reports its own failures */
  }
}

/** Account creations per caller; the auth service keeps its own limits. */
const limiter = createRateLimiter({ limit: 5, windowMs: 10 * 60 * 1000 });

/** A password nobody knows, for an account whose owner has not chosen one. */
function unknownPassword(): string {
  // The suffix meets any character rule the auth service may be set to.
  return `${randomBytes(32).toString("base64url")}aA1!`;
}

const NOT_SENT = "The message was not sent. Wait a few minutes and try again.";

/**
 * Create the account of an invited address without letting whoever holds the
 * link choose its password, then mail that address a link to choose one.
 *
 * An invitation link can be forwarded or leaked. A password typed next to it
 * would become the account's the moment the real owner confirmed the address,
 * so none is taken: the account starts unconfirmed with a password nobody
 * knows, and the mailed link confirms the address, opens the reset page and
 * continues to the invitation. An account that already existed gets the same
 * message and the same answer. If that account was never confirmed, the
 * password it was created with is dropped too: nobody proved who chose it.
 *
 * Through the service role, so it works with public sign-up switched off. A
 * deployment without one can only ask the public endpoint, which mails its
 * own confirmation; it carries the same destination.
 */
async function mailInvitedAccount(
  supabase: SupabaseClient,
  email: string,
  redirectTo: string | undefined
): Promise<AuthFormState> {
  const sent: AuthFormState = {
    error: null,
    notice: `We sent a message to ${email}. Open its link in this browser and choose your password, then select Join. If you already have an account, you can log in.`,
  };

  if (isSupabaseServiceConfigured()) {
    const service = createSupabaseServiceClient();
    const { error } = await service.auth.admin.createUser({
      email,
      password: unknownPassword(),
      email_confirm: false,
    });
    if (error && error.code !== "email_exists" && error.code !== "user_already_exists") {
      return { error: signUpProblem(error) };
    }
    if (error && !(await dropUnprovenPassword(service, email))) return { error: NOT_SENT };
  } else {
    const { data, error } = await supabase.auth.signUp({
      email,
      password: unknownPassword(),
      options: { emailRedirectTo: redirectTo },
    });
    if (error && error.code !== "user_already_exists") return { error: signUpProblem(error) };
    if (!error && !data.session) return sent;
    // The auth service confirmed the address without a message, which proves
    // nothing about who is asking.
    if (data.session) await supabase.auth.signOut({ scope: "local" });
  }

  const { error } = await supabase.auth.resetPasswordForEmail(email, { redirectTo });
  if (error) {
    console.error("[auth] invited account message was not sent:", error.code ?? error.message);
    return { error: NOT_SENT };
  }
  return sent;
}

/** False only when an unconfirmed account kept the password it had. */
async function dropUnprovenPassword(service: SupabaseClient, email: string): Promise<boolean> {
  // `profiles.email` is only where to look, a Member may edit their own row:
  // the auth service's record decides.
  const { data, error } = await service.from("profiles").select("id").eq("email", email).limit(20);
  if (error) return false;
  for (const { id } of data ?? []) {
    const { data: found } = await service.auth.admin.getUserById(id);
    const user = found?.user;
    if (!user || user.email?.toLowerCase() !== email || user.email_confirmed_at) continue;
    const updated = await service.auth.admin.updateUserById(id, { password: unknownPassword() });
    if (updated.error) return false;
  }
  return true;
}

/**
 * Create the account an invitation is waiting for, from the invitation page.
 *
 * The invitation is the permission: it is read again here, and an expired or
 * used one creates nothing. An invitation that names an address creates the
 * account for that address only, whatever the form posts, and its password is
 * chosen after the mailbox is proven (`mailInvitedAccount`).
 *
 * The exception is a self-hosted install that confirms accounts with no mail
 * server (`accountsConfirmWithoutMail`): there is no message to wait for, so
 * the password on the form is the account's and the person joins directly.
 * Where that install has public sign-up switched off, the service role
 * creates the account, because an admin of the Organization named the
 * address. A link that names no address gets no such path, because nothing
 * ties it to one person.
 */
export async function createInvitedAccountAction(
  _previous: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const token = String(formData.get("token") ?? "");
  if (!isInviteToken(token)) return { error: NOT_VALID };

  const requestHeaders = await headers();
  if (!limiter.check(`invited:${clientAddress(requestHeaders)}`).allowed) {
    return { error: "Too many requests. Wait a few minutes and try again." };
  }

  const db = await getDb();
  const preview = await db.previewInvite(token).catch(() => null);
  if (!preview) return { error: NOT_VALID };
  if (preview.expired) {
    return {
      error: "This invitation has expired. Ask an admin of the Organization to send it again.",
    };
  }

  const joinPath = `/join/${token}`;
  const supabase = await createSupabaseServerClient();
  const invitedEmail = normalizeEmail(preview.email);
  if (invitedEmail && !accountsConfirmWithoutMail()) {
    return mailInvitedAccount(
      supabase,
      invitedEmail,
      confirmLink(authLinkOrigin(requestHeaders), resetPath(joinPath))
    );
  }

  const email = invitedEmail ?? normalizeEmail(String(formData.get("email") ?? ""));
  if (!email) return { error: "Enter a valid email address." };
  const password = String(formData.get("password") ?? "");
  const weak = passwordProblem(password);
  if (weak) return { error: weak };

  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: {
      emailRedirectTo: confirmLink(
        authLinkOrigin(requestHeaders),
        // An addressed invitation waits for a message here only when the auth
        // service and `MAILER_AUTOCONFIRM` disagree: choose the password again.
        invitedEmail ? resetPath(joinPath) : joinPath
      ),
    },
  });

  if (!error) {
    if (data.session) redirect(joinPath);
    return {
      error: null,
      notice:
        "Check your inbox for a confirmation link, then open this invitation again. If you already have an account, log in.",
    };
  }

  if (error.code !== "signup_disabled" || !invitedEmail || !isSupabaseServiceConfigured()) {
    return { error: signUpProblem(error) };
  }

  const created = await createSupabaseServiceClient().auth.admin.createUser({
    email: invitedEmail,
    password,
    email_confirm: true,
  });
  if (created.error) return { error: signUpProblem(created.error) };

  const signedIn = await supabase.auth.signInWithPassword({ email: invitedEmail, password });
  if (signedIn.error) {
    return { error: null, notice: "Your account is ready. Log in to accept the invitation." };
  }
  redirect(joinPath);
}
