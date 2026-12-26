import { getLocalizedOpenApiPageProps, source } from '@/lib/source';
import {
  DocsBody,
  DocsDescription,
  DocsPage,
  DocsTitle,
} from 'fumadocs-ui/layouts/spacious/page';
import { notFound } from 'next/navigation';
import { getMDXComponents } from '@/components/mdx';
import { PageActions } from '@/components/page-actions';
import type { Metadata } from 'next';
import { createRelativeLink } from 'fumadocs-ui/mdx';
import { DOCS_REPO_URL } from '@/lib/repo';
import { docsAlternates, docsOpenGraph, docsRobots } from '@/lib/seo';
import { OpenAPIPage } from '@/components/openapi-page';
import { apiOperationSlug } from '@/lib/api-operation-slug';
import Link from 'next/link';
import { ArrowUpRight } from 'lucide-react';

// Edit-on-GitHub base for doc pages, present only when this deployment declares
// a repository, see `lib/repo.ts`. Undefined drops the "Open on GitHub" item
// from the page-actions menu rather than linking to a guessed slug.
const GITHUB_CONTENT_BASE = DOCS_REPO_URL
  ? `${DOCS_REPO_URL}/blob/main/apps/docs/content/docs`
  : undefined;

/** The colours the sidebar and the operation pages give each HTTP method. */
const METHOD_COLORS: Record<string, string> = {
  get: 'text-green-600 dark:text-green-400',
  post: 'text-blue-600 dark:text-blue-400',
  put: 'text-yellow-600 dark:text-yellow-400',
  patch: 'text-orange-600 dark:text-orange-400',
  delete: 'text-red-600 dark:text-red-400',
};

type DocsPageProps = {
  params: Promise<{ lang: string; slug: string[] }>;
};

export const dynamic = 'force-static';

export default async function Page(props: DocsPageProps) {
  const params = await props.params;
  const page = source.getPage(params.slug, params.lang);
  if (!page) notFound();

  if ('getOpenAPIPageProps' in page.data) {
    const apiProps = await getLocalizedOpenApiPageProps(page.path, params.lang)
      ?? page.data.getOpenAPIPageProps();
    if (page.path.endsWith('/index.mdx')) {
      const document = apiProps.payload.bundled as {
        paths?: Record<string, Record<string, { summary?: string }>>;
      };
      return (
        <DocsPage toc={[]} full>
          <DocsTitle>{page.data.title}</DocsTitle>
          <DocsDescription>{page.data.description}</DocsDescription>
          <DocsBody>
            <div className="ciele-api-operation-list not-prose grid grid-cols-1 gap-3">
              {(apiProps.operations ?? []).map((operation) => (
                <Link
                  key={`${operation.method} ${operation.path}`}
                  href={`${page.url}/${apiOperationSlug(operation.method, operation.path)}`}
                  prefetch={false}
                  className="ciele-api-operation-link flex items-center gap-4 rounded-xl border border-fd-border px-4 py-4 transition-colors hover:bg-fd-accent md:px-6"
                >
                  <span
                    className={`w-14 shrink-0 font-mono text-xs font-semibold uppercase ${METHOD_COLORS[operation.method] ?? 'text-fd-muted-foreground'}`}
                  >
                    {operation.method}
                  </span>
                  <span className="min-w-0 flex-1">
                    <span className="block font-medium wrap-anywhere">
                      {document.paths?.[operation.path]?.[operation.method]?.summary ?? operation.path}
                    </span>
                    <span className="block truncate font-mono text-xs text-fd-muted-foreground">
                      {operation.path}
                    </span>
                  </span>
                  <ArrowUpRight
                    aria-hidden="true"
                    className="ciele-api-operation-arrow ms-2 size-4 shrink-0 text-fd-muted-foreground"
                    strokeWidth={1.75}
                  />
                </Link>
              ))}
            </div>
          </DocsBody>
        </DocsPage>
      );
    }
    // The OpenAPI renderer is a client component. Send the referenced path
    // items and shared components instead of serializing every API path into
    // the prerendered HTML and React Server Component payload.
    const { bundled } = apiProps.payload;
    if (!bundled) throw new Error(`No OpenAPI document for ${page.path}`);
    const paths = Object.fromEntries(
      (apiProps.operations ?? []).map(({ path }) => [path, bundled.paths?.[path]]),
    );
    return (
      <DocsPage toc={page.data.toc} full>
        <DocsTitle>{page.data.title}</DocsTitle>
        <DocsBody>
          <OpenAPIPage
            {...apiProps}
            payload={{ ...apiProps.payload, bundled: { ...bundled, paths } }}
          />
        </DocsBody>
      </DocsPage>
    );
  }

  const { body: MDX, toc } = await page.data.load();
  // The Markdown endpoints serve the English source only, they exist for agents
  // fetching canonical text, and a translated page is a generated artifact of
  // that source. `page.path` carries the locale suffix, so strip it.
  const englishUrl = page.url.replace(new RegExp(`^/${params.lang}(?=/|$)`), '');
  const markdownUrl = englishUrl === '/api-reference'
    ? `/api-reference/all.md${params.lang === 'en' ? '' : `?lang=${encodeURIComponent(params.lang)}`}`
    : `${englishUrl}.md`;

  return (
    <DocsPage
      toc={toc}
      full={page.data.full}
    >
      <DocsTitle>{page.data.title}</DocsTitle>
      <DocsDescription>{page.data.description}</DocsDescription>
      <PageActions
        markdownUrl={markdownUrl}
        contentLabel={englishUrl === '/api-reference' ? 'the complete Ciele API reference' : undefined}
        githubUrl={
          GITHUB_CONTENT_BASE && `${GITHUB_CONTENT_BASE}/${page.path}`
        }
      />
      <DocsBody>
        <MDX
          components={getMDXComponents({
            // this allows you to link to other pages with relative file paths
            a: createRelativeLink(source, page),
          })}
        />
      </DocsBody>
    </DocsPage>
  );
}

export async function generateStaticParams() {
  // Keep the guides and API overviews in the build. Generate individual
  // operations on first request and keep them in the static route cache.
  return source.generateParams().filter(({ lang, slug }) => {
    const page = source.getPage(slug, lang);
    return page && (!('getOpenAPIPageProps' in page.data) || page.path.endsWith('/index.mdx'));
  });
}

export async function generateMetadata(
  props: DocsPageProps,
): Promise<Metadata> {
  const params = await props.params;
  const page = source.getPage(params.slug, params.lang);
  if (!page) notFound();

  const pageUrl = page.url;
  const title = page.data.title ?? 'Ciele documentation';
  const description = page.data.description ?? 'Ciele product and developer documentation.';

  return {
    title,
    description,
    alternates: docsAlternates(pageUrl, params.lang),
    robots: docsRobots(pageUrl, params.lang),
    openGraph: docsOpenGraph(pageUrl, title, description),
    twitter: {
      card: 'summary_large_image',
      title: `${title} | Ciele Docs`,
      description,
      images: ['https://ciele.app/opengraph-image'],
    },
  };
}
