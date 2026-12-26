import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  CACHE_MAX_ENTRIES,
  CACHE_MS,
  resetWidgetFramePolicies,
  widgetFramePolicy,
  widgetPageAssistantId,
  type FramePolicyEnv,
} from "./widget-frame-policy";

/**
 * The frame half of an Assistant's allowed domains: the `frame-ancestors`
 * policy the middleware puts on the Widget page. It is the control a website
 * that embeds the Widget cannot get around, so what is pinned here is which
 * requests get one, what it names, and where the list is read from.
 */

const SUPABASE: FramePolicyEnv = {
  NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.example/",
  NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-key",
  SUPABASE_SERVICE_ROLE_KEY: "service-key",
};
const DEMO: FramePolicyEnv = { PORT: "3101" };

function answering(body: unknown, status = 200) {
  return vi.fn<(url: string, init?: RequestInit) => Promise<Response>>(async () => Response.json(body, { status }));
}

beforeEach(() => resetWidgetFramePolicies());
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("widgetPageAssistantId", () => {
  it("names the Assistant of a Widget page and nothing else", () => {
    expect(widgetPageAssistantId("/widget/as-1_B2")).toBe("as-1_B2");
    expect(widgetPageAssistantId("/widget/as-1/")).toBe("as-1");
    for (const path of [
      "/",
      "/widget",
      "/widget/",
      "/widgets",
      "/widget/a/b",
      "/api/widget/a/config",
      "/assistants/a/publish",
      "/widget/a%20b",
      "/widget/%E0%A4%A",
      "/widget/a.b",
    ]) {
      expect(widgetPageAssistantId(path), path).toBeNull();
    }
  });
});

describe("widgetFramePolicy", () => {
  it("looks nothing up for a path that is not a Widget page", async () => {
    const fetchImpl = answering([]);
    expect(await widgetFramePolicy("/assistants/a1/publish", SUPABASE, fetchImpl)).toBeNull();
    expect(await widgetFramePolicy("/api/widget/a1/chat", SUPABASE, fetchImpl)).toBeNull();
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it("limits the frame to the product's own pages and the listed websites", async () => {
    const fetchImpl = answering([{ domains: ["school.edu"] }]);
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, fetchImpl)).toBe(
      "frame-ancestors 'self' http://school.edu:* https://school.edu:* http://*.school.edu:* https://*.school.edu:*"
    );
  });

  it("reads the latest Publication's list alone, with the service key", async () => {
    const fetchImpl = answering([{ domains: ["school.edu"] }]);
    await widgetFramePolicy("/widget/a1", SUPABASE, fetchImpl);
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe(
      "https://project.supabase.example/rest/v1/publications" +
        "?select=domains:config->assistant->allowedDomains&assistant_id=eq.a1&order=version.desc&limit=1"
    );
    expect(new Headers(init?.headers).get("authorization")).toBe("Bearer service-key");
    expect(new Headers(init?.headers).get("apikey")).toBe("service-key");
    expect(init?.cache).toBe("no-store");
  });

  it("sends no policy when the Assistant lists no domain, or is not published", async () => {
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, answering([{ domains: [] }]))).toBeNull();
    expect(await widgetFramePolicy("/widget/a2", SUPABASE, answering([{ domains: null }]))).toBeNull();
    expect(await widgetFramePolicy("/widget/a3", SUPABASE, answering([]))).toBeNull();
  });

  it("allows only the product's own pages when the list names no host", async () => {
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, answering([{ domains: ["my site"] }]))).toBe(
      "frame-ancestors 'self'"
    );
  });

  it("cannot be made to carry a second directive or a second header", async () => {
    const fetchImpl = answering([{ domains: ["a.example; script-src *", "b.example\r\nSet-Cookie: x=1", "ok.example", 7] }]);
    const policy = await widgetFramePolicy("/widget/a1", SUPABASE, fetchImpl);
    expect(policy).toBe(
      "frame-ancestors 'self' http://ok.example:* https://ok.example:* http://*.ok.example:* https://*.ok.example:*"
    );
  });

  it("asks this deployment's own route in the demo, never a host the request named", async () => {
    const fetchImpl = answering({ allowedDomains: ["school.edu"] });
    expect(await widgetFramePolicy("/widget/a1", DEMO, fetchImpl)).toContain("https://school.edu:*");
    expect(fetchImpl.mock.calls[0][0]).toBe("http://127.0.0.1:3101/api/widget/a1/frame-policy");

    const configured = answering({ allowedDomains: [] });
    await widgetFramePolicy("/widget/a2", { CIELE_INTERNAL_API_ORIGIN: "http://app:3000" }, configured);
    expect(configured.mock.calls[0][0]).toBe("http://app:3000/api/widget/a2/frame-policy");
  });

  it("serves the page with no policy, and says so, when the list cannot be read", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, answering({ message: "down" }, 503))).toBeNull();
    const failing = vi.fn(async () => {
      throw new Error("timeout");
    });
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, failing)).toBeNull();
    expect(await widgetFramePolicy("/widget/a1", DEMO, answering("nope", 500))).toBeNull();
    expect(logged).toHaveBeenCalledTimes(3);
    expect(String(logged.mock.calls[0][0])).toContain("no frame policy");
  });

  it("says once that the middleware has no service role key, and still serves the page", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const env = { ...SUPABASE, SUPABASE_SERVICE_ROLE_KEY: undefined };
    // What row-level security leaves the anon key: no row, and no error.
    expect(await widgetFramePolicy("/widget/a1", env, answering([]))).toBeNull();
    expect(await widgetFramePolicy("/widget/a2", env, answering([]))).toBeNull();
    expect(logged).toHaveBeenCalledTimes(1);
    expect(String(logged.mock.calls[0][0])).toContain("SUPABASE_SERVICE_ROLE_KEY");
  });

  it("does not ask for the key in the demo, which has no Supabase", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    await widgetFramePolicy("/widget/a1", DEMO, answering({ allowedDomains: [] }));
    expect(logged).not.toHaveBeenCalled();
  });
});

describe("the remembered answer", () => {
  const listed = (host: string) => answering([{ domains: [host] }]);
  const down = () => vi.fn(async () => Promise.reject(new Error("timeout")));

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "error").mockImplementation(() => {});
  });

  it("reads the list once a minute at most, and then sees a new Publication", async () => {
    expect(CACHE_MS).toBeLessThanOrEqual(60_000);
    await widgetFramePolicy("/widget/a1", SUPABASE, listed("old.edu"));
    const second = listed("new.edu");
    vi.advanceTimersByTime(CACHE_MS - 1);
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, second)).toContain("https://old.edu:*");
    expect(second).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, second)).toContain("https://new.edu:*");
  });

  it("covers an Assistant that lists no domain, which is most of them", async () => {
    await widgetFramePolicy("/widget/a1", SUPABASE, answering([{ domains: [] }]));
    const again = answering([{ domains: [] }]);
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, again)).toBeNull();
    expect(again).not.toHaveBeenCalled();
  });

  it("is kept per Assistant", async () => {
    await widgetFramePolicy("/widget/a1", SUPABASE, listed("one.edu"));
    expect(await widgetFramePolicy("/widget/a2", SUPABASE, listed("two.edu"))).toContain("https://two.edu:*");
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, down())).toContain("https://one.edu:*");
  });

  it("keeps restricting the frame while the list cannot be read, without waiting on every load", async () => {
    await widgetFramePolicy("/widget/a1", SUPABASE, listed("school.edu"));
    vi.advanceTimersByTime(CACHE_MS * 10);
    const failing = down();
    for (let load = 0; load < 5; load++) {
      expect(await widgetFramePolicy("/widget/a1", SUPABASE, failing)).toContain("https://school.edu:*");
    }
    expect(failing).toHaveBeenCalledTimes(1);
    // And reads it again soon after the database is back.
    vi.advanceTimersByTime(10_000);
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, listed("campus.org"))).toContain("https://campus.org:*");
  });

  it("does not remember a failure", async () => {
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, down())).toBeNull();
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, listed("school.edu"))).toContain("https://school.edu:*");
  });

  it("holds a bounded number of Assistants, and drops the one read longest ago", async () => {
    await widgetFramePolicy("/widget/first", SUPABASE, listed("first.edu"));
    await widgetFramePolicy("/widget/second", SUPABASE, listed("second.edu"));
    for (let i = 0; i < CACHE_MAX_ENTRIES - 1; i++) {
      await widgetFramePolicy(`/widget/filler-${i}`, SUPABASE, answering([]));
    }
    const first = listed("first.edu");
    const second = listed("second.edu");
    await widgetFramePolicy("/widget/second", SUPABASE, second);
    await widgetFramePolicy("/widget/first", SUPABASE, first);
    expect(second).not.toHaveBeenCalled();
    expect(first).toHaveBeenCalledTimes(1);
  });

  it("gives up on a slow read in under a second", async () => {
    vi.useRealTimers();
    const hanging = vi.fn(
      (_url: string, init?: RequestInit) =>
        new Promise<Response>((_resolve, reject) => {
          init!.signal!.addEventListener("abort", () => reject(init!.signal!.reason));
        })
    );
    const started = Date.now();
    expect(await widgetFramePolicy("/widget/a1", SUPABASE, hanging)).toBeNull();
    expect(Date.now() - started).toBeLessThan(1500);
  });
});
