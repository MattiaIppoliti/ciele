"use client";

import { useState, useTransition } from "react";
import { SettingsRow, SettingsSection } from "@/components/settings/settings-rows";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/toast";
import { setNotificationPreferencesAction } from "@/app/work-actions";

type Preferences = { emailAssigned: boolean; emailMentioned: boolean };

const ROWS = [
  { key: "emailAssigned", setting: "notifications.assigned" },
  { key: "emailMentioned", setting: "notifications.mentioned" },
] as const;

/** The two email switches (#1048): both on by default, each the Member's own. */
export function NotificationPreferencesClient({ initial }: { initial: Preferences }) {
  const [prefs, setPrefs] = useState(initial);
  const [pending, startTransition] = useTransition();

  const toggle = (key: keyof Preferences, on: boolean) => {
    const before = prefs;
    setPrefs({ ...prefs, [key]: on });
    startTransition(async () => {
      const result = await setNotificationPreferencesAction({ [key]: on });
      if (!result.ok) {
        setPrefs(before);
        return toast.error(result.error);
      }
      setPrefs(result.value);
      toast.success("Saved");
    });
  };

  return (
    <SettingsSection
      title="Email"
      description="Every notification still appears on the Notifications page. Comments and status changes are never emailed."
      rows
    >
      {ROWS.map(({ key, setting }) => (
        <SettingsRow key={key} setting={setting} htmlFor={`pref-${key}`}>
          <Switch
            id={`pref-${key}`}
            checked={prefs[key]}
            disabled={pending}
            onCheckedChange={(on) => toggle(key, on)}
          />
        </SettingsRow>
      ))}
    </SettingsSection>
  );
}
