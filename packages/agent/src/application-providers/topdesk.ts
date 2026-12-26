import type { ApplicationScopeOption } from "@agent-hub/core";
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
  normalizedApplicationText,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
  type ApplicationHttpClient,
} from "../application-provider-http";

const ITEMS_PER_PAGE = 100;
/** Discovery reads items to learn which languages exist, so it is bounded too. */
const DISCOVERY_PAGES = 20;
/** One request per new or changed item, on top of the list pages. */
const BODIES_PER_CLAIM = 100;
// `id` and `number` always come back, and asking for them is refused.
const LIST_FIELDS = "visibility,availableTranslations,modificationDate,translation.modificationDate";
const ITEM_FIELDS = "urls,language,title,description,content";

type Json = Record<string, unknown>;

function record(value: unknown): Json {
  return value && typeof value === "object" ? (value as Json) : {};
}

function topdeskApi(client: ApplicationHttpClient, credentials: ApplicationCredentials) {
  if (!credentials.baseUrl) throw new Error("TOPdesk site address is missing");
  const { origin, hostname } = new URL(credentials.baseUrl);
  const authorization = `Basic ${Buffer.from(
    `${credentials.username ?? ""}:${credentials.accessToken}`
  ).toString("base64")}`;

  function get(path: string, params: Record<string, string>): Promise<Json> {
    const url = new URL(`${origin}/services/knowledge-base-v1/knowledgeItems${path}`);
    for (const [key, value] of Object.entries(params)) url.searchParams.set(key, value);
    return applicationJsonRequest<Json>(
      async (target, options) => {
        const response = await client(target, options);
        // An empty list is answered with 204 and no body.
        return response.status === 204 ? { ...response, text: '{"item":[]}' } : response;
      },
      url.toString(),
      credentials.accessToken,
      [hostname],
      { authorization }
    );
  }

  return {
    hostname,
    item: (id: string, language: string) =>
      get(`/${encodeURIComponent(id)}`, { fields: ITEM_FIELDS, language }),
    async page(start: number, language?: string) {
      const body = await get("", {
        query: "archived==false",
        fields: LIST_FIELDS,
        page_size: String(ITEMS_PER_PAGE),
        start: String(start),
        ...(language ? { language } : {}),
      });
      const items = body?.item;
      if (!Array.isArray(items) || (items.length === 0 && body.next)) {
        throw new Error("TOPdesk returned an unexpected knowledge item list");
      }
      return {
        items: items as Json[],
        hasNext: items.length > 0 && (Boolean(body.next) || items.length >= ITEMS_PER_PAGE),
      };
    },
  };
}

/**
 * Why the item must stay out of knowledge, or null when every Self-Service
 * Portal user may read it now. Answers do not recheck who may read an item, so
 * a value this does not know is refused.
 */
function restriction(item: Json, now: number): string | null {
  const visibility = record(item.visibility);
  const { sspVisibility, sspVisibilityFilteredOnBranches: byBranch } = visibility;
  // Skipping deletes the copy, so an answer without these is an error instead.
  if (typeof sspVisibility !== "string" || typeof byBranch !== "boolean") {
    throw new Error("TOPdesk returned a knowledge item without its visibility");
  }
  if (sspVisibility !== "VISIBLE" && sspVisibility !== "VISIBLE_IN_PERIOD") {
    return "item_not_in_self_service_portal";
  }
  if (byBranch) return "item_limited_to_branches";
  const { sspVisibleFrom: from, sspVisibleUntil: until } = visibility;
  // An unreadable date compares false, which keeps the item out.
  const visibleNow =
    (!from || Date.parse(String(from)) <= now) && (!until || Date.parse(String(until)) > now);
  return visibleNow ? null : "item_outside_visibility_period";
}

function itemLanguages(item: Json): string[] {
  if (!Array.isArray(item.availableTranslations)) {
    throw new Error("TOPdesk returned a knowledge item without its translations");
  }
  return item.availableTranslations.map(String);
}

function languageLabel(code: string): string {
  try {
    const name = new Intl.DisplayNames(["en"], { type: "language" }).of(code);
    return name && name !== code ? `${name} (${code})` : code;
  } catch {
    return code;
  }
}

function isoDate(value: unknown): string | null {
  const time = Date.parse(String(value ?? ""));
  return Number.isNaN(time) ? null : new Date(time).toISOString();
}

export function topdeskConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "topdesk",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const token = await openApplicationToken(
        "topdesk",
        connection,
        baseClient,
        onCredentialsRefreshed
      );
      const api = topdeskApi(baseClient, token.active);
      const languages = new Set<string>();
      let start = 0;
      for (let page = 0; page < DISCOVERY_PAGES; page += 1) {
        const { items, hasNext } = await api.page(start);
        for (const item of items) {
          if (restriction(item, Date.now())) continue;
          for (const language of itemLanguages(item)) languages.add(language);
        }
        start += items.length;
        if (!hasNext) break;
      }
      const scopes = [...languages].sort().map(
        (language): ApplicationScopeOption => ({
          id: `language:${language}`,
          label: `Knowledge items in ${languageLabel(language)}`,
          kind: "language",
          parentId: null,
          metadata: { language },
        })
      );
      return { scopes, refreshedCredentials: token.refreshed };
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
        "topdesk",
        connection,
        observed.client,
        onCredentialsRefreshed
      );
      const api = topdeskApi(observed.client, token.active);
      const languages = selectedApplicationScopes(applicationImport).map((scope) =>
        String(scope.metadata.language)
      );
      const { checkpoint } = applicationImport;
      const scanStartedAt = String(
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString()
      );
      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: NonNullable<ApplicationConnectorResult["skipped"]> = [];
      const seen = new Set<string>();
      let bodies = 0;
      let shifted = checkpoint.shifted === true;

      const readBody = async (id: string, language: string): Promise<Json | null> => {
        bodies += 1;
        try {
          return await api.item(id, language);
        } catch (error) {
          if (error instanceof ApplicationAccessDeniedError || isApplicationHttpStatus(error, 404)) {
            return null;
          }
          throw error;
        }
      };

      const readItem = async (listed: Json, language: string) => {
        // The item has no text in this language, so there is nothing to report.
        if (!itemLanguages(listed).includes(language)) return;
        const id = String(listed.id);
        const remoteId = `${id}:${language}`;
        if (seen.has(remoteId)) return;
        seen.add(remoteId);
        const skip = (reason: string) => void skipped.push({ remoteId, reason });
        const restricted = restriction(listed, Date.now());
        if (restricted) return skip(restricted);

        const dates = [record(listed.translation).modificationDate, listed.modificationDate];
        // Both dates, because an edit to the text may move only the translation's.
        const revision = dates.some(Boolean) ? dates.map((date) => date ?? "").join("|") : null;
        if (revision && knownArtifacts[remoteId]?.revision === revision) {
          unchangedRemoteIds.push(remoteId);
          return;
        }
        const item = await readBody(id, language);
        if (!item) return skip("item_not_available");
        const translation = record(item.translation);
        if (typeof translation.language !== "string") {
          throw new Error("TOPdesk returned a knowledge item without its translation");
        }
        // Another language would be imported twice, under the wrong name.
        if (translation.language !== language) return skip("translation_not_available");
        const content = record(translation.content);
        // Wrapped so that entities are decoded even when the text holds no tag.
        const text = await normalizedApplicationText(
          [content.description, content.content]
            .filter(Boolean)
            .map((part) => `<div>${String(part)}</div>`)
            .join("\n")
        );
        if (!text) return skip("empty_item_content");
        const number = String(listed.number ?? id);
        artifacts.push({
          remoteId,
          title: String(content.title ?? "").trim() || `Knowledge item ${number}`,
          text,
          canonicalUrl: optionalTrustedUrl(
            String(
              (record(listed.visibility).publicKnowledgeItem === true && record(item.urls).public) ||
                record(item.urls).ssp ||
                ""
            ),
            [api.hostname]
          ),
          revision,
          updatedAt: isoDate(dates[0] ?? dates[1]),
          metadata: { number, language },
        });
      };

      /** Reads one claim's worth; returns where the next one starts, or null at the end. */
      const readClaim = async (): Promise<Record<string, unknown> | null> => {
        let pages = PROVIDER_PAGE_BUDGET;
        let start = Number(checkpoint.start ?? 0);
        /** The item before `start`, read again to notice a list that moved. */
        let previous = String(checkpoint.previous ?? "");
        for (
          let scopeIndex = Number(checkpoint.scopeIndex ?? 0);
          scopeIndex < languages.length;
          scopeIndex += 1, start = 0, previous = ""
        ) {
          for (let hasNext = true; hasNext; ) {
            if (pages <= 0) return { scopeIndex, start, previous };
            const page = await api.page(previous ? start - 1 : start, languages[scopeIndex]);
            pages -= 1;
            let { items } = page;
            if (previous) {
              // An item archived or deleted behind the cursor pulls unread ones
              // back over it. They are not gone, so nothing may be removed.
              if (items[0] && String(items[0].id) === previous) items = items.slice(1);
              else shifted = true;
            }
            for (const item of items) {
              if (bodies >= BODIES_PER_CLAIM) return { scopeIndex, start, previous };
              await readItem(item, languages[scopeIndex]);
              start += 1;
              previous = String(item.id);
            }
            hasNext = page.hasNext;
          }
        }
        return null;
      };

      const next = await readClaim();
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: next ? { scanStartedAt, shifted, ...next } : { syncedAt: new Date().toISOString() },
        continuationRequired: next !== null,
        completeSnapshotStartedAt: next || shifted ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },
  };
}
