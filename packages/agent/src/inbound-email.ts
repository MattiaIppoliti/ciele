/**
 * Email as Conversations. A mail to an Assistant's Email Address becomes a
 * Conversation that a Member answers from the Inbox, and the answer leaves as
 * an email in the same thread. No Conversation Turn runs here, on purpose: no
 * mail loop can start, and spam costs no model call.
 *
 * Off until {@link inboundEmailConfig} finds its environment variables.
 * Nothing in this file logs an address, a subject or a text.
 */
import { createHmac, randomBytes } from "node:crypto";
import type {
  ConversationEmail,
  EmailAddress,
  EmailAttachment,
  EmailAuthentication,
  EmailThread,
  StoredMessage,
} from "@agent-hub/core";
import {
  EMAIL_TEXT_MAX_CHARS,
  emailHeader,
  emailRecipients,
  isAutomaticMail,
  messageIdsOf,
  parseMailbox,
  replySubject,
  splitQuotedText,
} from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { egressFetch } from "./egress";
import { sendEmail, type EmailTransport } from "./email";
import { htmlToText } from "./extract";
import { alertKeys } from "./health";

const API = "https://api.resend.com/emails";
const READ_TIMEOUT_MS = 8_000;
const READ_MAX_BYTES = 5 * 1024 * 1024;
const SEND_TIMEOUT_MS = 20_000;
const HOUR_MS = 60 * 60_000;
/** New mail beyond these is dropped, and an Alert says so. */
const PER_CORRESPONDENT_HOUR = 20;
const PER_ADDRESS_DAY = 300;

export interface InboundEmailConfig {
  /** The mail domain every Email Address is at. */
  domain: string;
  /** Its own provider account: a flood of incoming mail uses up the sending quota. */
  apiKey: string;
  webhookSecret: string;
}

/** Null unless the deployment set all three variables, and then no surface shows the feature. */
export function inboundEmailConfig(): InboundEmailConfig | null {
  const domain = process.env.INBOUND_EMAIL_DOMAIN?.trim().toLowerCase();
  const apiKey = process.env.INBOUND_EMAIL_API_KEY?.trim();
  const webhookSecret = process.env.INBOUND_EMAIL_WEBHOOK_SECRET?.trim();
  // The key also signs the subject id, so without it nothing could be stored.
  if (!domain || !apiKey || !webhookSecret || !process.env.APP_ENCRYPTION_KEY) return null;
  return { domain, apiKey, webhookSecret };
}

/** What the webhook says about a new email: everything but its body. */
export interface ReceivedEmailEvent {
  emailId: string;
  from: string;
  recipients: string[];
  subject: string;
  messageId: string;
  attachments: EmailAttachment[];
}

export interface ReceivedEmail {
  text: string | null;
  html: string | null;
  headers: Record<string, unknown>;
  replyTo: string[];
  attachments: EmailAttachment[];
  authentication: EmailAuthentication | null;
}

export type ReceiveOutcome = "stored" | "duplicate" | "ignored" | "limited";

/**
 * Not a plain hash of the address: the Widget accepts any `visitorId`, so a
 * subject somebody can compute would let them read the thread there.
 */
function keyed(...parts: string[]): string {
  const secret = process.env.APP_ENCRYPTION_KEY;
  if (!secret) throw new Error("APP_ENCRYPTION_KEY is not set; required to receive email.");
  return `email-${createHmac("sha256", secret).update(JSON.stringify(["inbound-email", ...parts])).digest("hex")}`;
}

const LOCAL_PART_LETTERS = "abcdefghjkmnpqrstuvwxyz23456789";
/** Lowercase only, because mail servers may change the case of a local part. */
function replyToken(): string {
  return Array.from(randomBytes(20), (byte) => LOCAL_PART_LETTERS[byte % LOCAL_PART_LETTERS.length]).join("");
}

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Postgres refuses NUL and half of a surrogate pair, and the provider would
 * then send the same email again for a day.
 */
const storable = (value: string) => value.replace(/[\0\p{Surrogate}]/gu, "");
const cleaned = <T>(value: T): T =>
  JSON.parse(JSON.stringify(value), (_, item) => (typeof item === "string" ? storable(item) : item));

/** The provider's attachment rows, from the event or from the read. */
export function emailAttachments(value: unknown): EmailAttachment[] {
  return (Array.isArray(value) ? value : []).slice(0, 50).flatMap((row) =>
    isRecord(row) && typeof row.id === "string" && row.id
      ? [
          {
            id: row.id,
            name: (typeof row.filename === "string" && row.filename.replace(/\s+/g, " ").trim().slice(0, 200)) || "file",
            size: Number.isFinite(row.size) ? Number(row.size) : 0,
          },
        ]
      : []
  );
}

/**
 * One received email with its body, or null when it is larger than we read:
 * the caller then stores what the event said. Any other failure throws, so the
 * webhook is answered with an error and the provider sends it again.
 */
export async function readReceivedEmail(config: InboundEmailConfig, emailId: string): Promise<ReceivedEmail | null> {
  let body: unknown;
  try {
    // `cid` keeps inline images out of the HTML.
    const { response } = await egressFetch(`${API}/receiving/${encodeURIComponent(emailId)}?html_format=cid`, {
      headers: { authorization: `Bearer ${config.apiKey}` },
      timeoutMs: READ_TIMEOUT_MS,
      maxResponseBytes: READ_MAX_BYTES,
    });
    if (!response.ok) throw new Error(`Reading a received email failed: ${response.status}`);
    body = JSON.parse(response.text);
  } catch (error) {
    if (error instanceof Error && /size limit/.test(error.message)) return null;
    throw error;
  }
  const row = isRecord(body) ? body : {};
  const verdicts = isRecord(row.authentication) ? row.authentication : null;
  const verdict = (name: string) =>
    typeof verdicts?.[name] === "string" ? { [name]: verdicts[name] as string } : {};
  return {
    text: typeof row.text === "string" ? row.text : null,
    html: typeof row.html === "string" ? row.html : null,
    headers: isRecord(row.headers) ? row.headers : {},
    replyTo: Array.isArray(row.reply_to) ? row.reply_to.filter((item) => typeof item === "string") : [],
    attachments: emailAttachments(row.attachments),
    authentication: verdicts ? { ...verdict("spf"), ...verdict("dkim"), ...verdict("dmarc") } : null,
  };
}

const LINE = "\uE000";
/** `htmlToText` answers one line, so the ends of blocks are marked first. */
async function readableText(mail: ReceivedEmail): Promise<string> {
  if (mail.text?.trim()) return mail.text;
  if (!mail.html) return "";
  const marked = mail.html.replace(/<(?:br|\/(?:p|div|tr|li|h[1-6]|blockquote))\b/gi, `${LINE}$&`);
  const { text } = await htmlToText(marked);
  return text.replaceAll(LINE, "\n").replace(/ *\n */g, "\n").replace(/\n{3,}/g, "\n\n");
}

/** Whether the newest `limit` incoming emails all fall within the window. */
async function overLimit(
  db: Db,
  filter: { addressId: string; correspondent?: string },
  limit: number,
  windowMs: number,
  now: Date
): Promise<boolean> {
  const [oldest] = await db
    .table("emailMessages")
    .list({ ...filter, direction: "in" }, { orderBy: "createdAt", ascending: false, limit: 1, offset: limit - 1 });
  return !!oldest && Date.parse(oldest.createdAt) > now.getTime() - windowMs;
}

async function drop(db: Db, address: Pick<EmailAddress, "id" | "organizationId">): Promise<ReceiveOutcome> {
  await db.raiseAlert(address.organizationId, {
    type: "integration",
    title: "Some support emails were not received",
    detail:
      `An email address takes ${PER_CORRESPONDENT_HOUR} emails an hour from one sender and ${PER_ADDRESS_DAY} a day in total. ` +
      "Emails over that limit were dropped. If they were not spam, ask the sender to write again.",
    sourceKey: alertKeys.inboundEmail(address.id),
  });
  return "limited";
}

/** The Conversation an email answers, by the mail headers, inside one Organization. */
async function threadByReferences(
  db: Db,
  organizationId: string,
  correspondent: string,
  headers: Record<string, unknown>
): Promise<EmailThread | null> {
  const ids = [
    ...messageIdsOf(emailHeader(headers, "in-reply-to")),
    ...messageIdsOf(emailHeader(headers, "references")).reverse(),
  ];
  for (const rfcMessageId of [...new Set(ids)].slice(0, 10)) {
    for (const row of await db.table("emailMessages").list({ organizationId, rfcMessageId }, { limit: 5 })) {
      if (row.correspondent !== correspondent) continue;
      const thread = await db.table("emailThreads").get(row.conversationId);
      if (thread) return thread;
    }
  }
  return null;
}

/** Inserts, or takes the row an earlier, interrupted delivery left. */
async function insertOnce<Row>(insert: () => Promise<Row>, read: () => Promise<Row | null>): Promise<Row> {
  const existing = await read();
  if (existing) return existing;
  try {
    return await insert();
  } catch (error) {
    const raced = await read();
    if (raced) return raced;
    throw error;
  }
}

/**
 * Stores one received email. Every step can run again: ids come from the
 * provider's email id, so the provider's own retry finishes what a crash left.
 */
export async function receiveEmail(input: {
  db: Db;
  config: InboundEmailConfig;
  event: ReceivedEmailEvent;
  read: (emailId: string) => Promise<ReceivedEmail | null>;
  now?: Date;
}): Promise<ReceiveOutcome> {
  const { db, config } = input;
  const event = cleaned(input.event);
  const now = input.now ?? new Date();
  const from = parseMailbox(event.from);
  const ownSender = parseMailbox(process.env.EMAIL_FROM)?.address;
  const ours = (address: string) => address.endsWith(`@${config.domain}`) || address === ownSender;
  // Our own mail would answer itself, and a bounce is not a person: those of
  // our replies arrive as delivery events.
  if (!from || ours(from.address) || /^(mailer-daemon|postmaster)@/.test(from.address)) return "ignored";

  const stored = await db.table("emailMessages").list({ providerEmailId: event.emailId, direction: "in" }, { limit: 20 });
  let mail: ReceivedEmail | null | undefined;
  const outcomes: ReceiveOutcome[] = [];
  for (const { localPart, token } of emailRecipients(event.recipients, config.domain).slice(0, 5)) {
    const [address] = await db.table("emailAddresses").list({ localPart }, { limit: 1 });
    const [named] = token ? await db.table("emailThreads").list({ replyToken: token }, { limit: 1 }) : [];
    const home = named
      ? { id: named.addressId, organizationId: named.organizationId }
      : address;
    if (!home) continue;
    if (stored.some((row) => row.addressId === home.id)) {
      outcomes.push("duplicate");
      continue;
    }
    if (await overLimit(db, { addressId: home.id }, PER_ADDRESS_DAY, 24 * HOUR_MS, now)) {
      outcomes.push(await drop(db, home));
      continue;
    }
    if (mail === undefined) mail = cleaned(await input.read(event.emailId));
    outcomes.push(await storeEmail({ db, event, mail, from, ours, address, named, home, now }));
  }
  return (["stored", "limited", "duplicate"] as const).find((outcome) => outcomes.includes(outcome)) ?? "ignored";
}

async function storeEmail(input: {
  db: Db;
  event: ReceivedEmailEvent;
  /** Null when the email was too large to read. */
  mail: ReceivedEmail | null;
  from: { address: string; name: string | null };
  ours: (address: string) => boolean;
  address: EmailAddress | undefined;
  named: EmailThread | undefined;
  home: { id: string; organizationId: string };
  now: Date;
}): Promise<ReceiveOutcome> {
  const { db, event, mail, from, address, home, now } = input;
  const headers = mail?.headers ?? {};
  // A website form sends as `noreply@` and names the customer in Reply-To.
  const answerTo = mail?.replyTo.length === 1 ? parseMailbox(mail.replyTo[0]) : null;
  const other = answerTo && !input.ours(answerTo.address) && answerTo.address !== from.address ? answerTo : null;
  const correspondent = other?.address ?? from.address;
  const name = other ? other.name : (parseMailbox(emailHeader(headers, "from"))?.name ?? from.name);

  // A token or a reference counts only from the same correspondent, so a
  // colleague in copy starts a Conversation of their own.
  let thread =
    input.named?.correspondent === correspondent
      ? input.named
      : address
        ? await threadByReferences(db, address.organizationId, correspondent, headers)
        : null;
  if (!thread && !address?.enabled) return "ignored";
  if (await overLimit(db, { addressId: thread?.addressId ?? home.id, correspondent }, PER_CORRESPONDENT_HOUR, HOUR_MS, now)) {
    return drop(db, home);
  }

  const files = mail?.attachments ?? event.attachments;
  const body = mail
    ? (await readableText(mail)) || "(This email has no text.)"
    : "(This email is too large to show. Ask the sender to write again without images in the text.)";
  const subject = storable(event.subject.replace(/\s+/g, " ").trim().slice(0, 500));
  // A new Conversation keeps everything: a forwarded email is the question.
  const split = !thread ? { text: body.trim(), quoted: null } : splitQuotedText(body);
  const text = storable([
    ...(!thread ? [`Subject: ${subject || "(No subject)"}`] : []),
    split.text.slice(0, EMAIL_TEXT_MAX_CHARS),
    ...(files.length ? [`Attached files: ${files.map((file) => file.name).join(", ").slice(0, 2_000)}`] : []),
  ].join("\n\n"));

  if (!thread) {
    const opening = address!;
    const id = keyed("conversation", opening.id, event.emailId);
    await db.createConversation({
      id,
      assistantId: opening.assistantId,
      subjectType: "visitor",
      subjectId: keyed("subject", opening.organizationId, correspondent),
      title: storable((subject || "(No subject)").slice(0, 200)),
      // Never `userEmail`: a sender proved nothing, and Flows read that field.
      metadata: { origin: "email", userName: name ?? correspondent },
    });
    thread = await insertOnce(
      () =>
        db.table("emailThreads").insert({
          id,
          organizationId: opening.organizationId,
          addressId: opening.id,
          replyToken: replyToken(),
          correspondent,
          subject,
        }),
      () => db.table("emailThreads").get(id)
    );
  }
  const { id: threadId, organizationId, addressId } = thread;
  const message = await db.appendMessage({
    conversationId: threadId,
    role: "user",
    content: [{ type: "text", text }],
    requestId: `email-${event.emailId}`,
  });
  await insertOnce(
    () =>
      db.table("emailMessages").insert({
        id: message.id,
        organizationId,
        conversationId: threadId,
        addressId,
        correspondent,
        sender: from.address === correspondent ? null : from.address,
        direction: "in",
        providerEmailId: event.emailId,
        rfcMessageId: messageIdsOf(event.messageId)[0] ?? null,
        quotedText: split.quoted ? storable(split.quoted.slice(0, EMAIL_TEXT_MAX_CHARS)) : null,
        automatic: isAutomaticMail(headers),
        attachments: files,
        authentication: mail?.authentication ?? null,
        status: "received",
      }),
    () => db.table("emailMessages").get(message.id)
  );
  return "stored";
}

function messageText(message: StoredMessage): string {
  return message.content
    .flatMap((part) => {
      const text = (part as { text?: unknown } | null)?.text;
      return typeof text === "string" ? [text] : [];
    })
    .join("\n\n");
}

/** A name that can sit between quotes in a From header, whatever a person typed. */
const displayName = (value: string) => value.replace(/[\p{Cc}"\\<>]/gu, " ").replace(/\s+/g, " ").trim().slice(0, 100);

/**
 * Sends one saved operator message to the thread's correspondent. Safe to call
 * again: the same message makes the same request under the same key, so the
 * provider sends it once. A failure is a status on the row, never a throw,
 * because the reply is already saved.
 */
export async function sendConversationEmail(
  input: { db: Db; config: InboundEmailConfig; messageId: string },
  transport: EmailTransport = sendEmail
): Promise<ConversationEmail> {
  const { db, config, messageId } = input;
  const emails = db.table("emailMessages");
  const message = await db.getMessage(messageId);
  const thread = message?.role === "operator" ? await db.table("emailThreads").get(message.conversationId) : null;
  const address = thread ? await db.table("emailAddresses").get(thread.addressId) : null;
  if (!message || !thread || !address) throw new Error("This message is not a reply to an email");

  let row = await insertOnce(
    () =>
      emails.insert({
        id: message.id,
        organizationId: thread.organizationId,
        conversationId: thread.id,
        addressId: thread.addressId,
        correspondent: thread.correspondent,
        direction: "out",
        status: "sending",
      }),
    () => emails.get(message.id)
  );
  if (row.status === "sent" || row.status === "bounced") return row;
  if (row.status === "failed") row = await emails.update(row.id, { status: "sending" });

  const [brand, history] = await Promise.all([
    db.getOrganizationBrand(thread.organizationId),
    emails.list({ conversationId: thread.id }),
  ]);
  // Only what was there before this reply, so a retry sends the same headers.
  const before = history.filter((email) => email.rfcMessageId && email.id !== row.id && email.createdAt <= row.createdAt);
  const inReplyTo = before.filter((email) => email.direction === "in").at(-1)?.rfcMessageId;
  const mailbox = `${address.localPart}@${config.domain}`;
  const label = displayName([message.authorName, brand?.name].filter(Boolean).join(", ")) || "Support";
  const delivery = await transport(
    {
      to: thread.correspondent,
      from: `"${label}" <${mailbox}>`,
      replyTo: `${address.localPart}+${thread.replyToken}@${config.domain}`,
      subject: replySubject(thread.subject),
      body: messageText(message),
      headers: {
        ...(inReplyTo ? { "In-Reply-To": inReplyTo } : {}),
        ...(before.length ? { References: before.slice(-20).map((email) => email.rfcMessageId).join(" ") } : {}),
      },
      tags: { ciele_message: message.id },
    },
    {
      apiKey: config.apiKey,
      // An email the provider took and then failed needs a new key, or it
      // answers with the failed one again.
      idempotencyKey: ["email-reply", message.id, row.providerEmailId].filter(Boolean).join("/"),
      signal: AbortSignal.timeout(SEND_TIMEOUT_MS),
      private: true,
    }
  );
  // A delivery event can arrive before this answer did; it knows more.
  const current = (await emails.get(row.id)) ?? row;
  return emails.update(row.id, {
    status: current.status !== "sending" ? current.status : delivery.delivered ? "sent" : "failed",
    ...(delivery.delivered && delivery.id ? { providerEmailId: delivery.id } : {}),
  });
}

const DELIVERY_STATUS = {
  "email.sent": "sent",
  "email.failed": "failed",
  "email.bounced": "bounced",
  "email.suppressed": "bounced",
} as const;

/** What the provider says later about a reply. A bounce is final. */
export async function applyDeliveryEvent(
  db: Db,
  event: { type: string; emailId: string; messageId: string; tag: string | null }
): Promise<ReceiveOutcome> {
  const status = DELIVERY_STATUS[event.type as keyof typeof DELIVERY_STATUS];
  if (!status) return "ignored";
  const emails = db.table("emailMessages");
  const row = event.tag
    ? await emails.get(event.tag)
    : (await emails.list({ providerEmailId: event.emailId, direction: "out" }, { limit: 1 }))[0];
  if (!row || row.direction !== "out") return "ignored";
  const rfcMessageId = messageIdsOf(event.messageId)[0];
  await emails.update(row.id, {
    providerEmailId: event.emailId,
    ...(rfcMessageId ? { rfcMessageId } : {}),
    status: row.status === "bounced" ? "bounced" : status,
  });
  return "stored";
}

/** A fresh link to one file, good for an hour; null once the provider dropped the email. */
export async function emailFileUrl(
  config: InboundEmailConfig,
  file: { providerEmailId: string; fileId: string }
): Promise<string | null> {
  const { response } = await egressFetch(
    `${API}/receiving/${encodeURIComponent(file.providerEmailId)}/attachments/${encodeURIComponent(file.fileId)}`,
    { headers: { authorization: `Bearer ${config.apiKey}` }, timeoutMs: READ_TIMEOUT_MS, maxResponseBytes: 256_000 }
  );
  if (response.status === 404) return null;
  if (!response.ok) throw new Error(`Reading an email file failed: ${response.status}`);
  const url = (JSON.parse(response.text) as { download_url?: unknown }).download_url;
  return typeof url === "string" && url.startsWith("https://") ? url : null;
}
