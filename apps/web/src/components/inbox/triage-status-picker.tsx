"use client";

import type { ReactElement } from "react";
import { Check } from "lucide-react";
import type { ConversationStatus } from "@agent-hub/core";
import { Popover, PopoverClose, PopoverContent, PopoverTrigger } from "@agent-hub/ui";
import { cn } from "@/lib/utils";

const CHOICES: { value: ConversationStatus | null; label: string; hint: string }[] = [
  { value: null, label: "No status", hint: "The assistant handles it." },
  { value: "open", label: "Open", hint: "A person has something to do." },
  { value: "closed", label: "Closed", hint: "The work is done." },
];

/** The two stored statuses and none. `value` is undefined over a mixed selection. */
export function ConversationStatusPicker({
  value,
  onChange,
  trigger,
  disabled,
}: {
  value?: ConversationStatus | null;
  onChange: (status: ConversationStatus | null) => void;
  trigger: ReactElement;
  disabled?: boolean;
}) {
  return (
    <Popover>
      <PopoverTrigger render={trigger} disabled={disabled} />
      <PopoverContent align="start" className="w-60 p-1">
        {CHOICES.map((choice) => (
          <PopoverClose
            key={choice.label}
            render={<button type="button" />}
            className="hover:bg-alpha-light focus-visible:bg-alpha-light flex w-full items-center gap-2 rounded-md px-2 py-1.5 text-left text-sm outline-none"
            onClick={() => onChange(choice.value)}
            aria-pressed={value === choice.value}
          >
            <span className="min-w-0">
              <span className="block">{choice.label}</span>
              <span className="text-muted-foreground block text-xs">{choice.hint}</span>
            </span>
            <Check aria-hidden className={cn("ml-auto size-4", value === choice.value ? "opacity-100" : "opacity-0")} />
          </PopoverClose>
        ))}
      </PopoverContent>
    </Popover>
  );
}
