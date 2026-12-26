import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import {
  DONE_CHIP_FILL,
  DONE_CHIP_INK,
  DONE_FILL_PERCENT,
  DONE_INK_PERCENT,
} from "@/components/work/done-chip";

const globals = readFileSync(new URL("./globals.css", import.meta.url), "utf8");
const dialog = readFileSync(new URL("../../../../packages/ui/src/dialog.css", import.meta.url), "utf8");

/** sRGB channels, 0 to 1 and gamma-encoded, plus an alpha. */
type Color = { rgb: number[]; alpha: number };

const decode = (c: number) => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
const encode = (c: number) => (c <= 0.0031308 ? 12.92 * c : 1.055 * c ** (1 / 2.4) - 0.055);
const clamp = (c: number) => Math.min(1, Math.max(0, c));

/** Linear sRGB to OKLab and back (Ottosson's matrices, as CSS Color 4 gives them). */
function toOklab([r, g, b]: number[]): number[] {
  const l = Math.cbrt(0.4122214708 * r + 0.5363325363 * g + 0.0514459929 * b);
  const m = Math.cbrt(0.2119034982 * r + 0.6806995451 * g + 0.1073969566 * b);
  const s = Math.cbrt(0.0883024619 * r + 0.2817188376 * g + 0.6299787005 * b);
  return [
    0.2104542553 * l + 0.793617785 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.428592205 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.808675766 * s,
  ];
}

function fromOklab([L, a, b]: number[]): number[] {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.291485548 * b) ** 3;
  return [
    4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s,
    -1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s,
    -0.0041960863 * l - 0.7034186147 * m + 1.707614701 * s,
  ];
}

/** The linear sRGB channels of `oklch(L C H)`, before any clipping to the gamut. */
function oklchLinear(color: string): number[] | null {
  const match = /^oklch\(([\d.]+) ([\d.]+) ([\d.]+)\)$/.exec(color);
  if (!match) return null;
  const [L, C, H] = match.slice(1).map(Number);
  const hue = (H * Math.PI) / 180;
  return fromOklab([L, C * Math.cos(hue), C * Math.sin(hue)]);
}

/**
 * A colour as a screen draws it: `#rgb`, `#rrggbb`, `oklch(L C H)`,
 * `rgba(r, g, b, a)` or `color-mix(in oklab, <colour>, black N%)`.
 */
function parse(color: string): Color {
  const linear = oklchLinear(color);
  // A channel a hair outside sRGB is clipped, which is what a browser does.
  if (linear) return { rgb: linear.map((c) => encode(clamp(c))), alpha: 1 };
  const hex = /^#([0-9a-f]{3}|[0-9a-f]{6})$/i.exec(color)?.[1];
  if (hex) {
    const full = hex.length === 3 ? [...hex].map((c) => c + c).join("") : hex;
    return { rgb: [0, 2, 4].map((at) => parseInt(full.slice(at, at + 2), 16) / 255), alpha: 1 };
  }
  const rgba = /^rgba\((\d+), (\d+), (\d+), ([\d.]+)\)$/.exec(color);
  if (rgba) return { rgb: rgba.slice(1, 4).map((c) => Number(c) / 255), alpha: Number(rgba[4]) };
  const mix = /^color-mix\(in oklab, (.+), black ([\d.]+)%\)$/.exec(color);
  if (mix) {
    const base = toOklab(parse(mix[1]).rgb.map(decode));
    const share = 1 - Number(mix[2]) / 100;
    // Black is the origin of OKLab, so mixing toward it scales every axis.
    return { rgb: fromOklab(base.map((axis) => axis * share)).map((c) => encode(clamp(c))), alpha: 1 };
  }
  throw new Error(`cannot read ${color}`);
}

/** `top` at `alpha` over an opaque `surface`, composited the way a browser does it. */
function over(top: Color, surface: Color, alpha = top.alpha): Color {
  return { rgb: top.rgb.map((c, at) => c * alpha + surface.rgb[at] * (1 - alpha)), alpha: 1 };
}

function luminance(color: Color): number {
  const [r, g, b] = color.rgb.map(decode);
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

function contrast(ink: Color | string, surface: Color | string): number {
  const [light, dark] = [ink, surface]
    .map((color) => luminance(typeof color === "string" ? parse(color) : color))
    .sort((a, b) => b - a);
  return (light + 0.05) / (dark + 0.05);
}

/** The first declaration of a token in `css`. */
function token(css: string, name: string): string {
  const value = new RegExp(`--${name}:\\s*([^;]+);`).exec(css)?.[1];
  if (!value) throw new Error(`--${name} is not declared`);
  return value.trim();
}

/** The body of a top-level rule, by its exact selector. */
function ruleBody(css: string, selector: string): string {
  const start = css.indexOf(`\n${selector} {\n`);
  if (start < 0) throw new Error(`${selector} is not declared`);
  return css.slice(start, css.indexOf("\n}\n", start));
}

/** Every top-level rule with this exact selector, in source order. */
function ruleBodies(css: string, selector: string): string {
  const bodies: string[] = [];
  for (let at = css.indexOf(`\n${selector} {\n`); at >= 0; at = css.indexOf(`\n${selector} {\n`, at + 1)) {
    bodies.push(css.slice(at, css.indexOf("\n}\n", at)));
  }
  if (bodies.length === 0) throw new Error(`${selector} is not declared`);
  return bodies.join("\n");
}

/**
 * The tokens a page ends up with: each selector's declarations laid over the
 * ones before it, which is the order the cascade resolves them in here.
 */
function cascade(selectors: string[]): (name: string) => Color {
  const declared = new Map<string, string>();
  for (const selector of selectors) {
    for (const [, name, value] of ruleBodies(globals, selector).matchAll(/--([\w-]+):\s*([^;]+);/g)) {
      declared.set(name, value.trim());
    }
  }
  const resolve = (value: string): string =>
    value.replace(/var\(--([\w-]+)\)/g, (_all, name: string) => {
      const next = declared.get(name);
      if (!next) throw new Error(`--${name} is not declared`);
      return resolve(next);
    });
  return (name) => {
    const value = declared.get(name);
    if (!value) throw new Error(`--${name} is not declared`);
    return parse(resolve(value));
  };
}

// WCAG 2.1 AA for normal text. The muted ink is drawn at 12px and smaller on
// each of these surfaces, so none of them gets the 3:1 large-text allowance.
// The light values are declared twice, on `:root` and again on `.light` (the
// class a chosen theme sets), so both copies are held to it.
describe.each([":root", ".light"])("light theme text contrast (%s)", (selector) => {
  const theme = ruleBody(globals, selector);
  const muted = token(theme, "muted-foreground");

  it.each([
    ["the page ground", token(theme, "background")],
    ["the sidebar", token(theme, "shell")],
    ["the modal frame (Settings rail, Find, dialog descriptions)", token(dialog, "modal-frame")],
  ])("muted text reads on %s", (_surface, surface) => {
    expect(contrast(muted, surface)).toBeGreaterThanOrEqual(4.5);
  });
});

describe("light theme table categories", () => {
  it("every table category ink reads on its own pastel", () => {
    const rules = [...globals.matchAll(
      /^\[data-slot="table-category"\]\[data-tone="(\w+)"\] \{ color: (#\w+); background: (#\w+);/gm,
    )];
    expect(rules.map((rule) => rule[1]).sort()).toEqual(["blue", "gray", "green", "pink", "purple"]);
    for (const [, tone, ink, pastel] of rules) {
      expect(contrast(ink, pastel), tone).toBeGreaterThanOrEqual(4.5);
    }
  });
});

// Every theme a page can end up in, as the selectors that apply to it, in
// cascade order. `:root` always applies; the console's Midnight dark is the
// only palette declared on the admin surface alone.
const MIST = '[data-color-palette="mist-blue"]';
const MIDNIGHT = `html.dark[data-app-surface="admin"]:not(${MIST})`;
const THEMES: [name: string, dark: boolean, selectors: string[]][] = [
  ["light", false, [":root"]],
  ["light, chosen", false, [":root", ".light"]],
  ["light, Mist Blue", false, [":root", ".light", `.light${MIST}`]],
  ["dark", true, [":root", ".dark"]],
  ["dark, Mist Blue", true, [":root", ".dark", `.dark${MIST}`]],
  ["dark, console Midnight", true, [":root", ".dark", MIDNIGHT]],
];

const TONES = ["gray", "blue", "green", "amber", "red", "purple"] as const;

/** The modal frame is declared in the shared dialog sheet: light first, then dark. */
const [lightFrame, darkFrame] = [...dialog.matchAll(/--modal-frame:\s*([^;]+);/g)].map((match) => match[1].trim());

describe.each(THEMES)("text contrast in the %s theme", (_name, dark, selectors) => {
  const theme = cascade(selectors);
  const frame = parse(dark ? darkFrame : lightFrame);
  // The greys text is drawn on. Card, popover, secondary and accent are the
  // muted grey under other names in the default palettes, and their own in
  // Mist Blue, so each is read rather than assumed.
  const greys: [string, Color][] = [
    ["the page ground", theme("background")],
    ["the workspace", theme("content")],
    ["muted", theme("muted")],
    ["a card", theme("card")],
    ["a popover", theme("popover")],
    ["the sidebar", theme("shell")],
    ["the modal frame", frame],
  ];

  it("an inactive tab label reads on the tabs track", () => {
    expect(contrast(theme("muted-foreground"), theme("tabs-track"))).toBeGreaterThanOrEqual(4.5);
  });

  it.each(greys)("destructive ink reads on %s", (_surface, surface) => {
    expect(contrast(theme("destructive"), surface)).toBeGreaterThanOrEqual(4.5);
  });

  it.each(greys)("amber ink reads on %s", (_surface, surface) => {
    expect(contrast(theme("tone-amber-ink"), surface)).toBeGreaterThanOrEqual(4.5);
  });

  // An avatar's initials, a tone badge, a due date on its chip.
  it.each(TONES)("the %s tone's ink reads on its own fill", (tone) => {
    expect(contrast(theme(`tone-${tone}-ink`), theme(`tone-${tone}`))).toBeGreaterThanOrEqual(4.5);
  });

  // A finished Task on the Calendar: a faded fill and a faded title, on the
  // month grid (the workspace), an outside day (a 2% wash on it) or the
  // day's "more" list (a popover).
  const under: [string, Color][] = [
    ["the workspace", theme("content")],
    ["an outside day", over(theme("alpha-lighter"), theme("content"))],
    ["a popover", theme("popover")],
  ];
  describe.each(under)("a finished Task's title on %s", (_ground, ground) => {
    it.each(TONES)("reads on the faded %s fill", (tone) => {
      const fill = over(theme(`tone-${tone}`), ground, DONE_FILL_PERCENT / 100);
      const title = over(theme("foreground"), fill, DONE_INK_PERCENT / 100);
      expect(contrast(title, fill)).toBeGreaterThanOrEqual(4.5);
    });

    it("reads on the plain chip of a Task with no Project", () => {
      const fill = over(theme("alpha-light"), ground);
      const title = over(theme("foreground"), fill, DONE_INK_PERCENT / 100);
      expect(contrast(title, fill)).toBeGreaterThanOrEqual(4.5);
    });
  });
});

describe("the destructive ink", () => {
  // The ratios above clip a colour to sRGB first. That is only a fair reading
  // of what a screen shows while the colour is at the gamut's edge, not well
  // outside it, where browsers differ on how they bring it back in.
  it.each([":root", ".light", ".dark"])("is a colour sRGB can show (%s)", (selector) => {
    const linear = oklchLinear(token(ruleBody(globals, selector), "destructive"));
    expect(linear).not.toBeNull();
    for (const channel of linear!) {
      expect(channel).toBeGreaterThanOrEqual(-0.02);
      expect(channel).toBeLessThanOrEqual(1.02);
    }
  });
});

describe("a finished Task's chip", () => {
  it("fades its fill and its title by the two numbers the ratios are computed from", () => {
    expect(DONE_CHIP_INK).toBe(`text-foreground/${DONE_INK_PERCENT}`);
    for (const tone of TONES) {
      expect(DONE_CHIP_FILL[tone]).toBe(`bg-tone-${tone}/${DONE_FILL_PERCENT}`);
    }
  });

  it("is not faded as a whole, which would fade the assignee's initials with it", () => {
    const calendar = readFileSync(new URL("../components/work/task-calendar.tsx", import.meta.url), "utf8");
    const chip = calendar.slice(calendar.indexOf("function CalendarChip("));
    // The chip still fades while it is being dragged, which is not a resting state.
    const resting = chip.slice(0, chip.indexOf("\n}\n")).replace("data-[dragging]:opacity-40", "");
    expect(resting).not.toMatch(/\bopacity-\d/);
    expect(resting).toContain("done && DONE_CHIP_INK");
  });
});
