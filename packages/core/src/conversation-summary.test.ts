import { describe, expect, it } from "vitest";
import {
  canSummarizeConversation,
  isSummaryOutOfDate,
  summarizableMessages,
} from "./conversation-summary";
import type { ConversationSummary, StoredMessage } from "./types";

function message(id: string, role: StoredMessage["role"], text = "hello"): StoredMessage {
  return {
    id,
    conversationId: "c",
    role,
    content: [{ type: "text", text }],
    flowId: null,
    flowName: null,
    feedback: 0,
    trace: null,
    createdAt: "2026-12-01T10:00:00.000Z",
  };
}
const thread = (count: number) =>
  Array.from({ length: count }, (_, i) => message(`m${i}`, i % 2 ? "assistant" : "user"));
const summary: ConversationSummary = {
  wants: "w",
  answered: "a",
  open: "",
  throughMessageId: "m5",
  generatedAt: "2026-12-01T10:00:00.000Z",
  modelId: "x",
};

describe("canSummarizeConversation", () => {
  it("needs 6 messages with text", () => {
    expect(canSummarizeConversation(thread(5))).toBe(false);
    expect(canSummarizeConversation(thread(6))).toBe(true);
    expect(canSummarizeConversation([...thread(5), message("s", "system"), message("b", "user", "  ")])).toBe(false);
  });
  it("or 2,000 characters", () => {
    expect(canSummarizeConversation([message("a", "user", "x".repeat(1_999))])).toBe(false);
    expect(canSummarizeConversation([message("a", "user", "x".repeat(2_000))])).toBe(true);
  });
  it("never without a Visitor message", () => {
    expect(canSummarizeConversation(Array.from({ length: 8 }, (_, i) => message(`n${i}`, "assistant")))).toBe(false);
  });
});

describe("isSummaryOutOfDate", () => {
  it("is current through its last message, whatever system lines follow", () => {
    expect(isSummaryOutOfDate(summary, thread(6))).toBe(false);
    expect(isSummaryOutOfDate(summary, [...thread(6), message("s", "system")])).toBe(false);
  });
  it.each(["user", "assistant", "operator"] as const)("goes out of date on a new %s message", (role) => {
    expect(isSummaryOutOfDate(summary, [...thread(6), message("new", role)])).toBe(true);
  });
  it("is unmoved by older messages deleted by retention", () => {
    expect(isSummaryOutOfDate(summary, thread(6).slice(3))).toBe(false);
  });
});

it("keeps only what was said", () => {
  expect(summarizableMessages([message("s", "system"), message("u", "user"), message("b", "user", " ")]).map((m) => m.id)).toEqual(["u"]);
});
