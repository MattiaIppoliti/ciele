import { revalidatePath, revalidateTag, unstable_cache, updateTag } from "next/cache";
import {
  allowsEveryWebsite,
  originAllowed,
  type Conversation,
  type ConversationMetadata,
  type ConversationSubject,
  type Publication,
} from "@agent-hub/core";
import { isSupabaseConfigured, type Db } from "@agent-hub/db";
import { getDemoDb } from "@/lib/demo/db";
import { getServiceRoleDb } from "@/lib/service-db";
import { SSO_GATE_COOKIE, gateForOrg, type SsoGatePayload } from "@/lib/sso";

/**
 * Db for the public widget routes: service-role client (bypasses RLS,
 * these routes only ever expose data that belongs to a Publication).
 * Falls back to the anon key (read-mostly) and to the demo store. The same
 * singleton as `getServiceRoleDb`: the client is env-configured and stateless
 * (no cookies), so one instance serves every request.
 */
export function getWidgetDb(): Db {
  return getServiceRoleDb();
}

const publicationTag = (assistantId: string) => `publication:${assistantId}`;

/**
 * The Publication lookup every widget surface goes through. Publications
 * are immutable and "which one is latest" changes only through Publish,
 * so the result is cached (tagged per assistant) and invalidated by
 * invalidatePublication() at the moment of Publish, the widget still
 * always serves the latest Publication, without a Postgres round-trip on
 * every request. The TTL is only a backstop.
 *
 * Demo/mock mode bypasses the cache: the offline suite and the zero-config
 * demo (ADR-0003) rely on deterministic in-memory reads. The Widget page is
 * then cached with no tag, so Publish expires it by path (expireDemoPage).
 */
export async function getLatestPublicationCached(
  assistantId: string
): Promise<Publication | null> {
  if (!isSupabaseConfigured()) {
    return getDemoDb().getLatestPublication(assistantId);
  }
  return unstable_cache(
    () => getWidgetDb().getLatestPublication(assistantId),
    ["publication", assistantId],
    { revalidate: 60 * 60 * 24, tags: [publicationTag(assistantId)] }
  )();
}

/** Without Supabase the static Widget page carries no Publication tag. */
function expireDemoPage(assistantId: string) {
  if (!isSupabaseConfigured()) revalidatePath(`/widget/${assistantId}`);
}

/**
 * Called by the Publish/Republish actions (updateTag is server-action-only
 * and gives read-your-own-writes: the new version is live immediately).
 * The tag scheme is private to this module, callers only know "a new
 * Publication exists for this assistant".
 */
export function invalidatePublication(assistantId: string) {
  updateTag(publicationTag(assistantId));
  expireDemoPage(assistantId);
}

/**
 * The Route Handler twin (#623): `updateTag` is Server-Action-only, so the
 * /api/v1 publish endpoints expire the tag through `revalidateTag`. The next
 * widget read must fetch the new Publication rather than serve a stale one.
 * This is best-effort: outside a request scope (unit tests) Next throws, and
 * cache freshness must never fail the mutation that already committed.
 */
export function invalidatePublicationFromRoute(assistantId: string) {
  try {
    revalidateTag(publicationTag(assistantId), { expire: 0 });
    expireDemoPage(assistantId);
  } catch {
    // outside a Next request scope
  }
}

/** Everything a widget endpoint starts from once the Publication resolves. */
export interface WidgetContext {
  db: Db;
  assistantId: string;
  /** The snapshot the widget serves, never the live assistant row. */
  publication: Publication;
  /** CORS headers honoring the published allowed-domains list. */
  cors: HeadersInit;
}

/**
 * The shared entrypoint of every public widget route: resolves the latest
 * Publication for the assistant and derives the CORS headers from its
 * allowed domains. Returns a uniform 404 Response when the assistant was
 * never published, and a 403 when the request names a website the allowed
 * domains do not cover; callers pass either straight through.
 */
export async function resolveWidgetContext(
  request: { headers: Headers },
  params: Promise<{ assistantId: string }>
): Promise<WidgetContext | Response> {
  const { assistantId } = await params;
  const origin = request.headers.get("origin");
  const db = getWidgetDb();
  const publication = await getLatestPublicationCached(assistantId);
  if (!publication) {
    return Response.json(
      { error: "not_published" },
      { status: 404, headers: widgetCors(origin, []) }
    );
  }
  const { allowedDomains } = publication.config.assistant;
  if (!widgetOriginPermitted(request.headers, allowedDomains)) {
    return originNotAllowed(origin);
  }
  return {
    db,
    assistantId,
    publication,
    cors: widgetCors(origin, allowedDomains),
  };
}

/**
 * Whether `address` (an origin or a URL) is this deployment itself, as far as
 * the request can say: the host the request was sent to, or the one a proxy
 * forwarded it for.
 */
function ownAddress(headers: Headers, address: string): boolean {
  let host: string;
  try {
    host = new URL(address).host;
  } catch {
    return false;
  }
  return host === headers.get("host") || host === headers.get("x-forwarded-host");
}

/**
 * The origin half of the allowed-domains rule, for every widget route.
 *
 * The Widget is an iframe served from this deployment, so its own requests
 * are same-origin, and which website may hold that iframe is decided by the
 * page's `frame-ancestors` policy (`lib/widget-frame-policy.ts`), the one
 * control an embedding page cannot talk its way around. What reaches a route
 * with a foreign `Origin` is something else: the launcher script reading the
 * config from the host page, or a page calling these endpoints directly. The
 * CORS headers alone only stop that page reading the answer; the turn still
 * ran, on the customer's model budget. So a foreign origin the list does not
 * cover is refused here, before the route does anything.
 *
 * No `Origin` at all is not a browser on another website (a same-origin GET,
 * a server, a command line), and no header stops those, so they pass.
 * `Sec-Fetch-Site` is set by the browser and cannot be written by a page.
 */
export function widgetOriginPermitted(
  headers: Headers,
  allowedDomains: string[] | undefined
): boolean {
  if (allowsEveryWebsite(allowedDomains)) return true;
  const origin = headers.get("origin");
  if (origin === null) return true;
  if (headers.get("sec-fetch-site") === "same-origin") return true;
  if (ownAddress(headers, origin)) return true;
  return originAllowed(origin, allowedDomains);
}

/**
 * The refusal for a website outside the allowed domains. Unlike every other
 * widget answer to such a site it is readable from it (the origin is echoed):
 * it carries nothing but the reason, and the launcher needs the reason to
 * take itself off a page it will never work on.
 */
function originNotAllowed(origin: string | null): Response {
  return Response.json(
    { error: "origin_not_allowed" },
    { status: 403, headers: widgetCors(origin, []) }
  );
}

/**
 * The same rule for the page the launcher says it runs on (`pageUrl`, the
 * `?u=` it put on the iframe). The claim is the embedding script's own, so
 * this refuses an honest launcher on an unlisted website and nothing else; a
 * hand-written iframe that sends no claim is the frame policy's to stop. A
 * turn is refused only when the page is known: no claim, or one that is not a
 * URL, passes. So does `about:` and `blob:`, the address of a frame the
 * website filled itself (a `srcdoc` block in a page builder). It names no
 * website, the frame policy already judged the website it inherits from, and
 * leaving the claim out would pass anyway.
 */
export function requireAllowedPage(
  ctx: WidgetContext,
  request: { headers: Headers },
  pageUrl: unknown
): Response | null {
  const { allowedDomains } = ctx.publication.config.assistant;
  if (allowsEveryWebsite(allowedDomains)) return null;
  if (typeof pageUrl !== "string" || !URL.canParse(pageUrl)) return null;
  if (["about:", "blob:"].includes(new URL(pageUrl).protocol)) return null;
  if (ownAddress(request.headers, pageUrl)) return null;
  if (originAllowed(pageUrl, allowedDomains)) return null;
  return originNotAllowed(request.headers.get("origin"));
}

/** A conversation subject reference: who a request claims to speak for. */
export interface SubjectRef {
  type: ConversationSubject;
  id: string;
}

/** Who a widget request speaks for, see {@link widgetSubject}. */
export interface WidgetSubject extends SubjectRef {
  /** The verified gate payload when type === "sso" (identity claim included). */
  gate: SsoGatePayload | null;
}

/**
 * Resolve the subject a widget request speaks for (#662): a valid SSO gate
 * for the assistant's Organization replaces the client-generated visitor id
 * with the verified OIDC subject, the gate is authoritative and cannot be
 * spoofed or overridden by request-body values. Without a gate, the visitor
 * id stands as before.
 */
export function widgetSubject(
  request: { cookies: { get(name: string): { value: string } | undefined } },
  organizationId: string,
  visitorId: string
): WidgetSubject {
  const gate = gateForOrg(
    request.cookies.get(SSO_GATE_COOKIE)?.value,
    organizationId
  );
  return gate
    ? { type: "sso", id: gate.subjectId, gate }
    : { type: "visitor", id: visitorId, gate: null };
}

/**
 * Adds the verified identity claim to the session context a new Conversation
 * is created with, so the Inbox and the template variables can show who was
 * signed in. It comes from the sealed gate, never from the client. Every route
 * that can open a Conversation adds it, because it is written only then.
 */
export function addIdentityClaim(metadata: ConversationMetadata, subject: WidgetSubject): void {
  const claim = subject.gate?.claim;
  if (!claim) return;
  metadata.ssoClaimName = claim.name;
  metadata.ssoClaimValue = claim.value;
  if (claim.name === "email" && !metadata.userEmail) metadata.userEmail = claim.value;
}

/**
 * The sign-in gate for the routes that only need a yes or no: the same
 * `sign_in_required` answer the chat route gives when an enforced Assistant is
 * asked by someone with no valid gate cookie, or null when the request may
 * go on.
 */
export function requireWidgetGate(
  ctx: WidgetContext,
  request: Parameters<typeof widgetSubject>[0]
): Response | null {
  const { assistant } = ctx.publication.config;
  if (!assistant.requireSignIn) return null;
  if (widgetSubject(request, assistant.organizationId, "").gate) return null;
  return Response.json(
    { error: "sign_in_required" },
    { status: 401, headers: ctx.cors }
  );
}

/**
 * Conversation ownership on the widget surface: the conversation must belong
 * to this assistant AND to this exact subject (type + id), an anonymous
 * visitor can never claim an SSO conversation by guessing its subject id.
 */
export function subjectOwnsConversation(
  conversation: Conversation | null,
  assistantId: string,
  subject: SubjectRef
): conversation is Conversation {
  return (
    conversation !== null &&
    conversation.assistantId === assistantId &&
    conversation.subjectType === subject.type &&
    conversation.subjectId === subject.id &&
    subject.id !== ""
  );
}

/** The uniform CORS preflight handler every widget route re-exports. */
export async function widgetOptions(request: { headers: Headers }) {
  return new Response(null, {
    status: 204,
    headers: widgetCors(request.headers.get("origin"), []),
  });
}

/** CORS headers for widget endpoints, honoring the allowed-domains list. */
export function widgetCors(
  origin: string | null,
  allowedDomains: string[] | undefined
): HeadersInit {
  const allowed =
    allowsEveryWebsite(allowedDomains) ||
    (origin !== null && originAllowed(origin, allowedDomains));
  return {
    "Access-Control-Allow-Origin": allowed ? (origin ?? "*") : "null",
    "Access-Control-Allow-Methods": "GET, POST, DELETE, OPTIONS",
    "Access-Control-Allow-Headers": "Content-Type",
  };
}
