/**
 * The appearance choices a person makes in the console, all kept in this
 * browser. Pure on purpose: the blocking head script (`themeInitScript`) and
 * the React provider are both built from this one table, so they cannot read
 * the same choice differently.
 *
 * To add a preference, add a row. The first value is the default, and a
 * default writes no attribute on <html>: someone who never opened Settings
 * matches no override selector at all.
 */
export const PREFS = {
  /** The tint of the grounds, called Surface in the UI. */
  colorPalette: { key: "ciele-color-palette", attribute: "colorPalette", values: ["midnight", "mist-blue"] },
  themeColor: {
    key: "ciele-theme-color",
    attribute: "themeColor",
    values: ["neutral", "blue", "violet", "rose", "orange", "green", "teal"],
  },
  interfaceFont: {
    key: "ciele-interface-font",
    attribute: "interfaceFont",
    values: ["host-grotesk", "inter", "geist-mono", "jetbrains-mono", "source-serif-4", "literata"],
  },
  density: { key: "ciele-density", attribute: "density", values: ["comfortable", "compact"] },
  layoutStyle: { key: "ciele-layout-style", attribute: "layoutStyle", values: ["modern", "classic"] },
  motion: { key: "ciele-motion", attribute: "motion", values: ["system", "reduce"] },
} as const satisfies Record<string, { key: string; attribute: string; values: readonly [string, ...string[]] }>;

export type PrefName = keyof typeof PREFS;
export type PrefValue<N extends PrefName> = (typeof PREFS)[N]["values"][number];
export type Appearance = { [N in PrefName]: PrefValue<N> };

export const PREF_NAMES = Object.keys(PREFS) as PrefName[];

/** The stored string as one of the preference's values; anything else is the default. */
export function parsePref<N extends PrefName>(name: N, raw: string | null | undefined): PrefValue<N> {
  const values: readonly string[] = PREFS[name].values;
  return (raw && values.includes(raw) ? raw : values[0]) as PrefValue<N>;
}

/** Every preference through one reader, which returns the stored string. */
export function readAppearance(read: (key: string) => string | null | undefined): Appearance {
  return Object.fromEntries(
    PREF_NAMES.map((name) => [name, parsePref(name, read(PREFS[name].key))])
  ) as Appearance;
}

export const DEFAULT_APPEARANCE: Appearance = readAppearance(() => null);

export type Theme = "light" | "dark" | "system";
export type ThemeScope = "admin" | "marketing";

/** The mode's storage key; the public site remembers its own. */
export const MODE_KEYS: Record<ThemeScope, string> = { admin: "theme", marketing: "ciele-marketing-theme" };
const MODE_DEFAULTS: Record<ThemeScope, Theme> = { admin: "system", marketing: "light" };

export function parseMode(raw: string | null | undefined, scope: ThemeScope): Theme {
  return raw === "light" || raw === "dark" || raw === "system" ? raw : MODE_DEFAULTS[scope];
}

/** Write the choices on <html>, or with `null` leave the console and remove them all. */
export function applyAppearance(root: { dataset: DOMStringMap }, appearance: Appearance | null): void {
  if (appearance) root.dataset.appSurface = "admin";
  else delete root.dataset.appSurface;
  for (const name of PREF_NAMES) {
    const { attribute, values } = PREFS[name];
    const value = appearance?.[name];
    if (value && value !== values[0]) root.dataset[attribute] = value;
    else delete root.dataset[attribute];
  }
}

/**
 * The blocking script the root layout runs before first paint. It does what
 * `applyAppearance` and the provider do, from the same table: every read of
 * storage is guarded alone, so a browser that blocks it still gets the mode.
 */
export function themeInitScript(unthemed: readonly string[], marketing: readonly string[]): string {
  const prefs = PREF_NAMES.map((name) => [PREFS[name].key, PREFS[name].attribute, PREFS[name].values.slice(1)]);
  return (
    `(function(){try{var p=location.pathname,e=document.documentElement,d=e.dataset,P=${JSON.stringify(prefs)};` +
    `function h(l){return l.some(function(x){return p===x||p.indexOf(x+"/")===0})}` +
    `function g(k){try{return localStorage.getItem(k)}catch(_){return null}}` +
    `delete d.appSurface;P.forEach(function(x){delete d[x[1]]});` +
    `if(h(${JSON.stringify(unthemed)}))return;` +
    `var m=h(${JSON.stringify(marketing)}),t=g(m?"${MODE_KEYS.marketing}":"${MODE_KEYS.admin}");` +
    `if(t!=="light"&&t!=="dark"&&t!=="system")t=m?"${MODE_DEFAULTS.marketing}":"${MODE_DEFAULTS.admin}";` +
    `if(t==="system")t=matchMedia("(prefers-color-scheme: dark)").matches?"dark":"light";` +
    `e.classList.remove("light","dark");e.classList.add(t);e.style.colorScheme=t;` +
    `if(m)return;d.appSurface="admin";` +
    `P.forEach(function(x){var v=g(x[0]);if(x[2].indexOf(v)>=0)d[x[1]]=v})}catch(_){}})();`
  );
}
