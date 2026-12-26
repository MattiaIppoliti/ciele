"use client";

import { useId, useState, useTransition } from "react";
import { MAX_RESPONSE_TARGET_MINUTES, type HelpDesk } from "@agent-hub/core";
import { Button, Input, Label } from "@agent-hub/ui";
import { updateHelpDeskAction } from "@/app/actions";
import { RollInText } from "@/components/motion/roll-in-text";
import { isRedirectError } from "@/components/ui/confirm-delete-modal";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { actionErrorMessage } from "@/lib/action-error";
import { toast } from "@/lib/toast";

type Unit = "minutes" | "hours";
interface Duration {
  amount: string;
  unit: Unit;
}

function toDuration(minutes: number | null | undefined): Duration {
  if (!minutes) return { amount: "", unit: "minutes" };
  return minutes % 60 === 0 ? { amount: String(minutes / 60), unit: "hours" } : { amount: String(minutes), unit: "minutes" };
}

/** Null is off, undefined is a time out of range. */
function toMinutes({ amount, unit }: Duration): number | null | undefined {
  if (!amount.trim()) return null;
  const minutes = Math.round(Number(amount) * (unit === "hours" ? 60 : 1));
  return minutes >= 1 && minutes <= MAX_RESPONSE_TARGET_MINUTES ? minutes : undefined;
}

function DurationField({
  label,
  hint,
  value,
  onChange,
  disabled,
}: {
  label: string;
  hint: string;
  value: Duration;
  onChange: (value: Duration) => void;
  disabled: boolean;
}) {
  const id = useId();
  const invalid = toMinutes(value) === undefined;
  return (
    <div>
      <Label htmlFor={id}>{label}</Label>
      <p id={`${id}-hint`} className="text-muted-foreground mt-1 text-sm">
        {hint}
      </p>
      <div className="mt-2 flex items-center gap-2">
        <Input
          id={id}
          type="number"
          inputMode="numeric"
          min={1}
          placeholder="Off"
          value={value.amount}
          disabled={disabled}
          aria-invalid={invalid}
          aria-describedby={invalid ? `${id}-hint ${id}-error` : `${id}-hint`}
          className="h-10 w-28"
          onChange={(event) => onChange({ ...value, amount: event.target.value })}
        />
        <Select value={value.unit} disabled={disabled} onValueChange={(unit) => onChange({ ...value, unit: unit as Unit })}>
          <SelectTrigger aria-label={`${label}, unit`} className="w-32">
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="minutes">minutes</SelectItem>
            <SelectItem value="hours">hours</SelectItem>
          </SelectContent>
        </Select>
      </div>
      {invalid && (
        <p id={`${id}-error`} role="alert" className="text-destructive mt-2 text-sm">
          Enter a time between 1 minute and 168 hours.
        </p>
      )}
    </div>
  );
}

/**
 * How fast this desk's team should write to, and finish with, a Visitor who
 * asked for a person in the chat. Saves on its own, so the desk's other fields
 * never send these.
 */
export function ResponseTargets({
  desk,
  schedules,
  waitMinutes,
  canEdit,
}: {
  desk: HelpDesk;
  schedules: Array<{ id: string; name: string }>;
  /** The shortest wait of the desk's enabled Live operator channels. */
  waitMinutes: number | null;
  canEdit: boolean;
}) {
  const [firstReply, setFirstReply] = useState(() => toDuration(desk.firstReplyTargetMinutes));
  const [solve, setSolve] = useState(() => toDuration(desk.solveTargetMinutes));
  const [scheduleId, setScheduleId] = useState(desk.targetBusinessHoursId ?? "");
  const [isPending, startTransition] = useTransition();
  const countId = useId();

  const firstReplyMinutes = toMinutes(firstReply);
  const solveMinutes = toMinutes(solve);
  const valid = firstReplyMinutes !== undefined && solveMinutes !== undefined;
  const dirty =
    firstReplyMinutes !== (desk.firstReplyTargetMinutes ?? null) ||
    solveMinutes !== (desk.solveTargetMinutes ?? null) ||
    scheduleId !== (desk.targetBusinessHoursId ?? "");
  // A Role that may not read schedules still sees that one is set.
  const options =
    scheduleId && !schedules.some((schedule) => schedule.id === scheduleId)
      ? [...schedules, { id: scheduleId, name: "Business hours schedule" }]
      : schedules;
  const disabled = !canEdit || isPending;

  function save() {
    if (!valid) return;
    startTransition(async () => {
      try {
        await updateHelpDeskAction(desk.id, {
          firstReplyTargetMinutes: firstReplyMinutes,
          solveTargetMinutes: solveMinutes,
          targetBusinessHoursId: scheduleId || null,
        });
      } catch (error) {
        if (isRedirectError(error)) throw error;
        toast.error(actionErrorMessage(error, "Could not save the response targets"));
        return;
      }
      toast.success("Response targets saved");
    });
  }

  return (
    <section className="space-y-5 rounded-xl border bg-card px-4 py-3.5">
      <p className="text-muted-foreground text-sm">
        Set how fast your team should answer Visitors who ask for a person in the chat. Email, phone, ticket and API
        requests are not measured, because the replies happen outside Ciele.
      </p>
      <div>
        <DurationField
          label="First reply within"
          hint="From when a Visitor starts to wait until a person writes the first message."
          value={firstReply}
          onChange={setFirstReply}
          disabled={disabled}
        />
        {waitMinutes !== null && firstReplyMinutes && firstReplyMinutes > waitMinutes ? (
          <p role="status" className="text-muted-foreground mt-2 text-sm">
            Visitors stop waiting after {waitMinutes} {waitMinutes === 1 ? "minute" : "minutes"} and the assistant
            answers again. A shorter target helps your team reply before that.
          </p>
        ) : null}
      </div>
      <DurationField
        label="Solve within"
        hint="From the same moment until the conversation is closed."
        value={solve}
        onChange={setSolve}
        disabled={disabled}
      />
      <div>
        <Label id={countId}>Count time</Label>
        <Select value={scheduleId} disabled={disabled} onValueChange={(id) => setScheduleId(id as string)}>
          <SelectTrigger aria-labelledby={countId} className="mt-2 w-full sm:w-72">
            <SelectValue>
              {(id: string) => options.find((option) => option.id === id)?.name ?? "All the time"}
            </SelectValue>
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="">All the time</SelectItem>
            {options.map((option) => (
              <SelectItem key={option.id} value={option.id}>
                {option.name}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {scheduleId && (
          <p className="text-muted-foreground mt-2 text-sm">Closed hours and holidays do not count.</p>
        )}
      </div>
      {canEdit && (
        <div className="flex flex-wrap items-center justify-end gap-3">
          <p className="text-muted-foreground text-sm">Changes apply to new requests.</p>
          <Button variant="primary" size="sm" disabled={!dirty || !valid || isPending} onClick={save}>
            <RollInText text={isPending ? "Saving…" : "Save targets"} />
          </Button>
        </div>
      )}
    </section>
  );
}
