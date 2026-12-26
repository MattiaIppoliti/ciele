import { describe, expect, it } from "vitest";
import { MEMBER_NOTIFICATION_KINDS } from "@agent-hub/core";
import { NOTIFICATION_TABS, groupByAge, inTab, notificationDetail } from "./notification-groups";

describe("notification rows", () => {
  it("adds a second line only where it says more than the first", () => {
    expect(notificationDetail({ kind: "assigned", subject: "Fix the footer", count: 1 })).toBe("Fix the footer");
    expect(notificationDetail({ kind: "alert_raised", event: "alerts", subject: "Crawl failed", count: 1 })).toBeUndefined();
    expect(notificationDetail({ kind: "alert_raised", event: "routine_failed", subject: "Crawl failed", count: 1 })).toBe("Crawl failed");
    expect(notificationDetail({ kind: "conversation_given", subject: "Fees", count: 3 })).toBeUndefined();
  });

  it("files every kind under exactly one tab beside All", () => {
    for (const kind of MEMBER_NOTIFICATION_KINDS) {
      expect(NOTIFICATION_TABS.filter((tab) => tab.kinds?.includes(kind)), kind).toHaveLength(1);
    }
  });

  it("files each kind under its tab, and every kind under All", () => {
    expect(inTab({ kind: "mentioned" }, "mentions")).toBe(true);
    expect(inTab({ kind: "mentioned" }, "comments")).toBe(false);
    expect(inTab({ kind: "status_changed" }, "updates")).toBe(true);
    expect(inTab({ kind: "assigned" }, "all")).toBe(true);
  });

  it("groups by age, newest first", () => {
    const groups = groupByAge(
      [
        { id: "a", createdAt: "2026-10-01T10:00:00.000Z" },
        { id: "b", createdAt: "2026-10-09T08:00:00.000Z" },
        { id: "c", createdAt: "2026-10-08T22:00:00.000Z" },
        { id: "d", createdAt: "2026-10-05T09:00:00.000Z" },
        { id: "e", createdAt: "2026-10-09T09:00:00.000Z" },
      ],
      "2026-10-09"
    );
    expect(groups.map((g) => [g.title, g.items.map((i) => i.id)])).toEqual([
      ["Today", ["e", "b"]],
      ["Yesterday", ["c"]],
      ["This week", ["d"]],
      ["Earlier", ["a"]],
    ]);
  });
});
