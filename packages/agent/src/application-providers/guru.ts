import type { ApplicationScopeOption, SelectedApplicationScope } from "@agent-hub/core";
import type {
  ApplicationArtifact,
  ApplicationConnector,
  ApplicationConnectorResult,
  ApplicationCredentials,
} from "../application-connectors";
import {
  ApplicationAccessDeniedError,
  applicationJsonRequest,
  isApplicationHttpStatus,
  mayRestartScan,
  normalizedApplicationText,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
  trustedUrl,
  type ApplicationHttpClient,
} from "../application-provider-http";

const API_HOST = "api.getguru.com";
const API_URL = `https://${API_HOST}/api/v1`;
const MAX_SCOPE_OPTIONS = 500;
/** A list page carries every card's body: 125 cards a claim. */
const CARDS_PER_PAGE = 25;
/** PRIVATE is a card restricted to its author and the people named on it. */
const SHARED_WITH_TEAM = new Set(["TEAM", "PUBLIC"]);
/**
 * Guru's "Unverified" badge: its review lapsed, or an edit was not approved.
 * Guru warns its readers with the badge; an answer here could not, so the card
 * stays out until somebody verifies it again.
 */
const UNVERIFIED = new Set(["NEEDS_VERIFICATION", "STALE"]);

type Json = Record<string, unknown>;

interface CardList {
  url: string;
  request?: { method: string; body: string };
}

function nextPageUrl(headers: Headers | undefined): string | null {
  const next = /<([^>]+)>\s*;[^<]*?rel="?next/.exec(headers?.get("link") ?? "");
  return next ? trustedUrl(next[1].trim(), [API_HOST]) : null;
}

function guruApi(client: ApplicationHttpClient, credentials: ApplicationCredentials) {
  const { username, accessToken } = credentials;
  if (!username) throw new Error("Guru account email is missing");
  const authorization = `Basic ${Buffer.from(`${username}:${accessToken}`).toString("base64")}`;

  async function request<T>(url: string, options?: CardList["request"]) {
    let headers: Headers | undefined;
    const body = await applicationJsonRequest<T>(
      async (target, init) => {
        const response = await client(target, init);
        headers = response.headers;
        // Guru answers some empty lists with 204 and no body.
        return response.status === 204 ? { ...response, text: "[]" } : response;
      },
      url,
      accessToken,
      [API_HOST],
      { authorization, ...(options ? { "content-type": "application/json" } : {}) },
      options
    );
    return { body, next: nextPageUrl(headers) };
  }

  async function list(url: string, options?: CardList["request"]) {
    const { body, next } = await request<Json[]>(url, options);
    if (!Array.isArray(body)) throw new Error("Guru returned an unexpected list");
    return { items: body, next };
  }

  /** False when the collection or folder was deleted or is closed to this token. */
  async function isAvailable(path: string): Promise<boolean> {
    try {
      const { body } = await request<Json>(`${API_URL}/${path}`);
      return !body.deleted;
    } catch (error) {
      if (error instanceof ApplicationAccessDeniedError || isApplicationHttpStatus(error, 404)) {
        return false;
      }
      throw error;
    }
  }

  /** Published cards only: drafts and archived cards are query types of their own. */
  function cardList({ metadata }: SelectedApplicationScope): CardList {
    const query = { queryType: "cards", maxResults: CARDS_PER_PAGE };
    // Only the POST search filters by collection, and a collection token may
    // not POST; it reads nothing but its own collection anyway.
    if (!metadata.folderId && username!.includes("@")) {
      return {
        url: `${API_URL}/search/cardmgr`,
        request: {
          method: "POST",
          body: JSON.stringify({
            ...query,
            collectionIds: [metadata.collectionId],
            sorts: [{ type: "dateCreated", dir: "ASC" }],
          }),
        },
      };
    }
    // Creation order holds still while cards are edited during the scan.
    const params = new URLSearchParams({
      queryType: query.queryType,
      maxResults: String(query.maxResults),
      sortField: "dateCreated",
      sortOrder: "ASC",
      ...(metadata.folderId ? { q: `boards CONTAINS ("${String(metadata.folderId)}")` } : {}),
    });
    return { url: `${API_URL}/search/query?${params}` };
  }

  return { list, isAvailable, cardList };
}

export function guruConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "guru",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const token = await openApplicationToken(
        "guru",
        connection,
        baseClient,
        onCredentialsRefreshed
      );
      const api = guruApi(baseClient, token.active);
      const scopes: ApplicationScopeOption[] = [];
      const collect = async (path: string, toScope: (item: Json) => ApplicationScopeOption | null) => {
        let next: string | null = `${API_URL}/${path}`;
        while (next && scopes.length < MAX_SCOPE_OPTIONS) {
          const page = await api.list(next);
          scopes.push(...page.items.flatMap((item) => toScope(item) ?? []));
          next = page.next;
        }
      };
      await collect("collections", ({ id, name, deleted }) =>
        deleted
          ? null
          : {
              id: `collection:${String(id)}`,
              label: String(name),
              kind: "knowledge_base",
              parentId: null,
              metadata: { collectionId: String(id) },
            }
      );
      await collect("folders", ({ id, title, home, collection }) => {
        const parent = collection as Json | undefined;
        // The home folder is the collection itself.
        return home || !parent?.id
          ? null
          : {
              id: `folder:${String(id)}`,
              label: `${String(parent.name)} / ${String(title)}`,
              kind: "folder",
              parentId: null,
              metadata: { collectionId: String(parent.id), folderId: String(id) },
            };
      });
      return {
        scopes: scopes.slice(0, MAX_SCOPE_OPTIONS),
        refreshedCredentials: token.refreshed,
      };
    },

    async synchronize({
      connection,
      applicationImport,
      syncStartedAt,
      knownArtifacts,
      onCredentialsRefreshed,
      onProgress,
    }) {
      const observed = observeHttpClient(baseClient, onProgress);
      const token = await openApplicationToken(
        "guru",
        connection,
        observed.client,
        onCredentialsRefreshed
      );
      const api = guruApi(observed.client, token.active);
      const selected = selectedApplicationScopes(applicationImport);
      const wholeCollections = new Set(
        selected.flatMap(({ metadata }) => (metadata.folderId ? [] : [metadata.collectionId]))
      );
      // A folder of a selected collection is already covered by it.
      const scopes = selected.filter(
        ({ metadata }) => !metadata.folderId || !wholeCollections.has(metadata.collectionId)
      );
      const { checkpoint } = applicationImport;
      const scanStartedAt = String(
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString()
      );
      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: NonNullable<ApplicationConnectorResult["skipped"]> = [];
      const seen = new Set<string>();

      const readCard = async (card: Json, collectionId: unknown) => {
        const collection = card.collection as Json | undefined;
        if (!card.id || !collection?.id) throw new Error("Guru returned an unexpected card");
        const remoteId = String(card.id);
        // Not `skipped`: another selected scope may hold this card.
        if (collection.id !== collectionId || seen.has(remoteId)) return;
        seen.add(remoteId);
        const skip = (reason: string) => void skipped.push({ remoteId, reason });
        if (!SHARED_WITH_TEAM.has(String(card.shareStatus))) return skip("card_restricted");
        if (card.archived) return skip("card_archived");
        if (UNVERIFIED.has(String(card.verificationState))) return skip("card_needs_verification");
        // Every published change, the title included, increments the version.
        const revision = card.version == null ? null : String(card.version);
        if (revision && knownArtifacts[remoteId]?.revision === revision) {
          unchangedRemoteIds.push(remoteId);
          return;
        }
        const text = await normalizedApplicationText(String(card.content ?? ""));
        if (!text) return skip("empty_card_content");
        artifacts.push({
          remoteId,
          title: String(card.preferredPhrase ?? "").trim() || `Card ${remoteId}`,
          text,
          canonicalUrl: card.slug
            ? optionalTrustedUrl(`https://app.getguru.com/card/${String(card.slug)}`, [
                "app.getguru.com",
              ])
            : null,
          revision,
          updatedAt: card.lastModified ? String(card.lastModified) : null,
          metadata: {
            collectionId: String(collection.id),
            collectionName: String(collection.name ?? ""),
            verificationState: String(card.verificationState ?? "NONE"),
          },
        });
      };

      /** Reads one claim's worth; returns where the next one starts, or null at the end. */
      const readClaim = async (): Promise<Json | null> => {
        let budget = PROVIDER_PAGE_BUDGET;
        let resumeAt = checkpoint.next ? String(checkpoint.next) : null;
        let restartedAt = checkpoint.restartedAt ? String(checkpoint.restartedAt) : null;
        for (
          let scopeIndex = Number(checkpoint.scopeIndex ?? 0);
          scopeIndex < scopes.length;
          scopeIndex += 1
        ) {
          if (budget <= 0) return { scopeIndex };
          const scope = scopes[scopeIndex];
          const { collectionId, folderId } = scope.metadata;
          const path = folderId ? `folders/${String(folderId)}` : `collections/${String(collectionId)}`;
          if (!resumeAt && !(await api.isAvailable(path))) {
            skipped.push({ remoteId: scope.id, reason: "scope_not_available" });
            continue;
          }
          const { url, request } = api.cardList(scope);
          let next: string | null = resumeAt ?? url;
          while (next) {
            if (budget <= 0) return { scopeIndex, next, ...(restartedAt ? { restartedAt } : {}) };
            budget -= 1;
            let page: Awaited<ReturnType<typeof api.list>>;
            try {
              page = await api.list(next, request);
            } catch (error) {
              // An expired paging token. At most once an hour, so a token Guru
              // never accepts fails the run instead of scanning forever.
              if (next !== resumeAt || !isApplicationHttpStatus(error, 400)) throw error;
              if (!mayRestartScan(restartedAt)) throw error;
              restartedAt = new Date().toISOString();
              next = url;
              continue;
            }
            for (const card of page.items) await readCard(card, collectionId);
            next = page.next;
          }
          resumeAt = null;
          restartedAt = null;
        }
        return null;
      };

      const next = await readClaim();
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: next ? { scanStartedAt, ...next } : { syncedAt: new Date().toISOString() },
        continuationRequired: next !== null,
        completeSnapshotStartedAt: next ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },
  };
}
