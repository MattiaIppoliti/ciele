import { readFileSync, readdirSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * A border utility that names an undeclared custom property compiles, lints and
 * type-checks, and then falls back to `currentColor`: a white outline in the
 * dark themes and a black one in the light. The integration dialog and the
 * hover state of every Select shipped that way.
 */
const WEB = join(__dirname, "..");
const UI = join(__dirname, "../../../../packages/ui/src");
const BORDER_VARIABLE =
  /\b(?:border|divide|outline|ring)(?:-[trblxyse])?-(?:\[var\((--[\w-]+)\)\]|\((--[\w-]+)\))/g;

function files(root: string): string[] {
  return readdirSync(root, { recursive: true, encoding: "utf8" })
    .filter((path) => /\.(css|tsx?)$/.test(path) && !path.endsWith(".test.ts"))
    .map((path) => join(root, path));
}

const sources = [...files(WEB), ...files(UI)].map((path) => ({
  path: relative(WEB, path),
  text: readFileSync(path, "utf8"),
}));

/** Declared in CSS (`--x:`), in a style object (`"--x":`) or a class (`[--x:…]`). */
const declared = new Set(
  sources.flatMap(({ text }) =>
    [...text.matchAll(/(--[\w-]+)["'`]?\]?\s*:/g)].map((match) => match[1])
  )
);

const used = sources.flatMap(({ path, text }) =>
  [...text.matchAll(BORDER_VARIABLE)].map((match) => ({
    path,
    variable: match[1] ?? match[2],
  }))
);

describe("border colours", () => {
  it("finds the border utilities that read a variable", () => {
    expect(used.length).toBeGreaterThan(0);
  });

  it("only read variables that something declares", () => {
    expect(used.filter(({ variable }) => !declared.has(variable))).toEqual([]);
  });
});
