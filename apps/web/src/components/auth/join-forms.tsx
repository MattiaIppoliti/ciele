"use client";

import { useActionState, useState } from "react";
import { Button } from "@agent-hub/ui";
import { Input } from "@/components/motion/input";
import { EMPTY_AUTH_FORM_STATE } from "@/app/auth/form-state";
import { acceptInviteAction, createInvitedAccountAction } from "@/app/join/actions";
import { FormNotice } from "@/components/auth/form-notice";

/** Joining is a press, never a side effect of opening the link. */
export function JoinButton({ token, label }: { token: string; label: string }) {
  const [state, formAction, pending] = useActionState(acceptInviteAction, EMPTY_AUTH_FORM_STATE);
  return (
    <form action={formAction} className="space-y-3">
      <input type="hidden" name="token" value={token} />
      <Button loading={pending} type="submit" className="w-full" disabled={pending}>
        {pending ? "Joining…" : label}
      </Button>
      {state.error ? (
        <p role="alert" className="text-destructive text-sm">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}

/**
 * Create the account an invitation is waiting for. An invitation that names
 * an address fixes the field: the server uses the invited address whatever is
 * posted, the field only shows it. With `byMail` there is no password to
 * choose yet: that happens after the link sent to the address is followed.
 */
export function InviteSignupForm({
  token,
  invitedEmail,
  byMail,
}: {
  token: string;
  invitedEmail: string | null;
  byMail: boolean;
}) {
  const [state, formAction, pending] = useActionState(
    createInvitedAccountAction,
    EMPTY_AUTH_FORM_STATE
  );
  const [email, setEmail] = useState(invitedEmail ?? "");
  const [password, setPassword] = useState("");

  return (
    <form action={formAction} className="space-y-4">
      <FormNotice>{state.notice}</FormNotice>
      <input type="hidden" name="token" value={token} />
      <Input
        id="email"
        name="email"
        label="Email"
        density="comfortable"
        value={email}
        onChange={(event) => setEmail(event.target.value)}
        type="email"
        autoComplete="email"
        placeholder="my@email.com"
        readOnly={invitedEmail !== null}
        error={byMail ? (state.error ?? undefined) : Boolean(state.error)}
        required
      />
      {byMail ? (
        <p className="text-muted-foreground text-sm">
          We send a link to this address. Open it to choose your password and join.
        </p>
      ) : (
        <Input
          id="password"
          name="password"
          label="Choose a password"
          density="comfortable"
          value={password}
          onChange={(event) => setPassword(event.target.value)}
          type="password"
          autoComplete="new-password"
          placeholder="At least 8 characters"
          minLength={8}
          error={state.error ?? undefined}
          required
        />
      )}
      <Button loading={pending} type="submit" className="w-full" disabled={pending}>
        {byMail
          ? pending ? "Sending…" : "Send link"
          : pending ? "Creating account…" : "Create account"}
      </Button>
    </form>
  );
}
