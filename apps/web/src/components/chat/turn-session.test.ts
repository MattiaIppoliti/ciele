import { describe, expect, it, vi } from "vitest";
import { EMPTY_TURN_TRACE, type TurnView } from "@agent-hub/agent/client";
import { patchLastBot, runTurn, settleBot, TURN_INTERRUPTED } from "./turn-session";

type Bot = TurnView & { role: "bot"; id: string | null; feedback: number };
type Msg = { role: "user"; text: string } | { role: "notice"; text: string } | Bot;

const emptyBot = (): Bot => ({
  role: "bot",
  id: null,
  ...EMPTY_TURN_TRACE,
  parts: [],
  streamingText: null,
  feedback: 0,
});

function ndjsonResponse(events: object[], init: ResponseInit = {}): Response {
  const body = events.map((event) => JSON.stringify(event) + "\n").join("");
  return new Response(body, { status: 200, ...init });
}

/** A message list the surface would hold, and the `update` it hands `runTurn`. */
function surface(initial: Msg[]) {
  let messages = initial;
  return {
    get messages() {
      return messages;
    },
    update: (fn: (bot: Bot) => Bot) => {
      messages = patchLastBot(messages, fn);
    },
  };
}

describe("patchLastBot", () => {
  it("patches the newest bot message even when a later row is not a bot", () => {
    const bot = emptyBot();
    const next = patchLastBot([{ role: "user", text: "hi" }, bot, { role: "notice", text: "capped" }], (b) => ({
      ...b,
      id: "m1",
    }));
    expect(next[1]).toMatchObject({ role: "bot", id: "m1" });
    expect(next[2]).toEqual({ role: "notice", text: "capped" });
  });

  it("leaves a list with no bot message unchanged", () => {
    const list: Msg[] = [{ role: "user", text: "hi" }];
    expect(patchLastBot(list, (b) => b)).toBe(list);
  });

  it("never mutates the list it was given", () => {
    const list: Msg[] = [emptyBot()];
    patchLastBot(list, (b) => ({ ...b, id: "m1" }));
    expect((list[0] as Bot).id).toBeNull();
  });
});

describe("settleBot", () => {
  it("returns the same bot when nothing is streaming", () => {
    const bot: Bot = { ...emptyBot(), phase: "done" };
    expect(settleBot(bot)).toBe(bot);
  });

  it("drops a run of whitespace instead of making an empty part of it", () => {
    expect(settleBot({ ...emptyBot(), streamingText: "  \n" })).toMatchObject({
      streamingText: null,
      phase: "done",
      parts: [],
    });
  });
});

describe("runTurn", () => {
  it("streams the reply into the last bot and swaps in the persisted message id", async () => {
    const chat = surface([{ role: "user", text: "hi" }, emptyBot()]);
    const onDone = vi.fn();
    const outcome = await runTurn<Bot>({
      request: () =>
        Promise.resolve(
          ndjsonResponse([
            { type: "turn", conversationId: "c1" },
            { type: "text-delta", delta: "Hello" },
            { type: "text-end" },
            { type: "done", conversationId: "c1", messageId: "m1" },
          ]),
        ),
      update: chat.update,
      onDone,
    });
    expect(outcome).toEqual({ status: "done" });
    expect(chat.messages[1]).toMatchObject({ role: "bot", id: "m1" });
    expect(onDone).toHaveBeenCalledWith({ conversationId: "c1", messageId: "m1" });
  });

  it("sends a fresh turn id with every request", async () => {
    const ids: string[] = [];
    const request = (_signal: AbortSignal | undefined, turnId: string) => {
      ids.push(turnId);
      return Promise.resolve(ndjsonResponse([{ type: "done", conversationId: "c1", messageId: null }]));
    };
    await runTurn<Bot>({ request, update: () => {} });
    await runTurn<Bot>({ request, update: () => {} });
    expect(ids).toHaveLength(2);
    expect(ids[0]).not.toBe(ids[1]);
  });

  it("reports a non-OK response as a failure carrying the surface's message", async () => {
    const outcome = await runTurn<Bot>({
      request: () => Promise.resolve(new Response("nope", { status: 403 })),
      update: () => {},
      failure: (status) => (status === 403 ? "Only editors can do this" : `Chat failed (${status})`),
    });
    expect(outcome.status).toBe("failed");
    expect(outcome.status === "failed" && outcome.error.message).toBe("Only editors can do this");
  });

  it("renders a route 429 as the overload fallback, with the server's wait", async () => {
    const view = surface([{ role: "user", text: "hi" }, emptyBot()]);
    const outcome = await runTurn<Bot>({
      request: () =>
        Promise.resolve(
          Response.json(
            { error: "rate_limited", retryAfterMs: 9_000 },
            { status: 429, headers: { "Retry-After": "9" } }
          )
        ),
      update: view.update,
    });
    expect(outcome).toEqual({ status: "throttled", retryAfterMs: 9_000 });
    const bot = view.messages.at(-1) as Bot;
    expect(bot.parts).toEqual([
      {
        type: "text",
        action: "fallback",
        text: "You're sending messages faster than the assistant can answer. Please wait about 9 seconds and try again.",
      },
    ]);
  });

  it("falls back to Retry-After when a 429 has no JSON body", async () => {
    const outcome = await runTurn<Bot>({
      request: () =>
        Promise.resolve(new Response("slow down", { status: 429, headers: { "Retry-After": "4" } })),
      update: () => {},
    });
    expect(outcome).toEqual({ status: "throttled", retryAfterMs: 4_000 });
  });

  it("uses a default failure message when the surface gives none", async () => {
    const outcome = await runTurn<Bot>({
      request: () => Promise.resolve(new Response(null, { status: 500 })),
      update: () => {},
    });
    expect(outcome.status === "failed" && outcome.error.message).toBe(
      "The reply didn't come through. Try again."
    );
  });

  it("reports an aborted request as aborted, not as a failure", async () => {
    const controller = new AbortController();
    controller.abort();
    const outcome = await runTurn<Bot>({
      signal: controller.signal,
      request: (signal) => fetchThatHonours(signal),
      update: () => {},
    });
    expect(outcome).toEqual({ status: "aborted" });
  });

  it("reports a network error as a failure", async () => {
    const outcome = await runTurn<Bot>({
      request: () => Promise.reject(new TypeError("Failed to fetch")),
      update: () => {},
    });
    expect(outcome.status === "failed" && outcome.error.message).toBe("Failed to fetch");
  });

  it("says why a turn failed: the request, the route, or a stream cut short", async () => {
    const network = await runTurn<Bot>({
      request: () => Promise.reject(new TypeError("Failed to fetch")),
      update: () => {},
    });
    expect(network).toMatchObject({ status: "failed", reason: "network" });

    const refused = await runTurn<Bot>({
      request: () =>
        Promise.resolve(Response.json({ error: "message_too_long", maxLength: 20_000 }, { status: 413 })),
      update: () => {},
    });
    expect(refused).toMatchObject({
      status: "failed",
      reason: "http",
      http: { status: 413, body: { error: "message_too_long", maxLength: 20_000 } },
    });

    const plain = await runTurn<Bot>({
      request: () => Promise.resolve(new Response("Bad request", { status: 400 })),
      update: () => {},
    });
    expect(plain).toMatchObject({ status: "failed", reason: "http", http: { status: 400, body: null } });
  });

  it("reports a stream that closes with neither done nor error as a failure, and ends the bubble", async () => {
    const chat = surface([{ role: "user", text: "hi" }, emptyBot()]);
    const outcome = await runTurn<Bot>({
      request: () =>
        Promise.resolve(
          ndjsonResponse([
            { type: "turn", conversationId: "c1" },
            { type: "text-start", action: "search_knowledge" },
            { type: "text-delta", delta: "The library opens at" },
          ]),
        ),
      update: chat.update,
    });
    expect(outcome).toMatchObject({ status: "failed", reason: "interrupted" });
    expect(outcome.status === "failed" && outcome.error.message).toBe(TURN_INTERRUPTED);
    // Nothing is left streaming, so no caret; what arrived is kept.
    expect(chat.messages[1]).toMatchObject({
      streamingText: null,
      phase: "done",
      parts: [{ type: "text", text: "The library opens at" }],
    });
  });

  it("reports a connection that drops mid-answer as interrupted", async () => {
    const chat = surface([{ role: "user", text: "hi" }, emptyBot()]);
    const encoder = new TextEncoder();
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(`${JSON.stringify({ type: "text-delta", delta: "Half" })}\n`));
      },
      pull(controller) {
        controller.error(new TypeError("network error"));
      },
    });
    const outcome = await runTurn<Bot>({
      request: () => Promise.resolve(new Response(body)),
      update: chat.update,
    });
    expect(outcome).toMatchObject({ status: "failed", reason: "interrupted" });
    expect(chat.messages[1]).toMatchObject({ streamingText: null, phase: "done" });
  });

  it("takes a turn that ended with an error event as ended, not as cut short", async () => {
    const chat = surface([{ role: "user", text: "hi" }, emptyBot()]);
    const outcome = await runTurn<Bot>({
      request: () => Promise.resolve(ndjsonResponse([{ type: "error", message: "boom" }])),
      update: chat.update,
    });
    expect(outcome).toEqual({ status: "done" });
    expect((chat.messages[1] as Bot).parts).toHaveLength(1);
  });

  it("ends the half answer before an error event's sentence is added", async () => {
    const chat = surface([{ role: "user", text: "hi" }, emptyBot()]);
    await runTurn<Bot>({
      request: () =>
        Promise.resolve(
          ndjsonResponse([
            { type: "text-start", action: "search_knowledge" },
            { type: "text-delta", delta: "Half" },
            { type: "error", message: "boom" },
          ]),
        ),
      update: chat.update,
    });
    expect(chat.messages[1]).toMatchObject({
      streamingText: null,
      phase: "done",
      parts: [
        { type: "text", text: "Half" },
        { type: "text", action: "fallback" },
      ],
    });
  });

  it("ends the bubble when the turn is stopped, keeping what had arrived", async () => {
    const chat = surface([{ role: "user", text: "hi" }, emptyBot()]);
    const controller = new AbortController();
    const encoder = new TextEncoder();
    // The body fetch hands back fails with an AbortError once its signal fires.
    const body = new ReadableStream<Uint8Array>({
      start(stream) {
        stream.enqueue(encoder.encode(`${JSON.stringify({ type: "text-delta", delta: "So far" })}\n`));
        controller.signal.addEventListener("abort", () =>
          stream.error(new DOMException("The operation was aborted.", "AbortError"))
        );
      },
    });
    const running = runTurn<Bot>({
      signal: controller.signal,
      request: () => Promise.resolve(new Response(body)),
      update: chat.update,
      onEvent: () => controller.abort(),
    });
    expect(await running).toEqual({ status: "aborted" });
    expect(chat.messages[1]).toMatchObject({
      streamingText: null,
      phase: "done",
      parts: [{ type: "text", text: "So far" }],
    });
  });

  it("repeats a turn under the id it is given, so a retry is the same turn", async () => {
    const ids: string[] = [];
    const request = (_signal: AbortSignal | undefined, turnId: string) => {
      ids.push(turnId);
      return Promise.resolve(ndjsonResponse([{ type: "done", conversationId: "c1", messageId: null }]));
    };
    await runTurn<Bot>({ request, turnId: "turn-1", update: () => {} });
    await runTurn<Bot>({ request, turnId: "turn-1", update: () => {} });
    expect(ids).toEqual(["turn-1", "turn-1"]);
  });

  it("passes every raw event to onEvent and the start to onStart", async () => {
    const seen: string[] = [];
    const onStart = vi.fn();
    await runTurn<Bot>({
      request: () =>
        Promise.resolve(
          ndjsonResponse([
            { type: "turn", conversationId: "c9" },
            { type: "done", conversationId: "c9", messageId: "m9" },
          ]),
        ),
      update: () => {},
      onStart,
      onEvent: (event) => seen.push(event.type),
    });
    expect(onStart).toHaveBeenCalledWith({ conversationId: "c9" });
    expect(seen).toEqual(["turn", "done"]);
  });
});

/** A request that rejects the way fetch does when its signal is aborted. */
function fetchThatHonours(signal: AbortSignal | undefined): Promise<Response> {
  if (signal?.aborted) return Promise.reject(new DOMException("The operation was aborted.", "AbortError"));
  return Promise.resolve(ndjsonResponse([]));
}
