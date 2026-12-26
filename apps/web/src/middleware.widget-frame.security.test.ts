import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getClaims: async () => ({ data: { claims: null } }) } }),
}));

import { resetWidgetFramePolicies } from "@/lib/widget-frame-policy";
import { middleware } from "./middleware";

/**
 * The Widget page leaves the middleware with the `frame-ancestors` policy of
 * its Assistant's allowed domains, on every route through it: signed out,
 * with a console session cookie, and in the demo. Nothing else does, and
 * nothing else pays for the lookup.
 */
const POLICY =
  "frame-ancestors 'self' http://school.edu:* https://school.edu:* http://*.school.edu:* https://*.school.edu:*";

const fetchMock = vi.fn(async (input: RequestInfo | URL) => {
  const url = String(input);
  if (url.includes("/rest/v1/publications")) {
    return Response.json(url.includes("eq.listed") ? [{ domains: ["school.edu"] }] : [{ domains: [] }]);
  }
  if (url.includes("/frame-policy")) {
    return Response.json({ allowedDomains: url.includes("/listed/") ? ["school.edu"] : [] });
  }
  throw new Error(`unexpected fetch ${url}`);
});

beforeEach(() => {
  fetchMock.mockClear();
  resetWidgetFramePolicies();
  vi.stubGlobal("fetch", fetchMock);
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://supabase.example.com");
  vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon-key");
  vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "service-key");
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("the Widget page's frame policy", () => {
  it("is set for an Assistant that lists domains, on a signed-out load", async () => {
    const response = await middleware(new NextRequest("https://ciele.example.com/widget/listed?launcher=1&u=https%3A%2F%2Fevil.example"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("content-security-policy")).toBe(POLICY);
  });

  it("is set when the browser also carries a console session", async () => {
    const request = new NextRequest("https://ciele.example.com/widget/listed");
    request.cookies.set("sb-project-auth-token", "session-value");
    const response = await middleware(request);
    expect(response.headers.get("content-security-policy")).toBe(POLICY);
  });

  it("is set on every method, a form POST targeted at the iframe included", async () => {
    // Next renders the page for a urlencoded POST, so the browser frames the answer to one too.
    const form = await middleware(
      new NextRequest("https://ciele.example.com/widget/listed", {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded", origin: "https://evil.example" },
        body: "a=1",
      })
    );
    expect(form.headers.get("content-security-policy")).toBe(POLICY);
    for (const method of ["HEAD", "PUT", "OPTIONS"]) {
      const response = await middleware(new NextRequest("https://ciele.example.com/widget/listed", { method }));
      expect(response.headers.get("content-security-policy"), method).toBe(POLICY);
    }
  });

  it("is set in the demo, from this deployment's own route", async () => {
    vi.unstubAllEnvs();
    vi.stubEnv("PORT", "3101");
    const response = await middleware(new NextRequest("https://ciele.example.com/widget/listed"));
    expect(response.headers.get("content-security-policy")).toBe(POLICY);
    expect(String(fetchMock.mock.calls[0][0])).toBe("http://127.0.0.1:3101/api/widget/listed/frame-policy");
  });

  it("is absent while the Assistant lists no domain, so any website may embed it", async () => {
    const response = await middleware(new NextRequest("https://ciele.example.com/widget/open"));
    expect(response.headers.get("x-middleware-next")).toBe("1");
    expect(response.headers.get("content-security-policy")).toBeNull();
  });

  it("costs no lookup on any other request", async () => {
    for (const [method, path] of [
      ["GET", "/"],
      ["GET", "/home"],
      ["GET", "/api/widget/listed/config"],
      ["GET", "/api/widget/listed/frame-policy"],
      ["POST", "/api/widget/listed/chat"],
      ["GET", "/assistants/listed/publish"],
    ]) {
      const response = await middleware(new NextRequest(`https://ciele.example.com${path}`, { method }));
      expect(response.headers.get("content-security-policy"), `${method} ${path}`).toBeNull();
    }
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
