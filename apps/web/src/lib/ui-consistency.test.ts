import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { fileURLToPath } from "node:url";
import { expect, it } from "vitest";

/** DESIGN.md §2.5 and §3, for the product UI: one title scale, one Button. */

const SRC = fileURLToPath(new URL("..", import.meta.url));

// The public site, sign in, the Visitor's widget and vendored galleries have
// their own type; the chat and the document reader render headings somebody else wrote.
const EXEMPT =
  /^(app\/\((marketing|auth)\)|app\/widget|components\/(home|marketing|auth|contact|widget|component-catalog|agents|charts|spectrumui|smoothui|spaceui|core|v1|arc|orbs|block)\/|components\/chat\/(chat-markdown|rail-panel|study-exercise|identity-gate)|components\/assistant\/preview-escalation|components\/knowledge\/document-content)/;

const files = readdirSync(SRC, { recursive: true, encoding: "utf8" })
  .filter((path) => path.endsWith(".tsx") && !path.endsWith(".test.tsx"))
  .map((path) => ({ path: relative(SRC, join(SRC, path)), source: readFileSync(join(SRC, path), "utf8") }))
  .filter(({ path }) => !EXEMPT.test(path));

/** Every opening tag of `name`, whole, with braces and strings skipped over. */
function openingTags(source: string, name: string): { tag: string; line: number }[] {
  const tags: { tag: string; line: number }[] = [];
  for (const match of source.matchAll(new RegExp(`<${name}(?=[\\s>])`, "g"))) {
    let depth = 0;
    let quote = "";
    let end = match.index + match[0].length;
    for (; end < source.length; end++) {
      const char = source[end];
      if (quote) {
        if (char === quote) quote = "";
      } else if (char === '"' || char === "`") quote = char;
      else if (char === "{") depth++;
      else if (char === "}") depth--;
      else if (char === ">" && depth === 0) break;
    }
    tags.push({
      tag: source.slice(match.index, end + 1),
      line: source.slice(0, match.index).split("\n").length,
    });
  }
  return tags;
}

/** The tag's own literal classes, not those of an element passed as a prop. */
function ownClasses(tag: string): string[] {
  const match = /\sclassName="([^"]*)"/.exec(tag);
  if (!match) return [];
  const before = tag.slice(0, match.index);
  if (before.split("{").length !== before.split("}").length) return [];
  return match[1].split(/\s+/).filter(Boolean);
}

const TITLE_STYLES = new Set([
  "text-display font-semibold",
  "text-2xl font-semibold",
  "text-lg font-semibold",
  "text-sm font-semibold",
  "text-sm font-medium",
  "text-xs font-medium",
]);

it("draws every console title at a step of the title scale", () => {
  const off = files.flatMap(({ path, source }) =>
    openingTags(source, "h[1-4]").flatMap(({ tag, line }) => {
      const classes = ownClasses(tag);
      const size = classes.find((c) => /^text-(display|2xs|xs|sm|base|lg|\d?xl)$/.test(c));
      if (!size) return [];
      const weight = classes.find((c) => /^font-(normal|medium|semibold|bold)$/.test(c)) ?? "no weight";
      const tight = classes.some((c) => /^tracking-tight/.test(c));
      return TITLE_STYLES.has(`${size} ${weight}`) && !tight ? [] : [`${path}:${line} ${classes.join(" ")}`];
    })
  );
  expect(off).toEqual([]);
});

it("leaves a Button's look to variant and size", () => {
  // `button.css` is unlayered, so these utilities lose to it: the class reads as
  // a smaller or a red button and the screen shows the default one.
  const look =
    /^(h-\d+|p[xy]?-[\d.]+|rounded(-\w+)?|font-(medium|semibold|bold)|text-(2xs|xs|sm|base|lg|destructive|foreground|muted-foreground)|bg-[\w-]+|shadow(-\w+)?)$/;
  const off = files.flatMap(({ path, source }) =>
    openingTags(source, "Button").flatMap(({ tag, line }) => {
      const dead = ownClasses(tag).filter((c) => look.test(c));
      return dead.length ? [`${path}:${line} ${dead.join(" ")}`] : [];
    })
  );
  expect(off).toEqual([]);
});

it("gives a field or a select the one control height", () => {
  // Tasks and Projects are the measure: 32px, or 28px in a dense toolbar.
  const off = files.flatMap(({ path, source }) =>
    ["Input", "PasswordInput", "SelectTrigger"].flatMap((name) =>
      openingTags(source, name).flatMap(({ tag, line }) => {
        const tall = ownClasses(tag).filter((c) => /^(min-)?h-(9|1\d)$/.test(c));
        return tall.length ? [`${path}:${line} ${tall.join(" ")}`] : [];
      })
    )
  );
  expect(off).toEqual([]);
});
