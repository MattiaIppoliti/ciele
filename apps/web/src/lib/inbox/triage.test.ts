import { describe, expect, it } from "vitest";
import { NO_TRIAGE } from "@agent-hub/core";
import { bulkTriageMessage, closeRefusal, hasTriageLine } from "./triage";

describe("hasTriageLine", () => {
  it("adds a line only when there is something to say", () => {
    expect([hasTriageLine(undefined), hasTriageLine(NO_TRIAGE)]).toEqual([false, false]);
    for (const change of [{ status: "open" as const }, { priority: "low" as const }, { labelIds: ["l"] }, { assigneeMemberId: "m" }]) {
      expect(hasTriageLine({ ...NO_TRIAGE, ...change })).toBe(true);
    }
  });
});

describe("bulkTriageMessage", () => {
  const row = (reason: "held" | "waiting") => ({ id: reason, reason, holderName: null });

  it("counts what changed, and says why the rest did not", () => {
    const none = { skipped: [], failed: 0, error: null };
    expect(bulkTriageMessage({ ...none, updated: 3 })).toBe("3 conversations updated");
    expect(bulkTriageMessage({ ...none, updated: 1 })).toBe("1 conversation updated");
    expect(bulkTriageMessage({ ...none, updated: 2, skipped: [row("held")] })).toBe("2 updated. 1 is being answered and stays open.");
    expect(bulkTriageMessage({ ...none, updated: 0, skipped: [row("waiting")], failed: 2 })).toBe(
      "0 updated. 1 is waiting for a person and stays open. 2 could not be changed."
    );
  });
});

it("names the colleague who is answering", () => {
  expect(closeRefusal("held", "Dana")).toBe("Dana is answering this conversation. It can be closed after they release it.");
});
