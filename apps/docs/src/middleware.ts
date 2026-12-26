import { createI18nMiddleware } from 'fumadocs-core/i18n/middleware';
import { isMarkdownPreferred } from 'fumadocs-core/negotiation';
import { NextResponse, type NextFetchEvent, type NextRequest } from 'next/server';
import { i18n } from '@/lib/i18n';

const localeMiddleware = createI18nMiddleware(i18n);
const LOCALE_PREFIX = new RegExp(`^/(?:${i18n.languages.join('|')})(?=/|$)`);

/**
 * Locale routing: sends a request with no locale prefix to the reader's
 * preferred language, and keeps English on the bare paths (`hideLocale:
 * 'default-locale'`).
 *
 * An agent that asks for `text/markdown` gets the page's Markdown at the page's
 * own URL. That text is English only, so a locale prefix is dropped.
 */
export default function middleware(request: NextRequest, event: NextFetchEvent) {
  if (isMarkdownPreferred(request)) {
    const pathname = request.nextUrl.pathname.replace(LOCALE_PREFIX, '').replace(/\/$/, '');
    return NextResponse.rewrite(new URL(`/llms.mdx${pathname}`, request.nextUrl), {
      // One URL with two representations: keep shared caches from mixing them.
      headers: { Vary: 'Accept' },
    });
  }
  return localeMiddleware(request, event);
}

export const config = {
  /*
   * Everything except Next's own assets and the machine-readable endpoints.
   * Those must never be locale-prefixed: `/llms.txt` and `/llms-full.txt` are
   * fetched by agents at fixed URLs, and `*.md` is rewritten to the Markdown
   * route by next.config.mjs, a rewrite that middleware would otherwise see
   * first and prefix.
   */
  matcher: [
    '/((?!api(?:/|$)|_next/static|_next/image|icon.svg|favicon.ico|robots.txt|sitemap.xml|llms.txt|llms-full.txt|llms.mdx|.*\\.md$).*)',
  ],
};
