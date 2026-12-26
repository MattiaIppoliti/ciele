/**
 * The one email transport seam. Every outbound email, the `send_email` Flow
 * Action effect, the widget escalation email channel, and the Improvement
 * assign/close notifications, goes through `sendEmail`, so the provider is
 * a single edit here, not one per caller.
 *
 * Provider: Resend's HTTP API called with `fetch` (no SDK dependency).
 * Configured via `RESEND_API_KEY` + `EMAIL_FROM`. Without both, `sendEmail`
 * reports `not_configured` instead of throwing, callers decide how to be
 * honest about it (the escalation route falls back to a mailto link; the
 * send_email action emits "couldn't forward" copy). A failing send never
 * breaks a chat turn: effects isolate errors, and this function never throws.
 */
export interface EmailMessage {
  /** One address, or several comma-separated. */
  to: string;
  subject: string;
  /**
   * The plain-text part, and the only required one. Every message keeps it
   * even when `html` is set: it is the copy a text-only client renders, and a
   * message with no text part scores worse with spam filters than one with.
   */
  body: string;
  /**
   * Optional HTML part. Set it for the messages a human reads on the public
   * site (the newsletter confirmation); operational mail to a help desk stays
   * text, where the content is the payload and markup only gets in the way.
   */
  html?: string;
  replyTo?: string;
  /** Sender; `EMAIL_FROM` when absent. */
  from?: string;
  headers?: Record<string, string>;
  /** Comes back on the provider's events about this email. Letters, digits, `_` and `-`. */
  tags?: Record<string, string>;
}

export interface EmailSendOptions {
  idempotencyKey?: string;
  /** Another provider account than `RESEND_API_KEY`. */
  apiKey?: string;
  signal?: AbortSignal;
  /** Keeps the recipient and the provider's answer out of the log. */
  private?: boolean;
}

export type EmailDelivery =
  | { delivered: true; /** The provider's id. */ id?: string }
  | { delivered: false; reason: "not_configured" | "send_failed" };

export type EmailTransport = (
  message: EmailMessage,
  options?: EmailSendOptions
) => Promise<EmailDelivery>;

const RESEND_ENDPOINT = "https://api.resend.com/emails";

/** True when the transport can actually deliver (used for honest chat copy). */
export function emailTransportConfigured(): boolean {
  return Boolean(process.env.RESEND_API_KEY && process.env.EMAIL_FROM);
}

export async function sendEmail(
  message: EmailMessage,
  options: EmailSendOptions = {}
): Promise<EmailDelivery> {
  const apiKey = options.apiKey ?? process.env.RESEND_API_KEY;
  const from = message.from ?? process.env.EMAIL_FROM;
  if (!apiKey || !from) {
    console.warn(
      `[email] transport not configured, would send to ${message.to}: "${message.subject}"`
    );
    return { delivered: false, reason: "not_configured" };
  }
  const to = message.to
    .split(",")
    .map((address) => address.trim())
    .filter(Boolean);
  if (to.length === 0) return { delivered: false, reason: "send_failed" };
  try {
    const response = await fetch(RESEND_ENDPOINT, {
      method: "POST",
      signal: options.signal,
      headers: {
        authorization: `Bearer ${apiKey}`,
        "content-type": "application/json",
        ...(options.idempotencyKey
          ? { "idempotency-key": options.idempotencyKey.slice(0, 256) }
          : {}),
      },
      body: JSON.stringify({
        from,
        to,
        subject: message.subject,
        text: message.body,
        ...(message.html ? { html: message.html } : {}),
        ...(message.replyTo ? { reply_to: message.replyTo } : {}),
        ...(message.headers ? { headers: message.headers } : {}),
        ...(message.tags
          ? { tags: Object.entries(message.tags).map(([name, value]) => ({ name, value })) }
          : {}),
      }),
    });
    if (!response.ok && options.private) {
      console.error(`[email] send failed: ${response.status}`);
      return { delivered: false, reason: "send_failed" };
    }
    if (!response.ok) {
      console.error(
        `[email] send to ${message.to} failed: ${response.status} ${await response
          .text()
          .then((t) => t.slice(0, 200))
          .catch(() => "")}`
      );
      return { delivered: false, reason: "send_failed" };
    }
    const id = await response
      .json()
      .then((body: { id?: unknown } | null) => body?.id)
      .catch(() => undefined);
    return typeof id === "string" ? { delivered: true, id } : { delivered: true };
  } catch (error) {
    console.error(`[email] send${options.private ? "" : ` to ${message.to}`} failed:`, error);
    return { delivered: false, reason: "send_failed" };
  }
}
