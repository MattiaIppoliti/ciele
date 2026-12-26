"use client";

import { SettingsRow, SettingsSection, SettingsSections } from "@/components/settings/settings-rows";
import { useState, useTransition } from "react";
import type { Profile } from "@agent-hub/core";
import { toast } from "@/lib/toast";
import { updateProfileAction, uploadProfileAvatarAction } from "@/app/actions";
import { AvatarUpload } from "@/components/settings/avatar-upload";
import { SettingsSaveBar } from "@/components/settings/form-actions";
import { useSettingsDirty } from "@/components/settings/settings-dirty";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { UserAvatar } from "@/components/ui/user-avatar";
import { Badge } from "@agent-hub/ui";
import { Input } from "@agent-hub/ui";
import { Switch } from "@/components/ui/switch";

export function ProfileClient({
  email,
  profile,
  demo,
}: {
  email: string;
  profile: Profile | null;
  demo: boolean;
}) {
  const [isPending, startTransition] = useTransition();
  // Its own transition: an upload in flight must not read as a pending save.
  const [uploading, startUpload] = useTransition();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const [avatarUrl, setAvatarUrl] = useState(profile?.avatarUrl ?? "");
  const [avatarPreviewUrl, setAvatarPreviewUrl] = useState("");
  const initialProfile = {
    firstName: profile?.firstName ?? "",
    lastName: profile?.lastName ?? "",
    username: profile?.username ?? "",
    presenceVisible: profile?.presenceVisible !== false,
  };
  const [savedProfile, setSavedProfile] = useState(initialProfile);
  const [form, setForm] = useState(initialProfile);
  const [saveStatus, setSaveStatus] = useState<"idle" | "saving" | "saved">(
    "idle",
  );

  const dirty =
    form.firstName !== savedProfile.firstName ||
    form.lastName !== savedProfile.lastName ||
    form.username !== savedProfile.username ||
    form.presenceVisible !== savedProfile.presenceVisible;
  useSettingsDirty(dirty);

  function edit(key: "firstName" | "lastName" | "username") {
    return (e: React.ChangeEvent<HTMLInputElement>) => {
      const value = e.target.value;
      setForm((current) => ({ ...current, [key]: value }));
      setSaveStatus("idle");
    };
  }

  function handleSave() {
    if (!form.username.trim()) {
      toast.error("Username is required");
      return;
    }
    const nextProfile = {
      firstName: form.firstName.trim(),
      lastName: form.lastName.trim(),
      username: form.username.trim(),
      presenceVisible: form.presenceVisible,
    };
    const previousProfile = form;
    setForm(nextProfile);
    setSaveStatus("saving");
    startTransition(async () => {
      try {
        // The switch goes along only when it moved: its column can be missing
        // for the minutes between a deploy and its migration, and a name must
        // still save then.
        const { presenceVisible, ...names } = nextProfile;
        const saved = await updateProfileAction(
          presenceVisible === savedProfile.presenceVisible ? names : nextProfile,
        );
        const savedFields = {
          firstName: saved.firstName,
          lastName: saved.lastName,
          username: saved.username,
          presenceVisible: saved.presenceVisible !== false,
        };
        setForm(savedFields);
        setSavedProfile(savedFields);
        setSaveStatus("saved");
        toast.success("Profile saved");
      } catch {
        setForm(previousProfile);
        setSaveStatus("idle");
        toast.error("Could not save profile");
      }
    });
  }

  function uploadAvatar(file: File) {
    startUpload(async () => {
      const previewUrl = URL.createObjectURL(file);
      setAvatarPreviewUrl(previewUrl);
      try {
        const form = new FormData();
        form.set("file", file);
        const result = await uploadProfileAvatarAction(form);
        if (result.error) {
          toast.error(result.error);
          return;
        }
        if (result.avatarUrl) {
          setAvatarUrl(result.avatarUrl);
          toast.success("Photo uploaded");
        }
      } catch {
        toast.error("Could not upload photo");
      } finally {
        URL.revokeObjectURL(previewUrl);
        setAvatarPreviewUrl("");
      }
    });
  }

  function removeAvatar() {
    confirmDelete({
      title: "Remove your photo?",
      description:
        "Your initials show in its place. You can upload a new photo at any time.",
      confirmLabel: "Remove photo",
      onConfirm: async () => {
        const previous = avatarUrl;
        setAvatarUrl("");
        try {
          await updateProfileAction({ avatarUrl: null });
        } catch {
          setAvatarUrl(previous);
          throw new Error("Could not remove photo");
        }
        toast.success("Photo removed");
      },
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
        <SettingsSection title="Details" rows>
          <SettingsRow setting="profile.photo" stacked>
            <AvatarUpload
              value={avatarPreviewUrl || avatarUrl}
              onFile={uploadAvatar}
              onRemove={removeAvatar}
              busy={uploading}
              fallback={
                <UserAvatar avatarUrl={null} userId={profile?.userId} email={email} size="size-full" />
              }
            />
          </SettingsRow>
          <SettingsRow setting="profile.first-name" htmlFor="profile-first-name">
            <Input
              id="profile-first-name"
              value={form.firstName}
              data-testid="profile-first-name"
              autoComplete="given-name"
              onChange={edit("firstName")}
            />
          </SettingsRow>
          <SettingsRow setting="profile.last-name" htmlFor="profile-last-name">
            <Input
              id="profile-last-name"
              value={form.lastName}
              data-testid="profile-last-name"
              autoComplete="family-name"
              onChange={edit("lastName")}
            />
          </SettingsRow>
          <SettingsRow setting="profile.username" htmlFor="profile-username">
            <Input
              id="profile-username"
              value={form.username}
              data-testid="profile-username"
              autoComplete="username"
              spellCheck={false}
              onChange={edit("username")}
            />
          </SettingsRow>
          <SettingsRow setting="profile.email">
            <p className="text-muted-foreground text-sm break-all">{email}</p>
          </SettingsRow>
        </SettingsSection>
        <SettingsSection title="Visibility" rows>
          <SettingsRow setting="profile.presence" htmlFor="profile-presence">
            <Switch
              id="profile-presence"
              checked={form.presenceVisible}
              onCheckedChange={(presenceVisible) => {
                setForm((current) => ({ ...current, presenceVisible }));
                setSaveStatus("idle");
              }}
            />
          </SettingsRow>
        </SettingsSection>
      </SettingsSections>

      <SettingsSaveBar
        dirty={dirty}
        saving={isPending}
        saved={saveStatus === "saved"}
        onSave={handleSave}
        onDiscard={() => setForm(savedProfile)}
        testId="profile"
      />
      {confirmDeleteModal}
    </div>
  );
}
