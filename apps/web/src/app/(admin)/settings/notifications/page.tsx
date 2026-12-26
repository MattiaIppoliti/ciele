import { NOTIFICATION_EVENTS } from "@agent-hub/core";
import { getNotificationPreferencesOp } from "@ciele/ops";
import { NotificationPreferencesClient } from "@/components/settings/notification-preferences-client";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { requirePageMember } from "@/lib/authz";
import { runPageOperation } from "@/lib/operations";
import { can } from "@/lib/rbac";

export const dynamic = "force-dynamic";

/**
 * What reaches a Member, and where: one row per event, a switch for the app
 * and one for email. Personal, the row is the Member's own.
 */
export default async function NotificationSettingsPage() {
  const [{ session }, preferences] = await Promise.all([
    requirePageMember(),
    runPageOperation(getNotificationPreferencesOp, {}),
  ]);
  const events = NOTIFICATION_EVENTS.filter((event) => !event.capability || can(session, event.capability));
  return (
    <SettingsPanel
      title="Notifications"
      description="Choose what reaches you, and where. In app means the Notifications page, the sidebar count and the corner cards."
    >
      <NotificationPreferencesClient initial={preferences} events={events.map((event) => event.key)} />
    </SettingsPanel>
  );
}
