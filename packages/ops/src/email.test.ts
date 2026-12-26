import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_MEMBER, DEMO_ORG, getMockDb, resetMockDb, type Db } from "@agent-hub/db";
import type { ConversationEmail, EmailStatus } from "@agent-hub/core";
import { getEmailAddressOp, replaceEmailAddressOp, setEmailAddressOp } from "./email-addresses";
import type { OperationContext, OperationPorts } from "./operation";
import {
  listConversationEmailsOp,
  readEmailFileOp,
  releaseConversationOp,
  replyToConversationOp,
  resendEmailOp,
  takeOverConversationOp,
} from "./operators";

let db: Db;
let assistantId: string;
let send: ReturnType<typeof vi.fn<(messageId: string) => Promise<ConversationEmail>>>;
let port: NonNullable<OperationPorts["inboundEmail"]>;

const context = (over: Partial<OperationContext> = {}): OperationContext => ({
  organizationId: DEMO_ORG.id, userId: DEMO_MEMBER.userId, role: "editor", actorName: "Dana", db, ports: { inboundEmail: port }, ...over,
});

/** An email Conversation with one incoming email, held by Dana. */
async function heldEmail() {
  const address = await port.createAddress({ organizationId: DEMO_ORG.id, assistantId, localPart: "acme-abc234", createdBy: null });
  const conversation = await db.createConversation({
    assistantId, subjectType: "visitor", subjectId: "email-x", title: "Invoice", metadata: { origin: "email" },
  });
  const common = { organizationId: DEMO_ORG.id, addressId: address.id, correspondent: "ada@example.com" };
  await db.table("emailThreads").insert({ ...common, id: conversation.id, replyToken: "t".repeat(20), subject: "Invoice" });
  const incoming = await db.appendMessage({ conversationId: conversation.id, role: "user", content: [{ type: "text", text: "Hi" }] });
  await db.table("emailMessages").insert({
    ...common, id: incoming.id, conversationId: conversation.id, direction: "in", status: "received",
    providerEmailId: "in-1", attachments: [{ id: "f1", name: "a.pdf", size: 1 }],
  });
  const answerWith = (status: EmailStatus) =>
    send.mockImplementation(async (id) => {
      const emails = db.table("emailMessages");
      return (await emails.get(id))
        ? emails.update(id, { status })
        : emails.insert({ ...common, id, conversationId: conversation.id, direction: "out", status });
    });
  answerWith("sent");
  await takeOverConversationOp.run(context(), { id: conversation.id });
  return { id: conversation.id, incoming, answerWith };
}

beforeEach(async () => {
  vi.useRealTimers();
  resetMockDb();
  db = getMockDb();
  assistantId = (await db.createAssistant(DEMO_ORG.id, { title: "Mail" })).id;
  send = vi.fn();
  port = {
    domain: "mail.test",
    createAddress: (row) => db.table("emailAddresses").insert(row),
    updateAddress: (id, patch) => db.table("emailAddresses").update(id, patch),
    send,
    fileUrl: vi.fn(async () => "https://files.test/a"),
  };
});

describe("answering an email", () => {
  it("saves the reply, then sends it", async () => {
    const { id } = await heldEmail();
    const reply = await replyToConversationOp.run(context(), { id, text: "It is attached." });
    expect(reply).toMatchObject({ role: "operator", emailStatus: "sent" });
    expect(send).toHaveBeenCalledExactlyOnceWith(reply.id);
    await expect(replyToConversationOp.run(context({ userId: "u-other" }), { id, text: "Me too" })).rejects.toThrow(/Dana is answering/);
    expect(send).toHaveBeenCalledOnce();
  });

  it("saves nothing where email is not set up", async () => {
    const { id } = await heldEmail();
    const before = (await db.listMessages(id)).length;
    await expect(replyToConversationOp.run(context({ ports: {} }), { id, text: "Hello" })).rejects.toThrow(/not set up/);
    expect(await db.listMessages(id)).toHaveLength(before);
    expect(await listConversationEmailsOp.run(context({ ports: {} }), { id })).toMatchObject({ canSend: false, emails: [{ direction: "in" }] });
  });

  it("keeps the text of a reply that did not leave, and sends it again within a day", async () => {
    const { id, incoming, answerWith } = await heldEmail();
    send.mockRejectedValueOnce(new Error("database"));
    const lost = await replyToConversationOp.run(context(), { id, text: "First" });
    expect(lost.emailStatus).toBe("failed");
    // Interrupted before it had a row, and maybe still running.
    await expect(resendEmailOp.run(context(), { messageId: lost.id })).rejects.toThrow(/being sent/);

    answerWith("failed");
    const failed = await replyToConversationOp.run(context(), { id, text: "Second" });
    expect(failed.emailStatus).toBe("failed");
    await expect(resendEmailOp.run(context({ userId: "u-other" }), { messageId: failed.id })).rejects.toThrow(/Dana is answering/);
    await expect(resendEmailOp.run(context(), { messageId: incoming.id })).rejects.toThrow(/Only a reply/);
    answerWith("sent");
    expect(await resendEmailOp.run(context(), { messageId: failed.id })).toEqual({ emailStatus: "sent" });
    await expect(resendEmailOp.run(context(), { messageId: failed.id })).rejects.toThrow(/already sent/);

    vi.useFakeTimers({ now: Date.now() + 60_000 });
    expect(await resendEmailOp.run(context(), { messageId: lost.id })).toEqual({ emailStatus: "sent" });
    await db.table("emailMessages").update(lost.id, { status: "failed" });
    vi.setSystemTime(Date.now() + 25 * 60 * 60_000);
    await expect(resendEmailOp.run(context(), { messageId: lost.id })).rejects.toThrow(/Too late/);
  });

  it("says who stopped, not that the assistant answers", async () => {
    const { id } = await heldEmail();
    const { line } = await releaseConversationOp.run(context(), { id });
    expect(line.content).toEqual([{ type: "text", text: "Dana stopped answering this email." }]);
  });

  it("reads files and emails only inside the Organization", async () => {
    const { id, incoming } = await heldEmail();
    expect(await readEmailFileOp.run(context(), { messageId: incoming.id, fileId: "f1" })).toEqual({ url: "https://files.test/a" });
    await expect(readEmailFileOp.run(context(), { messageId: incoming.id, fileId: "f2" })).rejects.toThrow(/not found/);
    const other = context({ organizationId: "another-org" });
    await expect(readEmailFileOp.run(other, { messageId: incoming.id, fileId: "f1" })).rejects.toThrow(/not found/);
    await expect(listConversationEmailsOp.run(other, { id })).rejects.toThrow(/not found/);
    expect(port.fileUrl).toHaveBeenCalledOnce();
  });
});

describe("the Email Address", () => {
  it("is named by us, switched off and on, and replaced", async () => {
    expect(await getEmailAddressOp.run(context(), { assistantId })).toEqual({ available: true, address: null, enabled: false });
    await expect(replaceEmailAddressOp.run(context(), { assistantId })).rejects.toThrow(/Turn on email/);
    const on = await setEmailAddressOp.run(context(), { assistantId, enabled: true });
    expect(on).toMatchObject({ available: true, enabled: true, address: expect.stringMatching(/^[a-z0-9-]+-[a-z2-9]{6}@mail\.test$/) });
    const off = await setEmailAddressOp.run(context(), { assistantId, enabled: false });
    expect(off).toEqual({ ...on, enabled: false });
    const replaced = await replaceEmailAddressOp.run(context(), { assistantId });
    expect(replaced).toMatchObject({ enabled: false });
    expect(replaced).not.toEqual(off);
    expect(await db.table("emailAddresses").list({ assistantId })).toHaveLength(1);
  });

  it("gives two people who turn it on at once the same address", async () => {
    const both = await Promise.all([1, 2].map(() => setEmailAddressOp.run(context(), { assistantId, enabled: true })));
    expect(both[0]).toEqual(both[1]);
    expect(await db.table("emailAddresses").list({ assistantId })).toHaveLength(1);
  });

  it("does not exist where the deployment did not set it up, or before its migration", async () => {
    const off = context({ ports: {} });
    expect(await getEmailAddressOp.run(off, { assistantId })).toEqual({ available: false });
    await expect(setEmailAddressOp.run(off, { assistantId, enabled: true })).rejects.toThrow(/not set up/);
    const lagging = Object.create(db) as Db;
    lagging.table = ((name: "emailAddresses") => ({
      ...db.table(name), list: async () => { throw Object.assign(new Error("no table"), { code: "PGRST205" }); },
    })) as Db["table"];
    expect(await getEmailAddressOp.run(context({ db: lagging }), { assistantId })).toEqual({ available: false });
  });
});
