import { readdirSync, readFileSync } from "node:fs";
import { join, relative, sep } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The service role passes the database's sign-in gate (20261229120000), so a
 * file that reaches for it has to be sure of the caller first. For a Member
 * that is a session gate: every one of them ends in `getSession`, whose first
 * read is the one the database refuses. Checking the token alone
 * (`getClaims`) and then using the service role would let an ended or
 * unfinished sign-in through.
 */

const SRC = join(__dirname, "..");
const SERVICE_CLIENT =
  /@\/lib\/(service-db|widget-db|runtime-db|relay-db|supabase\/service|slack\/|storage\/)|\b(getServiceRoleDb|getWidgetDb|getRuntimeDb|getRelayDb|createSupabaseServiceClient|objectStorageClient)\b/;
const SESSION_GATE =
  /\b(getSession|getSessionState|requireSession|requireMember|requirePageMember|requireAccount|requireSettingsTab|serveAdminDownload|runOperation|runPageOperation|orgMutation|consoleSession|runConsoleOperation)\(/;

/** Who else may use the service role, and what stands in for the session. */
const OTHER_CALLERS: [RegExp, string][] = [
  [/^app\/api\/cron\//, "The scheduler, behind the shared secret of withCronAuth."],
  [/^app\/api\/v1\//, "An Organization API key, resolved by resolveApiKeyContext."],
  [/^app\/api\/mcp\//, "An Organization API key, resolved by resolveApiKeyContext."],
  [/^app\/(api\/)?widget\//, "A Visitor, who has no Member session."],
  [/^app\/api\/flows\/\[flowId\]\/trigger\/route\.ts$/, "An inbound Flow call, behind the Flow's own token."],
  [/^app\/api\/webhooks\/\[subscriptionId\]\/route\.ts$/, "A callback, behind its signed subscription token."],
  [/^app\/api\/slack\/events\/route\.ts$/, "Slack, behind its raw body signature."],
  [/^app\/api\/email\/inbound\/route\.ts$/, "Resend, behind its raw body signature."],
  [/^app\/api\/ee\/stripe\/webhook\/route\.ts$/, "Stripe, behind its signature."],
];

function files(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const path = join(dir, entry.name);
    if (entry.isDirectory()) return files(path);
    return /\.tsx?$/.test(entry.name) && !/\.test\.tsx?$/.test(entry.name) ? [path] : [];
  });
}

const sources = files(SRC).map((path) => ({
  file: relative(SRC, path).split(sep).join("/"),
  text: readFileSync(path, "utf8"),
}));
const entries = sources.filter(({ file, text }) => file.startsWith("app/") || /^["']use server["']/m.test(text));

describe("the service role behind a finished sign-in", () => {
  it("is reached only after a session gate, or by a caller who is no Member", () => {
    const using = entries.filter(({ text }) => SERVICE_CLIENT.test(text));
    expect(using.length).toBeGreaterThan(20);
    const open = using.filter(
      ({ file, text }) => !SESSION_GATE.test(text) && !OTHER_CALLERS.some(([pattern]) => pattern.test(file))
    );
    expect(open.map(({ file }) => file)).toEqual([]);
  });

  it("reads the token itself in two places only", () => {
    const calls = sources.filter(({ text }) => /\.getClaims\(\)/.test(text.replace(/^\s*(\*|\/\/).*$/gm, "")));
    expect(calls.map(({ file }) => file).sort()).toEqual(["lib/auth.ts", "middleware.ts"]);
  });
});
