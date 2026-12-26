import type { ReactNode } from 'react';
import { source } from '@/lib/source';
import { ProgressiveBlur } from '@agent-hub/ui';
import { DocsLayout } from 'fumadocs-ui/layouts/spacious';
import { baseOptions } from '@/lib/layout.shared';
import { CieleWidget } from '@/components/ciele-widget';
import { SidebarActivePageScroll } from '@/components/sidebar-active-page-scroll';

/**
 * With i18n the page tree is per-locale, so the sidebar comes from the tree of
 * the requested language.
 */
export default async function Layout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;

  return (
    <DocsLayout tree={source.getPageTree(lang)} sidebar={{ prefetch: false }} {...baseOptions(lang)}>
      {children}
      <SidebarActivePageScroll />
      {/* Reuse the published Ciele assistant's own chat panel (floating
          launcher) instead of a bespoke chat UI. */}
      <CieleWidget />
      {/* The last lines fade into the reading panel as they leave the screen.
          A plain gradient, not the marketing pages' blur: inside the panel's
          rounded clip some browsers ignore the masks that ramp the blur, and it
          then starts on a hard line. From `md` up the fade is inset to the
          panel's inner edge, and follows it when the sidebar collapses or the
          Ask AI drawer opens. */}
      <ProgressiveBlur
        className="h-24 overflow-hidden max-md:inset-x-2 md:start-[calc(var(--fd-sidebar-col)+1px)] md:end-[calc(var(--ciele-ai-width,0px)+0.5rem+1px)] md:bottom-[calc(0.5rem+1px)] md:rounded-b-2xl"
        maxBlur={0}
        tint="var(--color-fd-background)"
      />
    </DocsLayout>
  );
}
