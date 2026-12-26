import { searchFor } from '@/lib/search';

export function GET(request: Request) {
  return searchFor(new URL(request.url).searchParams.get('locale')).GET(request);
}
