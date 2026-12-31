import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, customFetch, jwtVerify, type JWTPayload, type JWTVerifyGetKey } from "jose";
import { egressFetch } from "@agent-hub/agent";
import { trimIssuer, type OidcSsoConfig, type OidcSsoProvider } from "@agent-hub/core";
import { SsoCallbackError, type SsoCredentials, type SsoProvider } from "./types";

const DISCOVERY_TTL_MS = 10 * 60_000;
const REQUEST_TIMEOUT_MS = 10_000;
const MAX_RESPONSE_BYTES = 512 * 1024;
/** Signature algorithms with a public key. A shared-secret token is never accepted. */
const ALGORITHMS = ["RS256", "RS384", "RS512", "PS256", "PS384", "PS512", "ES256", "ES384", "ES512", "EdDSA"];

export interface OidcResponse {
  status: number;
  text: string;
}

/** Injectable seams, so the adapter is tested without network. */
export interface OidcDeps {
  request?: (
    url: string,
    init?: { method?: string; headers?: Record<string, string>; body?: string }
  ) => Promise<OidcResponse>;
  now?: () => number;
}

interface Discovery {
  issuer: string;
  authorization_endpoint: string;
  token_endpoint: string;
  jwks_uri: string;
  userinfo_endpoint?: string;
  token_endpoint_auth_methods_supported?: string[];
}

type ClientAuth = "client_secret_basic" | "client_secret_post";

/**
 * Every call goes through the shared egress guard: a Member typed the issuer,
 * and the discovery document it serves names the other addresses.
 */
const guardedRequest: NonNullable<OidcDeps["request"]> = async (url, init) => {
  const { response } = await egressFetch(url, {
    ...init,
    allowHttp: false,
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxResponseBytes: MAX_RESPONSE_BYTES,
  });
  return { status: response.status, text: response.text };
};

const base64url = (buf: Buffer): string => buf.toString("base64url");
const succeeded = (res: OidcResponse) => res.status >= 200 && res.status < 300;

function parseObject(text: string): Record<string, unknown> | null {
  try {
    const value: unknown = JSON.parse(text);
    return value && typeof value === "object" && !Array.isArray(value)
      ? (value as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

const isHttps = (value: unknown): value is string =>
  typeof value === "string" && value.startsWith("https://");

/**
 * One adapter for every provider that speaks OpenID Connect: confidential
 * client, authorization code + PKCE, all on the server. It differs per provider
 * in two places only: where Clerk publishes its discovery document, and
 * Google's Workspace domain, without which any Google account would get in.
 */
export function createOidcProvider(kind: OidcSsoProvider, deps: OidcDeps = {}): SsoProvider {
  const request = deps.request ?? guardedRequest;
  const now = deps.now ?? Date.now;
  const discoveries = new Map<string, { at: number; doc: Discovery }>();
  const keySets = new Map<string, JWTVerifyGetKey>();

  const cfg = (creds: SsoCredentials): OidcSsoConfig => creds.config as OidcSsoConfig;

  async function discover(issuer: string, fresh = false): Promise<Discovery> {
    const cached = discoveries.get(issuer);
    if (!fresh && cached && now() - cached.at < DISCOVERY_TTL_MS) return cached.doc;
    const paths = ["openid-configuration", "oauth-authorization-server"];
    if (kind === "clerk") paths.reverse();
    let found: Record<string, unknown> | null = null;
    for (const path of paths) {
      const res = await request(`${issuer}/.well-known/${path}`);
      if (succeeded(res)) found = parseObject(res.text);
      if (found) break;
    }
    if (!found) throw new SsoCallbackError("No OpenID Connect configuration was found at this address.");
    // The issuer check is what ties the keys below to the address the Member typed.
    if (typeof found.issuer !== "string" || trimIssuer(found.issuer) !== issuer) {
      throw new SsoCallbackError("The provider reports a different issuer URL than the one entered.");
    }
    if (!isHttps(found.authorization_endpoint) || !isHttps(found.token_endpoint) || !isHttps(found.jwks_uri)) {
      throw new SsoCallbackError("The provider's OpenID Connect configuration is incomplete.");
    }
    const doc = found as unknown as Discovery;
    discoveries.set(issuer, { at: now(), doc });
    return doc;
  }

  function keysFor(jwksUri: string): JWTVerifyGetKey {
    let set = keySets.get(jwksUri);
    if (!set) {
      set = createRemoteJWKSet(new URL(jwksUri), {
        [customFetch]: async (url) => {
          const res = await request(url);
          return new Response(res.text, { status: res.status });
        },
      });
      keySets.set(jwksUri, set);
    }
    return set;
  }

  /** Basic is the standard's default; a provider that lists its methods wins. */
  function clientAuths(doc: Discovery): ClientAuth[] {
    const listed = doc.token_endpoint_auth_methods_supported;
    const all: ClientAuth[] = ["client_secret_basic", "client_secret_post"];
    const usable = Array.isArray(listed) ? all.filter((method) => listed.includes(method)) : all;
    return usable.length > 0 ? usable : all;
  }

  /**
   * An application is registered for one way of sending its secret, and the
   * discovery document only says which ways exist. A refused client is tried
   * the other way: the provider checks the client before it spends the code.
   */
  async function exchange(
    doc: Discovery,
    clientId: string,
    clientSecret: string,
    params: Record<string, string>
  ): Promise<{ status: number; body: Record<string, unknown> | null }> {
    let last: { status: number; body: Record<string, unknown> | null } = { status: 0, body: null };
    for (const method of clientAuths(doc)) {
      const form = new URLSearchParams({ grant_type: "authorization_code", ...params });
      const headers: Record<string, string> = {
        "content-type": "application/x-www-form-urlencoded",
        accept: "application/json",
      };
      if (method === "client_secret_basic") {
        const pair = [clientId, clientSecret].map(encodeURIComponent).join(":");
        headers.authorization = `Basic ${Buffer.from(pair).toString("base64")}`;
      } else {
        form.set("client_id", clientId);
        form.set("client_secret", clientSecret);
      }
      const res = await request(doc.token_endpoint, { method: "POST", headers, body: form.toString() });
      last = { status: res.status, body: parseObject(res.text) };
      const refused = last.status === 401 || last.body?.error === "invalid_client" || last.body?.error === "unauthorized_client";
      if (!refused) return last;
    }
    return last;
  }

  /** The claim from the ID token, or from userinfo where the provider keeps the token thin. */
  async function readClaim(
    doc: Discovery,
    claim: string,
    payload: JWTPayload,
    accessToken: unknown
  ): Promise<string | undefined> {
    let source: Record<string, unknown> = payload;
    if (source[claim] === undefined && isHttps(doc.userinfo_endpoint) && typeof accessToken === "string") {
      try {
        const res = await request(doc.userinfo_endpoint, {
          headers: { authorization: `Bearer ${accessToken}`, accept: "application/json" },
        });
        const info = succeeded(res) ? parseObject(res.text) : null;
        // Another person's record must never answer for this one.
        if (info && info.sub === payload.sub) source = info;
      } catch {
        // Fail soft, as a missing claim does.
      }
    }
    // These providers can let people sign up with any address, and this value
    // selects whose data they see. Unverified means no value.
    if (claim === "email" && source.email_verified !== true && source.email_verified !== "true") return undefined;
    const value = source[claim];
    return typeof value === "string" && value ? value : undefined;
  }

  return {
    kind,

    async initiate(creds, ctx) {
      const { clientId, issuer, identityClaim, hostedDomain } = cfg(creds);
      const doc = await discover(issuer);
      const state = base64url(randomBytes(24));
      const nonce = base64url(randomBytes(24));
      const codeVerifier = base64url(randomBytes(48));
      const url = new URL(doc.authorization_endpoint);
      const params = {
        client_id: clientId,
        response_type: "code",
        redirect_uri: ctx.redirectUri,
        // Without a claim, only the opaque subject is asked for (ADR-0018).
        scope: identityClaim ? "openid profile email" : "openid",
        state,
        nonce,
        code_challenge: base64url(createHash("sha256").update(codeVerifier).digest()),
        code_challenge_method: "S256",
        ...(kind === "google" && hostedDomain ? { hd: hostedDomain } : {}),
      };
      for (const [name, value] of Object.entries(params)) url.searchParams.set(name, value);
      return {
        authorizationUrl: url.toString(),
        transient: { state, nonce, codeVerifier, redirectUri: ctx.redirectUri },
      };
    },

    async handleCallback(creds, params, transient) {
      if (!params.state || params.state !== transient.state) {
        throw new SsoCallbackError("state mismatch");
      }
      if (!creds.clientSecret) throw new SsoCallbackError("missing client secret");
      const { clientId, issuer, identityClaim, hostedDomain } = cfg(creds);
      let payload: JWTPayload;
      let doc: Discovery;
      let accessToken: unknown;
      try {
        doc = await discover(issuer);
        const token = await exchange(doc, clientId, creds.clientSecret, {
          code: params.code,
          redirect_uri: transient.redirectUri,
          code_verifier: transient.codeVerifier,
        });
        if (token.status < 200 || token.status >= 300) {
          throw new SsoCallbackError(`token exchange failed (${token.status})`);
        }
        if (typeof token.body?.id_token !== "string") {
          throw new SsoCallbackError("token response missing id_token");
        }
        accessToken = token.body.access_token;
        ({ payload } = await jwtVerify(token.body.id_token, keysFor(doc.jwks_uri), {
          issuer: doc.issuer,
          audience: clientId,
          algorithms: ALGORITHMS,
          requiredClaims: ["exp", "sub"],
          clockTolerance: 30,
        }));
      } catch (err) {
        if (err instanceof SsoCallbackError) throw err;
        throw new SsoCallbackError(`sign-in could not be verified: ${(err as Error).message}`);
      }
      if (payload.nonce !== transient.nonce) throw new SsoCallbackError("nonce mismatch");
      if (payload.azp !== undefined && payload.azp !== clientId) {
        throw new SsoCallbackError("id_token issued to another client");
      }
      if (!payload.sub) throw new SsoCallbackError("id_token missing sub");
      // `hd` in the request only preselects an account; this is the real check.
      if (
        kind === "google" &&
        (!hostedDomain || typeof payload.hd !== "string" || payload.hd.toLowerCase() !== hostedDomain)
      ) {
        throw new SsoCallbackError("this account is not in the allowed Google Workspace domain");
      }
      const value = identityClaim ? await readClaim(doc, identityClaim, payload, accessToken) : undefined;
      return { subjectId: payload.sub, ...(value ? { identityClaimValue: value } : {}) };
    },

    /**
     * Spends an invalid code on purpose. A provider checks the client first, so
     * the answer tells the two apart: "bad code" means the ID and the secret are
     * right, "bad client" means they are not. Nobody signs in.
     */
    async validate(creds) {
      const { clientId, issuer } = cfg(creds);
      if (!creds.clientSecret) return { ok: false, error: "Client secret is required." };
      try {
        const doc = await discover(issuer, true);
        const { status, body } = await exchange(doc, clientId, creds.clientSecret, {
          code: "ciele-connection-check",
          redirect_uri: "https://ciele.app/connection-check",
          code_verifier: base64url(randomBytes(48)),
        });
        if (body?.error === "invalid_grant" || body?.error === "redirect_uri_mismatch") return { ok: true };
        const refused = ["invalid_client", "unauthorized_client", "access_denied"].includes(String(body?.error));
        if (refused || status === 401) {
          return { ok: false, error: "The provider refused the client ID or the client secret." };
        }
        return { ok: false, error: `The provider answered HTTP ${status} and did not confirm the credentials.` };
      } catch (err) {
        return {
          ok: false,
          error: err instanceof SsoCallbackError ? err.message : `Could not reach the provider: ${(err as Error).message}`,
        };
      }
    },
  };
}
