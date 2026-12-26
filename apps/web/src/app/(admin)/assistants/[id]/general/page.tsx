import { notFound } from "next/navigation";
import { GeneralForm } from "@/components/assistant/general-form";
import { SectionHeading } from "@/components/ui/section-heading";
import { requireAssistantPageAccess } from "@/lib/authz";
import { can } from "@/lib/rbac";
import { modelSourcesByModel, providersWithoutCredential } from "@/lib/model-credentials";
import { modelCatalogWith } from "@/lib/platform-model-catalog";
import { getAssistantCached } from "../get-assistant";
import { listPlatformEvalModels } from "@/lib/platform";

export default async function GeneralPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { db, organizationId, access } = await requireAssistantPageAccess(id);
  const [assistant, connections, platformModels] = await Promise.all([
    getAssistantCached(id),
    db.listProviderConnections(organizationId),
    listPlatformEvalModels(),
  ]);
  if (!assistant) notFound();

  return (
    <div className="mx-auto max-w-3xl px-5 py-6 @xl:px-8 @xl:py-10">
      <SectionHeading
        title="General settings"

      />
      <GeneralForm
        assistant={assistant}
        canEdit={can(access, "assistants:edit")}
        unavailableProviders={providersWithoutCredential(connections)}
        platformModels={platformModels}
        modelSources={modelSourcesByModel(connections, modelCatalogWith(platformModels))}
      />
    </div>
  );
}
