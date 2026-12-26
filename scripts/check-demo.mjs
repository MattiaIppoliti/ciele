#!/usr/bin/env node
// Opens every page of the public demo and fails on one that is broken.
//
//   node scripts/check-demo.mjs [origin]     (default https://demo.ciele.app)
//
// Starts from the console pages this checkout has, so a page that shipped a
// minute ago is opened without anyone listing it, then follows the links those
// pages show. Reads only. Runs after each publication of the demo
// (.github/workflows/demo-check.yml).

import { readdirSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const origin = new URL(process.argv[2] ?? "https://demo.ciele.app").origin;
const PAGES = path.join(path.dirname(fileURLToPath(import.meta.url)), "../apps/web/src/app/(admin)");
const MAX_PAGES = 250;
const WORKERS = 6;
const TIMEOUT_MS = 30_000;

/** Console pages with a fixed address: no `[id]`, route groups dropped. */
function fixedPages(dir, route = "") {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    if (entry.name === "page.tsx") return [route || "/"];
    if (!entry.isDirectory() || entry.name.startsWith("[")) return [];
    return fixedPages(path.join(dir, entry.name), entry.name.startsWith("(") ? route : `${route}/${entry.name}`);
  });
}

/** Next.js marks a redirect and a part drawn only in the browser the same way as an error. */
const NOT_AN_ERROR = /^(?:NEXT_REDIRECT|BAILOUT_TO_CLIENT_SIDE_RENDERING)/;

/** What is wrong with an answer, or null. A page can fail after its 200 was sent. */
function problem(status, html) {
  if (status >= 400) return `answered ${status}`;
  const failed = [...html.matchAll(/data-dgst="([^"]*)"/g)].find(([, digest]) => !NOT_AN_ERROR.test(digest));
  return failed ? `a part of the page failed (${failed[1]})` : null;
}

/** Platform reporting is closed to every Organization but one, so the demo answers "not found". */
const CLOSED = new Set(["/insights/admin"]);

const start = fixedPages(PAGES).filter((page) => !CLOSED.has(page));
const seen = new Set(start);
/** Only the console is followed: the website and the component gallery hold no demo data. */
const areas = new Set(start.map((page) => page.split("/")[1]));
const queue = [...seen];
const broken = [];
let opened = 0;

async function open(page) {
  opened += 1;
  try {
    const response = await fetch(origin + page, {
      headers: { cookie: "ciele_demo_started=1" },
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
    const html = await response.text();
    const wrong = problem(response.status, html);
    if (wrong) broken.push(`${page}: ${wrong}`);
    for (const [, href] of html.matchAll(/<a\b[^>]*?\shref="(\/[^"#?]*)/g)) {
      if (!areas.has(href.split("/")[1]) || CLOSED.has(href) || seen.has(href) || seen.size >= MAX_PAGES) continue;
      seen.add(href);
      queue.push(href);
    }
  } catch (error) {
    broken.push(`${page}: ${error instanceof Error ? error.message : error}`);
  }
}

while (queue.length > 0) {
  await Promise.all(queue.splice(0, WORKERS).map(open));
}

console.log(`${opened} pages of ${origin} opened, ${broken.length} broken.`);
for (const line of broken) console.error(`  ${line}`);
process.exitCode = broken.length > 0 ? 1 : 0;
