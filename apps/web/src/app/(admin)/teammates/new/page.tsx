import { randomUUID } from "node:crypto";
import { notFound } from "next/navigation";
import { CreateTeammatePage } from "@/components/teammates/create-teammate-page";
import { requirePageMember } from "@/lib/authz";
import { can } from "@/lib/rbac";
import { grantableDomains } from "@/lib/teammates/grantable";
import { loadScopeSources } from "@/lib/teammates/settings-props";

export default async function NewTeammatePage() {
  const { organizationId, role, db, capabilities } = await requirePageMember();
  const access = { role, capabilities };
  if (!can(access, "teammates:edit")) notFound();
  const [collections, library, projects] = await Promise.all([
    db.listOrgCollections(organizationId),
    loadScopeSources(db, organizationId),
    db.table("projects").list({ organizationId }),
  ]);
  return (
    <CreateTeammatePage
      collections={collections.map(({ id, name }) => ({ id, name }))}
      sources={library.sources}
      sourcesTruncated={library.truncated}
      projects={projects.filter((project) => !project.archived).map(({ id, name }) => ({ id, name }))}
      avatarSeed={randomUUID()}
      canGrant={can(access, "teammates:grants")}
      grantable={grantableDomains(access)}
    />
  );
}
