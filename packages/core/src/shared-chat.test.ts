import { describe, expect, it } from "vitest";
import { sharedReplyParts } from "./shared-chat";

const all = () => true;

describe("sharedReplyParts", () => {
  it("keeps the words, the questions and the tables", () => {
    const content = [
      { type: "text", text: "Hello" },
      { type: "clarify", question: "Which?" },
      { type: "component", name: "table", props: {} },
    ];
    expect(sharedReplyParts(content, all)).toEqual({ content, omitted: false });
  });

  it("drops a part or a component it does not know, and says nothing about it", () => {
    const content = [{ type: "brand_new" }, { type: "component", name: "study_exercise" }, { type: "tool_calls" }, null, "x"];
    expect(sharedReplyParts(content, all)).toEqual({ content: [], omitted: false });
  });

  it("says when an approval or a referral was left out", () => {
    for (const type of ["action_approval", "teammate_referral"]) {
      expect(sharedReplyParts([{ type, arguments: { a: 1 } }], all)).toEqual({ content: [], omitted: true });
    }
  });

  it("leaves out the Sources the reader cannot open, and an empty list with them", () => {
    const sources = [{ sourceId: "open" }, { sourceId: "closed" }, { sourceId: null }];
    const canRead = (id: string) => id === "open";
    expect(sharedReplyParts([{ type: "sources", sources }], canRead).content).toEqual([
      { type: "sources", sources: [{ sourceId: "open" }, { sourceId: null }] },
    ]);
    expect(sharedReplyParts([{ type: "sources", sources: [{ sourceId: "closed" }] }], canRead).content).toEqual([]);
  });
});
