"use client";

import { Download } from "lucide-react";
import { useState } from "react";
import { Button, CopyFeedbackIcon, useCopyFeedback } from "@agent-hub/ui";
import { confirmEnrolmentAction } from "@/app/auth/two-factor-actions";
import { Input } from "@/components/motion/input";
import { actionErrorMessage } from "@/lib/action-error";
import { downloadFile } from "@/lib/download";
import { toast } from "@/lib/toast";
import type { Enrolment } from "@/lib/two-factor";

/** The field for a code from the phone. The phone's keyboard offers digits,
 * and a password manager that keeps codes can fill it. */
export function CodeInput(props: Omit<React.ComponentProps<typeof Input>, "ref">) {
  return (
    <Input
      label="Enter the 6-digit code"
      name="code"
      inputMode="numeric"
      autoComplete="one-time-code"
      maxLength={7}
      placeholder="123456"
      required
      {...props}
    />
  );
}

/**
 * Adds an authenticator app: scan, then prove it with a code. Shared by
 * Settings and by the page an Organization's requirement leads to.
 */
export function AuthenticatorSetup({
  enrolment,
  onDone,
}: {
  enrolment: Enrolment;
  /** The recovery codes to show, or null when there are none to save. */
  onDone: (codes: string[] | null) => void;
}) {
  const { copyText, isCopied } = useCopyFeedback<string>();
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function confirm() {
    setPending(true);
    setError(null);
    try {
      const { codes, codesFailed } = await confirmEnrolmentAction(enrolment.id, code);
      if (codesFailed) {
        toast.error("Two-factor sign-in is on, but your recovery codes were not saved. Create new codes in Settings, Security.");
      }
      onDone(codes);
    } catch (failure) {
      setError(actionErrorMessage(failure, "The app could not be turned on. Try again."));
    } finally {
      setPending(false);
    }
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        void confirm();
      }}
    >
      <p className="text-sm">Scan this code with your authenticator app.</p>
      {/* White in both themes: a scanner needs the dark squares dark. */}
      {/* eslint-disable-next-line @next/next/no-img-element */}
      <img src={enrolment.qr} alt="QR code for your authenticator app" className="mx-auto size-48 rounded-lg bg-white p-2" />
      <div className="space-y-1">
        <p className="text-muted-foreground text-sm">Can&apos;t scan it? Enter this key:</p>
        <Button
          variant="secondary"
          size="sm"
          wrap
          aria-label="Copy the key"
          className="w-full justify-between gap-2 text-left font-mono break-all"
          onClick={() =>
            void copyText("key", enrolment.key).then((ok) => {
              if (!ok) toast.error("Could not copy the key");
            })
          }
        >
          {enrolment.key}
          <CopyFeedbackIcon copied={isCopied("key")} className="size-4 shrink-0" />
        </Button>
      </div>
      <CodeInput value={code} onChange={(event) => setCode(event.target.value)} error={error ?? undefined} />
      <p className="text-muted-foreground text-sm">This signs you out on your other devices.</p>
      <Button type="submit" className="w-full" loading={pending} disabled={pending}>
        Turn on
      </Button>
    </form>
  );
}

/** The one time the codes can be read. */
export function RecoveryCodes({ codes, onDone }: { codes: string[]; onDone: () => void }) {
  const { copyText, isCopied } = useCopyFeedback<string>();
  const text = codes.join("\n");
  return (
    <div className="space-y-4">
      <p className="text-muted-foreground text-sm">
        Use one to sign in if you lose your phone. Each code works once. We will not show them again.
      </p>
      <ul className="bg-muted grid gap-x-4 gap-y-1 rounded-lg border p-3 font-mono text-sm sm:grid-cols-2">
        {codes.map((code) => (
          <li key={code}>{code}</li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button
          variant="outline"
          onClick={() =>
            void copyText("codes", text).then((ok) => {
              if (!ok) toast.error("Could not copy the codes");
            })
          }
        >
          <CopyFeedbackIcon copied={isCopied("codes")} className="size-4" />
          Copy
        </Button>
        <Button variant="outline" onClick={() => downloadFile(`${text}\n`, "text/plain", "ciele-recovery-codes.txt")}>
          <Download className="size-4" />
          Download
        </Button>
        <Button className="ml-auto" onClick={onDone}>
          I saved them
        </Button>
      </div>
    </div>
  );
}
