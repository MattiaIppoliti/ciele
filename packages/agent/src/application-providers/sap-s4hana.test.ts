import { describe, expect, it } from "vitest";
import type { SelectedApplicationScope } from "@agent-hub/core";
import type { ApplicationConnectorResult } from "../application-connectors";
import { ApplicationAuthorizationError } from "../application-provider-http";
import { sapS4HanaConnector } from "./sap-s4hana";
import {
  fakeConnection,
  fakeHttpClient,
  fakeImport,
  fakeResponse,
  type FakeRequest,
} from "./testing";

const HOST = "https://my300000-api.s4hana.cloud.sap";
const connection = fakeConnection("sap_s4hana", {
  accessToken: "secret",
  username: "CIELE",
  password: "secret",
  expiresAt: undefined,
  baseUrl: HOST,
});
const NOW = "2026-12-26T00:00:00.000Z";

interface Text {
  Language: string;
  body: string;
  changed?: string;
  org?: string;
}
interface Product {
  id: string;
  group?: string;
  type?: string;
  changed?: string;
  descriptions?: Record<string, string>;
  basic?: Text[];
  purchase?: Text[];
  sales?: Text[];
  extra?: Record<string, unknown>;
}

const longText = (type: string, bodyField: string, withBody: boolean) => (text: Text) => ({
  TextObjectType: type,
  Language: text.Language,
  ProdLongTxtLastChangedDateTime: text.changed ?? "2026-01-01T00:00:00Z",
  ...(withBody ? { [bodyField]: text.body } : {}),
});

/** One `Product` row as version 0003 of API_PRODUCT returns it under `$select` and `$expand`. */
function row(product: Product, withBody: boolean) {
  return {
    "@odata.etag": 'W/"SADL-202107211113230000000C~20210721111323.0000000"',
    Product: product.id,
    ProductType: product.type ?? "FERT",
    ProductGroup: product.group ?? "L001",
    IsMarkedForDeletion: false,
    AuthorizationGroup: "",
    SizeOrDimensionText: "",
    IndustryStandardName: "",
    LastChangeDateTime: product.changed ?? "2026-01-01T00:00:00Z",
    ...product.extra,
    _ProductDescription: Object.entries(product.descriptions ?? { EN: `Item ${product.id}` }).map(
      ([Language, ProductDescription]) => ({ Language, ProductDescription })
    ),
    _ProductBasicText: (product.basic ?? []).map(longText("GRUN", "ProductLongText", withBody)),
    _ProductPurchaseOrderText: (product.purchase ?? []).map(
      longText("BEST", "ProductLongText", withBody)
    ),
    _ProductSalesDelivery: (product.sales ?? []).map((text) => ({
      ProductSalesOrg: text.org ?? "1010",
      ProductDistributionChnl: "10",
      _ProductSalesDeliveryText: [longText("0001", "ProductSalesDeliveryText", withBody)(text)],
    })),
  };
}

/** Evaluates the filters the Connector sends, in key order, like the service. */
function system(products: Product[], restrictedGroups: string[] = []) {
  return ({ url }: FakeRequest) => {
    expect(url.origin).toBe(HOST);
    if (url.pathname.endsWith("/ProductGroup")) {
      return fakeResponse({
        value: ["L001", ...restrictedGroups].map((id) => ({
          ProductGroup: id,
          AuthorizationGroup: restrictedGroups.includes(id) ? "RD" : "",
        })),
      });
    }
    expect(url.pathname).toBe("/sap/opu/odata4/sap/api_product/srvd_a2x/sap/product/0003/Product");
    const filter = url.searchParams.get("$filter")!;
    const literal = (match: RegExpExecArray | null) => match?.[1].replaceAll("''", "'");
    const wanted = [...filter.matchAll(/Product eq '((?:[^']|'')*)'/g)].map((m) => m[1]);
    const group = literal(/ProductGroup eq '((?:[^']|'')*)'/.exec(filter));
    const type = literal(/ProductType eq '((?:[^']|'')*)'/.exec(filter));
    const after = literal(/Product gt '((?:[^']|'')*)'/.exec(filter)) ?? "";
    const found = products
      .filter((product) =>
        wanted.length
          ? wanted.includes(product.id)
          : (group === undefined || (product.group ?? "L001") === group) &&
            (type === undefined || (product.type ?? "FERT") === type) &&
            product.id > after
      )
      .sort((a, b) => (a.id < b.id ? -1 : 1))
      .slice(0, Number(url.searchParams.get("$top")));
    return fakeResponse({
      "@odata.context": "$metadata#Product",
      value: found.map((product) => row(product, wanted.length > 0)),
    });
  };
}

const group = (value: string): SelectedApplicationScope => ({
  id: `product_group:${value}`,
  label: value,
  kind: "category",
  metadata: { productGroup: value },
});
const type = (value: string): SelectedApplicationScope => ({
  id: `product_type:${value}`,
  label: value,
  kind: "category",
  metadata: { productType: value },
});

type Known = Record<string, { revision: string | null; contentHash: string }>;

function sync(
  handler: (request: FakeRequest) => ReturnType<typeof fakeResponse>,
  scopes = [group("L001")],
  checkpoint: Record<string, unknown> = {},
  knownArtifacts: Known = {}
) {
  const http = fakeHttpClient(handler);
  return {
    requests: http.requests,
    result: sapS4HanaConnector(http.client).synchronize({
      connection,
      applicationImport: fakeImport(scopes, checkpoint),
      syncStartedAt: NOW,
      knownArtifacts,
    }),
  };
}

const known = (result: ApplicationConnectorResult): Known =>
  Object.fromEntries(
    result.artifacts.map(({ remoteId, revision }) => [remoteId, { revision, contentHash: "x" }])
  );

describe("sap s/4hana discovery", () => {
  const texts = [
    { ProductGroup: "A,1", Language: "IT", ProductGroupName: "Bici", ProductGroupText: "" },
    { ProductGroup: "L001", Language: "DE", ProductGroupName: "Handel", ProductGroupText: "" },
    { ProductGroup: "L001", Language: "EN", ProductGroupName: "Trading", ProductGroupText: "" },
  ];
  const services =
    (textPath: string) =>
    ({ url }: FakeRequest) => {
      const skip = Number(url.searchParams.get("$skip") ?? 0);
      if (url.pathname.endsWith("/producttype/0001/ProductType")) {
        return fakeResponse({
          value: [
            { ProductType: "ERSA", ProductTypeName: "", ProductTypeGroupCode: "" },
            { ProductType: "FERT", ProductTypeName: "Finished Product", ProductTypeGroupCode: "1" },
          ],
        });
      }
      if (url.pathname.endsWith("/productgroup/0001/ProductGroup")) {
        // Cut short by the server, so only the next link says there is more.
        return skip === 0
          ? fakeResponse({
              value: [{ ProductGroup: "A,1" }, { ProductGroup: "B", AuthorizationGroup: "HR" }],
              "@odata.nextLink": "ProductGroup?$skiptoken=2",
            })
          : fakeResponse({ value: [{ ProductGroup: "L001" }, { ProductGroup: "Z9" }] });
      }
      return url.pathname.endsWith(textPath)
        ? fakeResponse({ value: texts })
        : fakeResponse({ error: { code: "/IWBEP/CM_V4_COS/020" } }, 404);
    };

  it.each(["/productgroup/0001/ProductGroupText", "/productgrouptext/0001/ProductGroupText"])(
    "lists product types and groups across pages, named from %s",
    async (textPath) => {
      const http = fakeHttpClient(services(textPath));
      const { scopes } = await sapS4HanaConnector(http.client).discoverScopes({ connection });
      expect(scopes.map(({ id, label, metadata }) => [id, label, metadata])).toEqual([
        ["product_type:ERSA", "Product type / ERSA", { productType: "ERSA" }],
        ["product_type:FERT", "Product type / Finished Product (FERT)", { productType: "FERT" }],
        ["product_group:A%2C1", "Product group / Bici (A,1)", { productGroup: "A,1" }],
        ["product_group:L001", "Product group / Trading (L001)", { productGroup: "L001" }],
        ["product_group:Z9", "Product group / Z9", { productGroup: "Z9" }],
      ]);
      expect(http.requests[0].headers.authorization).toBe(
        `Basic ${Buffer.from("CIELE:secret").toString("base64")}`
      );
    }
  );

  it("fails on an answer that is not a list", async () => {
    const http = fakeHttpClient(() => fakeResponse({ d: { results: [] } }));
    await expect(
      sapS4HanaConnector(http.client).discoverScopes({ connection })
    ).rejects.toThrow(/unexpected/);
  });
});

describe("sap s/4hana sync", () => {
  it("imports descriptions and texts of every language, English first", async () => {
    const { requests, result } = sync(
      system([
        {
          id: "TG11",
          descriptions: { DE: "Handelsware 11", EN: "Trading good 11" },
          basic: [{ Language: "EN", body: "Keep dry.\nMax load < 5 kg & rising." }],
          purchase: [{ Language: "DE", body: "Bitte verpackt liefern." }],
          sales: [
            { Language: "EN", body: "Two-year warranty.", org: "1010" },
            { Language: "EN", body: "Two-year warranty.", org: "1710" },
            { Language: "EN", body: " ", org: "2010" },
          ],
          extra: { SizeOrDimensionText: "10x20 cm" },
        },
      ])
    );
    const outcome = await result;
    expect(outcome.artifacts).toEqual([
      {
        remoteId: "TG11",
        title: "Trading good 11 (TG11)",
        text: [
          "Product number: TG11",
          "Size or dimensions: 10x20 cm",
          "## EN",
          "Trading good 11",
          "### Basic data text",
          "Keep dry.\nMax load < 5 kg & rising.",
          "### Sales text",
          "Two-year warranty.",
          "## DE",
          "Handelsware 11",
          "### Purchase order text",
          "Bitte verpackt liefern.",
        ].join("\n\n"),
        canonicalUrl: "https://my300000.s4hana.cloud.sap/ui#Material-manage?Product=TG11",
        revision: expect.any(String),
        updatedAt: "2026-01-01T00:00:00Z",
        metadata: { productType: "FERT", productGroup: "L001" },
      },
    ]);
    expect(outcome).toMatchObject({
      continuationRequired: false,
      completeSnapshotStartedAt: NOW,
      checkpoint: { syncedAt: expect.any(String) },
      metrics: { providerCalls: 3 },
    });
    // Only named columns are read: no users, prices, plants or internal comments.
    for (const { url } of requests) {
      expect(url.search).not.toContain("+");
      expect(url.search).not.toMatch(/ByUser|InternalComment|Valuation|Plant|expand=\*/);
    }
  });

  it("skips products flagged for deletion, access-restricted or without any text", async () => {
    const outcome = await sync(
      system([
        { id: "A", extra: { IsMarkedForDeletion: true } },
        { id: "B", extra: { AuthorizationGroup: "RD" } },
        { id: "C", descriptions: {} },
        { id: "D" },
      ])
    ).result;
    expect(outcome.artifacts.map(({ remoteId }) => remoteId)).toEqual(["D"]);
    expect(outcome.skipped).toEqual([
      { remoteId: "A", reason: "product_marked_for_deletion" },
      { remoteId: "B", reason: "product_restricted_by_authorization_group" },
      { remoteId: "C", reason: "empty_product_text" },
    ]);
  });

  it("skips the products of a group that is restricted, also under a product type", async () => {
    const products = [{ id: "A" }, { id: "B", group: "SECRET" }];
    for (const scopes of [[type("FERT")], [group("L001"), group("SECRET")]]) {
      const outcome = await sync(system(products, ["SECRET"]), scopes).result;
      expect(outcome.artifacts.map(({ remoteId }) => remoteId)).toEqual(["A"]);
      expect(outcome.skipped).toEqual([
        { remoteId: "B", reason: "product_restricted_by_authorization_group" },
      ]);
    }
  });

  it("reads the texts again only for a product that changed", async () => {
    const text = { Language: "EN", body: "Body" };
    const before: Product[] = [
      { id: "A", basic: [text] },
      { id: "B", basic: [text] },
      { id: "C", basic: [text] },
      { id: "D", basic: [text] },
    ];
    const first = await sync(system(before)).result;
    const unchanged = sync(system(before), undefined, {}, known(first));
    expect((await unchanged.result).unchangedRemoteIds).toEqual(["A", "B", "C", "D"]);
    expect(unchanged.requests).toHaveLength(2);

    const second = await sync(
      system([
        before[0],
        // Only the text's own timestamp moves.
        { id: "B", basic: [{ ...text, changed: "2026-02-01T00:00:00Z" }] },
        { id: "C" },
        { ...before[3], descriptions: { EN: "Renamed" } },
      ]),
      undefined,
      {},
      known(first)
    ).result;
    expect(second.unchangedRemoteIds).toEqual(["A"]);
    expect(second.artifacts.map(({ remoteId }) => remoteId)).toEqual(["B", "C", "D"]);
  });

  it("resumes bounded claims through overlapping scopes without loss or repeats", async () => {
    const make = (prefix: string, count: number, extra: Partial<Product>) =>
      Array.from({ length: count }, (_, i) => ({
        id: `${prefix}${String(i).padStart(4, "0")}`,
        ...extra,
      }));
    const products = [
      ...make("A", 250, { group: "O'1", type: "FERT" }),
      ...make("B", 130, { group: "L002", type: "FERT" }),
      ...make("C", 5, { group: "L002", type: "HAWA" }),
    ];
    const seen: string[] = [];
    let checkpoint: Record<string, unknown> = {};
    let outcome: ApplicationConnectorResult;
    let claims = 0;
    do {
      const run = sync(system(products), [group("O'1"), type("FERT")], checkpoint);
      outcome = await run.result;
      claims += 1;
      expect(run.requests.length).toBeLessThanOrEqual(16);
      expect(outcome.artifacts.length).toBeLessThan(200);
      if (outcome.continuationRequired) {
        expect(outcome.completeSnapshotStartedAt).toBeUndefined();
      }
      seen.push(...outcome.artifacts.map(({ remoteId }) => remoteId));
      checkpoint = JSON.parse(JSON.stringify(outcome.checkpoint));
    } while (outcome.continuationRequired && claims < 20);
    expect(claims).toBeGreaterThan(2);
    expect(seen).toHaveLength(380);
    expect(new Set(seen).size).toBe(380);
    expect(outcome.completeSnapshotStartedAt).toBe(NOW);
  });

  it("stops at the page budget when nothing changed, and keeps the scan's start", async () => {
    const products = Array.from({ length: 700 }, (_, i) => ({ id: String(10_000 + i) }));
    const all: Known = {};
    let checkpoint: Record<string, unknown> = {};
    for (let more = true; more; ) {
      const outcome = await sync(system(products), undefined, checkpoint).result;
      Object.assign(all, known(outcome));
      checkpoint = outcome.checkpoint;
      more = outcome.continuationRequired ?? false;
    }
    const run = sync(system(products), undefined, {}, all);
    const outcome = await run.result;
    expect(run.requests).toHaveLength(6);
    expect(outcome.unchangedRemoteIds).toHaveLength(500);
    expect(outcome.checkpoint).toEqual({ scanStartedAt: NOW, scopeIndex: 0, after: "10499" });
  });

  it("leaves out a product that is gone, and one deleted while it was read", async () => {
    const live = system([{ id: "A" }, { id: "B" }]);
    const outcome = await sync(
      (request) =>
        request.url.searchParams.get("$filter")?.includes("Product eq 'B'")
          ? system([{ id: "A" }])(request)
          : live(request),
      undefined,
      {},
      { GONE: { revision: "x", contentHash: "x" } }
    ).result;
    expect(outcome.artifacts.map(({ remoteId }) => remoteId)).toEqual(["A"]);
    expect(outcome.unchangedRemoteIds).toEqual([]);
    expect(outcome.completeSnapshotStartedAt).toBe(NOW);
  });

  it("never reads a refusal or an unexpected answer as an empty catalogue", async () => {
    const answers: Array<[ReturnType<typeof fakeResponse>, unknown]> = [
      [fakeResponse("", 401), ApplicationAuthorizationError],
      [fakeResponse("", 403), ApplicationAuthorizationError],
      [fakeResponse("", 404), "HTTP 404"],
      [fakeResponse("", 503), "HTTP 503"],
      [fakeResponse({ d: { results: [] } }), /unexpected/],
      [fakeResponse({ value: [{ Product: "A", ProductGroup: "L001" }] }), /unexpected/],
    ];
    for (const [answer, error] of answers) {
      await expect(sync(() => answer).result).rejects.toThrow(error as string);
    }
    await expect(
      sync(() => fakeResponse("", 429, { "retry-after": "7" })).result
    ).rejects.toMatchObject({ retryAfterMs: 7000 });
  });
});
