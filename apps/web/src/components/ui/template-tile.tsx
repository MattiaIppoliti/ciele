"use client";

import type { ReactNode } from "react";
import type { LucideIcon } from "lucide-react";
import { IntentLink } from "@/components/ui/intent-link";
import { cn } from "@/lib/utils";

/** A group of starting points: one column on a phone, two from there. */
export function TemplateGrid({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  return (
    <div role="group" aria-label={label} className={cn("grid gap-2 sm:grid-cols-2", className)}>
      {children}
    </div>
  );
}

type TemplateTileProps = {
  name: string;
  summary?: string;
  icon?: LucideIcon;
  /** What the starting point brings: badges, chips. */
  meta?: ReactNode;
  className?: string;
} & (
  | { href: string; onSelect?: never; selected?: never; disabledReason?: never }
  | {
      href?: never;
      onSelect: () => void;
      /** Absent when choosing leaves nothing selected behind. */
      selected?: boolean;
      /** Why it cannot be chosen now. Shown, and read with the name. */
      disabledReason?: string | null;
    }
);

/**
 * One starting point. With `href` it is a link, so it opens in a new tab like
 * any other. Without, a button that fills the form around it.
 */
export function TemplateTile({ name, summary, icon: Icon, meta, className, ...rest }: TemplateTileProps) {
  const body = (
    <>
      <span className="flex items-start gap-2">
        {Icon && <Icon aria-hidden className="text-muted-foreground mt-0.5 size-4 shrink-0" />}
        <span className="min-w-0 text-sm font-semibold break-words">{name}</span>
      </span>
      {summary && <span className="text-muted-foreground mt-1 block text-sm">{summary}</span>}
      {meta}
    </>
  );
  const look =
    "focus-visible:ring-ring/50 flex w-full flex-col items-stretch justify-start rounded-lg border bg-card p-3 text-left outline-none transition-colors focus-visible:ring-3";

  if (rest.href !== undefined) {
    return (
      <IntentLink href={rest.href} prefetch={false} className={cn("press hover:bg-muted/50", look, className)}>
        {body}
      </IntentLink>
    );
  }
  const { onSelect, selected, disabledReason } = rest;
  // Not `disabled`: a keyboard still has to reach the tile to hear the reason.
  return (
    <button
      type="button"
      aria-pressed={selected}
      aria-disabled={disabledReason ? true : undefined}
      onClick={disabledReason ? undefined : onSelect}
      className={cn(
        look,
        disabledReason ? "cursor-not-allowed" : "press hover:bg-muted/50",
        selected && "border-primary ring-primary/30 ring-1",
        className
      )}
    >
      <span className={cn("block", disabledReason && "opacity-60")}>{body}</span>
      {disabledReason && <span className="mt-2 block text-sm">{disabledReason}</span>}
    </button>
  );
}
