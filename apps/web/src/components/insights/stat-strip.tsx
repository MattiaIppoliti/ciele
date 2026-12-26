import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

/**
 * One bordered panel of figures, split by hairlines instead of one card per
 * figure. The hairlines are the panel's own ground showing through a 1px gap,
 * so they stay right at every column count. The cells must fill every row:
 * an empty slot would show as a grey block.
 */
export function StatStrip({ className, children, ...props }: { className?: string; children: ReactNode; "aria-busy"?: boolean }) {
  return (
    <div {...props} className={cn("bg-border grid gap-px overflow-hidden rounded-xl border", className)}>
      {children}
    </div>
  );
}

/** One figure: its name, the value, then what the value means. */
export function StatCell({
  label,
  hint,
  action,
  className,
  children,
}: {
  label: ReactNode;
  hint?: ReactNode;
  action?: ReactNode;
  className?: string;
  children: ReactNode;
}) {
  return (
    <section className={cn("bg-content flex min-w-0 flex-col gap-2 p-4", className)}>
      <h2 className="text-muted-foreground text-sm font-medium">{label}</h2>
      {children}
      {(hint || action) && (
        <div className="mt-auto flex flex-wrap items-center justify-between gap-2">
          {hint && <p className="text-muted-foreground min-w-0 text-xs">{hint}</p>}
          {action}
        </div>
      )}
    </section>
  );
}
