import type { ReactNode } from 'react';
import { HomeLayout } from 'fumadocs-ui/layouts/home';
import { CieleWidget } from '@/components/ciele-widget';
import { baseOptions } from '@/lib/layout.shared';
import { source } from '@/lib/source';

/** The main sections, as navbar links. The home page itself lists them all. */
const SECTIONS = ['getting-started', 'developers', 'api-reference', 'self-hosting'];

export default async function Layout({
  children,
  params,
}: {
  children: ReactNode;
  params: Promise<{ lang: string }>;
}) {
  const { lang } = await params;
  const options = baseOptions(lang);
  const sections = SECTIONS.flatMap((slug) => {
    const page = source.getPage([slug], lang);
    return page ? [{ text: page.data.title ?? slug, url: page.url }] : [];
  });

  return (
    <HomeLayout {...options} links={[...sections, ...(options.links ?? [])]}>
      {children}
      <CieleWidget />
    </HomeLayout>
  );
}
