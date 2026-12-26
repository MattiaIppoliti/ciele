import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  APPLICATION_OAUTH_PKCE,
  APPLICATION_OAUTH_PROVIDERS,
  applicationOAuthAvailability,
  applicationAuthorizationUrl,
  exchangeApplicationOAuthCode,
  newApplicationOAuthTransaction,
  openApplicationOAuthTransaction,
  safeApplicationReturnTo,
  sealApplicationOAuthTransaction,
} from "./application-oauth";

beforeEach(() => {
  vi.stubEnv("APP_ENCRYPTION_KEY", "test-application-oauth-key");
});

describe("Application OAuth", () => {
  it("registers every provider with a consent screen", () => {
    expect(APPLICATION_OAUTH_PROVIDERS).toEqual([
      "salesforce",
      "servicenow",
      "slack",
      "onedrive",
      "google_drive",
      "microsoft_mail",
      "sharepoint",
      "confluence",
      "notion",
      "zendesk",
      "microsoft_teams",
      "box",
      "dropbox",
      "jira",
      "dynamics365",
      "hubspot",
      "intercom",
      "zoho_desk",
      "github",
      "gitlab",
    ]);
  });

  it("separates Zoho scopes with commas, and keeps the ones a re-consent adds", () => {
    vi.stubEnv("ZOHO_APPLICATION_CLIENT_ID", "client");
    vi.stubEnv("ZOHO_APPLICATION_CLIENT_SECRET", "secret");
    const transaction = newApplicationOAuthTransaction({
      provider: "zoho_desk",
      organizationId: "org-1",
      memberId: "member-1",
      returnTo: "/library/applications",
      redirectUri: "https://ciele.example/callback",
      providerSettings: { baseUrl: "https://desk.zoho.eu" },
      scopes: ["Desk.settings.READ"],
    });
    const url = new URL(applicationAuthorizationUrl({ transaction }));
    expect(url.searchParams.get("scope")).toBe(
      "Desk.articles.READ,Desk.basic.READ,Desk.settings.READ"
    );
  });

  it("binds a sealed, expiring transaction to member, org, redirect, and PKCE", () => {
    const transaction = newApplicationOAuthTransaction({
      provider: "salesforce",
      organizationId: "org-1",
      memberId: "member-1",
      returnTo: "/library/applications",
      redirectUri: "https://ciele.example/api/applications/oauth/salesforce/callback",
      providerSettings: { loginUrl: "https://login.salesforce.com" },
    });
    const opened = openApplicationOAuthTransaction(
      sealApplicationOAuthTransaction(transaction)
    );
    expect(opened).toMatchObject({
      organizationId: "org-1",
      memberId: "member-1",
      redirectUri:
        "https://ciele.example/api/applications/oauth/salesforce/callback",
      providerSettings: { loginUrl: "https://login.salesforce.com" },
    });
    expect(opened?.nonce).toBeTruthy();
    expect(opened?.codeVerifier).toBeTruthy();
  });

  it("uses authorization-code endpoints for Salesforce and ServiceNow", () => {
    const salesforce = newApplicationOAuthTransaction({
      provider: "salesforce",
      organizationId: "org",
      memberId: "member",
      returnTo: "/library/applications",
      redirectUri: "https://ciele.example/salesforce/callback",
      providerSettings: {
        loginUrl: "https://test.salesforce.com",
        clientId: "organization-client",
        clientSecret: "organization-secret",
      },
    });
    const salesforceUrl = new URL(
      applicationAuthorizationUrl({ transaction: salesforce })
    );
    expect(salesforceUrl.origin).toBe("https://test.salesforce.com");
    expect(salesforceUrl.searchParams.get("client_id")).toBe(
      "organization-client"
    );

    const servicenow = newApplicationOAuthTransaction({
      provider: "servicenow",
      organizationId: "org",
      memberId: "member",
      returnTo: "/library/applications",
      redirectUri: "https://ciele.example/servicenow/callback",
      providerSettings: {
        baseUrl: "https://acme.service-now.com",
        clientId: "instance-client",
        clientSecret: "instance-secret",
      },
    });
    const url = new URL(
      applicationAuthorizationUrl({ transaction: servicenow })
    );
    expect(`${url.origin}${url.pathname}`).toBe(
      "https://acme.service-now.com/oauth_auth.do"
    );
    expect(url.searchParams.get("response_type")).toBe("code");
  });

  /**
   * #801, CYB-15. The authorization request and the token request read the
   * same table, so they cannot drift: a challenge without a verifier fails the
   * exchange, and a verifier without a challenge is a no-op dressed as a
   * control. Every provider is asserted, so adding one forces the decision.
   */
  describe("PKCE coverage", () => {
    beforeEach(() => {
      // The shared-client providers read deployment credentials.
      for (const prefix of [
        "SLACK",
        "MICROSOFT",
        "GOOGLE",
        "CONFLUENCE",
        "JIRA",
        "NOTION",
        "BOX",
        "DROPBOX",
        "HUBSPOT",
        "INTERCOM",
        "ZOHO",
        "GITHUB",
        "GITLAB",
      ]) {
        vi.stubEnv(`${prefix}_APPLICATION_CLIENT_ID`, "deployment-client");
        vi.stubEnv(`${prefix}_APPLICATION_CLIENT_SECRET`, "deployment-secret");
      }
    });

    const SITES: Partial<Record<(typeof APPLICATION_OAUTH_PROVIDERS)[number], string>> = {
      servicenow: "https://acme.service-now.com",
      zendesk: "https://acme.zendesk.com",
      dynamics365: "https://acme.crm4.dynamics.com",
      intercom: "https://app.eu.intercom.com",
      zoho_desk: "https://desk.zoho.eu",
    };

    const transactionFor = (provider: (typeof APPLICATION_OAUTH_PROVIDERS)[number]) =>
      newApplicationOAuthTransaction({
        provider,
        organizationId: "org",
        memberId: "member",
        returnTo: "/library/applications",
        redirectUri: `https://ciele.example/${provider}/callback`,
        providerSettings: {
          loginUrl: "https://login.salesforce.com",
          baseUrl: SITES[provider],
          clientId: "client",
          clientSecret: "secret",
        },
      });

    it("declares S256 everywhere except the providers that cannot", () => {
      expect(APPLICATION_OAUTH_PKCE).toEqual({
        salesforce: "s256",
        servicenow: "s256",
        slack: "unsupported",
        onedrive: "s256",
        google_drive: "s256",
        microsoft_mail: "s256",
        sharepoint: "s256",
        confluence: "s256",
        notion: "unsupported",
        zendesk: "s256",
        microsoft_teams: "s256",
        box: "unsupported",
        dropbox: "s256",
        jira: "s256",
        dynamics365: "s256",
        hubspot: "unsupported",
        intercom: "unsupported",
        zoho_desk: "s256",
        github: "s256",
        gitlab: "s256",
      });
    });

    it("sends a challenge exactly where the table says so", () => {
      for (const provider of APPLICATION_OAUTH_PROVIDERS) {
        const url = new URL(
          applicationAuthorizationUrl({ transaction: transactionFor(provider) })
        );
        const wanted = APPLICATION_OAUTH_PKCE[provider] === "s256";
        expect(url.searchParams.has("code_challenge")).toBe(wanted);
        expect(url.searchParams.get("code_challenge_method")).toBe(
          wanted ? "S256" : null
        );
      }
    });

    it("sends a verifier for exactly the same set, never one without the other", async () => {
      for (const provider of APPLICATION_OAUTH_PROVIDERS) {
        const transaction = transactionFor(provider);
        // Only the token request matters; several providers follow it with a
        // profile or probe call that carries no form at all.
        let sent: URLSearchParams | undefined;
        const fetcher = (async (_url: string, init: RequestInit) => {
          if (!sent && init?.body) {
            const body = String(init.body);
            sent = new URLSearchParams(body.startsWith("{") ? JSON.parse(body) : body);
          }
          return new Response(
            JSON.stringify({
              access_token: "token",
              instance_url: "https://acme.my.salesforce.com",
              team: { id: "T1", name: "Acme" },
              authed_user: { id: "U1" },
              id: "https://login.salesforce.com/id/00D/005",
            }),
            { status: 200, headers: { "content-type": "application/json" } }
          );
        }) as unknown as typeof fetch;

        // Some providers then refuse this generic profile answer; the token
        // request has already been captured.
        await exchangeApplicationOAuthCode({ transaction, code: "code", fetcher }).catch(() => {});

        const wanted = APPLICATION_OAUTH_PKCE[provider] === "s256";
        expect(sent?.has("code_verifier")).toBe(wanted);
        if (wanted) expect(sent?.get("code_verifier")).toBe(transaction.codeVerifier);
      }
    });
  });

  it("exchanges a Salesforce code and pins the returned instance origin", async () => {
    const transaction = newApplicationOAuthTransaction({
      provider: "salesforce",
      organizationId: "org",
      memberId: "member",
      returnTo: "/library/applications",
      redirectUri: "https://ciele.example/callback",
      providerSettings: {
        connectionName: "Admissions Salesforce",
        loginUrl: "https://login.salesforce.com",
        clientId: "organization-client",
        clientSecret: "organization-secret",
      },
    });
    const fetcher = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          access_token: "access",
          refresh_token: "refresh",
          instance_url: "https://acme.my.salesforce.com",
          id: "https://login.salesforce.com/id/00D/005",
          scope: "api refresh_token",
        }),
        { status: 200, headers: { "content-type": "application/json" } }
      )
    );
    const result = await exchangeApplicationOAuthCode({
      transaction,
      code: "code",
      fetcher: fetcher as unknown as typeof fetch,
    });
    expect(result).toMatchObject({
      name: "Admissions Salesforce",
      providerAccountId: "https://login.salesforce.com/id/00D/005",
      credentials: { instanceUrl: "https://acme.my.salesforce.com" },
    });
    expect(fetcher).toHaveBeenCalledWith(
      "https://login.salesforce.com/services/oauth2/token",
      expect.any(Object)
    );
  });

  it("retains the Slack installation identity needed to route bot events", async () => {
    const transaction = newApplicationOAuthTransaction({ provider: "slack", organizationId: "org",
      memberId: "member", redirectUri: "https://ciele.example/api/applications/oauth/slack/callback",
      returnTo: "/library/applications" });
    const fetcher = vi.fn<typeof fetch>(async () => Response.json({ ok: true, access_token: "test-token",
      app_id: "ATEST", bot_user_id: "UBOT", team: { id: "TTEST", name: "Personal Ciele" },
      scope: "app_mentions:read,chat:write" }));
    const result = await exchangeApplicationOAuthCode({ transaction, code: "code", fetcher });
    expect(result).toMatchObject({ providerAccountId: "TTEST", credentials: { teamId: "TTEST" },
      scopes: ["app_mentions:read", "chat:write"], metadata: { slackAppId: "ATEST", slackBotUserId: "UBOT" } });
  });

  it("keeps per-Organization Salesforce available without deployment credentials", () => {
    vi.stubEnv("SALESFORCE_APPLICATION_CLIENT_ID", "");
    vi.stubEnv("SALESFORCE_APPLICATION_CLIENT_SECRET", "");
    expect(applicationOAuthAvailability().salesforce).toEqual({
      configured: true,
      guidance: "Enter your Organization's OAuth registration.",
    });
  });

  it("rejects protocol-relative and unrelated return locations", () => {
    expect(safeApplicationReturnTo("//evil.example")).toBe(
      "/library/applications"
    );
    expect(safeApplicationReturnTo("/assistants/a/knowledge")).toBe(
      "/assistants/a/knowledge"
    );
    expect(safeApplicationReturnTo("/settings")).toBe(
      "/library/applications"
    );
    expect(
      safeApplicationReturnTo(
        "/assistants/</script><script>alert(1)</script>/knowledge"
      )
    ).toBe("/library/applications");
  });
});
