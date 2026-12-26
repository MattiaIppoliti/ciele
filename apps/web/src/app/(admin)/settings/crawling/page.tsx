import { CrawlerConnectionCard } from "@/components/settings/crawler-connection-card";
import { SettingsSection, SettingsSections } from "@/components/settings/settings-rows";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { settingsTabPage } from "@/lib/settings/require-tab";
import { websiteCrawlerCapabilities } from "@agent-hub/agent";

export const dynamic = "force-dynamic";

export default settingsTabPage("crawling", async function CrawlingSettingsPage({ session, organizationId, db }) {
  // Crawler accounts are org-wide credentials, admins and owners only.

  const connection = await db
    .getCrawlerConnection(organizationId, "apify")
    .catch(() => null);

  return (
    <SettingsPanel
      title="Crawling"
      description={`Connect ${session.organization.name}'s own crawler account. Website Sources that run on Apify then use your token and bill your Apify account.`}
    >
      <SettingsSections>
      <SettingsSection title="Apify connection">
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
      </SettingsSection>
      </SettingsSections>
    </SettingsPanel>
  );
});
