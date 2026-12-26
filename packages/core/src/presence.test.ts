import { describe, expect, it } from "vitest";
import { conversationPresenceSentence, presenceDelay, type PresenceWriting } from "./presence";

const person = (name: string, writing: PresenceWriting | null = null) => ({ userId: name, name, writing });

describe("conversationPresenceSentence", () => {
  it.each([
    [[], null],
    [[person("Ada")], "Ada has this conversation open."],
    [[person("Ada"), person("Bo")], "Ada and Bo have this conversation open."],
    [[person("Ada"), person("Bo"), person("Cy")], "Ada and 2 others have this conversation open."],
    [[person("Ada", "reply")], "Ada is writing a reply."],
    [[person("Ada", "note")], "Ada is writing an internal note."],
  ])("%j", (others, sentence) => expect(conversationPresenceSentence(others)).toBe(sentence));

  it("puts writing before viewing", () => {
    expect(conversationPresenceSentence([person("Ada"), person("Bo", "reply")])).toBe("Bo is writing a reply.");
    expect(conversationPresenceSentence([person("Ada", "note"), person("Bo", "reply"), person("Cy")])).toBe(
      "2 people are writing."
    );
  });
});

it("beats faster in company", () => {
  expect([presenceDelay(0), presenceDelay(1), presenceDelay(5)]).toEqual([20_000, 8_000, 8_000]);
});
