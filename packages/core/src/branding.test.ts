import { describe, expect, it } from "vitest";
import { BRAND_SWATCHES, DEFAULT_BRANDING, contrastRatio, darkenForWhiteText, inkOn, isBrandingPath, parseBranding } from "./branding";

const ID = "0b7c1d2e-3f40-4a51-8b62-7c839d0e1f23";
const path = (org: string, kind = "wide", file = `${ID}.png`) => `org/${org}/branding/${kind}/${file}`;

describe("parseBranding", () => {
  it.each([null, undefined, "x", [], {}])("reads %j as the defaults", (raw) => {
    expect(parseBranding(raw, "o1")).toEqual(DEFAULT_BRANDING);
  });

  it("keeps what is valid and drops the rest", () => {
    expect(
      parseBranding({ enabled: "yes", color: "#1d4ed8", wideLogoPath: path("o1"), socialImagePath: path("o2", "social"), fallback: "avatar" }, "o1")
    ).toEqual({ enabled: false, color: "#1D4ED8", wideLogoPath: path("o1"), socialImagePath: null, fallback: "avatar" });
    expect(parseBranding({ color: 'red;"><script>' }, "o1").color).toBeNull();
  });
});

it("accepts only a file the uploader named, for this Organization and kind", () => {
  expect(isBrandingPath(path("o1"), "o1", "wide")).toBe(true);
  for (const bad of [path("o2"), path("o1", "social"), path("o1", "wide", "../../x.png"), path("o1", "wide", `${ID}.svg`), "https://evil.example/p.png"]) {
    expect(isBrandingPath(bad, "o1", "wide"), bad).toBe(false);
  }
});

describe("contrast", () => {
  it("offers only swatches white text reads on", () => {
    for (const swatch of BRAND_SWATCHES) expect(contrastRatio(swatch, "#FFFFFF"), swatch).toBeGreaterThanOrEqual(4.5);
  });

  it("always finds a readable ink, mid gray included", () => {
    for (const color of ["#777777", "#767676", "#FFFF00", "#0000FF", "#FF0000"]) {
      expect(contrastRatio(color, inkOn(color)), color).toBeGreaterThanOrEqual(4.5);
    }
  });

  it("darkens a light color far enough and leaves a dark one alone", () => {
    for (const color of ["#FFFFFF", "#FACC15", "#22D3EE"]) {
      expect(contrastRatio(darkenForWhiteText(color), "#FFFFFF"), color).toBeGreaterThanOrEqual(4.5);
    }
    expect(darkenForWhiteText("#1D4ED8")).toBe("#1D4ED8");
  });
});
