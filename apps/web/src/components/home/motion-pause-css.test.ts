import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../..");

/** The folders whose markup a public page renders. */
const PUBLIC_MARKUP = ["app/(marketing)", "components/home", "components/marketing", "components/motion"];

/** Loops these folders name but never run on a public page, each with the reason. */
const NEVER_RUNS_THERE: Record<string, string> = {
  "auth-grid-layer": "the marketing mock draws it with auth-grid-layer--static, which has no animation",
};

function markup(dir: string): string {
  return readdirSync(path.join(SRC, dir), { withFileTypes: true, recursive: true })
    .filter((entry) => entry.isFile() && entry.name.endsWith(".tsx"))
    .map((entry) => readFileSync(path.join(entry.parentPath, entry.name), "utf8"))
    .join("\n");
}

function rules(file: string): { selector: string; body: string }[] {
  const css = readFileSync(path.join(SRC, file), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
  return [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)].map(([, selector, body]) => ({ selector, body }));
}

const classesOf = (selector: string) => [...selector.matchAll(/\.([\w-]+)/g)].map((match) => match[1]);

describe("the pause control's CSS list", () => {
  it("holds every endless CSS animation a public page draws", () => {
    const all = [...rules("app/(marketing)/home.css"), ...rules("app/globals.css")];
    const held = new Set(
      all.filter((rule) => rule.selector.includes("[data-motion-paused]")).flatMap((rule) => classesOf(rule.selector)),
    );
    const tsx = PUBLIC_MARKUP.map(markup).join("\n");

    // A loop that runs only while the pointer or the focus is on it stops by itself.
    const loops = all.filter(
      (rule) => /animation[^;]*\binfinite\b/.test(rule.body) && !/:hover|:focus/.test(rule.selector),
    );
    expect(loops.length).toBeGreaterThan(5);

    const running = loops
      .map((rule) => classesOf(rule.selector))
      .filter((classes) => classes.some((name) => new RegExp(`[\\s"'\`]${name}[\\s"'\`]`).test(tsx)))
      .filter((classes) => !classes.some((name) => held.has(name) || name in NEVER_RUNS_THERE))
      .map((classes) => classes.join(" "));
    expect(running).toEqual([]);
  });
});

/* The header slides down by the release bar's height, so a control that waits
   under the header has to know the same number (home-shell.tsx sets it). */
describe("the pause control's place on a phone", () => {
  const home = rules("app/(marketing)/home.css");
  const shell = readFileSync(path.join(SRC, "components/home/home-shell.tsx"), "utf8");

  it("waits under the header and the release bar, with the cookie banner or without it", () => {
    const placed = home.filter((rule) => /top:\s*calc\([^;]*var\(--release-bar/.test(rule.body));
    expect(placed.map((rule) => rule.selector.trim())).toEqual([".home-motion-toggle"]);
    expect(shell).toContain('"--release-bar": `${topOffset}px`');
    expect(shell).toContain("topOffset={topOffset}");
  });

  it("is off the open menu, which covers the page behind it", () => {
    const covered = home.find((rule) => rule.selector.includes("[inert] > .home-motion-toggle"));
    expect(covered?.body).toMatch(/visibility:\s*hidden/);
    expect(shell).toMatch(/inert=\{menuOpen\}\s*>[\s\S]*<MotionToggle \/>/);
  });
});
