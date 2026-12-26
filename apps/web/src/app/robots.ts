import type { MetadataRoute } from "next";
import { headers } from "next/headers";
import { CIELE_ORIGIN, isCanonicalMarketingHost } from "@/lib/marketing/seo";

const LINK_PREVIEW_AGENTS = ["Twitterbot", "LinkedInBot", "facebookexternalhit", "Slackbot"];

/** Pages people share by link, which carry an Organization's branding. */
const SHARED_PAGES = ["/widget/", "/join/"];

const PRIVATE_PATHS = [
  "/alerts",
  "/application-connect",
  "/api",
  "/assistants",
  "/auth",
  "/dashboard",
  "/help-desks",
  "/improvements",
  "/inbox",
  "/insights",
  "/join",
  "/library",
  "/newsletter/confirm",
  "/onboarding",
  "/reviews",
  "/settings",
  "/setup",
  "/signup",
  "/subscription-connect",
  "/teammates",
  "/widget",
];

export default async function robots(): Promise<MetadataRoute.Robots> {
  const requestHeaders = await headers();
  const host = requestHeaders.get("x-forwarded-host") ?? requestHeaders.get("host");

  if (!isCanonicalMarketingHost(host)) {
    return {
      rules: [
        { userAgent: "*", disallow: "/" },
        { userAgent: LINK_PREVIEW_AGENTS, allow: SHARED_PAGES, disallow: "/" },
      ],
    };
  }

  return {
    rules: [
      { userAgent: "*", allow: "/", disallow: PRIVATE_PATHS },
      // Chat and social apps may read a shared page's preview card. A crawler
      // obeys only its own group, so the rest is spelled out again; the pages
      // stay `noindex` from the root layout.
      { userAgent: LINK_PREVIEW_AGENTS, allow: ["/", ...SHARED_PAGES], disallow: PRIVATE_PATHS },
    ],
    sitemap: new URL("/sitemap.xml", CIELE_ORIGIN).toString(),
  };
}
