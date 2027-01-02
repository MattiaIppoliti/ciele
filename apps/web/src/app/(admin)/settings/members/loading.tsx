import { Skeleton } from "@agent-hub/ui";

/** Members' own loading state, at a settings tab's scale. */
export default function MembersLoading() {
  return (
    <div className="max-w-5xl pb-16" role="status" aria-busy="true">
      <span className="sr-only">Loading members…</span>
      <Skeleton className="h-8 w-32" />
      <Skeleton className="mt-1 h-5 w-56" />
      <div className="mt-6 rounded-xl border">
        {Array.from({ length: 5 }).map((_, i) => (
          <div
            key={i}
            className="flex items-center gap-3 border-b px-4 py-3 last:border-b-0"
          >
            <Skeleton className="size-9 shrink-0 rounded-full" />
            <Skeleton className="h-4 flex-1" />
            <Skeleton className="h-8 w-20 shrink-0" />
          </div>
        ))}
      </div>
    </div>
  );
}
