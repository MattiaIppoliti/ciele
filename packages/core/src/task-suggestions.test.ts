import { describe, expect, it } from "vitest";
import { closestTitle } from "./improvement-dedup";
import { cleanSuggestions, openPointTask } from "./task-suggestions";

describe("openPointTask", () => {
  it("titles the Task with the first sentence and keeps the whole text", () => {
    expect(openPointTask(" The refund was not sent. Ask v2.1 users too. ")).toEqual({
      title: "The refund was not sent",
      description: "The refund was not sent. Ask v2.1 users too.",
    });
    expect(openPointTask("Which plan applies? The visitor waits.").title).toBe("Which plan applies?");
  });

  it("cuts a long sentence at a word, within 120 characters", () => {
    const { title, description } = openPointTask("refund ".repeat(40));
    expect(title.length).toBeLessThanOrEqual(120);
    expect(title.endsWith("refund")).toBe(true);
    expect(description.length).toBeGreaterThan(200);
    expect(openPointTask("x".repeat(300)).title).toHaveLength(120);
  });

  it("turns a mention token into a plain name", () => {
    expect(openPointTask("Ask @[Ana](member:u-1).").description).toBe("Ask @Ana.");
  });
});

describe("cleanSuggestions", () => {
  const raw = (title: string, over = {}) => ({ title, description: "", dueDate: null, ...over });

  it("drops empty and repeated titles, and keeps the order and at most ten", () => {
    expect(cleanSuggestions([raw(" "), raw("Call  Ana"), raw("call ana"), raw("Write the brief")]).map((s) => s.title)).toEqual([
      "Call Ana",
      "Write the brief",
    ]);
    expect(cleanSuggestions(Array.from({ length: 30 }, (_, i) => raw(`Task ${i}`)))).toHaveLength(10);
  });

  it("keeps only a day that exists", () => {
    const days = ["2026-12-31", "2026-02-30", "next Friday", "2026-13-01", "", null];
    expect(cleanSuggestions(days.map((dueDate, i) => raw(`Task ${i}`, { dueDate }))).map((s) => s.dueDate)).toEqual([
      "2026-12-31", null, null, null, null, null,
    ]);
  });

  it("clips both texts and turns mention tokens into names", () => {
    const [task] = cleanSuggestions([raw("x".repeat(900), { description: `@[Ana](member:u-1) ${"y ".repeat(3000)}` })]);
    expect(task!.title).toHaveLength(500);
    expect(task!.description.length).toBeLessThanOrEqual(2000);
    expect(task!.description.startsWith("@Ana y")).toBe(true);
    expect(cleanSuggestions([raw("Ask @[Ana](member:u-1)")])[0]!.title).toBe("Ask @Ana");
  });
});

describe("closestTitle", () => {
  const tasks = [{ title: "Send the refund to the customer" }, { title: "Fix the broken footer links" }];

  it("finds a restatement and not the opposite", () => {
    expect(closestTitle("Fix broken footer links", tasks)).toBe(tasks[1]);
    expect(closestTitle("Do not fix the broken footer links", tasks)).toBeNull();
    expect(closestTitle("Order new chairs", tasks)).toBeNull();
  });
});
