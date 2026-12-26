import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PREFS } from "@/lib/appearance/preferences";

const globals = readFileSync(new URL("./globals.css", import.meta.url), "utf8");
const fonts = readFileSync(new URL("./(admin)/interface-fonts.css", import.meta.url), "utf8");

describe("layout style", () => {
  it("is flat unless one rule, for Modern on a wide screen, says otherwise", () => {
    const root = globals.slice(globals.indexOf("\n:root {"), globals.indexOf("\n}\n", globals.indexOf("\n:root {")));
    for (const name of ["gap", "radius", "border"]) expect(root).toContain(`--shell-${name}: 0px;`);
    const modern = globals.split("--shell-gap: 0.5rem");
    expect(modern).toHaveLength(2);
    expect(modern[0]!.slice(-250)).toContain('html:not([data-layout-style="classic"]) {');
  });
});

describe("interface fonts", () => {
  it("has a rule for every choice, in the console only", () => {
    for (const font of PREFS.interfaceFont.values.slice(1)) {
      expect(fonts).toContain(`html[data-app-surface="admin"][data-interface-font="${font}"] { --font-interface:`);
    }
    expect(fonts.match(/^html(?!\[data-app-surface="admin"\])/gm)).toBeNull();
  });

  it("names its faces apart from the ones the Style form loads, and ships every file", () => {
    for (const [, family] of fonts.matchAll(/font-family: "([^"]+)"/g)) expect(family).toMatch(/^Ciele /);
    const files = [...fonts.matchAll(/url\("([^"]+)"\)/g)].map((match) => match[1]!);
    expect(files).toHaveLength(8);
    for (const file of files) expect(existsSync(new URL(file, new URL("./(admin)/", import.meta.url))), file).toBe(true);
  });
});
