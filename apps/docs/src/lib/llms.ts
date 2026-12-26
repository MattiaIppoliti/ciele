import { llms } from 'fumadocs-core/source';
import { getLLMText } from '@/lib/get-llm-text';
import { source } from '@/lib/source';

/** The docs as Markdown for agents: the index, single pages, and the MCP tools. */
export const docsLlms = llms(source, { renderPage: getLLMText });
