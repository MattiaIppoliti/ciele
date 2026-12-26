"use client";

import { useState, useTransition } from "react";
import {
  Button,
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogSection,
  DialogTitle,
} from "@agent-hub/ui";
import { recordMeetingDecisionsAction } from "@/app/work-actions";
import { Checkbox } from "@/components/ui/checkbox";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";
import { decisionsLabel } from "@/lib/work/meetings";

/** Picks which decisions of a Meeting join the Project's document. Mount it to open it. */
export function RecordDecisionsDialog({
  meetingId,
  decisions,
  recorded,
  onClose,
}: {
  meetingId: string;
  decisions: string[];
  /** The ones that are in the document already. */
  recorded: string[];
  onClose: () => void;
}) {
  const [pending, startTransition] = useTransition();
  const [error, setError] = useState<string | null>(null);
  const [picked, setPicked] = useState(() => new Set(decisions.filter((decision) => !recorded.includes(decision))));

  const add = () =>
    startTransition(async () => {
      setError(null);
      const result = await attempt(() => recordMeetingDecisionsAction(meetingId, decisions.filter((decision) => picked.has(decision))));
      if (!result.ok) return setError(result.error);
      toast.success(result.value ? `${decisionsLabel(result.value)} added` : "These decisions were there already");
      onClose();
    });

  return (
    <Dialog open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="sm:max-w-xl">
        <DialogHeader>
          <DialogTitle>Add to project decisions</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <DialogSection>
            <p className="text-muted-foreground text-sm">Teammates attached to this project read its decisions.</p>
            <ul className="divide-alpha-medium border-alpha-medium divide-y rounded-xl border">
              {decisions.map((decision, index) => (
                <li key={index}>
                  <label className="flex items-start gap-3 px-3 py-2.5 text-sm">
                    <Checkbox
                      className="mt-0.5"
                      checked={picked.has(decision)}
                      disabled={pending}
                      onCheckedChange={(on) =>
                        setPicked((current) => {
                          const next = new Set(current);
                          if (on === true) next.add(decision);
                          else next.delete(decision);
                          return next;
                        })
                      }
                    />
                    <span className="min-w-0 break-words">
                      {decision}
                      {recorded.includes(decision) && <span className="text-muted-foreground block text-xs">Already there</span>}
                    </span>
                  </label>
                </li>
              ))}
            </ul>
            {error && (
              <p role="alert" className="text-destructive text-sm">
                {error}
              </p>
            )}
          </DialogSection>
        </DialogBody>
        <DialogFooter>
          <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
            Cancel
          </Button>
          <Button type="button" loading={pending} disabled={!picked.size} onClick={add}>
            Add to project decisions
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
