import { describe, expect, it } from "vitest";
import {
  DEFAULT_APPEARANCE,
  PREFS,
  PREF_NAMES,
  applyAppearance,
  parseMode,
  parsePref,
  readAppearance,
  themeInitScript,
} from "./preferences";

describe("appearance preferences", () => {
  it("reads an unknown or missing value as the default", () => {
    expect(parsePref("themeColor", null)).toBe("neutral");
    expect(parsePref("themeColor", "tomato")).toBe("neutral");
    expect(parsePref("colorPalette", "mist-blue")).toBe("mist-blue");
    expect(parseMode("sepia", "admin")).toBe("system");
    expect(parseMode(null, "marketing")).toBe("light");
  });

  it("keeps the key people already have a palette stored under", () => {
    expect(PREFS.colorPalette.key).toBe("ciele-color-palette");
  });

  it("writes an attribute for a choice, none for a default, and removes all on leaving", () => {
    const root = { dataset: {} as DOMStringMap };
    applyAppearance(root, { ...DEFAULT_APPEARANCE, themeColor: "rose", density: "compact" });
    expect(root.dataset).toEqual({ appSurface: "admin", themeColor: "rose", density: "compact" });
    applyAppearance(root, DEFAULT_APPEARANCE);
    expect(root.dataset).toEqual({ appSurface: "admin" });
    applyAppearance(root, null);
    expect(root.dataset).toEqual({});
  });
});

describe("the script before first paint", () => {
  const script = themeInitScript(["/login", "/widget"], ["/home"]);

  function run(pathname: string, stored: Record<string, string> | "blocked", systemDark = false) {
    const classes = new Set<string>();
    // Left over from the page before, which a soft reload can keep.
    const root = {
      dataset: { appSurface: "admin", themeColor: "blue" } as DOMStringMap,
      style: {} as { colorScheme?: string },
      classList: {
        remove: (...names: string[]) => names.forEach((name) => classes.delete(name)),
        add: (name: string) => classes.add(name),
      },
    };
    const storage = {
      getItem: (key: string) => {
        if (stored === "blocked") throw new Error("SecurityError");
        return stored[key] ?? null;
      },
    };
    new Function("location", "document", "localStorage", "matchMedia", script)(
      { pathname },
      { documentElement: root },
      storage,
      () => ({ matches: systemDark })
    );
    return { dataset: { ...root.dataset }, mode: [...classes].join(" ") };
  }

  it("agrees with the provider for every value of every preference", () => {
    for (const name of PREF_NAMES) {
      for (const value of [...PREFS[name].values, "nonsense"]) {
        const stored = { [PREFS[name].key]: value };
        const root = { dataset: {} as DOMStringMap };
        applyAppearance(root, readAppearance((key) => stored[key]));
        expect(run("/inbox", stored).dataset, `${name}=${value}`).toEqual(root.dataset);
      }
    }
  });

  it("follows the device until a mode is chosen", () => {
    expect(run("/", {}, true).mode).toBe("dark");
    expect(run("/", { theme: "light" }, true).mode).toBe("light");
  });

  it("still sets a mode when storage is blocked", () => {
    expect(run("/", "blocked", true)).toEqual({ dataset: { appSurface: "admin" }, mode: "dark" });
  });

  it("leaves the site, sign-in and the widget without the console's choices", () => {
    const stored = { theme: "dark", "ciele-theme-color": "rose", "ciele-marketing-theme": "light" };
    expect(run("/home", stored, true)).toEqual({ dataset: {}, mode: "light" });
    expect(run("/login", stored, true)).toEqual({ dataset: {}, mode: "" });
    expect(run("/widget/abc", stored, true)).toEqual({ dataset: {}, mode: "" });
  });
});
