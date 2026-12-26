import { beforeEach, describe, expect, it, vi } from "vitest";
import type { Db } from "@agent-hub/db";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";
import { writeMeetingNotes } from "./meeting-notes";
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
const reserve = vi.fn();
const release = vi.fn();
const settle = vi.fn();
const db = Object.assign(Object.create(store) as Db, {
  reserveOrgBudget: reserve,
  releaseOrgBudgetReservation: release,
  settleOrgBudgetReservation: settle,
});
/** Longer than what a Conversation Summary would keep, with the decision in the middle. */
const transcript = `${"Anna: hello. ".repeat(7_000)}WE SHIP ON FRIDAY.${" Bo: goodbye.".repeat(7_000)}`;
const write = () =>
  writeMeetingNotes({ db, organizationId: DEMO_ORG.id, memberId: "member-1", title: "Weekly", metOn: "2026-12-01", transcript });

beforeEach(() => {
  vi.restoreAllMocks();
  vi.resetAllMocks();
  reserve.mockResolvedValue("reservation");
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
    object: { summary: " They met. ", decisions: ["Ship on Friday.", "", "ship on friday."] },
    usage: { inputTokens: 12, outputTokens: 5 },
  });
});

describe("writeMeetingNotes", () => {
  it("sends the whole transcript and records the call under its own stage", async () => {
    expect(await write()).toEqual({ ok: true, summary: "They met.", decisions: ["Ship on Friday."], modelId: "claude-test" });
    const { prompt } = mocks.generateObject.mock.calls[0]![0] as { prompt: string };
    expect(prompt).toContain(transcript);
    expect(JSON.stringify(reserve.mock.calls[0])).toContain("80000");
    expect(settle).toHaveBeenCalledWith("reservation", [
      expect.objectContaining({ stage: "meeting_notes", surface: "preview", assistantId: null, spenders: { memberId: "member-1" } }),
    ]);
  });

  it("calls no model without a provider or past a blocking budget", async () => {
    vi.mocked(getClassifierModel).mockReturnValueOnce(null);
    expect(await write()).toEqual({ ok: false, reason: "no_model" });
    reserve.mockResolvedValue(null);
    expect(await write()).toEqual({ ok: false, reason: "budget" });
    expect(mocks.generateObject).not.toHaveBeenCalled();
  });

  it("releases the reservation when the call fails, and never answers with nothing", async () => {
    mocks.generateObject.mockRejectedValueOnce(new Error("timeout"));
    expect(await write()).toEqual({ ok: false, reason: "failed" });
    expect(release).toHaveBeenCalledOnce();
    mocks.generateObject.mockResolvedValue({ object: { summary: " ", decisions: [] }, usage: {} });
    expect(await write()).toEqual({ ok: false, reason: "failed" });
  });
});

it("suggests Tasks from the whole transcript too", async () => {
  mocks.generateObject.mockResolvedValue({ object: { tasks: [] }, usage: {} });
  await suggestTasks({
    db, organizationId: DEMO_ORG.id, memberId: "member-1", source: "meeting", text: transcript, messages: [], conversation: null, existing: [],
  });
  const { prompt } = mocks.generateObject.mock.calls[0]![0] as { prompt: string };
  expect(prompt).toContain(transcript);
  expect(JSON.stringify(reserve.mock.calls[0])).toContain("80000");
});
