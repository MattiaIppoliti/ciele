import { getLLMText } from '@/lib/get-llm-text';
import { getApiReferenceMarkdown } from '@/lib/get-api-reference-markdown';
import { docsLlms } from '@/lib/llms';
import { source } from '@/lib/source';
import { notFound } from 'next/navigation';

export const revalidate = false;

// Serves any docs page as raw Markdown. Reached by appending `.md` to a page URL
// (e.g. /authentication/microsoft-entra-id.md), rewritten here in next.config.mjs.
// Params are typed inline rather than via the generated RouteContext global, which
// does not exist when CI runs `tsc` without a prior `next build`.
export async function GET(
  request: Request,
  { params }: { params: Promise<{ slug?: string[] }> },
) {
  const { slug } = await params;
  if (slug?.length === 2 && slug[0] === 'api-reference' && slug[1] === 'all') {
    const language = new URL(request.url).searchParams.get('lang') ?? 'en';
    return new Response(await getApiReferenceMarkdown(language), {
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'X-Robots-Tag': 'noindex',
      },
    });
  }

  // The home page has no Markdown of its own. An agent that asks for it gets
  // the list of pages instead.
  if (!slug?.length) {
    return new Response(docsLlms.index('en'), {
      headers: {
        'Content-Type': 'text/markdown; charset=utf-8',
        'X-Robots-Tag': 'noindex',
      },
    });
  }

  const page = source.getPage(slug);
  if (!page) notFound();

  return new Response(await getLLMText(page), {
    headers: {
      'Content-Type': 'text/markdown; charset=utf-8',
      'X-Robots-Tag': 'noindex',
    },
  });
}

/**
 * English only: this endpoint is the canonical text an agent fetches, and every
 * other locale is generated from it. `getPage(slug)` above already resolves
 * against the default language.
 */
export function generateStaticParams() {
  const pages = source
    .generateParams()
    .filter((params) => params.lang === 'en')
    .map(({ slug }) => ({ slug }));
  return [...pages, { slug: [] }, { slug: ['api-reference', 'all'] }];
}
