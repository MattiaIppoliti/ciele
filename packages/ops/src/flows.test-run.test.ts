import { describe, expect, it, vi } from "vitest";
import type { FlowTestResult, Role } from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb } from "@agent-hub/db";
import { createAssistantOp } from "./assistants";
import { createFlowOp, getFlowOp, testFlowOp } from "./flows";
import { authorizeOperation, type OperationContext, type OperationPorts } from "./operation";
import { platformOperationPolicy } from "./platform-actions";

const RESULT = { routing: { outcome: "matched" }, conditions: [], steps: [], reply: [], response: null, keywordRouting: false } as FlowTestResult;

async function setup() {
  const db = getMockDb();
  const flowTest = vi.fn<NonNullable<OperationPorts["flowTest"]>>(async () => RESULT);
  const ctx: OperationContext = {
    organizationId: DEMO_ORG.id, userId: DEMO_MEMBER.userId, role: "editor" as Role, db, ports: { flowTest },
  };
  const assistant = await createAssistantOp.run(ctx, { title: "Tested" });
  const flow = await createFlowOp.run(ctx, {
    assistantId: assistant.id,
    input: {
      name: "Orders",
      actions: ["custom_message", "api_request", "human_review"],
      customMessage: "Hi",
      actionSettings: { api_request: { method: "POST", url: "https://api.example.com", auth: { type: "bearer", token: "stored-token" } } },
    },
  });
  // What the builder holds: the credential is redacted.
  const { name, actions, actionSettings, customMessage } = await getFlowOp.run(ctx, { id: flow.id });
  const input = {
    assistantId: assistant.id, flowId: flow.id as string | null, flow: { name, actions, actionSettings, customMessage },
    sample: { message: "hi" }, route: true, execute: [] as string[],
  };
  return { ctx, flowTest, input };
}

describe("flows.test", () => {
  it("puts the stored credential back and stores nothing", async () => {
    const { ctx, flowTest, input } = await setup();
    expect(JSON.stringify(input.flow)).not.toContain("stored-token");
    await expect(testFlowOp.run(ctx, { ...input, flow: { ...input.flow, name: "Unsaved name" }, execute: ["1"] })).resolves.toEqual(RESULT);
    const call = flowTest.mock.calls[0][0];
    expect(call).toMatchObject({ route: true, execute: ["1"], flow: { id: input.flowId, name: "Unsaved name" } });
    expect(call.flow.actionSettings?.api_request?.auth).toMatchObject({ token: "stored-token" });
    expect((await getFlowOp.run(ctx, { id: input.flowId! })).name).toBe("Orders");
  });

  it("takes a Flow that was never saved", async () => {
    const { ctx, flowTest, input } = await setup();
    await testFlowOp.run(ctx, { ...input, flowId: null });
    expect(flowTest.mock.calls[0][0].flow.id).toBeNull();
  });

  it.each(["0", "2", "9", "x", "1.0"])("refuses to turn on step %s, which has no effect to run", async (path) => {
    const { ctx, flowTest, input } = await setup();
    await expect(testFlowOp.run(ctx, { ...input, execute: [path] })).rejects.toMatchObject({ code: "invalid_input" });
    expect(flowTest).not.toHaveBeenCalled();
  });

  it("refuses another Organization's Assistant and another Assistant's Flow", async () => {
    const { ctx, flowTest, input } = await setup();
    await expect(testFlowOp.run({ ...ctx, organizationId: "other-org" }, input)).rejects.toMatchObject({ code: "not_found" });
    const other = await createAssistantOp.run(ctx, { title: "Other" });
    await expect(testFlowOp.run(ctx, { ...input, assistantId: other.id })).rejects.toMatchObject({ code: "not_found" });
    expect(flowTest).not.toHaveBeenCalled();
  });

  it("needs flows:edit on the Assistant, and is never offered to an agent", async () => {
    const { ctx, input } = await setup();
    expect((await authorizeOperation(ctx, testFlowOp, input)).allowed).toBe(true);
    expect((await authorizeOperation({ ...ctx, role: "viewer" }, testFlowOp, input)).allowed).toBe(false);
    expect(testFlowOp.capability).toBe("flows:edit");
    expect(testFlowOp.effect).toBe("consequential");
    expect(await testFlowOp.assistant?.({} as OperationContext, input)).toBe(input.assistantId);
    expect(platformOperationPolicy("flows.test")).toBe("excluded");
  });
});
