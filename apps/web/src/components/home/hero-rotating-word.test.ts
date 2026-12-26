import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { HeroRollingWord } from "./hero-rolling-word";
import { HeroRotatingWord } from "./hero-rotating-word";

const words = ["clouds", "sky", "ciele", "cielo"];
const text = (html: string) => html.replace(/<[^>]*>/g, "");

describe("the headline's rotating word", () => {
  it("serves only the resting word as text, and still sizes to every word", () => {
    const html = renderToStaticMarkup(createElement(HeroRotatingWord, { words }));
    expect(text(html)).toBe("clouds");
    for (const word of words.slice(1)) expect(html).toContain(`data-word="${word}"`);
  });

  it("keeps the sizers out of the text once the roll takes over", () => {
    const html = renderToStaticMarkup(createElement(HeroRollingWord, { words }));
    for (const word of words) expect(html).toContain(`data-word="${word}"`);
    expect(text(html)).not.toMatch(/sky|ciele|cielo/);
  });
});
