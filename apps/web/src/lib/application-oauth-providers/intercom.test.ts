import { describe, expect, it, vi } from "vitest";
import { intercomOAuth } from "./intercom";

/** The documented `/me` response, less the admin's own details. */
const me = (app: Record<string, unknown> | null) => ({
  type: "admin",
  id: "2633609",
  email: "admin@acme.example",
  name: "An Admin",
  app: app && { type: "app", id_code: "drzzt019", name: "Acme workspace", ...app },
});

function identify(profile: unknown, helpCenters = Response.json({ type: "list", data: [] })) {
  const fetcher = vi.fn<typeof fetch>(async (url) =>
    String(url).endsWith("/me") ? Response.json(profile) : helpCenters
  );
  const result = intercomOAuth.identify({ token: {}, accessToken: "access", settings: {}, fetcher });
  return { fetcher, result };
}

describe("intercom OAuth", () => {
  it("asks for no scopes, which Intercom fixes on the app", () => {
    expect(intercomOAuth).toMatchObject({
      tokenUrl: "https://api.intercom.io/auth/eagle/token",
      scopes: [],
      pkce: "unsupported",
    });
  });

  it("signs an admin in on their own region, and nowhere else", () => {
    const url = intercomOAuth.authorizationUrl as (settings: { baseUrl?: string }) => string;
    expect(url({ baseUrl: "https://app.eu.intercom.com/a/apps/x" })).toBe(
      "https://app.eu.intercom.com/oauth"
    );
    for (const baseUrl of [undefined, "https://help.intercom.com", "https://app.intercom.com.evil.example"]) {
      expect(() => url({ baseUrl })).toThrow("Intercom");
    }
  });

  it.each([
    ["US", "https://api.intercom.io"],
    ["EU", "https://api.eu.intercom.io"],
    ["AU", "https://api.au.intercom.io"],
    ["Elsewhere", "https://api.intercom.io"],
  ])("keeps a %s workspace on its own host", async (region, baseUrl) => {
    const { fetcher, result } = identify(me({ region }));
    await expect(result).resolves.toEqual({
      name: "Acme workspace",
      providerAccountId: "drzzt019",
      metadata: { region: region.toUpperCase() },
      credentials: { baseUrl },
    });
    expect(fetcher.mock.calls.map(([url]) => url)).toEqual([
      "https://api.intercom.io/me",
      `${baseUrl}/help_center/help_centers`,
    ]);
    expect(fetcher.mock.calls[1][1]?.headers).toMatchObject({ authorization: "Bearer access" });
  });

  it("fails when the app may not read articles", async () => {
    const refused = Response.json({ type: "error.list", errors: [] }, { status: 401 });
    await expect(identify(me({ region: "US" }), refused).result).rejects.toThrow("HTTP 401");
  });

  it("names the connection even when the workspace is not described", async () => {
    await expect(identify(me(null)).result).resolves.toMatchObject({
      name: "Intercom",
      providerAccountId: null,
    });
  });
});
