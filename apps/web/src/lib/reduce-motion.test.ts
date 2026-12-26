import { readFileSync, readdirSync } from "node:fs";
import { createRequire } from "node:module";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import reduceMotion from "../../postcss-reduce-motion.mjs";

const require = createRequire(import.meta.url);
// The build's own postcss, so this adds no dependency.
const postcss = createRequire(require.resolve("@tailwindcss/postcss"))("postcss");
const run = (css: string): string =>
  postcss([reduceMotion()]).process(css, { from: undefined }).css.replace(/\s+/g, " ").trim();
const ON = 'html[data-motion="reduce"]';

describe("the Reduce motion CSS step", () => {
  it("repeats a reduced rule under the switch and keeps the device's", () => {
    expect(run("@media (prefers-reduced-motion: reduce) { .a, .b { animation: none } }")).toBe(
      `@media (prefers-reduced-motion: reduce) { .a, .b { animation: none } } :where(${ON}) .a, :where(${ON}) .b { animation: none }`
    );
  });

  it("scopes a rule nested in a utility", () => {
    const css = run(".u { @media (prefers-reduced-motion: reduce) { animation: none } }");
    expect(css).toContain(`:where(${ON}) & { animation: none }`);
  });

  it("switches a no-preference rule off", () => {
    expect(run("@media (prefers-reduced-motion: no-preference) { .a { animation: x } }")).toContain(
      ':where(html:not([data-motion="reduce"])) .a'
    );
  });

  it("keeps the rest of a compound query, and reaches <html> and view transitions", () => {
    expect(run("@media (min-width: 40rem) and (prefers-reduced-motion: reduce) { .a { top: 0 } }")).toContain(
      `@media (min-width: 40rem) { :where(${ON}) .a`
    );
    const css = run("@media (prefers-reduced-motion: reduce) { :root { --x: 0 } ::view-transition-old(p) { animation: none } }");
    expect(css).toContain(':root:where([data-motion="reduce"])');
    expect(css).toContain(`${ON}::view-transition-old(p)`);
  });
});

const SRC = fileURLToPath(new URL("..", import.meta.url));

it("asks about motion in one place", () => {
  // Pages the switch never reaches, the settings row that shows the device's
  // own answer, and the small icons, which keep moving by design.
  const allowed = [
    /^components\/(home|marketing)\//,
    /^components\/settings\/preferences-client\.tsx$/,
    /^components\/chat\/border-beam\/styles\.ts$/,
    /^components\/ui\/(animated-icon|feather-icon|icons\/[\w-]+)\.tsx$/,
    /^lib\/hooks\/use-pointer-seen\.ts$/,
  ];
  const offenders = readdirSync(SRC, { recursive: true, encoding: "utf8" })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\./.test(file) && !allowed.some((rule) => rule.test(file)))
    .filter((file) => {
      const source = readFileSync(join(SRC, file), "utf8");
      return (
        /"\(prefers-reduced-motion/.test(source) ||
        /import \{[^}]*\buseReducedMotion\b[^}]*\} from ["']motion\/react["']/.test(source)
      );
    })
    .map((file) => relative(".", file));
  expect(offenders).toEqual([]);
});
