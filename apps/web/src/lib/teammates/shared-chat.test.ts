import { expect, it } from "vitest";
import { sharedChatRows } from "./shared-chat";

const message = (id: string, content: unknown[], omitted = false) => ({
  id, role: "assistant" as const, createdAt: "2026-01-01T10:00:00Z", content, omitted,
});

it("draws no empty bubble, and says under a reply that a card is missing", () => {
  const text = [{ type: "text", text: "Hi" }];
  const rows = sharedChatRows([message("a", text), message("b", []), message("c", text, true), message("d", [], true)]);
  expect(rows.map((row) => (row.kind === "message" ? row.message.id : row.id))).toEqual(["a", "c", "c-omitted", "d-omitted"]);
  expect(rows[0]).toMatchObject({ message: { trace: null, flowName: null } });
});
