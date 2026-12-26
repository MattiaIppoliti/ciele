import type { ReactNode } from 'react';
import type { Metadata } from 'next';
import Link from 'next/link';
import {
  Activity,
  ArrowRight,
  BookOpen,
  Boxes,
  Cloud,
  KanbanSquare,
  KeyRound,
  LifeBuoy,
  Plug,
  Settings,
  Terminal,
  Users,
  Webhook,
} from 'lucide-react';
import { Card, Cards } from 'fumadocs-ui/components/card';
import { CodeBlock, Pre } from 'fumadocs-ui/components/codeblock';
import { buttonVariants } from 'fumadocs-ui/components/ui/button';
import { homeStrings } from '@/lib/home-strings';
import { homeUrl } from '@/lib/i18n';
import { docsAlternates, docsOpenGraph, DOCS_ORIGIN } from '@/lib/seo';
import { source } from '@/lib/source';

type HomeProps = { params: Promise<{ lang: string }> };
type Entry = [path: string, icon: ReactNode];

const STEPS = ['getting-started/create-an-assistant', 'knowledge', 'flows', 'publishing'];

const AREAS: Entry[] = [
  ['getting-started', <BookOpen key="icon" />],
  ['developers', <Terminal key="icon" />],
  ['self-hosting', <Boxes key="icon" />],
  ['cloud', <Cloud key="icon" />],
];

const CONNECT: Entry[] = [
  ['help-desks', <LifeBuoy key="icon" />],
  ['mcp-servers', <Plug key="icon" />],
  ['webhooks', <Webhook key="icon" />],
  ['authentication', <KeyRound key="icon" />],
];

const RUN: Entry[] = [
  ['operations', <Activity key="icon" />],
  ['teammates', <Users key="icon" />],
  ['work', <KanbanSquare key="icon" />],
  ['organization', <Settings key="icon" />],
];

const MCP_COMMAND = `claude mcp add --transport http ciele-docs ${DOCS_ORIGIN.origin}/api/mcp`;

/** A renamed page has to fail the build here, not leave a dead card behind. */
function docsPage(path: string, lang: string) {
  const page = source.getPage(path.split('/'), lang);
  if (!page) throw new Error(`The home page links to "${path}", which is not a page.`);
  return page;
}

function PageCards({ entries, lang, className }: { entries: Entry[]; lang: string; className?: string }) {
  return (
    <Cards className={className}>
      {entries.map(([path, icon]) => {
        const page = docsPage(path, lang);
        return (
          <Card
            key={path}
            href={page.url}
            icon={icon}
            title={page.data.title}
            description={page.data.description}
          />
        );
      })}
    </Cards>
  );
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return (
    <section className="flex min-w-0 flex-col gap-5">
      <h2 className="text-xl font-semibold tracking-tight">{title}</h2>
      {children}
    </section>
  );
}

export default async function HomePage({ params }: HomeProps) {
  const { lang } = await params;
  const t = homeStrings(lang);

  return (
    <div className="mx-auto flex w-full max-w-6xl flex-col gap-16 px-4 pt-12 pb-28 md:gap-20 md:px-6 md:pt-20">
      <div className="grid items-center gap-12 lg:grid-cols-[1.1fr_1fr] lg:gap-16">
        <div className="flex flex-col items-start">
          <h1 className="text-4xl font-semibold tracking-tight text-balance md:text-5xl">{t.title}</h1>
          <p className="mt-5 max-w-xl text-lg text-pretty text-fd-muted-foreground">{t.description}</p>
          <div className="mt-8 flex flex-wrap gap-3">
            <Link
              href={docsPage('getting-started', lang).url}
              className={buttonVariants({ variant: 'primary', className: 'gap-2 px-4 py-2.5' })}
            >
              {t.start}
              <ArrowRight aria-hidden="true" className="size-4" />
            </Link>
            <Link
              href={docsPage('api-reference', lang).url}
              className={buttonVariants({ variant: 'outline', className: 'px-4 py-2.5' })}
            >
              {t.api}
            </Link>
          </div>
        </div>

        <section className="min-w-0 rounded-2xl border bg-fd-card p-2 shadow-light">
          <h2 className="px-3 pt-2 pb-3 text-sm font-medium text-fd-muted-foreground">{t.steps}</h2>
          <ol className="flex flex-col">
            {STEPS.map((path, index) => {
              const page = docsPage(path, lang);
              return (
                <li key={path}>
                  <Link
                    href={page.url}
                    className="flex gap-4 rounded-xl p-3 transition-colors hover:bg-fd-accent/80"
                  >
                    <span
                      aria-hidden="true"
                      className="flex size-7 shrink-0 items-center justify-center rounded-full border bg-fd-background font-mono text-xs text-fd-muted-foreground"
                    >
                      {index + 1}
                    </span>
                    <span className="min-w-0">
                      <span className="block text-sm font-medium">{page.data.title}</span>
                      <span className="block text-sm text-fd-muted-foreground">{page.data.description}</span>
                    </span>
                  </Link>
                </li>
              );
            })}
          </ol>
        </section>
      </div>

      <Section title={t.areas}>
        <PageCards entries={AREAS} lang={lang} className="lg:grid-cols-4" />
      </Section>

      <div className="grid gap-16 lg:grid-cols-2 lg:gap-10">
        <Section title={t.connect}>
          <PageCards entries={CONNECT} lang={lang} />
        </Section>
        <Section title={t.run}>
          <PageCards entries={RUN} lang={lang} />
        </Section>
      </div>

      <section className="grid items-center gap-6 rounded-2xl border bg-fd-card p-6 lg:grid-cols-2 lg:gap-10 lg:p-8">
        <div>
          <h2 className="text-xl font-semibold tracking-tight">{t.agents}</h2>
          <p className="mt-2 text-fd-muted-foreground">{t.agentsText}</p>
          <Link
            href={docsPage('developers/ai-clients', lang).url}
            className="mt-4 inline-flex items-center gap-1.5 text-sm font-medium underline underline-offset-4"
          >
            {docsPage('developers/ai-clients', lang).data.title}
          </Link>
        </div>
        <CodeBlock className="my-0 min-w-0">
          <Pre className="w-full ps-4 pe-12 wrap-anywhere whitespace-pre-wrap">{MCP_COMMAND}</Pre>
        </CodeBlock>
      </section>
    </div>
  );
}

export async function generateMetadata({ params }: HomeProps): Promise<Metadata> {
  const { lang } = await params;
  const { title, description } = homeStrings(lang);
  const url = homeUrl(lang);

  return {
    title,
    description,
    alternates: docsAlternates(url, lang),
    openGraph: docsOpenGraph(url, title, description),
    twitter: {
      card: 'summary_large_image',
      title: `${title} | Ciele Docs`,
      description,
      images: ['https://ciele.app/opengraph-image'],
    },
  };
}
