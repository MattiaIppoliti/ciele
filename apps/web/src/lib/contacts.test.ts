import { describe, expect, it } from "vitest";
import { confirmsContact, contactInitials, contactName, erasureLeavesText, erasureText, languageName, legalHoldText } from "./contacts";

const ticket = (provider: "servicenow" | "salesforce") => ({
  provider, number: "1", url: "https://desk.example.com/1", conversationId: "c", createdAt: "2026-01-01T00:00:00.000Z",
});
const none = { conversations: 1, held: 0, memories: 0, notes: 1, tickets: [], improvements: [] };

describe("Contact wording", () => {
  it("names a person by name, then email, then what is known", () => {
    expect(contactName({ name: "Ada Rossi", email: "ada@example.com" })).toBe("Ada Rossi");
    expect(contactName({ name: null, email: "ada@example.com" })).toBe("ada@example.com");
    expect(contactName({ name: null, email: null })).toBe("Signed-in user");
    expect([contactInitials("Ada Rossi"), contactInitials("ada@example.com"), contactInitials("")]).toEqual(["AR", "AE", "?"]);
  });

  it("counts what an erase deletes and what it leaves", () => {
    const preview = {
      conversations: 12, held: 0, memories: 4, notes: 2,
      tickets: [ticket("servicenow"), ticket("servicenow")], improvements: [{ id: "i", seq: 3 }],
    };
    expect(erasureText("Ada Rossi", preview)).toBe(
      "This deletes Ada Rossi, 12 conversations, 4 remembered facts and 2 notes. This cannot be undone."
    );
    expect(erasureLeavesText(preview)).toBe(
      "Not deleted: 2 tickets in ServiceNow, 1 improvement that quotes this person, emails already sent and files already exported."
    );
    expect(erasureText("Ada", none)).toBe("This deletes Ada, 1 conversation, 0 remembered facts and 1 note. This cannot be undone.");
    expect(erasureLeavesText(none)).toBe("Not deleted: emails already sent and files already exported.");
  });

  it("says how many conversations are held", () => {
    expect([legalHoldText(0), legalHoldText(1), legalHoldText(2)]).toEqual([
      null,
      "1 conversation is under legal hold. Release it first.",
      "2 conversations are under legal hold. Release them first.",
    ]);
  });

  it("accepts the name or the email, and nothing empty", () => {
    const ada = { name: "Ada Rossi", email: "ada@example.com" };
    expect([" ada rossi ", "ADA@example.com", "Ada", ""].map((typed) => confirmsContact(typed, ada))).toEqual([true, true, false, false]);
    const unnamed = { name: null, email: null };
    expect(["", "Signed-in user"].map((typed) => confirmsContact(typed, unnamed))).toEqual([false, true]);
  });

  it("writes a language out, and keeps a tag it cannot read", () => {
    expect(languageName("it")).toBe("Italian");
    expect(languageName("not a tag")).toBe("not a tag");
  });
});
