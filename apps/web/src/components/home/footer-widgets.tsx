"use client";

import { ConfettiButton } from "@/components/confetti-button";
import { celebrate } from "@/lib/celebration";
import { RollInText } from "@/components/motion/roll-in-text";

import React from "react";
import { cn } from "@agent-hub/ui";
import { FooterGithubCard } from "./footer-github-card";
import {
  subscribeToNewsletterAction,
  type SubscribeResult,
} from "@/app/(marketing)/newsletter/actions";

export function FooterBottom() {
  return (
    <div className="border-border mt-12 flex flex-col gap-8 border-t pt-8 lg:flex-row lg:items-center lg:justify-between">
      <div className="text-muted-foreground flex flex-col flex-wrap gap-x-6 gap-y-3 text-sm sm:flex-row sm:items-center">
        <span>© {new Date().getFullYear()} Ciele.</span>
        <div className="relative flex flex-wrap items-center gap-x-6 gap-y-3">
          <FooterClock />
          <FooterGithubCard />
        </div>
      </div>
      <FooterNewsletter />
    </div>
  );
}

/* Live Rome clock. useSyncExternalStore (not useEffect+setState) keeps it
   SSR-safe and off the react-hooks/set-state-in-effect rule: the server
   paints a placeholder, the client swaps in the real time on hydration and
   re-reads once a minute. */
const romeTime = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Europe/Rome",
  hour: "2-digit",
  minute: "2-digit",
});

function subscribe(onChange: () => void) {
  const id = setInterval(onChange, 15_000);
  return () => clearInterval(id);
}

export function FooterClock({ className }: { className?: string }) {
  const time = React.useSyncExternalStore(
    subscribe,
    () => romeTime.format(new Date()),
    () => "--:--",
  );
  return (
    <span className={className}>
      Rome, <time suppressHydrationWarning><RollInText text={time} /></time>
    </span>
  );
}

/* Newsletter sign-up. Posts to the double opt-in Server Action in
   app/(marketing)/newsletter/actions.ts: this form only ever causes a
   confirmation email, and the address joins the Resend Audience when the
   recipient clicks through. The panel therefore says "check your inbox", never
   "subscribed" — the second is not true yet and may never become true. */
export function FooterNewsletter() {
  const [email, setEmail] = React.useState("");
  const [honeypot, setHoneypot] = React.useState("");
  const [result, setResult] = React.useState<SubscribeResult | null>(null);
  const [pending, startTransition] = React.useTransition();

  const sent = result?.status === "check_inbox";
  const message =
    result?.status === "invalid"
      ? result.error
      : result?.status === "rate_limited"
        ? `Too many attempts. Try again in ${Math.ceil(result.retryAfterSeconds / 60)} min.`
        : result?.status === "unavailable"
          ? "We could not send the confirmation email. Try again later."
          : null;

  return (
    <div className="flex w-full flex-col gap-3 sm:flex-row sm:items-center sm:gap-4 lg:w-auto">
      <p className="text-muted-foreground font-mono text-xs font-medium uppercase tracking-wider">
        Newsletter
      </p>
      {/* Always mounted: a live region added together with its text is not
          announced. `sr-only` keeps the empty one out of the flex gap. */}
      <div role="status" className={cn("text-foreground text-sm", !sent && "sr-only")}>
        {sent ? "Check your inbox. Confirm the link and you are on the list." : null}
      </div>
      {sent ? null : (
        <div className="flex flex-col gap-1.5 sm:w-80">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              startTransition(async () => {
                const response = await subscribeToNewsletterAction({ email, organizationReference: honeypot })
                  // A dropped connection rejects, and would replace the page with the error screen.
                  .catch((): SubscribeResult => ({ status: "unavailable" }));
                setResult(response);
                if (response.status === "check_inbox" && !honeypot.trim()) void celebrate();
              });
            }}
            className={cn(
              "border-border bg-background/60 flex items-center rounded-full border p-1 pl-2",
              "transition-colors focus-within:border-foreground/30 w-full",
            )}
          >
            <input
              type="email"
              required
              value={email}
              onChange={(event) => setEmail(event.target.value)}
              placeholder="my@email.com"
              aria-label="Email address"
              aria-invalid={result?.status === "invalid" || undefined}
              className="text-foreground placeholder:text-muted-foreground h-11 min-w-0 flex-1 bg-transparent px-2.5 text-base outline-none lg:h-7 lg:text-sm"
            />
            {/* Honeypot: off-screen, untabbable, unlabelled to a human. */}
            <input
              type="text"
              tabIndex={-1}
              autoComplete="off"
              aria-hidden="true"
              value={honeypot}
              onChange={(event) => setHoneypot(event.target.value)}
              className="pointer-events-none absolute left-[-9999px] h-0 w-0 opacity-0"
              placeholder="leave this empty"
            />
            <ConfettiButton loading={pending}
              celebrateOnClick={false}
              type="submit"
              size="sm"
              disabled={pending}
              className="shrink-0 rounded-full px-4"
            >
              <RollInText text={pending ? "Sending…" : "Subscribe"} />
            </ConfettiButton>
          </form>
          {message ? (
            <p role="alert" className="text-muted-foreground px-3 text-xs">
              {message}
            </p>
          ) : null}
        </div>
      )}
    </div>
  );
}
