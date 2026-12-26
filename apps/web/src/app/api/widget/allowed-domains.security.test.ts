import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/**
 * The server half of an Assistant's allowed domains: a request from a website
 * the list does not cover is refused before its route does anything, while
 * the Widget's own same-origin requests, a listed website and a list that is
 * empty go on as before. The frame half is `lib/widget-frame-policy`.
 */
const mocks = vi.hoisted(() => ({
  allowedDomains: [] as string[],
  streamConversationTurn: vi.fn(),
  listProviderConnections: vi.fn(),
}));

vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "http://supabase.invalid");
vi.stubEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY", "anon");
afterAll(() => vi.unstubAllEnvs());

vi.mock("@/lib/service-db", () => ({
  getServiceRoleDb: () => ({
    getLatestPublication: async (assistantId: string) =>
      assistantId === "a1"
        ? {
            id: "pub-1",
            version: 3,
            createdAt: "2026-01-01T00:00:00Z",
            config: {
              assistant: {
                id: "a1",
                organizationId: "org-1",
                title: "Campus help",
                requireSignIn: false,
                allowedDomains: mocks.allowedDomains,
                allowedModels: [],
              },
              collections: [],
              flows: [],
              skills: [],
            },
          }
        : null,
    listProviderConnections: mocks.listProviderConnections,
  }),
}));
vi.mock("next/cache", () => ({
  unstable_cache: (fn: () => unknown) => fn,
  revalidateTag: () => {},
  updateTag: () => {},
}));
vi.mock("@/lib/platform", () => ({ listPlatformEvalModels: async () => [] }));
vi.mock("@/lib/runtime-db", () => ({ getRuntimeDb: (db: unknown) => db }));
vi.mock("@agent-hub/agent", () => ({
  NDJSON_HEADERS: { "Content-Type": "application/x-ndjson" },
  chatModelOptions: () => [],
  sessionMetadata: () => ({}),
  streamConversationTurn: mocks.streamConversationTurn,
}));

import { requireAllowedPage, widgetOriginPermitted, type WidgetContext } from "@/lib/widget-db";
import { resetWidgetTurnAllowance } from "@/lib/widget-rate-limit";
import { POST as chat } from "./[assistantId]/chat/route";
import { GET as config } from "./[assistantId]/config/route";
import { POST as trigger } from "./[assistantId]/trigger/route";

const params = Promise.resolve({ assistantId: "a1" });
const OWN = { host: "ciele.app" };

function get(headers: Record<string, string>) {
  return config(new NextRequest("https://ciele.app/api/widget/a1/config", { headers }), { params });
}

function post(route: typeof chat, path: string, headers: Record<string, string>, body: object) {
  return route(
    new NextRequest(`https://ciele.app/api/widget/a1/${path}`, {
      method: "POST",
      headers: { "content-type": "application/json", "x-forwarded-for": "203.0.113.9", ...headers },
      body: JSON.stringify(body),
    }),
    { params }
  );
}

/** A turn as the Widget's own iframe sends it: same-origin, with the page the launcher reported. */
const turn = (pageUrl: string | null | undefined, headers: Record<string, string> = {}) =>
  post(chat, "chat", { ...OWN, origin: "https://ciele.app", "sec-fetch-site": "same-origin", ...headers }, {
    visitorId: "v-1",
    message: "When is the library open?",
    pageUrl,
  });

beforeEach(() => {
  vi.clearAllMocks();
  resetWidgetTurnAllowance();
  mocks.allowedDomains = ["school.edu"];
  mocks.listProviderConnections.mockResolvedValue([]);
  mocks.streamConversationTurn.mockResolvedValue(new ReadableStream({ start: (c) => c.close() }));
});

describe("a website outside the allowed domains", () => {
  it("is refused the published config, in an answer it can read", async () => {
    const response = await get({ ...OWN, origin: "https://evil.example", "sec-fetch-site": "cross-site" });
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "origin_not_allowed" });
    // Echoed, so the launcher on that page learns why and removes itself.
    expect(response.headers.get("access-control-allow-origin")).toBe("https://evil.example");
    expect(mocks.listProviderConnections).not.toHaveBeenCalled();
  });

  it("cannot run a turn by calling the chat route from its own page", async () => {
    const response = await post(chat, "chat", { ...OWN, origin: "https://evil.example", "sec-fetch-site": "cross-site" }, {
      visitorId: "v-1",
      message: "Spend the budget",
    });
    expect(response.status).toBe(403);
    expect(mocks.streamConversationTurn).not.toHaveBeenCalled();
  });

  it("is refused when it only looks like a listed one", async () => {
    for (const origin of ["https://evilschool.edu", "https://school.edu.evil.example", "null"]) {
      expect((await get({ ...OWN, origin })).status, origin).toBe(403);
    }
  });

  it("is refused a turn when the launcher on it reports where it sits", async () => {
    const response = await turn("https://evil.example/landing?utm=1");
    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ error: "origin_not_allowed" });
    expect(mocks.streamConversationTurn).not.toHaveBeenCalled();
  });

  it("is refused a proactive trigger the same way", async () => {
    const response = await post(trigger, "trigger", { ...OWN, origin: "https://ciele.app", "sec-fetch-site": "same-origin" }, {
      visitorId: "v-1",
      trigger: "page_load",
      pageUrl: "https://evil.example/",
    });
    expect(response.status).toBe(403);
    expect(mocks.streamConversationTurn).not.toHaveBeenCalled();
  });

  it("cannot pass by spelling fetch metadata a page is not able to set", async () => {
    // A browser writes Sec-Fetch-Site itself; on another website it is never "same-origin".
    const response = await get({ ...OWN, origin: "https://evil.example", "sec-fetch-site": "same-site" });
    expect(response.status).toBe(403);
  });
});

describe("what the allowed domains leave alone", () => {
  it("answers a listed website and its subdomains", async () => {
    for (const origin of ["https://school.edu", "https://www.school.edu:8443", "http://intranet.school.edu"]) {
      const response = await get({ ...OWN, origin, "sec-fetch-site": "cross-site" });
      expect(response.status, origin).toBe(200);
      expect(response.headers.get("access-control-allow-origin")).toBe(origin);
    }
  });

  it("runs the Widget's own turn for a listed page, and for the product's own pages", async () => {
    expect((await turn("https://www.school.edu/admissions")).status).toBe(200);
    expect((await turn("https://ciele.app/home")).status).toBe(200);
    // The direct /widget page and the iFrame embed report no page.
    expect((await turn(null)).status).toBe(200);
    expect((await turn(undefined)).status).toBe(200);
    expect((await turn("not a url")).status).toBe(200);
    expect(mocks.streamConversationTurn).toHaveBeenCalledTimes(5);
  });

  it("runs a turn for a launcher inside a frame the website filled itself", async () => {
    // `location.href` in a srcdoc or blank frame; its Origin is still the listed website's.
    expect((await get({ ...OWN, origin: "https://school.edu", "sec-fetch-site": "cross-site" })).status).toBe(200);
    for (const page of ["about:srcdoc", "about:blank", "blob:https://school.edu/6f2c"]) {
      expect((await turn(page)).status, page).toBe(200);
    }
    // The website around it is still held to the list by its Origin.
    expect((await turn("about:srcdoc", { origin: "https://evil.example", "sec-fetch-site": "cross-site" })).status).toBe(403);
  });

  it("knows its own origin from the Host a proxy forwarded, without fetch metadata", async () => {
    const response = await post(chat, "chat", { host: "app.internal:3000", "x-forwarded-host": "chat.school-vendor.example", origin: "https://chat.school-vendor.example" }, {
      visitorId: "v-1",
      message: "hi",
    });
    expect(response.status).toBe(200);
  });

  it("answers a caller with no Origin: not a browser on another website", async () => {
    expect((await get(OWN)).status).toBe(200);
  });

  it("allows every website while the list is empty", async () => {
    mocks.allowedDomains = [];
    expect((await get({ ...OWN, origin: "https://anything.example", "sec-fetch-site": "cross-site" })).status).toBe(200);
    expect((await turn("https://anything.example/")).status).toBe(200);
  });

  it("allows every website while the list holds only blank entries", async () => {
    // What an API caller could store, and publish, before the list was normalised.
    mocks.allowedDomains = ["", "  "];
    const response = await get({ ...OWN, origin: "https://anything.example", "sec-fetch-site": "cross-site" });
    expect(response.status).toBe(200);
    expect(response.headers.get("access-control-allow-origin")).toBe("https://anything.example");
    expect((await turn("https://anything.example/")).status).toBe(200);
  });

  it("reads a list published before entries were normalised", async () => {
    mocks.allowedDomains = ["https://www.School.edu/portal"];
    expect((await get({ ...OWN, origin: "https://www.school.edu" })).status).toBe(200);
    expect((await get({ ...OWN, origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("widgetOriginPermitted and requireAllowedPage", () => {
  const headers = (init: Record<string, string>) => new Headers(init);

  it("holds only a foreign origin to the list", () => {
    const list = ["school.edu"];
    expect(widgetOriginPermitted(headers({}), list)).toBe(true);
    expect(widgetOriginPermitted(headers({ origin: "https://school.edu" }), list)).toBe(true);
    expect(widgetOriginPermitted(headers({ origin: "https://evil.example" }), list)).toBe(false);
    expect(widgetOriginPermitted(headers({ origin: "https://evil.example" }), [])).toBe(true);
    expect(widgetOriginPermitted(headers({ origin: "https://evil.example" }), undefined)).toBe(true);
    // The port is part of an origin: another service on this host is not this deployment.
    expect(widgetOriginPermitted(headers({ origin: "https://ciele.app:8443", host: "ciele.app" }), list)).toBe(false);
  });

  it("refuses a reported page that is not a website at all", () => {
    const ctx = {
      publication: { config: { assistant: { allowedDomains: ["school.edu"] } } },
    } as unknown as WidgetContext;
    const request = { headers: headers({ host: "ciele.app" }) };
    expect(requireAllowedPage(ctx, request, "file:///C:/Users/a/page.html")?.status).toBe(403);
    expect(requireAllowedPage(ctx, request, "https://school.edu/a")).toBeNull();
    expect(requireAllowedPage(ctx, request, 42)).toBeNull();
  });
});
