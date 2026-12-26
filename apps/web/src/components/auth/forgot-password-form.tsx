"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { Button } from "@agent-hub/ui";
import { Input } from "@/components/motion/input";
import { requestPasswordResetAction } from "@/app/auth/actions";
import { EMPTY_AUTH_FORM_STATE } from "@/app/auth/form-state";
import { FormNotice } from "@/components/auth/form-notice";

export function ForgotPasswordForm({
  notice = null,
  next = "",
  wayOn,
}: {
  notice?: string | null;
  /** Where to continue after the new password, such as an invitation. */
  next?: string;
  /** Instead of "Back to log in", for somebody who is signed in already. */
  wayOn?: { href: string; label: string };
}) {
  const [state, formAction, pending] = useActionState(
    requestPasswordResetAction,
    EMPTY_AUTH_FORM_STATE
  );
  const [email, setEmail] = useState("");

  return (
    <form action={formAction} className="space-y-4">
      <FormNotice>{state.notice ?? notice}</FormNotice>
      <input type="hidden" name="next" value={next} />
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
        error={state.error ?? undefined}
        required
      />
      <Button loading={pending} type="submit" className="w-full" disabled={pending}>
        {pending ? "Sending…" : "Send link"}
      </Button>
      <p className="text-muted-foreground text-center text-sm">
        <Link
          href={wayOn?.href ?? (next ? `/login?next=${encodeURIComponent(next)}` : "/login")}
          className="text-primary font-medium hover:underline"
        >
          {wayOn?.label ?? "Back to log in"}
        </Link>
      </p>
    </form>
  );
}
