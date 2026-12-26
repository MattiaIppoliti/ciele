import { describe, expect, it } from "vitest";
import { completionCandidates, textCompletion } from "./text-completion";

const complete = (value: string, suggestions: string[], extra = {}) =>
  textCompletion({ value, suggestions, start: value.length, end: value.length, ...extra });

describe("textCompletion", () => {
  it("accepts a suggestion for an empty field or a matching prefix", () => {
    expect(complete("", ["Hello there"])).toBe("Hello there");
    expect(complete("hel", ["Other", "Hello there"])).toBe("Hello there");
  });
  it("does not replace unrelated text, a selection, or text edited in the middle", () => {
    expect(complete("bye", ["Hello there"])).toBeNull();
    expect(complete("Hello", ["Hello there"], { start: 2, end: 2 })).toBeNull();
    expect(complete("Hello", ["Hello there"], { start: 0, end: 5 })).toBeNull();
  });
  it("leaves Tab alone without a remaining valid completion", () => {
    expect(complete("", [])).toBeNull();
    expect(complete("Hello", ["Hello"])).toBeNull();
    expect(complete("Hi", ["Hi there"], { maxLength: 4 })).toBeNull();
  });
});

describe("completionCandidates", () => {
  const field = (value: string, extra = {}) =>
    completionCandidates({ value, options: [], placeholder: "Ask Ciele AI…", ...extra });
  const tab = (value: string, extra = {}) => complete(value, [...field(value, extra)]);

  it("never offers the placeholder to an empty field", () => {
    expect(field("")).toEqual([]);
    expect(tab("")).toBeNull();
  });
  it("offers the placeholder once its prefix is typed", () => {
    expect(tab("Ask")).toBe("Ask Ciele AI…");
    expect(tab("ask c")).toBe("Ask Ciele AI…");
    expect(tab("Tell")).toBeNull();
  });
  it("keeps an explicit suggestion and a datalist, empty field included", () => {
    expect(tab("", { explicit: "Admissions" })).toBe("Admissions");
    expect(tab("", { options: ["Hello world"] })).toBe("Hello world");
    expect(tab("Hel", { options: ["Other", "Hello world"] })).toBe("Hello world");
  });
  it("ranks an explicit suggestion over a datalist, and a datalist over the placeholder", () => {
    expect(field("A", { explicit: "Admissions", options: ["Alumni"] })).toEqual(["Admissions"]);
    expect(field("A", { options: ["Alumni"] })).toEqual(["Alumni"]);
    expect(field("A", { options: [], placeholder: "" })).toEqual([]);
  });
});
