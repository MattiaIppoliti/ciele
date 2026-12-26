import { DataRetentionClient } from "@/components/settings/data-retention-client";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { settingsTabPage } from "@/lib/settings/require-tab";

export const dynamic = "force-dynamic";

/** How long each type of data is kept, and whether it is deleted when it expires. */
export default settingsTabPage("data-retention", function DataRetentionPage({ session }) {
  return (
    <SettingsPanel
      title="Data retention"
      description="Set how long each type of data is kept, and whether it is deleted when it expires."
    >
      <DataRetentionClient organization={session.organization} demo={session.demo} />
    </SettingsPanel>
  );
});
