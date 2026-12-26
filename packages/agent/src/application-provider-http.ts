import { openSecret, type SelectedApplicationScope } from "@agent-hub/core";
import { egressFetch } from "./egress";
import { htmlToText } from "./extract";
import type {
  ApplicationConnector,
  ApplicationCredentials,
} from "./application-connectors";

const REQUEST_TIMEOUT_MS = 30_000;
const JSON_MAX_BYTES = 10 * 1024 * 1024;
/** Provider list pages consumed by one leased durable claim. */
/**
 * Whether an expired cursor may send a scan back to its start. A failed run
 * keeps its checkpoint, so refusing for good would strand the Import; without
 * any limit a cursor the provider never accepts would scan forever.
 */
export const mayRestartScan = (restartedAt: string | null) =>
  !restartedAt || Date.now() - Date.parse(restartedAt) > 3_600_000;

export const PROVIDER_PAGE_BUDGET = 5;

export interface ApplicationHttpResponse {
  status: number;
  ok: boolean;
  headers: Headers;
  text: string;
  bytes?: Uint8Array;
}

export type ApplicationHttpClient = (
  url: string,
  options: {
    method?: string;
    headers?: Record<string, string>;
    body?: string;
    maxResponseBytes?: number;
    maxRedirects?: number;
    /** `manual` returns the 3xx so the caller can vet the Location itself. */
    redirect?: "manual";
  }
) => Promise<ApplicationHttpResponse>;

export function observeHttpClient(
  delegate: ApplicationHttpClient,
  onProgress?: () => Promise<void>
) {
  let providerCalls = 0;
  let bytes = 0;
  return {
    client: (async (url, options) => {
      await onProgress?.();
      providerCalls += 1;
      const response = await delegate(url, options);
      bytes +=
        response.bytes?.byteLength ??
        new TextEncoder().encode(response.text).byteLength;
      return response;
    }) satisfies ApplicationHttpClient,
    metrics: () => ({ providerCalls, bytes }),
  };
}

export const defaultApplicationHttpClient: ApplicationHttpClient = async (
  url,
  options
) => {
  const { response } = await egressFetch(url, {
    method: options.method,
    headers: options.headers,
    body: options.body,
    timeoutMs: REQUEST_TIMEOUT_MS,
    maxResponseBytes: options.maxResponseBytes ?? JSON_MAX_BYTES,
    maxRedirects: options.maxRedirects ?? 0,
    redirect: options.redirect,
    allowHttp: false,
  });
  return response;
};

export class ApplicationAuthorizationError extends Error {
  readonly retryable = false;

  constructor(message = "Application authorization is no longer valid") {
    super(message);
    this.name = "ApplicationAuthorizationError";
  }
}

/**
 * HTTP 403: the token is valid, the item is not readable with it. Left
 * uncaught it still asks for reauthorization; a Connector that reads many
 * items catches it to skip just the one.
 */
export class ApplicationAccessDeniedError extends ApplicationAuthorizationError {
  constructor(message = "The provider refused access to this item") {
    super(message);
    this.name = "ApplicationAccessDeniedError";
  }
}

export class ApplicationRateLimitError extends Error {
  constructor(
    public readonly retryAfterMs: number,
    message = "Provider rate limit reached"
  ) {
    super(message);
    this.name = "ApplicationRateLimitError";
  }
}

/** Any other refusal, with its status for the Connector that can act on it. */
export class ApplicationHttpError extends Error {
  constructor(
    public readonly status: number,
    code: string | null = null
  ) {
    super(`Provider returned HTTP ${status}${code ? ` (${code})` : ""}`);
    this.name = "ApplicationHttpError";
  }
}

export function isApplicationHttpStatus(error: unknown, status: number): boolean {
  return error instanceof ApplicationHttpError && error.status === status;
}

export class ApplicationArtifactSkipError extends Error {}

export function applicationRetryAfterMs(headers: Headers): number {
  const raw = headers.get("retry-after")?.trim();
  // `Number("")` is 0: without the header, wait, or every retry is spent at once.
  if (!raw) return 60_000;
  const seconds = Number(raw);
  if (Number.isFinite(seconds) && seconds >= 0) return seconds * 1000;
  const date = Date.parse(raw);
  return Number.isFinite(date) ? Math.max(0, date - Date.now()) : 60_000;
}

export function trustedUrl(rawUrl: string, allowedHosts: string[]): string {
  const url = new URL(rawUrl);
  const host = url.hostname.toLowerCase();
  if (
    url.protocol !== "https:" ||
    !allowedHosts.some(
      (allowed) => host === allowed || host.endsWith(`.${allowed}`)
    )
  ) {
    throw new Error(`Connector refused an untrusted provider URL: ${host}`);
  }
  return url.toString();
}

export function optionalTrustedUrl(
  rawUrl: string,
  allowedHosts: string[]
): string | null {
  if (!rawUrl) return null;
  try {
    return trustedUrl(rawUrl, allowedHosts);
  } catch {
    return null;
  }
}

export function applicationCredentials(connection: {
  sealedCredentials: string;
}): ApplicationCredentials {
  const parsed = JSON.parse(
    openSecret(connection.sealedCredentials)
  ) as ApplicationCredentials;
  if (!parsed.accessToken) {
    throw new ApplicationAuthorizationError("Access token is missing");
  }
  return parsed;
}

/**
 * The provider's machine error code (`errorCode` for Salesforce, `error` for
 * OAuth-style bodies), and only when it is a bare identifier, so the message
 * that reaches an Alert never carries free text from the response.
 */
function providerErrorCode(text: string): string | null {
  try {
    const parsed: unknown = JSON.parse(text);
    const first = (Array.isArray(parsed) ? parsed[0] : parsed) as
      | Record<string, unknown>
      | undefined;
    const code = first?.errorCode ?? first?.error;
    return typeof code === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(code)
      ? code
      : null;
  } catch {
    return null;
  }
}

export async function applicationJsonRequest<T>(
  client: ApplicationHttpClient,
  url: string,
  accessToken: string,
  allowedHosts: string[],
  headers: Record<string, string> = {},
  request: { method?: string; body?: string } = {}
): Promise<T> {
  const response = await client(trustedUrl(url, allowedHosts), {
    ...request,
    headers: {
      accept: "application/json",
      authorization: `Bearer ${accessToken}`,
      ...headers,
    },
  });
  if (response.status === 401) throw new ApplicationAuthorizationError();
  if (response.status === 403) throw new ApplicationAccessDeniedError();
  if (response.status === 429) {
    throw new ApplicationRateLimitError(applicationRetryAfterMs(response.headers));
  }
  if (!response.ok) {
    throw new ApplicationHttpError(response.status, providerErrorCode(response.text));
  }
  try {
    return JSON.parse(response.text) as T;
  } catch {
    throw new Error("Provider returned invalid JSON");
  }
}

/**
 * A refreshed token whose response names no lifetime (Salesforce) is assumed
 * to live 15 minutes, the shortest session timeout a Salesforce org allows, so
 * it is renewed before any org setting can expire it.
 */
const UNKNOWN_TOKEN_LIFETIME_S = 15 * 60;

/** How one provider renews an access token. */
export interface ApplicationTokenRefresh {
  tokenUrl: string | ((current: ApplicationCredentials) => string);
  /** Hosts the token request may go to, matched like `trustedUrl`. */
  allowedHosts: string[] | ((current: ApplicationCredentials) => string[]);
  /** Request body encoding; RFC 6749 form encoding unless the provider wants JSON. */
  format?: "form" | "json";
  /** Where the client secret travels; the body unless the provider wants Basic. */
  clientAuth?: "body" | "basic";
}

function legacyTokenRefresh(
  provider: ApplicationConnector["provider"]
): ApplicationTokenRefresh {
  switch (provider) {
    case "google_drive":
      return {
        tokenUrl: "https://oauth2.googleapis.com/token",
        allowedHosts: ["oauth2.googleapis.com"],
      };
    case "onedrive":
    case "microsoft_mail":
      return MICROSOFT_TOKEN_REFRESH;
    case "slack":
      return {
        tokenUrl: "https://slack.com/api/oauth.v2.access",
        allowedHosts: ["slack.com"],
      };
    case "salesforce":
      return {
        tokenUrl: "https://login.salesforce.com/services/oauth2/token",
        allowedHosts: ["salesforce.com"],
      };
    default:
      return {
        tokenUrl: (current) => `${current.baseUrl?.replace(/\/$/, "")}/oauth_token.do`,
        allowedHosts: (current) => [new URL(current.baseUrl!).hostname],
      };
  }
}

/** Shared by every provider behind the Entra app registration. */
export const MICROSOFT_TOKEN_REFRESH: ApplicationTokenRefresh = {
  tokenUrl: (current) =>
    `https://login.microsoftonline.com/${current.tenantId ?? "organizations"}/oauth2/v2.0/token`,
  allowedHosts: ["login.microsoftonline.com"],
};

export async function refreshApplicationCredentials(
  provider: ApplicationConnector["provider"],
  current: ApplicationCredentials,
  client: ApplicationHttpClient,
  refresh: ApplicationTokenRefresh = legacyTokenRefresh(provider)
): Promise<{
  active: ApplicationCredentials;
  refreshed?: ApplicationCredentials;
}> {
  // No expiry and no refresh token is a token the provider never expires
  // (Slack without rotation). No expiry *with* a refresh token is Salesforce,
  // whose token responses omit expires_in: the lifetime is unknown, so refresh.
  const expiresAt = current.expiresAt
    ? new Date(current.expiresAt).getTime()
    : current.refreshToken
      ? 0
      : Infinity;
  if (expiresAt > Date.now() + 60_000) return { active: current };
  if (!current.refreshToken || !current.clientId) {
    throw new ApplicationAuthorizationError(
      "The provider must be connected again"
    );
  }
  const tokenUrl =
    current.tokenUrl ??
    (typeof refresh.tokenUrl === "function"
      ? refresh.tokenUrl(current)
      : refresh.tokenUrl);
  const allowedHosts =
    typeof refresh.allowedHosts === "function"
      ? refresh.allowedHosts(current)
      : refresh.allowedHosts;
  const json = refresh.format === "json";
  const basic = refresh.clientAuth === "basic";
  const fields: Record<string, string> = {
    grant_type: "refresh_token",
    refresh_token: current.refreshToken,
    ...(basic ? {} : { client_id: current.clientId }),
    ...(!basic && current.clientSecret ? { client_secret: current.clientSecret } : {}),
  };
  const response = await client(trustedUrl(tokenUrl, allowedHosts), {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": json ? "application/json" : "application/x-www-form-urlencoded",
      ...(basic
        ? {
            authorization: `Basic ${Buffer.from(
              `${current.clientId}:${current.clientSecret ?? ""}`
            ).toString("base64")}`,
          }
        : {}),
    },
    body: json ? JSON.stringify(fields) : new URLSearchParams(fields).toString(),
  });
  if (response.status === 429) {
    throw new ApplicationRateLimitError(applicationRetryAfterMs(response.headers));
  }
  // An outage at the token endpoint says nothing about the grant.
  if (response.status >= 500) {
    throw new Error(`Token refresh returned HTTP ${response.status}`);
  }
  if (!response.ok) {
    throw new ApplicationAuthorizationError("Token refresh failed");
  }
  const token = JSON.parse(response.text) as Record<string, unknown>;
  const accessToken = String(token.access_token ?? "");
  if (!accessToken) {
    throw new ApplicationAuthorizationError(
      "Token refresh returned no access token"
    );
  }
  const refreshed: ApplicationCredentials = {
    ...current,
    accessToken,
    refreshToken: String(token.refresh_token ?? current.refreshToken),
    expiresAt: new Date(
      Date.now() + Number(token.expires_in ?? UNKNOWN_TOKEN_LIFETIME_S) * 1000
    ).toISOString(),
    instanceUrl:
      String(token.instance_url ?? current.instanceUrl ?? "") || undefined,
    teamId: String(token.team_id ?? current.teamId ?? "") || undefined,
  };
  return { active: refreshed, refreshed };
}

/** The connection's credentials, refreshed when due; a refresh is persisted first. */
export async function openApplicationToken(
  provider: ApplicationConnector["provider"],
  connection: { sealedCredentials: string },
  client: ApplicationHttpClient,
  onRefreshed?: (credentials: ApplicationCredentials) => Promise<void>,
  refresh?: ApplicationTokenRefresh
): Promise<{ active: ApplicationCredentials; refreshed?: ApplicationCredentials }> {
  const token = await refreshApplicationCredentials(
    provider,
    applicationCredentials(connection),
    client,
    refresh
  );
  if (token.refreshed) await onRefreshed?.(token.refreshed);
  return token;
}

export async function normalizedApplicationText(value: string): Promise<string> {
  if (!/[<>]/.test(value)) return value.trim();
  return (await htmlToText(`<body>${value}</body>`)).text;
}

export function applicationContentStrings(value: unknown, key = ""): string[] {
  if (typeof value === "string") {
    return /(body|content|text|summary|description|answer|value)/i.test(key)
      ? [value]
      : [];
  }
  if (Array.isArray(value)) {
    return value.flatMap((item) => applicationContentStrings(item, key));
  }
  if (!value || typeof value !== "object") return [];
  return Object.entries(value as Record<string, unknown>).flatMap(
    ([childKey, item]) => applicationContentStrings(item, childKey)
  );
}

/** The scopes an Import reads, for providers configured by `scopeIds`. */
export function selectedApplicationScopes(applicationImport: {
  config: Record<string, unknown>;
}): SelectedApplicationScope[] {
  const scopes = applicationImport.config.selectedScopes as
    | SelectedApplicationScope[]
    | undefined;
  if (!scopes?.length) throw new Error("Select at least one item to import");
  return scopes;
}

export function applicationValueArray(
  value: unknown,
  ...keys: string[]
): Array<Record<string, unknown>> {
  if (!value || typeof value !== "object") return [];
  const record = value as Record<string, unknown>;
  for (const key of keys) {
    if (Array.isArray(record[key])) {
      return record[key] as Array<Record<string, unknown>>;
    }
  }
  return [];
}
