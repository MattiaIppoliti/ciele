import { describe, expect, it } from "vitest";
import { OPERATOR_REPLY_MAX_CHARS } from "@agent-hub/core";
import { draftErrorCopy, startedText, undoDraft } from "./operator-draft";

describe("startedText", () => {
  it("sends what the Member wrote, and an edited draft", () => {
    expect(startedText("Dear Sam,", null)).toBe("Dear Sam,");
    expect(startedText("Draft, edited", "Draft")).toBe("Draft, edited");
  });
  it("sends nothing for an empty box or an untouched draft", () => {
    expect(startedText("  \n", null)).toBeUndefined();
    expect(startedText("Draft", "Draft")).toBeUndefined();
  });
  it("stays inside what the route accepts", () => {
    expect(startedText("a".repeat(OPERATOR_REPLY_MAX_CHARS + 5), null)).toHaveLength(OPERATOR_REPLY_MAX_CHARS);
  });
});

describe("undoDraft", () => {
  it("restores the exact earlier text", () => {
    expect(undoDraft("Draft", "Draft", " Dear Sam, ")).toEqual({ ok: true, text: " Dear Sam, " });
  });
  it("keeps a draft the Member changed, and does not refill a box already sent", () => {
    expect(undoDraft("Draft!", "Draft", "x")).toEqual({ ok: false, error: "You changed the draft, so it was kept." });
    expect(undoDraft("", "Draft", "x")).toMatchObject({ ok: false, error: expect.stringContaining("no longer") });
  });
});

describe("draftErrorCopy", () => {
  it("names what the Member can do", () => {
    expect(draftErrorCopy("no_question")).toContain("no Visitor message");
    expect(draftErrorCopy("no_model")).toContain("No AI model");
    expect(draftErrorCopy("budget")).toContain("budget");
    expect(draftErrorCopy("busy")).toContain("busy");
    expect(draftErrorCopy(409)).toContain("Take the conversation over");
    for (const other of ["failed", 403, 500, 504] as const) {
      expect(draftErrorCopy(other)).toBe("Could not write a draft. Try again.");
    }
  });
});
