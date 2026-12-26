import { describe, expect, it } from "vitest";
import { DEMO_MEMBER, DEMO_ORG, getMockDb } from "@agent-hub/db";
import { FLOW_EVENT_TYPES } from "@agent-hub/core";
import { createAssistantOp } from "./assistants";
import { createFlowOp, flowCatalogOp, updateFlowOp } from "./flows";
import { portableFlowValue } from "./assistant-bundles";
import { createProjectOp } from "./projects-work";
import type { OperationContext } from "./operation";
import { assertEventFlowsPublishable, publishAssistantOp } from "./publish";

/** Flows an internal event starts: what may be saved, and what may go live. */

const ctx = (db = getMockDb()): OperationContext => ({
  organizationId: DEMO_ORG.id,
  userId: DEMO_MEMBER.userId,
  role: "owner",
  db,
});

const input = {
  name: "Tell the team",
  trigger: "internal_event" as const,
  triggerSettings: { internalEvent: { type: "feedback.negative" as const } },
  actions: ["improvement" as const],
};

async function flow() {
  const context = ctx();
  const assistant = await createAssistantOp.run(context, { title: "Event probe" });
  return { context, assistantId: assistant.id, created: await createFlowOp.run(context, { assistantId: assistant.id, input }) };
}

describe("saving an event Flow", () => {
  it("wants an event, no conditions, and only the actions that run without a Visitor", async () => {
    const { context, assistantId } = await flow();
    const save = (over: object) => createFlowOp.run(context, { assistantId, input: { ...input, ...over } });
    await expect(save({ triggerSettings: {} })).rejects.toThrow(/Choose the event/);
    await expect(save({ actions: ["custom_message"], customMessage: "Hi" })).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      save({ conditions: [{ id: "c", kind: "url", operator: "contains", value: "x" }] })
    ).rejects.toThrow(/cannot have conditions/);
  });

  it("refuses a loop that a change of the event alone would close", async () => {
    const { context, created } = await flow();
    await expect(
      updateFlowOp.run(context, { id: created.id, patch: { triggerSettings: { internalEvent: { type: "improvement.created" } } } })
    ).rejects.toThrow(/start itself/);
    expect((await context.db.getFlow(created.id))?.triggerSettings).toEqual(input.triggerSettings);
  });

  it("lists the events with the values each one carries", async () => {
    const { events } = await flowCatalogOp.run(ctx(), {});
    expect(events.map((event) => event.type)).toEqual([...FLOW_EVENT_TYPES]);
    expect(events.find((event) => event.type === "conversation.rated")?.fields).toContain("score");
  });
});

describe("publishing an event Flow", () => {
  it("publishes a good one and names one that would start itself", async () => {
    const { context, assistantId, created } = await flow();
    await publishAssistantOp.run(context, { assistantId });
    const loop = { ...created, triggerSettings: { internalEvent: { type: "improvement.created" as const } } };
    expect(() => assertEventFlowsPublishable([loop])).toThrow(/Flow "Tell the team": This flow would start itself/);
    expect(() => assertEventFlowsPublishable([{ ...loop, enabled: false }])).not.toThrow();
  });

  it("wants an active project that everyone can see for Create task", async () => {
    const { context, assistantId } = await flow();
    const project = await createProjectOp.run(context, { name: "Follow-up", description: "", visibility: "organization" });
    await createFlowOp.run(context, {
      assistantId,
      input: { ...input, name: "Task", actions: ["create_task"], actionSettings: { create_task: { projectId: project.id } } },
    });
    await publishAssistantOp.run(context, { assistantId });
    await context.db.table("projects").update(project.id, { visibility: "private" });
    await expect(publishAssistantOp.run(context, { assistantId })).rejects.toThrow(/everyone in the organization/);
    await context.db.table("projects").update(project.id, { visibility: "organization", archived: true });
    await expect(publishAssistantOp.run(context, { assistantId })).rejects.toThrow(/everyone in the organization/);
  });

  it("does not export the project of a task", () => {
    expect(portableFlowValue({ create_task: { projectId: "p1", title: "x" } }, () => undefined)).toEqual({ create_task: { title: "x" } });
  });
});
