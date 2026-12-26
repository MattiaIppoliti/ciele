import { readFileSync } from "node:fs";
import { describe, expect, it, vi } from "vitest";
import { createConversationLane, placeNotification } from "./widget-lane";

/** A server that opens a Conversation for every request that names none. */
function server() {
  const opened: string[] = [];
  const calls: Array<{ what: string; named: string | null }> = [];
  return {
    opened,
    calls,
    async answer(what: string, named: string | null) {
      calls.push({ what, named });
      await Promise.resolve();
      if (named) return { conversationId: named, what };
      const conversationId = `c${opened.length + 1}`;
      opened.push(conversationId);
      return { conversationId, what };
    },
  };
}
const flush = () => new Promise((resolve) => setTimeout(resolve, 0));
function gate<T = void>() {
  let open!: (value: T) => void;
  const promise = new Promise<T>((resolve) => (open = resolve));
  return { promise, open };
}

describe("the resume window", () => {
  it("sends a message into the Conversation that is reopened", async () => {
    const lane = createConversationLane();
    const api = server();
    const sent = lane.request(async (id) => api.answer("message", id));
    await flush();
    expect(api.calls).toEqual([]);
    lane.enter("remembered");
    await sent;
    expect(api.calls).toEqual([{ what: "message", named: "remembered" }]);
    expect(api.opened).toEqual([]);
  });

  it("opens one Conversation for a message and every queued trigger", async () => {
    const lane = createConversationLane();
    const api = server();
    const shown: string[] = [];
    const show = (delivered: { conversationId: string; what: string }) => void shown.push(delivered.what);
    const triggers = [
      lane.trigger((id) => api.answer("page_load", id), show),
      lane.trigger((id) => api.answer("chat_open", id), show),
    ];
    const sent = lane.request(async (id) => {
      lane.enter((await api.answer("message", id)).conversationId);
    });
    lane.settle();
    await Promise.all([sent, ...triggers]);
    expect(api.opened).toEqual(["c1"]);
    expect(lane.current()).toBe("c1");
    // The Visitor's message does not wait behind the queue.
    expect(api.calls).toEqual([
      { what: "message", named: null },
      { what: "page_load", named: "c1" },
      { what: "chat_open", named: "c1" },
    ]);
    expect(shown).toEqual(["page_load", "chat_open"]);
  });

  it("runs queued triggers one after another when nobody wrote", async () => {
    const lane = createConversationLane();
    const api = server();
    const triggers = ["page_load", "chat_open", "time_on_page"].map((what) =>
      lane.trigger((id) => api.answer(what, id), () => {})
    );
    lane.settle();
    await Promise.all(triggers);
    expect(api.opened).toEqual(["c1"]);
    expect(api.calls.map((call) => call.named)).toEqual([null, "c1", "c1"]);
  });

  it("knows a resume that comes too late", () => {
    const lane = createConversationLane();
    const stillHere = lane.here();
    expect(stillHere()).toBe(true);
    // New chat, before the stored transcript arrived.
    lane.leave();
    expect(lane.settled()).toBe(true);
    expect(stillHere()).toBe(false);
  });
});

describe("a trigger", () => {
  it("holds back the message written while it is asked, which then joins it", async () => {
    const lane = createConversationLane();
    lane.settle();
    const api = server();
    const slow = gate();
    const trigger = lane.trigger(async (id) => {
      await slow.promise;
      return api.answer("chat_open", id);
    }, () => {});
    await flush();
    const sent = lane.request((id) => api.answer("message", id));
    await flush();
    expect(api.calls).toEqual([]);
    slow.open();
    await Promise.all([trigger, sent]);
    expect(api.opened).toEqual(["c1"]);
    expect(api.calls.at(-1)).toEqual({ what: "message", named: "c1" });
  });

  it("never replaces the Conversation the Visitor is in", async () => {
    const lane = createConversationLane();
    lane.enter("theirs");
    const show = vi.fn();
    // The server could not match the Conversation and opened another.
    await lane.trigger(async () => ({ conversationId: "another" }), show);
    expect(lane.current()).toBe("theirs");
    expect(show).toHaveBeenCalledTimes(1);
  });

  it("says nothing in a Conversation the Visitor moved to meanwhile", async () => {
    for (const move of [
      (lane: ReturnType<typeof createConversationLane>) => lane.leave(),
      (lane: ReturnType<typeof createConversationLane>) => lane.enter("picked"),
    ]) {
      const lane = createConversationLane();
      lane.settle();
      const slow = gate();
      const show = vi.fn();
      const trigger = lane.trigger(async () => {
        await slow.promise;
        return { conversationId: "c1" };
      }, show);
      await flush();
      move(lane);
      const after = lane.current();
      slow.open();
      await trigger;
      expect(show).not.toHaveBeenCalled();
      expect(lane.current()).toBe(after);
    }
  });

  it("does not stop the ones behind it by failing or saying nothing", async () => {
    const lane = createConversationLane();
    lane.settle();
    const show = vi.fn();
    await lane.trigger(async () => {
      throw new TypeError("Failed to fetch");
    }, show);
    await lane.trigger(async () => null, show);
    expect(show).not.toHaveBeenCalled();
    await lane.trigger(async () => ({ conversationId: "c1" }), show);
    expect(show).toHaveBeenCalledTimes(1);
    expect(lane.current()).toBe("c1");
  });
});

describe("a message that waits", () => {
  it("can be stopped", async () => {
    const lane = createConversationLane();
    const controller = new AbortController();
    const run = vi.fn(async () => "aborted");
    const sent = lane.request(run, controller.signal);
    await flush();
    expect(run).not.toHaveBeenCalled();
    controller.abort();
    // `run` hands the aborted signal to fetch, which sends nothing.
    await expect(sent).resolves.toBe("aborted");
  });

  it("lets triggers through again when it fails", async () => {
    const lane = createConversationLane();
    lane.settle();
    await expect(lane.request(async () => Promise.reject(new Error("offline")))).rejects.toThrow("offline");
    const show = vi.fn();
    await lane.trigger(async () => ({ conversationId: "c1" }), show);
    expect(show).toHaveBeenCalled();
  });
});

describe("placeNotification", () => {
  const user = { role: "user", text: "Where is the library?" };
  const bot = { role: "bot", text: "" };
  const nudge = { role: "bot", text: "Open day is on Friday." };

  it("goes last", () => {
    expect(placeNotification([user, bot], nudge, false)).toEqual([user, bot, nudge]);
    expect(placeNotification([], nudge, true)).toEqual([nudge]);
  });

  it("goes before the message that waited for it, so the answer keeps its bubble", () => {
    expect(placeNotification([user, bot, user, bot], nudge, true)).toEqual([user, bot, nudge, user, bot]);
  });
});

describe("the Widget", () => {
  const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

  it("sends whatever can open a Conversation through the lane", () => {
    const chat = read("./widget-chat.tsx");
    expect(chat).toContain("lane.request((conversationId) => runTurn<BotMsg>(");
    expect(chat).toContain("void lane.trigger(");
    expect(chat).toContain("inConversation={(run) => lane.request(run)}");
    expect(read("./widget-escalation.tsx")).toContain("await inConversation(async (conversationId) =>");
  });
});
