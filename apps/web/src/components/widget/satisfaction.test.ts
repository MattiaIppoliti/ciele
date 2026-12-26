import { afterEach, describe, expect, it, vi } from "vitest";
import { markAsked, readAsked, shouldAskForRating } from "./satisfaction";

const ended = {
  reason: "close" as const,
  enabled: true,
  gated: false,
  conversationId: "c1",
  pending: false,
  chatShown: true,
  withPerson: false,
  wroteThisSession: true,
  hasReply: true,
  draft: "",
  asked: false,
};

describe("shouldAskForRating", () => {
  it("asks when an answered chat is closed or goes quiet", () => {
    expect(shouldAskForRating(ended)).toBe(true);
    expect(shouldAskForRating({ ...ended, reason: "idle" })).toBe(true);
  });

  it.each([
    ["the setting is off", { enabled: false }],
    ["sign-in is still needed", { gated: true }],
    ["there is no Conversation", { conversationId: null }],
    ["an answer is running", { pending: true }],
    ["another view is open", { chatShown: false }],
    ["a person answers or is awaited", { withPerson: true }],
    ["the Visitor only read an old chat", { wroteThisSession: false }],
    ["nothing was answered", { hasReply: false }],
    ["it was asked before", { asked: true }],
  ])("stays quiet when %s", (_, change) => {
    expect(shouldAskForRating({ ...ended, ...change })).toBe(false);
    expect(shouldAskForRating({ ...ended, reason: "idle", ...change })).toBe(false);
  });

  it("does not interrupt someone who is typing, but asks if they close", () => {
    expect(shouldAskForRating({ ...ended, reason: "idle", draft: "And also" })).toBe(false);
    expect(shouldAskForRating({ ...ended, draft: "And also" })).toBe(true);
  });

  it("asks when a person leaves, even if the Visitor wrote before this visit", () => {
    const left = { ...ended, reason: "operator" as const, wroteThisSession: false };
    expect(shouldAskForRating(left)).toBe(true);
    expect(shouldAskForRating({ ...left, asked: true })).toBe(false);
  });
});

describe("the asked list", () => {
  afterEach(() => vi.unstubAllGlobals());

  function stubStorage(initial?: string) {
    let value = initial ?? null;
    vi.stubGlobal("localStorage", {
      getItem: () => value,
      setItem: (_: string, next: string) => {
        value = next;
      },
    });
  }

  it("keeps the newest 50, each once", () => {
    stubStorage();
    for (let i = 0; i < 60; i++) markAsked(`c${i}`);
    markAsked("c59");
    expect(readAsked()).toHaveLength(50);
    expect(readAsked()[0]).toBe("c59");
    expect(readAsked()).not.toContain("c9");
  });

  it("reads damaged or blocked storage as empty", () => {
    stubStorage("{oops");
    expect(readAsked()).toEqual([]);
    vi.stubGlobal("localStorage", {
      getItem: () => {
        throw new Error("blocked");
      },
    });
    expect(readAsked()).toEqual([]);
    expect(() => markAsked("c1")).not.toThrow();
  });
});
