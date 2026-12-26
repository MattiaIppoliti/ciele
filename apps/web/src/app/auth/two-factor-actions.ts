"use server";

import { getTwoFactorRequirementOp, resetMemberTwoFactorOp, setTwoFactorRequirementOp } from "@ciele/ops";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { actionErrorMessage, actionRefusal } from "@/lib/action-error";
import { getSessionState } from "@/lib/auth";
import { requireSession } from "@/lib/authz";
import { runOperation } from "@/lib/operations";
import { sessionBlockPath } from "@/lib/session-block";
import { resolveHome } from "@/lib/server-start-page";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  confirmEnrolment,
  createRecoveryCodes,
  readAccountSecurity,
  redeemRecoveryCode,
  removeApp,
  startEnrolment,
  turnOff,
  verifyCode,
  type Enrolment,
} from "@/lib/two-factor";
import { afterTwoFactor } from "@/lib/two-factor-next";
import type { AuthFormState } from "./form-state";

const SECURITY_PATH = "/settings/security";

/** A finished sign-in on a deployment that has one. */
async function requireAccount() {
  const session = await requireSession();
  if (session.demo) throw actionRefusal("Not available in the demo.");
  return session;
}

/** Who may add an app: a finished sign-in, or one held back only because an
 * Organization requires the app that is about to be added. */
async function requireEnrolling(): Promise<string> {
  const state = await getSessionState();
  if (state.status === "blocked" && state.block === "two_factor_setup") return state.userId;
  return (await requireAccount()).userId;
}

/** Signs one of the person's own devices out. The database checks whose it is. */
export async function endSessionAction(id: string): Promise<void> {
  await requireAccount();
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.rpc("end_my_session", { p_id: id });
  if (error) throw actionRefusal("That device was not signed out. Try again.");
  revalidatePath(SECURITY_PATH);
}

export async function endOtherSessionsAction(): Promise<void> {
  await requireAccount();
  const supabase = await createSupabaseServerClient();
  const { error } = await supabase.auth.signOut({ scope: "others" });
  if (error) throw actionRefusal("Your other devices were not signed out. Try again.");
  revalidatePath(SECURITY_PATH);
}

export async function startEnrolmentAction(): Promise<Enrolment> {
  await requireEnrolling();
  return startEnrolment();
}

export async function confirmEnrolmentAction(factorId: string, code: string) {
  const result = await confirmEnrolment(await requireEnrolling(), factorId, code);
  revalidatePath(SECURITY_PATH);
  return result;
}

export async function createRecoveryCodesAction(code: string): Promise<string[]> {
  const { userId } = await requireAccount();
  await verifyCode(code);
  const codes = await createRecoveryCodes(userId);
  revalidatePath(SECURITY_PATH);
  return codes;
}

export async function removeAppAction(factorId: string, code: string): Promise<void> {
  await requireAccount();
  await removeApp(factorId, code);
  revalidatePath(SECURITY_PATH);
}

export async function turnOffTwoFactorAction(code: string): Promise<void> {
  const { userId, email } = await requireAccount();
  const read = await readAccountSecurity();
  if (read.status !== "ready") throw actionRefusal("Two-factor sign-in was not turned off. Try again.");
  const [organization] = read.security.requiredBy;
  if (organization) throw actionRefusal(`${organization} requires two-factor sign-in.`);
  await turnOff(userId, email, code);
  revalidatePath(SECURITY_PATH);
}

/** The second step of signing in. */
export async function verifySignInAction(_previous: AuthFormState, formData: FormData): Promise<AuthFormState> {
  const state = await getSessionState();
  if (state.status === "signed_out") redirect("/login");
  if (state.status === "blocked") {
    if (state.block !== "two_factor") redirect(sessionBlockPath(state.block));
    try {
      await verifyCode(String(formData.get("code") ?? ""));
    } catch (error) {
      return { error: actionErrorMessage(error, "Your code could not be checked. Try again.") };
    }
  }
  redirect(await resolveHome(afterTwoFactor(String(formData.get("next") ?? ""))));
}

export async function redeemRecoveryCodeAction(code: string): Promise<void> {
  const state = await getSessionState();
  if (state.status !== "blocked" || state.block !== "two_factor") {
    throw actionRefusal("You no longer need a code. Reload the page.");
  }
  if (!(await redeemRecoveryCode(state, code))) throw actionRefusal("That recovery code is not right, or it was already used.");
}

/** Leaves an unfinished sign-in. Local, because whoever knows only the
 * password must not be able to sign the person out on their own devices. */
export async function leaveSignInAction(): Promise<void> {
  const supabase = await createSupabaseServerClient();
  await supabase.auth.signOut({ scope: "local" });
  redirect("/login");
}

export async function readTwoFactorRequirementAction() {
  return runOperation(getTwoFactorRequirementOp, {});
}

export async function setTwoFactorRequirementAction(required: boolean): Promise<void> {
  await runOperation(setTwoFactorRequirementOp, { required });
}

export async function resetMemberTwoFactorAction(userId: string): Promise<void> {
  await runOperation(resetMemberTwoFactorOp, { userId });
}
