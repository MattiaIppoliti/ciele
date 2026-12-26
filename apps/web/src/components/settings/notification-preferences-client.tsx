"use client";

import { useState, useTransition } from "react";
import type { NotificationChannel, NotificationEvent } from "@agent-hub/core";
import { NOTIFICATION_EVENTS } from "@agent-hub/core";
import type { ResolvedNotificationPreferences } from "@ciele/ops";
import { SETTINGS_INDEX } from "@/components/settings/settings-index";
import { SettingsRow, SettingsSection, SettingsSections } from "@/components/settings/settings-rows";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/toast";
import { setNotificationPreferencesAction } from "@/app/work-actions";

const CARDS: { title: string; events: NotificationEvent[] }[] = [
  { title: "Conversations", events: ["visitor_waiting", "conversation_given", "target_warning"] },
  { title: "Mentions and tasks", events: ["mentioned", "task_assigned", "task_commented", "task_updated"] },
  { title: "Improvements", events: ["improvement_assigned", "improvement_closed"] },
  { title: "AI teammates and system", events: ["approval_waiting", "alerts", "routine_failed", "export_ready"] },
];

const CHANNELS: { key: NotificationChannel; label: string }[] = [
  { key: "inApp", label: "In app" },
  { key: "email", label: "Email" },
];

const CADENCES = [
  { value: "now", label: "As it happens" },
  { value: "daily", label: "Once a day" },
] as const;

/** Two switches per event, and how email arrives; each the Member's own. */
export function NotificationPreferencesClient({
  initial,
  events,
}: {
  initial: ResolvedNotificationPreferences;
  /** The events this Member's Role can receive. */
  events: NotificationEvent[];
}) {
  const [prefs, setPrefs] = useState(initial);
  const [pending, startTransition] = useTransition();

  const save = (next: ResolvedNotificationPreferences, input: Parameters<typeof setNotificationPreferencesAction>[0]) => {
    const before = prefs;
    setPrefs(next);
    startTransition(async () => {
      const result = await setNotificationPreferencesAction(input);
      if (!result.ok) {
        setPrefs(before);
        return toast.error(result.error);
      }
      setPrefs(result.value);
      toast.success("Saved");
    });
  };
  const toggle = (event: NotificationEvent, channel: NotificationChannel, on: boolean) =>
    save(
      { ...prefs, channels: { ...prefs.channels, [event]: { ...prefs.channels[event], [channel]: on } } },
      { event, channel, on }
    );

  return (
    <SettingsSections>
      {CARDS.map((card) => {
        const shown = card.events.filter((event) => events.includes(event));
        return shown.length ? (
          <SettingsSection key={card.title} title={card.title} rows>
            {/* The switches carry their own names; on a phone the column's name sits beside each. */}
            <div aria-hidden className="text-muted-foreground hidden justify-end gap-4 px-5 py-2 text-xs font-medium @md/settings:flex">
              {CHANNELS.map(({ key, label }) => (
                <span key={key} className="w-12 text-center">{label}</span>
              ))}
            </div>
            {shown.map((event) => (
              <SettingsRow key={event} setting={`notifications.${event}`}>
                <div data-switch-pair className="flex gap-6 @md/settings:gap-4">
                  {CHANNELS.map(({ key, label }) => (
                    <span key={key} className="flex items-center gap-2 @md/settings:w-12 @md/settings:justify-center">
                      <Switch
                        aria-label={`${label}: ${SETTINGS_INDEX[`notifications.${event}`].label}`}
                        checked={prefs.channels[event][key]}
                        disabled={pending || (key === "inApp" && NOTIFICATION_EVENTS.some((info) => info.key === event && info.locked))}
                        onCheckedChange={(on) => toggle(event, key, on)}
                      />
                      <span aria-hidden className="text-muted-foreground text-xs @md/settings:hidden">{label}</span>
                    </span>
                  ))}
                </div>
              </SettingsRow>
            ))}
          </SettingsSection>
        ) : null;
      })}
      <SettingsSection title="Email" rows>
        <SettingsRow setting="notifications.delivery" htmlFor="notifications-delivery">
          <Select
            value={prefs.emailCadence}
            disabled={pending}
            onValueChange={(value) => {
              const emailCadence = value === "daily" ? "daily" : "now";
              save({ ...prefs, emailCadence }, { emailCadence });
            }}
          >
            <SelectTrigger id="notifications-delivery" className="w-44">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {CADENCES.map((cadence) => (
                <SelectItem key={cadence.value} value={cadence.value}>{cadence.label}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </SettingsRow>
      </SettingsSection>
    </SettingsSections>
  );
}
