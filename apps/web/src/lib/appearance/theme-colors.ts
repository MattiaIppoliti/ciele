import type { PrefValue } from "@/lib/appearance/preferences";

/**
 * The picker's swatches: each color's committing button, so what is picked is
 * what appears. `theme-color.test.ts` holds them to `--tc-bottom`.
 */
export const THEME_COLORS: readonly { value: PrefValue<"themeColor">; label: string; swatch: string }[] = [
  { value: "neutral", label: "Neutral", swatch: "#201e25" },
  { value: "blue", label: "Blue", swatch: "#2968e4" },
  { value: "violet", label: "Violet", swatch: "#7d52e4" },
  { value: "rose", label: "Rose", swatch: "#ce2c67" },
  { value: "orange", label: "Orange", swatch: "#ba4e02" },
  { value: "green", label: "Green", swatch: "#10803c" },
  { value: "teal", label: "Teal", swatch: "#037d76" },
];
