import { notFound } from "next/navigation";
import { getFlowOp, listHttpFlowRunsOp } from "@ciele/ops";
import { FlowRunsTable } from "@/components/assistant/flow-runs-table";
import { SectionHeading } from "@/components/ui/section-heading";
import { requireAssistantPageAccess } from "@/lib/authz";
import { FLOW_RUNS_PAGE_SIZE, parseFlowRunsView } from "@/lib/flow-runs-view";
import { runPageOperation } from "@/lib/operations";
import { can } from "@/lib/rbac";

export default async function FlowRunsPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string; flowId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id, flowId } = await params;
  const { access } = await requireAssistantPageAccess(id);
  const view = parseFlowRunsView(await searchParams);
  const [flow, runs] = await Promise.all([
    runPageOperation(getFlowOp, { id: flowId }),
    runPageOperation(listHttpFlowRunsOp, {
      flowId,
      // One more than a page, which is how the last page is known without a count.
      limit: FLOW_RUNS_PAGE_SIZE + 1,
      offset: (view.page - 1) * FLOW_RUNS_PAGE_SIZE,
      ...(view.filter === "all" ? {} : { state: view.filter }),
    }),
  ]);
  if (flow.assistantId !== id) notFound();

  return (
    <div className="mx-auto max-w-5xl px-5 py-6 @xl:px-8 @xl:py-10">
      <SectionHeading
        title={`Runs of ${flow.name}`}
        description="Real runs of this flow from the last 30 days. Preview and tests are not included."
      />
      <FlowRunsTable
        runs={runs.slice(0, FLOW_RUNS_PAGE_SIZE)}
        hasMore={runs.length > FLOW_RUNS_PAGE_SIZE}
        view={view}
        flowHref={`/assistants/${id}/flows/${flowId}`}
        canOpenConversation={can(access, "inbox:view")}
      />
    </div>
  );
}
