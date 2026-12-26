/**
 * Why an API integration draft cannot be saved yet, in a sentence the admin
 * can act on, or null when it can go to the server.
 *
 * The operation's input schema refuses the same drafts first, and its refusal
 * is a list of schema issues: saving with no endpoint used to put that list,
 * as raw JSON, in the error toast.
 */
export function apiIntegrationProblem(draft: {
  baseUrl: string;
  endpoints: ReadonlyArray<{ name: string; path: string; purpose: string }>;
}): string | null {
  if (!draft.baseUrl.trim()) return "Enter a valid base URL, e.g. https://api.example.com";
  if (draft.endpoints.length === 0) return "Describe at least one endpoint";
  const index = draft.endpoints.findIndex((endpoint) => !endpoint.purpose.trim());
  if (index === -1) return null;
  const endpoint = draft.endpoints[index];
  const where = endpoint.name.trim() || endpoint.path.trim();
  return where
    ? `Fill in the purpose of "${where}"`
    : `Fill in the purpose of endpoint ${index + 1}`;
}
