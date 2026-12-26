import { createServerClient } from "@supabase/ssr";
import { NextResponse, type NextRequest } from "next/server";
import { AUTH_HINT_COOKIE, authHintIsCurrent } from "@/lib/auth-hint";
import { failedLinkPath, signedInLoginDestination } from "@/lib/auth/links";
import { isSelfHosted, registrationOpen } from "@/lib/auth/registration";
import { isAppRoute, isMarketingPath } from "@/lib/console-routes";
import { DEMO_ANSWER_PATH, DEMO_ID_HEADER, DEMO_SURFACE_HEADER, DEMO_TURN_PATH, demoDecision } from "@/lib/demo/gate";
import { isPublicDemo } from "@/lib/demo/mode";
import { deviceHeaders } from "@/lib/device-label";
import { rustRewrite } from "@/lib/rust-routing";
import { isAuthCookie } from "@/lib/session-block";
import { parseStartPage, START_PAGE_COOKIE, START_PAGES } from "@/lib/start-page";
import { framePolicyEnv, widgetFramePolicy } from "@/lib/widget-frame-policy";

function marketingOrigin(): URL {
  const configured = process.env.CIELE_MARKETING_ORIGIN?.trim();
  return new URL(configured || "https://ciele.app");
}

function isLocalHost(hostname: string): boolean {
  return (
    hostname === "localhost" ||
    hostname.endsWith(".localhost") ||
    hostname === "127.0.0.1" ||
    hostname === "[::1]"
  );
}

function isMarketingHost(request: NextRequest): boolean {
  const hostname = request.nextUrl.hostname.toLowerCase();
  return (
    hostname === marketingOrigin().hostname.toLowerCase() ||
    isLocalHost(hostname)
  );
}

function marketingHomeRedirect(): NextResponse {
  return NextResponse.redirect(new URL("/home", marketingOrigin()), 307);
}

function anonymousRootResponse(request: NextRequest, onMarketingHost: boolean): NextResponse {
  const url = request.nextUrl.clone();
  url.search = "";
  if (onMarketingHost) {
    // Serve the public home at its canonical URL. A Member is sent
    // to their start page after their session has been validated.
    url.pathname = "/home";
    return NextResponse.rewrite(url);
  }
  url.pathname = "/login";
  return NextResponse.redirect(url);
}

/** Sign-in that comes back to the page that was asked for, query included. */
function loginRedirect(request: NextRequest): NextResponse {
  const url = request.nextUrl.clone();
  url.pathname = "/login";
  url.search = "";
  url.searchParams.set("next", request.nextUrl.pathname + request.nextUrl.search);
  return NextResponse.redirect(url);
}

/**
 * Console pages that only redirect. Answered here on a page load, because a
 * `redirect()` under a loading.tsx is streamed into the page and runs during
 * hydration, where it throws in the router instead of navigating. The pages
 * stay for client navigation. Temporary on purpose: a cached 308 would skip
 * the sign-in gate for a visitor who is signed out later.
 */
const MOVED_PAGES: Record<string, string> = {
  // No page of its own: every Settings link names a tab, so only a hand-edited
  // address lands here, and it used to get the public 404 instead of Settings.
  "/settings": "/settings/preferences",
  // The same for SETUP: only `/setup/<section>` is a page (the "choose an
  // Assistant" picker), and no single section is the obvious one to open.
  "/setup": "/assistants",
};

function movedPageRedirect(request: NextRequest): NextResponse | null {
  // The console's address opens on the page the person chose, query included:
  // a bookmarked Assistants search still names `/`.
  if (request.nextUrl.pathname === "/") {
    const url = request.nextUrl.clone();
    url.pathname = START_PAGES[parseStartPage(request.cookies.get(START_PAGE_COOKIE)?.value)].path;
    return NextResponse.redirect(url);
  }
  const target = Object.hasOwn(MOVED_PAGES, request.nextUrl.pathname)
    ? MOVED_PAGES[request.nextUrl.pathname]
    : null;
  if (!target) return null;
  const url = request.nextUrl.clone();
  url.pathname = target;
  url.search = "";
  return NextResponse.redirect(url);
}

/**
 * `/signup` where account creation is closed. Answered here for the reason
 * above: under its loading.tsx the page can only stream a 200 with a redirect
 * inside, and old links to it (crawlers, bookmarks) need a real one. The page
 * keeps the same decision for client navigation. The variables are read by
 * name because an Edge bundle is only guaranteed the ones it names.
 */
function closedSignupRedirect(request: NextRequest): NextResponse | null {
  if (request.nextUrl.pathname !== "/signup") return null;
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  const env = {
    CIELE_SELF_HOSTED: process.env.CIELE_SELF_HOSTED,
    DISABLE_SIGNUP: process.env.DISABLE_SIGNUP,
  };
  if (registrationOpen(env)) return null;
  const url = request.nextUrl.clone();
  url.search = "";
  // An install whose operator closed sign-up has no sales form to offer.
  url.pathname = isSelfHosted(env) ? "/login" : "/contact/sales";
  return NextResponse.redirect(url, isSelfHosted(env) ? 307 : 308);
}

// The whole `(marketing)` route group is public through `isMarketingPath`
// (pinned to the filesystem); these are the one-off public paths outside it.
const PUBLIC_PATHS = [
  // The component library and its pre-rendered, allowlisted UI source snapshots.
  /^\/components(?:\/|$)/,
  // Slack verifies its own raw-body signature; no browser session is present.
  /^\/api\/slack\/events$/,
  // Resend signs its raw body the same way.
  /^\/api\/email\/inbound$/,
  // Cron routes carry their own shared-secret bearer authentication. Vercel's
  // scheduler has no browser session, so the admin auth middleware must let
  // the request reach `withCronAuth` instead of redirecting it to /login.
  /^\/api\/cron(?:\/|$)/,
  // Checkout gates itself (see the route): an unknown plan or an edition with
  // no Stripe goes to sales, so a visitor must reach it before any sign-in.
  /^\/api\/ee\/stripe\/checkout$/,
  // The consent banner runs on the public site, so the visitors whose choice it
  // records are anonymous by definition; the route is its own trust boundary
  // (same-origin + size cap + schema check) and answers 204 regardless.
  /^\/api\/cookie-consent$/,
  /^\/login/,
  // The connection page authenticates itself and preserves returnTo and the
  // reconnect target through sign-in, including when opened in another browser.
  /^\/application-connect\/[^/]+$/,
  // Links from account emails land on /auth/confirm before any session
  // exists; /auth/reset sends a visitor with no session to /login/forgot.
  /^\/auth\//,
  // Open on a self-hosted install only; everywhere else it redirects to
  // /contact/sales (see app/signup/page.tsx). Public either way, so a
  // signed-out visitor reaches the form or the redirect.
  /^\/signup/,
  /^\/join\//,
  // (/contact is public through the `(marketing)` group, see the note above.)
  /^\/widget/,
  /^\/api\/widget/,
  // Widget SSO: anonymous visitors hit these to sign in with the org's IdP,
  // so they must NOT be bounced to the admin /login (the flow has its own
  // sealed-cookie session; see lib/sso).
  /^\/api\/sso\//,
  // The typed REST API and the hosted MCP endpoint authenticate themselves with
  // an org API key (`Authorization: Bearer ciele_sk_…`) and carry no browser
  // cookies, so the /login bounce below turned every `ciele` CLI and MCP request
  // into a 307 against a real deployment. `resolveApiKeyContext` is the whole
  // gate: it hashes the bearer secret, refuses a revoked key, and hands back an
  // org-pinned Db, so nothing here relies on the session middleware.
  //
  // Path-precise on purpose: cron is admitted explicitly above because every
  // cron route uses the shared-secret gate; future cookie-authenticated API
  // routes must not become public by accident.
  /^\/api\/v1(?:\/|$)/,
  /^\/api\/mcp(?:\/|$)/,
  // SEO discovery endpoints are public files on ciele.app and must remain
  // reachable to crawlers without an application session.
  /^\/(?:robots\.txt|sitemap\.xml|llms\.txt|opengraph-image(?:\.png)?)$/,
  /^\/api\/local-connector\/relay\/exchange$/,
  // The paired connector polls for inference jobs with its own bearer token
  // (no browser cookies); the route authenticates the device itself.
  /^\/api\/local-connector\/relay\/jobs$/,
  // Secret-free connector runtime for terminal self-service (curl | node).
  /^\/api\/local-connector\/runtime$/,
  // Secret-free install script for the one-command terminal connect flow.
  /^\/api\/local-connector\/install\/(?:sh|ps1)$/,
  // The self-host installer the download page hands out (curl | sh). Public by
  // definition, it names the open-source repo and generates nothing here.
  /^\/install\.sh$/,
];

/** What supabase-js keeps in the browser that asked for an account email. */
const CODE_VERIFIER_COOKIE = /^sb-.+-auth-token-code-verifier(\.\d+)?$/;

/** Does the request carry a Supabase session cookie at all? */
function hasSupabaseAuthCookie(request: NextRequest): boolean {
  return request.cookies.getAll().some(({ name }) => isAuthCookie(name));
}

/** Clear a stale signed-in hint on a response we know belongs to nobody. */
function signedOutHint(request: NextRequest, response: NextResponse) {
  if (!authHintIsCurrent(request.cookies.get(AUTH_HINT_COOKIE)?.value, false)) {
    response.cookies.delete({ name: AUTH_HINT_COOKIE, path: "/" });
  }
  return response;
}

/** Set on the first answer, so `/` leads to Ciele AI once and to the start page after. */
const DEMO_STARTED_COOKIE = "ciele_demo_started";

/** The public demo's perimeter: `lib/demo/gate.ts` decides, this answers. */
function publicDemoResponse(request: NextRequest): NextResponse {
  const started = request.cookies.has(DEMO_STARTED_COOKIE);
  const decision = demoDecision(request.method, request.nextUrl.pathname, started);
  let response: NextResponse;
  switch (decision.kind) {
    case "turn":
    case "answer": {
      const headers = new Headers(request.headers);
      headers.set(DEMO_SURFACE_HEADER, decision.surface);
      headers.set(DEMO_ID_HEADER, decision.id);
      response = NextResponse.rewrite(new URL(decision.kind === "turn" ? DEMO_TURN_PATH : DEMO_ANSWER_PATH, request.url), { request: { headers } });
      break;
    }
    case "redirect":
      response = NextResponse.redirect(new URL(decision.path, request.url));
      break;
    case "respond":
      response =
        decision.body === null
          ? new NextResponse(null, { status: decision.status })
          : NextResponse.json(decision.body, { status: decision.status });
      break;
    default:
      response = movedPageRedirect(request) ?? NextResponse.next();
  }
  // Sample data has no business in a search result beside the real site.
  response.headers.set("X-Robots-Tag", "noindex, nofollow");
  if (!started) {
    response.cookies.set(DEMO_STARTED_COOKIE, "1", { path: "/", sameSite: "lax", httpOnly: true });
  }
  return response;
}

/**
 * The Widget page's `frame-ancestors` policy, from its Assistant's allowed
 * domains (`lib/widget-frame-policy.ts`). Added here because the page is
 * static per Publication and cannot set a header of its own. Every other path
 * costs one failed pattern match, and the lookup runs beside the routing
 * rather than after it.
 *
 * Whatever the method: Next answers a form POST to the page with the page, so
 * a website that targets its iframe with a form would otherwise get it without
 * the policy.
 */
export async function middleware(request: NextRequest) {
  const [response, policy] = await Promise.all([
    route(request),
    widgetFramePolicy(request.nextUrl.pathname, framePolicyEnv()),
  ]);
  if (policy) response.headers.set("Content-Security-Policy", policy);
  return response;
}

async function route(request: NextRequest): Promise<NextResponse> {
  // A request the Rust service answers itself goes there before anything else
  // here runs: an /api/v1 endpoint of a listed operation (#1134), the hosted
  // MCP endpoint under CIELE_RUST_MCP=1 (#1135), a widget endpoint named in
  // CIELE_RUST_WIDGET_ROUTES (#1136). The service checks the key or serves the
  // public endpoint itself, and the route handler never starts. With the
  // variables unset this is null and every request reaches Next.js as before.
  const rust = rustRewrite(request.method, request.nextUrl);
  if (rust) return NextResponse.rewrite(rust);

  // Documentation is a separate app served at its own origin (apps/docs, see
  // #410). The legacy ciele.app/docs path is not a route here, without this it
  // hits the auth gate below and dead-ends at a 404, so send it (and any
  // subpath) to the canonical docs site. Runs first: before the auth gate, and
  // in demo mode too, so a typed /docs link never 404s.
  const docsPath = request.nextUrl.pathname;
  if (docsPath === "/docs" || docsPath.startsWith("/docs/")) {
    const docsOrigin =
      process.env.DOCS_ORIGIN?.replace(/\/$/, "") ?? "https://docs.ciele.app";
    const target = new URL(`${docsOrigin}${docsPath.slice("/docs".length) || "/"}`);
    target.search = request.nextUrl.search;
    return NextResponse.redirect(target, 307);
  }

  // The commercial website belongs to ciele.app. A clone can serve its
  // authenticated application and documentation without also presenting
  // Ciele's marketing pages on the clone's own domain. Keep localhost useful
  // for local development; production clones send every marketing route to
  // the canonical Ciele home. Set CIELE_MARKETING_ORIGIN for a branded fork.
  const { pathname } = request.nextUrl;
  const onMarketingHost =
    process.env.NODE_ENV !== "production" || isMarketingHost(request);
  if (
    process.env.NODE_ENV === "production" &&
    isMarketingPath(pathname) &&
    !onMarketingHost
  ) {
    return marketingHomeRedirect();
  }

  // Demo mode: no Supabase, no auth. The mock db hands out a session, so the
  // signed-in hint says so too, otherwise the marketing header would offer a
  // sign-in that means nothing here (see lib/auth-hint.ts).
  if (
    !process.env.NEXT_PUBLIC_SUPABASE_URL ||
    !process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY
  ) {
    const demo = isPublicDemo()
      ? publicDemoResponse(request)
      : movedPageRedirect(request) ?? NextResponse.next();
    if (!authHintIsCurrent(request.cookies.get(AUTH_HINT_COOKIE)?.value, true)) {
      demo.cookies.set(AUTH_HINT_COOKIE, "1", {
        path: "/",
        sameSite: "lax",
        httpOnly: false,
      });
    }
    return demo;
  }

  // An account email whose return address the auth service did not accept
  // comes back to the site root with its code (the service falls back to its
  // site URL). Hand the code to the route that exchanges it rather than
  // dropping it on the home page, where a recovery would silently go nowhere.
  // Only the code travels on: `/auth/confirm` picks the destination itself.
  // Without the verifier this browser kept when it asked for the email, the
  // exchange cannot succeed, so any other `?code=` is just a visit to the root.
  const emailCode =
    pathname === "/" && request.cookies.getAll().some(({ name }) => CODE_VERIFIER_COOKIE.test(name))
      ? request.nextUrl.searchParams.get("code")
      : null;
  if (emailCode) {
    const url = request.nextUrl.clone();
    url.pathname = "/auth/confirm";
    url.search = "";
    url.searchParams.set("code", emailCode);
    return NextResponse.redirect(url);
  }

  // The same fallback for a link that is used or expired carries an error
  // instead of a code. It gets the notice, not a home page that says nothing.
  if (pathname === "/" && request.nextUrl.searchParams.get("error_code") === "otp_expired") {
    return NextResponse.redirect(new URL(failedLinkPath("/"), request.nextUrl));
  }

  const closedSignup = closedSignupRedirect(request);
  if (closedSignup) return closedSignup;

  // An unknown path is public too, so it reaches the 404 page instead of a
  // /login redirect (see `isAppRoute`).
  const isPublic =
    !isAppRoute(pathname) ||
    isMarketingPath(pathname) ||
    PUBLIC_PATHS.some((re) => re.test(pathname));

  /**
   * Anonymous fast path (the first load of ciele.app).
   *
   * A visitor who has never signed in carries no Supabase auth cookie, so
   * there is nothing for `getClaims()` to validate, and everything below is
   * pure cost: constructing the Supabase client, and on a cold function the
   * JWKS fetch that validation needs, on the request that has to resolve
   * `/` to the right public entry before a single byte reaches the browser:
   * the marketing home on Ciele's site, or login on an application fork. That
   * network hop sat on the critical path of every first visit, and when
   * Supabase was slow to answer it, the first load hung rather than merely
   * being slow.
   *
   * Skipping it is not a weaker gate: no auth cookie means no session, which
   * is exactly what `getClaims()` would have concluded. The signed-out
   * branches below are reproduced here verbatim, hint included, so a stale
   * hint still self-corrects.
   */
  if (!hasSupabaseAuthCookie(request)) {
    if (!isPublic) {
      if (pathname === "/") {
        return signedOutHint(request, anonymousRootResponse(request, onMarketingHost));
      }
      return signedOutHint(request, loginRedirect(request));
    }
    return signedOutHint(request, NextResponse.next({ request }));
  }

  let response = NextResponse.next({ request });

  const supabase = createServerClient(
    process.env.NEXT_PUBLIC_SUPABASE_URL,
    process.env.NEXT_PUBLIC_SUPABASE_ANON_KEY,
    {
      global: { headers: deviceHeaders(request.headers) },
      cookies: {
        getAll() {
          return request.cookies.getAll();
        },
        setAll(cookiesToSet) {
          cookiesToSet.forEach(({ name, value }) =>
            request.cookies.set(name, value)
          );
          response = NextResponse.next({ request });
          cookiesToSet.forEach(({ name, value, options }) =>
            response.cookies.set(name, value, options)
          );
        },
      },
    }
  );

  // Validate the session JWT locally (with asymmetric signing keys the JWKS
  // is fetched once and cached) instead of a network auth.getUser() round
  // trip on every request. On projects still using a legacy symmetric JWT
  // secret, supabase-js transparently falls back to a server-side check,
  // never less correct, only faster. Expired sessions still refresh through
  // the cookie callbacks above.
  const { data } = await supabase.auth.getClaims();
  const user = data?.claims ?? null;

  /**
   * Mirror the validated claims into the signed-in hint (see lib/auth-hint.ts),
   * which is how the static marketing pages pick their header CTA. Written here
   * because this is where the session is already validated on every request, so
   * the hint self-corrects on expiry and sign-in/out needs no bookkeeping.
   *
   * Only ever written when it disagrees: a Set-Cookie header would stop a CDN
   * caching the prerendered marketing pages, which is the very thing the hint
   * exists to make possible.
   */
  const applyAuthHint = (res: NextResponse) => {
    if (authHintIsCurrent(request.cookies.get(AUTH_HINT_COOKIE)?.value, !!user)) {
      return res;
    }
    if (user) {
      res.cookies.set(AUTH_HINT_COOKIE, "1", {
        path: "/",
        sameSite: "lax",
        // Readable by the inline script by design, it carries no identity.
        httpOnly: false,
        secure: process.env.NODE_ENV === "production",
      });
    } else {
      res.cookies.delete({ name: AUTH_HINT_COOKIE, path: "/" });
    }
    return res;
  };

  if (!user && !isPublic) {
    if (pathname === "/") {
      return applyAuthHint(anonymousRootResponse(request, onMarketingHost));
    }
    return applyAuthHint(loginRedirect(request));
  }

  const signedInTo =
    user && pathname.startsWith("/login")
      ? signedInLoginDestination(request.nextUrl.searchParams)
      : null;
  if (signedInTo) {
    return applyAuthHint(NextResponse.redirect(new URL(signedInTo, request.nextUrl)));
  }

  const moved = movedPageRedirect(request);
  if (moved) {
    // getClaims() may have rotated the session: carry its cookies along.
    response.cookies.getAll().forEach((cookie) => moved.cookies.set(cookie));
    return applyAuthHint(moved);
  }

  return applyAuthHint(response);
}

export const config = {
  matcher: [
    "/((?!_next/static|_next/image|favicon.ico|widget.js|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico)$).*)",
  ],
};
