"use client";

import { useEffect, useRef, useState } from "react";
import { Button } from "@agent-hub/ui";
import { Radio } from "@base-ui/react/radio";
import { RadioGroup } from "@base-ui/react/radio-group";
import { Star } from "lucide-react";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import { MAX_SATISFACTION_COMMENT } from "@/lib/widget-limits";

const SCORES = ["very bad", "bad", "okay", "good", "very good"];

/**
 * The end of chat rating, in the flow above the composer, never a dialog: the
 * Visitor can ignore it and keep writing. The star saves by itself, so one who
 * leaves right after still counts; the comment is a second, optional save.
 */
export function SatisfactionCard({
  takeFocus,
  onSave,
  onDone,
}: {
  /** The Visitor's own press on Close brought this up. */
  takeFocus: boolean;
  onSave: (score: number, comment?: string) => Promise<boolean>;
  onDone: () => void;
}) {
  const [score, setScore] = useState<number | null>(null);
  const [saved, setSaved] = useState(false);
  const [saving, setSaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const [comment, setComment] = useState("");
  const cardRef = useRef<HTMLElement>(null);
  // Two quick presses are two requests, and only the last one speaks.
  const latest = useRef(0);

  useEffect(() => {
    if (takeFocus) cardRef.current?.focus();
  }, [takeFocus]);

  async function save(next: number, text?: string) {
    const request = ++latest.current;
    setScore(next);
    setSaving(true);
    setFailed(false);
    const ok = await onSave(next, text).catch(() => false);
    if (request !== latest.current) return;
    setSaving(false);
    setFailed(!ok);
    if (!ok) return;
    setSaved(true);
    if (text) onDone();
  }

  return (
    <section
      ref={cardRef}
      tabIndex={-1}
      aria-label="Rate this chat"
      className="mb-3 space-y-3 rounded-2xl border bg-background p-4 outline-none"
    >
      <p role="status" className="text-sm font-medium">
        {saved ? "Thanks for your rating." : "How was this chat?"}
      </p>
      <RadioGroup
        value={score === null ? "" : String(score)}
        onValueChange={(value) => void save(Number(value))}
        aria-label="Rate this chat from 1 to 5"
        className="flex gap-1"
      >
        {SCORES.map((label, index) => {
          const value = index + 1;
          return (
            <Radio.Root
              key={value}
              value={String(value)}
              aria-label={`${value}, ${label}`}
              data-foley-toggle="switch"
              className="press-control text-muted-foreground hover:text-foreground focus-visible:ring-ring/50 flex size-10 items-center justify-center rounded-lg outline-none focus-visible:ring-[3px]"
            >
              <Star
                aria-hidden="true"
                className={cn("size-6", score !== null && value <= score && "text-foreground fill-current")}
              />
            </Radio.Root>
          );
        })}
      </RadioGroup>
      {saved && (
        <Textarea
          value={comment}
          onChange={(event) => setComment(event.target.value)}
          maxLength={MAX_SATISFACTION_COMMENT}
          rows={2}
          aria-label="Add a comment (optional)"
          placeholder="Add a comment (optional)"
          data-text-completion="off"
        />
      )}
      {failed && (
        <p role="alert" className="text-destructive text-sm">
          Could not save your rating. Try again.
        </p>
      )}
      <div className="flex justify-end gap-2">
        <Button type="button" variant="ghost" size="sm" onClick={onDone}>
          {saved ? "Done" : "Not now"}
        </Button>
        {failed && score !== null && !saved && (
          <Button type="button" variant="secondary" size="sm" disabled={saving} onClick={() => void save(score)}>
            Try again
          </Button>
        )}
        {saved && (
          <Button
            type="button"
            variant="primary"
            size="sm"
            disabled={saving || !comment.trim()}
            onClick={() => score !== null && void save(score, comment.trim())}
          >
            Send comment
          </Button>
        )}
      </div>
    </section>
  );
}
