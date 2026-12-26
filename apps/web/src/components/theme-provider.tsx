"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useSyncExternalStore,
} from "react";
import {
  DEFAULT_APPEARANCE,
  MODE_KEYS,
  PREFS,
  applyAppearance,
  parseMode,
  readAppearance,
  type Appearance,
  type PrefName,
  type PrefValue,
  type Theme,
  type ThemeScope,
} from "@/lib/appearance/preferences";

export type { Theme } from "@/lib/appearance/preferences";
export type ResolvedTheme = "light" | "dark";

type ThemeContextValue = {
  theme: Theme;
  resolvedTheme: ResolvedTheme;
  setTheme: (theme: Theme) => void;
};

type AppearanceContextValue = {
  appearance: Appearance;
  setAppearance: <N extends PrefName>(name: N, value: PrefValue<N>) => void;
  /** Put these preferences back to their defaults. */
  resetAppearance: (names: readonly PrefName[]) => void;
};

const ThemeContext = createContext<ThemeContextValue | null>(null);
const AppearanceContext = createContext<AppearanceContextValue>({
  appearance: DEFAULT_APPEARANCE,
  setAppearance: () => {},
  resetAppearance: () => {},
});

/**
 * What this tab chose, over what storage holds: with storage blocked the
 * choice still lasts until reload. Another tab's write drops the entry.
 */
const chosen = new Map<string, string>();
const listeners = new Set<() => void>();

function read(key: string): string | null {
  const value = chosen.get(key);
  if (value !== undefined) return value;
  try {
    return window.localStorage.getItem(key);
  } catch {
    return null;
  }
}

function write(key: string, value: string) {
  chosen.set(key, value);
  try {
    window.localStorage.setItem(key, value);
  } catch {
    // Kept in `chosen` for this session.
  }
}

function notify() {
  for (const listener of listeners) listener();
}

function onStorage(event: StorageEvent) {
  // `key` is null when the whole store was cleared.
  if (event.key === null) chosen.clear();
  else chosen.delete(event.key);
  notify();
}

function subscribe(listener: () => void) {
  if (listeners.size === 0) window.addEventListener("storage", onStorage);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0) window.removeEventListener("storage", onStorage);
  };
}

/** Snapshots are strings, so an unchanged choice does not re-render. */
const readAppearanceSnapshot = () => JSON.stringify(readAppearance(read));
const DEFAULT_SNAPSHOT = JSON.stringify(DEFAULT_APPEARANCE);

function subscribeSystemTheme(listener: () => void) {
  const media = window.matchMedia("(prefers-color-scheme: dark)");
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}

function getSystemThemeSnapshot() {
  return window.matchMedia("(prefers-color-scheme: dark)").matches;
}

export function ThemeProvider({
  children,
  scope = "admin",
}: {
  children: React.ReactNode;
  scope?: ThemeScope;
}) {
  const theme = useSyncExternalStore(
    subscribe,
    () => parseMode(read(MODE_KEYS[scope]), scope),
    () => parseMode(null, scope)
  );
  const snapshot = useSyncExternalStore(
    subscribe,
    scope === "admin" ? readAppearanceSnapshot : () => DEFAULT_SNAPSHOT,
    () => DEFAULT_SNAPSHOT
  );
  const appearance = useMemo(() => JSON.parse(snapshot) as Appearance, [snapshot]);
  const systemDark = useSyncExternalStore(subscribeSystemTheme, getSystemThemeSnapshot, () => false);
  const resolvedTheme: ResolvedTheme = theme === "system" ? (systemDark ? "dark" : "light") : theme;

  useLayoutEffect(() => {
    const root = document.documentElement;
    root.classList.remove("light", "dark");
    root.classList.add(resolvedTheme);
    root.style.colorScheme = resolvedTheme;
    applyAppearance(root, scope === "admin" ? appearance : null);
  }, [resolvedTheme, appearance, scope]);

  useEffect(() => {
    if (scope !== "admin") return;
    return () => applyAppearance(document.documentElement, null);
  }, [scope]);

  const setTheme = useCallback(
    (value: Theme) => {
      write(MODE_KEYS[scope], value);
      notify();
    },
    [scope]
  );
  const setAppearance = useCallback<AppearanceContextValue["setAppearance"]>((name, value) => {
    write(PREFS[name].key, value);
    notify();
  }, []);
  const resetAppearance = useCallback<AppearanceContextValue["resetAppearance"]>((names) => {
    for (const name of names) write(PREFS[name].key, PREFS[name].values[0]);
    notify();
  }, []);

  const themeValue = useMemo(() => ({ theme, resolvedTheme, setTheme }), [theme, resolvedTheme, setTheme]);
  const appearanceValue = useMemo(
    () => ({ appearance, setAppearance, resetAppearance }),
    [appearance, setAppearance, resetAppearance]
  );

  return (
    <ThemeContext.Provider value={themeValue}>
      <AppearanceContext.Provider value={appearanceValue}>{children}</AppearanceContext.Provider>
    </ThemeContext.Provider>
  );
}

export function useTheme(): ThemeContextValue {
  const context = useContext(ThemeContext);
  if (!context) throw new Error("useTheme must be used within a ThemeProvider");
  return context;
}

/** The console's appearance choices. Outside a provider: the defaults, read only. */
export function useAppearance(): AppearanceContextValue {
  return useContext(AppearanceContext);
}
