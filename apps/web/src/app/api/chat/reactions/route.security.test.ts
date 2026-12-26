import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { builtinRoleDefaults, capabilitiesForLadderRole, type Role } from "@agent-hub/core";

/**
 * A Member reacts to an Assistant's answer through a service-role Db, so the
 * route has to apply the per-Assistant access rule itself (ADR-0028). Being
 * in the Organization used to be the whole check: a Member denied on an
 * Assistant, or limited to other Assistants, could read who reacted to its
 * Conversations and add their own reaction by message id.
 */

const mocks = vi.hoisted(() => ({
  session: vi.fn(), conversation: vi.fn(), message: vi.fn(), assistant: vi.fn(),
  grant: vi.fn(), list: vi.fn(), set: vi.fn(),
}));
vi.mock("@/lib/auth", () => ({ getSession: mocks.session }));
vi.mock("@/lib/widget-db", () => ({
  getWidgetDb: () => ({
    getConversationForMessage: mocks.conversation,
    getMessage: mocks.message,
    getAssistant: mocks.assistant,
    getMemberAssistantGrant: mocks.grant,
    listMessageReactions: mocks.list,
    setMessageReaction: mocks.set,
  }),
  resolveWidgetContext: vi.fn(),
  widgetSubject: vi.fn(),
  subjectOwnsConversation: vi.fn(),
}));

import { GET, POST } from "./route";

const read = () => GET(new NextRequest("http://localhost/api/chat/reactions?messageId=m1"));
const react = () =>
  POST(
    new NextRequest("http://localhost/api/chat/reactions?messageId=m1", {
      method: "POST",
      body: JSON.stringify({ emoji: "👍", selected: true }),
      headers: { "Content-Type": "application/json" },
    })
  );
const member = (role: Role, capabilities: readonly string[] = capabilitiesForLadderRole(role)) => ({
  userId: "u1",
  email: "u1@example.org",
  role,
  capabilities,
  organization: { id: "o1" },
  profile: { firstName: "Ada", lastName: "Lovelace" },
});

beforeEach(() => {
  vi.resetAllMocks();
  mocks.session.mockResolvedValue(member("editor"));
  mocks.conversation.mockResolvedValue({ assistantId: "a1", teammateId: null });
  mocks.message.mockResolvedValue({ role: "assistant" });
  mocks.assistant.mockResolvedValue({ id: "a1", organizationId: "o1" });
  mocks.list.mockResolvedValue([]);
});

describe("a Member's reaction on an Assistant Conversation", () => {
  it("is refused for a Member denied on that Assistant, read and write", async () => {
    mocks.grant.mockResolvedValue({ role: "editor", scope: "all", override: { role: "denied" } });
    expect((await read()).status).toBe(404);
    expect((await react()).status).toBe(404);
    expect(mocks.grant).toHaveBeenCalledWith("o1", "u1", "a1");
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("is refused for a Member limited to other Assistants", async () => {
    mocks.grant.mockResolvedValue({ role: "editor", scope: "selected", override: null });
    expect((await read()).status).toBe(404);
    expect((await react()).status).toBe(404);
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("is allowed for a limited Member with a Role on that Assistant", async () => {
    mocks.grant.mockResolvedValue({ role: "viewer", scope: "selected", override: { role: "viewer" } });
    expect((await read()).status).toBe(200);
    expect((await react()).status).toBe(200);
    expect(mocks.set).toHaveBeenCalledWith(expect.objectContaining({ messageId: "m1", actorId: "member:u1" }), true);
  });

  it("is allowed for a Member who reaches every Assistant", async () => {
    mocks.grant.mockResolvedValue({ role: "viewer", scope: "all", override: null });
    expect((await react()).status).toBe(200);
  });

  it("never limits an Owner, whatever an old row says", async () => {
    mocks.session.mockResolvedValue(member("owner"));
    mocks.grant.mockResolvedValue({ role: "owner", scope: "selected", override: { role: "denied" } });
    expect((await react()).status).toBe(200);
    expect(mocks.grant).not.toHaveBeenCalled();
  });

  it("still refuses another Organization's Assistant before it reads any grant", async () => {
    mocks.assistant.mockResolvedValue({ id: "a1", organizationId: "other" });
    expect((await react()).status).toBe(404);
    expect(mocks.grant).not.toHaveBeenCalled();
  });
});

/**
 * Who reacted, by name, is part of the transcript. A Data Viewer reads no
 * transcripts, so a message id alone must not hand them the reactions on it.
 */
describe("reactions on another person's Conversation need inbox:view", () => {
  const dataViewer = member("viewer", builtinRoleDefaults("data_viewer"));

  beforeEach(() => {
    mocks.session.mockResolvedValue(dataViewer);
    mocks.grant.mockResolvedValue({ role: "viewer", scope: "all", override: null });
    mocks.conversation.mockResolvedValue({ assistantId: "a1", teammateId: null, subjectType: "visitor", subjectId: "v1" });
  });

  it("refuses a Role without it, read and write, with the same 404", async () => {
    expect((await read()).status).toBe(404);
    expect((await react()).status).toBe(404);
    expect(mocks.list).not.toHaveBeenCalled();
    expect(mocks.set).not.toHaveBeenCalled();
  });

  it("refuses another Member's Preview Conversation too", async () => {
    mocks.conversation.mockResolvedValue({ assistantId: "a1", teammateId: null, subjectType: "member", subjectId: "u2" });
    expect((await read()).status).toBe(404);
  });

  it("is not fooled by a Visitor id equal to the Member's id", async () => {
    mocks.conversation.mockResolvedValue({ assistantId: "a1", teammateId: null, subjectType: "visitor", subjectId: "u1" });
    expect((await read()).status).toBe(404);
  });

  it("keeps the Member's own Preview Conversation", async () => {
    mocks.conversation.mockResolvedValue({ assistantId: "a1", teammateId: null, subjectType: "member", subjectId: "u1" });
    expect((await read()).status).toBe(200);
    expect((await react()).status).toBe(200);
  });

  it("follows the Role on that one Assistant, up and down", async () => {
    mocks.grant.mockResolvedValue({ role: "viewer", scope: "all", override: { role: "viewer" } });
    expect((await read()).status).toBe(200);
    mocks.session.mockResolvedValue(member("editor"));
    mocks.grant.mockResolvedValue({ role: "editor", scope: "all", override: { role: "viewer", capabilities: ["assistants:view"] } });
    expect((await read()).status).toBe(404);
  });
});
