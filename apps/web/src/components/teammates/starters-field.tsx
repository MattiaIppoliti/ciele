"use client";

import { useRef } from "react";
import { TEAMMATE_STARTER_CAP, TEAMMATE_STARTER_MAX_CHARS } from "@agent-hub/core";
import { Button, Input } from "@agent-hub/ui";
import { Plus, Trash2 } from "lucide-react";

/**
 * The lines under a Teammate's empty chat. Rows are kept as typed, blank ones
 * included; what is saved is `filledStarters` of them.
 */
export function StartersField({
  value,
  onChange,
}: {
  value: readonly string[];
  onChange: (next: string[]) => void;
}) {
  const rows = useRef<HTMLDivElement>(null);
  const add = () => {
    onChange([...value, ""]);
    // After the new row is drawn: it is what the person wants to type in.
    requestAnimationFrame(() => {
      const inputs = rows.current?.querySelectorAll("input");
      inputs?.[inputs.length - 1]?.focus();
    });
  };
  return (
    <div className="space-y-3">
      <p className="text-muted-foreground text-sm">
        Short lines under an empty chat. Selecting one fills the message box.
      </p>
      <div ref={rows} className="space-y-2 empty:hidden">
        {value.map((starter, index) => (
          <div key={index} className="flex items-center gap-2">
            <Input
              value={starter}
              aria-label={`Starter ${index + 1}`}
              placeholder="What needs my attention today?"
              maxLength={TEAMMATE_STARTER_MAX_CHARS}
              onChange={(event) =>
                onChange(value.map((row, i) => (i === index ? event.target.value : row)))
              }
            />
            <Button
              variant="ghost"
              size="icon-sm"
              aria-label={`Remove starter ${index + 1}`}
              onClick={() => onChange(value.filter((_, i) => i !== index))}
            >
              <Trash2 className="size-4" />
            </Button>
          </div>
        ))}
      </div>
      {value.length < TEAMMATE_STARTER_CAP ? (
        <Button variant="outline" size="sm" onClick={add}>
          <Plus className="size-4" /> Add starter
        </Button>
      ) : (
        <p className="text-muted-foreground text-sm">
          {TEAMMATE_STARTER_CAP} starters is the limit.
        </p>
      )}
    </div>
  );
}
