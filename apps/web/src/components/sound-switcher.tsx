"use client";

import { Volume2 } from "lucide-react";
import { useFeedback } from "@agent-hub/ui/feedback";
import { DropdownMenuCheckboxItem } from "@/components/ui/dropdown-menu";
import { NavIcon } from "@/components/ui/nav-icon";
import { VolumeIcon } from "@/components/ui/icons/volume";

/** The round control both forms draw; only the standalone one is a button. */
const TOGGLE = "text-foreground flex size-9 shrink-0 items-center justify-center rounded-full border";

/**
 * The one control interface sounds have (#817): on or off, per device, beside
 * the theme in the account menu. Haptics are not on this switch; they follow
 * the OS reduced-motion setting, which people already set for exactly this.
 *
 * Unmuting sounds the switch's own `on` cue, which doubles as the preview.
 *
 * `menuItem` is the form for inside a menu: the whole row is one
 * `menuitemcheckbox`, in the menu's arrow-key order, and the round glyph is a
 * drawing of its state. A button inside a menu is not a valid child of it and
 * the keyboard cannot reach it.
 */
export function SoundSwitcher({ menuItem = false }: { menuItem?: boolean }) {
  const { muted, setMuted } = useFeedback();
  if (menuItem) {
    return (
      <DropdownMenuCheckboxItem
        data-pxi
        checked={!muted}
        onCheckedChange={(checked) => setMuted(!checked)}
        aria-label="Interface sounds"
        label="Sounds"
        title={muted ? "Enable interface sounds" : "Mute interface sounds"}
        data-foley-toggle="switch"
        className="press-control justify-between"
      >
        <span className="flex items-center gap-3">
          <NavIcon icon={Volume2} size={18} />
          Sounds
        </span>
        <span aria-hidden="true" className={TOGGLE}>
          <VolumeIcon muted={muted} />
        </span>
      </DropdownMenuCheckboxItem>
    );
  }
  return (
    // Matches the menu's items, as the theme row beside it does.
    <div data-pxi className="flex items-center justify-between gap-3 px-3 py-2.5">
      <span className="flex items-center gap-3 text-base">
        <NavIcon icon={Volume2} size={18} />
        Sounds
      </span>
      <button
        type="button"
        aria-pressed={!muted}
        aria-label="Interface sounds"
        title={muted ? "Enable interface sounds" : "Mute interface sounds"}
        onClick={() => setMuted(!muted)}
        data-foley-toggle="switch"
        className={`press ${TOGGLE} hover:bg-muted focus-visible:outline-ring transition-colors focus-visible:outline-2 focus-visible:outline-offset-2`}
      >
        <VolumeIcon muted={muted} />
      </button>
    </div>
  );
}
