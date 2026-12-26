import { publicAssetUrl } from "@agent-hub/db";
import { BrandingClient } from "@/components/settings/branding-client";
import { SettingsPanel } from "@/components/settings/settings-panel";
import { settingsTabPage } from "@/lib/settings/require-tab";

export const dynamic = "force-dynamic";

/** How the Organization looks in emails, invitations and shared links. */
export default settingsTabPage("branding", async function BrandingPage({ session }) {
  const { branding } = session.organization;
  const url = (path: string | null | undefined) => (path ? publicAssetUrl(path) : null);

  return (
    <SettingsPanel title="Branding" description="Your logo and color in emails, invitations and shared links." wide>
      <BrandingClient
        organization={session.organization}
        wideLogoUrl={url(branding?.wideLogoPath)}
        socialImageUrl={url(branding?.socialImagePath)}
      />
    </SettingsPanel>
  );
});
