"use client";

import * as React from "react";
import { MessageCircle, X } from "lucide-react";
import { UploadCloud } from "lucide-react";
import type { Assistant, WidgetCorner, WidgetStyle, WidgetWindowCorners } from "@agent-hub/core";
import { actionErrorMessage } from "@/lib/action-error";
import { toast } from "@/lib/toast";
import { onRadioKeyDown } from "@/lib/radio-keys";
import { updateAssistantAction } from "@/app/actions";
import { Button, Card, Input, Label } from "@agent-hub/ui";
import {
  SectionTimeline,
  TimelineSection,
} from "@/components/settings/section-timeline";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/motion-switch";
import { ColorField } from "@/components/assistant/color-field";
import {
  WIDGET_STYLE_DEFAULTS,
  WIDGET_STYLE_LIMITS,
  googleFontHref,
  resolveWidgetStyle,
  windowCornerRadius,
} from "@/lib/widget-style";
import { cn } from "@/lib/utils";
import { useUnsavedChanges } from "@/components/ui/use-unsaved-changes";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { useTopBarFormActions } from "@/components/settings/form-actions";

/**
 * The SETUP Style section (§4.7 of the reference map): Colors, launcher
 * design (icon/focus ring/close icon), mobile visibility, launcher size and
 * position, typography and the default window size. Everything lives in one
 * draft `WidgetStyle` object and one Save, mirroring how the section is one
 * fact about the Assistant; `resolveWidgetStyle` supplies the effective
 * values, so what the previews here show is what the widget will render.
 */

const DEFAULT_DRAFT: WidgetStyle = {};

/** Curated Google-font list (the shipped font first as the no-op choice). */
const FONT_FAMILIES = [
  "",
  "Inter",
  "Roboto",
  "Open Sans",
  "Lato",
  "Montserrat",
  "Poppins",
  "Nunito",
  "Source Sans 3",
  "IBM Plex Sans",
  "Work Sans",
  "DM Sans",
  "Merriweather",
  "Lora",
];

const FONT_SIZES = [12, 13, 14, 15, 16, 18];

const CORNERS: Array<{ value: WidgetCorner; label: string }> = [
  { value: "bottom-right", label: "Bottom right" },
  { value: "bottom-left", label: "Bottom left" },
  { value: "top-right", label: "Top right" },
  { value: "top-left", label: "Top left" },
];

const WINDOW_CORNERS: Array<{
  value: WidgetWindowCorners | undefined;
  label: string;
  hint: string;
}> = [
  { value: undefined, label: "Default", hint: "Rounded window, square side panel" },
  { value: "square", label: "Square", hint: "Straight corners everywhere" },
  { value: "rounded", label: "Rounded", hint: "16px, side panel included" },
  { value: "extra-rounded", label: "Extra rounded", hint: "28px, side panel included" },
];

export function StyleForm({
  assistant,
  canEdit,
}: {
  assistant: Assistant;
  canEdit: boolean;
}) {
  const saved = React.useMemo<WidgetStyle>(
    () => assistant.style ?? DEFAULT_DRAFT,
    [assistant.style]
  );
  const [draft, setDraft] = React.useState<WidgetStyle>(saved);
  const [isPending, startTransition] = React.useTransition();
  const fieldId = React.useId();

  const dirty = JSON.stringify(draft) !== JSON.stringify(saved);
  // Cancel is "back to what is saved"; the same pair sits in the top bar.
  const formActions = useTopBarFormActions({
    // Aligned with the sections, which the rail indents past its dots.
    className: "justify-end pl-7 lg:pl-10",
    dirty,
    saving: isPending,
    saveLabel: "Save",
    saveDisabled: !canEdit,
    onSave: save,
    onCancel: () => setDraft(saved),
  });
  const resolved = resolveWidgetStyle(draft);

  // A reload or closed tab would drop the unsaved style, and so would a link
  // out of the section: the browser prompts for the first two, the hook asks
  // before the links.
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  useUnsavedChanges({ dirty: canEdit && dirty, saving: isPending, confirmDelete });

  const patch = (next: Partial<WidgetStyle>) =>
    setDraft((current) => {
      const merged = { ...current, ...next };
      // Drop cleared keys so the stored JSON stays "absent = default".
      for (const key of Object.keys(merged) as Array<keyof WidgetStyle>) {
        if (merged[key] === undefined || merged[key] === "")
          delete merged[key];
      }
      return merged;
    });

  function save() {
    startTransition(async () => {
      try {
        await updateAssistantAction(assistant.id, { style: draft });
        toast.success("Widget style saved, publish to make it live");
      } catch (error) {
        toast.error(actionErrorMessage(error, "Could not save the widget style"));
      }
    });
  }

  function pickCorner(corner: WidgetCorner) {
    patch({
      corner,
      // Keep the legacy field coherent for pre-corner readers.
      position: corner.endsWith("left") ? "left" : "right",
    });
  }

  // Load the picked Google font so the typography preview shows it for real.
  const fontHref = googleFontHref(draft.fontFamily ?? "");

  return (
    <div className="flex flex-col">
      {fontHref ? <link rel="stylesheet" href={fontHref} /> : null}
      {confirmDeleteModal}

      <SectionTimeline>

      {/* ── Colors ─────────────────────────────────────────────────────── */}
      <TimelineSection title="Colors">

        <div className="mt-3 grid gap-4 @lg:grid-cols-2">
          <ColorCard
            label="Header"

            value={draft.headerColor ?? ""}
            fallback="#F9FAFB"
            canEdit={canEdit}
            onChange={(hex) => patch({ headerColor: hex })}
            onReset={() => patch({ headerColor: undefined })}
          />
          <ColorCard
            label="Text bubble"

            value={draft.bubbleColor ?? ""}
            fallback={resolved.brandColor}
            canEdit={canEdit}
            onChange={(hex) => patch({ bubbleColor: hex })}
            onReset={() => patch({ bubbleColor: undefined })}
          />
          <ColorCard
            label="Buttons"

            value={draft.buttonColor ?? ""}
            fallback={resolved.brandColor}
            canEdit={canEdit}
            onChange={(hex) => patch({ buttonColor: hex })}
            onReset={() => patch({ buttonColor: undefined })}
          />
        </div>
      </TimelineSection>

      {/* ── Launch button design ───────────────────────────────────────── */}
      <TimelineSection title="Launch button design">

        <IconUploadCard
          canEdit={canEdit}
          icon={draft.launcherIcon ?? null}
          onChange={(dataUrl) => patch({ launcherIcon: dataUrl ?? undefined })}
          preview={
            <LauncherPreview
              color={resolved.buttonColor}
              size={Math.min(resolved.buttonSize, 72)}
              radius={resolved.buttonRadius}
              icon={draft.launcherIcon ?? null}
            >
              <MessageCircle className="size-1/2" />
            </LauncherPreview>
          }
        />
        <div className="mt-4 grid gap-4 @lg:grid-cols-2">
          <ColorCard
            label="Launch button focus ring"

            value={draft.focusRingColor ?? ""}
            fallback={resolved.brandColor}
            canEdit={canEdit}
            onChange={(hex) => patch({ focusRingColor: hex })}
            onReset={() => patch({ focusRingColor: undefined })}
          />
        </div>
      </TimelineSection>

      {/* ── Close icon design ──────────────────────────────────────────── */}
      <TimelineSection title="Close icon design">

        <IconUploadCard
          canEdit={canEdit}
          icon={draft.closeIcon ?? null}
          onChange={(dataUrl) => patch({ closeIcon: dataUrl ?? undefined })}
          preview={
            <LauncherPreview
              color={resolved.buttonColor}
              size={Math.min(resolved.buttonSize, 72)}
              radius={resolved.buttonRadius}
              icon={draft.closeIcon ?? null}
            >
              <X className="size-1/2" />
            </LauncherPreview>
          }
        />
      </TimelineSection>

      {/* ── Mobile ─────────────────────────────────────────────────────── */}
      <TimelineSection title="Mobile">

        <Card size="sm" className="mt-3 flex-row items-center justify-between gap-4 p-4">
          <span className="text-sm">Show launch button on mobile screen sizes</span>
          <Switch
            aria-label="Show launch button on mobile screen sizes"
            checked={resolved.showOnMobile}
            disabled={!canEdit}
            onCheckedChange={(checked) =>
              patch({ showOnMobile: checked ? undefined : false })
            }
          />
        </Card>
      </TimelineSection>

      {/* ── Button size ────────────────────────────────────────────────── */}
      <TimelineSection title="Button size" boxed>

        <div className="mt-3 grid gap-4 @lg:grid-cols-2">
          <PxField
            label="Button size"
            value={draft.buttonSize}
            placeholder={WIDGET_STYLE_DEFAULTS.buttonSize}
            limits={WIDGET_STYLE_LIMITS.buttonSize}
            canEdit={canEdit}
            onChange={(n) => patch({ buttonSize: n })}
          />
          <PxField
            label="Button radius"
            value={draft.buttonRadius}
            placeholder={WIDGET_STYLE_DEFAULTS.buttonRadius}
            limits={WIDGET_STYLE_LIMITS.buttonRadius}
            canEdit={canEdit}
            onChange={(n) => patch({ buttonRadius: n })}
          />
        </div>
      </TimelineSection>

      {/* ── Button position ────────────────────────────────────────────── */}
      <TimelineSection title="Button position" boxed>

        <div className="mt-3 grid gap-4 @lg:grid-cols-2">
          <PxField
            label="Bottom padding"
            value={draft.paddingBottom}
            placeholder={WIDGET_STYLE_DEFAULTS.paddingBottom}
            limits={WIDGET_STYLE_LIMITS.padding}
            canEdit={canEdit}
            onChange={(n) => patch({ paddingBottom: n })}
          />
          <PxField
            label="Right padding"
            value={draft.paddingRight}
            placeholder={WIDGET_STYLE_DEFAULTS.paddingRight}
            limits={WIDGET_STYLE_LIMITS.padding}
            canEdit={canEdit}
            onChange={(n) => patch({ paddingRight: n })}
          />
        </div>
        <div
          role="radiogroup"
          aria-label="Launcher corner"
          className="mt-4 grid gap-3 @lg:grid-cols-2"
        >
          {CORNERS.map((corner) => (
            <RadioCard
              key={corner.value}
              selected={resolved.corner === corner.value}
              disabled={!canEdit}
              onSelect={() => pickCorner(corner.value)}
            >
              {corner.label}
            </RadioCard>
          ))}
        </div>
      </TimelineSection>

      {/* ── Typography ─────────────────────────────────────────────────── */}
      <TimelineSection title="Typography/Fonts" boxed>

        <div className="mt-3 space-y-4">
          <div className="space-y-2">
            <Label htmlFor={`${fieldId}-font-family`}>Font family</Label>
            <Select
              value={draft.fontFamily ?? ""}
              onValueChange={(value) =>
                patch({ fontFamily: (value as string) || undefined })
              }
              disabled={!canEdit}
            >
              <SelectTrigger id={`${fieldId}-font-family`} className="max-w-md">
                <SelectValue>
                  {(v: string) => v || "Default (inherit)"}
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {FONT_FAMILIES.map((family) => (
                  <SelectItem key={family || "default"} value={family}>
                    {family || "Default (inherit)"}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="space-y-2">
            <Label>Preview</Label>
            <Card
              size="sm"
              data-widget-look
              className="gap-1 p-4 font-sans"
              style={{
                fontFamily: draft.fontFamily
                  ? `"${draft.fontFamily}", sans-serif`
                  : undefined,
                fontSize: resolved.fontSize,
              }}
            >
              <p className="font-semibold">This is title text</p>
              <p className="text-muted-foreground">This is message body text.</p>
            </Card>
          </div>
          <div className="space-y-2">
            <Label htmlFor={`${fieldId}-font-size`}>Font size</Label>
            <Select
              value={String(resolved.fontSize)}
              onValueChange={(value) => {
                const n = Number(value);
                patch({
                  fontSize:
                    n === WIDGET_STYLE_DEFAULTS.fontSize ? undefined : n,
                });
              }}
              disabled={!canEdit}
            >
              <SelectTrigger id={`${fieldId}-font-size`} className="max-w-md">
                <SelectValue>
                  {(v: string) =>
                    Number(v) === WIDGET_STYLE_DEFAULTS.fontSize
                      ? `${v}px (default)`
                      : `${v}px`
                  }
                </SelectValue>
              </SelectTrigger>
              <SelectContent>
                {FONT_SIZES.map((size) => (
                  <SelectItem key={size} value={String(size)}>
                    {size === WIDGET_STYLE_DEFAULTS.fontSize
                      ? `${size}px (default)`
                      : `${size}px`}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
        </div>
      </TimelineSection>

      {/* ── Window size ────────────────────────────────────────────────── */}
      <TimelineSection title="Default assistant window size" boxed>

        <div className="mt-3 grid gap-4 @lg:grid-cols-2">
          <PxField
            label="Window width"
            value={draft.windowWidth}
            placeholder={WIDGET_STYLE_DEFAULTS.windowWidth}
            limits={WIDGET_STYLE_LIMITS.windowWidth}
            canEdit={canEdit}
            onChange={(n) => patch({ windowWidth: n })}
          />
          <PxField
            label="Window height"
            value={draft.windowHeight}
            placeholder={WIDGET_STYLE_DEFAULTS.windowHeight}
            limits={WIDGET_STYLE_LIMITS.windowHeight}
            canEdit={canEdit}
            onChange={(n) => patch({ windowHeight: n })}
          />
        </div>
      </TimelineSection>

      {/* ── Window corners ─────────────────────────────────────────────── */}
      <TimelineSection title="Window corners" boxed>

        <p className="text-muted-foreground mt-1 text-sm">
          A side panel with rounded corners leaves a small gap around itself.
        </p>
        <div
          role="radiogroup"
          aria-label="Window corners"
          className="mt-3 grid gap-3 @lg:grid-cols-2"
        >
          {WINDOW_CORNERS.map((option) => (
            <RadioCard
              key={option.value ?? "default"}
              selected={draft.windowCorners === option.value}
              disabled={!canEdit}
              onSelect={() => patch({ windowCorners: option.value })}
            >
              <span className="min-w-0 flex-1">
                {option.label}
                <span className="text-muted-foreground block text-xs">{option.hint}</span>
              </span>
              {/* The window's top left corner, at its real radius. */}
              <span
                aria-hidden
                className="border-foreground/60 size-8 shrink-0 border-t-2 border-l-2"
                style={{ borderTopLeftRadius: windowCornerRadius({ windowCorners: option.value }) }}
              />
            </RadioCard>
          ))}
        </div>
      </TimelineSection>

      </SectionTimeline>

      <div className="flex justify-end border-t pt-6">{formActions}</div>
    </div>
  );
}

/** One option of a `role="radiogroup"`, drawn as a card. */
function RadioCard({
  selected,
  disabled,
  onSelect,
  children,
}: {
  selected: boolean;
  disabled: boolean;
  onSelect: () => void;
  children: React.ReactNode;
}) {
  return (
    <button
      type="button"
      role="radio"
      aria-checked={selected}
      // Roving tab stop, as a native radio group has: Tab lands on the checked
      // option, the arrow keys move and select.
      tabIndex={selected ? 0 : -1}
      disabled={disabled}
      onClick={onSelect}
      onKeyDown={onRadioKeyDown}
      className={cn(
        "bg-muted/50 flex items-center gap-3 rounded-lg border px-4 py-3 text-left text-sm transition-colors disabled:cursor-not-allowed disabled:opacity-60",
        selected
          ? "border-ring ring-ring/30 ring-2"
          : "hover:bg-muted border-transparent"
      )}
    >
      <span
        className={cn(
          "flex size-4 shrink-0 items-center justify-center rounded-full border-2",
          selected ? "border-primary" : "border-muted-foreground/50"
        )}
      >
        {selected ? <span className="bg-primary size-2 rounded-full" /> : null}
      </span>
      {children}
    </button>
  );
}

function ColorCard({ description, ...field }: React.ComponentProps<typeof ColorField> & { description?: string }) {
  return (
    <Card size="sm" className="gap-3 p-4">
      <div>
        <p className="text-sm font-medium">{field.label}</p>
        {description && <p className="text-muted-foreground mt-0.5 text-sm">{description}</p>}
      </div>
      <ColorField {...field} />
    </Card>
  );
}

function PxField({
  label,
  value,
  placeholder,
  limits,
  canEdit,
  onChange,
}: {
  label: string;
  value: number | undefined;
  placeholder: number;
  limits: { min: number; max: number };
  canEdit: boolean;
  onChange: (value: number | undefined) => void;
}) {
  const id = React.useId();
  return (
    <div className="space-y-2">
      <Label htmlFor={id}>{label}</Label>
      <div className="flex items-center gap-2">
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={limits.min}
          max={limits.max}
          value={value ?? ""}
          placeholder={String(placeholder)}
          disabled={!canEdit}
          onChange={(e) => {
            const raw = e.target.value;
            if (raw === "") return onChange(undefined);
            const n = Number(raw);
            if (Number.isFinite(n)) onChange(n);
          }}
          onBlur={() => {
            if (value === undefined) return;
            const clamped = Math.min(limits.max, Math.max(limits.min, value));
            if (clamped !== value) onChange(clamped);
          }}
        />
        <span className="text-muted-foreground rounded-md border px-2.5 py-2 text-xs">
          px
        </span>
      </div>
    </div>
  );
}

/**
 * Upload half + live preview half, the reference's two-pane card. Reads the
 * file as a data: URL after checking type, byte size and pixel dimensions;
 * the URL rides `assistants.style` into the Publication snapshot, hence the
 * caps in {@link WIDGET_STYLE_LIMITS}.
 */
function IconUploadCard({
  canEdit,
  icon,
  onChange,
  preview,
}: {
  canEdit: boolean;
  icon: string | null;
  onChange: (dataUrl: string | null) => void;
  preview: React.ReactNode;
}) {
  const inputRef = React.useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = React.useState(false);

  async function readFile(file: File) {
    const ok = /^image\/(svg\+xml|png|jpeg|x-icon|vnd\.microsoft\.icon)$/.test(
      file.type
    );
    if (!ok) {
      toast.error("Use an SVG, PNG, JPEG or ICO file");
      return;
    }
    if (file.size > WIDGET_STYLE_LIMITS.iconBytes) {
      toast.error("Icon too large, keep it under 64KB");
      return;
    }
    let dataUrl: string;
    try {
      dataUrl = await new Promise<string>((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(String(reader.result));
        reader.onerror = () => reject(reader.error);
        reader.readAsDataURL(file);
      });
    } catch {
      toast.error("Could not read that file");
      return;
    }
    // Dimension gate (skipped for SVG, which scales losslessly anyway).
    if (!file.type.includes("svg")) {
      const okSize = await new Promise<boolean>((resolve) => {
        const img = new Image();
        img.onload = () =>
          resolve(
            img.width <= WIDGET_STYLE_LIMITS.iconPx &&
              img.height <= WIDGET_STYLE_LIMITS.iconPx
          );
        img.onerror = () => resolve(false);
        img.src = dataUrl;
      });
      if (!okSize) {
        toast.error(
          `Icon must be at most ${WIDGET_STYLE_LIMITS.iconPx}×${WIDGET_STYLE_LIMITS.iconPx}px`
        );
        return;
      }
    }
    onChange(dataUrl);
  }

  return (
    <Card size="sm" className="mt-3 flex-row items-stretch gap-0 p-0">
      <div
        className={cn(
          "flex flex-1 flex-col items-center justify-center gap-2 rounded-l-xl p-6 text-center",
          dragging && "bg-muted/60"
        )}
        onDragOver={(e) => {
          e.preventDefault();
          if (canEdit) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setDragging(false);
          if (!canEdit) return;
          const file = e.dataTransfer.files?.[0];
          if (file) void readFile(file);
        }}
      >
        <input
          ref={inputRef}
          type="file"
          accept=".svg,.png,.jpg,.jpeg,.ico,image/svg+xml,image/png,image/jpeg,image/x-icon"
          className="hidden"
          onChange={(e) => {
            const file = e.target.files?.[0];
            if (file) void readFile(file);
            e.target.value = "";
          }}
        />
        <Button
          type="button"
          variant="outline"
          size="icon"
          aria-label="Upload icon"
          disabled={!canEdit}
          onClick={() => inputRef.current?.click()}
        >
          <UploadCloud className="size-4" />
        </Button>
        <p className="text-sm">
          <Button
            variant="secondary"
            size="sm"
            type="button"
            disabled={!canEdit}
            onClick={() => inputRef.current?.click()}
          >
            Click to upload
          </Button>{" "}
          or drag and drop
        </p>
        <p className="text-muted-foreground text-xs">
          SVG, PNG, JPEG or ICO (max. {WIDGET_STYLE_LIMITS.iconPx}×
          {WIDGET_STYLE_LIMITS.iconPx}px)
        </p>
        {icon ? (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={!canEdit}
            onClick={() => onChange(null)}
          >
            Remove custom icon
          </Button>
        ) : null}
      </div>
      <div className="flex w-48 flex-col items-center justify-center gap-3 border-l p-6">
        <p className="text-sm font-medium">Preview</p>
        {preview}
      </div>
    </Card>
  );
}

/** The launcher disc as the widget draws it: color, size, radius, icon. */
function LauncherPreview({
  color,
  size,
  radius,
  icon,
  children,
}: {
  color: string;
  size: number;
  radius: number;
  icon: string | null;
  children: React.ReactNode;
}) {
  return (
    <span
      className="flex items-center justify-center text-white shadow-[0_4px_16px_rgba(0,0,0,0.25)]"
      style={{
        backgroundColor: color,
        width: size,
        height: size,
        // Radius is px, capped at half the size (100 on a 56px disc = circle).
        borderRadius: Math.min(radius, size / 2),
      }}
    >
      {icon ? (
        // eslint-disable-next-line @next/next/no-img-element
        <img src={icon} alt="" className="size-1/2 object-contain" />
      ) : (
        children
      )}
    </span>
  );
}
