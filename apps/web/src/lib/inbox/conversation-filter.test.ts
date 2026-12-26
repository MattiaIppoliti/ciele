import { describe, expect, it } from "vitest";
import type { InboxConversation } from "@agent-hub/core";
import {
  defaultInboxFilters,
  inboxQueryFromFilters,
  inboxUrlStateFromSearchParams,
  narrowToConversations,
  subjectName,
  type InboxFilterCriteria,
} from "./conversation-filter";

function conversation(over: Partial<InboxConversation> = {}): InboxConversation {
  return {
    id: "c1",
    assistantId: "a1",
    teammateId: null,
    subjectType: "visitor",
    subjectId: "v1",
    collectionId: null,
    title: "Refund policy",
    metadata: {},
    pinned: false,
    createdAt: "2026-08-10T10:00:00.000Z",
    updatedAt: "2026-08-10T10:00:00.000Z",
    assistantTitle: "Support",
    collectionName: null,
    messageCount: 4,
    flowNames: [],
    notificationOnly: false,
    feedback: 0,
    ...over,
  };
}

/** Wide-open criteria: every clause disabled, staff included. */
function openFilters(
  over: Partial<InboxFilterCriteria> = {}
): InboxFilterCriteria {
  return {
    ...defaultInboxFilters(),
    search: "",
    from: "",
    to: "",
    staff: "include",
    ...over,
  };
}

describe("subjectName", () => {
  it("prefers name, then email local part, then SSO claim, then the subject kind", () => {
    expect(subjectName(conversation({ metadata: { userName: "Ada" } }))).toBe("Ada");
    expect(
      subjectName(conversation({ metadata: { userEmail: "ada@example.com" } }))
    ).toBe("ada");
    expect(
      subjectName(conversation({ metadata: { ssoClaimValue: "ada@idp" } }))
    ).toBe("ada@idp");
    expect(subjectName(conversation({ subjectType: "member" }))).toBe("Member");
    expect(
      subjectName(conversation({ subjectType: "member", metadata: { apiKeyId: "key_1" } }))
    ).toBe("API key");
    expect(subjectName(conversation({ subjectType: "sso" }))).toBe("Signed-in user");
    expect(subjectName(conversation())).toBe("Visitor");
  });
});

describe("inboxQueryFromFilters", () => {
  it("serializes the UI filters for the bounded server read", () => {
    expect(
      inboxQueryFromFilters(
        openFilters({
          search: "  refund ",
          assistantId: "a2",
          conversationIds: "c1, c2\n",
        }),
        { cursor: "opaque", limit: 25 }
      )
    ).toEqual(
      expect.objectContaining({
        search: "refund",
        assistantId: "a2",
        conversationIds: ["c1", "c2"],
        cursor: "opaque",
        limit: 25,
      })
    );
  });
});

describe("narrowToConversations", () => {
  it("keeps what is in both sets, and never turns an empty set into no filter", () => {
    expect(narrowToConversations({ limit: 5 }, ["a", "b"])).toEqual({ limit: 5, conversationIds: ["a", "b"] });
    expect(narrowToConversations({ conversationIds: ["b", "c"] }, ["a", "b"]).conversationIds).toEqual(["b"]);
    const none = narrowToConversations({}, []);
    expect(none.conversationIds).toHaveLength(1);
    expect(narrowToConversations(none, ["a"])).toEqual(none);
  });
});

describe("the triage filters", () => {
  const query = (over: Partial<InboxFilterCriteria>) =>
    inboxQueryFromFilters({ ...defaultInboxFilters(), search: "", ...over }, {}, "viewer-1");

  it("sends each one, with the viewer for me", () => {
    expect(query({ status: "none", priority: "urgent", assignee: "me", label: "l-1" })).toMatchObject({
      status: "none", priority: "urgent", assigneeId: "viewer-1", labelId: "l-1",
    });
    expect(query({ assignee: "none" }).assigneeId).toBe("none");
    expect(query({})).toMatchObject({ status: undefined, priority: undefined, assigneeId: undefined, labelId: undefined });
  });

  it("looks for open work past the default dates, but not past dates somebody picked", () => {
    const { from, to } = defaultInboxFilters();
    expect(query({})).toMatchObject({ from, to });
    expect(query({ status: "open" })).toMatchObject({ from: undefined, to: undefined });
    expect(query({ status: "closed" })).toMatchObject({ from, to });
    expect(query({ status: "open", from: "2026-01-01" })).toMatchObject({ from: "2026-01-01", to });
  });

  it("reads them from a link, and drops an impossible value", () => {
    expect(inboxUrlStateFromSearchParams({ status: "open", priority: "high", assignee: "me", label: "l-1" })).toMatchObject({
      status: "open", priority: "high", assignee: "me", label: "l-1",
    });
    expect(inboxUrlStateFromSearchParams({ status: "waiting", priority: "asap" })).toMatchObject({ status: "", priority: "" });
  });
});

describe("inboxUrlStateFromSearchParams", () => {
  it("opens on the defaults with no search when the URL carries nothing", () => {
    expect(inboxUrlStateFromSearchParams({})).toEqual({
      ...defaultInboxFilters(),
      q: "",
    });
  });

  it("reads the filters and the search a shared link carries", () => {
    const state = inboxUrlStateFromSearchParams(
      new URLSearchParams("escalation=escalated&feedback=down&q=refund&from=2026-01-01"),
    );
    expect(state.escalation).toBe("escalated");
    expect(state.feedback).toBe("down");
    expect(state.q).toBe("refund");
    expect(state.from).toBe("2026-01-01");
  });

  it("keeps a typed filter at its default when the link holds an impossible value", () => {
    const state = inboxUrlStateFromSearchParams({ staff: "everyone", review: "maybe" });
    expect(state.staff).toBe("");
    expect(state.review).toBe("");
  });

  it("knows the Late filter and drops any other response target", () => {
    expect(inboxUrlStateFromSearchParams({ target: "late" }).target).toBe("late");
    expect(inboxUrlStateFromSearchParams({ target: "missed" }).target).toBe("");
  });
});
