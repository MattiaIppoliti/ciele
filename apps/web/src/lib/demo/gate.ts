import { DEMO_MEETING_NOTES } from "./meeting-notes";
import { DEMO_NOTICE } from "./mode";

/**
 * What the middleware does with a request to the public demo before any route
 * runs. A pure function over (method, path), so the whole perimeter is one
 * table a test can read.
 *
 * Fail closed: a request that would change something, or that belongs to a
 * surface the demo does not have (the API, MCP, sign-in, cron, OAuth, a local
 * connector), is refused here even if its own handler would have refused too.
 * A new API route is therefore readable in the demo and never writable.
 */
export type DemoDecision =
  | { kind: "next" }
  /** The scripted turn answers in place of the model. */
  | { kind: "turn"; surface: DemoSurface; id: string }
  /** A written answer stands in for a model outside a chat. */
  | { kind: "answer"; surface: DemoAnswerSurface; id: string }
  | { kind: "redirect"; path: string }
  /** `body: null` answers with no content. */
  | { kind: "respond"; status: number; body: unknown };

const CHAT_ROUTES: { pattern: RegExp; surface: DemoSurface }[] = [
  { pattern: /^\/api\/teammates\/channels\/([^/]+)\/chat$/, surface: "channel" },
  { pattern: /^\/api\/teammates\/([^/]+)\/chat$/, surface: "teammate" },
  { pattern: /^\/api\/assistants\/([^/]+)\/flows-agent\/chat$/, surface: "flows" },
  { pattern: /^\/api\/widget\/([^/]+)\/chat$/, surface: "assistant" },
  { pattern: /^\/api\/preview\/chat$/, surface: "assistant" },
];

/** What answers a Member outside a chat. The Tasks route names its source in the body. */
const ANSWER_ROUTES: { pattern: RegExp; surface: DemoAnswerSurface }[] = [
  { pattern: /^\/api\/inbox\/conversations\/([^/]+)\/draft$/, surface: "draft" },
  { pattern: /^\/api\/inbox\/conversations\/([^/]+)\/summary$/, surface: "summary" },
  { pattern: /^\/api\/work\/suggestions$/, surface: "tasks" },
];

export type DemoAnswerSurface = "draft" | "summary" | "tasks";

export type DemoSurface = "teammate" | "channel" | "flows" | "assistant";

/**
 * How the middleware tells the scripted turn which chat it answers. Headers
 * rather than a query: behind a rewrite, a route handler reads the URL the
 * browser asked for, not the one it was sent to.
 */
export const DEMO_TURN_PATH = "/api/demo/turn";
export const DEMO_ANSWER_PATH = "/api/demo/answer";
export const DEMO_SURFACE_HEADER = "x-ciele-demo-surface";
export const DEMO_ID_HEADER = "x-ciele-demo-id";

/** Surfaces the demo has none of, whatever the method. */
const CLOSED_API =
  /^\/api\/(?:applications|chat\/reactions|cron|ee|email|flows|local-connector|local-subscriptions|mcp|slack|sso|v1|webhooks)(?:\/|$)/;

/** Pages about an account: there is none, so they lead to the console. */
const ACCOUNT_PAGES = /^\/(?:login|signup|join|onboarding|auth|application-connect|subscription-connect)(?:\/|$)/;

/** Events reported in passing. Accepted and dropped. */
const DROPPED = /^\/api\/(?:cookie-consent|preview\/trigger|widget\/[^/]+\/(?:trigger|feedback|conversation-feedback|satisfaction))$/;

const ESCALATION = /^\/api\/widget\/[^/]+\/escalation$/;

const MEETING_NOTES = /^\/api\/work\/meetings\/([^/]+)\/notes$/;

const refused: DemoDecision = { kind: "respond", status: 403, body: { error: DEMO_NOTICE } };

export function demoDecision(method: string, pathname: string, started: boolean): DemoDecision {
  const reading = method === "GET" || method === "HEAD" || method === "OPTIONS";
  if (!pathname.startsWith("/api/")) {
    if (ACCOUNT_PAGES.test(pathname)) return { kind: "redirect", path: "/teammates" };
    // A first visit opens on Ciele AI; later, `/` is the start page again.
    if (pathname === "/" && reading && !started) return { kind: "redirect", path: "/teammates" };
    return { kind: "next" };
  }
  // Reactions are read under every answer, and a scripted one has none.
  if (reading && pathname === "/api/chat/reactions") {
    return { kind: "respond", status: 200, body: { reactions: [], actorId: "" } };
  }
  if (CLOSED_API.test(pathname)) return refused;
  if (reading) return { kind: "next" };
  if (method === "POST") {
    for (const { pattern, surface } of CHAT_ROUTES) {
      const match = pattern.exec(pathname);
      if (match) {
        return { kind: "turn", surface, id: match[1] ?? "" };
      }
    }
    for (const { pattern, surface } of ANSWER_ROUTES) {
      const match = pattern.exec(pathname);
      if (match) return { kind: "answer", surface, id: match[1] ?? "" };
    }
    // Visitors of the demo do not see each other, and a refusal here would be an error every few seconds.
    if (pathname === "/api/presence") return { kind: "respond", status: 200, body: { others: [] } };
    if (DROPPED.test(pathname)) return { kind: "respond", status: 204, body: null };
    // The form confirms as a delivered one does; nothing is sent.
    if (ESCALATION.test(pathname)) return { kind: "respond", status: 200, body: {} };
    const meeting = MEETING_NOTES.exec(pathname);
    if (meeting) {
      const notes = Object.hasOwn(DEMO_MEETING_NOTES, meeting[1]!) ? DEMO_MEETING_NOTES[meeting[1]!] : null;
      return notes
        ? { kind: "respond", status: 200, body: notes }
        : { kind: "respond", status: 404, body: { error: "Meeting not found" } };
    }
  }
  return refused;
}
