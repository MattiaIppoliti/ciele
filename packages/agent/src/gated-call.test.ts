import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { NoObjectGeneratedError } from "ai";
import type { AiUsageInput, OrgBudget } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { afterEach, describe, expect, it, vi } from "vitest";
import { SpendRefusedError, gatedCall, postponeRefused } from "./gated-call";
import { createVisionReader, IMAGE_BUDGET_MESSAGE } from "./vision";
import { resolveChatModel } from "./models";

vi.mock("./models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./models")>()),
  resolveChatModel: vi.fn(),
}));

const model = {
  model: {} as never,
  provider: "anthropic" as const,
  modelId: "small",
  credentialKind: "platform" as const,
};

function fakeDb(budget: Partial<OrgBudget> | null = null) {
  const rows: AiUsageInput[] = [];
  const db = {
    listProviderConnections: async () => [],
    getOrgBudget: async () => budget,
    getOrgTokensUsedToday: async () => 100,
    getOrgCostUsedToday: async () => 0,
    reserveOrgBudget: async () => null,
    recordAiUsage: async (input: AiUsageInput[]) => void rows.push(...input),
  } as unknown as Db;
  return { db, rows };
}

const spent = { dailyTokenLimit: 100, dailyEuroLimit: null, enforcement: "block" as const };
const input = (db: Db) => ({
  db,
  organizationId: "org-1",
  assistantId: null,
  model: () => model,
  usage: { stage: "enrich" as const, surface: "ingestion" as const },
});

afterEach(() => vi.restoreAllMocks());

describe("gatedCall", () => {
  it("records what the call used", async () => {
    const { db, rows } = fakeDb();
    await gatedCall(input(db), async () => ({ usage: { inputTokens: 7, outputTokens: 3 } }));
    expect(rows).toEqual([
      expect.objectContaining({ stage: "enrich", modelId: "small", inputTokens: 7, outputTokens: 3 }),
    ]);
  });

  it("records an answer that did not fit the schema, and still throws", async () => {
    const { db, rows } = fakeDb();
    const malformed = new NoObjectGeneratedError({
      message: "no",
      response: {} as never,
      usage: { inputTokens: 5, outputTokens: 2 } as never,
      finishReason: "stop",
    });
    await expect(gatedCall(input(db), async () => Promise.reject(malformed))).rejects.toBe(malformed);
    expect(rows).toEqual([expect.objectContaining({ inputTokens: 5, outputTokens: 2 })]);
  });

  it("makes no call once a blocking budget is spent, and queued work waits for tomorrow", async () => {
    const { db } = fakeDb(spent);
    const call = vi.fn();
    const outcome = await gatedCall(input(db), call);
    expect(call).not.toHaveBeenCalled();
    if (!("refused" in outcome)) throw new Error("expected a refusal");
    expect(() => postponeRefused(outcome)).toThrow(SpendRefusedError);
    expect(() => postponeRefused({ refused: "no_model" })).not.toThrow();
  });

  it("goes on past a budget that only notifies", async () => {
    const { db } = fakeDb({ ...spent, enforcement: "notify" });
    const outcome = await gatedCall(input(db), async () => ({ usage: {} }));
    expect(outcome).toHaveProperty("result");
  });
});

describe("createVisionReader", () => {
  it("refuses an image in words a Visitor can read when the budget is spent", async () => {
    vi.mocked(resolveChatModel).mockReturnValue({ ...model, usedFallback: false });
    const reader = createVisionReader({
      db: fakeDb(spent).db,
      organizationId: "org-1",
      assistantId: "a-1",
      connections: [],
      preferred: { provider: "anthropic", modelId: "small" },
      usage: { surface: "widget" },
    });
    await expect(
      reader!({ bytes: new ArrayBuffer(1), mediaType: "image/png", name: "a.png" })
    ).rejects.toThrow(IMAGE_BUDGET_MESSAGE);
  });
});

/** Files that call a model themselves, and what admits and meters them there. */
const OWN_GATE: Record<string, string> = {
  "actions.ts": "a Flow Action, inside the turn's admission",
  "help-desk-recommend.ts": "inside the turn's admission",
  "agentic-search/gather-phase.ts": "inside the turn's admission",
  "agentic-search/write-phase.ts": "inside the turn's admission",
  "context-budget.ts": "compacts a running turn's context, inside its admission",
  "test-openai-compatible.ts": "one token, to test a connection an admin is typing in",
  "operator-draft.ts": "admits itself, because it also waits for a concurrency slot",
};

it("every model call outside a turn goes through the gate", () => {
  const src = __dirname;
  const callers = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((file) => file.endsWith(".ts") && !file.endsWith(".test.ts") && !file.startsWith("testing"))
    .filter((file) => /\b(generateObject|generateText|streamText)\(\{/.test(readFileSync(join(src, file), "utf8")));
  expect(callers.length).toBeGreaterThan(10);
  const ungated = callers.filter(
    (file) => !OWN_GATE[file] && !readFileSync(join(src, file), "utf8").includes("gatedCall(")
  );
  expect(ungated).toEqual([]);
});
