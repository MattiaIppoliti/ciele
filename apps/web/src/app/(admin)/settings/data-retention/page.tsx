import { DataRetentionClient } from "@/components/settings/data-retention-client";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { requireSettingsTab } from "@/lib/settings/require-tab";

export const dynamic = "force-dynamic";

/** How long each type of data is kept, and whether it is deleted when it expires. */
export default async function DataRetentionPage() {
  const { session } = await requireSettingsTab("data-retention");

  return (
    <SettingsPanel
      title="Data retention"
      description="Set how long each type of data is kept, and whether it is deleted when it expires."
    >
      <DataRetentionClient organization={session.organization} demo={session.demo} />
    </SettingsPanel>
  );
}
