import { ESCALATION_FIELD_LIMITS } from "@/lib/widget-limits";

/**
 * Reading what an anonymous caller sends to a Widget route, with a ceiling.
 *
 * `request.json()` reads whatever arrives. These routes are public, so
 * without a ceiling one request could hand a route megabytes to parse, and
 * some of it to copy into a prompt, an email or a database row. Each route
 * names its own small limit (`WIDGET_BODY_LIMITS`) and reads through here.
 *
 * Two checks, because the declared length is the caller's own claim: a
 * `Content-Length` over the limit is refused before a byte is read, and a
 * body with no length, or a false one, is counted as it arrives and dropped
 * the moment it passes the limit.
 *
 * What this does not bound is the framework's own buffer in front of the
 * route (`proxyClientMaxBodySize` in `next.config.ts`, sized for Knowledge
 * uploads): a body sent with no length is held there first. The limit here
 * stops the route from parsing and acting on it.
 */

/** The 413 every capped Widget route answers, readable by the Widget. */
export function payloadTooLarge(maxBytes: number, cors: HeadersInit): Response {
  return Response.json({ error: "payload_too_large", maxBytes }, { status: 413, headers: cors });
}

/**
 * The request body as bytes, or the 413 to return when it is over `maxBytes`.
 * `refuse` builds that 413 for a route whose client reads another shape.
 */
export async function readWidgetBytes(
  request: { headers: Headers; body: ReadableStream<Uint8Array> | null },
  maxBytes: number,
  cors: HeadersInit,
  refuse: (maxBytes: number, cors: HeadersInit) => Response = payloadTooLarge
): Promise<Uint8Array<ArrayBuffer> | Response> {
  // `Number(null)` is 0 and `Number("abc")` is NaN: neither is over the limit,
  // and both are then counted.
  if (Number(request.headers.get("content-length")) > maxBytes) {
    return refuse(maxBytes, cors);
  }
  const reader = request.body?.getReader();
  if (!reader) return new Uint8Array(0);
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        return refuse(maxBytes, cors);
      }
      chunks.push(value);
    }
  } finally {
    reader.releaseLock();
  }
  const bytes = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * The request body as text, or the 413 to return when it is over `maxBytes`.
 * The text is not parsed: a route keeps its own answer for a body that is
 * not JSON.
 */
export async function readWidgetBody(
  request: { headers: Headers; body: ReadableStream<Uint8Array> | null },
  maxBytes: number,
  cors: HeadersInit
): Promise<string | Response> {
  const bytes = await readWidgetBytes(request, maxBytes, cors);
  return bytes instanceof Response ? bytes : new TextDecoder().decode(bytes);
}

/** Why an escalation form was refused. */
export type EscalationFieldsRefusal = "not_a_form" | "too_many_fields" | "field_too_long" | "form_too_long";

/**
 * Holds an escalation form to `ESCALATION_FIELD_LIMITS`. A form is absent, or
 * an object of text values; anything else was not built by the Widget, and a
 * value that is not text would otherwise fail deep in the transaction.
 */
export function checkEscalationFields(fields: unknown): EscalationFieldsRefusal | null {
  if (fields === undefined || fields === null) return null;
  if (typeof fields !== "object" || Array.isArray(fields)) return "not_a_form";
  const entries = Object.entries(fields);
  if (entries.length > ESCALATION_FIELD_LIMITS.count) return "too_many_fields";
  let total = 0;
  for (const [key, value] of entries) {
    if (typeof value !== "string") return "not_a_form";
    if (key.length > ESCALATION_FIELD_LIMITS.keyChars || value.length > ESCALATION_FIELD_LIMITS.valueChars) {
      return "field_too_long";
    }
    total += value.length;
  }
  return total > ESCALATION_FIELD_LIMITS.totalChars ? "form_too_long" : null;
}
