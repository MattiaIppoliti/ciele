import type { OidcSsoConfig, SsoConnectionConfig, SsoProviderKind } from "./types";

/**
 * The identity providers a Member can connect for Visitor sign-in. Everything
 * but Entra runs on one OpenID Connect adapter; WorkOS is in the vocabulary but
 * has no adapter, so it is not listed here.
 */
export const SSO_PROVIDER_LABELS = {
  entra: "Microsoft Entra ID",
  okta: "Okta",
  auth0: "Auth0",
  google: "Google Workspace",
  clerk: "Clerk",
  oidc: "Other OpenID Connect provider",
} as const satisfies Partial<Record<SsoProviderKind, string>>;

export type AvailableSsoProvider = keyof typeof SSO_PROVIDER_LABELS;
export type OidcSsoProvider = Exclude<AvailableSsoProvider, "entra">;

export function isAvailableSsoProvider(value: string): value is AvailableSsoProvider {
  return Object.hasOwn(SSO_PROVIDER_LABELS, value);
}

export const GOOGLE_ISSUER = "https://accounts.google.com";
const DISCOVERY_SUFFIX = /\/\.well-known\/(openid-configuration|oauth-authorization-server)$/;
const DOMAIN = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/;
const CONSUMER_GOOGLE_DOMAINS = new Set(["gmail.com", "googlemail.com"]);

/** Two spellings of one issuer: Auth0's carries a trailing slash, Okta's does not. */
export const trimIssuer = (issuer: string): string => issuer.replace(/\/+$/, "");

export type OidcConfigResult =
  | { ok: true; config: OidcSsoConfig }
  | { ok: false; error: string };

/**
 * What a Member typed → the config that is stored. A bare domain is accepted,
 * and so is the address of the discovery document. The host itself is checked
 * against the egress policy at every request, not here.
 */
export function oidcSsoConfig(
  provider: OidcSsoProvider,
  input: { clientId: string; issuer?: string; hostedDomain?: string; identityClaim?: string }
): OidcConfigResult {
  const base = {
    clientId: input.clientId,
    ...(input.identityClaim ? { identityClaim: input.identityClaim } : {}),
  };
  if (provider === "google") {
    const hostedDomain = (input.hostedDomain ?? "").trim().toLowerCase().replace(/^@/, "");
    if (!DOMAIN.test(hostedDomain)) {
      return { ok: false, error: "Enter your Google Workspace domain, for example acme.com" };
    }
    if (CONSUMER_GOOGLE_DOMAINS.has(hostedDomain)) {
      return { ok: false, error: "Enter a Google Workspace domain, not a personal Gmail one" };
    }
    return { ok: true, config: { ...base, issuer: GOOGLE_ISSUER, hostedDomain } };
  }
  const raw = (input.issuer ?? "").trim();
  let url: URL;
  try {
    url = new URL(raw.includes("://") ? raw : `https://${raw}`);
  } catch {
    return { ok: false, error: "Enter the provider's domain or issuer URL" };
  }
  if (url.protocol !== "https:" || url.username || url.password || url.search || url.hash) {
    return { ok: false, error: "The issuer URL must be a plain https address" };
  }
  // Without the Workspace domain check, this issuer admits any Google account.
  if (url.hostname === new URL(GOOGLE_ISSUER).hostname) {
    return { ok: false, error: "For Google accounts, choose Google Workspace as the provider" };
  }
  const issuer = trimIssuer(url.origin + trimIssuer(url.pathname).replace(DISCOVERY_SUFFIX, ""));
  return { ok: true, config: { ...base, issuer } };
}

export function isOidcSsoConfig(config: SsoConnectionConfig): config is OidcSsoConfig {
  return "issuer" in config;
}
