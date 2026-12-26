import { Skeleton } from "@agent-hub/ui";

/** The heading, the grid of templates, then the first fields under it. */
export default function Loading() {
  return (
    <div role="status" aria-busy="true" className="mx-auto w-full max-w-3xl px-5 py-6 sm:px-8 sm:py-10">
      <span className="sr-only">Loading new teammate…</span>
      <Skeleton className="h-8 w-56" />
      <div className="space-y-8 pt-10 pl-9">
        <div className="space-y-4">
          <Skeleton className="h-5 w-44" />
          <div className="grid gap-2 sm:grid-cols-2">
            {Array.from({ length: 8 }).map((_, i) => (
              <Skeleton key={i} className="h-24 rounded-lg" />
            ))}
          </div>
        </div>
        <div className="space-y-4">
          <Skeleton className="h-5 w-24" />
          <Skeleton className="size-12 rounded-full" />
          <div className="grid gap-4 sm:grid-cols-2">
            <Skeleton className="h-10" />
            <Skeleton className="h-10" />
          </div>
        </div>
      </div>
    </div>
  );
}
