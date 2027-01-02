"use client";

import { useSyncExternalStore } from "react";
import {
  ColorPicker,
  DensityPicker,
  FontPicker,
  LayoutPicker,
  ModePicker,
  SurfacePicker,
  useHydrated,
} from "@/components/appearance/appearance-pickers";
import { ThemePreview } from "@/components/appearance/theme-preview";
import { SettingsRow, SettingsSection, SettingsSections } from "@/components/settings/settings-rows";
import { useDateFormat } from "@/components/date-format-provider";
import { useStartPage } from "@/components/start-page-provider";
import { useAppearance } from "@/components/theme-provider";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { DATE_FORMATS, datesFor, parseDateFormat } from "@/lib/date-format";
import { parseStartPage, START_PAGES } from "@/lib/start-page";

const REDUCED = "(prefers-reduced-motion: reduce)";

function subscribeDeviceMotion(listener: () => void) {
  const media = window.matchMedia(REDUCED);
  media.addEventListener("change", listener);
  return () => media.removeEventListener("change", listener);
}

/** The switch only adds to the device's own setting, so it cannot turn that one off. */
function ReduceMotionRow() {
  const { appearance, setAppearance } = useAppearance();
  const hydrated = useHydrated();
  // The device alone, not `useReducedMotion`, which is also true for this switch.
  const device = useSyncExternalStore(subscribeDeviceMotion, () => window.matchMedia(REDUCED).matches, () => false);
  return (
    <SettingsRow
      setting="preferences.motion"
      htmlFor="preferences-motion"
      description={device ? "Your device asks for less motion, so this is already on." : undefined}
    >
      <Switch
        id="preferences-motion"
        checked={device || (hydrated && appearance.motion === "reduce")}
        disabled={device}
        onCheckedChange={(on) => setAppearance("motion", on ? "reduce" : "system")}
      />
    </SettingsRow>
  );
}

// A fixed sample day past the 12th, so day first and month first never look alike.
const SAMPLE_DAY = "2026-12-26";
const noChange = () => () => {};

function DateFormatRow({ today }: { today: string }) {
  const { dateFormat, setDateFormat } = useDateFormat();
  // The server only knows its own day; the reader's replaces it once hydrated.
  const day = useSyncExternalStore(noChange, () => datesFor(dateFormat).day(new Date(), "local"), () => datesFor(dateFormat).day(today));
  const options = DATE_FORMATS.map((value) => ({ value, label: datesFor(value).day(SAMPLE_DAY) }));
  return (
    <SettingsRow setting="preferences.date-format" htmlFor="preferences-date-format" description={`Today shows as ${day}.`}>
      <Select value={dateFormat} onValueChange={(value) => setDateFormat(parseDateFormat(value))}>
        <SelectTrigger id="preferences-date-format" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {options.map((option) => (
            <SelectItem key={option.value} value={option.value}>
              {option.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingsRow>
  );
}

function StartPageRow() {
  const { startPage, setStartPage } = useStartPage();
  return (
    <SettingsRow setting="preferences.start-page" htmlFor="preferences-start-page">
      <Select value={startPage} onValueChange={(value) => setStartPage(parseStartPage(value))}>
        <SelectTrigger id="preferences-start-page" className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {Object.entries(START_PAGES).map(([value, { label }]) => (
            <SelectItem key={value} value={value}>
              {label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </SettingsRow>
  );
}

export function PreferencesClient({ today }: { today: string }) {
  return (
    <SettingsSections>
      <SettingsSection title="Appearance" description="Saved in this browser. Your published assistants do not change." rows>
        <SettingsRow setting="preferences.mode" stacked>
          <ModePicker />
        </SettingsRow>
        <SettingsRow setting="preferences.color" stacked>
          <div className="space-y-4">
            <ColorPicker />
            <ThemePreview />
          </div>
        </SettingsRow>
        <SettingsRow setting="preferences.palette" stacked>
          <SurfacePicker />
        </SettingsRow>
        <SettingsRow setting="preferences.font" stacked>
          <FontPicker />
        </SettingsRow>
        <SettingsRow setting="preferences.density" stacked>
          <DensityPicker />
        </SettingsRow>
        <SettingsRow setting="preferences.layout" stacked>
          <LayoutPicker />
        </SettingsRow>
        <ReduceMotionRow />
      </SettingsSection>
      <SettingsSection title="Start page" rows>
        <StartPageRow />
      </SettingsSection>
      <SettingsSection title="Formats" description="Exports and your published assistants keep their own." rows>
        <DateFormatRow today={today} />
      </SettingsSection>
    </SettingsSections>
  );
}
