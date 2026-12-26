import { beforeEach, describe, expect, it, vi } from "vitest";
import { defaultGuardrail } from "@agent-hub/core";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";
import { resolveAssistantChatModel } from "./models";
import { draftOperatorReply } from "./operator-draft";
import { maskedModel } from "./testing/masked-model";

/**
 * The Operator Draft under PII masking: the model sees placeholders, and the
 * Member, who already reads the real values in the Inbox, gets them back.
 * Its own file because `operator-draft.test.ts` replaces `generateObject`.
 */

vi.mock("./models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./models")>()),
  resolveAssistantChatModel: vi.fn(),
}));

const store = getMockDb();
const db = Object.assign(Object.create(store) as typeof store, {
  searchChunks: async () => [
    {
      conceptId: "concept-refunds",
      conceptTitle: "Refund policy",
      conceptPath: "refunds.md",
      collectionId: "col-1",
      collectionName: "Policies",
      sourceName: "policy.pdf",
      sourceId: "src-1",
      directAccess: false,
      resourceUrl: null,
      content: "Refund requests go to refunds@example.org.",
      similarity: 0.9,
    },
  ],
});
const seen: string[] = [];

async function run() {
  const assistant = await store.createAssistant(DEMO_ORG.id, { title: "Draft masking" });
  await store.updateAssistant(assistant.id, { guardrails: [defaultGuardrail("pii_masking", "pii")] });
  const conversation = await store.createConversation({
    assistantId: assistant.id,
    subjectType: "visitor",
    subjectId: `v-${crypto.randomUUID()}`,
    title: "t",
  });
  await store.appendMessage({
    conversationId: conversation.id,
    role: "user",
    content: [{ type: "text", text: "I am jane@example.com, how do I get a refund?" }],
  });
  return draftOperatorReply({
    db,
    systemDb: db,
    conversation,
    assistant,
    memberId: "m",
    started: "I will also copy boss@example.net",
    signal: new AbortController().signal,
  });
}

beforeEach(() => {
  vi.restoreAllMocks();
  seen.length = 0;
  vi.mocked(resolveAssistantChatModel).mockReturnValue({
    model: maskedModel(
      seen,
      JSON.stringify({ reply: "Write to [EMAIL_2]. We answer at [EMAIL_1].", usedSources: [1] })
    ),
    provider: "anthropic",
    modelId: "fake",
    credentialKind: "api_key",
    usedFallback: false,
  } as unknown as ReturnType<typeof resolveAssistantChatModel>);
});

describe("draftOperatorReply under PII masking", () => {
  it("sends placeholders and gives the Member the real values", async () => {
    const result = await run();
    const shown = seen.join("\n");
    expect(shown).toContain("I am [EMAIL_1], how do I get a refund?");
    for (const value of ["jane@example.com", "refunds@example.org", "boss@example.net"]) {
      expect(shown).not.toContain(value);
    }
    expect(result).toMatchObject({
      ok: true,
      draft: { text: "Write to refunds@example.org. We answer at jane@example.com." },
    });
  });

  it("makes no call when the guardrail cannot be read", async () => {
    vi.spyOn(console, "error").mockImplementation(() => {});
    vi.spyOn(store, "getAssistant").mockRejectedValue(new Error("db down"));
    expect(await run()).toEqual({ ok: false, reason: "failed" });
    expect(seen).toEqual([]);
  });
});
