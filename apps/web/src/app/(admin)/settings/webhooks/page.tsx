import { listOutboundWebhooksOp } from "@ciele/ops";
import { WebhooksClient } from "@/components/settings/webhooks-client";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { SettingsSection, SettingsSections } from "@/components/settings/settings-rows";
import { settingsTabPage } from "@/lib/settings/require-tab";
import { runOperation } from "@/lib/operations";

export const dynamic = "force-dynamic";
export default settingsTabPage("webhooks", async function WebhooksSettingsPage() {
  const result = await runOperation(listOutboundWebhooksOp, {});
  return <SettingsPanel title="Webhooks" description="Send signed Organization events to your systems.">
    <SettingsSections><SettingsSection title="Subscriptions"><WebhooksClient subscriptions={result.items} available={result.available} /></SettingsSection></SettingsSections>
  </SettingsPanel>;
});
