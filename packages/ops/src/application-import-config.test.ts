import { describe, expect, it } from "vitest";
import {
  normalizeApplicationImportConfig,
  validateApplicationImportScopes,
} from "./application-import-config";

describe("Application Import scope validation", () => {
  it("requires an accessible Slack channel and defaults to 180 days", () => {
    expect(() =>
      normalizeApplicationImportConfig("slack", { channelIds: [] })
    ).toThrow("Select at least one Slack channel");
    expect(
      normalizeApplicationImportConfig("slack", { channelIds: ["C01"] })
    ).toEqual({ channelIds: ["C01"], historyDays: 180, allHistory: false });
  });

  it("requires a selected ServiceNow knowledge base", () => {
    expect(() =>
      normalizeApplicationImportConfig("servicenow", {
        knowledgeBaseIds: [],
      })
    ).toThrow("Select at least one ServiceNow knowledge base");
  });

  it("requires an explicit cloud-drive scope", () => {
    expect(() => normalizeApplicationImportConfig("onedrive", {})).toThrow(
      "Select a drive or folder"
    );
    expect(
      normalizeApplicationImportConfig("google_drive", {
        scopeId: "drive:my_drive",
        driveId: "",
      })
    ).toMatchObject({ scopeId: "drive:my_drive" });
  });

  it("keeps only discovered scopes, with the coordinates discovery returned", () => {
    expect(() => normalizeApplicationImportConfig("confluence", { scopeIds: [] })).toThrow(
      "Select at least one item"
    );
    expect(() =>
      normalizeApplicationImportConfig("confluence", {
        scopeIds: Array.from({ length: 21 }, (_, index) => `space:${index}`),
      })
    ).toThrow("at most 20");
    const config = normalizeApplicationImportConfig("confluence", {
      scopeIds: ["space:1"],
      selectedScopes: [{ id: "space:1", metadata: { cloudId: "forged" } }],
    });
    expect(config).toEqual({ scopeIds: ["space:1"] });
    const scope = {
      id: "space:1",
      label: "HR",
      kind: "space" as const,
      parentId: null,
      metadata: { cloudId: "cloud" },
    };
    expect(validateApplicationImportScopes("confluence", config, [scope])).toEqual({
      scopeIds: ["space:1"],
      selectedScopes: [
        { id: "space:1", label: "HR", kind: "space", metadata: { cloudId: "cloud" } },
      ],
    });
    expect(() => validateApplicationImportScopes("confluence", config, [])).toThrow(
      "not available"
    );
    // An Import being edited keeps a scope the account no longer lists.
    const stored = { id: "space:1", label: "HR", kind: "space" as const, metadata: { cloudId: "cloud" } };
    expect(validateApplicationImportScopes("confluence", config, [], [stored])).toEqual({
      scopeIds: ["space:1"],
      selectedScopes: [stored],
    });
  });

  it("enforces Salesforce's category-group limit", () => {
    expect(() =>
      normalizeApplicationImportConfig("salesforce", {
        dataCategories: ["category:Audience:Student", "category:Audience:Staff"],
      })
    ).toThrow("different groups");
  });
});
