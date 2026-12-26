"use client";
import type { FaqImportDuplicate } from "@agent-hub/core";
import { useId } from "react";
import { RollInText, RollRow } from "@/components/motion/roll-in-text";
export function FaqImportWarnings({ duplicates }: { duplicates: FaqImportDuplicate[] }) {
  if (!duplicates.length) return null;
  return <div className="space-y-2 rounded-lg border p-3"><p className="font-medium">Likely duplicates</p>{duplicates.map((item,index) => <RollRow key={item.row} index={index}><p className="text-sm"><RollInText text={`Row ${item.row}: ${item.question}${item.rows.length ? ` · also rows ${item.rows.join(", ")}` : ""}${item.existing.length ? ` · existing: ${item.existing.map(match => match.question).join("; ")}` : ""}`} /></p></RollRow>)}</div>;
}

/**
 * The rows an import left out, each with its reason ("row 4: expected 2
 * columns"). The toast only ever carried their count, so a Member with a long
 * CSV knew some questions were missing and not which ones.
 */
export function FaqImportSkipped({ skipped }: { skipped: string[] }) {
  const headingId = useId();
  if (!skipped.length) return null;
  return (
    <div role="status" className="space-y-2 rounded-lg border p-3">
      <p id={headingId} className="font-medium">
        {skipped.length === 1 ? "1 row was skipped" : `${skipped.length} rows were skipped`}
      </p>
      {/* Focusable: past a handful of rows the list scrolls inside its box,
          and a box nothing can focus cannot be scrolled from the keyboard. */}
      <ul
        tabIndex={0}
        aria-labelledby={headingId}
        className="text-muted-foreground max-h-40 list-disc space-y-0.5 overflow-y-auto pl-5 text-sm [overflow-wrap:anywhere]"
      >
        {skipped.map((reason) => (
          <li key={reason}>{reason}</li>
        ))}
      </ul>
    </div>
  );
}
