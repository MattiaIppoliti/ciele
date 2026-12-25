import { CrawlerConnectionCard } from "@/components/settings/crawler-connection-card";
import { SectionTimeline, TimelineSection } from "@/components/settings/section-timeline";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { requireSettingsTab } from "@/lib/settings/require-tab";
import { websiteCrawlerCapabilities } from "@agent-hub/agent";

export const dynamic = "force-dynamic";

export default async function CrawlingSettingsPage() {
  const { session, organizationId, db } = await requireSettingsTab("crawling");
  // Crawler accounts are org-wide credentials, admins and owners only.

  const connection = await db
    .getCrawlerConnection(organizationId, "apify")
    .catch(() => null);

  return (
    <SettingsPanel
      title="Crawling"
      description={`Connect ${session.organization.name}'s own crawler account. Website Sources that run on Apify then use your token and bill your Apify account.`}
    >
      <SectionTimeline>
      <TimelineSection title="Apify connection">
      <CrawlerConnectionCard
        connection={
          connection
            ? {
                tokenHint: connection.tokenHint,
                accountId: connection.accountId,
                updatedAt: connection.updatedAt,
              }
            : null
        }
        platformFallback={websiteCrawlerCapabilities().apifyConfigured}
      />
      </TimelineSection>
      </SectionTimeline>
    </SettingsPanel>
  );
}
