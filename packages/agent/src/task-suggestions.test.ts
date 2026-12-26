import { NoObjectGeneratedError } from "ai";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@agent-hub/db";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";
import { getClassifierModel } from "./models";
import { suggestTasks } from "./task-suggestions";

const mocks = vi.hoisted(() => ({ generateObject: vi.fn() }));
vi.mock("ai", async (importOriginal) => ({
  ...(await importOriginal<typeof import("ai")>()),
  generateObject: mocks.generateObject,
}));
vi.mock("./models", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./models")>()),
  getClassifierModel: vi.fn(),
}));

const store = getMockDb();
const release = vi.fn();
const settle = vi.fn();
let reservation: string | null;
const db = Object.assign(Object.create(store) as Db, {
  reserveOrgBudget: async () => reservation,
  releaseOrgBudgetReservation: release,
  settleOrgBudgetReservation: settle,
});
const suggest = (over: Partial<Parameters<typeof suggestTasks>[0]> = {}) =>
  suggestTasks({
    db,
    organizationId: DEMO_ORG.id,
    memberId: "member-1",
    source: "text",
    text: "Call Ana. Write the brief by 12 March.",
    messages: [],
    conversation: null,
    existing: ["Call Ana back"],
    ...over,
  });

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  reservation = "reservation";
  release.mockResolvedValue(undefined);
  settle.mockResolvedValue(true);
  vi.spyOn(console, "error").mockImplementation(() => {});
  vi.spyOn(store, "getOrgBudget").mockResolvedValue({ dailyTokenLimit: 1_000_000, enforcement: "block" } as never);
  vi.mocked(getClassifierModel).mockReturnValue({
    model: {},
    provider: "anthropic",
    modelId: "claude-test",
    credentialKind: "platform",
  } as never);
  mocks.generateObject.mockResolvedValue({
    object: { tasks: [{ title: " Call Ana back ", description: "Ask @[Ana](member:u-1).", dueDate: "soon" }] },
    usage: { inputTokens: 12, outputTokens: 5 },
  });
});

describe("suggestTasks", () => {
  it("returns clean suggestions and records who asked", async () => {
    expect(await suggest()).toEqual({
      ok: true,
      suggestions: [{ title: "Call Ana back", description: "Ask @Ana.", dueDate: null }],
    });
    const { prompt } = mocks.generateObject.mock.calls[0]![0] as { prompt: string };
    expect(prompt).toContain("Write the brief by 12 March.");
    expect(prompt).toContain('Existing tasks:\n"""Call Ana back"""');
    expect(settle).toHaveBeenCalledWith("reservation", [
      expect.objectContaining({
        stage: "task_suggestion",
        surface: "preview",
        assistantId: null,
        inputTokens: 12,
        spenders: { memberId: "member-1" },
      }),
    ]);
  });

  it("calls no model without a provider, past a blocking budget or with nothing to read", async () => {
    vi.mocked(getClassifierModel).mockReturnValueOnce(null);
    expect(await suggest()).toEqual({ ok: false, reason: "no_model" });
    reservation = null;
    expect(await suggest()).toEqual({ ok: false, reason: "budget" });
    expect(await suggest({ source: "conversation" })).toEqual({ ok: true, suggestions: [] });
    expect(mocks.generateObject).not.toHaveBeenCalled();
  });

  it("releases the reservation when the call fails", async () => {
    mocks.generateObject.mockRejectedValue(new Error("timeout"));
    expect(await suggest()).toEqual({ ok: false, reason: "failed" });
    expect(release).toHaveBeenCalledOnce();
    expect(settle).not.toHaveBeenCalled();
  });

  it("still pays for an answer that did not fit the schema", async () => {
    mocks.generateObject.mockRejectedValue(
      new NoObjectGeneratedError({
        response: {} as never,
        usage: { inputTokens: 9, outputTokens: 2 } as never,
        finishReason: "stop",
      })
    );
    expect(await suggest()).toEqual({ ok: false, reason: "failed" });
    expect(settle).toHaveBeenCalledWith("reservation", [expect.objectContaining({ inputTokens: 9 })]);
  });

  it("stops the model call when the Member closes the dialog", async () => {
    const controller = new AbortController();
    await suggest({ signal: controller.signal });
    const { abortSignal } = mocks.generateObject.mock.calls[0]![0] as { abortSignal: AbortSignal };
    controller.abort();
    expect(abortSignal.aborted).toBe(true);
  });
});
