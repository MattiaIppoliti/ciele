import { describe, expect, it } from "vitest";
import { dropboxOAuth } from "./dropbox";

// Trimmed from the documented /2/users/get_current_account response.
const ACCOUNT = {
  account_id: "dbid:AAH4f99T0taONIb-OurWxbNQ6ywGRopQngc",
  email: "franz@dropbox.com",
  name: { display_name: "Franz Ferdinand (Personal)" },
  root_info: { ".tag": "user", home_namespace_id: "3235641", root_namespace_id: "3235641" },
  team: { id: "dbtid:AAFdgehTzw7WlXhZJsbGCLePe8RvQGYDr-I", name: "Acme, Inc." },
};

function identify(fetcher: typeof fetch) {
  return dropboxOAuth.identify({ token: {}, accessToken: "token", settings: {}, fetcher });
}

describe("dropboxOAuth", () => {
  it("asks for a refresh token and only read scopes", () => {
    expect(dropboxOAuth.authorizationParams).toEqual({ token_access_type: "offline" });
    expect(dropboxOAuth.scopes).toEqual([
      "account_info.read",
      "files.metadata.read",
      "files.content.read",
    ]);
  });

  it("names the account from an argument-less POST", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    const account = await identify(async (url, init) => {
      calls.push({ url: String(url), init });
      return Response.json(ACCOUNT);
    });

    expect(account).toEqual({
      name: "Dropbox · franz@dropbox.com",
      providerAccountId: "dbid:AAH4f99T0taONIb-OurWxbNQ6ywGRopQngc",
      metadata: { teamName: "Acme, Inc." },
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://api.dropboxapi.com/2/users/get_current_account");
    expect(calls[0]!.init?.method).toBe("POST");
    expect(calls[0]!.init?.body).toBeUndefined();
    expect(calls[0]!.init?.headers).toEqual({ authorization: "Bearer token" });
  });

  it("refuses a token the account endpoint rejects", async () => {
    await expect(
      identify(async () =>
        Response.json(
          { error_summary: "missing_scope/..", error: { ".tag": "missing_scope" } },
          { status: 401 }
        )
      )
    ).rejects.toThrow("HTTP 401");
  });
});
