import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The Widget's sources hold no text that was decoded with the wrong charset.
 *
 * A file saved as UTF-8 and reopened as Windows-1252 turns every non-ASCII
 * character into two or three: a dash becomes "a-circumflex, euro sign, right
 * quote". That happened to `widget-chat.tsx`, and one of those runs was not
 * in a comment: it was the caret a Visitor saw at the end of every streaming
 * answer. Each such run starts with one of four Latin-1 letters followed by a
 * character from the Windows-1252 upper range, which English text and code do
 * not contain. The caret had lost its middle character to a later edit, so a
 * C1 control character on its own counts too: no source text has one.
 */
const MOJIBAKE =
  /[\u00C2\u00C3\u00E2\u00F0][\u0080-\u00BF\u0152\u0153\u0160\u0161\u0178\u017D\u017E\u0192\u02C6\u02DC\u2013-\u203A\u20AC\u2122]|[\u0080-\u009F]/;

const WIDGET_DIR = __dirname;
const LAUNCHER = join(__dirname, "..", "..", "..", "public", "widget.js");

function sources(): string[] {
  return [
    ...readdirSync(WIDGET_DIR)
      .filter((name) => /\.tsx?$/.test(name))
      .map((name) => join(WIDGET_DIR, name)),
    LAUNCHER,
  ];
}

describe("widget source encoding", () => {
  it("finds the run it is looking for", () => {
    // The caret as it shipped, and a dash as the comments had it.
    expect(MOJIBAKE.test("\u00E2\u2013\u008D")).toBe(true);
    expect(MOJIBAKE.test("\u00E2, \u008D")).toBe(true);
    expect(MOJIBAKE.test("lazy component \u00E2\u20AC\u201D React.lazy")).toBe(true);
    expect(MOJIBAKE.test("Concept \u2192 Source, caf\u00E9, \u258D, \u2026")).toBe(false);
  });

  it.each(sources())("%s has no mis-encoded text", (file) => {
    const offending = readFileSync(file, "utf8")
      .split("\n")
      .flatMap((line, index) => (MOJIBAKE.test(line) ? [`${index + 1}: ${line.trim().slice(0, 80)}`] : []));
    expect(offending).toEqual([]);
  });
});
