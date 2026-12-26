"use client";

import { SettingsPanel } from "@/components/settings/settings-panel";
import { useSettingsSession } from "@/components/settings/settings-session";
import { SidebarSettingsClient } from "@/components/settings/sidebar-settings-client";

export default function SidebarSettingsPage() {
  const session = useSettingsSession();
  if (!session) return null;
  return (
    <SettingsPanel
      title="Sidebar"
      description="Choose what the sidebar shows and in what order. Hidden pages stay available in Find (Cmd+K or Ctrl+K) and by link."
      wide
    >
      <SidebarSettingsClient
        saved={session.profile?.sidebarPreferences ?? null}
        access={session.access}
      />
    </SettingsPanel>
  );
}
