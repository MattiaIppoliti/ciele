import { capabilitiesAllow } from "@agent-hub/core";
import { getRoleOp, listRolesOp, OperationError } from "@ciele/ops";
import { Button } from "@agent-hub/ui";
import { IntentLink } from "@/components/ui/intent-link";
import { RoleEditorClient } from "@/components/settings/role-editor-client";
import { SETTINGS_HOME } from "@/components/settings/settings-nav";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { SettingsRedirect } from "@/components/settings/settings-redirect";
import { requirePageMember } from "@/lib/authz";
import { runOperation, runPageOperation } from "@/lib/operations";

export const dynamic = "force-dynamic";

export default async function RolePage({ params }: { params: Promise<{ roleId: string }> }) {
  const { capabilities, role, session } = await requirePageMember();
  // A client-side replace, not a server redirect: this page streams (see SettingsRedirect).
  if (!capabilitiesAllow(capabilities, "members:view")) return <SettingsRedirect to={SETTINGS_HOME} />;
  const { roleId } = await params;
  const [current, roles] = await Promise.all([
    runOperation(getRoleOp, { id: roleId }).catch((error: unknown) => {
      if (error instanceof OperationError && error.code === "not_found") return null;
      throw error;
    }),
    runPageOperation(listRolesOp, {}),
  ]);

  // Answered inside Settings rather than with `notFound()`: this page streams
  // behind its skeleton, and a 404 arriving that way replaced Settings (as a
  // dialog, the whole console) with the public 404 or an error screen. A Role
  // deleted by another admin is an ordinary thing to open from a stale list.
  if (!current) {
    return (
      <SettingsPanel title="Page not found" description="It was deleted, moved, or you do not have access to it.">
        <Button variant="secondary" nativeButton={false} render={<IntentLink href="/settings/roles" />}>All roles</Button>
      </SettingsPanel>
    );
  }

  return (
    <SettingsPanel title={current.name} description={current.description || undefined}>
      <RoleEditorClient
        mode="edit"
        role={current}
        roles={roles}
        startFromId={null}
        callerCapabilities={capabilities}
        callerIsOwner={role === "owner"}
        canManage={capabilitiesAllow(capabilities, "roles:manage")}
        holdsRole={session.roleId === current.id}
      />
    </SettingsPanel>
  );
}
