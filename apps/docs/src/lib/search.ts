import { createFromSource } from 'fumadocs-core/search/server';
import { source } from '@/lib/source';

/**
 * English gets its own index because it is the only locale the engine can stem:
 * without it "publishing" does not find the pages about how to publish. That
 * analyzer would read every other language as English, so those stay on the default
 * one, which segments them all. Each index is built on its first query.
 */
export const englishSearch = createFromSource(source, {
  tokenizer: { language: 'english', stemming: true },
});
const multilingualSearch = createFromSource(source);

export function searchFor(locale: string | null) {
  return !locale || locale === 'en' ? englishSearch : multilingualSearch;
}
