import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PresentMember } from "@agent-hub/core";
import { NOBODY, holdPresence, markWriting, presentOthers, subscribePresence } from "./presence";

const A = { kind: "conversation", id: "a" } as const;
const ADA: PresentMember = { userId: "ada", name: "Ada", writing: null };

let page: EventTarget & { visibilityState: string };
let answer: () => Promise<Response>;
let sent: { body: Record<string, unknown>; init: RequestInit }[];
let stops: (() => void)[];

const read = (reader = () => {}) => {
  const stop = subscribePresence(A, reader);
  stops.push(stop);
  return stop;
};
const bodies = () => sent.map((request) => request.body);
const others = (...people: PresentMember[]) => async () => Response.json({ others: people });
const show = (state: "visible" | "hidden") => {
  page.visibilityState = state;
  page.dispatchEvent(new Event("visibilitychange"));
};
const settle = () => vi.advanceTimersByTimeAsync(0);

beforeEach(() => {
  vi.useFakeTimers();
  page = Object.assign(new EventTarget(), { visibilityState: "visible" });
  vi.stubGlobal("document", page);
  vi.stubGlobal("window", new EventTarget());
  sent = [];
  stops = [];
  answer = others();
  vi.stubGlobal("fetch", (path: string, init: RequestInit) => {
    expect(path).toBe("/api/presence");
    sent.push({ body: JSON.parse(String(init.body)), init });
    return answer();
  });
});
afterEach(async () => {
  for (const stop of stops) stop();
  await settle();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe("beats", () => {
  it("go out once for all readers, slowly while alone and faster in company", async () => {
    read();
    read();
    await settle();
    expect(bodies()).toEqual([{ kind: "conversation", id: "a" }]);
    answer = others(ADA);
    await vi.advanceTimersByTimeAsync(19_999);
    expect(sent).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(1);
    expect(sent).toHaveLength(2);
    expect(presentOthers(A)).toEqual([ADA]);
    await vi.advanceTimersByTimeAsync(8_000);
    expect(sent).toHaveLength(3);
  });

  it("wake their readers only when the answer changed", async () => {
    answer = others(ADA);
    const reader = vi.fn();
    read(reader);
    await vi.advanceTimersByTimeAsync(24_000);
    expect(sent.length).toBeGreaterThan(2);
    expect(reader).toHaveBeenCalledTimes(1);
    answer = others({ ...ADA, writing: "reply" });
    await vi.advanceTimersByTimeAsync(8_000);
    expect(reader).toHaveBeenCalledTimes(2);
  });

  it("show nobody after a failure and go on, but stop after a refusal", async () => {
    answer = others(ADA);
    read();
    await settle();
    answer = async () => {
      throw new TypeError("offline");
    };
    await vi.advanceTimersByTimeAsync(8_000);
    expect(presentOthers(A)).toEqual(NOBODY);
    answer = async () => Response.json({ error: "not_found" }, { status: 404 });
    await vi.advanceTimersByTimeAsync(20_000);
    expect(sent).toHaveLength(3);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(3);
    show("visible");
    await settle();
    expect(sent).toHaveLength(4);
  });
});

describe("writing", () => {
  it("is told at once, then every ten seconds, and never with the text", async () => {
    read();
    await settle();
    markWriting(A, "reply");
    markWriting(A, "reply");
    await settle();
    expect(bodies().slice(1)).toEqual([{ kind: "conversation", id: "a", writing: "reply" }]);
    markWriting(A, "note");
    await settle();
    expect(bodies().at(-1)).toMatchObject({ writing: "note" });
    await vi.advanceTimersByTimeAsync(10_000);
    markWriting(A, "note");
    await settle();
    expect(sent).toHaveLength(4);
    // The beats after it only say that the person is here.
    await vi.advanceTimersByTimeAsync(20_000);
    expect(bodies().at(-1)).toEqual({ kind: "conversation", id: "a" });
  });

  it("does nothing where nobody reads presence", () => {
    markWriting({ kind: "conversation", id: "other" }, "reply");
    holdPresence({ kind: "conversation", id: "other" }, true);
    expect(sent).toHaveLength(0);
  });
});

describe("leaving", () => {
  const LEAVE = { kind: "conversation", id: "a", leave: true };

  it("happens once, with the last reader, and survives the page", async () => {
    const first = read();
    const second = read();
    await settle();
    first();
    await settle();
    expect(sent).toHaveLength(1);
    second();
    await settle();
    expect(sent).toHaveLength(2);
    expect(sent[1]).toMatchObject({ body: LEAVE, init: { keepalive: true } });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(sent).toHaveLength(2);
  });

  it("does not happen when React mounts a reader again at once", async () => {
    read()();
    read();
    await settle();
    expect(bodies()).toEqual([{ kind: "conversation", id: "a" }]);
  });

  it("drops a beat that was still on its way", async () => {
    const land: ((response: Response) => void)[] = [];
    answer = () => new Promise((resolve) => land.push(resolve));
    read();
    await settle();
    show("hidden");
    expect(sent[0]!.init.signal?.aborted).toBe(true);
    land[0]!(Response.json({ others: [ADA] }));
    await settle();
    expect(presentOthers(A)).toEqual(NOBODY);
    land[1]!(Response.json({ others: [] }));
  });

  it("follows a hidden tab, unless it holds unsent text", async () => {
    answer = others(ADA);
    read();
    await settle();
    show("hidden");
    await settle();
    expect(bodies().at(-1)).toEqual(LEAVE);
    expect(presentOthers(A)).toEqual(NOBODY);
    show("visible");
    await settle();
    expect(presentOthers(A)).toEqual([ADA]);

    holdPresence(A, true);
    show("hidden");
    await vi.advanceTimersByTimeAsync(8_000);
    expect(bodies().at(-1)).toEqual({ kind: "conversation", id: "a" });
    // The reply went out while the tab was hidden.
    holdPresence(A, false);
    await settle();
    expect(bodies().at(-1)).toEqual(LEAVE);
  });

  it("follows the page away, and comes back with it", async () => {
    read();
    await settle();
    holdPresence(A, true);
    window.dispatchEvent(new Event("pagehide"));
    await settle();
    expect(bodies().at(-1)).toEqual(LEAVE);
    window.dispatchEvent(Object.assign(new Event("pageshow"), { persisted: true }));
    await settle();
    expect(bodies().at(-1)).toEqual({ kind: "conversation", id: "a" });
  });
});
