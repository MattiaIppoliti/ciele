import { docsLlms } from '@/lib/llms';

// cached forever
export const revalidate = false;

export function GET() {
  return new Response(docsLlms.index(), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'X-Robots-Tag': 'noindex',
    },
  });
}
