import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { isAriaTrue, requiredDescriptionId, triggerDescribedBy } from "./select-aria";

describe("a required Select trigger", () => {
  it("reads aria-required the way React spells it", () => {
    expect(isAriaTrue(true)).toBe(true);
    expect(isAriaTrue("true")).toBe(true);
    expect(isAriaTrue(false)).toBe(false);
    expect(isAriaTrue("false")).toBe(false);
    expect(isAriaTrue(undefined)).toBe(false);
  });

  it("is described as required, after what the caller described it by", () => {
    expect(triggerDescribedBy("field", undefined, true)).toBe("field-required");
    expect(triggerDescribedBy("field", "field-error", true)).toBe("field-error field-required");
    expect(triggerDescribedBy("field", " hint  error ", true)).toBe("hint error field-required");
    expect(requiredDescriptionId("field")).toBe("field-required");
  });

  it("keeps the caller's description, and sets nothing when there is none", () => {
    expect(triggerDescribedBy("field", "field-error", false)).toBe("field-error");
    expect(triggerDescribedBy("field", undefined, false)).toBeUndefined();
    expect(triggerDescribedBy("field", "  ", false)).toBeUndefined();
  });

  it("never puts aria-required on the button", () => {
    const source = readFileSync(new URL("./select.tsx", import.meta.url), "utf8");
    const trigger = source.slice(source.indexOf("export function SelectTrigger("), source.indexOf("export interface SelectValueProps"));
    // Taken out of the props before they are spread on the button.
    expect(trigger).toMatch(/"aria-required": ariaRequired,[\s\S]*\.\.\.props\n\}: SelectTriggerProps/);
    expect(trigger).not.toMatch(/aria-required=/);
    expect(trigger).toContain("aria-describedby={triggerDescribedBy(actualId, ariaDescribedBy, required)}");
    expect(trigger).toContain("id={requiredDescriptionId(actualId)} hidden");
  });
});
