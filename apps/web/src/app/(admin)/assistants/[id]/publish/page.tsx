import { notFound } from "next/navigation";
import { PublishClient } from "@/components/assistant/publish-client";
import { SectionHeading } from "@/components/ui/section-heading";
import { requirePageMember, requireAssistantPageAccess } from "@/lib/authz";
import { can } from "@/lib/rbac";
import { EMBED_SITES_SAMPLE, embedSitesFrom, recentEmbedHosts } from "@/lib/widget-embed-sites";
import { getAssistantCached } from "../get-assistant";

export default async function PublishPage({
  params,
}: {
  params: Promise<{ id: string }>;
}) {
  const { id } = await params;
  const { db, organizationId } = await requirePageMember();
  const { access } = await requireAssistantPageAccess(id);
  const assistant = await getAssistantCached(id);
  if (!assistant) notFound();
  const [publications, recentHosts] = await Promise.all([
    db.listPublications(id),
    // Where the Widget was recently loaded from, for the warning before a
    // list of allowed domains leaves one of those websites out. Only a
    // warning hangs on it, so a Member who cannot read Conversations, or a
    // read that fails, gets the page without it.
    db
      .getInboxPage(organizationId, {
        assistantId: id,
        from: embedSitesFrom(new Date()),
        limit: EMBED_SITES_SAMPLE,
      })
      .then((page) => recentEmbedHosts(page.conversations))
      .catch(() => [] as string[]),
  ]);

  return (
    <div className="mx-auto max-w-3xl px-5 py-6 @xl:px-8 @xl:py-10">
      <SectionHeading
        title="Publish"
        description="Live chats use the last published version."
      />
      <PublishClient
        assistant={assistant}
        publications={publications.map((publication) => ({
          id: publication.id,
          version: publication.version,
          createdAt: publication.createdAt,
        }))}
        canPublish={can(access, "assistants:publish")}
        recentHosts={recentHosts}
      />
    </div>
  );
}
