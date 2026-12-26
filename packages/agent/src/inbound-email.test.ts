import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getMockDb, resetMockDb, type Db } from "@agent-hub/db";
import type { StoredMessage } from "@agent-hub/core";
import type { EmailMessage } from "./email";
import {
  applyDeliveryEvent,
  inboundEmailConfig,
  receiveEmail,
  sendConversationEmail,
  type ReceivedEmail,
  type ReceivedEmailEvent,
} from "./inbound-email";

const CONFIG = { domain: "mail.test", apiKey: "re_in", webhookSecret: "whsec_x" };
const ADDRESS = "acme-7k2m9q@mail.test";
const ADA = "ada@example.com";

let db: Db;
let organizationId: string;
let assistantId: string;
let addressId: string;

const event = (over: Partial<ReceivedEmailEvent> = {}): ReceivedEmailEvent => ({
  emailId: "in-1",
  from: ADA,
  recipients: [ADDRESS],
  subject: "Invoice",
  messageId: "<ada-1@example.com>",
  attachments: [],
  ...over,
});
const mail = (over: Partial<ReceivedEmail> = {}): ReceivedEmail => ({
  text: "Where is my invoice?",
  html: null,
  headers: { from: '"Lovelace, Ada" <ada@example.com>' },
  replyTo: [],
  attachments: [],
  authentication: { dmarc: "pass" },
  ...over,
});
const receive = (e = event(), m: ReceivedEmail | null = mail(), using: Db = db) =>
  receiveEmail({ db: using, config: CONFIG, event: e, read: async () => m });
const rows = () => db.table("emailMessages").list();
const text = (message: StoredMessage | undefined) => (message?.content[0] as { text: string }).text;
const messages = async (conversationId: string) => db.listMessages(conversationId);

/** Answers the only Conversation and returns the email that left. */
async function answer(conversationId: string, body = "It is attached.", result: Record<string, unknown> = { delivered: true, id: "out-1" }) {
  const message = await db.appendOperatorMessage({
    conversationId, role: "operator", text: body, authorMemberId: "u", authorName: 'Dana "D"\r\nBcc: x',
  });
  const sent: { email: EmailMessage; options: unknown }[] = [];
  const send = () =>
    sendConversationEmail({ db, config: CONFIG, messageId: message.id }, async (email, options) => {
      sent.push({ email, options });
      return result as { delivered: true };
    });
  return { message, row: await send(), sent, send };
}

beforeEach(async () => {
  resetMockDb();
  vi.stubEnv("APP_ENCRYPTION_KEY", "k".repeat(44));
  vi.stubEnv("EMAIL_FROM", "Ciele <no-reply@ciele.test>");
  db = getMockDb();
  organizationId = (await db.listOrganizations())[0]!.id;
  assistantId = (await db.createAssistant(organizationId, { title: "Mail", description: "" })).id;
  addressId = (await db.table("emailAddresses").insert({ organizationId, assistantId, localPart: "acme-7k2m9q" })).id;
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.useRealTimers();
});

it("is off until all three variables are set", () => {
  expect(inboundEmailConfig()).toBeNull();
  vi.stubEnv("INBOUND_EMAIL_DOMAIN", "Mail.Test");
  vi.stubEnv("INBOUND_EMAIL_API_KEY", "a");
  expect(inboundEmailConfig()).toBeNull();
  vi.stubEnv("INBOUND_EMAIL_WEBHOOK_SECRET", "s");
  expect(inboundEmailConfig()?.domain).toBe("mail.test");
  vi.stubEnv("APP_ENCRYPTION_KEY", "");
  expect(inboundEmailConfig()).toBeNull();
});

describe("a new email", () => {
  it("opens a Conversation a person has to answer", async () => {
    const files = [{ id: "f", name: "a.pdf", size: 3 }];
    expect(await receive(event(), mail({ attachments: files }))).toBe("stored");
    const [row] = await rows();
    expect(row).toMatchObject({ correspondent: ADA, sender: null, direction: "in", status: "received", attachments: files, automatic: false });
    const conversation = (await db.getConversation(row!.conversationId))!;
    expect(conversation).toMatchObject({
      assistantId, title: "Invoice", subjectType: "visitor",
      metadata: { origin: "email", userName: "Lovelace, Ada" }, triage: { status: "open" },
    });
    expect(conversation.metadata.userEmail).toBeUndefined();
    expect(conversation.subjectId).not.toContain("ada");
    const [message] = await messages(conversation.id);
    expect(text(message)).toBe("Subject: Invoice\n\nWhere is my invoice?\n\nAttached files: a.pdf");
  });

  it("stores nothing the database refuses", async () => {
    const bad = "a\u0000b \ud83d ";
    await receive(event({ subject: bad + "😀".repeat(400) }), mail({ text: bad + "😀".repeat(20_000), headers: { from: `"${bad}" <${ADA}>` } }));
    const [row] = await rows();
    const conversation = (await db.getConversation(row!.conversationId))!;
    const stored = [conversation.title, conversation.metadata.userName!, text((await messages(conversation.id))[0])];
    for (const value of stored) expect(value).not.toMatch(/[\0\p{Surrogate}]/u);
  });

  it("keeps the history of a forwarded email", async () => {
    await receive(event(), mail({ text: "Please help\n\nOn 5 Jan 2026, Bob wrote:\n> The printer is on fire" }));
    const [row] = await rows();
    expect(text((await messages(row!.conversationId))[0])).toContain("printer is on fire");
    expect(row!.quotedText).toBeNull();
  });

  it("answers the Reply-To of a website form", async () => {
    await receive(event({ from: "noreply@site.com" }), mail({ replyTo: ["Ada <ada@example.com>"], headers: { "Auto-Submitted": "auto-generated" } }));
    expect((await rows())[0]).toMatchObject({ correspondent: ADA, sender: "noreply@site.com", automatic: true });
  });

  it("does not answer two addresses, or one of ours", async () => {
    await receive(event(), mail({ replyTo: ["a@x.com", "b@x.com"] }));
    await receive(event({ emailId: "in-2" }), mail({ replyTo: ["other-aaaaaa@mail.test"] }));
    expect((await rows()).map((row) => row.correspondent)).toEqual([ADA, ADA]);
  });

  it("reads HTML when there is no text, and says when there is nothing or too much", async () => {
    await receive(event(), mail({ text: null, html: "<p>Hello</p><p>there<br>Ada</p><script>x()</script>" }));
    await receive(event({ emailId: "in-2" }), mail({ text: null }));
    await receive(event({ emailId: "in-3", attachments: [{ id: "f", name: "big.zip", size: 9 }] }), null);
    const texts = await Promise.all((await rows()).map(async (row) => text((await messages(row.conversationId))[0])));
    expect(texts[0]).toContain("Hello\nthere\nAda");
    expect(texts[0]).not.toContain("x()");
    expect(texts[1]).toContain("no text");
    expect(texts[2]).toMatch(/too large[\s\S]*big\.zip/);
  });

  it("is ignored from ourselves, a bounce, an unknown or a switched off address", async () => {
    const read = vi.fn(async () => mail());
    for (const over of [
      { from: "x-aaaaaa@mail.test" },
      { from: "no-reply@ciele.test" },
      { from: "MAILER-DAEMON@example.com" },
      { from: "" },
      { recipients: ["nobody-aaaaaa@mail.test", "support@customer.com"] },
    ]) {
      expect(await receiveEmail({ db, config: CONFIG, event: event(over), read })).toBe("ignored");
    }
    expect(read).not.toHaveBeenCalled();
    await db.table("emailAddresses").update(addressId, { enabled: false });
    expect(await receive()).toBe("ignored");
    expect(await rows()).toEqual([]);
  });
});

describe("retries", () => {
  it("stores one message whichever step failed first", async () => {
    for (const [step, broken] of [
      ["emailThreads", null],
      ["emailMessages", null],
      ["", "appendMessage"],
    ] as const) {
      const failing = new Proxy(db, {
        get(target, prop) {
          if (prop === broken) return async () => { throw new Error("down"); };
          if (prop === "table") {
            return (name: "emailThreads") => ({
              ...target.table(name),
              ...(name === step ? { insert: async () => { throw new Error("down"); } } : {}),
            });
          }
          return Reflect.get(target, prop);
        },
      });
      const e = event({ emailId: `in-${step}${broken}` });
      await expect(receive(e, mail(), failing)).rejects.toThrow("down");
      expect(await receive(e)).toBe("stored");
      expect(await receive(e)).toBe("duplicate");
      const [row] = await db.table("emailMessages").list({ providerEmailId: e.emailId });
      expect(await messages(row!.conversationId)).toHaveLength(1);
    }
    expect(await rows()).toHaveLength(3);
  });
});

describe("a reply", () => {
  it("goes out in the thread and comes back to the same Conversation", async () => {
    await receive();
    const { conversationId } = (await rows())[0]!;
    const { row, sent } = await answer(conversationId);
    expect(row).toMatchObject({ direction: "out", status: "sent", providerEmailId: "out-1" });
    const { email, options } = sent[0]!;
    expect(email).toMatchObject({
      to: ADA, subject: "Re: Invoice", body: "It is attached.",
      headers: { "In-Reply-To": "<ada-1@example.com>", References: "<ada-1@example.com>" },
    });
    expect(email.from).toMatch(/^"Dana D Bcc: x, [^"\r\n]+" <acme-7k2m9q@mail\.test>$/);
    expect(options).toMatchObject({ apiKey: "re_in", private: true });

    // By the token, from a changed address, with the history cut.
    await db.table("emailAddresses").update(addressId, { localPart: "acme-newone", enabled: false });
    await receive(
      event({ emailId: "in-2", recipients: [email.replyTo!.toUpperCase()], messageId: "<ada-2@example.com>" }),
      mail({ text: "Thanks\n\nOn 5 Jan 2026, Dana wrote:\n> It is attached." })
    );
    const stored = (await rows()).at(-1)!;
    expect(stored).toMatchObject({ conversationId, quotedText: expect.stringContaining("> It is attached.") });
    expect(text((await messages(conversationId)).at(-1))).toBe("Thanks");
  });

  it("starts a new Conversation when a token comes from somebody else", async () => {
    await receive();
    const { conversationId } = (await rows())[0]!;
    const { sent } = await answer(conversationId);
    await receive(event({ emailId: "in-2", from: "eve@example.com", recipients: [sent[0]!.email.replyTo!] }), mail({ headers: {} }));
    expect((await rows()).at(-1)!.conversationId).not.toBe(conversationId);
  });

  it("finds the thread by References, and only inside the Organization", async () => {
    await receive();
    const { conversationId } = (await rows())[0]!;
    const headers = { References: "<other@x> <ada-1@example.com>" };
    await receive(event({ emailId: "in-2" }), mail({ headers }));
    expect((await rows()).at(-1)!.conversationId).toBe(conversationId);

    const other = "org-other";
    const foreign = await db.createAssistant(other, { title: "Other", description: "" });
    await db.table("emailAddresses").insert({ organizationId: other, assistantId: foreign.id, localPart: "other-aaaaaa" });
    await receive(event({ emailId: "in-3", recipients: ["other-aaaaaa@mail.test"] }), mail({ headers }));
    const last = (await rows()).at(-1)!;
    expect(last.organizationId).toBe(other);
    expect(last.conversationId).not.toBe(conversationId);
  });
});

describe("delivery", () => {
  it("keeps a failed reply, sends it again once, and never undoes a bounce", async () => {
    await receive();
    const { conversationId } = (await rows())[0]!;
    const failed = await answer(conversationId, "Hi", { delivered: false, reason: "send_failed" });
    expect(failed.row.status).toBe("failed");
    // A second email arrives before the retry: the headers stay the same.
    await new Promise((resolve) => setTimeout(resolve, 5));
    await receive(event({ emailId: "in-2", messageId: "<ada-2@example.com>" }), mail({ headers: { "In-Reply-To": "<ada-1@example.com>" } }));
    await failed.send();
    expect(failed.sent[1]).toMatchObject({ email: failed.sent[0]!.email });

    const event2 = { emailId: "out-9", messageId: "<sent@ses>", tag: failed.message.id };
    expect(await applyDeliveryEvent(db, { ...event2, type: "email.sent" })).toBe("stored");
    expect(await db.table("emailMessages").get(failed.message.id)).toMatchObject({ status: "sent", rfcMessageId: "<sent@ses>" });
    await failed.send();
    expect(failed.sent).toHaveLength(2);
    await applyDeliveryEvent(db, { type: "email.bounced", emailId: "out-9", messageId: "", tag: null });
    await applyDeliveryEvent(db, { ...event2, type: "email.sent" });
    expect((await db.table("emailMessages").get(failed.message.id))!.status).toBe("bounced");
    // An event about mail that is not ours, or about a received one.
    expect(await applyDeliveryEvent(db, { type: "email.bounced", emailId: "nope", messageId: "", tag: null })).toBe("ignored");
    expect(await applyDeliveryEvent(db, { type: "email.bounced", emailId: "in-1", messageId: "", tag: null })).toBe("ignored");
  });

  it("refuses to send anything but an operator's message in an email thread", async () => {
    await receive();
    const { id } = (await rows())[0]!;
    const transport = vi.fn();
    await expect(sendConversationEmail({ db, config: CONFIG, messageId: id }, transport)).rejects.toThrow();
    expect(transport).not.toHaveBeenCalled();
  });
});

it("drops mail over the limits and raises one Alert", async () => {
  const before = await db.countActiveAlerts(organizationId);
  const outcomes = [];
  for (let index = 0; index < 22; index += 1) outcomes.push(await receive(event({ emailId: `flood-${index}` })));
  expect(outcomes.filter((outcome) => outcome === "limited")).toHaveLength(2);
  expect(await receive(event({ emailId: "bob", from: "bob@example.com" }), mail({ headers: {} }))).toBe("stored");
  expect(await db.countActiveAlerts(organizationId)).toBe(before + 1);
  vi.useFakeTimers({ now: Date.now() + 61 * 60_000 });
  expect(await receive(event({ emailId: "later" }))).toBe("stored");
});
