"use client";

import { useActionState, useEffect, useState } from "react";
import { Button } from "@agent-hub/ui";
import { EMPTY_AUTH_FORM_STATE } from "@/app/auth/form-state";
import {
  leaveSignInAction,
  redeemRecoveryCodeAction,
  startEnrolmentAction,
  verifySignInAction,
} from "@/app/auth/two-factor-actions";
import { AuthenticatorSetup, CodeInput, RecoveryCodes } from "@/components/auth/authenticator-setup";
import { Input } from "@/components/motion/input";
import { actionErrorMessage } from "@/lib/action-error";
import type { Enrolment } from "@/lib/two-factor";

type Step = "code" | "setup" | "done";

export function TwoFactorForm({ step: current, next }: { step: Step; next: string }) {
  // The step it opened on. The page renders again as "done" while the person
  // is still reading their recovery codes, and that must not end this.
  const [step] = useState(current);
  const leave = () => window.location.assign(next);

  useEffect(() => {
    if (step === "done") window.location.replace(next);
  }, [step, next]);

  if (step === "done") return null;
  return step === "setup" ? <Setup onDone={leave} /> : <Code next={next} onDone={leave} />;
}

function SignOut() {
  return (
    <form action={leaveSignInAction}>
      <Button type="submit" variant="ghost" className="w-full">
        Sign out
      </Button>
    </form>
  );
}

function Code({ next, onDone }: { next: string; onDone: () => void }) {
  const [state, action, pending] = useActionState(verifySignInAction, EMPTY_AUTH_FORM_STATE);
  const [code, setCode] = useState("");
  const [recovering, setRecovering] = useState(false);

  if (recovering) return <Recover onBack={() => setRecovering(false)} onDone={onDone} />;
  return (
    <div className="space-y-2">
      <form action={action} className="space-y-4">
        <p className="text-muted-foreground text-sm">Open your authenticator app and enter the 6-digit code.</p>
        <input type="hidden" name="next" value={next} />
        <CodeInput
          label="Code"
          density="comfortable"
          autoFocus
          value={code}
          onChange={(event) => setCode(event.target.value)}
          error={state.error ?? undefined}
        />
        <Button type="submit" className="w-full" loading={pending} disabled={pending}>
          Continue
        </Button>
      </form>
      <Button variant="ghost" className="w-full" onClick={() => setRecovering(true)}>
        Use a recovery code
      </Button>
      <SignOut />
    </div>
  );
}

function Recover({ onBack, onDone }: { onBack: () => void; onDone: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [recovered, setRecovered] = useState(false);

  async function redeem() {
    setPending(true);
    setError(null);
    try {
      await redeemRecoveryCodeAction(code);
      setRecovered(true);
    } catch (failure) {
      setError(actionErrorMessage(failure, "Your code could not be checked. Try again."));
    } finally {
      setPending(false);
    }
  }

  if (recovered) {
    return (
      <div className="space-y-4">
        <p role="status" className="text-sm">
          Two-factor sign-in is off. Set it up again to stay protected.
        </p>
        <Button className="w-full" onClick={() => window.location.assign("/settings/security")}>
          Set it up again
        </Button>
        <Button variant="ghost" className="w-full" onClick={onDone}>
          Continue
        </Button>
      </div>
    );
  }
  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void redeem();
      }}
    >
      <p className="text-muted-foreground text-sm">
        This turns two-factor sign-in off and signs you out on your other devices.
      </p>
      <Input
        label="Recovery code"
        density="comfortable"
        autoFocus
        autoComplete="off"
        autoCapitalize="characters"
        spellCheck={false}
        placeholder="ABCD-EFGH-IJKL-MNOP"
        value={code}
        onChange={(event) => setCode(event.target.value)}
        error={error ?? undefined}
        required
      />
      <Button type="submit" className="w-full" loading={pending} disabled={pending}>
        Continue
      </Button>
      <Button variant="ghost" className="w-full" onClick={onBack} disabled={pending}>
        Use your authenticator app
      </Button>
    </form>
  );
}

function Setup({ onDone }: { onDone: () => void }) {
  const [enrolment, setEnrolment] = useState<Enrolment | null>(null);
  const [codes, setCodes] = useState<string[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function start() {
    setPending(true);
    setError(null);
    try {
      setEnrolment(await startEnrolmentAction());
    } catch (failure) {
      setError(actionErrorMessage(failure, "The app could not be added. Try again."));
    } finally {
      setPending(false);
    }
  }

  if (codes) {
    return (
      <div className="space-y-2">
        <h2 className="text-base font-semibold">Save your recovery codes</h2>
        <RecoveryCodes codes={codes} onDone={onDone} />
      </div>
    );
  }
  return (
    <div className="space-y-2">
      {enrolment ? (
        <AuthenticatorSetup
          enrolment={enrolment}
          onDone={
            // No codes means they were not kept, and this page is about to go:
            // Settings shows "0 of 10 left" and makes new ones.
            (saved) => (saved ? setCodes(saved) : window.location.assign("/settings/security"))
          }
        />
      ) : (
        <div className="space-y-4">
          <p className="text-muted-foreground text-sm">
            You need an authenticator app on your phone. After your password, it gives you a code to sign in.
          </p>
          {error && (
            <p role="alert" className="text-destructive text-sm">
              {error}
            </p>
          )}
          <Button className="w-full" onClick={() => void start()} loading={pending} disabled={pending}>
            Set it up
          </Button>
        </div>
      )}
      <SignOut />
    </div>
  );
}
