import { Skeleton } from "@agent-hub/ui";
import { cn } from "@/lib/utils";

/**
 * A Settings tab while it loads. Mirrors `SettingsPanel`: the same left
 * edge, the title over its one line, then either a form tab's open rows or a
 * list tab's toolbar and table.
 */
export function SettingsPanelSkeleton({ variant }: { variant: "form" | "list" }) {
  return (
    <div
      className={cn("pb-16", variant === "list" ? "max-w-5xl" : "max-w-3xl")}
      role="status"
      aria-busy="true"
    >
      {/* A skeleton is silent to a screen reader; this is what it hears. */}
      <span className="sr-only">Loading settings…</span>
      <Skeleton className="h-8 w-40" />
      <Skeleton className="mt-1 h-5 w-80 max-w-full" />
      {variant === "form" ? (
        <div className="mt-6 space-y-10">
          {Array.from({ length: 2 }).map((_, i) => (
            <div key={i}>
              <Skeleton className="h-5 w-28" />
              <div className="divide-alpha-medium border-alpha-medium mt-2 divide-y border-t">
                {Array.from({ length: 3 }).map((_, row) => (
                  <div key={row} className="flex items-center justify-between gap-6 py-4 last:pb-0">
                    <Skeleton className="h-5 w-48 max-w-full" />
                    <Skeleton className="h-8 w-32 shrink-0" />
                  </div>
                ))}
              </div>
            </div>
          ))}
        </div>
      ) : (
        <div className="mt-6 space-y-4">
          <div className="flex items-center gap-2">
            <Skeleton className="h-8 w-64" />
            <Skeleton className="ml-auto h-8 w-32" />
          </div>
          <div className="overflow-hidden rounded-xl border">
            {Array.from({ length: 5 }).map((_, i) => (
              <div key={i} className="flex items-center gap-3 border-t px-4 py-3 first:border-t-0">
                <Skeleton className="h-4 flex-1" />
                <Skeleton className="h-4 w-24 shrink-0" />
              </div>
            ))}
          </div>
        </div>
      )}
    </div>
  );
}
