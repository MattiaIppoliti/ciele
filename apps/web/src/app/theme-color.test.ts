import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PREFS } from "@/lib/appearance/preferences";
import { THEME_COLORS } from "@/lib/appearance/theme-colors";

const globals = readFileSync(new URL("./globals.css", import.meta.url), "utf8");
const button = readFileSync(new URL("../../../../packages/ui/src/button.css", import.meta.url), "utf8");

function luminance(hex: string): number {
  const [r, g, b] = [1, 3, 5]
    .map((at) => parseInt(hex.slice(at, at + 2), 16) / 255)
    .map((c) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}
function contrast(a: string, b: string): number {
  const [light, dark] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (light! + 0.05) / (dark! + 0.05);
}
/** The first rule with this exact selector: the normal one, before "more contrast". */
function values(selector: string): Record<string, string> {
  const start = globals.indexOf(`${selector} {`);
  if (start < 0) throw new Error(`${selector} is not declared`);
  const body = globals.slice(start, globals.indexOf("}", start));
  return Object.fromEntries([...body.matchAll(/--([\w-]+): (#[0-9a-f]{6});/g)].map((m) => [m[1]!, m[2]!]));
}

// Every ground of both surfaces a link, a focus ring or a chart lands on.
const LIGHT = ["#f5f5f5", "#ebebeb", "#ffffff", "#f3f4f6", "#f7f8fa"];
const DARK = ["#010102", "#0f1011", "#141516", "#18191a", "#151b23", "#202830", "#28323d"];
const SHEETS = { light: ["#ffffff", "#f7f8fa"], dark: ["#0f1011", "#141516", "#202830"] };

describe.each(PREFS.themeColor.values.slice(1))("theme color %s", (name) => {
  const shared = values(`html[data-theme-color="${name}"]`);
  const light = values(`html.light[data-app-surface="admin"][data-theme-color="${name}"]`);
  const dark = values(`html.dark[data-app-surface="admin"][data-theme-color="${name}"]`);

  it("reads as text on every ground, and its label reads on it", () => {
    for (const ground of LIGHT) expect(contrast(light["tc-ink"]!, ground), ground).toBeGreaterThanOrEqual(4.5);
    for (const ground of DARK) expect(contrast(dark["tc-ink"]!, ground), ground).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#ffffff", light["tc-ink"]!)).toBeGreaterThanOrEqual(4.5);
    expect(contrast("#0f1011", dark["tc-ink"]!)).toBeGreaterThanOrEqual(4.5);
  });

  it("keeps the committing button's label at AA on both stops and on hover", () => {
    for (const stop of ["tc-top", "tc-bottom", "tc-hover-top", "tc-hover-bottom"]) {
      expect(contrast("#fafafa", shared[stop]!), stop).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("keeps every chart step visible on a card", () => {
    for (let step = 1; step <= 5; step++) {
      for (const sheet of SHEETS.light) expect(contrast(light[`chart-${step}`]!, sheet)).toBeGreaterThanOrEqual(3);
      for (const sheet of SHEETS.dark) expect(contrast(dark[`chart-${step}`]!, sheet)).toBeGreaterThanOrEqual(3);
    }
  });

  it("shows the button's own color as its swatch", () => {
    expect(THEME_COLORS.find((color) => color.value === name)?.swatch).toBe(shared["tc-bottom"]);
  });
});

it("offers every theme color, and Neutral has no rule of its own", () => {
  expect(THEME_COLORS.map((color) => color.value)).toEqual([...PREFS.themeColor.values]);
  expect(globals).not.toContain('data-theme-color="neutral"');
});

it("leaves the primary button's color to the page it is on", () => {
  // Declared on the button, it could not be inherited from <html>.
  expect(button).not.toMatch(/--ui-primary-[\w-]+:/);
  expect(button).not.toMatch(/--font-button:/);
});
