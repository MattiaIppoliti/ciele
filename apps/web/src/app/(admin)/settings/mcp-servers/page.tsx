import { listMcpServersOp } from "@ciele/ops";
import { McpServersClient } from "@/components/settings/mcp-servers-client";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { SettingsSection, SettingsSections } from "@/components/settings/settings-rows";
import { settingsTabPage } from "@/lib/settings/require-tab";
import { runOperation } from "@/lib/operations";
export const dynamic = "force-dynamic";
export default settingsTabPage("mcp-servers", async function McpServersSettingsPage() {
  const result = await runOperation(listMcpServersOp, {});
  return <SettingsPanel title="MCP servers" description="Connect external tools and review what may run.">
    <SettingsSections><SettingsSection title="Servers"><McpServersClient servers={result.items} available={result.available} /></SettingsSection></SettingsSections>
  </SettingsPanel>;
});
