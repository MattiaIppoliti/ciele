import { expect, it, vi } from "vitest";
import { defaultGuardrail, type StoredMessage } from "@agent-hub/core";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";
import { suggestTasks } from "./task-suggestions";
import { getClassifierModel } from "./models";
import { maskedModel } from "./testing/masked-model";

/** Its own file because `task-suggestions.test.ts` replaces `generateObject`. */
vi.mock("./models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./models")>()),
  getClassifierModel: vi.fn(),
}));

it("sends placeholders and answers neutral wording, never the real value", async () => {
  const db = getMockDb();
  const seen: string[] = [];
  vi.mocked(getClassifierModel).mockReturnValue({
    model: maskedModel(
      seen,
      JSON.stringify({ tasks: [{ title: "Write to [EMAIL_1]", description: "The visitor uses [EMAIL_1].", dueDate: null }] })
    ),
    provider: "anthropic",
    modelId: "fake",
    credentialKind: "api_key",
  } as unknown as ReturnType<typeof getClassifierModel>);
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Suggestion masking" });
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
  const result = await suggestTasks({
    db,
    organizationId: DEMO_ORG.id,
    memberId: "m",
    source: "conversation",
    text: "",
    messages: [message],
    conversation: { id: "c-1", assistantId: assistant.id },
    // A Task somebody wrote by hand can hold the value too.
    existing: ["Write to jane@example.com"],
  });
  expect(seen.join("\n")).toContain("[EMAIL_1]");
  expect(seen.join("\n")).not.toContain("jane@example.com");
  expect(result).toMatchObject({ ok: true });
  expect(JSON.stringify(result)).not.toMatch(/jane@example\.com|EMAIL_1/);
});

it("masks an Improvement under the Assistant that masks, though the first one flagged does not", async () => {
  const db = getMockDb();
  const seen: string[] = [];
  vi.mocked(getClassifierModel).mockReturnValue({
    model: maskedModel(seen, JSON.stringify({ tasks: [{ title: "Write to [EMAIL_1]", description: "", dueDate: null }] })),
    provider: "anthropic",
    modelId: "fake",
    credentialKind: "api_key",
  } as unknown as ReturnType<typeof getClassifierModel>);
  const improvement = await db.createImprovement(DEMO_ORG.id, { title: "Reply to jane@example.com" });
  for (const masks of [false, true]) {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: `Masks ${masks}` });
    if (masks) await db.updateAssistant(assistant.id, { guardrails: [defaultGuardrail("pii_masking", "pii")] });
    const conversation = await db.createConversation({
      assistantId: assistant.id,
      subjectType: "visitor",
      subjectId: `v-${masks}`,
      title: "Refund",
    });
    const answer = await db.appendMessage({
      conversationId: conversation.id,
      role: "assistant",
      content: [{ type: "text", text: "We do not know." }],
    });
    await db.linkImprovementMessage(improvement.id, answer.id);
  }
  const result = await suggestTasks({
    db,
    organizationId: DEMO_ORG.id,
    memberId: "m",
    source: "improvement",
    text: improvement.title,
    messages: [],
    conversation: null,
    improvementId: improvement.id,
    existing: [],
  });
  expect(result).toMatchObject({ ok: true });
  expect(seen).toHaveLength(1);
  expect(seen[0]).not.toContain("jane@example.com");
  expect(JSON.stringify(result)).not.toMatch(/jane@example\.com|EMAIL_1/);
});
