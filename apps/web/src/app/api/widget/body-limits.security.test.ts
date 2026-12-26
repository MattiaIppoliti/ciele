import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * Every anonymous Widget route that takes a body refuses one over its limit
 * before it parses it or does anything with it: from the declared length, and
 * by counting when the caller declares none. The reader itself is tested in
 * `lib/widget-body.security.test.ts`; this is that each route goes through it.
 */
const mocks = vi.hoisted(() => ({
  resolveWidgetContext: vi.fn(),
  streamConversationTurn: vi.fn(),
  escalateConversation: vi.fn(),
  extractSourceText: vi.fn(),
}));
vi.mock("@/lib/widget-db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/widget-db")>()),
  resolveWidgetContext: mocks.resolveWidgetContext,
}));
vi.mock("@/lib/escalation", () => ({ escalateConversation: mocks.escalateConversation }));
vi.mock("@/lib/event-flows", () => ({ wakeEventFlows: () => {} }));
vi.mock("@/lib/runtime-db", () => ({ getRuntimeDb: (db: unknown) => db }));
vi.mock("@agent-hub/agent", () => ({
  NDJSON_HEADERS: { "Content-Type": "application/x-ndjson" },
  createVisionReader: vi.fn(),
  extractSourceText: mocks.extractSourceText,
  sessionMetadata: () => ({}),
  streamConversationTurn: mocks.streamConversationTurn,
}));

import { ATTACHMENT_MAX_BYTES, sealAttachment } from "@/lib/attachments";
import { ESCALATION_FIELD_LIMITS, MAX_WIDGET_MESSAGE_CHARS, WIDGET_BODY_LIMITS } from "@/lib/widget-limits";
import { resetWidgetTurnAllowance } from "@/lib/widget-rate-limit";
import { POST as attach } from "./[assistantId]/attachments/route";
import { POST as chat } from "./[assistantId]/chat/route";
import { POST as rateConversation } from "./[assistantId]/conversation-feedback/route";
import { POST as escalate } from "./[assistantId]/escalation/route";
import { POST as rateMessage } from "./[assistantId]/feedback/route";
import { POST as trigger } from "./[assistantId]/trigger/route";

vi.stubEnv("APP_ENCRYPTION_KEY", "test-encryption-key");
afterAll(() => vi.unstubAllEnvs());

const params = Promise.resolve({ assistantId: "a1" });
const db = {
  getConversation: vi.fn(async () => ({ id: "cv-1", assistantId: "a1", subjectType: "visitor", subjectId: "v-1", metadata: {} })),
  getConversationForMessage: vi.fn(async () => ({ id: "cv-1", assistantId: "a1", subjectType: "visitor", subjectId: "v-1" })),
  listProviderConnections: vi.fn(async () => []),
  setMessageFeedback: vi.fn(async () => {}),
  updateConversationMetadata: vi.fn(async () => {}),
};

/** `duplex` is what lets a request carry a streamed body; Next's own init type does not name it. */
type NextInit = ConstructorParameters<typeof NextRequest>[1];
type Handler = (request: NextRequest, context: { params: Promise<{ assistantId: string }> }) => Promise<Response>;

/** Each JSON route, its limit, a body the Widget would send and what must not run when it is refused. */
const ROUTES: Record<string, { handler: Handler; limit: number; body: Record<string, unknown>; effect: () => unknown }> = {
  chat: {
    handler: chat as Handler,
    limit: WIDGET_BODY_LIMITS.chat,
    body: { visitorId: "v-1", message: "When is the library open?" },
    effect: () => mocks.streamConversationTurn,
  },
  trigger: {
    handler: trigger as Handler,
    limit: WIDGET_BODY_LIMITS.trigger,
    body: { visitorId: "v-1", trigger: "chat_open" },
    effect: () => mocks.streamConversationTurn,
  },
  escalation: {
    handler: escalate as Handler,
    limit: WIDGET_BODY_LIMITS.escalation,
    body: { visitorId: "v-1", helpDeskId: "hd-1", channelId: "ch-1", fields: { "f-email": "a@school.edu" } },
    effect: () => mocks.escalateConversation,
  },
  feedback: {
    handler: rateMessage as Handler,
    limit: WIDGET_BODY_LIMITS.feedback,
    body: { messageId: "m-1", visitorId: "v-1", reaction: "positive" },
    effect: () => db.setMessageFeedback,
  },
  "conversation-feedback": {
    handler: rateConversation as Handler,
    limit: WIDGET_BODY_LIMITS.feedback,
    body: { conversationId: "cv-1", visitorId: "v-1", text: "Thanks" },
    effect: () => db.updateConversationMetadata,
  },
};
const NAMES = Object.keys(ROUTES);

function send(name: string, body: BodyInit, headers: Record<string, string> = {}) {
  return ROUTES[name].handler(
    new NextRequest(`https://ciele.app/api/widget/a1/${name}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.20", ...headers },
      body,
      // A streamed body needs it; a string body ignores it.
      duplex: "half",
    } as NextInit),
    { params }
  );
}

/** `bytes` of JSON sent in pieces with no declared length, as a chunked upload arrives. */
function chunked(bytes: number) {
  const piece = new TextEncoder().encode("x".repeat(8 * 1024));
  let sent = 0;
  let cancelled = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (sent >= bytes) return controller.close();
      sent += piece.byteLength;
      controller.enqueue(piece);
    },
    cancel() {
      cancelled = true;
    },
  });
  return { stream, read: () => sent, cancelled: () => cancelled };
}

/** The body padded with a field no route reads, to exactly `bytes`. */
function padded(body: Record<string, unknown>, bytes: number): string {
  const base = JSON.stringify({ ...body, pad: "" });
  return JSON.stringify({ ...body, pad: "x".repeat(bytes - base.length) });
}

beforeEach(() => {
  vi.clearAllMocks();
  resetWidgetTurnAllowance();
  mocks.streamConversationTurn.mockResolvedValue(new ReadableStream({ start: (c) => c.close() }));
  mocks.escalateConversation.mockResolvedValue({ kind: "ok" });
  mocks.resolveWidgetContext.mockResolvedValue({
    db,
    assistantId: "a1",
    cors: { "Access-Control-Allow-Origin": "https://example.edu" },
    publication: {
      id: "pub-1",
      createdAt: "2026-01-01T00:00:00Z",
      config: {
        assistant: { id: "a1", organizationId: "org-1", requireSignIn: false, allowedDomains: [], attachmentsEnabled: true },
        collections: [],
        flows: [],
      },
    },
  });
});

describe("a body over the route's limit", () => {
  it.each(NAMES)("%s: is refused from its declared length, before anything runs", async (name) => {
    const { limit, body, effect } = ROUTES[name];
    // A valid request the Widget could send, under a length that says otherwise.
    const response = await send(name, JSON.stringify(body), { "content-length": String(limit + 1) });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "payload_too_large", maxBytes: limit });
    expect(response.headers.get("Access-Control-Allow-Origin")).toBe("https://example.edu");
    expect(effect()).not.toHaveBeenCalled();
  });

  it.each(NAMES)("%s: is refused by count when it declares no length, and the rest is not read", async (name) => {
    const { limit, effect } = ROUTES[name];
    const upload = chunked(30 * 1024 * 1024);
    const response = await send(name, upload.stream);
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "payload_too_large", maxBytes: limit });
    expect(upload.cancelled()).toBe(true);
    // Abandoned just past the limit, not after 30 MB.
    expect(upload.read()).toBeLessThan(limit + 64 * 1024);
    expect(effect()).not.toHaveBeenCalled();
  });

  it.each(NAMES)("%s: is refused one byte over, and served at the limit", async (name) => {
    const { limit, body, effect } = ROUTES[name];
    expect((await send(name, padded(body, limit + 1))).status).toBe(413);
    expect(effect()).not.toHaveBeenCalled();
    expect((await send(name, padded(body, limit))).status).toBe(200);
    expect(effect()).toHaveBeenCalledTimes(1);
  });
});

describe("the largest request the Widget can build", () => {
  it("chat: a full-length message in a three-byte script with three full attachments fits", async () => {
    const attachment = sealAttachment({ name: "notes.pdf", text: "日".repeat(4_000) });
    const body = JSON.stringify({
      visitorId: "v-1",
      conversationId: "cv-1",
      message: "日".repeat(MAX_WIDGET_MESSAGE_CHARS),
      pageUrl: `https://www.school.edu/${"p".repeat(470)}`,
      attachments: [attachment, attachment, attachment],
    });
    expect(Buffer.byteLength(body)).toBeLessThan(WIDGET_BODY_LIMITS.chat / 2);
    expect((await send("chat", body)).status).toBe(200);
    const turn = mocks.streamConversationTurn.mock.calls[0][0];
    expect(turn.message).toHaveLength(MAX_WIDGET_MESSAGE_CHARS);
    expect(turn.attachments).toHaveLength(3);
  });

  it("chat: a message over the character limit still gets the answer the composer explains", async () => {
    const response = await send("chat", JSON.stringify({ visitorId: "v-1", message: "x".repeat(MAX_WIDGET_MESSAGE_CHARS + 1) }));
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "message_too_long", maxLength: MAX_WIDGET_MESSAGE_CHARS });
  });

  it("escalation: a form at every field limit fits in the body limit", async () => {
    const { count, valueChars, totalChars } = ESCALATION_FIELD_LIMITS;
    const fields: Record<string, string> = {
      first: "日".repeat(valueChars),
      second: "日".repeat(valueChars),
      rest: "日".repeat(totalChars - 2 * valueChars),
    };
    for (let i = 3; i < count; i++) fields[`f-${i}`] = "";
    const body = JSON.stringify({ ...ROUTES.escalation.body, fields });
    expect(Buffer.byteLength(body)).toBeLessThan(WIDGET_BODY_LIMITS.escalation);
    expect((await send("escalation", body)).status).toBe(200);
    expect(mocks.escalateConversation.mock.calls[0][0].request.fields).toEqual(fields);
  });
});

describe("an escalation form over its field limits", () => {
  const submit = (fields: unknown) => send("escalation", JSON.stringify({ ...ROUTES.escalation.body, fields }));
  const { count, valueChars, totalChars } = ESCALATION_FIELD_LIMITS;

  it("is refused with the limit it broke, and nothing is filed, sent or stored", async () => {
    for (const [error, fields] of [
      ["too_many_fields", Object.fromEntries(Array.from({ length: count + 1 }, (_, i) => [`f-${i}`, "x"]))],
      ["field_too_long", { "f-desc": "x".repeat(valueChars + 1) }],
      ["form_too_long", { a: "x".repeat(valueChars), b: "x".repeat(valueChars), c: "x".repeat(totalChars - 2 * valueChars + 1) }],
    ] as const) {
      const response = await submit(fields);
      expect(response.status, error).toBe(413);
      expect(await response.json(), error).toEqual({ error, limits: ESCALATION_FIELD_LIMITS });
    }
    expect(mocks.escalateConversation).not.toHaveBeenCalled();
  });

  it("is refused as a bad request when it is not a form at all", async () => {
    for (const fields of ["text", ["a", "b"], { "f-email": 7 }, { "f-email": { nested: "x" } }]) {
      expect((await submit(fields)).status, JSON.stringify(fields)).toBe(400);
    }
    expect(mocks.escalateConversation).not.toHaveBeenCalled();
  });
});

describe("an attachment upload over the file limit", () => {
  const upload = (body: BodyInit, headers: Record<string, string>) =>
    attach(
      new NextRequest("https://ciele.app/api/widget/a1/attachments", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.21", ...headers },
        body,
        duplex: "half",
      } as NextInit),
      { params }
    );
  const MULTIPART = { "content-type": "multipart/form-data; boundary=x" };

  it("is refused from its declared length in the words the composer shows, with nothing parsed", async () => {
    const response = await upload("--x--", { ...MULTIPART, "content-length": String(ATTACHMENT_MAX_BYTES + 64 * 1024 + 1) });
    expect(response.status).toBe(413);
    expect(await response.json()).toEqual({ error: "too_large", message: "That file is over 8MB." });
    expect(mocks.extractSourceText).not.toHaveBeenCalled();
  });

  it("is refused by count when it declares no length", async () => {
    const body = chunked(30 * 1024 * 1024);
    const response = await upload(body.stream, MULTIPART);
    expect(response.status).toBe(413);
    expect(body.cancelled()).toBe(true);
    expect(body.read()).toBeLessThan(ATTACHMENT_MAX_BYTES + 128 * 1024);
    expect(mocks.extractSourceText).not.toHaveBeenCalled();
  });

  it("still reads a file under the limit", async () => {
    mocks.extractSourceText.mockResolvedValue({ name: "a.txt", text: "hello" });
    const form = new FormData();
    form.set("file", new File(["hello"], "a.txt", { type: "text/plain" }));
    form.set("visitorId", "v-1");
    const response = await attach(
      new NextRequest("https://ciele.app/api/widget/a1/attachments", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.22" },
        body: form,
      }),
      { params }
    );
    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({ name: "a.txt", chars: 5 });
  });
});
