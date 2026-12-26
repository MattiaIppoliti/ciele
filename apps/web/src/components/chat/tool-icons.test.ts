import { describe, expect, it } from "vitest";
import type { TurnStep } from "@agent-hub/agent/client";
import { stepIconName } from "./tool-icons";

const call = (tool?: string): TurnStep => ({ id: "s1", kind: "tool", tool, label: "Working", status: "done" });

describe("stepIconName", () => {
  it.each([
    ["computer.exec", "Computer terminal"],
    ["computer_exec", "Computer terminal"],
    ["computer.browser", "Computer use"],
    ["mcp.search", "MCP tool"],
    ["searchKnowledge", "Knowledge search"],
    ["tasks.create", "Tool call"],
    ["constructor", "Tool call"],
    [undefined, "Tool call"],
  ])("names the %s call", (tool, name) => {
    expect(stepIconName(call(tool))).toBe(name);
  });
});
