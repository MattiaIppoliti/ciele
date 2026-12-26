import { createMcpHandler, McpServer } from '@modelcontextprotocol/server';
import { registerSearchTool, registerSourceTools } from 'fumadocs-core/mcp';
import { docsLlms } from '@/lib/llms';
import { englishSearch } from '@/lib/search';
import { source } from '@/lib/source';

/**
 * This manual as an MCP server: `list_pages`, `get_page` and `search`. It only
 * reads pages that are already public, so it needs no key. Managing an
 * Organization is the product's own server, `/api/mcp` on ciele.app.
 */
const handler = createMcpHandler(() => {
  const mcp = new McpServer({ name: 'ciele-docs', version: '1.0.0' });
  registerSourceTools(mcp, source, docsLlms);
  registerSearchTool(mcp, englishSearch);
  return mcp;
});

const serve = (request: Request): Promise<Response> => handler.fetch(request);

// GET and DELETE belong to the older protocol's sessions. The handler answers
// them with its own 405.
export { serve as GET, serve as POST, serve as DELETE };
