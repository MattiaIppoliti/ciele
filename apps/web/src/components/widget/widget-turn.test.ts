import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import type { TurnOutcome } from "@/components/chat/turn-session";
import { MAX_WIDGET_MESSAGE_CHARS } from "@/lib/widget-limits";
import {
  ESCAPE_OVERLAY_SELECTOR,
  cutOffAnswer,
  TURN_CUT_OFF,
  TURN_FAILED,
  escapeAction,
  messageTooLongText,
  noticeLiveRole,
  readWidgetConversation,
  tooLongNotice,
  unansweredTurn,
  viewOpenerSelector,
  waitingNotice,
  withoutTooLongNotice,
} from "./widget-turn";

const failed = (
  reason: "network" | "http" | "interrupted",
  http?: { status: number; body: unknown }
): TurnOutcome => ({ status: "failed", error: new Error("x"), reason, ...(http ? { http } : {}) });

describe("unansweredTurn", () => {
  it("is nothing for an answered turn, a stopped one and a 429", () => {
    expect(unansweredTurn({ status: "done" })).toBeNull();
    expect(unansweredTurn({ status: "aborted" })).toBeNull();
    expect(unansweredTurn({ status: "throttled", retryAfterMs: 5_000 })).toBeNull();
  });

  it("offers the same turn again after a network error or a refused request", () => {
    expect(unansweredTurn(failed("network"))).toEqual({ kind: "retry", text: TURN_FAILED });
    expect(unansweredTurn(failed("http", { status: 500, body: null }))).toEqual({
      kind: "retry",
      text: TURN_FAILED,
    });
  });

  it("says an answer that stopped part-way was not finished", () => {
    expect(unansweredTurn(failed("interrupted"))).toEqual({ kind: "retry", text: TURN_CUT_OFF });
  });

  it("offers a retry without a second sentence when the runtime wrote its own", () => {
    expect(unansweredTurn({ status: "done" }, true)).toEqual({ kind: "retry", text: null });
  });

  it("says a 413 message_too_long is too long, with the route's own limit", () => {
    const outcome = failed("http", {
      status: 413,
      body: { error: "message_too_long", maxLength: 20_000 },
    });
    expect(unansweredTurn(outcome)).toEqual({
      kind: "too_long",
      text: "Could not send your message because it is longer than 20,000 characters. Shorten it, then send it again.",
    });
  });

  it("falls back to the shared limit when a 413 names none", () => {
    const outcome = failed("http", { status: 413, body: { error: "message_too_long" } });
    expect(unansweredTurn(outcome)).toEqual({
      kind: "too_long",
      text: messageTooLongText(MAX_WIDGET_MESSAGE_CHARS),
    });
  });

  it("does not read some other 413 as a message that is too long", () => {
    expect(unansweredTurn(failed("http", { status: 413, body: null }))).toEqual({
      kind: "retry",
      text: TURN_FAILED,
    });
  });
});

describe("the too-long notice", () => {
  it("is not a status region, because the transcript's own region reads the sentence", () => {
    const notice = tooLongNotice(messageTooLongText());
    expect(notice).toEqual({ role: "notice", text: messageTooLongText(), announced: true });
    expect(noticeLiveRole(notice)).toBeUndefined();
  });

  it("leaves every other notice a status region of its own", () => {
    expect(noticeLiveRole({})).toBe("status");
    expect(noticeLiveRole({ announced: false })).toBe("status");
  });
});

describe("readWidgetConversation", () => {
  it("returns the stored messages and who answers", async () => {
    const live = { state: "ai", operatorName: null, waitExpiresAt: null, waitTimedOut: false, helpDeskId: null };
    const loaded = await readWidgetConversation(() =>
      Promise.resolve(Response.json({ messages: [{ id: "m1" }], live }))
    );
    expect(loaded).toEqual({ messages: [{ id: "m1" }], live, serverNow: null });
  });

  it("carries the server's clock when the response names it", async () => {
    const loaded = await readWidgetConversation(() =>
      Promise.resolve(
        Response.json({ messages: [] }, { headers: { Date: "Sat, 26 Dec 2026 08:00:00 GMT" } })
      )
    );
    expect(loaded?.serverNow).toBe(Date.UTC(2026, 11, 26, 8, 0, 0));
    const unreadable = await readWidgetConversation(() =>
      Promise.resolve(Response.json({ messages: [] }, { headers: { Date: "soon" } }))
    );
    expect(unreadable?.serverNow).toBeNull();
  });

  it("is null for a refused request, even one that answers JSON", async () => {
    // A 429 body has no `messages`; read as a transcript it would be empty.
    expect(
      await readWidgetConversation(() =>
        Promise.resolve(Response.json({ error: "rate_limited" }, { status: 429 }))
      )
    ).toBeNull();
    expect(
      await readWidgetConversation(() => Promise.resolve(new Response("Not found", { status: 404 })))
    ).toBeNull();
  });

  it("is null when the request fails or the body is not a transcript", async () => {
    expect(await readWidgetConversation(() => Promise.reject(new TypeError("Failed to fetch")))).toBeNull();
    expect(await readWidgetConversation(() => Promise.resolve(new Response("<html>")))).toBeNull();
    expect(await readWidgetConversation(() => Promise.resolve(Response.json({ conversations: [] })))).toBeNull();
  });
});

describe("escapeAction", () => {
  const idle = {
    key: "Escape",
    composing: false,
    overlayOpen: false,
    supportOpen: false,
    historyOpen: false,
    fullscreen: false,
  };

  it("closes the chat when nothing else is open", () => {
    expect(escapeAction(idle)).toBe("close-chat");
  });

  it("leaves the key to an open menu, dialog or list", () => {
    expect(escapeAction({ ...idle, overlayOpen: true })).toBe("none");
    expect(escapeAction({ ...idle, overlayOpen: true, fullscreen: true })).toBe("none");
  });

  it("closes the history view, then full screen, before the chat", () => {
    expect(escapeAction({ ...idle, historyOpen: true, fullscreen: true })).toBe("close-history");
    expect(escapeAction({ ...idle, fullscreen: true })).toBe("exit-fullscreen");
  });

  it("goes back one step in the support view instead of closing the chat", () => {
    expect(escapeAction({ ...idle, supportOpen: true })).toBe("support-back");
    // Whatever else was left open under it waits its turn.
    expect(escapeAction({ ...idle, supportOpen: true, historyOpen: true, fullscreen: true })).toBe(
      "support-back"
    );
    expect(escapeAction({ ...idle, supportOpen: true, composing: true })).toBe("none");
  });

  it("does not count a closed list that stays mounted as something open", () => {
    // The model picker's listbox is in the page, hidden and inert, when shut.
    for (const part of ESCAPE_OVERLAY_SELECTOR.split(", ")) {
      expect(part).toMatch(/^\[role="\w+"\]:not\(\[aria-hidden="true"\]\):not\(\[inert\]\)$/);
    }
    expect(ESCAPE_OVERLAY_SELECTOR.split(", ")).toHaveLength(4);
  });

  it("ignores other keys and an IME that is composing", () => {
    expect(escapeAction({ ...idle, key: "Enter" })).toBe("none");
    expect(escapeAction({ ...idle, composing: true })).toBe("none");
  });
});

describe("focus between the chat and the views that replace it", () => {
  const source = (path: string) => readFileSync(join(__dirname, path), "utf8");

  it("returns to the control that opened the view", () => {
    expect(viewOpenerSelector("history")).toBe('button[aria-label="View history"]');
    expect(viewOpenerSelector("support")).toBe("[data-contact-support]");
  });

  it("names controls the header and the composer still carry", () => {
    // The selectors are prose about two other files: a renamed label there
    // would leave focus on the page with every other test green.
    expect(source("../chat/chat-header.tsx")).toContain('aria-label="View history"');
    expect(source("widget-chat.tsx")).toContain('data-contact-support=""');
  });

  it("moves into the history view when it opens", () => {
    // The title is focusable from code only, and takes focus on mount.
    const history = source("widget-history.tsx");
    expect(history).toMatch(/<h2\s+ref=\{titleRef\}\s+tabIndex=\{-1\}/);
    expect(history).toMatch(/titleRef\.current\?\.focus\(\)/);
  });
});

describe("a transcript that ends on the Visitor's question", () => {
  const question = {
    role: "user" as const,
    requestId: "3f8a1c52-turn",
    content: [{ type: "text", text: "Where is the library?" }],
  };
  const answer = { role: "assistant" as const, requestId: "3f8a1c52-turn", content: [{ type: "text", text: "Upstairs." }] };
  const ai = { state: "ai" as const };

  it("says the answer was cut off, and asks again as the same turn", () => {
    // The page changed mid-answer: only the question was saved.
    expect(cutOffAnswer({ messages: [answer, question], live: ai })).toEqual({
      text: TURN_CUT_OFF,
      // The stored turn id: the server saves a message once per id.
      retry: { message: "Where is the library?", turnId: "3f8a1c52-turn", faq: false },
    });
    expect(cutOffAnswer({ messages: [question], live: null })?.retry).not.toBeNull();
  });

  it("says nothing about an answered one, or an empty one", () => {
    expect(cutOffAnswer({ messages: [question, answer], live: ai })).toBeNull();
    expect(cutOffAnswer({ messages: [], live: ai })).toBeNull();
  });

  it("leaves the question to the person who holds it or is awaited", () => {
    expect(cutOffAnswer({ messages: [question], live: { state: "held" } })).toBeNull();
    expect(cutOffAnswer({ messages: [question], live: { state: "waiting" } })).toBeNull();
  });

  it("offers no retry without a turn id it may repeat", () => {
    expect(cutOffAnswer({ messages: [{ ...question, requestId: null }], live: ai })).toEqual({ text: TURN_CUT_OFF, retry: null });
    expect(cutOffAnswer({ messages: [{ ...question, requestId: "study_e1_q1" }], live: ai })?.retry).toBeNull();
  });
});

describe("withoutTooLongNotice", () => {
  const user = { role: "user" as const, text: "Hello", sentAt: null };
  const refused = tooLongNotice(messageTooLongText());

  it("takes the refusals out and leaves every other line", () => {
    const rows = [user, refused, waitingNotice(), refused];
    expect(withoutTooLongNotice(rows)).toEqual([user, waitingNotice()]);
  });
});
