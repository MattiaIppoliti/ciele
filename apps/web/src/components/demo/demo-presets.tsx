"use client";

import type { CSSProperties } from "react";

import { Button as CieleButton } from "@agent-hub/ui";
import { DEMO_PRESETS, type DemoPersona } from "@/lib/demo/presets";
import { cn } from "@/lib/utils";

const PILL = { "--radius": "9999px" } as CSSProperties;

/**
 * The public demo's preset messages, under a composer. One click sends one;
 * each has a scripted answer (`lib/demo/scripts.ts`).
 */
export function DemoPresets({
  persona,
  onSend,
  disabled = false,
  className,
}: {
  persona: DemoPersona;
  onSend: (message: string) => void;
  disabled?: boolean;
  className?: string;
}) {
  return (
    <div role="group" aria-label="Suggestions" className={cn("flex flex-wrap justify-center gap-2", className)}>
      {DEMO_PRESETS[persona].map((preset) => (
        <CieleButton
          key={preset}
          type="button"
          variant="secondary"
          size="sm"
          style={PILL}
          disabled={disabled}
          onClick={() => onSend(preset)}
        >
          {preset}
        </CieleButton>
      ))}
    </div>
  );
}
