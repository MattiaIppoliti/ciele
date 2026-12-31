import type { NextConfig } from "next";
import { existsSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { CONNECTOR_FILENAME } from "./src/lib/local-connector-installer";
import { COMPONENT_FAMILIES, MERGED_ICON_SLUGS, catalogPath } from "./src/components/component-catalog/catalog";

const appDir = dirname(fileURLToPath(import.meta.url));

// The filename comes from the same constant the runtime route reads, so a
// connector bump can never leave the trace list pointing at a stale version.
// A missing artifact fails the build here rather than shipping a standalone
// image whose /api/local-connector/runtime returns 503 (dev and Vercel serve
// public/ directly, so only the Docker build would notice).
const connectorArtifact = `./public/connectors/${CONNECTOR_FILENAME}`;
if (!existsSync(connectorArtifact)) {
  throw new Error(
    `Connector runtime missing: ${connectorArtifact}. Add the release artifact or update CURRENT_CONNECTOR_VERSION.`
  );
}

const nextConfig: NextConfig = {
  // Pin the workspace root. On machines with a parent package-lock.json,
  // Next can otherwise mistake that directory for the workspace root and
  // produce a different build from Vercel's repository-root build.
  turbopack: {
    root: resolve(appDir, "../.."),
  },
  // Self-contained server bundle for the Docker image (#439): `next build`
  // traces every runtime file into .next/standalone, so the container ships
  // node_modules-free (see apps/web/Dockerfile). No effect on Vercel deploys.
  output: "standalone",
  poweredByHeader: false,
  // Deployment skew: a console tab left open across a deploy keeps the
  // old runtime, and its first soft navigation into a route it never loaded
  // asks the new deployment for modules the old runtime cannot link. With an
  // id, Next stamps every RSC response and asset URL, and a mismatch turns
  // that navigation into a full reload of the new build instead of a throw
  // into the root error boundary. Vercel sets the variable at build time; a
  // self-host build leaves it undefined, which disables the check.
  deploymentId: process.env.VERCEL_DEPLOYMENT_ID,
  transpilePackages: [
    "@agent-hub/agent",
    "@agent-hub/core",
    "@agent-hub/db",
    "@agent-hub/diagnostics",
    "@agent-hub/ui",
    "@ciele/mcp",
    "ciele-animated-icons",
  ],
  images: {
    // AVIF first, WebP second (Next's default is WebP alone). The marketing
    // hero's two painterly clouds are the heaviest images the public site
    // serves and they are `priority`, so they are preloaded, AVIF typically
    // lands 20-30% under WebP on exactly this kind of soft-gradient artwork.
    // The cost is a slower first optimization per size; the result is cached.
    formats: ["image/avif", "image/webp"],
  },
  outputFileTracingIncludes: {
    // The runtime route reads this file at request time; trace it into the
    // standalone bundle. The terminal one-liner is served from here too.
    "/api/local-connector/runtime": [connectorArtifact],
  },
  // /api/v1 routes the Rust service answers itself, key check included
  // (services/ciele-api/src/direct.rs, map #1111). Listed in
  // CIELE_RUST_DIRECT_ROUTES, they are proxied to it before any route here
  // runs, so no Node function starts for them. Read at build time: changing
  // the list takes a redeploy. A path the service does not serve is ignored.
  async rewrites() {
    const base = process.env.CIELE_RUST_API_URL?.replace(/\/+$/, "");
    const served = new Set([
      "/api/v1/alerts",
      "/api/v1/task-labels",
      "/api/v1/improvements",
      "/api/v1/whoami",
      "/api/v1/skills",
      "/api/v1/help-desks",
      "/api/v1/invites",
    ]);
    const routes = (process.env.CIELE_RUST_DIRECT_ROUTES ?? "")
      .split(",")
      .map((route) => route.trim())
      .filter((route) => served.has(route));
    return {
      beforeFiles: base ? routes.map((source) => ({ source, destination: `${base}${source}` })) : [],
      afterFiles: [],
      fallback: [],
    };
  },
  async headers() {
    // Crawlers still need these resources to render pages and social cards.
    // Exclude them from search results without blocking their fetches.
    const noindex = ["/opengraph-image", "/_next/static/:path*"].map((source) => ({
      source,
      headers: [{ key: "X-Robots-Tag", value: "noindex" }],
    }));
    return [
      ...noindex,
      // No Permissions-Policy: the widget's voice mode needs the microphone.
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
        ],
      },
      // Everything but the widget, which customers embed on their own sites.
      {
        source: "/((?!widget(?:/|$)).*)",
        headers: [
          { key: "Content-Security-Policy", value: "frame-ancestors 'self'" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
        ],
      },
      // The log-in page is rendered on request (its sign-up offer depends on the
      // install) but is the same for everyone, so Vercel's CDN keeps it and a
      // visitor does not wait for a cold function. Not with `?error=`: that page
      // reads the session. Only Vercel reads this header, and it caches per
      // deployment, after the middleware has sent signed-in people on.
      {
        source: "/login",
        missing: [{ type: "query", key: "error" }],
        headers: [
          { key: "Vercel-CDN-Cache-Control", value: "max-age=3600, stale-while-revalidate=86400" },
        ],
      },
    ];
  },
  // The org-level knowledge hub moved from /knowledge to /library with its nav
  // label, so bookmarks and browser history keep resolving. Only the two
  // console URLs that existed are listed: `:tab` matches a single segment, so
  // the `/api/v1/knowledge/*` endpoints, a different surface that keeps its
  // name, are never touched.
  async redirects() {
    return [
      ...COMPONENT_FAMILIES.filter((family) => family.kind === "block").map((family) => ({
        source: `/components/${family.slug}`,
        destination: catalogPath(family),
        permanent: true,
      })),
      ...MERGED_ICON_SLUGS.map((slug) => ({
        source: `/components/${slug}`,
        destination: "/components/icons",
        permanent: true,
      })),
      { source: "/knowledge", destination: "/library", permanent: true },
      {
        source: "/knowledge/:tab",
        destination: "/library/:tab",
        permanent: true,
      },
      // Renamed to "General". Redirecting from a page under a loading boundary
      // crashed the client ("Rendered more hooks"), so the server answers it.
      { source: "/settings/organization", destination: "/settings/general", permanent: true },
      { source: "/settings/theme", destination: "/settings/preferences", permanent: true },
    ];
  },
  experimental: {
    // Client Router Cache lifetime for dynamic segments (Next 16 default: 0 —
    // every soft navigation refetches the full RSC payload). Every admin page
    // is force-dynamic, so 0 makes back-and-forth navigation between admin
    // screens pay the whole session + org + shell round-trip chain each time.
    // 30s keeps recently visited pages instant; Server Actions still refresh
    // mutated data immediately (revalidatePath bypasses this window). A
    // signed-out user can soft-navigate back into cached segments for up to
    // 30s — middleware still gates every hard navigation and server request.
    //
    // `static` is the same window for a page that IntentLink fetched before
    // the click (components/ui/intent-link.tsx). Its default is five minutes,
    // which would open the Inbox as it was five minutes ago. Pages that
    // prerender carry their own lifetime and are not affected.
    staleTimes: {
      dynamic: 30,
      static: 30,
    },
    serverActions: {
      // Images (assistant avatars, org logos, profile photos) no longer travel
      // through Server Actions as base64, they upload their binary directly to
      // object storage (see lib/storage/assets.ts). The cap that remains is
      // solely for knowledge file uploads, whose Server Action would otherwise
      // hit the default 1 MB limit and reject most PDFs. Vercel still enforces
      // its own ~4.5 MB request body limit, so larger files need a
      // direct-to-storage path.
      bodySizeLimit: "50mb",
    },
    // The middleware reads every request body before the Server Action does,
    // and keeps only the first 10 MB unless told otherwise. A knowledge file
    // between 10 MB and the 25 MB the upload forms accept therefore arrived cut
    // short and failed with a 500 on any deployment that is not behind Vercel's
    // own smaller limit. `src/upload-body-limit.test.ts` holds the two together.
    proxyClientMaxBodySize: "30mb",
  },
};

export default nextConfig;
