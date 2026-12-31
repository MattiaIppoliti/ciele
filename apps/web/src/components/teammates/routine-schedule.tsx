"use client";

import { useId } from "react";
import { ROUTINE_CADENCES, type RoutineCadence } from "@agent-hub/core";
import { Input, Label } from "@agent-hub/ui";
import { onRadioKeyDown } from "@/lib/radio-keys";
import { CADENCE_LABELS } from "@/lib/teammates/routine-copy";

interface Schedule {
  cadence: RoutineCadence;
  hour: number;
}

/** How often a Routine runs, and at which hour. */
export function RoutineSchedule({
  cadence,
  hour,
  onChange,
}: Schedule & { onChange: (next: Schedule) => void }) {
  const hourId = useId();
  return (
    <div className="flex flex-wrap items-end gap-2">
      <div role="radiogroup" aria-label="How often" className="flex flex-wrap gap-2">
        {ROUTINE_CADENCES.map((option) => (
          <button
            key={option}
            type="button"
            role="radio"
            onClick={() => onChange({ cadence: option, hour })}
            aria-checked={cadence === option}
            tabIndex={cadence === option ? 0 : -1}
            onKeyDown={onRadioKeyDown}
            data-foley-toggle="switch"
            className={`press rounded-lg border px-3 py-1.5 text-sm font-medium transition-colors ${
              cadence === option
                ? "border-primary ring-primary/30 ring-1"
                : "hover:bg-muted/50"
            }`}
          >
            {CADENCE_LABELS[option]}
          </button>
        ))}
      </div>
      <div className="space-y-1">
        <Label htmlFor={hourId} className="text-xs">
          Hour (UTC)
        </Label>
        <Input
          id={hourId}
          type="number"
          min={0}
          max={23}
          value={hour}
          className="w-24"
          onChange={(event) =>
            onChange({
              cadence,
              hour: Math.min(23, Math.max(0, Math.trunc(Number(event.target.value)) || 0)),
            })
          }
        />
      </div>
    </div>
  );
}
