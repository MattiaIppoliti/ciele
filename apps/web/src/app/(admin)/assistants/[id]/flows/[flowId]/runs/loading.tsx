import { Skeleton } from "@agent-hub/ui";

export default function FlowRunsLoading() {
  return (
    <div className="mx-auto max-w-5xl px-5 py-6 @xl:px-8 @xl:py-10" aria-busy="true">
      <Skeleton className="h-8 w-64" />
      <Skeleton className="mt-3 h-4 w-96 max-w-full" />
      <Skeleton className="mt-8 h-9 w-56" />
      <Skeleton className="mt-4 h-80 w-full" />
    </div>
  );
}
