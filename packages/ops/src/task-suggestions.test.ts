import { beforeEach, describe, expect, it, vi } from "vitest";
import { builtinRoleDefaults, type Role, type TaskSuggestion } from "@agent-hub/core";
import { DEMO_ORG, getMockDb, resetMockDb } from "@agent-hub/db";
import { authorizeOperation, type OperationContext, type OperationPorts } from "./operation";
import { createProjectOp } from "./projects-work";
import { suggestTasksOp } from "./task-suggestions";
import { archiveTaskOp, createTaskOp } from "./tasks";

const db = getMockDb();
const EDITOR = "u-martina";
const LIMITED = "u-valeria";

const port = vi.fn<NonNullable<OperationPorts["suggestTasks"]>>();
const suggests = (...titles: string[]) =>
  port.mockResolvedValue({
    ok: true,
    suggestions: titles.map((title): TaskSuggestion => ({ title, description: "", dueDate: null })),
  });

const as = (userId: string, role: Role = "editor", over: Partial<OperationContext> = {}): OperationContext => ({
  organizationId: DEMO_ORG.id,
  userId,
  role,
  db,
  ports: { suggestTasks: port },
  ...over,
});

const project = (over: { name?: string; description?: string; visibility?: "private" } = {}) =>
  createProjectOp.run(as(EDITOR), { name: "Website", description: "Write the brief. Choose photos.", ...over });

async function conversation() {
  const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Support" });
  const row = await db.createConversation({
    assistantId: assistant.id,
    subjectType: "visitor",
    subjectId: "v-1",
    title: "Refund",
  });
  await db.appendMessage({ conversationId: row.id, role: "user", content: [{ type: "text", text: "Where is my refund?" }] });
  return { id: row.id, assistantId: assistant.id };
}

beforeEach(() => {
  resetMockDb();
  port.mockReset();
  suggests("Send the refund to the customer");
});

describe("tasks.suggest", () => {
  it("reads the Conversation, hands over the Tasks that came from it, and stores nothing", async () => {
    const source = await conversation();
    const { id: projectId } = await project();
    await createTaskOp.run(as(EDITOR), { projectId, title: "Send the refund to customer", conversationId: source.id });
    await createTaskOp.run(as(EDITOR), { projectId, title: "Unrelated" });
    const before = await db.table("tasks").count({ organizationId: DEMO_ORG.id });
    const [task] = await suggestTasksOp.run(as(EDITOR), { source: "conversation", id: source.id });
    expect(port.mock.calls[0]![0]).toMatchObject({
      source: "conversation",
      conversation: source,
      existing: ["Send the refund to customer"],
      memberId: EDITOR,
    });
    expect(task!.similar).toMatchObject({ key: expect.stringMatching(/-1$/), status: "to_do" });
    expect(await db.table("tasks").count({ organizationId: DEMO_ORG.id })).toBe(before);
  });

  it("is refused to a Viewer, and a Member without that Assistant does not find the Conversation", async () => {
    const source = await conversation();
    const input = { source: "conversation" as const, id: source.id };
    expect((await authorizeOperation(as("u-marianna", "viewer"), suggestTasksOp, input)).allowed).toBe(false);
    await db.setMemberAssistantScope(DEMO_ORG.id, LIMITED, "selected", []);
    await expect(suggestTasksOp.run(as(LIMITED), input)).rejects.toMatchObject({ code: "not_found" });
    // Reading a Conversation is not enough: suggesting from it is triage.
    const reader = as(EDITOR, "editor", {
      capabilities: builtinRoleDefaults("editor").filter((capability) => capability !== "inbox:triage"),
    });
    await expect(suggestTasksOp.run(reader, input)).rejects.toMatchObject({ code: "not_found" });
    expect(port).not.toHaveBeenCalled();
  });

  it("reads a Project the caller can change, and only one with a description", async () => {
    const open = await project();
    await createTaskOp.run(as(EDITOR), { projectId: open.id, title: "Choose photos" });
    await suggestTasksOp.run(as(EDITOR), { source: "project", id: open.id });
    expect(port.mock.calls[0]![0]).toMatchObject({
      text: "Website\n\nWrite the brief. Choose photos.",
      conversation: null,
      existing: ["Choose photos"],
    });
    const hidden = await project({ name: "Secret", visibility: "private" });
    await expect(suggestTasksOp.run(as(LIMITED), { source: "project", id: hidden.id })).rejects.toMatchObject({ code: "not_found" });
    const empty = await project({ name: "Empty", description: "" });
    await expect(suggestTasksOp.run(as(EDITOR), { source: "project", id: empty.id })).rejects.toMatchObject({ code: "invalid_input" });
    await db.table("projects").update(open.id, { archived: true });
    await expect(suggestTasksOp.run(as(EDITOR), { source: "project", id: open.id })).rejects.toThrow(/archived/);
  });

  it("reads an Improvement with its Suggested Fix, for a Member who may view Improvements", async () => {
    const improvement = await db.createImprovement(DEMO_ORG.id, { title: "Refund times", description: "Visitors ask twice." });
    const { id: projectId } = await project();
    await createTaskOp.run(as(EDITOR), { projectId, title: "Write the refund page", improvementId: improvement.id });
    const fix = await db.createImprovementProposal({
      improvementId: improvement.id,
      organizationId: DEMO_ORG.id,
      payload: {
        draftQuestion: "How long does a refund take?",
        draftAnswer: "Five days.",
        rationale: "The policy page has no time.",
        sources: [],
        model: "m",
        targetAssistantId: "a",
        targetCollectionId: null,
      },
    });
    const input = { source: "improvement" as const, id: improvement.id };
    await suggestTasksOp.run(as(EDITOR), input);
    expect(port.mock.calls[0]![0]).toMatchObject({
      text: "Refund times\n\nVisitors ask twice.\n\nSuggested fix:\nHow long does a refund take?\nFive days.\n\nThe policy page has no time.",
      improvementId: improvement.id,
      existing: ["Write the refund page"],
    });
    await db.updateImprovementProposal(fix.id, { status: "dismissed" });
    await suggestTasksOp.run(as(EDITOR), input);
    expect(port.mock.calls[1]![0].text).toBe("Refund times\n\nVisitors ask twice.");

    const noView = as(EDITOR, "editor", {
      capabilities: builtinRoleDefaults("editor").filter((capability) => capability !== "improvements:view"),
    });
    await expect(suggestTasksOp.run(noView, input)).rejects.toMatchObject({ code: "not_found" });
    await expect(suggestTasksOp.run(as(EDITOR), { ...input, id: "missing" })).rejects.toMatchObject({ code: "not_found" });
    expect(port).toHaveBeenCalledTimes(2);
  });

  it("never names a Task the caller cannot read, nor an archived one", async () => {
    const hidden = await project({ name: "Secret", visibility: "private" });
    await createTaskOp.run(as(EDITOR), { projectId: hidden.id, title: "Send the refund to the customer" });
    const input = { source: "text" as const, text: "Refund them" };
    expect((await suggestTasksOp.run(as(LIMITED), input))[0]!.similar).toBeNull();
    expect((await suggestTasksOp.run(as(EDITOR), input))[0]!.similar).not.toBeNull();
    const open = await project({ name: "Open" });
    const old = await createTaskOp.run(as(EDITOR), { projectId: open.id, title: "Send the refund to the customer" });
    await archiveTaskOp.run(as(EDITOR), { id: old.id, archived: true });
    expect((await suggestTasksOp.run(as(LIMITED), input))[0]!.similar).toBeNull();
  });

  it("says why nothing was suggested", async () => {
    const run = () => suggestTasksOp.run(as(EDITOR), { source: "text", text: "Notes" });
    port.mockResolvedValue({ ok: false, reason: "budget" });
    await expect(run()).rejects.toThrow("The daily AI budget is reached. Try again tomorrow.");
    port.mockResolvedValue({ ok: false, reason: "failed" });
    await expect(run()).rejects.toMatchObject({ code: "conflict", message: "Could not suggest tasks. Try again." });
    await expect(suggestTasksOp.run(as(EDITOR, "editor", { ports: {} }), { source: "text", text: "Notes" })).rejects.toThrow(/not available/);
    expect(suggestTasksOp.input.safeParse({ source: "text", text: "x".repeat(20_001) }).success).toBe(false);
    expect(suggestTasksOp.input.safeParse({ source: "text", text: "  " }).success).toBe(false);
  });
});
