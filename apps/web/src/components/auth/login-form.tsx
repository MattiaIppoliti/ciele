"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { Suspense, useActionState, useState } from "react";
import { Button } from "@agent-hub/ui";
import { Input } from "@/components/motion/input";
import { signInWithPasswordAction } from "@/app/auth/actions";
import { EMPTY_AUTH_FORM_STATE } from "@/app/auth/form-state";
import { FormNotice } from "@/components/auth/form-notice";
import type { accountOffer } from "@/lib/auth/registration";

interface LoginFormProps {
  /** What a visitor with no account can do here (`accountOffer`). */
  offer: ReturnType<typeof accountOffer>;
  /** Why the visitor was sent here, when a followed link did not work. */
  notice?: React.ReactNode;
}

function LoginFormInner({ offer, notice = null }: LoginFormProps) {
  const searchParams = useSearchParams();
  const [state, formAction, pending] = useActionState(
    signInWithPasswordAction,
    EMPTY_AUTH_FORM_STATE
  );
  // A failed action must keep the entered credentials for correction.
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const next = searchParams.get("next") ?? "";

  return (
    <form action={formAction} className="space-y-4">
      <FormNotice>{notice}</FormNotice>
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
        // The action reports one error for the pair, shake both fields, print
        // the message once, under the password.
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
        autoComplete="current-password"
        placeholder="••••••••"
        error={state.error ?? undefined}
        required
      />
      <p className="text-right text-sm">
        <Link
          href={next ? `/login/forgot?next=${encodeURIComponent(next)}` : "/login/forgot"}
          className="text-primary font-medium hover:underline"
        >
          Forgot password?
        </Link>
      </p>

      <Button loading={pending} type="submit" className="w-full" disabled={pending}>
        {pending ? "Logging in…" : "Log in"}
      </Button>
      <p className="text-muted-foreground text-center text-sm">
        No account?{" "}
        {offer === "invitation" ? (
          "Ask an admin of your Organization for an invitation."
        ) : offer === "signup" ? (
          <Link
            href={next ? `/signup?next=${encodeURIComponent(next)}` : "/signup"}
            className="text-primary font-medium hover:underline"
          >
            Create account
          </Link>
        ) : (
          <Link
            href="/contact/sales"
            className="text-primary font-medium hover:underline"
          >
            Contact sales
          </Link>
        )}
      </p>
      <p className="text-muted-foreground text-center text-xs">
        By signing in, you agree to our{" "}
        <Link href="/policies/terms-of-service" className="underline hover:no-underline">
          Terms
        </Link>{" "}
        and{" "}
        <Link href="/policies/privacy" className="underline hover:no-underline">
          Privacy Policy
        </Link>
        .
      </p>
    </form>
  );
}

export function LoginForm(props: LoginFormProps) {
  return (
    <Suspense>
      <LoginFormInner {...props} />
    </Suspense>
  );
}
