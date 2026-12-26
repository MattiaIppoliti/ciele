import { describe, expect, it } from "vitest";
import { defaultGuardrail } from "@agent-hub/core";
import { draftChanged } from "./inline-draft";

describe("draftChanged", () => {
  it("does not count a row that was opened and left as it was", () => {
    const stored = defaultGuardrail("regexp_guardrail", "g1");
    expect(draftChanged(structuredClone(stored), stored)).toBe(false);
    expect(draftChanged({ question: "", mustContain: "" }, { question: "", mustContain: "" })).toBe(false);
  });

  it("counts a typed field, a ticked box and a changed list", () => {
    const stored = defaultGuardrail("restrict_to_topic", "g2");
    expect(draftChanged({ ...stored, name: "Admissions only" }, stored)).toBe(true);
    expect(draftChanged({ topics: ["admissions", "fees"] }, { topics: ["admissions"] })).toBe(true);
    expect(draftChanged({ question: "Opening hours?", mustCiteSources: false }, { question: "", mustCiteSources: false })).toBe(true);
    expect(draftChanged({ question: "", mustCiteSources: true }, { question: "", mustCiteSources: false })).toBe(true);
  });

  it("stops counting once the text is typed back", () => {
    const stored = defaultGuardrail("regexp_guardrail", "g3");
    const typed = { ...stored, name: "Card numbers" };
    expect(draftChanged({ ...typed, name: stored.name }, stored)).toBe(false);
  });
});
