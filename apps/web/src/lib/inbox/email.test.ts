import { describe, expect, it } from "vitest";
import type { ConversationEmail, EmailStatus } from "@agent-hub/core";
import { answeringLine, correspondentOf, filesExpired, replyStatus, senderLine, type ReadEmails } from "./email";

const NOW = Date.parse("2026-12-26T12:00:00Z");
const ago = (ms: number) => new Date(NOW - ms).toISOString();
const HOUR = 60 * 60_000;
const email = (over: Partial<ConversationEmail> = {}): ConversationEmail => ({
  id: "m1", organizationId: "o", conversationId: "c", addressId: "a", correspondent: "ada@example.com", sender: null,
  direction: "in", providerEmailId: "e", rfcMessageId: null, quotedText: null, automatic: false, attachments: [],
  authentication: null, status: "received", createdAt: ago(HOUR), ...over,
});
const read = (...emails: ConversationEmail[]): ReadEmails => ({ conversationId: "c", readAt: NOW, canSend: true, emails });

describe("the sender line", () => {
  it("never calls a sender verified, only its domain confirmed", () => {
    expect(senderLine(read(email()))).toBe("ada@example.com · Sender identity is not verified.");
    expect(senderLine(read(email({ authentication: { dmarc: "PASS" } })))).toMatch(/confirmed this sender's domain/);
    expect(senderLine(read(email({ authentication: { spf: "pass", dmarc: "fail" } })))).toMatch(/not verified/);
  });
  it("says where replies go when that is another address", () => {
    expect(senderLine(read(email({ sender: "noreply@form.test" })))).toBe(
      "noreply@form.test · Sender identity is not verified. Replies go to ada@example.com."
    );
    expect(correspondentOf(read(email()))).toBe("ada@example.com");
  });
  it("is empty when retention deleted the emails", () => {
    expect(senderLine(read())).toBe("");
    expect(correspondentOf(read())).toBeNull();
  });
});

describe("the status of a reply", () => {
  const status = (value: EmailStatus | null, age: number) =>
    replyStatus(
      value ? read(email({ id: "r", direction: "out", status: value })) : read(),
      { id: "r", createdAt: ago(age) }
    );
  it.each([
    ["sent", HOUR, { text: "Sent", retry: "no" }],
    ["bounced", HOUR, { text: "Not delivered", retry: "no" }],
    ["sending", 1_000, { text: "Sending…", retry: "no" }],
    ["sending", HOUR, { text: "Not sent", retry: "yes" }],
    ["failed", 1_000, { text: "Not sent", retry: "yes" }],
    ["failed", 25 * HOUR, { text: "Not sent", retry: "late" }],
    [null, 1_000, null],
    [null, HOUR, { text: "Not sent", retry: "yes" }],
  ] as const)("%s after %i ms", (value, age, expected) => {
    expect(status(value, age)).toEqual(expected);
  });
});

it("knows when the provider dropped the files, and who answers", () => {
  expect(filesExpired(email(), NOW)).toBe(false);
  expect(filesExpired(email({ createdAt: ago(31 * 24 * HOUR) }), NOW)).toBe(true);
  expect(answeringLine("ai", false, null)).toBe("Nobody is answering this email yet.");
  expect(answeringLine("held", true, "Dana")).toBe("You are answering this email.");
  expect(answeringLine("held", false, "Dana")).toBe("Dana is answering this email.");
});
