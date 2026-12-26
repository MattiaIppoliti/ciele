import { redactFlowsSecrets } from "@agent-hub/core";
import { notFound } from "next/navigation";
import { FlowsList } from "@/components/assistant/flows-list";
import { SectionHeading } from "@/components/ui/section-heading";
import { requireAssistantPageAccess } from "@/lib/authz";
import { can } from "@/lib/rbac";
import { getAssistantCached } from "../get-assistant";

export default async function FlowsPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  // The Member's Capabilities on this Assistant, which a Role there can
  // raise or lower: the list shows only the controls the server would accept.
  const { db, access } = await requireAssistantPageAccess(id);
  const assistant = await getAssistantCached(id);
  if (!assistant) notFound();
  const [flows, trust] = await Promise.all([
    db.listFlows(id).then(redactFlowsSecrets),
    db.listFlowTrust(id),
  ]);

  return (
    <div className="mx-auto max-w-4xl px-5 py-6 @xl:px-8 @xl:py-10">
      <SectionHeading
        title="Flows"
        description="First matching flow wins."
      />
      <FlowsList
        assistantId={id}
        flows={flows}
        trust={trust}
        studyMode={assistant.tools.studyMode}
        canEdit={can(access, "flows:edit")}
      />
    </div>
  );
}
