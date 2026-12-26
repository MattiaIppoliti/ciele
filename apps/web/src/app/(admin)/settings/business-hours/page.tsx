import { listBusinessHoursOp } from "@ciele/ops";
import { BusinessHoursClient } from "@/components/settings/business-hours-client";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { SettingsSection, SettingsSections } from "@/components/settings/settings-rows";
import { settingsTabPage } from "@/lib/settings/require-tab";
import { runOperation } from "@/lib/operations";
export const dynamic = "force-dynamic";
export default settingsTabPage("business-hours", async function BusinessHoursPage() {
  const settings = await runOperation(listBusinessHoursOp, {});
  return <SettingsPanel title="Business hours" description="Share opening hours and holidays across channels and Flows."><SettingsSections><SettingsSection title="Schedules"><BusinessHoursClient {...settings} /></SettingsSection></SettingsSections></SettingsPanel>;
});
