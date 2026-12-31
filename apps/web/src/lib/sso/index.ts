import type { SsoProviderKind } from "@agent-hub/core";
import { entraProvider } from "./entra";
import { createOidcProvider } from "./oidc";
import type { SsoProvider } from "./types";

export {
  SSO_GATE_COOKIE,
  sealGate,
  isGateValidForOrg,
  gateForOrg,
  type SsoGatePayload,
} from "./session";

/** Every provider kind the URL space accepts (one source of truth for the routes). */
const SSO_PROVIDER_KINDS: readonly SsoProviderKind[] = [
  "entra",
  "okta",
  "auth0",
  "google",
  "clerk",
  "oidc",
  "workos",
];

export function isKnownProviderKind(value: string): value is SsoProviderKind {
  return (SSO_PROVIDER_KINDS as readonly string[]).includes(value);
}

/** Providers with a shipped adapter. WorkOS is contract-ready, not built. */
const PROVIDERS: Partial<Record<SsoProviderKind, SsoProvider>> = {
  entra: entraProvider,
  okta: createOidcProvider("okta"),
  auth0: createOidcProvider("auth0"),
  google: createOidcProvider("google"),
  clerk: createOidcProvider("clerk"),
  oidc: createOidcProvider("oidc"),
};

/** The adapter for a provider kind, or `null` when it isn't built yet. */
export function getSsoProvider(kind: SsoProviderKind): SsoProvider | null {
  return PROVIDERS[kind] ?? null;
}
