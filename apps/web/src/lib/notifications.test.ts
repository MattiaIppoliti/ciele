import { describe, expect, it } from "vitest";

import {
  isOnPage,
  visibleNotifications,
  workNotification,
  type AppNotification,
} from "@/lib/notifications";

function mention(
  id: string,
  createdAt: number,
  status: AppNotification["status"] = "success",
): AppNotification {
  return { id, status, title: id, createdAt, source: "mention" };
}

describe("notifications", () => {
  it("orders newest first and caps", () => {
    const items = visibleNotifications(
      [mention("m1", 100), mention("m2", 300), mention("m3", 200), mention("m4", 50)],
      { limit: 3 },
    );

    expect(items.map((i) => i.id)).toEqual(["m2", "m3", "m1"]);
  });

  it("drops dismissed ids", () => {
    const items = visibleNotifications([mention("m1", 2), mention("m2", 1)], {
      limit: 3,
      dismissed: new Set(["m1"]),
    });

    expect(items.map((i) => i.id)).toEqual(["m2"]);
  });
});

describe("workNotification", () => {
  it("shows a Member Notification as one card keyed by its row", () => {
    const card = workNotification({
      id: "n1",
      kind: "mentioned",
      createdAt: "2026-10-09T10:00:00.000Z",
      text: "Ada mentioned you on WEB-12",
      detail: "Fix the footer",
      excerpt: "Can you look?",
    });
    expect(card).toEqual({
      id: "work:n1",
      status: "info",
      title: "Ada mentioned you on WEB-12",
      description: "“Can you look?”",
      tag: "Mention",
      createdAt: Date.parse("2026-10-09T10:00:00.000Z"),
      source: "work",
    });
    expect(
      workNotification({ id: "n2", kind: "assigned", createdAt: "2026-10-09T10:00:00.000Z", text: "x", detail: "Fix the footer", excerpt: null })
        .description
    ).toBe("Fix the footer");
  });

  it("takes its tone from the Alert's type and from a missed target", () => {
    const base = { id: "n", createdAt: "2026-10-09T10:00:00.000Z", text: "x", excerpt: null };
    expect(workNotification({ ...base, kind: "alert_raised", alertType: "integration" })).toMatchObject({ status: "error", tag: "Alert" });
    expect(workNotification({ ...base, kind: "alert_raised", alertType: "crawl" }).status).toBe("warning");
    expect(workNotification({ ...base, kind: "response_target_missed" }).status).toBe("error");
    expect(workNotification({ ...base, kind: "export_ready" }).status).toBe("info");
  });
});

describe("isOnPage", () => {
  it("matches the path and what the link asks for", () => {
    const href = "/inbox?conversation=c1&notes=1";
    expect(isOnPage(href, "/inbox", "conversation=c1&status=open")).toBe(true);
    expect(isOnPage(href, "/inbox", "conversation=c2")).toBe(false);
    expect(isOnPage("/alerts", "/alerts", "")).toBe(true);
    expect(isOnPage("/tasks/t1", "/tasks", "")).toBe(false);
    expect(isOnPage(null, "/teammates", "")).toBe(false);
  });
});
