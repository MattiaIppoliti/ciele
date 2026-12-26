import { readFileSync, readdirSync } from "node:fs";
import { isValidElement } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { SETTINGS_HOME } from "@/components/settings/settings-nav";
import { SettingsRedirect } from "@/components/settings/settings-redirect";

const member = vi.hoisted(() => ({ current: { role: "viewer", capabilities: [] as string[] } }));
vi.mock("@/lib/authz", () => ({ requirePageMember: async () => member.current }));

import { settingsTabPage } from "./require-tab";

describe("settingsTabPage", () => {
  beforeEach(() => {
    member.current = { role: "viewer", capabilities: [] };
  });

  it("renders the tab for a Member its rule lets in, with the page's own props", async () => {
    member.current = { role: "admin", capabilities: ["members:view"] };
    const render = vi.fn((_member: unknown, props: { searchParams: string }) => `members ${props.searchParams}`);
    await expect(settingsTabPage("members", render)({ searchParams: "q" })).resolves.toBe("members q");
    expect(render).toHaveBeenCalledWith(member.current, { searchParams: "q" });
  });

  it("never runs the page for a Member the rule refuses, and sends them to their own settings", async () => {
    const render = vi.fn(() => "members");
    const answer = await settingsTabPage("members", render)({});
    expect(render).not.toHaveBeenCalled();
    // A client-side replace: the refusal must not be a redirect in the stream.
    expect(isValidElement(answer) && answer.type).toBe(SettingsRedirect);
    expect((answer as { props: { to: string } }).props.to).toBe(SETTINGS_HOME);
  });
});

/**
 * Every Settings page streams behind its own `loading.tsx`. A `redirect()` or
 * a `notFound()` thrown there reaches the browser in the stream, after the
 * skeleton is on screen, and that is the path that crashed
 * the console (React error 310). A page answers inside Settings instead.
 */
describe("Settings pages", () => {
  const root = new URL("../../app/(admin)/settings/", import.meta.url);
  const pages = readdirSync(root, { recursive: true })
    .filter((path): path is string => typeof path === "string" && /(?:^|\/)page\.tsx$/.test(path))
    .sort();

  it("finds the pages", () => {
    expect(pages.length).toBeGreaterThan(15);
  });

  it.each(pages)("%s does not redirect or 404 while it streams", (path) => {
    // Code only: several pages say in a comment which call they avoid.
    const code = readFileSync(new URL(path, root), "utf8")
      .split("\n")
      .filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line))
      .join("\n");
    expect(code).not.toMatch(/\b(?:redirect|permanentRedirect|notFound)\(/);
  });
});
