import { listMcpServersOp } from "@ciele/ops";
import { McpServersClient } from "@/components/settings/mcp-servers-client";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { SectionTimeline, TimelineSection } from "@/components/settings/section-timeline";
import { requireSettingsTab } from "@/lib/settings/require-tab";
import { runOperation } from "@/lib/operations";
export const dynamic = "force-dynamic";
export default async function McpServersSettingsPage() {
  await requireSettingsTab("mcp-servers");
  const result = await runOperation(listMcpServersOp, {});
  return <SettingsPanel title="MCP servers" description="Connect external tools and review what may run.">
    <SectionTimeline><TimelineSection title="Servers"><McpServersClient servers={result.items} available={result.available} /></TimelineSection></SectionTimeline>
  </SettingsPanel>;
}
