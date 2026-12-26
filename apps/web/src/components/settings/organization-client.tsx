"use client";

import Link from "next/link";
import { useState, useTransition } from "react";
import type { Organization } from "@agent-hub/core";
import { toast } from "@/lib/toast";
import { updateOrganizationAction } from "@/app/actions";
import { readTwoFactorRequirementAction, setTwoFactorRequirementAction } from "@/app/auth/two-factor-actions";
import { SettingsSaveBar } from "@/components/settings/form-actions";
import { useSettingsDirty } from "@/components/settings/settings-dirty";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { SettingsRow, SettingsSection, SettingsSections } from "@/components/settings/settings-rows";
import { Switch } from "@/components/ui/switch";
import { actionErrorMessage } from "@/lib/action-error";
import { Badge } from "@agent-hub/ui";
import { Input } from "@agent-hub/ui";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";

/**
 * Reasoning trace retention choices. "forever" maps to null (the default):
 * nothing an organization already has starts disappearing unless an admin
 * opts in (#573). Conversations, messages, Improvements and audit records are
 * on the Data retention tab.
 */
const RETENTION_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "forever", label: "Keep forever (default)" },
  { value: "30", label: "30 days" },
  { value: "90", label: "90 days" },
  { value: "180", label: "180 days" },
  { value: "365", label: "1 year" },
];

/** Days as a number, or null for "forever". */
function retentionDays(value: string): number | null {
  return value === "forever" ? null : Number.parseInt(value, 10);
}

/** A window that got shorter deletes whatever now falls outside it. */
function shortened(next: string, stored: string): number | null {
  const nextDays = retentionDays(next);
  const storedDays = retentionDays(stored);
  if (nextDays === null) return null;
  return storedDays === null || nextDays < storedDays ? nextDays : null;
}

export function OrganizationClient({
  organization,
  demo,
}: {
  organization: Organization;
  demo: boolean;
}) {
  const [isPending, startTransition] = useTransition();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const [name, setName] = useState(organization.name);
  const storedRetention = organization.traceRetentionDays
    ? String(organization.traceRetentionDays)
    : "forever";
  const [retention, setRetention] = useState(storedRetention);

  const dirty = name !== organization.name || retention !== storedRetention;
  useSettingsDirty(dirty);

  function handleSave() {
    if (!name.trim()) {
      toast.error("Organization name is required");
      return;
    }
    const save = () =>
      startTransition(async () => {
        try {
          await updateOrganizationAction({
            name: name.trim(),
            traceRetentionDays: retentionDays(retention),
          });
          toast.success("Organization saved");
        } catch {
          toast.error("Could not save the organization");
        }
      });

    // Shortening a window is the one change here that cannot be undone: the
    // nightly retention sweep deletes what falls outside it.
    const traceDays = shortened(retention, storedRetention);
    if (traceDays === null) {
      save();
      return;
    }
    confirmDelete({
      title: "Delete older data?",
      description: `The next nightly cleanup permanently deletes reasoning traces older than ${traceDays} days.`,
      confirmLabel: "Save and delete",
      onConfirm: save,
    });
  }

  return (
    <div className="space-y-6">
      {demo && (
        <Badge variant="secondary" className="text-muted-foreground mt-6">
          Demo mode, changes only last for this session
        </Badge>
      )}

      <SettingsSections>
        <SettingsSection title="Organization" rows>
          <SettingsRow setting="general.name" htmlFor="organization-name">
            <Input
              id="organization-name"
              autoComplete="organization"
              value={name}
              onChange={(e) => setName(e.target.value)}
            />
          </SettingsRow>
        </SettingsSection>
        <SettingsSection title="Security" rows>
          <TwoFactorRequirement required={organization.requireTwoFactor ?? false} demo={demo} />
        </SettingsSection>
        <SettingsSection
          title="Data retention"
          description={
            <>
              Conversations, messages, improvements and audit records have their own periods on the{" "}
              <Link href="/settings/data-retention" className="press-text text-foreground underline underline-offset-4">
                Data retention
              </Link>{" "}
              tab.
            </>
          }
          rows
        >
          <SettingsRow setting="general.traces">
            <Select value={retention} onValueChange={(value) => setRetention(value ?? "forever")}>
              <SelectTrigger className="w-full" aria-label="Reasoning trace retention">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {RETENTION_OPTIONS.map((option) => (
                  <SelectItem key={option.value} value={option.value}>
                    {option.label}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </SettingsRow>
        </SettingsSection>
      </SettingsSections>

      <SettingsSaveBar
        dirty={dirty}
        saving={isPending}
        onSave={handleSave}
        onDiscard={() => {
          setName(organization.name);
          setRetention(storedRetention);
        }}
      />
      {confirmDeleteModal}
    </div>
  );
}

/** Saved on its own and at once, after a question: it stops people at their
 * next click, so it does not wait in the save bar with a renamed field. */
function TwoFactorRequirement({ required, demo }: { required: boolean; demo: boolean }) {
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const [reading, startReading] = useTransition();

  function change(next: boolean) {
    startReading(async () => {
      try {
        if (!next) {
          confirmDelete({
            title: "Stop requiring two-factor sign-in?",
            description: "Members can turn it off for themselves. Nobody's own setting changes.",
            confirmLabel: "Stop requiring it",
            onConfirm: () => save(false),
          });
          return;
        }
        const { usedByMe, withoutIt } = await readTwoFactorRequirementAction();
        if (!usedByMe) {
          toast.error("Turn on two-factor sign-in for yourself first.");
          return;
        }
        confirmDelete({
          title: "Require two-factor sign-in?",
          description: `${withoutIt} ${withoutIt === 1 ? "member" : "members"} will be asked to set it up. They cannot continue until they do.`,
          confirmLabel: "Require it",
          onConfirm: () => save(true),
        });
      } catch (error) {
        toast.error(actionErrorMessage(error, "Could not read who uses two-factor sign-in"));
      }
    });
  }

  async function save(next: boolean) {
    await setTwoFactorRequirementAction(next);
    toast.success(next ? "Two-factor sign-in is required" : "Two-factor sign-in is optional");
  }

  return (
    <SettingsRow setting="general.require-two-factor" description={demo ? "Not available in the demo." : undefined}>
      <Switch
        checked={required}
        disabled={demo || reading}
        aria-labelledby="general.require-two-factor-label"
        aria-describedby="general.require-two-factor-hint"
        onCheckedChange={change}
      />
      {confirmDeleteModal}
    </SettingsRow>
  );
}
