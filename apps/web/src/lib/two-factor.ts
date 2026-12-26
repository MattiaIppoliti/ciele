import { createHash, randomBytes } from "node:crypto";
import { brandMemberEmail, sendEmail } from "@agent-hub/agent";
import { reportError } from "@agent-hub/diagnostics";
import { actionRefusal } from "@/lib/action-error";
import { requireSession } from "@/lib/authz";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import { createSupabaseServiceClient, isSupabaseServiceConfigured } from "@/lib/supabase/service";
import { getWidgetDb } from "@/lib/widget-db";

/**
 * A person's own sign-in: where they are signed in, their authenticator apps
 * and their recovery codes. It belongs to the account, not to an Organization,
 * so it talks to Supabase Auth and to the functions of 20261229120000 and not
 * to the `Db` seam.
 */

export interface SignedInDevice {
  id: string;
  createdAt: string;
  lastActiveAt: string;
  userAgent: string | null;
  current: boolean;
}

export interface AccountSecurity {
  sessions: SignedInDevice[];
  /** The authenticator apps that are turned on. */
  apps: { id: string; name: string | null; createdAt: string }[];
  codesLeft: number;
  /** The Organizations that require a second factor of this person. */
  requiredBy: string[];
}

export type AccountSecurityRead = { status: "ready"; security: AccountSecurity } | { status: "demo" | "unavailable" };

/**
 * What Settings, Security shows. `my_security` answers only while the
 * database enforces the gate, so "unavailable" covers a migration that has not
 * landed and a deployment where the gate is off, and the tab then offers
 * nothing it could not keep.
 */
export async function readAccountSecurity(): Promise<AccountSecurityRead> {
  const session = await requireSession();
  if (session.demo) return { status: "demo" };
  // Codes and resets are written with the service key.
  if (!isSupabaseServiceConfigured()) return { status: "unavailable" };
  const supabase = await createSupabaseServerClient();
  const { data, error } = await supabase.rpc("my_security");
  return error || !data ? { status: "unavailable" } : { status: "ready", security: data as AccountSecurity };
}

/** What the person scans, or types when they cannot scan. */
export interface Enrolment {
  id: string;
  /** The QR code, ready for an `img`. */
  qr: string;
  key: string;
}

const WRONG_CODE = "That code is not right. Check the time on your phone and try again.";
const RECOVERY_CODES = 10;

type AuthFailure = { status?: number; code?: string };

const isWrongCode = (error: AuthFailure) =>
  error.code === "mfa_verification_failed" || error.code === "mfa_challenge_expired";

/** Auth's failure in words for the person. The rest is reported, not shown. */
function authRefusal(error: AuthFailure, fallback: string): Error {
  // Every person here reaches Auth from the server's address, so a busy
  // morning can run into the limit without anyone guessing.
  if (error.status === 429) return actionRefusal("Too many attempts. Wait a minute and try again.");
  if (isWrongCode(error)) return actionRefusal(WRONG_CODE);
  reportError("auth.two_factor", error);
  return actionRefusal(fallback);
}

async function readFactors() {
  const { auth } = await createSupabaseServerClient();
  const { data, error } = await auth.mfa.listFactors();
  if (error) throw authRefusal(error, "Your sign-in could not be read. Try again.");
  return { mfa: auth.mfa, all: data.all, verified: data.totp };
}

/**
 * Checks a code against the person's apps. A right one also finishes a
 * sign-in: Auth answers with a token at the higher level, and the cookies take
 * it. That token is what adding or removing an app needs. Returns the app the
 * code came from; `except` leaves one out.
 */
export async function verifyCode(input: string, except?: string): Promise<string> {
  const code = input.replace(/\s/g, "");
  if (!/^\d{6}$/.test(code)) throw actionRefusal(WRONG_CODE);
  const { mfa, verified } = await readFactors();
  for (const { id } of verified) {
    if (id === except) continue;
    const { error } = await mfa.challengeAndVerify({ factorId: id, code });
    if (!error) return id;
    if (!isWrongCode(error)) throw authRefusal(error, "Your code could not be checked. Try again.");
  }
  throw actionRefusal(WRONG_CODE);
}

/** Starts a new app. It changes nothing until its first code is confirmed. */
export async function startEnrolment(): Promise<Enrolment> {
  const { mfa, all, verified } = await readFactors();
  // An enrolment someone closed halfway. Auth refuses a name used twice.
  for (const factor of all) {
    if (factor.status === "unverified") await mfa.unenroll({ factorId: factor.id });
  }
  const names = new Set(verified.map((factor) => factor.friendly_name));
  let name = "Authenticator app";
  for (let n = 2; names.has(name); n += 1) name = `Authenticator app ${n}`;
  const { data, error } = await mfa.enroll({ factorType: "totp", friendlyName: name, issuer: "Ciele" });
  if (error) throw authRefusal(error, "The app could not be added. Try again.");
  // The library puts the raw SVG in the address, where a `#` cuts it short.
  const svg = data.totp.qr_code.slice(data.totp.qr_code.indexOf(",") + 1);
  return { id: data.id, qr: `data:image/svg+xml;utf8,${encodeURIComponent(svg)}`, key: data.totp.secret };
}

/**
 * Turns the new app on. The first one also brings the recovery codes: shown
 * once, so `codes` is null for a second app, and `codesFailed` says that they
 * could not be kept and the person has to create them again.
 */
export async function confirmEnrolment(
  userId: string,
  factorId: string,
  input: string
): Promise<{ codes: string[] | null; codesFailed: boolean }> {
  const { mfa, verified } = await readFactors();
  const { error } = await mfa.challengeAndVerify({ factorId, code: input.replace(/\s/g, "") });
  if (error) {
    throw error.code === "validation_failed"
      ? actionRefusal(WRONG_CODE)
      : authRefusal(error, "The app could not be turned on. Try again.");
  }
  if (verified.length) return { codes: null, codesFailed: false };
  await recordAccountEvent(userId, "account.twoFactor.enable");
  // The app is on by now, so a failure here must not read as "not turned on".
  const codes = await createRecoveryCodes(userId).catch(() => null);
  return { codes, codesFailed: codes === null };
}

const hashCode = (code: string) =>
  createHash("sha256").update(code.toUpperCase().replace(/[^A-Z2-7]/g, "")).digest("hex");

/** 80 random bits as 16 letters and digits: 32 divides 256, so every one is
 * equally likely. Nobody guesses that, and a plain SHA-256 is enough to store. */
function newRecoveryCode(): string {
  const code = Array.from(randomBytes(16), (byte) => "ABCDEFGHIJKLMNOPQRSTUVWXYZ234567"[byte % 32]).join("");
  return code.replace(/(.{4})(?!$)/g, "$1-");
}

/** Ten new codes in place of the old ones. The only time they can be read. */
export async function createRecoveryCodes(userId: string): Promise<string[]> {
  const codes = Array.from({ length: RECOVERY_CODES }, newRecoveryCode);
  await service("replace_recovery_codes", { p_user: userId, p_hashes: codes.map(hashCode) });
  return codes;
}

/**
 * Removes one app of several, with a code from another one: the person still
 * has a working app, and Auth lowers every sign-in the removed app had raised,
 * which must not be this one. The last app goes through `turnOff`.
 */
export async function removeApp(factorId: string, code: string): Promise<void> {
  const { mfa, verified } = await readFactors();
  if (verified.length < 2) throw actionRefusal("This is your only app. Turn off two-factor sign-in instead.");
  await verifyCode(code, factorId);
  const { error } = await mfa.unenroll({ factorId });
  if (error) throw authRefusal(error, "The app was not removed. Try again.");
}

/** Every app and every recovery code of the person goes. */
export async function turnOff(userId: string, email: string, code: string): Promise<void> {
  const used = await verifyCode(code);
  const { mfa, verified } = await readFactors();
  // Through Auth, which also lowers the sign-ins each app had raised. The app
  // that raised this one goes last, because removing the others needs it.
  const others = verified.map((factor) => factor.id).filter((id) => id !== used);
  for (const factorId of [...others, used]) {
    const { error } = await mfa.unenroll({ factorId });
    if (error) throw authRefusal(error, "Two-factor sign-in was not turned off. Try again.");
  }
  await service("clear_two_factor", { p_user: userId });
  const { auth } = await createSupabaseServerClient();
  await auth.refreshSession();
  await recordAccountEvent(userId, "account.twoFactor.disable", {
    to: email,
    subject: "Two-factor sign-in was turned off",
    text: "Two-factor sign-in was turned off for your account. Your password is now enough to sign in.",
  });
}

/**
 * Signs in without the phone. The lost apps and the other codes go with the
 * code, and every other device is signed out. Returns false for a wrong code.
 */
export async function redeemRecoveryCode(
  person: { userId: string; sessionId: string; email: string },
  code: string
): Promise<boolean> {
  const used = await service("use_recovery_code", {
    p_user: person.userId,
    p_hash: hashCode(code),
    p_session: person.sessionId,
  });
  if (!used) return false;
  await recordAccountEvent(person.userId, "account.twoFactor.recover", {
    to: person.email,
    subject: "A recovery code was used to sign in",
    text: "Someone signed in to your account with a recovery code. Two-factor sign-in is now off, and your other devices were signed out. You can set it up again in Settings, Security.",
  });
  return true;
}

/** The Organizations that require a second factor of this person, by name. A
 * blocked token may not read them itself. */
export async function twoFactorRequiredBy(userId: string): Promise<string[]> {
  return ((await service("two_factor_required_by", { p_user: userId })) as string[] | null) ?? [];
}

/** Which of these people have an app turned on. */
export async function twoFactorUsers(userIds: string[]): Promise<string[]> {
  return ((await service("two_factor_users", { p_users: userIds })) as string[] | null) ?? [];
}

/** For a Member who lost their phone and their codes. The database refuses an
 * account that opens another Organization too (20261229120100). */
export async function resetMemberTwoFactor(
  organizationId: string,
  member: { userId: string; email: string }
): Promise<"reset" | "elsewhere" | "off"> {
  const outcome = (await service("reset_member_two_factor", {
    p_organization: organizationId,
    p_user: member.userId,
  })) as "reset" | "elsewhere" | "off";
  if (outcome === "reset") {
    await tellPerson({
      to: member.email,
      subject: "Your two-factor sign-in was reset",
      text: "An administrator of your organization reset your two-factor sign-in and signed you out on every device. Sign in with your password, then set it up again in Settings, Security.",
    }, organizationId).catch((error) => reportError("auth.two_factor", error, { operation: "members.twoFactor.reset" }));
  }
  return outcome;
}

async function service(name: string, args: Record<string, unknown>): Promise<unknown> {
  const { data, error } = await createSupabaseServiceClient().rpc(name, args);
  if (error) {
    reportError("auth.two_factor", error, { operation: name });
    throw actionRefusal("Something went wrong. Try again.");
  }
  return data;
}

interface AccountMail {
  to: string;
  subject: string;
  text: string;
}

/** An email about the person's own sign-in, in the look of `organizationId`. */
async function tellPerson(mail: AccountMail, organizationId: string | null): Promise<void> {
  if (!mail.to) return;
  const brand = organizationId ? await getWidgetDb().getOrganizationBrand(organizationId).catch(() => null) : null;
  const paragraphs = [mail.text, "If you did not expect this, tell an administrator of your organization now."];
  await sendEmail(brandMemberEmail(
    { to: mail.to, subject: mail.subject, body: paragraphs.join("\n\n") },
    brand,
    { text: mail.text, paragraphs }
  ));
}

/**
 * A sign-in belongs to the person and not to an Organization, so its history
 * goes into the audit log of each one they belong to, and to their inbox.
 * Neither may undo what already happened.
 */
async function recordAccountEvent(
  userId: string,
  operation: string,
  mail?: AccountMail
): Promise<void> {
  try {
    const db = getWidgetDb();
    const { data } = await createSupabaseServiceClient()
      .from("organization_members")
      .select("organization_id")
      .eq("user_id", userId);
    const organizationIds = (data ?? []).map((row) => row.organization_id as string);
    for (const organizationId of organizationIds) {
      await db.recordAuditEntry({
        organizationId, operation, effect: "write", entities: [{ kind: "members" }],
        memberId: userId, memberName: null, memberEmail: null,
        apiKeyId: null, teammateId: null, agentAuthor: null, surface: "console", outcome: "ok",
      });
    }
    if (mail) await tellPerson(mail, organizationIds.length === 1 ? organizationIds[0] : null);
  } catch (error) {
    reportError("auth.two_factor", error, { operation });
  }
}
