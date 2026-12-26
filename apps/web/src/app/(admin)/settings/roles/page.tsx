import { CAPABILITIES, capabilitiesAllow } from "@agent-hub/core";
import { listRolesOp } from "@ciele/ops";
import { RolesListClient } from "@/components/settings/roles-list-client";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { settingsTabPage } from "@/lib/settings/require-tab";
import { runPageOperation } from "@/lib/operations";

export const dynamic = "force-dynamic";

export default settingsTabPage("roles", async function RolesPage({ capabilities, session }) {
  const roles = await runPageOperation(listRolesOp, {});

  return (
    <SettingsPanel
      wide
      title="Roles"
      description="A role is a set of capabilities. Give one to a member, an invitation or an API key."
    >
      <RolesListClient
        roles={roles}
        totalCapabilities={CAPABILITIES.length}
        canManage={capabilitiesAllow(capabilities, "roles:manage")}
        heldRoleId={session.roleId}
      />
    </SettingsPanel>
  );
});
