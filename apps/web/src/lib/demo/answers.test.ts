import { flowActionSteps, isSummaryOutOfDate, canSummarizeConversation, type Flow, type FlowInput } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { SAMPLE_NOTE, demoDraft, demoSuggestions, demoSummary } from "./answers";
import { demoFlowTest } from "./flow-test";

const ORG = { organizationId: "demo-org" };

/** The scripted answers against the sample rows they speak about. */
describe("the demo's answers outside a chat", () => {
  let db: Db;
  beforeAll(async () => {
    vi.stubEnv("NEXT_PUBLIC_CIELE_DEMO", "1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.resetModules();
    db = (await import("./db")).getDemoDb();
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("drafts a reply wherever the visitor holds the chat", async () => {
    const page = await db.getInboxPage(ORG.organizationId, { limit: 100 });
    const held = page.conversations.filter((row) => row.operator?.state === "held");
    expect(held.map((row) => row.operator?.memberId)).toEqual(["demo-user"]);
    for (const { id } of held) {
      const result = demoDraft(id);
      if (!result.ok) throw new Error(`no draft for ${id}`);
      expect(result.draft.text).toContain(SAMPLE_NOTE);
      const concepts = await db.listConcepts("col-help");
      for (const source of result.draft.sources) expect(concepts.map((row) => row.id)).toContain(source.conceptId);
    }
    expect(demoDraft("conv-week-2")).toEqual({ ok: false, reason: "no_question" });
  });

  it("summarizes a chat up to its last message, and leaves the stored summary current", async () => {
    const conversation = (await db.getConversation("conv-week-1"))!;
    const messages = await db.listMessages(conversation.id);
    expect(canSummarizeConversation(messages)).toBe(true);
    const summary = demoSummary(conversation, messages, new Date())!;
    expect(isSummaryOutOfDate(summary, messages)).toBe(false);
    expect(summary.answered).toContain(SAMPLE_NOTE);
    expect(demoSummary(conversation, [], new Date())).toBeNull();

    const stored = (await db.getConversation("conv-week-4"))!;
    expect(isSummaryOutOfDate(stored.metadata.summary!, await db.listMessages(stored.id))).toBe(false);
  });

  it("suggests tasks for every project and long chat, and names the ones that exist", async () => {
    const [tasks, projects] = await Promise.all([db.table("tasks").list(ORG), db.table("projects").list(ORG)]);
    const suggest = (source: { source: string; id?: string; text?: string }) => demoSuggestions(source, { tasks, projects }, new Date("2026-06-01T10:00:00Z"));
    for (const project of projects) expect(suggest({ source: "project", id: project.id })?.length, project.name).toBeGreaterThan(1);
    const refund = suggest({ source: "conversation", id: "conv-week-4" })!;
    expect(refund[1]).toMatchObject({ title: "Write the refund macro", similar: { id: "tsk-8", key: "OPS-2", status: "in_progress" } });
    expect(refund[0]).toMatchObject({ dueDate: "2026-06-02", similar: null });
    expect(suggest({ source: "text", text: "- Call the carrier.\n2) Write to Mei\n\nok" })?.map((task) => task.title)).toEqual(["Call the carrier", "Write to Mei"]);
    expect(suggest({ source: "conversation", id: "unknown" })).toBeNull();
  });

  describe("the Flow Test", () => {
    const run = async (id: string, sample: Parameters<typeof demoFlowTest>[0]["sample"], route = true) => {
      const flow = (await db.getFlow(id)) as Flow;
      return { flow, result: demoFlowTest({ flow: flow as FlowInput, isDefault: flow.isDefault, sample, route, businessHours: await db.table("businessHours").list(ORG) }) };
    };

    it("takes the Branch path of the sample's time", async () => {
      const types = async (now: string) =>
        (await run("flow-support-delivery-status", { message: "Where is my scanner order? The delivery is late", now })).result.steps.map((step) => step.type);
      expect(await types("2026-06-01T10:00:00Z")).toEqual(["search_knowledge", "show_button", "branch", "show_button"]);
      expect(await types("2026-06-01T23:00:00Z")).toEqual(["search_knowledge", "show_button", "branch", "custom_message"]);
    });

    it("goes through a Wait, and only describes an email", async () => {
      const { result, flow } = await run("flow-support-scanner-setup", { message: "How do I connect a scanner?" });
      expect(result.steps).toHaveLength(flowActionSteps(flow).length);
      expect(result.steps[1]).toMatchObject({ type: "wait", state: "would_run" });
      const alert = await run("flow-support-late-reply-alert", {});
      expect(alert.result).toMatchObject({ routing: { outcome: "matched" }, steps: [{ type: "send_email", state: "would_run" }] });
    });

    it("says when a message is about something else, and runs the steps anyway on request", async () => {
      expect((await run("flow-support-scanner-setup", { message: "xyz" })).result).toMatchObject({ routing: { outcome: "not_matched" }, steps: [] });
      expect((await run("flow-support-scanner-setup", { message: "xyz" }, false)).result.routing).toEqual({ outcome: "direct" });
      expect((await run("flow-support-default-behavior", { message: "xyz" })).result.routing).toEqual({ outcome: "matched" });
    });
  });
});
