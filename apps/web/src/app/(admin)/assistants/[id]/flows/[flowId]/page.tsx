import { FlowBuilderPage } from "../flow-builder-page";

/** A Flow test runs inside a server action of this page and may take a minute. */
export const maxDuration = 90;

export default async function EditFlowPage({
  params,
}: {
  params: Promise<{ id: string; flowId: string }>;
}) {
  const { id, flowId } = await params;
  return <FlowBuilderPage assistantId={id} flowId={flowId} />;
}
