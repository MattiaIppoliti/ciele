"use client";

import { Button as CieleButton } from "@agent-hub/ui";
import { StatusBadge as StatusPill } from "@/components/spaceui/status-badge";

import { CHAT_CARD, CHAT_CARD_HOVER } from "@/components/chat/chat-card";
import { useEffect, useImperativeHandle, useRef, useState, type Ref } from "react";
import type {
  EscalationChannel,
  EscalationFormField,
  EscalationHelpDesk,
  TicketConfirmation,
} from "@/lib/escalation-desks";
import { TICKET_NOT_FILED, escalationTooLargeText, ticketConfirmationText } from "@/lib/escalation-desks";
import {
  escalationBackStep,
  escalationConfirmed,
  escalationLoaded,
  escalationOpenChannel,
  escalationOpenDesk,
  escalationScreen,
  loadingEscalationNav,
  type EscalationNav,
} from "@/lib/escalation-navigation";
import { channelAvailabilityNow } from "@/lib/channel-availability";
import { ArrowRight, X } from "lucide-react";
import { ChevronLeft, LoaderCircle } from "lucide-react";
import { externalLinkUrl } from "@agent-hub/core";
import { visitorId } from "./visitor-id";
import {
  editEscalationDraft,
  openEscalationDraft,
  settleEscalationDraft,
  type EscalationDrafts,
} from "./widget-escalation-draft";

/**
 * What the widget shows once a channel form is submitted: the confirmation
 * copy, plus a mailto fallback when the escalation email could not be
 * delivered and the Visitor has to write in themselves.
 */
interface WidgetConfirmation {
  text: string;
  mailto?: string | null;
  ticketUrl?: string;
  /** An unconfirmed submission: offer the desk's other channels. */
  otherChannels?: boolean;
}

/** One escalation-form input, rendered by the field's configured type. */
export function EscalationFieldInput({
  field,
  value,
  onChange,
  className,
}: {
  field: EscalationFormField;
  value: string;
  onChange: (value: string) => void;
  className: string;
}) {
  const common = {
    value,
    required: field.required,
    placeholder: field.placeholder || undefined,
    className,
  };
  if (field.type === "long_text") {
    return (
      <textarea
        {...common}
        rows={4}
        onChange={(e) => onChange(e.target.value)}
      />
    );
  }
  if (field.type === "dropdown") {
    return (
      <select
        value={value}
        required={field.required}
        className={className}
        onChange={(e) => onChange(e.target.value)}
      >
        <option value="">{field.placeholder || "Select…"}</option>
        {(field.options ?? []).map((option) => (
          <option key={option} value={option}>
            {option}
          </option>
        ))}
      </select>
    );
  }
  if (field.type === "checkbox") {
    return (
      <input
        type="checkbox"
        checked={value === "yes"}
        required={field.required}
        className="size-4"
        onChange={(e) => onChange(e.target.checked ? "yes" : "")}
      />
    );
  }
  const type =
    field.type === "user_email"
      ? "email"
      : field.type === "phone"
        ? "tel"
        : field.type === "url"
          ? "url"
          : field.type === "date"
            ? "date"
            : "text";
  return (
    <input {...common} type={type} onChange={(e) => onChange(e.target.value)} />
  );
}

/** Loaded only when a visitor explicitly opens the support experience. */
export function WidgetEscalation({
  assistantId,
  conversationId,
  brandColor,
  initialHelpDeskId,
  drafts,
  backRef,
  onBack,
  onHide,
  onWaiting,
  inConversation,
  onConversationCreated,
}: {
  assistantId: string;
  conversationId: string | null;
  brandColor: string;
  initialHelpDeskId?: string;
  /**
   * What the Visitor typed in each form. The Widget's, not this view's: the
   * view is unmounted when the Visitor goes back to the chat.
   */
  drafts: EscalationDrafts;
  /**
   * Receives this view's Back: one screen up, or out of the view from its
   * first screen. The Widget calls it for Escape, so the key and the Back
   * button always take the same step.
   */
  backRef?: Ref<() => void>;
  onBack: () => void;
  onHide: () => void;
  /**
   * Runs a request in the Conversation the Widget is in once that is known,
   * so a form sent at the same moment as a proactive trigger, or while the
   * last Conversation is still being reopened, does not open a second one.
   */
  inConversation: <T>(run: (conversationId: string | null) => Promise<T>) => Promise<T>;
  /** A request that named no Conversation was given this one. */
  onConversationCreated: (conversationId: string) => void;
  /** A Live operator channel was chosen (#1083): back to the chat, waiting. */
  onWaiting?: (waiting: { conversationId: string; expiresAt: string; helpDeskId: string }) => void;
}) {
  const [nav, setNav] = useState<EscalationNav<WidgetConfirmation>>(
    loadingEscalationNav
  );
  const { desks, activeDesk, activeChannel, confirmation } = nav;
  const [values, setValues] = useState<Record<string, string>>({});
  const [submitting, setSubmitting] = useState(false);
  const [submissionError, setSubmissionError] = useState<string | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    async function load() {
      try {
        const response = await fetch(`/api/widget/${assistantId}/help-desks`, {
          signal: controller.signal,
        });
        const data = await response.json();
        const loaded: EscalationHelpDesk[] = data.helpDesks ?? [];
        // A superseded load must not overwrite the one that replaced it.
        if (!controller.signal.aborted)
          setNav((current) => escalationLoaded(current, loaded, initialHelpDeskId));
      } catch {
        if (!controller.signal.aborted)
          setNav((current) => escalationLoaded(current, []));
      }
    }
    void load();
    return () => controller.abort();
  }, [assistantId, initialHelpDeskId]);

  const screen = escalationScreen(nav);

  // Each screen replaces the one before it, and with it the control that had
  // focus: the Contact support button, the desk or channel that was chosen,
  // Submit. Left alone, focus falls to the page and a screen reader says
  // nothing about what appeared. It goes to the new screen's title instead
  // (or its only sentence), which is then read out.
  const titleRef = useRef<HTMLElement | null>(null);
  const title = {
    ref: (node: HTMLElement | null) => {
      titleRef.current = node;
    },
    tabIndex: -1,
  };
  const activeDeskId = activeDesk?.id;
  const activeChannelId = activeChannel?.id;
  useEffect(() => {
    titleRef.current?.focus();
  }, [screen, activeDeskId, activeChannelId]);

  function back() {
    const step = escalationBackStep(nav, submitting);
    if (step === "leave") onBack();
    else if (step !== "stay") setNav(step);
  }

  useImperativeHandle(backRef, () => back);

  function openForm(channel: EscalationChannel) {
    setSubmissionError(null);
    setValues(openEscalationDraft(drafts, channel.id, channel.form?.fields ?? []).values);
    setNav((current) => escalationOpenChannel(current, channel));
  }

  function recordEscalation(helpDeskId: string, contactChannelId: string) {
    if (!conversationId) return;
    fetch(`/api/widget/${assistantId}/escalation`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        visitorId: visitorId(),
        conversationId,
        helpDeskId,
        contactChannelId,
      }),
    }).catch(() => {});
  }

  async function submitForm() {
    if (!activeDesk || !activeChannel?.form || submitting) return;
    const channelId = activeChannel.id;
    const { submissionId } = openEscalationDraft(drafts, channelId, activeChannel.form.fields);
    setSubmitting(true);
    setSubmissionError(null);
    try {
      const { response, data } = await inConversation(async (conversationId) => {
        const response = await fetch(`/api/widget/${assistantId}/escalation`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            requestId: submissionId,
            visitorId: visitorId(),
            conversationId,
            helpDeskId: activeDesk.id,
            channelId: activeChannel.id,
            fields: values,
          }),
        });
        const data = (await response.json().catch(() => ({}))) as {
          error?: string;
          email?: { delivered: boolean; fallbackAddress: string | null };
          ticket?: TicketConfirmation;
          ticketFailed?: boolean;
          ticketPending?: boolean;
          ticketInvalid?: string;
          waiting?: { conversationId: string; expiresAt: string };
        };
        // Entered before anything else may be sent.
        const opened = data.ticket?.conversationId ?? data.waiting?.conversationId;
        if (response.ok && opened) onConversationCreated(opened);
        return { response, data };
      });
      if (data.ticketInvalid) {
        setSubmissionError(data.ticketInvalid);
        return;
      }
      if (data.ticketPending) {
        setSubmissionError("We're still creating your ticket. Select Submit again to check. You won't create a duplicate.");
        return;
      }
      if (data.ticketFailed) {
        // Nothing was filed: a retry from the menu is a new attempt, not a
        // replay of this one, and finds the text it needs.
        settleEscalationDraft(drafts, channelId, "refused");
        setNav((current) =>
          escalationConfirmed(current, { text: TICKET_NOT_FILED, otherChannels: true })
        );
        return;
      }
      if (response.status === 429) {
        // Refused before anything was filed, and pressing Submit again inside
        // the window is refused the same way.
        setSubmissionError("You sent too many requests. Try again in a few minutes.");
        return;
      }
      if (response.status === 413) {
        // Refused for its size before anything was filed. Sent again
        // unchanged, it is refused the same way.
        setSubmissionError(escalationTooLargeText(data.error));
        return;
      }
      if (!response.ok) throw new Error("Submission failed");
      // An email that did not go leaves the text for the Visitor to send.
      const delivered = !data.email || data.email.delivered;
      settleEscalationDraft(drafts, channelId, delivered ? "sent" : "refused");
      if (data.waiting && onWaiting) {
        onWaiting({ ...data.waiting, helpDeskId: activeDesk.id });
        return;
      }
      const confirmation: WidgetConfirmation =
        data.email && !data.email.delivered
          ? {
              text: "We couldn't send your request automatically. Please email the team directly instead.",
              mailto: data.email.fallbackAddress,
            }
          : {
              text: ticketConfirmationText(activeChannel.form.confirmationMessage, data.ticket),
              ticketUrl: data.ticket?.url ? externalLinkUrl(data.ticket.url) : undefined,
            };
      setNav((current) => escalationConfirmed(current, confirmation));
    } catch {
      // Keep the same submission id: the server may have filed the ticket
      // even when the response never reached this browser.
      setSubmissionError("We couldn't confirm that your request arrived. Select Submit again to check.");
    } finally {
      setSubmitting(false);
    }
  }

  return (
    <div
      className="text-foreground flex h-screen flex-col bg-background"
      style={{ ["--brand" as string]: brandColor }}
    >
      <div className="flex items-center justify-between px-4 py-4">
        <CieleButton variant="secondary" size="sm"
          type="button"
          onClick={back}
          // Not `disabled`, for the reason Submit is not: it would drop focus.
          aria-disabled={submitting || undefined}
          className="flex items-center gap-2 rounded-xl border px-4 py-2 text-sm font-semibold transition-colors hover:bg-muted aria-disabled:opacity-60"
        >
          <ChevronLeft className="size-4" strokeWidth={3} /> Back
        </CieleButton>
        <CieleButton variant="ghost" size="icon-sm" type="button" aria-label="Hide chat" onClick={onHide} className="rounded p-1.5 hover:bg-muted">
          <X className="size-5" />
        </CieleButton>
      </div>
      <div className="flex-1 overflow-y-auto px-5 pb-6">
        {screen === "loading" && (
          <p {...title} className="text-muted-foreground flex items-center gap-2 pt-6 text-sm outline-none">
            <LoaderCircle className="size-4 animate-spin" /> Loading support options…
          </p>
        )}
        {screen === "empty" && (
          <p {...title} className="text-muted-foreground pt-6 text-sm outline-none">
            No support channels are available right now.
          </p>
        )}

        {/* Confirmation after a form submission */}
        {screen === "confirmation" && confirmation && (
          <div className="pt-6 text-[0.9375rem] leading-relaxed">
            <p {...title} role="status" className="whitespace-pre-line outline-none">{confirmation.text}</p>
            {confirmation.otherChannels && (
              <CieleButton
                variant="secondary"
                size="sm"
                type="button"
                onClick={back}
                className="mt-4 rounded-xl border px-4 py-2 text-sm font-semibold"
              >
                See other ways to get help
              </CieleButton>
            )}
            {confirmation.ticketUrl && (
              <a href={confirmation.ticketUrl} target="_blank" rel="noopener noreferrer" className="press-text mt-3 inline-block font-semibold underline">
                View ticket
              </a>
            )}
            {confirmation.mailto && (
              <a
                href={`mailto:${confirmation.mailto}`}
                className="mt-3 inline-block font-semibold underline"
              >
                {confirmation.mailto}
              </a>
            )}
          </div>
        )}

        {/* Channel form ("Helpdesk form") */}
        {screen === "form" && activeChannel?.form && (
          <>
            <h2 {...title} className="text-2xl leading-snug font-semibold outline-none">
              {activeChannel.form.title}
            </h2>
            <form
              className="mt-5 space-y-4"
              onSubmit={(e) => {
                e.preventDefault();
                void submitForm();
              }}
            >
              {activeChannel.form.fields.map((field) => (
                // The shared input takes no id, so the label wraps it: an
                // enclosing <label> names its control without htmlFor.
                <label key={field.id} className="block">
                  <span className="block text-sm font-semibold">
                    {field.label}
                    {/* The control's own `required` says it to a screen reader. */}
                    {field.required && <span aria-hidden="true" className="text-red-600"> *</span>}
                  </span>
                  <span className="mt-1.5 block">
                    <EscalationFieldInput
                      field={field}
                      value={values[field.id] ?? ""}
                      onChange={(value) =>
                        setValues(editEscalationDraft(drafts, activeChannel.id, field.id, value))
                      }
                      className="bg-background w-full rounded-xl border px-3.5 py-2.5 text-sm outline-none focus:ring-2"
                    />
                  </span>
                </label>
              ))}
              {/* Always mounted, so a message that appears in it is announced. */}
              <p role="status" className={submissionError ? "text-muted-foreground text-sm" : "sr-only"}>{submissionError}</p>
              {/* Not `disabled` while it sends: a disabled button drops focus
                  to the page, and `loading` already refuses a second press. */}
              <CieleButton loading={submitting} variant="primary" size="sm"
                type="submit"
                className="w-full rounded-xl px-4 py-3 text-sm font-semibold text-white transition-opacity hover:opacity-90 aria-disabled:opacity-60"

              >
                {submitting ? "Sending…" : "Submit"}
              </CieleButton>
            </form>
          </>
        )}

        {/* Desk list */}
        {screen === "desks" && (
          <>
            <h2 {...title} className="text-2xl leading-snug font-semibold outline-none">How would you like to contact us?</h2>
            <div className="mt-5 space-y-3">
              {desks!.map((desk) => (
                <button
                  key={desk.id}
                  type="button"
                  onClick={() => setNav((current) => escalationOpenDesk(current, desk))}
                  className={`${CHAT_CARD} ${CHAT_CARD_HOVER} flex w-full items-center justify-between gap-3 rounded-2xl px-5 py-4 text-left transition-colors`}
                >
                  <span className="text-base font-semibold">{desk.name}</span>
                  <span className="bg-background flex size-10 shrink-0 items-center justify-center rounded-xl border">
                    <ArrowRight className="size-4" />
                  </span>
                </button>
              ))}
            </div>
          </>
        )}

        {/* Channel list for the chosen desk */}
        {screen === "channels" && activeDesk && (
          <>
            <h2 {...title} className="text-2xl leading-snug font-semibold outline-none">
              How would you like to contact {activeDesk.name}?
            </h2>
            <div className="mt-5 space-y-3">
              {activeDesk.channels.map((channel) => {
                const availability = channelAvailabilityNow(channel.availability, new Date(), channel.businessHours ? [channel.businessHours] : []);
                const actionable = channel.target !== null || channel.form !== null;
                const arrow = (
                  <span
                    className={`bg-background flex size-10 shrink-0 items-center justify-center rounded-xl border ${
                      actionable ? "" : "opacity-40"
                    }`}
                  >
                    <ArrowRight className="size-4" />
                  </span>
                );
                const body = (
                  <>
                    <div>
                      <div className="flex items-center gap-2.5">
                        <span className="text-lg font-semibold">{channel.name}</span>
                        <StatusPill
                          status={availability.available ? "online" : "offline"}
                          primaryText={availability.available ? "Available" : "Unavailable"}
                        />
                      </div>
                      {!availability.available && availability.nextWindow && (
                        <p className="text-muted-foreground mt-1.5 text-sm">
                          Next available: {availability.nextWindow}
                        </p>
                      )}
                      {!actionable && (
                        <p className="text-muted-foreground mt-1.5 text-sm">
                          This option can&apos;t be used from the chat yet.
                        </p>
                      )}
                    </div>
                    {arrow}
                  </>
                );
                const rowClass =
                  `${CHAT_CARD} flex w-full items-center justify-between gap-3 rounded-2xl px-5 py-4 text-left transition-colors`;
                if (channel.form) {
                  return (
                    <button
                      key={channel.id}
                      type="button"
                      aria-label={`Contact via ${channel.name}`}
                      onClick={() => openForm(channel)}
                      className={`${rowClass} ${CHAT_CARD_HOVER}`}
                    >
                      {body}
                    </button>
                  );
                }
                if (channel.target) {
                  const external = /^https?:/.test(channel.target);
                  return (
                    <a
                      key={channel.id}
                      href={channel.target}
                      {...(external
                        ? { target: "_blank", rel: "noopener noreferrer" }
                        : {})}
                      aria-label={`Contact via ${channel.name}`}
                      onClick={() => recordEscalation(activeDesk.id, channel.id)}
                      className={`${rowClass} ${CHAT_CARD_HOVER}`}
                    >
                      {body}
                    </a>
                  );
                }
                return (
                  <div key={channel.id} className={rowClass}>
                    {body}
                  </div>
                );
              })}
            </div>
          </>
        )}
      </div>
    </div>
  );
}
