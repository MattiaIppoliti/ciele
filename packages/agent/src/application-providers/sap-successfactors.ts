import { createHash, createPrivateKey, randomUUID, sign, type KeyObject } from "node:crypto";
import type { ApplicationScopeOption } from "@agent-hub/core";
import type {
  ApplicationArtifact,
  ApplicationConnector,
  ApplicationConnectorResult,
  ApplicationCredentials,
} from "../application-connectors";
import {
  ApplicationAccessDeniedError,
  ApplicationAuthorizationError,
  applicationCredentials,
  ApplicationHttpError,
  applicationJsonRequest,
  ApplicationRateLimitError,
  applicationRetryAfterMs,
  normalizedApplicationText,
  mayRestartScan,
  observeHttpClient,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
  trustedUrl,
  type ApplicationHttpClient,
} from "../application-provider-http";

const ITEMS_PER_PAGE = 20;
const ASSERTION_LIFETIME_MS = 5 * 60_000;
const CLOCK_SKEW_MS = 5 * 60_000;
/** Renewed this early, so a token never runs out inside a claim. */
const RENEWAL_MARGIN_MS = 10 * 60_000;

type Json = Record<string, unknown>;
type Skipped = NonNullable<ApplicationConnectorResult["skipped"]>;

const escapeXml = (value: string) =>
  value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * The form input is single line and SAP's own download mislabels its key, so
 * the PEM header and line breaks are ignored and the key bytes decide.
 */
function readPrivateKey(value: string): KeyObject {
  const pem = /-----BEGIN [A-Z ]*PRIVATE KEY-----([\s\S]*?)-----END/.exec(value);
  const key = Buffer.from((pem?.[1] ?? value).replace(/\s|\\n/g, ""), "base64");
  for (const type of ["pkcs8", "pkcs1"] as const) {
    try {
      const parsed = createPrivateKey({ key, format: "der", type });
      if (parsed.asymmetricKeyType === "rsa") return parsed;
    } catch {
      // Try the other encoding.
    }
  }
  throw new ApplicationAuthorizationError(
    "Enter the OAuth client's RSA private key, without a passphrase"
  );
}

/**
 * The assertion of SAP's "Generating a SAML Assertion", signed here so the key
 * never leaves. Every element is written in its exclusive canonical form
 * (sorted attributes, namespaces where used, no self-closing tags), so the
 * strings that are digested and signed are the ones SAP will canonicalize to.
 */
function samlAssertion(input: {
  username: string;
  clientId: string;
  tokenUrl: string;
  key: KeyObject;
}): string {
  const now = Date.now();
  const issued = new Date(now).toISOString();
  const notBefore = new Date(now - CLOCK_SKEW_MS).toISOString();
  const expires = new Date(now + ASSERTION_LIFETIME_MS).toISOString();
  const id = `_${randomUUID()}`;
  const clientId = escapeXml(input.clientId);
  const open =
    `<saml2:Assertion xmlns:saml2="urn:oasis:names:tc:SAML:2.0:assertion" ID="${id}" IssueInstant="${issued}" Version="2.0">` +
    `<saml2:Issuer>${clientId}</saml2:Issuer>`;
  const rest =
    `<saml2:Subject><saml2:NameID Format="urn:oasis:names:tc:SAML:1.1:nameid-format:unspecified">${escapeXml(input.username)}</saml2:NameID>` +
    `<saml2:SubjectConfirmation Method="urn:oasis:names:tc:SAML:2.0:cm:bearer">` +
    `<saml2:SubjectConfirmationData NotOnOrAfter="${expires}" Recipient="${input.tokenUrl}"></saml2:SubjectConfirmationData>` +
    `</saml2:SubjectConfirmation></saml2:Subject>` +
    `<saml2:Conditions NotBefore="${notBefore}" NotOnOrAfter="${expires}"><saml2:AudienceRestriction>` +
    `<saml2:Audience>www.successfactors.com</saml2:Audience></saml2:AudienceRestriction></saml2:Conditions>` +
    `<saml2:AuthnStatement AuthnInstant="${issued}" SessionIndex="${id}"><saml2:AuthnContext>` +
    `<saml2:AuthnContextClassRef>urn:oasis:names:tc:SAML:2.0:ac:classes:PasswordProtectedTransport</saml2:AuthnContextClassRef>` +
    `</saml2:AuthnContext></saml2:AuthnStatement>` +
    `<saml2:AttributeStatement><saml2:Attribute Name="api_key">` +
    `<saml2:AttributeValue xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance" xsi:type="xs:string">${clientId}</saml2:AttributeValue>` +
    `</saml2:Attribute></saml2:AttributeStatement></saml2:Assertion>`;
  const digest = createHash("sha256").update(open + rest).digest("base64");
  const exclusive = "http://www.w3.org/2001/10/xml-exc-c14n#";
  const signedInfo =
    `<ds:SignedInfo xmlns:ds="http://www.w3.org/2000/09/xmldsig#">` +
    `<ds:CanonicalizationMethod Algorithm="${exclusive}"></ds:CanonicalizationMethod>` +
    `<ds:SignatureMethod Algorithm="http://www.w3.org/2001/04/xmldsig-more#rsa-sha256"></ds:SignatureMethod>` +
    `<ds:Reference URI="#${id}"><ds:Transforms>` +
    `<ds:Transform Algorithm="http://www.w3.org/2000/09/xmldsig#enveloped-signature"></ds:Transform>` +
    // `xs` appears only inside an attribute value, which exclusive
    // canonicalization would otherwise drop.
    `<ds:Transform Algorithm="${exclusive}"><ec:InclusiveNamespaces xmlns:ec="${exclusive}" PrefixList="xs"></ec:InclusiveNamespaces></ds:Transform>` +
    `</ds:Transforms><ds:DigestMethod Algorithm="http://www.w3.org/2001/04/xmlenc#sha256"></ds:DigestMethod>` +
    `<ds:DigestValue>${digest}</ds:DigestValue></ds:Reference></ds:SignedInfo>`;
  const signature = sign("sha256", Buffer.from(signedInfo), input.key).toString("base64");
  const xml =
    `${open}<ds:Signature xmlns:ds="http://www.w3.org/2000/09/xmldsig#">${signedInfo}` +
    `<ds:SignatureValue>${signature}</ds:SignatureValue></ds:Signature>${rest}`;
  return Buffer.from(xml).toString("base64");
}

/**
 * SAP issues no refresh token. The private key is stored in that field because
 * it plays the same part, and so the sync service knows it may renew once
 * more when SAP ends a token early.
 */
async function openToken(
  connection: { sealedCredentials: string },
  client: ApplicationHttpClient,
  onRefreshed?: (credentials: ApplicationCredentials) => Promise<void>
): Promise<{ active: ApplicationCredentials; refreshed?: ApplicationCredentials }> {
  const current = applicationCredentials(connection);
  if (Date.parse(current.expiresAt ?? "") > Date.now() + RENEWAL_MARGIN_MS) {
    return { active: current };
  }
  const { baseUrl, username, clientId, tenantId, refreshToken: privateKey } = current;
  if (!baseUrl || !username || !clientId || !tenantId || !privateKey) {
    throw new ApplicationAuthorizationError("SAP SuccessFactors must be connected again");
  }
  const { origin, hostname } = new URL(baseUrl);
  const tokenUrl = trustedUrl(`${origin}/oauth/token`, [hostname]);
  const response = await client(tokenUrl, {
    method: "POST",
    headers: {
      accept: "application/json",
      "content-type": "application/x-www-form-urlencoded",
    },
    body: new URLSearchParams({
      company_id: tenantId,
      client_id: clientId,
      grant_type: "urn:ietf:params:oauth:grant-type:saml2-bearer",
      assertion: samlAssertion({ username, clientId, tokenUrl, key: readPrivateKey(privateKey) }),
    }).toString(),
  });
  if (response.status === 429) {
    throw new ApplicationRateLimitError(applicationRetryAfterMs(response.headers));
  }
  if (response.status >= 500) {
    throw new Error(`SAP SuccessFactors token request returned HTTP ${response.status}`);
  }
  if (!response.ok) {
    throw new ApplicationAuthorizationError(
      "SAP SuccessFactors refused the sign-in. Check the company ID, API user, OAuth client and private key"
    );
  }
  const token = JSON.parse(response.text) as Json;
  const lifetime = Number(token.expires_in);
  if (typeof token.access_token !== "string" || !token.access_token || !(lifetime > 0)) {
    throw new Error("SAP SuccessFactors returned no access token");
  }
  const refreshed: ApplicationCredentials = {
    ...current,
    accessToken: token.access_token,
    expiresAt: new Date(Date.now() + lifetime * 1000).toISOString(),
  };
  await onRefreshed?.(refreshed);
  return { active: refreshed, refreshed };
}

/** OData V2 JSON dates: `/Date(1495827345000+0000)/`, always in UTC milliseconds. */
function odataTime(value: unknown): number | null {
  const match = /^\/Date\((-?\d+)/.exec(String(value ?? ""));
  return match ? Number(match[1]) : null;
}

function isoTime(value: unknown): string | null {
  const time = odataTime(value);
  return time === null ? null : new Date(time).toISOString();
}

function results(value: unknown): Json[] {
  const items = (value as Json | null | undefined)?.results;
  if (!Array.isArray(items)) throw new Error("SAP SuccessFactors returned an unexpected list");
  return items as Json[];
}

const text = (value: unknown) => String(value ?? "").trim();

/** Wrapped so that entities are decoded even when the text holds no tag. */
const plain = (...parts: unknown[]) =>
  normalizedApplicationText(
    parts.filter((part) => text(part)).map((part) => `<div>${text(part)}</div>`).join("\n")
  );

interface Item {
  remoteId: string;
  title: string;
  /** Lines that describe the item, kept only when it also has a body. */
  facts?: Array<[label: string, value: unknown]>;
  body: string;
  updatedAt: string | null;
  metadata: Json;
}

interface Catalogue {
  label: string;
  entity: string;
  query: Record<string, string>;
  /** What one record publishes, or the reason it must not be in knowledge. */
  read(record: Json): Promise<Item[] | { remoteId: string; reason: string }>;
}

/** Success, Updated and Repost_Success; the API filters by number and answers by name. */
const LIVE_POSTING_FILTER = "(postingStatus eq 1 or postingStatus eq 2 or postingStatus eq 6)";
const LIVE_POSTING_STATUSES = new Set(["success", "updated", "repost_success", "1", "2", "6"]);

function postings(board: "_external" | "_internal", label: string): Catalogue {
  const external = board === "_external";
  return {
    label,
    entity: "JobRequisitionPosting",
    query: {
      $filter: `boardId eq '${board}' and ${LIVE_POSTING_FILTER}`,
      $orderby: "jobPostingId",
      $expand: "jobRequisition/jobReqLocale",
      // Named one by one: a requisition also carries salaries and hiring staff.
      $select:
        "jobPostingId,jobReqId,boardId,postingStatus,postStartDate,postEndDate,lastModifiedDateTime,jobRequisition/jobReqLocale",
    },
    async read(record) {
      const requisitionId = text(record.jobReqId);
      const start = odataTime(record.postStartDate);
      const end = odataTime(record.postEndDate);
      const live =
        record.boardId === board &&
        LIVE_POSTING_STATUSES.has(text(record.postingStatus).toLowerCase()) &&
        (start === null || start <= Date.now()) &&
        (end === null || end > Date.now());
      if (!live) return { remoteId: `posting:${text(record.jobPostingId)}`, reason: "posting_not_live" };
      const locales = results((record.jobRequisition as Json | null)?.jobReqLocale);
      return Promise.all(
        locales.map(async (locale) => ({
          remoteId: `posting:${text(record.jobPostingId)}:${text(locale.locale)}`,
          title:
            text(external ? locale.externalTitle : locale.jobTitle) || `Job posting ${requisitionId}`,
          facts: [["Requisition ID", requisitionId]] as Item["facts"],
          body: external
            ? await plain(locale.extJobDescHeader, locale.externalJobDescription, locale.extJobDescFooter)
            : await plain(locale.intJobDescHeader, locale.jobDescription, locale.intJobDescFooter),
          updatedAt: isoTime(record.lastModifiedDateTime),
          metadata: { requisitionId, locale: text(locale.locale), board },
        }))
      );
    },
  };
}

const CATALOGUES: Record<string, Catalogue> = {
  "postings:external": postings("_external", "Job postings on the external career site"),
  "postings:internal": postings("_internal", "Job postings on the internal career site (employees only)"),
  job_classifications: {
    label: "Job classifications",
    entity: "FOJobCode",
    query: {
      $filter: "status eq 'A'",
      $orderby: "externalCode",
      $select: "externalCode,startDate,name,description,status,lastModifiedDateTime",
    },
    async read(record) {
      const code = text(record.externalCode);
      const remoteId = `job_classification:${code}`;
      if (record.status !== "A") return { remoteId, reason: "job_classification_inactive" };
      return [
        {
          remoteId,
          title: text(record.name) || code,
          facts: [["Job code", code]],
          body: await plain(record.description),
          updatedAt: isoTime(record.lastModifiedDateTime),
          metadata: { jobCode: code },
        },
      ];
    },
  },
  competencies: {
    label: "Competencies",
    entity: "CompetencyEntity",
    query: { $filter: "status eq 'A'", $orderby: "externalCode" },
    async read(record) {
      const code = text(record.externalCode);
      const remoteId = `competency:${code}`;
      if (record.status !== "A") return { remoteId, reason: "competency_inactive" };
      const localized = (field: string) =>
        text(record[`${field}_localized`]) || text(record[`${field}_defaultValue`]);
      return [
        {
          remoteId,
          title: localized("name") || code,
          facts: [
            ["Library", localized("libName")],
            ["Category", localized("category")],
          ],
          body: await plain(localized("description")),
          updatedAt: isoTime(record.lastModifiedDateTime),
          metadata: { competencyCode: code },
        },
      ];
    },
  },
};

function successFactorsApi(client: ApplicationHttpClient, credentials: ApplicationCredentials) {
  if (!credentials.baseUrl) throw new Error("SAP SuccessFactors API server is missing");
  const { origin, hostname } = new URL(credentials.baseUrl);
  const get = (path: string) =>
    applicationJsonRequest<{ d?: Json }>(client, `${origin}${path}`, credentials.accessToken, [
      hostname,
    ]);
  const firstPage = (catalogue: Catalogue, paging: Record<string, string>) =>
    `/odata/v2/${catalogue.entity}?${new URLSearchParams({ $format: "json", ...catalogue.query, ...paging })}`;
  return {
    probe: async (catalogue: Catalogue) =>
      results((await get(firstPage(catalogue, { $top: "1" }))).d),
    // A snapshot page set neither repeats nor loses records while they change.
    start: (catalogue: Catalogue) =>
      firstPage(catalogue, { paging: "snapshot", customPageSize: String(ITEMS_PER_PAGE) }),
    async page(path: string) {
      const { d } = await get(path);
      const items = results(d);
      if (!d?.__next) return { items, next: null };
      // Only the path of the link is followed, on the host the admin entered.
      const link = new URL(String(d.__next));
      if (!link.pathname.startsWith("/odata/v2/")) {
        throw new Error("SAP SuccessFactors returned an unexpected next page");
      }
      return { items, next: `${link.pathname}${link.search}` };
    },
  };
}

const hasStatus = (error: unknown, ...statuses: number[]) =>
  error instanceof ApplicationHttpError && statuses.includes(error.status);

export function sapSuccessFactorsConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "sap_successfactors",
    /** The catalogues are fixed; what varies is which of them the API user may read. */
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const token = await openToken(connection, baseClient, onCredentialsRefreshed);
      const api = successFactorsApi(baseClient, token.active);
      const scopes: ApplicationScopeOption[] = [];
      for (const [id, catalogue] of Object.entries(CATALOGUES)) {
        try {
          await api.probe(catalogue);
        } catch (error) {
          // 400 and 404 are how a module that is not switched on answers.
          if (error instanceof ApplicationAccessDeniedError || hasStatus(error, 400, 404)) continue;
          throw error;
        }
        scopes.push({ id, label: catalogue.label, kind: "database", parentId: null, metadata: {} });
      }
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
      const token = await openToken(connection, observed.client, onCredentialsRefreshed);
      const api = successFactorsApi(observed.client, token.active);
      const scopes = selectedApplicationScopes(applicationImport);
      const { checkpoint } = applicationImport;
      const scanStartedAt = String(
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString()
      );
      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: Skipped = [];

      const readRecord = async (catalogue: Catalogue, record: Json) => {
        const items = await catalogue.read(record);
        if (!Array.isArray(items)) {
          skipped.push(items);
          return;
        }
        for (const { remoteId, title, facts = [], body, updatedAt, metadata } of items) {
          if (!body) {
            skipped.push({ remoteId, reason: "empty_description" });
            continue;
          }
          const lines = facts.flatMap(([label, value]) => (value ? [`${label}: ${value}`] : []));
          const content = [lines.join("\n"), body].filter(Boolean).join("\n\n");
          // The list already carries the whole text, and not every entity
          // answers a modification date, so the content is its own revision.
          const revision = createHash("sha256").update(`${title}\n${content}`).digest("hex");
          if (knownArtifacts[remoteId]?.revision === revision) {
            unchangedRemoteIds.push(remoteId);
            continue;
          }
          artifacts.push({
            remoteId,
            title,
            text: content,
            // Career sites live on hosts the API does not name.
            canonicalUrl: null,
            revision,
            updatedAt,
            metadata,
          });
        }
      };

      let scopeIndex = Number(checkpoint.scopeIndex ?? 0);
      let path = checkpoint.path ? String(checkpoint.path) : null;
      let restartedAt = checkpoint.restartedAt ? String(checkpoint.restartedAt) : null;
      let scopesRead = Number(checkpoint.scopesRead ?? 0);
      let budget = PROVIDER_PAGE_BUDGET;
      while (scopeIndex < scopes.length && budget > 0) {
        const catalogue = CATALOGUES[scopes[scopeIndex].id];
        if (!catalogue) throw new Error("Unknown SAP SuccessFactors selection");
        budget -= 1;
        let page: Awaited<ReturnType<typeof api.page>>;
        try {
          page = await api.page(path ?? api.start(catalogue));
        } catch (error) {
          // SAP drops a snapshot after a day: read this catalogue again.
          if (path && mayRestartScan(restartedAt) && hasStatus(error, 400, 404, 410)) {
            path = null;
            restartedAt = new Date().toISOString();
            continue;
          }
          const gone = error instanceof ApplicationAccessDeniedError || hasStatus(error, 404);
          if (path || !gone) throw error;
          // Every catalogue refused is a lost permission, not empty knowledge.
          if (scopeIndex === scopes.length - 1 && scopesRead === 0) throw error;
          skipped.push({ remoteId: scopes[scopeIndex].id, reason: "scope_not_available" });
          scopeIndex += 1;
          continue;
        }
        for (const record of page.items) await readRecord(catalogue, record);
        path = page.next;
        if (path) continue;
        scopeIndex += 1;
        scopesRead += 1;
        restartedAt = null;
      }

      const continuationRequired = scopeIndex < scopes.length;
      return {
        artifacts,
        unchangedRemoteIds,
        skipped,
        checkpoint: continuationRequired
          ? { scanStartedAt, scopeIndex, scopesRead, ...(restartedAt ? { restartedAt } : {}), ...(path ? { path } : {}) }
          : { syncedAt: new Date().toISOString() },
        continuationRequired,
        completeSnapshotStartedAt: continuationRequired ? undefined : scanStartedAt,
        refreshedCredentials: token.refreshed,
        metrics: observed.metrics(),
      };
    },
  };
}
