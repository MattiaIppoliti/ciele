import { listTrashOp } from "@ciele/ops";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { TrashClient } from "@/components/settings/trash-client";
import { runOperation } from "@/lib/operations";
import { settingsTabPage } from "@/lib/settings/require-tab";

export const dynamic = "force-dynamic";

export default settingsTabPage("trash", async function TrashPage() {
  const items = await runOperation(listTrashOp, {});
  return (
    <SettingsPanel
      wide
      title="Trash"
      description="Deleted assistants, flows, help desks, knowledge, teammates and project files stay here for 30 days. After that they are deleted for good."
    >
      <TrashClient items={items} now={new Date().toISOString()} />
    </SettingsPanel>
  );
});
