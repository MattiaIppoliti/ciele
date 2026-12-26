"use client";

import type { KeyboardEvent, ReactNode } from "react";
import { Check } from "lucide-react";
import { cn } from "@/lib/utils";

export interface Choice<Value extends string> {
  value: Value;
  label: string;
  /** A second line, and part of the option's accessible name. */
  detail?: string;
  /** The drawing of what the choice looks like. */
  visual: ReactNode;
}

/** Arrow keys, Home and End select, as in a native radio set. */
function moveSelection<Value extends string>(
  event: KeyboardEvent<HTMLDivElement>,
  values: Value[],
  value: Value,
  onChange: (value: Value) => void
) {
  const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[event.key];
  let next: number;
  if (event.key === "Home") next = 0;
  else if (event.key === "End") next = values.length - 1;
  else if (step) next = (values.indexOf(value) + step + values.length) % values.length;
  else return;
  event.preventDefault();
  event.currentTarget.querySelectorAll<HTMLElement>("[role=radio]")[next]?.focus();
  onChange(values[next]!);
}

/**
 * One appearance choice drawn as pictures: `cards` for a thumbnail with its
 * name under it, `swatches` for round samples. Applies at once.
 */
export function ChoiceGroup<Value extends string>({
  label,
  options,
  value,
  onChange,
  variant = "cards",
  className,
}: {
  label: string;
  options: readonly Choice<Value>[];
  value: Value;
  onChange: (value: Value) => void;
  variant?: "cards" | "swatches";
  className?: string;
}) {
  return (
    <div
      role="radiogroup"
      aria-label={label}
      onKeyDown={(event) => moveSelection(event, options.map((option) => option.value), value, onChange)}
      className={cn(variant === "cards" ? "grid gap-3" : "flex flex-wrap gap-x-2 gap-y-3", className)}
    >
      {options.map((option) => {
        const selected = option.value === value;
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={selected}
            aria-label={option.detail ? `${option.label}, ${option.detail}` : option.label}
            tabIndex={selected ? 0 : -1}
            data-foley-toggle="switch"
            onClick={() => onChange(option.value)}
            className={cn(
              "press group/choice focus-visible:ring-ring rounded-xl text-sm outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-offset-background",
              variant === "cards" ? "text-left" : "flex w-16 flex-col items-center gap-1.5"
            )}
          >
            <span
              className={cn(
                "relative flex overflow-hidden transition-[border-color,box-shadow]",
                variant === "cards" ? "w-full items-center justify-center rounded-xl border" : "rounded-full border-2 p-0.5",
                selected
                  ? "border-primary ring-primary ring-1"
                  : variant === "cards"
                    ? "border-border group-hover/choice:border-muted-foreground/50"
                    : "border-transparent group-hover/choice:border-border",
                variant === "swatches" && "ring-0"
              )}
            >
              {option.visual}
            </span>
            <span
              className={cn(
                "flex items-center gap-1.5",
                variant === "cards" ? "mt-2 px-0.5 font-medium" : "text-xs",
                !selected && "text-muted-foreground"
              )}
            >
              {option.label}
              {selected && variant === "cards" && <Check aria-hidden className="size-3.5" />}
            </span>
            {option.detail && <span className="text-muted-foreground block px-0.5 text-xs">{option.detail}</span>}
          </button>
        );
      })}
    </div>
  );
}
