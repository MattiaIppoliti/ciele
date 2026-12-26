"use client";

import { Monitor, Smartphone } from "lucide-react";
import { useState } from "react";
import { Badge, Button, DialogBody, DialogFooter } from "@agent-hub/ui";
import {
  createRecoveryCodesAction,
  endOtherSessionsAction,
  endSessionAction,
  removeAppAction,
  startEnrolmentAction,
  turnOffTwoFactorAction,
} from "@/app/auth/two-factor-actions";
import { AuthenticatorSetup, CodeInput, RecoveryCodes } from "@/components/auth/authenticator-setup";
import { useDates } from "@/components/date-format-provider";
import { MorphingModal } from "@/components/motion/morphing-modal";
import { RollInText } from "@/components/motion/roll-in-text";
import { SettingsRow, SettingsSection, SettingsSections } from "@/components/settings/settings-rows";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { actionErrorMessage } from "@/lib/action-error";
import { deviceLabel } from "@/lib/device-label";
import { toast } from "@/lib/toast";
import type { AccountSecurity, Enrolment, SignedInDevice } from "@/lib/two-factor";

/** Settings > Security: the signed-in person's own sign-in. */
export function SecurityClient({ security }: { security: AccountSecurity }) {
  return (
    <SettingsSections>
      <TwoFactor security={security} />
      <SignedInDevices sessions={security.sessions} />
    </SettingsSections>
  );
}

/** What the dialog shows: a new app, the codes just made, or a question that
 * needs a code from the phone before it goes ahead. */
type Dialog =
  | { view: "setup"; title: string; enrolment: Enrolment }
  | { view: "codes"; title: string; codes: string[] }
  | { view: "code"; title: string; text: string; confirm: string; destructive: boolean; run: (code: string) => Promise<void> };

function TwoFactor({ security }: { security: AccountSecurity }) {
  const dates = useDates();
  const [dialog, setDialog] = useState<Dialog | null>(null);
  const [starting, setStarting] = useState(false);
  const { apps, codesLeft, requiredBy } = security;
  const on = apps.length > 0;
  const showCodes = (codes: string[]) => setDialog({ view: "codes", title: "Save your recovery codes", codes });

  async function start() {
    setStarting(true);
    try {
      const enrolment = await startEnrolmentAction();
      setDialog({ view: "setup", title: on ? "Add another app" : "Turn on two-factor sign-in", enrolment });
    } catch (error) {
      toast.error(actionErrorMessage(error, "The app could not be added"));
    } finally {
      setStarting(false);
    }
  }

  return (
    <SettingsSection title="Two-factor sign-in" rows>
      <SettingsRow setting="security.app">
        <div className="space-y-2 @md/settings:text-right">
          <div className="flex flex-wrap items-center gap-2 @md/settings:justify-end">
            {on && <Badge variant="secondary">On</Badge>}
            <Button variant="outline" onClick={() => void start()} loading={starting} disabled={starting}>
              {on ? "Add another app" : "Turn on"}
            </Button>
            {on && (
              <Button
                variant="ghost"
                disabled={requiredBy.length > 0}
                aria-describedby={requiredBy.length ? "two-factor-required" : undefined}
                onClick={() =>
                  setDialog({
                    view: "code",
                    title: "Turn off two-factor sign-in?",
                    text: "Your password alone will be enough to sign in. Your recovery codes stop working.",
                    confirm: "Turn off",
                    destructive: true,
                    run: async (code) => {
                      await turnOffTwoFactorAction(code);
                      setDialog(null);
                      toast.success("Two-factor sign-in is off");
                    },
                  })
                }
              >
                Turn off
              </Button>
            )}
          </div>
          {requiredBy.length > 0 && (
            <p id="two-factor-required" className="text-muted-foreground text-sm">
              {requiredBy[0]} requires two-factor sign-in.
            </p>
          )}
        </div>
      </SettingsRow>
      {apps.length > 1 &&
        apps.map((app) => {
          const name = app.name ?? "Authenticator app";
          return (
            <div key={app.id} className="flex items-center gap-3 px-5 py-4">
              <Smartphone aria-hidden className="text-muted-foreground size-5 shrink-0" />
              <div className="min-w-0 flex-1 space-y-1">
                <p className="text-sm leading-5 font-medium">{name}</p>
                <p className="text-muted-foreground text-sm">Added {dates.day(app.createdAt)}.</p>
              </div>
              <Button
                variant="ghost"
                size="sm"
                aria-label={`Remove ${name}`}
                onClick={() =>
                  setDialog({
                    view: "code",
                    title: `Remove ${name}?`,
                    text: "Its codes stop working. Enter a code from another of your apps.",
                    confirm: "Remove",
                    destructive: true,
                    run: async (code) => {
                      await removeAppAction(app.id, code);
                      setDialog(null);
                      toast.success("App removed");
                    },
                  })
                }
              >
                Remove
              </Button>
            </div>
          );
        })}
      {on && (
        <SettingsRow setting="security.codes" description={`${codesLeft} of 10 left. Each code signs you in once, without your phone.`}>
          <Button
            variant="outline"
            className="@md/settings:ml-auto @md/settings:flex"
            onClick={() =>
              setDialog({
                view: "code",
                title: "Create new codes",
                text: "Your old recovery codes stop working.",
                confirm: "Create new codes",
                destructive: false,
                run: async (code) => showCodes(await createRecoveryCodesAction(code)),
              })
            }
          >
            Create new codes
          </Button>
        </SettingsRow>
      )}
      <MorphingModal
        viewId={dialog?.view ?? null}
        title={dialog?.title ?? "Two-factor sign-in"}
        placement="bottom"
        showClose={dialog?.view !== "codes"}
        // The codes cannot be shown again, so only their own button closes them.
        onClose={() => setDialog((open) => (open?.view === "codes" ? open : null))}
      >
        {dialog && (
          <div className="ui-modal-stack">
            <div className="ui-modal-header">
              <h3 className="text-base font-semibold">{dialog.title}</h3>
            </div>
            {dialog.view === "code" ? (
              <CodePrompt key={dialog.title} dialog={dialog} onCancel={() => setDialog(null)} />
            ) : (
              <DialogBody>
                {dialog.view === "setup" ? (
                  <AuthenticatorSetup
                    enrolment={dialog.enrolment}
                    onDone={(codes) => {
                      if (codes) showCodes(codes);
                      else setDialog(null);
                      toast.success(on ? "App added" : "Two-factor sign-in is on");
                    }}
                  />
                ) : (
                  <RecoveryCodes codes={dialog.codes} onDone={() => setDialog(null)} />
                )}
              </DialogBody>
            )}
          </div>
        )}
      </MorphingModal>
    </SettingsSection>
  );
}

function CodePrompt({ dialog, onCancel }: { dialog: Extract<Dialog, { view: "code" }>; onCancel: () => void }) {
  const [code, setCode] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [pending, setPending] = useState(false);

  async function submit() {
    setPending(true);
    setError(null);
    try {
      await dialog.run(code);
    } catch (failure) {
      setError(actionErrorMessage(failure, "The code could not be checked. Try again."));
      setPending(false);
    }
  }

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <DialogBody>
        <p className="text-muted-foreground mb-4 text-sm leading-relaxed">{dialog.text}</p>
        <CodeInput autoFocus value={code} onChange={(event) => setCode(event.target.value)} error={error ?? undefined} />
      </DialogBody>
      <DialogFooter className="flex justify-end gap-2">
        <Button variant="ghost" onClick={onCancel} disabled={pending}>
          Cancel
        </Button>
        <Button type="submit" variant={dialog.destructive ? "destructive" : "default"} loading={pending} disabled={pending}>
          {dialog.confirm}
        </Button>
      </DialogFooter>
    </form>
  );
}

function SignedInDevices({ sessions }: { sessions: SignedInDevice[] }) {
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const [ending, setEnding] = useState<string | null>(null);
  const others = sessions.filter((session) => !session.current);

  async function end(session: SignedInDevice) {
    setEnding(session.id);
    try {
      await endSessionAction(session.id);
      toast.success("Device signed out");
    } catch (error) {
      toast.error(actionErrorMessage(error, "That device was not signed out"));
    } finally {
      setEnding(null);
    }
  }

  return (
    <SettingsSection title="Where you are signed in" rows>
      <SettingsRow setting="security.sessions">
        <Button
          variant="outline"
          className="@md/settings:ml-auto @md/settings:flex"
          disabled={others.length === 0}
          onClick={() =>
            confirmDelete({
              title: "Sign out all other devices?",
              description: "Your other devices will need to sign in again. This device stays signed in.",
              confirmLabel: "Sign out",
              onConfirm: async () => {
                await endOtherSessionsAction();
                toast.success("Other devices signed out");
              },
            })
          }
        >
          Sign out others
        </Button>
        {confirmDeleteModal}
      </SettingsRow>
      {sessions.map((session) => (
        <DeviceRow key={session.id} session={session} ending={ending === session.id} onEnd={() => void end(session)} />
      ))}
    </SettingsSection>
  );
}

function DeviceRow({ session, ending, onEnd }: { session: SignedInDevice; ending: boolean; onEnd: () => void }) {
  const dates = useDates();
  const label = deviceLabel(session.userAgent);
  const Icon = /iPhone|iPad|Android/.test(label) ? Smartphone : Monitor;
  return (
    <div className="flex items-center gap-3 px-5 py-4">
      <Icon aria-hidden className="text-muted-foreground size-5 shrink-0" />
      <div className="min-w-0 flex-1 space-y-1">
        <p className="flex flex-wrap items-center gap-2 text-sm leading-5 font-medium">
          {label}
          {session.current && <Badge variant="secondary">This device</Badge>}
        </p>
        <p className="text-muted-foreground text-sm">
          Signed in {dates.day(session.createdAt)}. Last active{" "}
          <RollInText text={dates.dateTime(session.lastActiveAt)} />.
        </p>
      </div>
      {!session.current && (
        <Button variant="ghost" size="sm" disabled={ending} loading={ending} aria-label={`Sign out ${label}`} onClick={onEnd}>
          Sign out
        </Button>
      )}
    </div>
  );
}
