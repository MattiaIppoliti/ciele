"use client";

import { useId } from "react";
import { DEFAULT_WAIT, WAIT_UNITS, waitSettingsIssue, waitStopsOnMessage, type WaitSettings, type WaitUnit } from "@agent-hub/core";
import { Input, Label } from "@agent-hub/ui";
import { LabelSelect, SettingToggle } from "@/components/assistant/flow-step-config";

const UNIT_LABELS: Record<WaitUnit, string> = { minutes: "Minutes", hours: "Hours", days: "Days" };

/** How long a Flow pauses, and whether a new message ends it. */
export function WaitConfig({ settings, onChange }: { settings: WaitSettings | undefined; onChange: (next: WaitSettings) => void }) {
  const id = useId();
  const wait = settings ?? DEFAULT_WAIT;
  const issue = waitSettingsIssue(settings);
  return (
    <div className="space-y-4">
      <div className="space-y-1.5">
        <Label htmlFor={`${id}-amount`}>Wait for</Label>
        <div className="flex items-center gap-2">
          <Input
            id={`${id}-amount`}
            type="number"
            inputMode="numeric"
            min={1}
            step={1}
            // An empty field reads as 0, which the message below explains.
            value={wait.amount || ""}
            onChange={(event) => onChange({ ...wait, amount: Math.trunc(Number(event.target.value)) || 0 })}
            aria-invalid={issue !== null}
            aria-describedby={`${id}-help`}
            className="bg-background w-24"
          />
          <Label htmlFor={`${id}-unit`} className="sr-only">
            Unit
          </Label>
          <LabelSelect
            id={`${id}-unit`}
            value={wait.unit}
            labels={UNIT_LABELS}
            options={WAIT_UNITS}
            onChange={(unit) => onChange({ ...wait, unit })}
          />
        </div>
        {issue && (
          <p role="alert" className="text-destructive text-xs">
            {issue}
          </p>
        )}
        <p id={`${id}-help`} className="text-muted-foreground text-xs">
          The flow goes on at the first check after this time. With the chat open, that takes a few seconds. If the Visitor has left, it can be up to one day later.
        </p>
      </div>
      <SettingToggle
        title="Stop if the Visitor writes again"
        description="The rest of the flow does not run after a new message."
        checked={waitStopsOnMessage(wait)}
        onCheckedChange={(stopIfVisitorWrites) => onChange({ ...wait, stopIfVisitorWrites })}
      />
    </div>
  );
}
