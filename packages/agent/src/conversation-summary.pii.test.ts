import { expect, it, vi } from "vitest";
import { defaultGuardrail, type StoredMessage } from "@agent-hub/core";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";
import { summariseConversation } from "./conversation-summary";
import { getClassifierModel } from "./models";
import { maskedModel } from "./testing/masked-model";

/** Its own file because `conversation-summary.test.ts` replaces `generateObject`. */
vi.mock("./models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./models")>()),
  getClassifierModel: vi.fn(),
}));

it("sends placeholders and stores the real values", async () => {
  const db = getMockDb();
  const seen: string[] = [];
  vi.mocked(getClassifierModel).mockReturnValue({
    model: maskedModel(
      seen,
      JSON.stringify({ wants: "A reply at [EMAIL_1].", answered: "", open: "The reply." })
    ),
    provider: "anthropic",
    modelId: "fake",
    credentialKind: "api_key",
  } as unknown as ReturnType<typeof getClassifierModel>);
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Summary masking" });
  await db.updateAssistant(assistant.id, { guardrails: [defaultGuardrail("pii_masking", "pii")] });
  const message: StoredMessage = {
    id: "m-1",
    conversationId: "c-1",
    role: "user",
    content: [{ type: "text", text: "Write to me at jane@example.com" }],
    flowId: null,
    flowName: null,
    feedback: 0,
    trace: null,
    createdAt: "2026-12-01T10:00:00.000Z",
  };
  const result = await summariseConversation({
    db,
    organizationId: DEMO_ORG.id,
    assistantId: assistant.id,
    conversationId: "c-1",
    messages: [message],
    memberId: "m",
  });
  expect(seen.join("\n")).toContain("[EMAIL_1]");
  expect(seen.join("\n")).not.toContain("jane@example.com");
  expect(result).toMatchObject({ ok: true, summary: { wants: "A reply at jane@example.com." } });
});
