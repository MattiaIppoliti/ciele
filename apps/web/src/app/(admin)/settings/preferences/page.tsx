import { SettingsPanel } from "@/components/settings/settings-panel";
import { PreferencesClient } from "@/components/settings/preferences-client";

export default function PreferencesPage() {
  return (
    <SettingsPanel
      title="Preferences"
      description="How Ciele looks and opens for you in this browser."
    >
      <PreferencesClient today={new Date().toISOString().slice(0, 10)} />
    </SettingsPanel>
  );
}
