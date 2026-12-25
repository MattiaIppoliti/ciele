import { redirect } from "next/navigation";
import {
  PERSONAL_SETTINGS_HOME,
  settingsTabOpens,
  type OrgSettingsSlug,
} from "@/components/settings/settings-nav";
import { requirePageMember } from "@/lib/authz";

/**
 * The guard of an Organization tab's page: the rule the tab declares in
 * `settings-nav.ts`, the one the rail lists it by. Whoever may not open the
 * tab lands on their own settings.
 */
export async function requireSettingsTab(slug: OrgSettingsSlug) {
  const member = await requirePageMember();
  if (!settingsTabOpens(slug, member)) redirect(PERSONAL_SETTINGS_HOME);
  return member;
}
