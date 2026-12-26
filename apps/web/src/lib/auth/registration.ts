/**
 * Who may create an account without an invitation.
 *
 * Nobody on the hosted product: access there starts with a sales conversation
 * or an invitation. A self-hosted install has no sales team, so its operator
 * has to be able to create the first account from the browser.
 *
 * The signal is explicit on purpose. `CIELE_SELF_HOSTED=1` is set by the
 * self-host stack (`deploy/docker-compose.yml`) and by nothing else, so a
 * deployment that does not say what it is reads as hosted and stays closed.
 * The edition of the code is not the signal: the published image and the
 * hosted product are built from the same tree.
 *
 * `DISABLE_SIGNUP` is the switch the stack already hands to the auth service.
 * Reading it here keeps the page and the service in step: when the operator
 * closes sign-up, the form goes away instead of failing on submit.
 */

type Env = Record<string, string | undefined>;

const TRUE = new Set(["1", "true", "yes", "on"]);

function flag(value: string | undefined): boolean {
  return TRUE.has((value ?? "").trim().toLowerCase());
}

export function isSelfHosted(env: Env = process.env): boolean {
  return (env.CIELE_SELF_HOSTED ?? "").trim() === "1";
}

/**
 * Whether this install creates accounts with no mailbox behind them: a
 * self-hosted stack that confirms addresses by itself, which is how it runs
 * with no mail server. `MAILER_AUTOCONFIRM` is the switch the auth service
 * reads, handed to the app by the same compose file. Everywhere else an
 * account's address is proven by a link sent to it, so an unset value reads
 * as "ask for the proof".
 */
export function accountsConfirmWithoutMail(env: Env = process.env): boolean {
  return isSelfHosted(env) && flag(env.MAILER_AUTOCONFIRM);
}

export function registrationOpen(env: Env = process.env): boolean {
  return isSelfHosted(env) && !flag(env.DISABLE_SIGNUP);
}

/**
 * What the log-in page offers a visitor with no account. An install whose
 * operator closed sign-up has no sales form, so there an invitation is the way.
 */
export function accountOffer(env: Env = process.env): "signup" | "sales" | "invitation" {
  if (registrationOpen(env)) return "signup";
  return isSelfHosted(env) ? "invitation" : "sales";
}
