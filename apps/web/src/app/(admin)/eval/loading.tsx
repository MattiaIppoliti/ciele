import { Skeleton } from "@agent-hub/ui";

export default function EvalLoading() {
  return (
    <div className="space-y-6 px-4 py-5 sm:px-6" role="status" aria-busy="true">
      <span className="sr-only">Loading…</span>
      {/* Runs / Datasets / Models */}
      <Skeleton className="h-8 w-56 rounded-lg" />
      {/* "New experiment" card, then the run list. */}
      <Skeleton className="h-72 w-full rounded-xl" />
      <Skeleton className="h-96 w-full rounded-xl" />
    </div>
  );
}
