"use client";

import { useRef, useState, useTransition } from "react";
import {
  BRAND_SWATCHES,
  DEFAULT_BRANDING,
  WHITE_TEXT_CONTRAST,
  contrastRatio,
  type BrandingImageKind,
  type Organization,
  type OrganizationBranding,
} from "@agent-hub/core";
import { Button } from "@agent-hub/ui";
import { updateOrganizationAction, uploadBrandingImageAction, uploadOrganizationLogoAction } from "@/app/actions";
import { ColorField } from "@/components/assistant/color-field";
import { AvatarUpload } from "@/components/settings/avatar-upload";
import { BrandingPreview } from "@/components/settings/branding-preview";
import { SettingsSaveBar } from "@/components/settings/form-actions";
import { useSettingsDirty } from "@/components/settings/settings-dirty";
import { SettingsRow, SettingsSection, SettingsSections } from "@/components/settings/settings-rows";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { OrganizationAvatar } from "@/components/ui/organization-avatar";
import { RadioGroup } from "@/components/ui/radio-group";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/toast";

/** What the save bar holds. Images are stored as they are chosen. */
type Draft = Pick<OrganizationBranding, "enabled" | "color" | "fallback">;
type ImageSlot = "square" | BrandingImageKind;

const IMAGE_NAMES: Record<ImageSlot, string> = { square: "logo", wide: "wide logo", social: "social image" };
const IMAGE_FIELDS = { wide: "wideLogoPath", social: "socialImagePath" } as const;

const draftOf = ({ enabled, color, fallback }: OrganizationBranding): Draft => ({ enabled, color, fallback });

function ImageField({ name, url, busy, onFile, onRemove }: {
  name: string;
  url: string | null;
  busy: boolean;
  onFile: (file: File) => void;
  onRemove: () => void;
}) {
  const input = useRef<HTMLInputElement>(null);
  return (
    <div className="flex flex-wrap items-center gap-3">
      {url && (
        <span className="border-alpha-medium flex h-16 max-w-60 items-center rounded-lg border bg-white p-2">
          {/* eslint-disable-next-line @next/next/no-img-element */}
          <img src={url} alt="" className="max-h-full max-w-full object-contain" />
        </span>
      )}
      <input
        ref={input}
        type="file"
        accept="image/png,image/jpeg"
        className="hidden"
        onChange={(event) => {
          const file = event.target.files?.[0];
          event.target.value = "";
          if (file) onFile(file);
        }}
      />
      <Button type="button" variant="outline" size="sm" disabled={busy} aria-label={`${url ? "Replace" : "Upload"} ${name}`} onClick={() => input.current?.click()}>
        {url ? "Replace" : "Upload"}
      </Button>
      {url && (
        <Button type="button" variant="ghost" size="sm" disabled={busy} aria-label={`Remove ${name}`} onClick={onRemove}>
          Remove
        </Button>
      )}
    </div>
  );
}

export function BrandingClient({ organization, wideLogoUrl, socialImageUrl }: {
  organization: Organization;
  wideLogoUrl: string | null;
  socialImageUrl: string | null;
}) {
  const [saved, setSaved] = useState(() => draftOf(organization.branding ?? DEFAULT_BRANDING));
  const [draft, setDraft] = useState(saved);
  const [images, setImages] = useState<Record<ImageSlot, string | null>>({
    square: organization.logoUrl ?? null,
    wide: wideLogoUrl,
    social: socialImageUrl,
  });
  const [saving, startSave] = useTransition();
  // Its own transition: an upload in flight must not read as a pending save.
  const [uploading, startUpload] = useTransition();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const dirty = draft.enabled !== saved.enabled || draft.color !== saved.color || draft.fallback !== saved.fallback;
  useSettingsDirty(dirty);
  const change = (patch: Partial<Draft>) => setDraft((current) => ({ ...current, ...patch }));
  const lowContrast = draft.color !== null && contrastRatio(draft.color, "#FFFFFF") < WHITE_TEXT_CONTRAST;

  function save() {
    startSave(async () => {
      try {
        const next = draftOf((await updateOrganizationAction({ branding: draft })).branding ?? DEFAULT_BRANDING);
        setSaved(next);
        setDraft(next);
        toast.success("Branding saved");
      } catch {
        toast.error("Could not save the branding");
      }
    });
  }

  function upload(slot: ImageSlot, file: File) {
    startUpload(async () => {
      const form = new FormData();
      form.set("file", file);
      try {
        const result = await (slot === "square"
          ? uploadOrganizationLogoAction(form).then(({ logoUrl, error }) => ({ url: logoUrl, error }))
          : uploadBrandingImageAction(slot, form));
        if (result.error || !result.url) {
          toast.error(result.error ?? `Could not upload the ${IMAGE_NAMES[slot]}`);
          return;
        }
        setImages((current) => ({ ...current, [slot]: result.url }));
        toast.success("Image uploaded");
      } catch {
        toast.error(`Could not upload the ${IMAGE_NAMES[slot]}`);
      }
    });
  }

  function remove(slot: ImageSlot) {
    confirmDelete({
      title: `Remove the ${IMAGE_NAMES[slot]}?`,
      description: "You can upload a new one at any time.",
      confirmLabel: "Remove",
      onConfirm: async () => {
        await updateOrganizationAction(slot === "square" ? { logoUrl: null } : { branding: { [IMAGE_FIELDS[slot]]: null } });
        setImages((current) => ({ ...current, [slot]: null }));
        toast.success("Image removed");
      },
    });
  }

  return (
    <div className="space-y-6">
      <div className="grid gap-10 @3xl/settings:grid-cols-[minmax(0,1fr)_18rem]">
        <SettingsSections>
          <SettingsSection title="Visibility" rows>
            <SettingsRow setting="branding.enabled" htmlFor="branding-enabled">
              <Switch id="branding-enabled" checked={draft.enabled} onCheckedChange={(enabled) => change({ enabled })} />
            </SettingsRow>
          </SettingsSection>
          <SettingsSection title="Images" description="Saved as soon as you choose them." rows>
            <SettingsRow setting="branding.logo" stacked>
              <AvatarUpload
                value={images.square ?? ""}
                onFile={(file) => upload("square", file)}
                onRemove={() => remove("square")}
                busy={uploading}
                size="size-[4.5rem]"
                label="Choose logo"
                fallback={
                  <OrganizationAvatar id={organization.id} name={organization.name} branding={draft} size="size-full" className="text-2xl" />
                }
              />
            </SettingsRow>
            {!images.square && (
              <SettingsRow setting="branding.fallback">
                <RadioGroup
                  aria-label="When there is no logo"
                  value={draft.fallback}
                  onValueChange={(value) => change({ fallback: value as Draft["fallback"] })}
                  options={[
                    { value: "initial", label: "Initial" },
                    { value: "avatar", label: "Avatar" },
                  ]}
                />
              </SettingsRow>
            )}
            <SettingsRow setting="branding.wide" stacked>
              <ImageField name="wide logo" url={images.wide} busy={uploading} onFile={(file) => upload("wide", file)} onRemove={() => remove("wide")} />
            </SettingsRow>
            <SettingsRow setting="branding.social" stacked>
              <ImageField name="social image" url={images.social} busy={uploading} onFile={(file) => upload("social", file)} onRemove={() => remove("social")} />
            </SettingsRow>
          </SettingsSection>
          <SettingsSection title="Color" rows>
            <SettingsRow setting="branding.color" stacked>
              <div className="space-y-3">
                <div role="group" aria-label="Ready-made colors" className="flex flex-wrap gap-1">
                  {BRAND_SWATCHES.map((swatch) => (
                    <button
                      key={swatch}
                      type="button"
                      aria-label={`Use ${swatch}`}
                      aria-pressed={draft.color === swatch}
                      onClick={() => change({ color: swatch })}
                      className="press-control focus-visible:ring-ring aria-pressed:border-foreground rounded-full border-2 border-transparent p-1 outline-none focus-visible:ring-2"
                    >
                      <span aria-hidden className="block size-6 rounded-full" style={{ backgroundColor: swatch }} />
                    </button>
                  ))}
                </div>
                <ColorField
                  label="Brand"
                  value={draft.color ?? ""}
                  fallback="#0A0A0A"
                  canEdit
                  // The picker can return an alpha channel; a brand color is opaque.
                  onChange={(hex) => change({ color: hex.slice(0, 7).toUpperCase() })}
                  onReset={() => change({ color: null })}
                />
                <p aria-live="polite" className="text-muted-foreground text-sm empty:hidden">
                  {lowContrast ? "White text is hard to read on this color. New assistants will use a darker shade." : ""}
                </p>
              </div>
            </SettingsRow>
          </SettingsSection>
        </SettingsSections>
        <div className="@3xl/settings:mt-8">
          <div className="@3xl/settings:sticky @3xl/settings:top-6">
            <BrandingPreview
              name={organization.name}
              enabled={draft.enabled}
              color={draft.color}
              logoUrl={images.wide ?? images.square}
              socialImageUrl={images.social}
            />
          </div>
        </div>
      </div>
      <SettingsSaveBar dirty={dirty} saving={saving} onSave={save} onDiscard={() => setDraft(saved)} testId="branding" />
      {confirmDeleteModal}
    </div>
  );
}
