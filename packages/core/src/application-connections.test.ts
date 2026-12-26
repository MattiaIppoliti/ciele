import { describe, expect, it } from "vitest";
import { applicationConnectionOwnerType } from "./application-connections";

describe("Application Connection ownership", () => {
  it.each([
    "salesforce",
    "servicenow",
    "slack",
    "sharepoint",
    "confluence",
    "notion",
    "zendesk",
    "microsoft_teams",
    "jira",
    "dynamics365",
    "freshservice",
    "sap_successfactors",
    "sap_s4hana",
    "hubspot",
    "freshdesk",
    "intercom",
    "topdesk",
    "zoho_desk",
    "github",
    "gitlab",
    "guru",
  ] as const)(
    "owns %s at the Organization",
    (provider) => {
      expect(applicationConnectionOwnerType(provider)).toBe("organization");
    }
  );

  it.each(["onedrive", "google_drive", "box", "dropbox"] as const)(
    "owns %s at the authorizing Member",
    (provider) => {
      expect(applicationConnectionOwnerType(provider)).toBe("member");
    }
  );
});
