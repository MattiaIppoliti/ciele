import { MAX_CHANNEL_FORM_FIELDS } from "@agent-hub/core";

/**
 * Limits the Widget and its routes agree on. Client-safe on purpose (nothing
 * imported but the domain package): the chat route enforces the number and the
 * composer shows it, and a second copy in either place is how the two drift
 * apart.
 */

/**
 * The longest message a Visitor can send, in characters: several pages of
 * text, and far below what makes one turn expensive on a customer's key.
 */
export const MAX_WIDGET_MESSAGE_CHARS = 20_000;

/** The comment under an end of chat rating, in characters. */
export const MAX_SATISFACTION_COMMENT = 1_000;

/**
 * The largest request body each anonymous Widget route reads, in bytes. A
 * route answers 413 `payload_too_large` to anything bigger, from the declared
 * length when there is one and by counting what arrives when there is not
 * (`readWidgetBody`). Each is several times the largest body the Widget can
 * build for that route, so the cap is never what a Visitor meets first:
 *
 * - chat: a 20,000 character message (60 KB in UTF-8, more once escaped) and
 *   three sealed attachment tokens of up to 4,000 characters of text each.
 * - trigger: an id, a trigger name and a page address the launcher cuts at
 *   500 characters.
 * - escalation: a form held to the field limits below.
 * - feedback: a rating, or 2,000 characters of text.
 *
 * Attachments and voice keep their own, larger limits (`ATTACHMENT_MAX_BYTES`,
 * `voice-http.ts`): they carry a file.
 */
export const WIDGET_BODY_LIMITS = {
  chat: 512 * 1024,
  trigger: 16 * 1024,
  escalation: 256 * 1024,
  feedback: 32 * 1024,
} as const;

/**
 * What one escalation form may carry. The form is the customer's own, but the
 * request is anonymous, and every value is copied into an email, a ticket or
 * an API call and stored on the Conversation.
 */
export const ESCALATION_FIELD_LIMITS = {
  /** Fields in one submission: as many as a channel's form can be saved with. */
  count: MAX_CHANNEL_FORM_FIELDS,
  /** Characters in a field id. */
  keyChars: 200,
  /** Characters in one value: a long text field holds a full message. */
  valueChars: MAX_WIDGET_MESSAGE_CHARS,
  /** Characters across every value. */
  totalChars: 50_000,
} as const;
