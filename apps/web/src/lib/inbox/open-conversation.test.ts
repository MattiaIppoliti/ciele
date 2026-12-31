import { describe, expect, it, vi } from "vitest";
import type { ConversationOperator, ImprovementMessageLink, ReviewRequest, StoredMessage } from "@agent-hub/core";
import { createOpenConversation, type ConversationRead } from "./open-conversation";

const message = (id: string, more: Partial<StoredMessage> = {}) => ({ id, role: "assistant", content: [], ...more }) as unknown as StoredMessage;
const link = (id: string) => ({ improvementId: id }) as unknown as ImprovementMessageLink;
const read = (...ids: string[]): ConversationRead => ({
  messages: ids.map((id) => message(id)),
  reactions: [],
  improvementLinks: [link(`link-${ids[0]}`)],
  answerVerdicts: [],
  reviews: [],
  summary: null,
});

/** A read that answers when the test says so. */
function later<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => ((resolve = yes), (reject = no)));
  return { promise, resolve, reject };
}

function setup(initialId: string | null = null) {
  const ports = {
    read: vi.fn(async (id: string) => read(id)),
    readLinks: vi.fn(async (): Promise<ImprovementMessageLink[]> => []),
    readReviews: vi.fn(async (): Promise<ReviewRequest[]> => []),
    saveFeedback: vi.fn(async (): Promise<unknown> => undefined),
  };
  return { ports, open: createOpenConversation(initialId, ports) };
}
const ids = (open: ReturnType<typeof setup>["open"]) => open.getState().messages?.map((m) => m.id);

describe("opening", () => {
  it("empties the pane, then shows what was read", async () => {
    const { open } = setup("a");
    const seen = vi.fn();
    open.subscribe(seen);
    const opened = open.open("a");
    expect(open.getState()).toMatchObject({ id: "a", messages: null, failed: false });
    expect(await opened).toMatchObject({ messages: [{ id: "a" }] });
    expect(ids(open)).toEqual(["a"]);
    expect(seen).toHaveBeenCalledTimes(2);
  });

  it("drops the answer, and the failure, of a Conversation left meanwhile", async () => {
    const { open, ports } = setup();
    const slow = later<ConversationRead>();
    const failing = later<ConversationRead>();
    ports.read.mockReturnValueOnce(slow.promise).mockReturnValueOnce(failing.promise);
    const first = open.open("a");
    const second = open.open("b");
    await open.open("c");
    slow.resolve(read("a"));
    failing.reject(new Error("no"));
    expect(await first).toBeNull();
    expect(await second).toBeNull();
    expect(open.getState()).toMatchObject({ id: "c", failed: false });
    expect(ids(open)).toEqual(["c"]);
  });

  it("says when it failed, and shows nothing once closed", async () => {
    const { open, ports } = setup();
    ports.read.mockRejectedValueOnce(new Error("no"));
    expect(await open.open("a")).toBeNull();
    expect(open.getState()).toMatchObject({ id: "a", failed: true });
    const slow = later<ConversationRead>();
    ports.read.mockReturnValueOnce(slow.promise);
    const opened = open.open("a");
    open.close();
    slow.resolve(read("a"));
    await opened;
    expect(open.getState()).toMatchObject({ id: null, messages: null });
  });
});

describe("refreshing the Improvement links", () => {
  it("never shows one Conversation's links on another", async () => {
    const { open, ports } = setup();
    await open.open("a");
    const slow = later<ImprovementMessageLink[]>();
    ports.readLinks.mockReturnValueOnce(slow.promise);
    const refreshed = open.refreshLinks();
    await open.open("b");
    slow.resolve([link("of-a")]);
    expect(await refreshed).toBe(true);
    expect(open.getState().links).toEqual([link("link-b")]);
  });

  it("applies both reads or neither", async () => {
    const { open, ports } = setup();
    await open.open("a");
    ports.readLinks.mockResolvedValueOnce([link("new")]);
    ports.readReviews.mockRejectedValueOnce(new Error("no"));
    expect(await open.refreshLinks()).toBe(false);
    expect(open.getState().links).toEqual([link("link-a")]);
    ports.readLinks.mockResolvedValueOnce([link("new")]);
    expect(await open.refreshLinks()).toBe(true);
    expect(open.getState().links).toEqual([link("new")]);
  });
});

describe("what arrives for it later", () => {
  it("takes new messages once, and none meant for another Conversation", async () => {
    const { open } = setup();
    await open.open("b");
    open.receive("b", [message("b"), message("m2")]);
    open.receive("a", [message("reply-to-a")]);
    expect(ids(open)).toEqual(["b", "m2"]);
  });

  it("keeps the operator of the Conversation on screen", async () => {
    const { open } = setup();
    await open.open("b");
    const operator = { state: "held" } as ConversationOperator;
    open.setOperator("a", operator);
    expect(open.getState().operator).toBeNull();
    open.setOperator("b", operator);
    expect(open.getState().operator).toBe(operator);
  });

  it("puts a feedback back when it could not be saved", async () => {
    const { open, ports } = setup();
    await open.open("a");
    const saving = later<unknown>();
    ports.saveFeedback.mockReturnValueOnce(saving.promise);
    const saved = open.setFeedback("a", "helpful" as never);
    expect(open.getState().messages![0]).toMatchObject({ feedbackReaction: "helpful" });
    saving.reject(new Error("no"));
    expect(await saved).toBe(false);
    expect(open.getState().messages![0]!.feedbackReaction).toBeUndefined();
  });
});
