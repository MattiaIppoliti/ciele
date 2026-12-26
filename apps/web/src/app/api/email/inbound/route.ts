import {
  applyDeliveryEvent,
  emailAttachments,
  inboundEmailConfig,
  readReceivedEmail,
  receiveEmail,
} from "@agent-hub/agent";
import { MAX_WEBHOOK_BYTES, boundedBody } from "@/lib/bounded-body";
import { verifySvixSignature } from "@/lib/email/svix";
import { isSupabaseServiceConfigured } from "@/lib/supabase/service";
import { getWidgetDb } from "@/lib/widget-db";

export const maxDuration = 60;

const text = (value: unknown) => (typeof value === "string" ? value : "");
const list = (value: unknown) => (Array.isArray(value) ? value.filter((item) => typeof item === "string") : []);
const record = (value: unknown): Record<string, unknown> =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};

/**
 * Resend's webhook: a new email, or what happened to a reply. Any answer but
 * 200 makes Resend send the event again for a day, so only a failure that a
 * retry can fix gets one. An email nobody takes is a 200.
 */
export async function POST(request: Request) {
  const config = inboundEmailConfig();
  if (!config || !isSupabaseServiceConfigured())
    return new Response("Email not configured", { status: 503 });
  if (Number(request.headers.get("content-length")) > MAX_WEBHOOK_BYTES)
    return new Response(null, { status: 413 });
  const body = await boundedBody(request);
  if (body === null) return new Response(null, { status: 413 });
  if (!verifySvixSignature(body, request.headers, config.webhookSecret))
    return new Response("Invalid signature", { status: 401 });
  let payload: Record<string, unknown>;
  try {
    payload = record(JSON.parse(body));
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  const type = text(payload.type);
  const data = record(payload.data);
  const emailId = text(data.email_id);
  if (!emailId) return new Response(null, { status: 200 });
  const messageId = text(data.message_id);
  const db = getWidgetDb();
  try {
    const outcome =
      type === "email.received"
        ? await receiveEmail({
            db,
            config,
            event: {
              emailId,
              from: text(data.from),
              // A forwarded email can carry our address in `received_for` only.
              recipients: [data.to, data.cc, data.bcc, data.received_for].flatMap(list),
              subject: text(data.subject),
              messageId,
              attachments: emailAttachments(data.attachments),
            },
            read: (id) => readReceivedEmail(config, id),
          })
        : await applyDeliveryEvent(db, { type, emailId, messageId, tag: text(record(data.tags).ciele_message) || null });
    if (outcome === "ignored" || outcome === "limited") console.info(`[email] ${type || "event"} ${outcome}`);
    return new Response(null, { status: 200 });
  } catch (error) {
    // The code only: a database error can quote the row, and with it the sender.
    const code = record(error).code ?? (error instanceof Error ? error.name : "unknown");
    console.error(`[email] event not stored (${String(code)}); answering 503 so it is sent again.`);
    return new Response("Email temporarily unavailable", { status: 503 });
  }
}
