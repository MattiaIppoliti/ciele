import { describe, expect, it } from "vitest";
import type { ChatReplyPart } from "@agent-hub/agent/client";
import {
  latestHelpDeskId,
  composerClosed,
  repliesClosed,
  visibleReplyParts,
} from "./visible-reply-parts";

describe("visibleReplyParts", () => {
  it("omits inline help-desk actions while preserving the rest of the response", () => {
    const parts: ChatReplyPart[] = [
      { type: "text", action: "search_knowledge", text: "The answer." },
      {
        type: "help_desk",
        action: "suggest_help_desk",
        label: "Contact support",
        helpDeskId: "desk-1",
      },
      {
        type: "sources",
        action: "search_knowledge",
        sources: [
          {
            conceptTitle: "Getting started",
            collectionName: "Ciele Docs",
            sourceName: "Getting started",
            url: "https://example.com/getting-started",
          },
        ],
      },
      {
        type: "help_desk",
        action: "show_button",
        label: "Contact admissions",
        helpDeskId: "desk-admissions",
      },
    ];

    expect(visibleReplyParts(parts, true)).toEqual([parts[0], parts[2], parts[3]]);
  });

  it("keeps the automatic support action when the persistent button is hidden", () => {
    const supportPart: ChatReplyPart = {
      type: "help_desk",
      action: "suggest_help_desk",
      label: "Contact support",
    };

    expect(visibleReplyParts([supportPart], false)).toEqual([supportPart]);
  });

  it("keeps the latest AI-recommended desk available to the persistent support button", () => {
    const earlier: ChatReplyPart[] = [
      {
        type: "help_desk",
        action: "suggest_help_desk",
        label: "Contact support",
        helpDeskId: "desk-general",
      },
    ];
    const latest: ChatReplyPart[] = [
      { type: "text", action: "search_knowledge", text: "Admissions can help." },
      {
        type: "help_desk",
        action: "suggest_help_desk",
        label: "Contact admissions",
        helpDeskId: "desk-admissions",
      },
      {
        type: "help_desk",
        action: "show_button",
        label: "Open a configured desk",
        helpDeskId: "desk-configured-button",
      },
    ];

    expect(latestHelpDeskId([earlier, latest])).toBe("desk-admissions");
  });
});

describe("repliesClosed", () => {
  const oneWay: ChatReplyPart[] = [
    {
      type: "notification",
      action: "notification",
      content: "Campus is closed on Friday.",
      allowReplies: false,
    },
  ];
  const openNudge: ChatReplyPart[] = [
    { type: "notification", action: "notification", content: "Need a hand?" },
  ];
  const answer: ChatReplyPart[] = [
    { type: "text", action: "search_knowledge", text: "Here you go." },
  ];

  it("closes the composer for a one-way notification", () => {
    expect(repliesClosed([oneWay])).toBe(true);
  });

  it("leaves it open for a notification that invites a reply", () => {
    expect(repliesClosed([openNudge])).toBe(false);
  });

  it("only the newest reply decides", () => {
    // An announcement earlier in the conversation must not lock a live chat.
    expect(repliesClosed([oneWay, answer])).toBe(false);
    expect(repliesClosed([answer, oneWay])).toBe(true);
  });

  it("is open for an ordinary conversation and for no replies at all", () => {
    expect(repliesClosed([answer])).toBe(false);
    expect(repliesClosed([])).toBe(false);
    expect(repliesClosed([[]])).toBe(false);
  });

  it("stays open when the same reply also carries a repliable notification", () => {
    expect(repliesClosed([[...oneWay, ...openNudge]])).toBe(false);
  });

  it("closes the composer only while the Visitor has not written", () => {
    expect(composerClosed({ visitorWrote: false, replies: [oneWay], live: null })).toBe(true);
    // Mid-conversation, a page_load or chat_open announcement arrives.
    expect(composerClosed({ visitorWrote: true, replies: [answer, oneWay], live: null })).toBe(false);
    expect(composerClosed({ visitorWrote: false, replies: [openNudge], live: null })).toBe(false);
  });

  it("opens the composer for a Visitor who asked for a person", () => {
    const closed = (state: "ai" | "waiting" | "held", waitTimedOut = false) =>
      composerClosed({ visitorWrote: false, replies: [oneWay], live: { state, waitTimedOut } });
    expect(closed("waiting")).toBe(false);
    expect(closed("held")).toBe(false);
    // Nobody came: they are told that they can go on with the Assistant.
    expect(closed("ai", true)).toBe(false);
    expect(closed("ai")).toBe(true);
  });
});
