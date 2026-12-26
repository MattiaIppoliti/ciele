/**
 * Which websites may put the Widget page in a frame: the enforcing half of an
 * Assistant's allowed domains.
 *
 * The Widget is an iframe served from this deployment, so everything it sends
 * afterwards is same-origin and says nothing about the page around it. The one
 * moment a browser applies a rule about that page is when it loads the frame,
 * and the rule it applies is the `frame-ancestors` directive on the response.
 * An embedding page cannot remove, forge or opt out of it, which is what the
 * CORS headers on the widget routes never were: those were the whole
 * enforcement before, and they are read only for cross-origin calls, which the
 * Widget does not make.
 *
 * The page itself is static per Publication, so the header cannot come from
 * the render. The middleware adds it, and this module is where it learns the
 * list. It is imported by the middleware, so it imports nothing that needs
 * Node: the list is read over HTTP.
 *
 * - With Supabase, one PostgREST read of the latest Publication, selecting
 *   the list alone.
 * - In the demo (no Supabase) the store lives in the server process, which
 *   the middleware cannot reach, so it asks this deployment's own
 *   `/api/widget/{id}/frame-policy`.
 *
 * The page waits for the lookup, so each answer is kept in memory for
 * `CACHE_MS`, per Assistant. A new Publish is therefore in force after at most
 * that long, in every instance of the server.
 *
 * A lookup that fails sends the last policy this instance read, however old,
 * and no policy when it has read none. The alternative, refusing every frame,
 * would take the Widget off every customer's website whenever the database
 * is slow, and most Assistants list no domain at all. The failure is logged.
 * Until a lookup succeeds, an unlisted website can then frame the page, and
 * the origin check on the widget routes does not catch it: the framed page's
 * own requests are same-origin.
 */
import { widgetFrameAncestors } from "@agent-hub/core/allowed-domains";
import { internalApiOrigin } from "@/lib/internal-origin";

/** `/widget/{assistantId}`, the only page customers embed. */
const WIDGET_PAGE = /^\/widget\/([^/]+)\/?$/;

/** An id is a short token; anything else names no Assistant and is not looked up. */
const ASSISTANT_ID = /^[A-Za-z0-9_-]{1,100}$/;

/** The page's first byte waits for the lookup, so a slow database costs a Visitor at most this. */
const LOOKUP_TIMEOUT_MS = 800;

/** How long one answer is used before the list is read again. The publishing docs state it. */
export const CACHE_MS = 60_000;
/** After a failed read, how long the last answer is used before the next try. */
const RETRY_MS = 10_000;
/** Assistants remembered at once; the one read longest ago makes room. */
export const CACHE_MAX_ENTRIES = 1000;

const policies = new Map<string, { policy: string | null; freshUntil: number }>();
let missingKeyLogged = false;

function remember(assistantId: string, policy: string | null, forMs: number): void {
  policies.delete(assistantId);
  policies.set(assistantId, { policy, freshUntil: Date.now() + forMs });
  if (policies.size > CACHE_MAX_ENTRIES) policies.delete(policies.keys().next().value!);
}

/** Forgets every answer, for the tests. */
export function resetWidgetFramePolicies(): void {
  policies.clear();
  missingKeyLogged = false;
}

/** The Assistant a Widget page request is for, or null for any other path. */
export function widgetPageAssistantId(pathname: string): string | null {
  const match = WIDGET_PAGE.exec(pathname);
  if (!match) return null;
  let id: string;
  try {
    id = decodeURIComponent(match[1]);
  } catch {
    return null;
  }
  return ASSISTANT_ID.test(id) ? id : null;
}

/** Every variable the lookup reads. */
export interface FramePolicyEnv {
  NEXT_PUBLIC_SUPABASE_URL?: string;
  NEXT_PUBLIC_SUPABASE_ANON_KEY?: string;
  SUPABASE_SERVICE_ROLE_KEY?: string;
  CIELE_INTERNAL_API_ORIGIN?: string;
  CIELE_PUBLIC_ORIGIN?: string;
  NEXT_PUBLIC_APP_URL?: string;
  VERCEL_URL?: string;
  VERCEL_ENV?: string;
  PORT?: string;
}

/**
 * The variables from `process.env`, each read by name: an Edge bundle is only
 * guaranteed the variables it names (the same reason as `rustRoutingEnv`).
 */
export function framePolicyEnv(): FramePolicyEnv {
  return {
    NEXT_PUBLIC_SUPABASE_URL: process.env.NEXT_PUBLIC_SUPABASE_URL,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    SUPABASE_SERVICE_ROLE_KEY: process.env.SUPABASE_SERVICE_ROLE_KEY,
    CIELE_INTERNAL_API_ORIGIN: process.env.CIELE_INTERNAL_API_ORIGIN,
    CIELE_PUBLIC_ORIGIN: process.env.CIELE_PUBLIC_ORIGIN,
    NEXT_PUBLIC_APP_URL: process.env.NEXT_PUBLIC_APP_URL,
    VERCEL_URL: process.env.VERCEL_URL,
    VERCEL_ENV: process.env.VERCEL_ENV,
    PORT: process.env.PORT,
  };
}

type Fetch = (input: string, init?: RequestInit) => Promise<Response>;

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : [];
}

/** The latest Publication's list, straight from PostgREST. */
async function fromSupabase(assistantId: string, env: FramePolicyEnv, fetchImpl: Fetch): Promise<string[]> {
  // The same key order as `getServiceRoleDb`: Publications are not readable
  // with the anon key, so without the service key this finds none and every
  // list reads as empty. Nothing fails then, so say it, once.
  if (!env.SUPABASE_SERVICE_ROLE_KEY && !missingKeyLogged) {
    missingKeyLogged = true;
    console.error(
      "[widget] SUPABASE_SERVICE_ROLE_KEY is not set where the middleware runs: allowed domains cannot be read, so any website can show the Widget."
    );
  }
  const key = env.SUPABASE_SERVICE_ROLE_KEY ?? env.NEXT_PUBLIC_SUPABASE_ANON_KEY ?? "";
  const url =
    `${(env.NEXT_PUBLIC_SUPABASE_URL ?? "").replace(/\/+$/, "")}/rest/v1/publications` +
    `?select=domains:config->assistant->allowedDomains` +
    `&assistant_id=eq.${encodeURIComponent(assistantId)}&order=version.desc&limit=1`;
  const response = await fetchImpl(url, {
    headers: { apikey: key, authorization: `Bearer ${key}`, accept: "application/json" },
    cache: "no-store",
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`publications read answered ${response.status}`);
  const rows = (await response.json()) as Array<{ domains?: unknown }>;
  // No row: never published, or unpublished. The page says so to anyone.
  return strings(rows[0]?.domains);
}

/** The demo store's list, through this deployment's own route. */
async function fromThisDeployment(assistantId: string, env: FramePolicyEnv, fetchImpl: Fetch): Promise<string[]> {
  // Configuration or loopback, never the request's Host header: the middleware
  // must not be steered into fetching from a host the caller named.
  const url = `${internalApiOrigin({ ...env })}/api/widget/${encodeURIComponent(assistantId)}/frame-policy`;
  const response = await fetchImpl(url, {
    cache: "no-store",
    signal: AbortSignal.timeout(LOOKUP_TIMEOUT_MS),
  });
  if (!response.ok) throw new Error(`frame-policy answered ${response.status}`);
  return strings(((await response.json()) as { allowedDomains?: unknown }).allowedDomains);
}

/**
 * The `Content-Security-Policy` value for a request, or null when it gets
 * none: the path is not a Widget page, the Assistant lists no domain, or the
 * lookup failed with no earlier answer to use.
 */
export async function widgetFramePolicy(
  pathname: string,
  env: FramePolicyEnv,
  fetchImpl: Fetch = fetch
): Promise<string | null> {
  const assistantId = widgetPageAssistantId(pathname);
  if (!assistantId) return null;
  const known = policies.get(assistantId);
  if (known && Date.now() < known.freshUntil) return known.policy;
  try {
    const supabase = !!(env.NEXT_PUBLIC_SUPABASE_URL && env.NEXT_PUBLIC_SUPABASE_ANON_KEY);
    const allowedDomains = supabase
      ? await fromSupabase(assistantId, env, fetchImpl)
      : await fromThisDeployment(assistantId, env, fetchImpl);
    const sources = widgetFrameAncestors(allowedDomains);
    const policy = sources === null ? null : `frame-ancestors ${sources}`;
    remember(assistantId, policy, CACHE_MS);
    return policy;
  } catch (error) {
    console.error(
      `[widget] allowed domains of ${assistantId} could not be read, the page was served with ${
        known ? "the last frame policy read" : "no frame policy"
      }:`,
      error instanceof Error ? error.message : error
    );
    if (!known) return null;
    remember(assistantId, known.policy, RETRY_MS);
    return known.policy;
  }
}
