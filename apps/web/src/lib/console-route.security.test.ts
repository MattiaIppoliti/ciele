import { readdirSync, readFileSync } from "node:fs";
import { join, relative } from "node:path";
import { ZodError } from "zod";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { OperationError, type Operation } from "@ciele/ops";

const mocks = vi.hoisted(() => ({ run: vi.fn(), session: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSession: mocks.session }));
vi.mock("@/lib/authz", () => ({ CapabilityRefusedError: class CapabilityRefusedError extends Error {} }));
vi.mock("@/lib/operations", () => ({ runOperation: mocks.run }));
import { CapabilityRefusedError } from "@/lib/authz";
import { consoleSession, runConsoleOperation } from "./console-route";

const op = { name: "things.do" } as unknown as Operation<unknown, unknown>;
const OWN = { host: "ciele.test", origin: "https://ciele.test" };
const OTHER = { host: "ciele.test", origin: "https://evil.test" };
const request = (method = "POST", headers: Record<string, string> = OWN, signal?: AbortSignal) =>
  new Request("https://ciele.test/api/things", { method, headers, signal });

beforeEach(() => {
  mocks.run.mockReset();
  mocks.session.mockReset().mockResolvedValue({ organization: { id: "org" }, userId: "member" });
});

describe("consoleSession", () => {
  it.each(["POST", "PUT", "PATCH", "DELETE"])("refuses %s from another site before it reads the session", async (method) => {
    const answer = await consoleSession(request(method, OTHER));
    expect((answer as Response).status).toBe(403);
    expect(mocks.session).not.toHaveBeenCalled();
  });

  it("lets our own pages and a plain read through", async () => {
    expect(await consoleSession(request())).toMatchObject({ userId: "member" });
    expect(await consoleSession(request("GET", OTHER))).toMatchObject({ userId: "member" });
  });

  it.each([null, { organization: null, userId: "member" }])("answers 401 without an Organization", async (session) => {
    mocks.session.mockResolvedValue(session);
    expect(((await consoleSession(request())) as Response).status).toBe(401);
  });
});

describe("runConsoleOperation", () => {
  it("answers the result", async () => {
    mocks.run.mockResolvedValue({ ok: true });
    expect(await runConsoleOperation(request(), op, { id: "1" })).toEqual({ result: { ok: true } });
    expect(mocks.run).toHaveBeenCalledWith(op, { id: "1" }, { signal: undefined });
  });

  it("reads no body for a caller it refuses", async () => {
    const read = vi.fn();
    mocks.session.mockResolvedValue(null);
    await runConsoleOperation(request(), op, read);
    expect(read).not.toHaveBeenCalled();
  });

  it.each([
    [new CapabilityRefusedError("inbox:view"), 403, "Not you"],
    [new ZodError([]), 400, "Type something"],
    [new OperationError("invalid_input", "Too short"), 400, "Too short"],
    [new OperationError("not_found", "Gone"), 404, "Gone"],
    [new OperationError("conflict", "Taken"), 409, "Taken"],
  ])("answers a refusal as { error }, never cached", async (error, status, words) => {
    mocks.run.mockRejectedValue(error);
    const answer = (await runConsoleOperation(request(), op, {}, { forbidden: "Not you", invalid: "Type something" })) as Response;
    expect(answer.status).toBe(status);
    expect(await answer.json()).toEqual({ error: words });
    expect(answer.headers.get("cache-control")).toContain("no-store");
  });

  it("tells a cancelled request from a timeout, and throws a real failure", async () => {
    const controller = new AbortController();
    controller.abort();
    mocks.run.mockRejectedValue(new Error("stopped"));
    const cancelled = request("POST", OWN, controller.signal);
    expect(((await runConsoleOperation(cancelled, op, {}, { signal: cancelled.signal })) as Response).status).toBe(499);
    expect(((await runConsoleOperation(request(), op, {}, { signal: controller.signal })) as Response).status).toBe(504);
    await expect(runConsoleOperation(request(), op, {})).rejects.toThrow("stopped");
  });
});

/** Called by a machine or a Visitor's Widget, each with a check of its own; the console cookie opens none of them. */
const NOT_CONSOLE = /^\/api\/(?:cron|demo|ee|email|flows|mcp|slack|sso|v1|webhooks|widget|teammates\/integrations)\//;

/** A write with another check, and why. */
const OWN_CHECK: Record<string, string> = {
  "/api/cookie-consent": "Open to a signed-out visitor; it checks its origin itself.",
  "/api/insights": "Asks for the Insights Capability; it calls isSameOriginRequest itself.",
  "/api/local-connector/relay/exchange": "The connector's own token.",
  "/api/local-connector/relay/jobs": "The connector's own token.",
  "/api/local-connector/relay/pair": "Requires an Origin, and that it is ours.",
  "/api/local-subscriptions/[provider]": "Loopback only, and requires an Origin that is ours.",
};

const API = join(__dirname, "../app/api");
const files = (dir: string): string[] =>
  readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    return entry.isDirectory() ? files(path) : entry.name === "route.ts" ? [path] : [];
  });

it("every console write starts with the shared check", () => {
  const unchecked = files(API).flatMap((file) => {
    const path = `/api/${relative(API, file).replace(/\/?route\.ts$/, "")}`;
    const source = readFileSync(file, "utf8");
    if (NOT_CONSOLE.test(`${path}/`) || !/export [^\n]*\b(?:POST|PUT|PATCH|DELETE)\b/.test(source)) return [];
    return /\b(?:consoleSession|runConsoleOperation)\(\s*request/.test(source) ? [] : [path];
  });
  expect(unchecked.sort()).toEqual(Object.keys(OWN_CHECK).sort());
});
