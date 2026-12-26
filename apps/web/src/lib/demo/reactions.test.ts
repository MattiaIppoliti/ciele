import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createReactionSession } from "@/lib/reaction-session";
import { demoReactionRequest } from "./reactions";

const ENDPOINT = "/api/chat/reactions?messageId=demo-1";

describe("demoReactionRequest", () => {
  beforeEach(() => {
    const store = new Map<string, string>();
    vi.stubGlobal("window", {
      sessionStorage: {
        getItem: (key: string) => store.get(key) ?? null,
        setItem: (key: string, value: string) => void store.set(key, value),
        removeItem: (key: string) => void store.delete(key),
      },
    });
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps one reaction in the tab, replaces it and removes it, with no error", async () => {
    const session = createReactionSession(ENDPOINT, demoReactionRequest);
    const emojis = () => session.getSnapshot().reactions.map((row) => row.emoji);
    await session.load();
    expect(await session.toggle("👍")).toBe(true);
    expect(await session.toggle("🙌")).toBe(true);
    expect(emojis()).toEqual(["🙌"]);
    expect(session.getSnapshot().error).toBeNull();

    // A reload reads it back.
    const reopened = createReactionSession(ENDPOINT, demoReactionRequest);
    await reopened.load();
    expect(reopened.getSnapshot().reactions.map((row) => row.emoji)).toEqual(["🙌"]);

    await session.toggle("🙌");
    expect(emojis()).toEqual([]);
  });
});
