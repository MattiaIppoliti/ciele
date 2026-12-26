import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";

import { DEMO_PRESETS, teammatePersona, type DemoPersona } from "./presets";
import { DEMO_SCRIPTS, GENERIC_COUNT, SAMPLE_LINE, demoAnswer, genericAnswer, scriptedAnswer, type DemoAnswer } from "./scripts";
import { channelBeats, playBeats, turnBeats } from "./turn";

const personas = Object.keys(DEMO_PRESETS) as DemoPersona[];

const spoken = (answer: DemoAnswer): DemoAnswer[] => (answer.then ? [answer, ...spoken(answer.then)] : [answer]);
const everyAnswer = personas.flatMap((persona) =>
  Object.entries(DEMO_SCRIPTS[persona]).flatMap(([question, answer]) => spoken(answer).map((part) => ({ persona, question, part })))
);

describe("the scripted answers", () => {
  it("answers every preset, and every follow-up an answer offers", () => {
    for (const persona of personas) {
      for (const preset of DEMO_PRESETS[persona]) expect(scriptedAnswer(persona, preset), preset).not.toBeNull();
    }
    for (const { persona, question, part } of everyAnswer) {
      for (const next of part.followUps ?? []) {
        expect(scriptedAnswer(persona, next), `${question} → ${next}`).not.toBeNull();
        expect(next, "a follow-up never repeats its own question").not.toBe(question);
      }
    }
  });

  it("shows its steps before every answer", () => {
    for (const { question, part } of everyAnswer) expect(part.steps.length, question).toBeGreaterThan(0);
  });

  it("matches a preset typed by hand", () => {
    expect(scriptedAnswer("leo", "  summarize CONTRACT. ")).toBe(DEMO_SCRIPTS.leo["Summarize contract"]);
    expect(scriptedAnswer("nora", "Summarize contract")).toBeNull();
  });

  it("labels a generic answer, quotes the question and offers the presets", () => {
    const question = `What about ${"really ".repeat(30)}long questions?`;
    for (let pick = 0; pick < GENERIC_COUNT; pick += 1) {
      const answer = genericAnswer("iris", question, pick);
      expect(answer.text).toContain(SAMPLE_LINE);
      expect(answer.followUps).toEqual([...DEMO_PRESETS.iris]);
      const steps = JSON.stringify(answer.steps);
      expect(steps).toContain("What about really");
      expect(steps).not.toContain("long questions");
    }
    expect(demoAnswer("iris", "Hello there").text).toContain(SAMPLE_LINE);
  });
});

describe("the stream", () => {
  const events = async (beats: Parameters<typeof playBeats>[0]) => {
    const body = await new Response(playBeats(beats, new AbortController().signal, 0)).text();
    return body.trim().split("\n").map((line) => JSON.parse(line) as { type: string } & Record<string, unknown>);
  };

  it("starts with the turn, says the whole answer and ends with done", async () => {
    const answer = DEMO_SCRIPTS.leo["Summarize contract"];
    const all = await events(turnBeats({ answer, conversationId: "demo-1" }));
    expect(all[0]).toEqual({ type: "turn", conversationId: "demo-1" });
    expect(all.at(-1)).toMatchObject({ type: "done", conversationId: "demo-1", outcome: "answered" });
    expect(all.filter((e) => e.type === "text-delta").map((e) => e.delta).join("")).toBe(answer.text);
    expect(all.filter((e) => e.type === "tool-start")).toHaveLength(all.filter((e) => e.type === "tool-end").length);
  });

  it("drafts on a new Flow and proposes from a saved one", async () => {
    const answer = DEMO_SCRIPTS.flows["Add a refund flow"];
    const draft = await events(turnBeats({ answer, conversationId: "c", flowId: null }));
    expect(draft.find((e) => e.tool === "flows_draft" && e.type === "tool-end")).toMatchObject({ ok: true, result: { payload: { applied: "draft" } } });
    const saved = await events(turnBeats({ answer, conversationId: "c", flowId: "f1" }));
    expect(saved.find((e) => e.tool === "flows_propose" && e.type === "tool-end")).toMatchObject({ result: { payload: { proposal: { name: "Refund request" } } } });
  });

  it("lets each colleague speak in a group, then closes the chain", async () => {
    const all = await events(channelBeats({ answer: DEMO_SCRIPTS.channel["Plan the product launch"], organizationId: "o", channelId: "c", postedId: "p" }));
    expect(all.filter((e) => e.type === "channel-speaker").map((e) => e.teammateName)).toEqual(["Iris", "Leo"]);
    expect(all.at(-1)).toEqual({ type: "channel-end", chainId: "p", turns: 2, capped: null });
  });
});

describe("the figures an answer quotes", () => {
  beforeAll(() => {
    vi.stubEnv("NEXT_PUBLIC_CIELE_DEMO", "1");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "");
    vi.resetModules();
  });
  afterAll(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  it("are the ones the demo's pages show, read through a Db that refuses to write", async () => {
    const { getDemoDb } = await import("./db");
    const { DEMO_NOTICE } = await import("./mode");
    const db = getDemoDb();
    const org = "demo-org";

    const since = new Date(Date.now() - 7 * 86_400_000).toISOString();
    const page = await db.getInboxPage(org, { limit: 100 });
    const week = page.conversations.filter((row) => row.updatedAt >= since);
    expect(week).toHaveLength(12);
    expect(week.filter((row) => row.metadata.escalated)).toHaveLength(3);
    expect(DEMO_SCRIPTS.ciele["Summarize this week's conversations"].text).toContain("**12 conversations this week.**");

    const rated = (await Promise.all(week.map((row) => db.listMessages(row.id)))).flat();
    expect([1, -1].map((feedback) => rated.filter((message) => message.feedback === feedback).length)).toEqual([5, 2]);

    const overdue = (await db.table("tasks").list({ organizationId: org })).filter(
      (task) => task.dueDate !== null && task.dueDate < new Date().toISOString().slice(0, 10) && task.status !== "done"
    );
    expect(overdue.map((task) => task.title)).toEqual(["Fix the broken footer links"]);

    // Every source an answer cites opens a Document that exists.
    const concepts = new Set((await Promise.all(["col-help", "col-contracts", "col-handbook"].map((id) => db.listConcepts(id)))).flat().map((concept) => concept.id));
    for (const { question, part } of everyAnswer) {
      for (const source of part.sources ?? []) expect(concepts.has(source.conceptId!), `${question}: ${source.conceptId}`).toBe(true);
    }

    // A Teammate's own conversation starters answer like a preset.
    for (const teammate of await db.table("teammates").list({ organizationId: org })) {
      for (const starter of teammate.starters ?? []) {
        expect(scriptedAnswer(teammatePersona(teammate.id), starter), `${teammate.name}: ${starter}`).not.toBeNull();
      }
    }

    await expect(db.table("tasks").insert({} as never)).rejects.toThrow(DEMO_NOTICE);
    await expect(db.deleteAssistant("Vrp47KxooVPk")).rejects.toThrow(DEMO_NOTICE);
    expect(await db.getAssistant("Vrp47KxooVPk")).toMatchObject({ title: "Acme Support" });
  });
});
