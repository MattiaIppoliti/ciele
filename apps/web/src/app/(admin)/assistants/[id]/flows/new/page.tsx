import { FlowBuilderPage } from "../flow-builder-page";

/** A Flow test runs inside a server action of this page and may take a minute. */
export const maxDuration = 90;

export default async function NewFlowPage({
  params,
  searchParams,
}: {
  params: Promise<{ id: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { id } = await params;
  const { template, from } = await searchParams;
  return (
    <FlowBuilderPage
      assistantId={id}
      flowId={null}
      source={
        typeof template === "string"
          ? { template }
          : typeof from === "string"
            ? { from }
            : undefined
      }
    />
  );
}
