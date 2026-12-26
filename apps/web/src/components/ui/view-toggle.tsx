"use client";

import type { LucideIcon } from "lucide-react";
import { Button } from "@agent-hub/ui";
import { AnimatedIcon } from "@/components/ui/animated-icon";

/** Switches one list between its layouts (grid, list, board). Icon only. */
export function ViewToggle<T extends string>({
  value,
  options,
  onChange,
  label = "Layout",
}: {
  value: T;
  options: readonly { value: T; label: string; icon: LucideIcon }[];
  onChange: (value: T) => void;
  label?: string;
}) {
  return (
    <div role="group" aria-label={label} className="flex shrink-0 items-center gap-0.5">
      {options.map((option) => (
        <Button
          key={option.value}
          size="icon-sm"
          variant={option.value === value ? "secondary" : "ghost"}
          aria-label={option.label}
          title={option.label}
          aria-pressed={option.value === value}
          onClick={() => onChange(option.value)}
        >
          <AnimatedIcon icon={option.icon} size={16} />
        </Button>
      ))}
    </div>
  );
}
