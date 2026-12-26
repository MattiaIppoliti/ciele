import { createHash, createHmac } from "node:crypto";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { getMockDb, resetMockDb, type Db } from "@agent-hub/db";

const mocks = vi.hoisted(() => ({ configured: vi.fn(() => true), db: vi.fn(), read: vi.fn(), widget: vi.fn() }));
vi.mock("@/lib/widget-db", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/widget-db")>()),
  getWidgetDb: mocks.db,
  resolveWidgetContext: mocks.widget,
}));
vi.mock("@/lib/supabase/service", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/supabase/service")>()),
  isSupabaseServiceConfigured: mocks.configured,
}));
vi.mock("@agent-hub/agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agent-hub/agent")>()),
  readReceivedEmail: mocks.read,
}));
import { GET as widgetHistory } from "@/app/api/widget/[assistantId]/conversations/route";
import { POST } from "./route";

const KEY = Buffer.alloc(24, 7);
const ADA = "ada@example.com";
let db: Db;
let assistantId: string;
let logged: string[];

beforeEach(async () => {
  resetMockDb();
  vi.clearAllMocks();
  vi.stubEnv("APP_ENCRYPTION_KEY", "k".repeat(44));
  vi.stubEnv("INBOUND_EMAIL_DOMAIN", "mail.test");
  vi.stubEnv("INBOUND_EMAIL_API_KEY", "re_in");
  vi.stubEnv("INBOUND_EMAIL_WEBHOOK_SECRET", `whsec_${KEY.toString("base64")}`);
  db = getMockDb();
  mocks.db.mockImplementation(() => db);
  mocks.configured.mockReturnValue(true);
  mocks.read.mockResolvedValue({ text: "Where is it?", html: null, headers: {}, replyTo: [], attachments: [], authentication: null });
  const organizationId = (await db.listOrganizations())[0]!.id;
  assistantId = (await db.createAssistant(organizationId, { title: "Mail" })).id;
  await db.table("emailAddresses").insert({ organizationId, assistantId, localPart: "acme-7k2m9q" });
  logged = [];
  for (const level of ["info", "error"] as const) {
    vi.spyOn(console, level).mockImplementation((...args) => void logged.push(args.map(String).join(" ")));
  }
});
afterEach(() => {
  // Whatever happened, no log line names the sender, the subject or the text.
  expect(logged.join("\n")).not.toMatch(/ada|invoice|where is it/i);
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

function post(payload: unknown, over: { at?: number; sentBody?: string; signature?: string } = {}) {
  const body = typeof payload === "string" ? payload : JSON.stringify(payload);
  const at = String(over.at ?? Math.floor(Date.now() / 1000));
  const signature = `v1,${createHmac("sha256", KEY).update(`msg_1.${at}.${body}`).digest("base64")}`;
  return POST(new Request("https://ciele.test/api/email/inbound", {
    method: "POST",
    body: over.sentBody ?? body,
    headers: { "svix-id": "msg_1", "svix-timestamp": at, "svix-signature": over.signature ?? signature },
  }));
}
const received = (over: Record<string, unknown> = {}) => ({
  type: "email.received",
  data: { email_id: "in-1", from: ADA, to: ["support@acme.test"], received_for: ["acme-7k2m9q@mail.test"], subject: "Invoice", message_id: "<a@example.com>", ...over },
});
const stored = () => db.table("emailMessages").list();

it("stores a forwarded email once, however often it is delivered", async () => {
  expect((await post(received())).status).toBe(200);
  expect((await post(received())).status).toBe(200);
  expect(await stored()).toMatchObject([{ correspondent: ADA, direction: "in", rfcMessageId: "<a@example.com>" }]);
});

it("answers 200 to what nobody takes, so it is not sent again", async () => {
  expect((await post(received({ received_for: ["other-222222@mail.test"] }))).status).toBe(200);
  for (const payload of [{}, [], "null", { type: "email.received" }, { type: "email.opened", data: { email_id: "x" } }]) {
    expect((await post(payload)).status).toBe(200);
  }
  expect(await stored()).toEqual([]);
  expect((await post("{")).status).toBe(400);
});

it("refuses what the provider did not sign", async () => {
  const body = JSON.stringify(received());
  expect((await post(body, { sentBody: body.replace("in-1", "in-2") })).status).toBe(401);
  expect((await post(body, { at: Math.floor(Date.now() / 1000) - 400 })).status).toBe(401);
  expect((await post(body, { signature: "v1,AAAA" })).status).toBe(401);
  expect((await post("a".repeat(256_001))).status).toBe(413);
  expect(await stored()).toEqual([]);
});

it("asks for the event again when it could not be read or stored", async () => {
  mocks.read.mockRejectedValueOnce(new Error(`could not read mail of ${ADA}`));
  expect((await post(received())).status).toBe(503);
  const real = db;
  db = Object.create(real) as Db;
  db.table = (() => { throw Object.assign(new Error(`relation missing for ${ADA}`), { code: "PGRST205" }); }) as Db["table"];
  expect((await post(received())).status).toBe(503);
  expect(logged.at(-1)).toContain("PGRST205");
  db = real;
  expect((await post(received())).status).toBe(200);
  expect(await stored()).toHaveLength(1);
});

it("is closed until the deployment set it up", async () => {
  mocks.configured.mockReturnValue(false);
  expect((await post(received())).status).toBe(503);
  mocks.configured.mockReturnValue(true);
  vi.stubEnv("INBOUND_EMAIL_WEBHOOK_SECRET", "");
  expect((await post(received())).status).toBe(503);
  expect(await stored()).toEqual([]);
});

it("follows a reply from sent to bounced, and never back", async () => {
  await post(received());
  const [{ conversationId, addressId, organizationId }] = await stored() as [Awaited<ReturnType<typeof stored>>[number]];
  const reply = await db.appendOperatorMessage({ conversationId, role: "operator", text: "Here", authorMemberId: "u", authorName: "Dana" });
  await db.table("emailMessages").insert({ id: reply.id, organizationId, conversationId, addressId, correspondent: ADA, direction: "out", status: "sending" });
  const event = (type: string) => post({ type, data: { email_id: "out-1", message_id: "<r@mail.test>", tags: { ciele_message: reply.id } } });
  const status = async () => (await db.table("emailMessages").get(reply.id))?.status;
  await event("email.sent");
  expect(await status()).toBe("sent");
  await event("email.bounced");
  await event("email.sent");
  expect(await status()).toBe("bounced");
});

it("cannot be read from the Widget by somebody who knows the email address", async () => {
  await post(received());
  const [row] = await stored();
  const subjectId = (await db.getConversation(row!.conversationId))!.subjectId;
  mocks.widget.mockResolvedValue({
    db, assistantId, cors: {},
    publication: { config: { assistant: await db.getAssistant(assistantId) } },
  });
  const history = async (visitorId: string) => {
    const url = `https://ciele.test/api/widget/${assistantId}/conversations?visitorId=${encodeURIComponent(visitorId)}`;
    return (await widgetHistory(new NextRequest(url), { params: Promise.resolve({ assistantId }) })).text();
  };
  // The probe itself works: only who holds the key can compute this one.
  expect(await history(subjectId)).toContain(row!.conversationId);
  const hash = createHash("sha256").update(ADA).digest("hex");
  for (const guess of [ADA, hash, `email-${hash}`, `email-${ADA}`]) {
    expect(await history(guess)).not.toContain(row!.conversationId);
  }
});
