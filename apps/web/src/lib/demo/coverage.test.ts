import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

import { demoDecision } from "./gate";

/**
 * Keeps demo.ciele.app in step with the product, API side. The gate refuses a
 * write it does not know with "Demo: changes are not saved", which is right for
 * a save and wrong for a feature that answers: an AI draft would look broken.
 *
 * **When this fails on a route you added:** if it answers the visitor (a chat,
 * a draft, a summary), give it a scripted answer in `gate.ts`. If it only
 * saves, name it below.
 */
const REFUSED_ON_PURPOSE = [
  // They save something, or sign in to another service.
  "/api/applications/connect/[provider]",
  "/api/applications/oauth/[provider]/start",
  "/api/operator-presence",
  "/api/teammates/integrations/[connectionId]/[provider]",
  "/api/widget/[assistantId]/attachments",
  "/api/widget/[assistantId]/memories",
  // The reaction is kept in the tab (`reactions.ts`); the read is answered by the gate.
  "/api/chat/reactions",
  // Reads the visitor's own file for a meeting the demo would not keep.
  "/api/work/meetings/transcript",
  // Expires a cache; no page calls it.
  "/api/insights",
  // They need a microphone and a model, or a remote computer.
  "/api/preview/voice/[operation]",
  "/api/teammates/[teammateId]/computer",
  "/api/widget/[assistantId]/voice/[operation]",
  // Reached only through the gate's own rewrites.
  "/api/demo/turn",
  "/api/demo/answer",
  // A mail provider calls it, and the demo has no mail domain. A sample email thread is in the Inbox.
  "/api/email/inbound",
];

/** Machine surfaces the gate closes whole; `gate.test.ts` pins them. */
const MACHINE = /^\/api\/(?:cron|ee|flows|local-connector|local-subscriptions|mcp|slack|sso|v1|webhooks)\//;

const API = join(__dirname, "../../app/api");

function routes(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? routes(path) : entry.name === "route.ts" ? [path] : [];
  });
}

describe("what the public demo refuses", () => {
  it("is a save or a named exception, never a new feature by accident", () => {
    const refused = routes(API).flatMap((file) => {
      const path = `/api/${relative(API, file).replace(/\/?route\.ts$/, "")}`;
      if (MACHINE.test(`${path}/`)) return [];
      const source = readFileSync(file, "utf8");
      const writes = ["POST", "PUT", "PATCH", "DELETE"].filter((method) => new RegExp(`export [^\\n]*\\b${method}\\b`).test(source));
      const closed = writes.filter((method) => {
        const decision = demoDecision(method, path.replace(/\[[^\]]+\]/g, "x"), true);
        return decision.kind === "respond" && decision.status === 403;
      });
      return closed.length > 0 ? [path] : [];
    });
    expect(refused.sort()).toEqual([...REFUSED_ON_PURPOSE].sort());
  });
});
