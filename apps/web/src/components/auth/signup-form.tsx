"use client";

import Link from "next/link";
import { useActionState, useState } from "react";
import { Button } from "@agent-hub/ui";
import { Input } from "@/components/motion/input";
import { signUpAction } from "@/app/auth/actions";
import { EMPTY_AUTH_FORM_STATE } from "@/app/auth/form-state";
import { FormNotice } from "@/components/auth/form-notice";

/** Account creation on a self-hosted install (`registrationOpen`). */
export function SignupForm({ next }: { next: string }) {
  const [state, formAction, pending] = useActionState(signUpAction, EMPTY_AUTH_FORM_STATE);
  // A failed action must keep what was typed.
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");

  return (
    <form action={formAction} className="space-y-4">
      <FormNotice>{state.notice}</FormNotice>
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
        error={Boolean(state.error)}
        required
      />
      <Input
        id="password"
        name="password"
        label="Password"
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
      <Button loading={pending} type="submit" className="w-full" disabled={pending}>
        {pending ? "Creating account…" : "Create account"}
      </Button>
      <p className="text-muted-foreground text-center text-sm">
        Already have an account?{" "}
        <Link
          href={next ? `/login?next=${encodeURIComponent(next)}` : "/login"}
          className="text-primary font-medium hover:underline"
        >
          Log in
        </Link>
      </p>
    </form>
  );
}
