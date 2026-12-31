"use client";

import * as React from "react";
import { Pencil, RotateCcw } from "lucide-react";
import { Button, Input, Popover, PopoverContent, PopoverTrigger } from "@agent-hub/ui";
import { ColorPicker } from "@/components/ui/color-picker";

/**
 * One color control: `#` prefix + hex text + swatch,
 * an edit button opening the full picker, and a reset that clears the
 * override back to its fallback.
 */
export function ColorField({
  label,
  value,
  fallback,
  canEdit,
  onChange,
  onReset,
}: {
  label: string;
  /** The stored override; empty = fallback in effect. */
  value: string;
  fallback: string;
  canEdit: boolean;
  onChange: (hex: string) => void;
  onReset: () => void;
}) {
  const effective = value || fallback;
  // Controlled so the swatch inside the hex box can open the same picker the
  // pencil does (one Popover, two ways in).
  const [pickerOpen, setPickerOpen] = React.useState(false);
  const [hexDraft, setHexDraft] = React.useState(
    effective.replace(/^#/, "").toUpperCase()
  );
  const [lastEffective, setLastEffective] = React.useState(effective);
  const hexValid = /^[0-9a-fA-F]{6}$/.test(hexDraft.trim());
  if (effective !== lastEffective) {
    setLastEffective(effective);
    setHexDraft(effective.replace(/^#/, "").toUpperCase());
  }

  return (
    <div className="flex items-center gap-2">
      <div className="flex h-8 flex-1 items-center overflow-hidden rounded-md border">
        <span className="text-muted-foreground bg-muted/60 flex h-full items-center border-r px-2.5 text-sm">
          #
        </span>
        <Input
          aria-label={`${label} color`}
          value={hexDraft}
          disabled={!canEdit}
          autoComplete="off"
          spellCheck={false}
          aria-invalid={hexValid ? undefined : true}
          className="h-full min-w-0 flex-1 rounded-none border-0 bg-transparent font-mono text-xs uppercase shadow-none focus-visible:ring-0"
          onChange={(e) => {
            const raw = e.target.value;
            setHexDraft(raw.toUpperCase());
            if (/^[0-9a-fA-F]{6}$/.test(raw.trim())) {
              onChange(`#${raw.trim().toUpperCase()}`);
            }
          }}
          onBlur={() => setHexDraft(effective.replace(/^#/, "").toUpperCase())}
        />
        {/* A pointer shortcut to the pencil's picker. Out of the tab order
            and the accessibility tree, or keyboard and screen-reader users
            meet "Edit color" twice in a row. */}
        <button
          type="button"
          disabled={!canEdit}
          tabIndex={-1}
          aria-hidden
          onClick={() => setPickerOpen(true)}
          className="mx-2 shrink-0 self-center rounded-full disabled:cursor-not-allowed"
        >
          <span
            className="border-border/60 block size-4 rounded-full border transition-transform hover:scale-110"
            style={{ backgroundColor: effective }}
            aria-hidden
          />
        </button>
      </div>
      <Popover open={pickerOpen} onOpenChange={setPickerOpen}>
        <PopoverTrigger
          disabled={!canEdit}
          aria-label={`Edit ${label} color`}
          className="hover:bg-muted flex size-9 shrink-0 items-center justify-center rounded-md border disabled:cursor-not-allowed disabled:opacity-60"
        >
          <Pencil className="size-4" />
        </PopoverTrigger>
        <PopoverContent align="end" className="w-auto p-3">
          <ColorPicker value={effective} onChange={onChange} />
        </PopoverContent>
      </Popover>
      <Button
        type="button"
        variant="outline"
        size="icon"
        aria-label={`Reset ${label} color`}
        disabled={!canEdit || !value}
        onClick={onReset}
      >
        <RotateCcw className="size-4" />
      </Button>
    </div>
);
}
