"use client";

import { useActionState, useState } from "react";
import { Button } from "@agent-hub/ui";
import { Input } from "@/components/motion/input";
import { updatePasswordAction } from "@/app/auth/actions";
import { EMPTY_AUTH_FORM_STATE } from "@/app/auth/form-state";

export function ResetPasswordForm({ next = "" }: { next?: string }) {
  const [state, formAction, pending] = useActionState(
    updatePasswordAction,
    EMPTY_AUTH_FORM_STATE
  );
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");

  return (
    <form action={formAction} className="space-y-4">
      <input type="hidden" name="next" value={next} />
      <Input
        id="password"
        name="password"
        label="New password"
        density="comfortable"
        value={password}
        onChange={(event) => setPassword(event.target.value)}
        type="password"
        autoComplete="new-password"
        placeholder="At least 8 characters"
        minLength={8}
        error={Boolean(state.error)}
        required
      />
      <Input
        id="confirm"
        name="confirm"
        label="Repeat the new password"
        density="comfortable"
        value={confirm}
        onChange={(event) => setConfirm(event.target.value)}
        type="password"
        autoComplete="new-password"
        minLength={8}
        error={state.error ?? undefined}
        required
      />
      <Button loading={pending} type="submit" className="w-full" disabled={pending}>
        {pending ? "Saving…" : "Set new password"}
      </Button>
    </form>
  );
}
