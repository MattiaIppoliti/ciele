"use server";

import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import {
  RECOVERY_NOTICE,
  RESET_PATH,
  authLinkOrigin,
  confirmLink,
  failedLinkPath,
  normalizeEmail,
  passwordProblem,
  resetPath,
  signUpProblem,
} from "@/lib/auth/links";
import { registrationOpen } from "@/lib/auth/registration";
import { RESET_MARKER_COOKIE, mayResetPassword } from "@/lib/auth/reset-marker";
import { internalPath } from "@/lib/internal-path";
import { clientAddress, createRateLimiter } from "@/lib/rate-limit";
import { sessionBlockPath } from "@/lib/session-block";
import { resolveHome } from "@/lib/server-start-page";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import type { AuthFormState } from "./form-state";

function formValue(formData: FormData, name: string) {
  return String(formData.get(name) ?? "").trim();
}

/**
 * Account emails cost money and reach strangers, so the two actions that send
 * one share a budget per caller. In process, like the sales form's limiter:
 * it turns a flood into work, and the auth service keeps its own limits.
 */
const mailLimiter = createRateLimiter({ limit: 5, windowMs: 10 * 60 * 1000 });

const TOO_MANY = "Too many requests. Wait a few minutes and try again.";

export async function signInWithPasswordAction(
  _previous: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signInWithPassword({
    email: formValue(formData, "email"),
    password: String(formData.get("password") ?? ""),
  });
  if (error) return { error: error.message };
  const next = internalPath(formValue(formData, "next"), "/");
  // The database holds the token back until the code is in, so any other page
  // would send the person here anyway.
  const secondStep = data.user.factors?.some((factor) => factor.status === "verified");
  redirect(secondStep ? sessionBlockPath("two_factor", next) : await resolveHome(next));
}

/**
 * Create the first accounts of a self-hosted install. Refused everywhere
 * else: the check is here and not only on the page, because a Server Action
 * is callable by anyone who has seen its id.
 */
export async function signUpAction(
  _previous: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  if (!registrationOpen()) {
    return { error: signUpProblem({ code: "signup_disabled" }) };
  }
  const email = normalizeEmail(formValue(formData, "email"));
  if (!email) return { error: "Enter a valid email address." };
  const password = String(formData.get("password") ?? "");
  const weak = passwordProblem(password);
  if (weak) return { error: weak };

  const requestHeaders = await headers();
  if (!mailLimiter.check(`signup:${clientAddress(requestHeaders)}`).allowed) {
    return { error: TOO_MANY };
  }

  const next = internalPath(formValue(formData, "next"), "/");
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.auth.signUp({
    email,
    password,
    options: { emailRedirectTo: confirmLink(authLinkOrigin(requestHeaders), next) },
  });
  if (error) return { error: signUpProblem(error) };
  // A session means the install confirms accounts by itself (no mail server).
  if (data.session) redirect(await resolveHome(next));
  return {
    error: null,
    notice:
      "Check your inbox for a confirmation link. If you already have an account, log in.",
  };
}

/**
 * How long every recovery request takes to answer, at least. The auth service
 * returns at once for an unknown address and hands a mail over for a known
 * one, so an answer sent as soon as it is ready tells the two apart.
 */
const RECOVERY_ANSWER_MS = 1500;

/**
 * Ask for a recovery link. The answer is the same sentence, after the same
 * wait, for a known address, an unknown one, and a failed send: anything else
 * would tell a stranger who has an account here. Failures are logged for the
 * operator.
 */
export async function requestPasswordResetAction(
  _previous: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const email = normalizeEmail(formValue(formData, "email"));
  if (!email) return { error: "Enter a valid email address." };

  const requestHeaders = await headers();
  if (!mailLimiter.check(`recover:${clientAddress(requestHeaders)}`).allowed) {
    return { error: TOO_MANY };
  }

  const held = new Promise((resolve) => setTimeout(resolve, RECOVERY_ANSWER_MS));
  try {
    const supabase = await createSupabaseServerClient();
    const { error } = await supabase.auth.resetPasswordForEmail(email, {
      redirectTo: confirmLink(
        authLinkOrigin(requestHeaders),
        resetPath(formValue(formData, "next")),
      ),
    });
    if (error) {
      console.error("[auth] password recovery request failed:", error.code ?? error.message);
    }
  } catch (error) {
    console.error("[auth] password recovery request failed:", error);
  }
  await held;
  return { error: null, notice: RECOVERY_NOTICE };
}

/**
 * Set a new password for the signed-in account. The session comes from a
 * recovery link (`/auth/confirm`); without one there is nobody to update, and
 * a session that did not come from one is refused (`reset-marker.ts`).
 */
export async function updatePasswordAction(
  _previous: AuthFormState,
  formData: FormData
): Promise<AuthFormState> {
  const password = String(formData.get("password") ?? "");
  const problem = passwordProblem(password, String(formData.get("confirm") ?? ""));
  if (problem) return { error: problem };

  const supabase = await createSupabaseServerClient();
  const { data: current } = await supabase.auth.getUser();
  const cookieStore = await cookies();
  if (
    !current.user ||
    !mayResetPassword(cookieStore.get(RESET_MARKER_COOKIE)?.value, current.user.id)
  ) {
    // The page that says so and sends a new link, with the invitation kept.
    redirect(failedLinkPath(resetPath(formValue(formData, "next"))));
  }

  const { error } = await supabase.auth.updateUser({ password });
  if (error) {
    // Auth wants the code from the phone before it changes this password.
    if (error.code === "insufficient_aal") {
      redirect(sessionBlockPath("two_factor", resetPath(formValue(formData, "next"))));
    }
    return {
      error:
        error.code === "weak_password" || error.code === "same_password"
          ? error.message
          : "The password was not changed. Request a new link and try again.",
    };
  }
  cookieStore.delete({ name: RESET_MARKER_COOKIE, path: RESET_PATH });
  // Whoever knew the old password is signed out everywhere else, once the
  // access token they already hold expires (an hour at most). The password is
  // changed either way, so a failure here is the operator's to know about.
  const { error: signOutError } = await supabase.auth
    .signOut({ scope: "others" })
    .catch((thrown: unknown) => ({ error: thrown }));
  if (signOutError) {
    console.error("[auth] other sessions were not signed out after a password reset:", signOutError);
  }
  const next = internalPath(formValue(formData, "next"), "/");
  redirect(await resolveHome(next));
}
