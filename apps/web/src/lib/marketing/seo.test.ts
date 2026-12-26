import { afterEach, describe, expect, it, vi } from "vitest";
import { marketingCanonicalUrl, marketingMetadata } from "./seo";

const mocks = vi.hoisted(() => ({
  headers: vi.fn(async () => new Headers({ host: "ciele.app" })),
}));

vi.mock("next/headers", () => ({ headers: mocks.headers }));
vi.mock("@/components/marketing/feature-catalog", () => ({ FEATURES: [{ slug: "flows" }] }));
vi.mock("@/components/component-catalog/catalog", () => ({ COMPONENT_FAMILIES: [], catalogPath: vi.fn() }));

import robots from "@/app/robots";
import sitemap from "@/app/sitemap";

afterEach(() => {
  mocks.headers.mockResolvedValue(new Headers({ host: "ciele.app" }));
});

describe("marketing search URLs", () => {
  it("uses the public root for both homepage entry points and social metadata", () => {
    for (const path of ["/", "/home"] as const) {
      const metadata = marketingMetadata({ title: "Ciele", description: "AI teammates", path });
      expect(metadata.alternates?.canonical).toBe("https://ciele.app/");
      expect(metadata.openGraph?.url).toBe("https://ciele.app/");
      expect(metadata.robots).toEqual({ index: true, follow: true });
    }
    expect(marketingCanonicalUrl("/pricing")).toBe("https://ciele.app/pricing");
  });

  it("advertises one homepage in the sitemap at the same canonical URL", async () => {
    const urls = (await sitemap()).map(({ url }) => url);
    expect(urls.filter((url) => url === "https://ciele.app/")).toHaveLength(1);
    expect(urls).not.toContain("https://ciele.app/home");
    expect(urls).toContain("https://ciele.app/pricing");
    expect(urls).toContain("https://ciele.app/features/flows");
    expect(urls.some((url) => url.endsWith(".md") || url.includes("/onboarding"))).toBe(false);
  });

  it("does not advertise Ciele's public pages on an application fork", async () => {
    mocks.headers.mockResolvedValue(new Headers({ host: "institution.example.com" }));
    expect(await sitemap()).toEqual([]);
  });

  it("gives every feature page its own descriptive title", async () => {
    const { FEATURES } = await vi.importActual<
      typeof import("@/components/marketing/feature-catalog")
    >("@/components/marketing/feature-catalog");
    const titles = FEATURES.map((feature) => feature.metaTitle);
    expect(new Set(titles).size).toBe(titles.length);
    for (const title of titles) {
      expect(title.length, title).toBeGreaterThanOrEqual(30);
      expect(title.length, title).toBeLessThanOrEqual(60);
    }
  });

  it("lets crawlers fetch /login, where the noindex is", async () => {
    const { rules } = await robots();
    const disallow = [rules].flat().flatMap((rule) => rule.disallow ?? []);
    expect(disallow).toContain("/assistants");
    expect(disallow).not.toContain("/login");
  });
});
