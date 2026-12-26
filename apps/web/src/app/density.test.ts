import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, resolve } from "node:path";
import { compile } from "tailwindcss";
import { describe, expect, it } from "vitest";

const density = readFileSync(new URL("./density.css", import.meta.url), "utf8");
const require = createRequire(import.meta.url);

async function build(...classes: string[]) {
  const compiler = await compile(`@import "tailwindcss";\n${density}`, {
    loadStylesheet: async (id, base) => {
      const path = id === "tailwindcss" ? require.resolve("tailwindcss/index.css") : resolve(base, id);
      return { path, base: dirname(path), content: readFileSync(path, "utf8") };
    },
  });
  return compiler.build(classes);
}

describe("density", () => {
  it("wins over Tailwind's own vertical utility", async () => {
    for (const name of ["p-4", "py-2", "pt-4", "pb-4", "gap-3", "gap-y-2", "space-y-4"]) {
      const css = await build(name);
      const rules = css.split(`.${name} {`).slice(1);
      expect(rules.length, name).toBeGreaterThan(0);
      expect(rules.at(-1)!.split("\n}")[0], name).toContain("--density");
    }
  });

  it("keeps a small tray's padding equal, and lets a side override the whole", async () => {
    expect((await build("p-1")).split(".p-1 {").at(-1)!.split("}")[0]).not.toContain("--density");
    const css = await build("p-4", "px-2", "py-2", "pb-6");
    for (const later of [".px-2 {", ".py-2 {", ".pb-6 {"]) {
      expect(css.lastIndexOf(later)).toBeGreaterThan(css.lastIndexOf(".p-4 {"));
    }
  });

  it("is compact only with a fine pointer on a wide window, and never scales text", () => {
    const media = density.indexOf("@media (min-width: 1024px) and (pointer: fine)");
    expect(density.indexOf('[data-density="compact"]')).toBeGreaterThan(media);
    expect(density).not.toMatch(/--spacing:|font-size:/);
    const rows = (css: string) => [...css.matchAll(/(--row-[\w-]+):/g)].map((match) => match[1]);
    expect(rows(density.slice(media))).toEqual(rows(density.slice(0, media)));
  });
});
