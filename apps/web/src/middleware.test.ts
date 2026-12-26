import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  getClaims: vi.fn(async () => ({ data: { claims: null } })),
  setAll: undefined as undefined | ((cookies: unknown[]) => void),
}));

vi.mock("@supabase/ssr", () => ({
  createServerClient: (
    _url: string,
    _key: string,
    options: { cookies: { setAll: (cookies: unknown[]) => void } },
  ) => {
    mocks.setAll = options.cookies.setAll;
    return { auth: { getClaims: mocks.getClaims } };
  },
}));

import { middleware } from "./middleware";

/**
 * A request that carries a Supabase session cookie. Only these reach the
 * claims check: a request without one is signed out by definition, and the
 * middleware answers it without touching Supabase (see the fast path there).
 */
function withSession(url: string) {
  const request = new NextRequest(url);
  request.cookies.set("sb-project-auth-token", "session-value");
  return request;
}

describe("middleware local connector relay", () => {
  it("lets Slack reach only its signature-authenticated event endpoint", async () => {
    const response = await middleware(new NextRequest("https://ciele.test/api/slack/events", { method: "POST" }));
    expect(response.headers.get("x-middleware-next")).toBe("1");
  });

  it("lets the mail provider reach only its signature-authenticated webhook", async () => {
    const open = await middleware(new NextRequest("https://ciele.test/api/email/inbound", { method: "POST" }));
    expect(open.headers.get("x-middleware-next")).toBe("1");
    const files = await middleware(new NextRequest("https://ciele.example.com/api/inbox/emails/m1/files/f1"));
    expect(files.headers.get("x-middleware-next")).toBeNull();
  });

  it("lets Vercel cron requests reach their bearer-authenticated routes", async () => {
    const response = await middleware(
      new NextRequest("https://ciele.test/api/cron/run-slack")
    );

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
  });
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://supabase.example.com");
    vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("allows a paired connector to exchange its one-time code without browser cookies", async () => {
    const response = await middleware(
      new NextRequest(
        "https://ciele.example.com/api/local-connector/relay/exchange",
        { method: "POST" }
      )
    );

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
  });

  it("lets the paired connector poll relay jobs without browser cookies", async () => {
    for (const method of ["POST", "PATCH"]) {
      const response = await middleware(
        new NextRequest(
          "https://ciele.example.com/api/local-connector/relay/jobs",
          { method }
        )
      );

      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("location")).toBeNull();
    }
  });

  it("serves the connector runtime without a browser session", async () => {
    const response = await middleware(
      new NextRequest(
        "https://ciele.example.com/api/local-connector/runtime",
        { method: "GET" }
      )
    );

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
  });

  it("serves the terminal install script without a browser session", async () => {
    for (const shell of ["sh", "ps1"]) {
      const response = await middleware(
        new NextRequest(
          `https://ciele.example.com/api/local-connector/install/${shell}`,
          { method: "GET" }
        )
      );

      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("location")).toBeNull();
    }
  });

  it("serves the self-host installer without a browser session", async () => {
    // `curl | sh` carries no cookies: behind the auth gate this would pipe a
    // login redirect into the visitor's shell.
    const response = await middleware(
      new NextRequest("https://ciele.example.com/install.sh", { method: "GET" })
    );

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
  });

  it("lets an anonymous visitor reach the widget SSO routes (not the admin login)", async () => {
    for (const path of [
      "/api/sso/entra/start?assistantId=a1",
      "/api/sso/entra/callback?code=c&state=s",
      "/api/sso/entra/logout",
    ]) {
      const response = await middleware(
        new NextRequest(`https://ciele.example.com${path}`)
      );
      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("location")).toBeNull();
    }
  });

  it("lets a signed-out visitor reach account recovery, an email link and an invitation", async () => {
    for (const path of [
      "/login/forgot",
      "/auth/confirm?code=abc&next=%2Fauth%2Freset",
      "/auth/confirm?token=abc&type=recovery",
      "/auth/reset",
      "/join/invite-link-for-tests",
    ]) {
      const response = await middleware(new NextRequest(`https://ciele.test${path}`));
      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("location")).toBeNull();
    }
  });

  it("hands an email code that came back to the root to the confirm route, and only the code", async () => {
    const request = new NextRequest(
      "https://ciele.test/?code=abc123&next=https%3A%2F%2Fevil.example"
    );
    request.cookies.set("sb-project-auth-token-code-verifier", "verifier");
    const response = await middleware(request);
    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe("https://ciele.test/auth/confirm?code=abc123");
    // A plain visit to the root is untouched.
    const plain = await middleware(new NextRequest("https://ciele.test/"));
    expect(plain.headers.get("location")).toBeNull();
  });

  it("serves the home page for a ?code= this browser never asked an email for", async () => {
    // A campaign or referral code: no verifier, so no exchange could succeed.
    const visitor = await middleware(new NextRequest("https://ciele.test/?code=SPRING"));
    expect(visitor.headers.get("location")).toBeNull();
    expect(visitor.headers.get("x-middleware-rewrite")).toBe("https://ciele.test/home");
    const member = await middleware(withSession("https://ciele.test/?code=SPRING"));
    expect(member.headers.get("location")).toBeNull();
  });

  it("answers a closed /signup with a real redirect, and opens it on a self-hosted install", async () => {
    const visit = (method = "GET") =>
      middleware(new NextRequest("https://ciele.test/signup?next=%2Fjoin%2Fabc", { method }));

    const hosted = await visit();
    expect(hosted.status).toBe(308);
    expect(hosted.headers.get("location")).toBe("https://ciele.test/contact/sales");

    vi.stubEnv("CIELE_SELF_HOSTED", "1");
    expect((await visit()).headers.get("x-middleware-next")).toBe("1");

    vi.stubEnv("DISABLE_SIGNUP", "true");
    const closed = await visit();
    expect(closed.status).toBe(307);
    expect(closed.headers.get("location")).toBe("https://ciele.test/login");
    // A form left open still gets the action's own refusal.
    expect((await visit("POST")).headers.get("x-middleware-next")).toBe("1");
  });

  it("keeps the recovery session on the reset page instead of sending it away", async () => {
    mocks.getClaims.mockResolvedValueOnce({ data: { claims: { sub: "user-1" } } } as never);
    const response = await middleware(withSession("https://ciele.test/auth/reset"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
  });

  it("shows a signed-in visitor the notice of a link that did not verify", async () => {
    const signedIn = (path: string) => {
      mocks.getClaims.mockResolvedValueOnce({ data: { claims: { sub: "user-1" } } } as never);
      return middleware(withSession(`https://ciele.test${path}`));
    };
    for (const path of [
      "/login/forgot?error=link&next=%2Fjoin%2Fabc",
      "/login/forgot?error=link",
      "/login?error=link&next=%2Fjoin%2Fabc",
    ]) {
      const response = await signedIn(path);
      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("location")).toBeNull();
    }
    const to = async (path: string) => (await signedIn(path)).headers.get("location");
    expect(await to("/login")).toBe("https://ciele.test/");
    expect(await to("/login?next=%2Fjoin%2Fabc")).toBe("https://ciele.test/join/abc");
    expect(await to("/login?next=https%3A%2F%2Fevil.example")).toBe("https://ciele.test/");
    expect(await to("/login/forgot?next=%2F%2Fevil.example")).toBe("https://ciele.test/");
  });

  it("gives a used link that came back to the root the same notice", async () => {
    const path = "/?error=access_denied&error_code=otp_expired&error_description=x";
    for (const request of [
      new NextRequest(`https://ciele.test${path}`),
      withSession(`https://ciele.test${path}`),
    ]) {
      const response = await middleware(request);
      expect(response.headers.get("location")).toBe("https://ciele.test/login?error=link");
    }
  });

  it("serves the marketing home at the root without a redirect", async () => {
    const response = await middleware(
      new NextRequest("https://ciele.example.com/")
    );

    expect(response.status).toBe(200);
    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-rewrite")).toBe(
      "https://ciele.example.com/home"
    );
  });

  it("serves the same public root when a session has expired", async () => {
    const response = await middleware(withSession("https://ciele.example.com/"));

    expect(response.headers.get("location")).toBeNull();
    expect(response.headers.get("x-middleware-rewrite")).toBe("https://ciele.example.com/home");
  });

  it("keeps a production fork's root behind login", async () => {
    vi.stubEnv("NODE_ENV", "production");
    for (const request of [
      new NextRequest("https://institution.example.com/"),
      withSession("https://institution.example.com/"),
    ]) {
      const response = await middleware(request);
      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe("https://institution.example.com/login");
      expect(response.headers.get("x-middleware-rewrite")).toBeNull();
    }
  });

  it("serves the canonical production root and a configured branded root", async () => {
    vi.stubEnv("NODE_ENV", "production");
    const ciele = await middleware(new NextRequest("https://ciele.app/"));
    expect(ciele.headers.get("x-middleware-rewrite")).toBe("https://ciele.app/home");

    vi.stubEnv("CIELE_MARKETING_ORIGIN", "https://institution.example.com");
    const branded = await middleware(new NextRequest("https://institution.example.com/"));
    expect(branded.headers.get("x-middleware-rewrite")).toBe("https://institution.example.com/home");
  });

  it("serves the marketing home without a session", async () => {
    const response = await middleware(
      new NextRequest("https://ciele.example.com/home")
    );

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
  });

  it("serves the component catalog and UI source snapshots without a session", async () => {
    for (const path of ["/components", "/components/buttons", "/components/buttons/source", "/components/blocks", "/components/blocks/tables"]) {
      const response = await middleware(new NextRequest(`https://ciele.example.com${path}`));
      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("location")).toBeNull();
    }
    // No route serves a lookalike, so it reaches the 404 page, not /login.
    const lookalike = await middleware(new NextRequest("https://ciele.example.com/components-private"));
    expect(lookalike.headers.get("location")).toBeNull();
  });

  it("lets the OAuth handoff preserve its full continuation through its own sign-in gate", async () => {
    for (const request of [
      new NextRequest("https://ciele.example.com/application-connect/slack?returnTo=%2Fassistants%2Fa1%2Fknowledge&connectionId=c1"),
      withSession("https://ciele.example.com/application-connect/slack?returnTo=%2Fassistants%2Fa1%2Fknowledge&connectionId=c1"),
    ]) {
      const response = await middleware(request);
      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("location")).toBeNull();
    }
  });

  // Exhaustive on purpose: every route in the (marketing) group, so adding a
  // public page and forgetting to keep it public fails here. /enterprise
  // shipped gated precisely because this test enumerated a subset.
  it("serves every public marketing page without a session", async () => {
    for (const path of [
      "/home",
      "/pricing",
      "/enterprise",
      "/security",
      "/security/gdpr",
      "/security/responsible-disclosure",
      "/policies/privacy",
      "/policies/terms-of-service",
      "/policies/cookies",
      "/policies/dpa",
      "/policies/subprocessors",
      "/features/assistants",
      "/features/flows",
      "/features/insights",
      "/api/cookie-consent",
    ]) {
      const response = await middleware(
        new NextRequest(`https://ciele.example.com${path}`)
      );

      expect(response.headers.get("x-middleware-next")).toBe("1");
      expect(response.headers.get("location")).toBeNull();
    }
  });

  it("lets an authenticated user view the marketing home", async () => {
    mocks.getClaims.mockResolvedValueOnce({
      data: { claims: { sub: "user-1" } },
    } as never);

    const response = await middleware(
      withSession("https://ciele.example.com/home")
    );

    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("location")).toBeNull();
  });

  it("opens the start page, not the public home, for an authenticated user", async () => {
    mocks.getClaims.mockResolvedValueOnce({
      data: { claims: { sub: "user-1" } },
    } as never);

    const response = await middleware(withSession("https://ciele.example.com/"));

    expect(response.headers.get("location")).toBe("https://ciele.example.com/assistants");
    expect(response.headers.get("x-middleware-rewrite")).toBeNull();
  });

  /**
   * The signed-in hint (see lib/auth-hint.ts). The marketing pages are static,
   * so the header's CTA is chosen from this cookie rather than from a server-side
   * session read.
   */
  describe("signed-in hint", () => {
    it("sets the hint once a request arrives with a valid session", async () => {
      mocks.getClaims.mockResolvedValueOnce({
        data: { claims: { sub: "user-1" } },
      } as never);

      const response = await middleware(
        withSession("https://ciele.example.com/home")
      );

      expect(response.cookies.get("ciele_signed_in")?.value).toBe("1");
    });

    it("clears a stale hint when the session has gone", async () => {
      // Session expired since the hint was written: the header must stop
      // offering "Open app".
      const request = withSession("https://ciele.example.com/home");
      request.cookies.set("ciele_signed_in", "1");

      const response = await middleware(request);

      expect(response.cookies.get("ciele_signed_in")?.value).toBe("");
    });

    it("writes nothing when the hint already agrees, so the response stays cacheable", async () => {
      // A Set-Cookie header stops a CDN caching an otherwise-static page, which
      // would undo the prerendering the hint exists to enable. In the steady
      // state, nearly every request; there must be no cookie write at all.
      const signedOut = await middleware(
        new NextRequest("https://ciele.example.com/home")
      );
      expect(signedOut.headers.get("set-cookie")).toBeNull();

      mocks.getClaims.mockResolvedValueOnce({
        data: { claims: { sub: "user-1" } },
      } as never);
      const request = withSession("https://ciele.example.com/home");
      request.cookies.set("ciele_signed_in", "1");
      const signedIn = await middleware(request);
      expect(signedIn.headers.get("set-cookie")).toBeNull();
    });

    it("treats demo mode as signed in, as every other seam does", async () => {
      // With no Supabase configured there is no auth at all and the mock db
      // hands out a session, so the marketing header must offer "Open app". The
      // hint has to say the same or the demo build would invite a sign-in that
      // means nothing.
      vi.unstubAllEnvs();

      const response = await middleware(
        new NextRequest("https://ciele.example.com/home")
      );

      expect(response.cookies.get("ciele_signed_in")?.value).toBe("1");
    });

    it("is readable by the inline script, so never HttpOnly", async () => {
      // The whole point is that a static page's own JavaScript can read it
      // before first paint; HttpOnly would make it invisible.
      mocks.getClaims.mockResolvedValueOnce({
        data: { claims: { sub: "user-1" } },
      } as never);

      const response = await middleware(
        withSession("https://ciele.example.com/home")
      );

      expect(response.cookies.get("ciele_signed_in")?.httpOnly).toBeFalsy();
    });
  });

  /**
   * The first-load fast path: a visitor with no Supabase cookie is signed out
   * by definition, so the middleware answers without constructing a Supabase
   * client or validating anything over the network. That round trip used to
   * sit in front of the public home on every first visit.
   */
  describe("anonymous fast path", () => {
    it("never asks Supabase about a request that carries no session cookie", async () => {
      mocks.getClaims.mockClear();

      await middleware(new NextRequest("https://ciele.example.com/"));
      await middleware(new NextRequest("https://ciele.example.com/home"));
      await middleware(new NextRequest("https://ciele.example.com/insights"));

      expect(mocks.getClaims).not.toHaveBeenCalled();
    });

    it("still gates the console for a cookieless caller", async () => {
      const response = await middleware(
        new NextRequest("https://ciele.example.com/insights")
      );

      expect(response.status).toBe(307);
      expect(response.headers.get("location")).toBe(
        "https://ciele.example.com/login?next=%2Finsights"
      );
    });

    it("carries the query of the page that was asked for into next", async () => {
      for (const request of [
        new NextRequest("https://ciele.example.com/insights?range=30d&view=a%26b"),
        withSession("https://ciele.example.com/insights?range=30d&view=a%26b"),
      ]) {
        const response = await middleware(request);
        const location = new URL(response.headers.get("location")!);
        expect(location.pathname).toBe("/login");
        expect([...location.searchParams]).toEqual([
          ["next", "/insights?range=30d&view=a%26b"],
        ]);
      }
    });

    it("lets an unknown path reach the 404 page instead of /login", async () => {
      const response = await middleware(
        new NextRequest("https://ciele.example.com/it/old-page")
      );

      expect(response.headers.get("location")).toBeNull();
      expect(response.headers.get("x-middleware-next")).toBe("1");
    });

    it("clears a stale hint on the fast path too", async () => {
      const request = new NextRequest("https://ciele.example.com/home");
      request.cookies.set("ciele_signed_in", "1");

      const response = await middleware(request);

      expect(response.cookies.get("ciele_signed_in")?.value).toBe("");
    });

    it("validates a chunked session cookie rather than skipping it", async () => {
      // supabase-js splits a large session across `…auth-token.0`/`.1`; the
      // caller is signed in and must not be bounced to /login.
      mocks.getClaims.mockResolvedValueOnce({
        data: { claims: { sub: "user-1" } },
      } as never);
      const request = new NextRequest("https://ciele.example.com/insights");
      request.cookies.set("sb-project-auth-token.0", "first-half");

      const response = await middleware(request);

      expect(mocks.getClaims).toHaveBeenCalled();
      expect(response.headers.get("location")).toBeNull();
    });
  });

  it("still requires a browser session for the relay pairing-code endpoint", async () => {
    const response = await middleware(
      new NextRequest("https://ciele.example.com/api/local-connector/relay/pair", {
        method: "POST",
      })
    );

    expect(response.status).toBe(307);
    expect(response.headers.get("location")).toBe(
      "https://ciele.example.com/login?next=%2Fapi%2Flocal-connector%2Frelay%2Fpair"
    );
  });

  // Pages that are only a redirect(): streamed, it runs during hydration and
  // crashes the router, so a direct load has to be answered here.
  describe("moved console pages", () => {
    const MOVED = [
      ["/settings", "/settings/preferences"],
      // No page of its own, so a hand-typed address got the public 404.
      ["/setup", "/assistants"],
    ];

    it("redirects a signed-in load before rendering and keeps a refreshed session", async () => {
      for (const [from, to] of MOVED) {
        mocks.getClaims.mockImplementationOnce(async () => {
          mocks.setAll?.([{ name: "sb-project-auth-token", value: "rotated", options: { path: "/" } }]);
          return { data: { claims: { sub: "user-1" } } } as never;
        });
        const response = await middleware(withSession(`https://ciele.example.com${from}?old=1`));
        expect(response.status).toBe(307);
        expect(response.headers.get("location")).toBe(`https://ciele.example.com${to}`);
        expect(response.cookies.get("sb-project-auth-token")?.value).toBe("rotated");
      }
    });

    it("redirects in demo mode", async () => {
      vi.unstubAllEnvs();
      for (const [from, to] of MOVED) {
        const response = await middleware(new NextRequest(`https://ciele.example.com${from}`));
        expect(response.headers.get("location")).toBe(`https://ciele.example.com${to}`);
      }
    });

    it("still asks a signed-out visitor to sign in first", async () => {
      for (const [from] of MOVED) {
        const response = await middleware(new NextRequest(`https://ciele.example.com${from}`));
        expect(new URL(response.headers.get("location")!).searchParams.get("next")).toBe(from);
      }
    });

    it("leaves the pages below them alone", async () => {
      vi.unstubAllEnvs();
      for (const path of ["/assistants", "/dashboard", "/assistants/a1/general", "/setup/knowledge"]) {
        const response = await middleware(new NextRequest(`https://ciele.example.com${path}`));
        expect(response.headers.get("location")).toBeNull();
      }
    });
  });

  describe("the start page", () => {
    const CHOICES = [
      [undefined, "/assistants"],
      ["assistants", "/assistants"],
      ["dashboard", "/dashboard"],
      ["https://evil.example", "/assistants"],
    ] as const;
    const chosen = (request: NextRequest, choice: string | undefined) => {
      if (choice) request.cookies.set("ciele.start-page", choice);
      return request;
    };

    it("opens a signed-in visit to the console address on the chosen page", async () => {
      for (const [choice, path] of CHOICES) {
        mocks.getClaims.mockImplementationOnce(async () => ({ data: { claims: { sub: "user-1" } } }) as never);
        const response = await middleware(chosen(withSession("https://ciele.example.com/?q=help"), choice));
        expect(response.status, choice).toBe(307);
        expect(response.headers.get("location"), choice).toBe(`https://ciele.example.com${path}?q=help`);
      }
    });

    it("keeps a signed-out visitor on the public home, whatever the cookie says", async () => {
      const response = await middleware(chosen(new NextRequest("https://ciele.app/"), "dashboard"));
      expect(new URL(response.headers.get("x-middleware-rewrite")!).pathname).toBe("/home");
      expect(response.headers.get("location")).toBeNull();
    });

    it("follows the choice in demo mode", async () => {
      vi.unstubAllEnvs();
      for (const [choice, path] of CHOICES) {
        const response = await middleware(chosen(new NextRequest("https://ciele.example.com/"), choice));
        expect(response.headers.get("location"), choice).toBe(`https://ciele.example.com${path}`);
      }
    });

    it("still opens the public demo on the chat once, then on the start page", async () => {
      vi.unstubAllEnvs();
      vi.stubEnv("NEXT_PUBLIC_CIELE_DEMO", "1");
      const first = await middleware(new NextRequest("https://demo.example.com/"));
      expect(new URL(first.headers.get("location")!).pathname).toBe("/teammates");
      const again = new NextRequest("https://demo.example.com/");
      again.cookies.set("ciele_demo_started", "1");
      expect(new URL((await middleware(chosen(again, "dashboard"))).headers.get("location")!).pathname).toBe("/dashboard");
    });
  });
});
