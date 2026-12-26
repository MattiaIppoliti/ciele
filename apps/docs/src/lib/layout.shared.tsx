import type { BaseLayoutProps, LinkItemType } from 'fumadocs-ui/layouts/shared';
import { House } from 'lucide-react';
import { GhostMark } from '@/components/ghost-mark';
import { GitHubIcon } from '@/components/github-icon';
import { homeUrl } from '@/lib/i18n';
import { DOCS_REPO_URL, SITE_URL } from '@/lib/repo';

const HOME_BUTTON_LABEL = 'Back to ciele.app';
const REPO_BUTTON_LABEL = 'Ciele on GitHub';

/**
 * Shared layout options for Ciele documentation (ciele.app/docs).
 */
export function baseOptions(lang: string): BaseLayoutProps {
  // Icon links sit at the top right of the reading panel, and at the top of the
  // drawer on a phone. Home first, then the repo: leaving the docs is the more
  // common intent of the two.
  const links: LinkItemType[] = [
    {
      type: 'icon',
      icon: <House />,
      text: 'Ciele',
      label: HOME_BUTTON_LABEL,
      url: SITE_URL,
      external: true,
    },
  ];

  // Only when this deployment declares its repository (see lib/repo.ts), there
  // is no default slug to fall back on.
  if (DOCS_REPO_URL) {
    links.push({
      type: 'icon',
      icon: <GitHubIcon />,
      text: 'GitHub',
      label: REPO_BUTTON_LABEL,
      url: DOCS_REPO_URL,
      external: true,
    });
  }

  return {
    nav: {
      url: homeUrl(lang),
      title: (
        <span className="inline-flex items-center gap-2 font-medium">
          <GhostMark className="size-6" />
          <span className="text-lg leading-none">Ciele</span>
        </span>
      ),
    },
    links,
  };
}
