import { describe, expect, it } from "vitest";
import { oidcSsoConfig } from "./sso";

const issuerOf = (raw: string) => {
  const result = oidcSsoConfig("okta", { clientId: "c", issuer: raw });
  return result.ok ? result.config.issuer : null;
};

describe("oidcSsoConfig", () => {
  it("reads a bare domain, an issuer and a discovery address as one issuer", () => {
    expect(issuerOf("acme.okta.com")).toBe("https://acme.okta.com");
    expect(issuerOf(" https://acme.okta.com/ ")).toBe("https://acme.okta.com");
    expect(issuerOf("https://acme.okta.com/oauth2/default/.well-known/openid-configuration")).toBe(
      "https://acme.okta.com/oauth2/default"
    );
  });

  it("refuses what is not a plain https address", () => {
    for (const raw of ["", "http://acme.okta.com", "https://u:p@acme.okta.com", "https://acme.okta.com/?a=1"]) {
      expect(issuerOf(raw)).toBeNull();
    }
  });

  it("refuses Google's issuer outside the Google provider, which checks the domain", () => {
    for (const provider of ["oidc", "okta", "auth0", "clerk"] as const) {
      expect(oidcSsoConfig(provider, { clientId: "c", issuer: "https://accounts.google.com" }).ok).toBe(false);
    }
  });

  it("needs a Workspace domain for Google", () => {
    expect(oidcSsoConfig("google", { clientId: "c", hostedDomain: "@Acme.com" })).toEqual({
      ok: true,
      config: { clientId: "c", issuer: "https://accounts.google.com", hostedDomain: "acme.com" },
    });
    for (const hostedDomain of [undefined, "", "acme", "gmail.com", "*"]) {
      expect(oidcSsoConfig("google", { clientId: "c", hostedDomain }).ok).toBe(false);
    }
  });
});
