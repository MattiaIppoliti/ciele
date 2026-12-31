import { SignJWT, exportJWK, generateKeyPair } from "jose";
import { beforeAll, describe, expect, it, vi } from "vitest";
import type { OidcSsoConfig, OidcSsoProvider } from "@agent-hub/core";
import { createOidcProvider, type OidcDeps } from "./oidc";
import { SsoCallbackError, type SsoTransient } from "./types";

const ISSUER = "https://acme.auth0.com";
const transient: SsoTransient = {
  state: "state-1",
  nonce: "nonce-1",
  codeVerifier: "verifier-1",
  redirectUri: "https://ciele.app/api/sso/auth0/callback",
};
let privateKey: CryptoKey;
let jwks: string;

beforeAll(async () => {
  const pair = await generateKeyPair("RS256", { extractable: true });
  privateKey = pair.privateKey;
  jwks = JSON.stringify({ keys: [{ ...(await exportJWK(pair.publicKey)), alg: "RS256", kid: "k1" }] });
});

const sign = (claims: Record<string, unknown> = {}, options: { issuer?: string; audience?: string; exp?: string } = {}) =>
  new SignJWT({ nonce: "nonce-1", sub: "user-1", ...claims })
    .setProtectedHeader({ alg: "RS256", kid: "k1" })
    .setIssuer(options.issuer ?? `${ISSUER}/`)
    .setAudience(options.audience ?? "client-1")
    .setIssuedAt()
    .setExpirationTime(options.exp ?? "1h")
    .sign(privateKey);

interface Fake {
  discovery?: Record<string, unknown> | null;
  token?: (init: { headers?: Record<string, string>; body?: string }) => { status: number; body: unknown };
  userinfo?: unknown;
  clerkOnly?: boolean;
}

function setup(fake: Fake = {}, kind: OidcSsoProvider = "auth0", config: Partial<OidcSsoConfig> = {}) {
  const request = vi.fn<NonNullable<OidcDeps["request"]>>(async (url, init) => {
    const json = (body: unknown, status = 200) => ({ status, text: JSON.stringify(body) });
    if (url.includes("/.well-known/")) {
      if (fake.discovery === null) return json({}, 404);
      if (fake.clerkOnly && !url.endsWith("oauth-authorization-server")) return json({}, 404);
      return json({
        issuer: `${ISSUER}/`,
        authorization_endpoint: `${ISSUER}/authorize`,
        token_endpoint: `${ISSUER}/token`,
        jwks_uri: `${ISSUER}/jwks`,
        userinfo_endpoint: `${ISSUER}/userinfo`,
        ...fake.discovery,
      });
    }
    if (url.endsWith("/jwks")) return { status: 200, text: jwks };
    if (url.endsWith("/userinfo")) return json(fake.userinfo ?? {});
    const answer = fake.token?.(init ?? {}) ?? { status: 400, body: { error: "invalid_grant" } };
    return json(answer.body, answer.status);
  });
  const creds = {
    config: { clientId: "client-1", issuer: ISSUER, ...config },
    clientSecret: "s:e/cret" as string | null,
  };
  return { provider: createOidcProvider(kind, { request }), creds, request };
}

const callback = async (
  idToken: string,
  kind: OidcSsoProvider = "auth0",
  config: Partial<OidcSsoConfig> = {},
  fake: Fake = {}
) => {
  const { provider, creds } = setup(
    { token: () => ({ status: 200, body: { id_token: idToken, access_token: "at" } }), ...fake },
    kind,
    config
  );
  return provider.handleCallback(creds, { code: "code", state: "state-1" }, transient);
};

describe("OpenID Connect adapter", () => {
  it("starts from the discovered address with PKCE and the smallest scope", async () => {
    const { provider, creds } = setup();
    const { authorizationUrl, transient: t } = await provider.initiate(creds, { redirectUri: transient.redirectUri });
    const url = new URL(authorizationUrl);
    expect(url.origin + url.pathname).toBe(`${ISSUER}/authorize`);
    expect(url.searchParams.get("scope")).toBe("openid");
    expect(url.searchParams.get("code_challenge_method")).toBe("S256");
    expect(url.searchParams.get("state")).toBe(t.state);
    expect(url.searchParams.get("nonce")).toBe(t.nonce);
    expect(authorizationUrl).not.toContain(t.codeVerifier);
  });

  it("finds Clerk's configuration at its own address", async () => {
    const { provider, creds, request } = setup({ clerkOnly: true }, "clerk");
    await provider.initiate(creds, { redirectUri: transient.redirectUri });
    expect(request).toHaveBeenCalledTimes(1);
  });

  it("refuses a configuration that names another issuer or a plain http address", async () => {
    for (const discovery of [{ issuer: "https://evil.example" }, { token_endpoint: "http://acme.auth0.com/token" }]) {
      const { provider, creds } = setup({ discovery });
      await expect(provider.initiate(creds, { redirectUri: transient.redirectUri })).rejects.toBeInstanceOf(SsoCallbackError);
    }
  });

  it("returns the subject of a verified token", async () => {
    expect(await callback(await sign())).toEqual({ subjectId: "user-1" });
  });

  it("refuses a token that is not for this sign-in", async () => {
    const other = await generateKeyPair("RS256");
    const forged = await new SignJWT({ nonce: "nonce-1", sub: "user-1" })
      .setProtectedHeader({ alg: "RS256", kid: "k1" })
      .setIssuer(`${ISSUER}/`).setAudience("client-1").setExpirationTime("1h")
      .sign(other.privateKey);
    const shared = await new SignJWT({ nonce: "nonce-1", sub: "user-1" })
      .setProtectedHeader({ alg: "HS256" })
      .setIssuer(`${ISSUER}/`).setAudience("client-1").setExpirationTime("1h")
      .sign(new TextEncoder().encode("s:e/cret".padEnd(32, "x")));
    for (const token of [
      forged,
      shared,
      await sign({ nonce: "other" }),
      await sign({ azp: "client-2" }),
      await sign({}, { audience: "client-2" }),
      await sign({}, { issuer: "https://evil.example" }),
      await sign({}, { exp: "-1h" }),
    ]) {
      await expect(callback(token)).rejects.toBeInstanceOf(SsoCallbackError);
    }
  });

  it("refuses another state before any request", async () => {
    const { provider, creds, request } = setup();
    await expect(provider.handleCallback(creds, { code: "c", state: "x" }, transient)).rejects.toBeInstanceOf(SsoCallbackError);
    expect(request).not.toHaveBeenCalled();
  });

  it("lets in only the configured Google Workspace domain", async () => {
    const config = { hostedDomain: "acme.com" };
    expect(await callback(await sign({ hd: "acme.com" }), "google", config)).toEqual({ subjectId: "user-1" });
    await expect(callback(await sign(), "google", config)).rejects.toBeInstanceOf(SsoCallbackError);
    await expect(callback(await sign({ hd: "evil.com" }), "google", config)).rejects.toBeInstanceOf(SsoCallbackError);
    await expect(callback(await sign({ hd: "acme.com" }), "google")).rejects.toBeInstanceOf(SsoCallbackError);
  });

  it("carries an email only when the provider verified it", async () => {
    const config = { identityClaim: "email" };
    expect(await callback(await sign({ email: "a@acme.com", email_verified: true }), "auth0", config)).toEqual({
      subjectId: "user-1",
      identityClaimValue: "a@acme.com",
    });
    expect(await callback(await sign({ email: "a@acme.com", email_verified: false }), "auth0", config)).toEqual({ subjectId: "user-1" });
    expect(await callback(await sign({ email: "a@acme.com" }), "auth0", config)).toEqual({ subjectId: "user-1" });
  });

  it("reads a claim the token leaves out from userinfo, for the same person only", async () => {
    const config = { identityClaim: "email" };
    const info = { email: "a@acme.com", email_verified: true };
    expect(await callback(await sign(), "okta", config, { userinfo: { sub: "user-1", ...info } })).toMatchObject({ identityClaimValue: "a@acme.com" });
    expect(await callback(await sign(), "okta", config, { userinfo: { sub: "user-2", ...info } })).toEqual({ subjectId: "user-1" });
  });

  it("sends the secret the other way when the first is refused", async () => {
    const idToken = await sign();
    const token: Fake["token"] = ({ headers }) =>
      headers?.authorization
        ? { status: 401, body: { error: "invalid_client" } }
        : { status: 200, body: { id_token: idToken } };
    expect(await callback(idToken, "auth0", {}, { token })).toEqual({ subjectId: "user-1" });
  });

  it("validates the credentials by how the provider refuses an invalid code", async () => {
    const answer = async (status: number, error: string) => {
      const { provider, creds } = setup({ token: () => ({ status, body: { error } }) });
      return (await provider.validate!(creds)).ok;
    };
    expect(await answer(400, "invalid_grant")).toBe(true);
    expect(await answer(401, "invalid_client")).toBe(false);
    expect(await answer(401, "access_denied")).toBe(false);
    expect(await answer(500, "server_error")).toBe(false);
    const { provider, creds } = setup({ discovery: null });
    expect((await provider.validate!(creds)).ok).toBe(false);
    expect((await provider.validate!({ ...creds, clientSecret: null })).ok).toBe(false);
  });

  it("refuses a private address through the real egress guard", async () => {
    const provider = createOidcProvider("oidc");
    const result = await provider.validate!({
      config: { clientId: "c", issuer: "https://127.0.0.1" },
      clientSecret: "s",
    });
    expect(result.ok).toBe(false);
  });
});
