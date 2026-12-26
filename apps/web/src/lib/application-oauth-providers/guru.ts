import type { ApplicationKeyConnect } from "./types";

const EMAIL = /^[^\s@:]+@[^\s@:]+$/;
const COLLECTION_ID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * Guru's API takes Basic credentials: an account email with a user token, or a
 * collection ID with that collection's read-only token.
 */
export const connectGuru: ApplicationKeyConnect = async (input) => {
  const username = input.settings.username?.trim() ?? "";
  const isCollection = COLLECTION_ID.test(username);
  if (!isCollection && !EMAIL.test(username)) {
    throw new Error("Enter your Guru account email, or a collection ID for a collection token");
  }
  const apiKey = input.apiKey.trim();
  if (!apiKey) throw new Error("Enter your Guru API token");
  const response = await (input.fetcher ?? fetch)("https://api.getguru.com/api/v1/teams", {
    cache: "no-store",
    redirect: "error",
    headers: {
      accept: "application/json",
      authorization: `Basic ${Buffer.from(`${username}:${apiKey}`).toString("base64")}`,
    },
  });
  if (response.status === 401 || response.status === 403) {
    throw new Error(
      "Guru rejected these credentials. A user token goes with its account email, a collection token with its collection ID."
    );
  }
  const body = (await response.json().catch(() => null)) as Array<{
    id?: unknown;
    name?: unknown;
  }> | null;
  const team = Array.isArray(body) ? body[0] : undefined;
  if (!response.ok || !team?.id) {
    throw new Error(`Guru could not be reached (HTTP ${response.status})`);
  }
  return {
    credentials: { accessToken: apiKey, username },
    name: input.settings.connectionName?.trim() || String(team.name || "Guru"),
    providerAccountId: isCollection ? `${String(team.id)}:${username}` : String(team.id),
    scopes: [],
    metadata: { tokenType: isCollection ? "collection" : "user" },
  };
};
