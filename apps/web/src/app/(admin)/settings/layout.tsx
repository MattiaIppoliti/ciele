import { SettingsShell } from "@/components/settings/settings-shell";
import { requirePageMember } from "@/lib/authz";
import { canManageMembers } from "@/lib/rbac";

/**
 * Every `/settings/*` route renders inside the Settings area. The tabs its
 * list offers follow each tab's `opens`, and its page enforces the same rule (a direct
 * URL must not be readable just because the list hid the link).
 */
export default function SettingsLayout({
  children,
}: {
  children: React.ReactNode;
}) {
  // Not awaited: each tab's loading.tsx shows at once, and only the phone
  // menu waits for the Role. A redirecting read (no
  // session) surfaces through the page itself.
  // The personal tabs read the session from here instead of asking again.
  const session = requirePageMember().then(
    ({ session, role, capabilities }) => {
      const canManageOrg = canManageMembers(role);
      return {
        email: session.email,
        profile: session.profile,
        // Retention is admin configuration; everyone else gets the public half.
        organization: canManageOrg
          ? session.organization
          : {
              ...session.organization,
              traceRetentionDays: null,
              transcriptRetentionDays: null,
            },
        access: { role, capabilities },
        demo: session.demo,
      };
    },
    () => null,
  );

  return (
    <SettingsShell session={session}>
      {children}
    </SettingsShell>
  );
}
