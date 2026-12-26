import { createElement, type ReactNode } from "react";
import {
  SETTINGS_HOME,
  settingsTabOpens,
  type OrgSettingsSlug,
} from "@/components/settings/settings-nav";
import { SettingsRedirect } from "@/components/settings/settings-redirect";
import { requirePageMember, type PageMemberContext } from "@/lib/authz";

/**
 * An Organization tab's page behind its guard: the rule the tab declares in
 * `settings-nav.ts`, the one the list shows it by. Whoever may not open the
 * tab lands on their own settings.
 *
 * A wrapper rather than a call the page makes first, so the page's body
 * cannot run for a Member the rule refuses: there is no return value to
 * forget to check. The refusal is a client-side replace and not `redirect()`,
 * because these pages stream (see `SettingsRedirect`).
 */
export function settingsTabPage<Props = object>(
  slug: OrgSettingsSlug,
  render: (member: PageMemberContext, props: Props) => ReactNode | Promise<ReactNode>
): (props: Props) => Promise<ReactNode> {
  return async function SettingsTabPage(props: Props) {
    const member = await requirePageMember();
    if (!settingsTabOpens(slug, member)) {
      return createElement(SettingsRedirect, { to: SETTINGS_HOME });
    }
    return render(member, props);
  };
}
