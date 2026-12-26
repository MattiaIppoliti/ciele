import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

/**
 * No console screen reads a caught error's `message` itself.
 *
 * A production build redacts the message of everything a Server Action throws,
 * so a direct read shows the framework's placeholder and loses the refusal's
 * own words. `actionErrorMessage(error, fallback)` reads both correctly
 * (`lib/action-error.ts`). This scans the client sources for any other read, and
 * the few that are right as they are carry their reason below.
 */
const SRC = fileURLToPath(new URL("../../", import.meta.url));

/** `file: expression` for each direct read that stays, and why. */
const DIRECT_READS: Record<string, string> = {
  "app/error.tsx: error.message":
    "the error page shows a reference: it asks actionRefusalWords and the digest first",
  "components/assistant/flow-connector-config.tsx: result.error.message":
    "a ConnectorError the action returned as data, never thrown",
  "components/assistant/flow-connector-config.tsx: outcome.error.message":
    "a ConnectorError the test run returned as data, never thrown",
  "components/assistant/flow-step-config.tsx: result.error.message":
    "the error an API request test returned as data, shown with its code",
  "components/assistant/flows-agent-panel.tsx: outcome.error.message":
    "runTurn never throws: its outcome carries the sentence it wrote for the reader",
  "components/assistant/preview-panel.tsx: outcome.error.message":
    "runTurn never throws: its outcome carries the sentence it wrote for the reader",
  "components/teammates/teammate-workspace.tsx: outcome.error.message":
    "runTurn never throws: its outcome carries the sentence it wrote for the reader",
  "components/help-desks/channel-panel.tsx: error.message":
    "the form's own validation state, not a caught error",
  "components/inbox/preflight-record.tsx: failure.message":
    "the failure stored on a pre-flight record, not a caught error",
  "components/insights/dashboard/assistant-availability-card.tsx: error.message":
    "component state already filled through actionErrorMessage",
};

/** Client code outside `components/` that carries no "use client" of its own. */
const CLIENT_MODULES = new Set(["lib/toast.ts"]);
/** The Widget is a Visitor's surface, with its own copy and its own owner. */
const SKIPPED = /^components\/widget\//;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return sources(path);
    return /\.tsx?$/.test(entry.name) && !entry.name.includes(".test.") ? [path] : [];
  });
}

function isClientSource(file: string, text: string): boolean {
  if (SKIPPED.test(file)) return false;
  return file.startsWith("components/") || CLIENT_MODULES.has(file) || /^\s*["']use client["']/m.test(text);
}

/** Every error-like value whose `message` the source reads, optional chaining removed. */
function directReads(text: string): string[] {
  const code = text.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|\s)\/\/.*$/gm, "$1");
  const caught = [...code.matchAll(/\bcatch\s*\(\s*(?:async\s*)?\(?\s*(\w+)/g)].map((match) => match[1]);
  const names = ["error", "err", "e", "cause", "caught", "failure", "reason", "\\w+Error", ...caught].join("|");
  const read = new RegExp(
    `(?<![\\w.])((?:\\w+\\??\\.)*(?:${names}))\\??\\.message\\b|\\(\\s*(\\w+) as (?:Error|\\{[^}]*\\})\\s*\\)\\??\\.message\\b`,
    "g",
  );
  return [...code.matchAll(read)].map((match) => `${(match[1] ?? match[2]).replaceAll("?", "")}.message`);
}

describe("caught errors on the console's screens", () => {
  it("are read through actionErrorMessage, or explained here", () => {
    const found = new Set(
      sources(SRC).flatMap((path) => {
        const file = relative(SRC, path).replaceAll("\\", "/");
        const text = readFileSync(path, "utf8");
        return isClientSource(file, text) ? directReads(text).map((read) => `${file}: ${read}`) : [];
      }),
    );
    expect([...found].filter((site) => !(site in DIRECT_READS))).toEqual([]);
    // A reason outlives its site otherwise, and would excuse the next one.
    expect(Object.keys(DIRECT_READS).filter((site) => !found.has(site))).toEqual([]);
  });

  it("finds a direct read however it is written", () => {
    expect(directReads('catch (error) { toast.error(error instanceof Error ? error.message : "x"); }')).toEqual([
      "error.message",
    ]);
    expect(directReads("run().catch((problem) => setError(problem?.message))")).toEqual(["problem.message"]);
    expect(directReads("catch (thrown) { setError((thrown as Error).message); }")).toEqual(["thrown.message"]);
    expect(directReads('catch (error) { toast.error(actionErrorMessage(error, "x")); } // error.message')).toEqual([]);
    expect(directReads("const visible = props.message;")).toEqual([]);
  });
});
