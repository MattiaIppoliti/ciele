import type { Assistant } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { describe, expect, it, vi } from "vitest";

import { createAdminPageReads } from "@/lib/admin-page-reads";
import { INGESTION_KINDS } from "@/lib/ingestion-activity-read";

describe("AdminPageReads", () => {
  it("shares each read between concurrent shell and page consumers", async () => {
    const assistants = [
      { id: "assistant-1", organizationId: "org-1", title: "Admissions" },
    ] as Assistant[];
    const listAssistants = vi.fn(async () => assistants);
    const assistantSummaries = [
      {
        id: "assistant-1",
        title: "Admissions",
        nickname: "Ada",
        brandColor: null,
        avatarUrl: null,
      },
    ];
    const listAssistantShellSummaries = vi.fn(async () => assistantSummaries);
    const countActiveAlerts = vi.fn(async () => 3);
    const db = {
      listAssistants,
      listAssistantShellSummaries,
      countActiveAlerts,
    } as unknown as Db;
    const reads = createAdminPageReads(db, "org-1");

    const [shellAssistants, repeatedShellAssistants, pageAssistants, alertCount] =
      await Promise.all([
        reads.assistantShellSummaries(),
        reads.assistantShellSummaries(),
        reads.assistants(),
        reads.activeAlertCount(),
      ]);

    expect(shellAssistants).toBe(assistantSummaries);
    expect(repeatedShellAssistants).toBe(assistantSummaries);
    expect(pageAssistants).toBe(assistants);
    expect(alertCount).toBe(3);
    expect(listAssistants).toHaveBeenCalledOnce();
    expect(listAssistants).toHaveBeenCalledWith("org-1");
    expect(listAssistantShellSummaries).toHaveBeenCalledOnce();
    expect(listAssistantShellSummaries).toHaveBeenCalledWith("org-1");
    expect(countActiveAlerts).toHaveBeenCalledOnce();
    expect(countActiveAlerts).toHaveBeenCalledWith("org-1");
  });

  it("asks for an ingestion tally, not a page of Sources", async () => {
    const listOrgKnowledgeSources = vi.fn(async () => ({
      items: [],
      total: 2,
      statusCounts: { processing: 2, ready: 0, error: 0 },
    }));
    const reads = createAdminPageReads(
      { listOrgKnowledgeSources } as unknown as Db,
      "org-1",
    );

    await expect(reads.ingestionInFlight()).resolves.toBe(true);
    expect(listOrgKnowledgeSources).toHaveBeenCalledWith("org-1", {
      kinds: INGESTION_KINDS,
      status: "processing",
      pageSize: 0,
    });
  });

  it("never takes the shell down over its ingestion tally", async () => {
    const reads = createAdminPageReads(
      {
        listOrgKnowledgeSources: vi.fn(async () => {
          throw new Error("statement timeout");
        }),
      } as unknown as Db,
      "org-1",
    );
    await expect(reads.ingestionInFlight()).resolves.toBe(false);
  });
});
