"use client";

import { useSyncExternalStore } from "react";
import { ChoiceGroup, type Choice } from "@/components/appearance/choice-group";
import { ShellThumbnail } from "@/components/appearance/shell-thumbnail";
import { useAppearance, useTheme, type Theme } from "@/components/theme-provider";
import { DEFAULT_APPEARANCE, type PrefName, type PrefValue } from "@/lib/appearance/preferences";
import { THEME_COLORS } from "@/lib/appearance/theme-colors";
import { cn } from "@/lib/utils";

/*
 * One picker per appearance choice, shared by Settings and the Themes dialog.
 * The server does not know what this browser stores, so each one shows the
 * defaults until it has hydrated.
 */

const noSubscription = () => () => {};
export const useHydrated = () => useSyncExternalStore(noSubscription, () => true, () => false);

const MODES: readonly Choice<Theme>[] = [
  { value: "light", label: "Light", visual: <ShellThumbnail tone="light" /> },
  { value: "dark", label: "Dark", visual: <ShellThumbnail tone="dark" /> },
  { value: "system", label: "System", visual: <ShellThumbnail tone="system" /> },
];

export function ModePicker() {
  const { theme, setTheme } = useTheme();
  return (
    <ChoiceGroup label="Theme" options={MODES} value={useHydrated() ? theme : "system"} onChange={setTheme} className="grid-cols-3" />
  );
}

function PreferencePicker<N extends PrefName>({
  name,
  ...group
}: {
  name: N;
  label: string;
  options: readonly Choice<PrefValue<N>>[];
  variant?: "cards" | "swatches";
  className?: string;
}) {
  const { appearance, setAppearance } = useAppearance();
  return (
    <ChoiceGroup<PrefValue<N>>
      {...group}
      value={useHydrated() ? appearance[name] : DEFAULT_APPEARANCE[name]}
      onChange={(value) => setAppearance(name, value)}
    />
  );
}

const COLORS = THEME_COLORS.map(({ value, label, swatch }) => ({
  value,
  label,
  visual: <span className="border-foreground/10 block size-8 rounded-full border" style={{ backgroundColor: swatch }} />,
}));

export const ColorPicker = () => (
  <PreferencePicker name="themeColor" label="Theme color" options={COLORS} variant="swatches" />
);

function SurfaceSample({ colors }: { colors: [string, string] }) {
  return (
    <span className="flex h-14 w-full">
      {colors.map((color) => (
        <span key={color} className="flex-1" style={{ backgroundColor: color }} />
      ))}
    </span>
  );
}

const SURFACES: readonly Choice<PrefValue<"colorPalette">>[] = [
  { value: "midnight", label: "Midnight", visual: <SurfaceSample colors={["#ebebeb", "#0f1011"]} /> },
  { value: "mist-blue", label: "Mist Blue", visual: <SurfaceSample colors={["#f3f4f6", "#151b23"]} /> },
];

export const SurfacePicker = () => (
  <PreferencePicker name="colorPalette" label="Surface" options={SURFACES} className="grid-cols-2" />
);

/** Family names from `interface-fonts.css`; the first three are always loaded. */
const FONTS: { value: PrefValue<"interfaceFont">; label: string; detail: string; family: string }[] = [
  { value: "host-grotesk", label: "Host Grotesk", detail: "Default", family: "var(--font-host-grotesk)" },
  { value: "inter", label: "Inter", detail: "Sans", family: "var(--font-inter)" },
  { value: "geist-mono", label: "Geist Mono", detail: "Monospaced", family: '"Ciele Geist Mono"' },
  { value: "jetbrains-mono", label: "JetBrains Mono", detail: "Monospaced", family: '"Ciele JetBrains Mono"' },
  { value: "source-serif-4", label: "Source Serif 4", detail: "Serif", family: '"Ciele Source Serif 4"' },
  { value: "literata", label: "Literata", detail: "Serif", family: '"Ciele Literata"' },
];

const FONT_CHOICES = FONTS.map(({ family, ...font }) => ({
  ...font,
  visual: (
    <span className="bg-content flex h-20 w-full items-center justify-center text-3xl" style={{ fontFamily: family }}>
      Aa
    </span>
  ),
}));

export const FontPicker = () => (
  <PreferencePicker name="interfaceFont" label="Interface font" options={FONT_CHOICES} className="grid-cols-2 @md/settings:grid-cols-3" />
);

const DENSITIES: readonly Choice<PrefValue<"density">>[] = [
  { value: "comfortable", label: "Comfortable", visual: <ShellThumbnail /> },
  { value: "compact", label: "Compact", visual: <ShellThumbnail compact /> },
];

export const DensityPicker = ({ className }: { className?: string }) => (
  <PreferencePicker name="density" label="Density" options={DENSITIES} className={cn("grid-cols-2", className)} />
);

const LAYOUTS: readonly Choice<PrefValue<"layoutStyle">>[] = [
  { value: "modern", label: "Modern", detail: "The page on a raised, rounded panel", visual: <ShellThumbnail /> },
  { value: "classic", label: "Classic", detail: "Side by side, one line between", visual: <ShellThumbnail flat /> },
];

export const LayoutPicker = () => (
  <PreferencePicker name="layoutStyle" label="Layout style" options={LAYOUTS} className="grid-cols-2" />
);
