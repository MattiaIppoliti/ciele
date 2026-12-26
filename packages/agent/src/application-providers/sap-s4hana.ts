import { createHash } from "node:crypto";
import type { ApplicationScopeOption } from "@agent-hub/core";
import type {
  ApplicationArtifact,
  ApplicationConnector,
  ApplicationConnectorResult,
  ApplicationCredentials,
} from "../application-connectors";
import {
  applicationJsonRequest,
  isApplicationHttpStatus,
  observeHttpClient,
  openApplicationToken,
  optionalTrustedUrl,
  PROVIDER_PAGE_BUDGET,
  selectedApplicationScopes,
  type ApplicationHttpClient,
} from "../application-provider-http";

const ODATA = "/sap/opu/odata4/sap";
const PRODUCT = `${ODATA}/api_product/srvd_a2x/sap/product/0003/Product`;
const PRODUCT_TYPE = `${ODATA}/api_producttype/srvd_a2x/sap/producttype/0001/ProductType`;
const GROUP_SERVICE = `${ODATA}/api_productgroup_2/srvd_a2x/sap`;
const PRODUCT_GROUP = `${GROUP_SERVICE}/productgroup/0001/ProductGroup`;
/** SAP's page lists the texts under the service above, its sample URL under one of their own. */
const PRODUCT_GROUP_TEXTS = ["productgroup", "productgrouptext"].map(
  (service) => `${GROUP_SERVICE}/${service}/0001/ProductGroupText`
);

const MAX_SCOPE_OPTIONS = 500;
/** Enough for 500 product groups named in every language SAP ships. */
const MAX_GROUP_TEXTS = 20_000;
const MAX_GROUPS = 20_000;
const LIST_PAGE = 1_000;
const PRODUCTS_PER_PAGE = 100;
/** Products whose texts travel in one response. */
const TEXTS_PER_REQUEST = 25;
/** A claim stops after the page that reaches this many changed products. */
const ARTIFACTS_PER_CLAIM = 100;

type Row = Record<string, unknown>;

const field = (row: Row, name: string) => String(row[name] ?? "").trim();
const literal = (value: string) => `'${value.replaceAll("'", "''")}'`;

/** An absent list means the answer is not what was asked for, never that there is nothing. */
function rows(value: Row, name: string): Row[] {
  const list = value[name];
  if (!Array.isArray(list)) throw new Error(`SAP returned an unexpected answer (${name} missing)`);
  return list as Row[];
}

function sapApi(client: ApplicationHttpClient, credentials: ApplicationCredentials) {
  if (!credentials.baseUrl) throw new Error("SAP S/4HANA address is missing");
  const { origin, hostname } = new URL(credentials.baseUrl);
  const authorization = `Basic ${Buffer.from(
    `${credentials.username ?? ""}:${credentials.password ?? ""}`
  ).toString("base64")}`;

  async function read(path: string, options: Record<string, string | number>) {
    // Not URLSearchParams: it writes a space as "+", which OData does not define.
    const query = Object.entries(options)
      .map(([name, value]) => `$${name}=${encodeURIComponent(value)}`)
      .join("&");
    const body = await applicationJsonRequest<Row>(
      client,
      `${origin}${path}?${query}`,
      credentials.accessToken,
      [hostname],
      { authorization }
    );
    return { items: rows(body, "value"), cutShort: Boolean(body["@odata.nextLink"]) };
  }

  async function readAll(path: string, orderby: string, limit: number) {
    const all: Row[] = [];
    while (all.length < limit) {
      const { items, cutShort } = await read(path, {
        orderby,
        top: LIST_PAGE,
        ...(all.length ? { skip: all.length } : {}),
      });
      all.push(...items);
      if (!items.length || (!cutShort && items.length < LIST_PAGE)) break;
    }
    return all;
  }

  return { hostname, read, readAll };
}

const TEXT_KEYS = "TextObjectType,Language,ProdLongTxtLastChangedDateTime";

/** Every column is named, so user names, prices and internal comments are never requested. */
function productQuery(withTexts: boolean) {
  const longText = `($select=${TEXT_KEYS}${withTexts ? ",ProductLongText" : ""})`;
  const salesText = `($select=${TEXT_KEYS}${withTexts ? ",ProductSalesDeliveryText" : ""})`;
  return {
    select:
      "Product,ProductType,ProductGroup,IsMarkedForDeletion,AuthorizationGroup,SizeOrDimensionText,IndustryStandardName,LastChangeDateTime",
    expand: [
      "_ProductDescription($select=Language,ProductDescription)",
      `_ProductBasicText${longText}`,
      `_ProductPurchaseOrderText${longText}`,
      `_ProductSalesDelivery($select=ProductSalesOrg,ProductDistributionChnl;$expand=_ProductSalesDeliveryText${salesText})`,
    ].join(","),
  };
}

function productTexts(product: Row) {
  const of = (kind: string, list: Row[], body = "ProductLongText", area = "") =>
    list.map((row) => ({
      kind,
      language: field(row, "Language"),
      body: field(row, body),
      stamp: [
        kind,
        area,
        field(row, "TextObjectType"),
        field(row, "Language"),
        field(row, "ProdLongTxtLastChangedDateTime"),
      ].join("|"),
    }));
  return [
    ...of("Basic data text", rows(product, "_ProductBasicText")),
    ...rows(product, "_ProductSalesDelivery").flatMap((sales) =>
      of(
        "Sales text",
        rows(sales, "_ProductSalesDeliveryText"),
        "ProductSalesDeliveryText",
        `${field(sales, "ProductSalesOrg")}/${field(sales, "ProductDistributionChnl")}`
      )
    ),
    ...of("Purchase order text", rows(product, "_ProductPurchaseOrderText")),
  ];
}

function productDescriptions(product: Row) {
  return rows(product, "_ProductDescription")
    .map((row) => ({ language: field(row, "Language"), body: field(row, "ProductDescription") }))
    .filter(({ body }) => body);
}

const byLanguage = (a: string, b: string) =>
  Number(b === "EN") - Number(a === "EN") || (a < b ? -1 : a > b ? 1 : 0);

/** Covers the timestamps of the long texts, which SAP keeps apart from the product's own. */
function productRevision(product: Row): string {
  const parts = [
    field(product, "LastChangeDateTime"),
    field(product, "SizeOrDimensionText"),
    field(product, "IndustryStandardName"),
    ...productDescriptions(product)
      .map(({ language, body }) => `${language}|${body}`)
      .sort(),
    ...productTexts(product)
      .map(({ stamp }) => stamp)
      .sort(),
  ];
  return createHash("sha256").update(JSON.stringify(parts)).digest("hex");
}

/** Null when nothing was written about the product in any language. */
function productArtifact(product: Row, revision: string, hostname: string): ApplicationArtifact | null {
  const remoteId = field(product, "Product");
  const descriptions = productDescriptions(product).sort((a, b) =>
    byLanguage(a.language, b.language)
  );
  const texts = productTexts(product).filter(({ body }) => body);
  const languages = [
    ...new Set([...descriptions, ...texts].map(({ language }) => language)),
  ].sort(byLanguage);
  if (!languages.length) return null;
  const size = field(product, "SizeOrDimensionText");
  const standard = field(product, "IndustryStandardName");
  const sections = [
    `Product number: ${remoteId}`,
    ...(size ? [`Size or dimensions: ${size}`] : []),
    ...(standard ? [`Industry standard description: ${standard}`] : []),
  ];
  for (const language of languages) {
    sections.push(`## ${language}`);
    sections.push(
      ...descriptions.filter((item) => item.language === language).map(({ body }) => body)
    );
    for (const kind of new Set(texts.map((item) => item.kind))) {
      // Sales areas usually repeat the same text.
      const bodies = new Set(
        texts.flatMap((item) => (item.kind === kind && item.language === language ? [item.body] : []))
      );
      if (bodies.size) sections.push(`### ${kind}`, ...bodies);
    }
  }
  // People open the host without "-api", which answers only integrations.
  const uiHost = hostname.replace("-api.", ".");
  return {
    remoteId,
    title: descriptions.length ? `${descriptions[0].body} (${remoteId})` : `Product ${remoteId}`,
    text: sections.join("\n\n"),
    canonicalUrl: optionalTrustedUrl(
      `https://${uiHost}/ui#Material-manage?Product=${encodeURIComponent(remoteId)}`,
      [uiHost]
    ),
    revision,
    updatedAt: field(product, "LastChangeDateTime") || null,
    metadata: {
      productType: field(product, "ProductType"),
      productGroup: field(product, "ProductGroup"),
    },
  };
}

export function sapS4HanaConnector(baseClient: ApplicationHttpClient): ApplicationConnector {
  return {
    provider: "sap_s4hana",
    async discoverScopes({ connection, onCredentialsRefreshed }) {
      const token = await openApplicationToken(
        "sap_s4hana",
        connection,
        baseClient,
        onCredentialsRefreshed
      );
      const api = sapApi(baseClient, token.active);
      const option = (
        kind: "type" | "group",
        value: string,
        name: string
      ): ApplicationScopeOption => ({
        id: `product_${kind}:${encodeURIComponent(value)}`,
        label: `Product ${kind} / ${name ? `${name} (${value})` : value}`,
        kind: "category",
        parentId: null,
        metadata: kind === "type" ? { productType: value } : { productGroup: value },
      });

      const types = await api.readAll(PRODUCT_TYPE, "ProductType", MAX_SCOPE_OPTIONS);
      const groups = await api.readAll(PRODUCT_GROUP, "ProductGroup", MAX_SCOPE_OPTIONS);
      let groupTexts: Row[] = [];
      for (const path of PRODUCT_GROUP_TEXTS) {
        try {
          groupTexts = await api.readAll(path, "ProductGroup,Language", MAX_GROUP_TEXTS);
          break;
        } catch (error) {
          // Without names the codes still identify the groups.
          if (!isApplicationHttpStatus(error, 404)) throw error;
        }
      }
      const names = new Map<string, string>();
      for (const text of groupTexts) {
        const id = field(text, "ProductGroup");
        const name = field(text, "ProductGroupName") || field(text, "ProductGroupText");
        if (name && (!names.has(id) || field(text, "Language") === "EN")) names.set(id, name);
      }
      return {
        scopes: [
          ...types.map((type) =>
            option("type", field(type, "ProductType"), field(type, "ProductTypeName"))
          ),
          ...groups
            .filter((group) => !field(group, "AuthorizationGroup"))
            .map((group) => {
              const id = field(group, "ProductGroup");
              return option("group", id, names.get(id) ?? "");
            }),
        ].slice(0, MAX_SCOPE_OPTIONS),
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
        "sap_s4hana",
        connection,
        observed.client,
        onCredentialsRefreshed
      );
      const api = sapApi(observed.client, token.active);
      const scopes = selectedApplicationScopes(applicationImport).map(({ metadata }) =>
        metadata.productType === undefined
          ? { column: "ProductGroup", value: String(metadata.productGroup) }
          : { column: "ProductType", value: String(metadata.productType) }
      );
      const { checkpoint } = applicationImport;
      const scanStartedAt = String(
        checkpoint.scanStartedAt ?? syncStartedAt ?? new Date().toISOString()
      );
      const artifacts: ApplicationArtifact[] = [];
      const unchangedRemoteIds: string[] = [];
      const skipped: NonNullable<ApplicationConnectorResult["skipped"]> = [];

      // A product inherits the restriction its group has now, not the one it had
      // when the group was selected.
      const restrictedGroups = new Set(
        (await api.readAll(PRODUCT_GROUP, "ProductGroup", MAX_GROUPS))
          .filter((group) => field(group, "AuthorizationGroup"))
          .map((group) => field(group, "ProductGroup"))
      );

      const readPage = async (products: Row[]) => {
        const changed = new Map<string, string>();
        for (const product of products) {
          const remoteId = field(product, "Product");
          const revision = productRevision(product);
          if (product.IsMarkedForDeletion) {
            skipped.push({ remoteId, reason: "product_marked_for_deletion" });
          } else if (
            field(product, "AuthorizationGroup") ||
            restrictedGroups.has(field(product, "ProductGroup"))
          ) {
            skipped.push({ remoteId, reason: "product_restricted_by_authorization_group" });
          } else if (knownArtifacts[remoteId]?.revision === revision) {
            unchangedRemoteIds.push(remoteId);
          } else {
            changed.set(remoteId, revision);
          }
        }
        const ids = [...changed.keys()];
        for (let start = 0; start < ids.length; start += TEXTS_PER_REQUEST) {
          const { items, cutShort } = await api.read(PRODUCT, {
            ...productQuery(true),
            filter: ids
              .slice(start, start + TEXTS_PER_REQUEST)
              .map((id) => `Product eq ${literal(id)}`)
              .join(" or "),
            top: TEXTS_PER_REQUEST,
          });
          if (cutShort) throw new Error("SAP returned an unexpected answer (texts cut short)");
          for (const product of items) {
            const remoteId = field(product, "Product");
            const artifact = productArtifact(product, changed.get(remoteId) ?? "", api.hostname);
            if (artifact) artifacts.push(artifact);
            else skipped.push({ remoteId, reason: "empty_product_text" });
          }
        }
      };

      /** Reads one claim's worth; returns where the next one starts, or null at the end. */
      const readClaim = async (): Promise<Record<string, unknown> | null> => {
        let after = checkpoint.after === undefined ? null : String(checkpoint.after);
        let pages = 0;
        for (
          let scopeIndex = Number(checkpoint.scopeIndex ?? 0);
          scopeIndex < scopes.length;
          scopeIndex += 1
        ) {
          const { column, value } = scopes[scopeIndex];
          for (let hasNext = true; hasNext; ) {
            if (pages >= PROVIDER_PAGE_BUDGET || artifacts.length >= ARTIFACTS_PER_CLAIM) {
              return { scopeIndex, ...(after === null ? {} : { after }) };
            }
            // By key, not $skip: products created or deleted between claims shift no page.
            const { items, cutShort } = await api.read(PRODUCT, {
              ...productQuery(false),
              filter:
                `${column} eq ${literal(value)}` +
                (after === null ? "" : ` and Product gt ${literal(after)}`),
              orderby: "Product",
              top: PRODUCTS_PER_PAGE,
            });
            pages += 1;
            // A product of two selected scopes belongs to the first.
            const earlier = scopes.slice(0, scopeIndex);
            await readPage(
              items.filter(
                (item) => !earlier.some((scope) => field(item, scope.column) === scope.value)
              )
            );
            hasNext = items.length > 0 && (cutShort || items.length >= PRODUCTS_PER_PAGE);
            if (hasNext) {
              const last = field(items[items.length - 1], "Product");
              if (last === after) throw new Error("SAP returned the same page of products twice");
              after = last;
            }
          }
          after = null;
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
