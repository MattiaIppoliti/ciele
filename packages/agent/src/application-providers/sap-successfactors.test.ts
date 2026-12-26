import { createHash, generateKeyPairSync, verify } from "node:crypto";
import { describe, expect, it } from "vitest";
import type { ApplicationConnectorResult } from "../application-connectors";
import { ApplicationAccessDeniedError, ApplicationAuthorizationError } from "../application-provider-http";
import { sapSuccessFactorsConnector } from "./sap-successfactors";
import { fakeConnection, fakeHttpClient, fakeImport, fakeResponse, type FakeRequest } from "./testing";

const API = "https://api55.sapsf.eu";
const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
const pem = String(privateKey.export({ type: "pkcs8", format: "pem" }));
const connection = fakeConnection("sap_successfactors", { baseUrl: API });

const scope = (id: string) => ({ id, label: id, kind: "database" as const, metadata: {} });

function jobCode(code: string, extra: Record<string, unknown> = {}) {
  return {
    __metadata: { type: "SFOData.FOJobCode" },
    externalCode: code,
    startDate: "/Date(631152000000)/",
    name: `Job ${code}`,
    description: `Does <b>${code}</b> &amp; more`,
    status: "A",
    lastModifiedDateTime: "/Date(1495827345000+0000)/",
    ...extra,
  };
}

function posting(id: string, extra: Record<string, unknown> = {}) {
  return {
    __metadata: { type: "SFOData.JobRequisitionPosting" },
    jobPostingId: id,
    jobReqId: `27${id}`,
    boardId: "_external",
    postingStatus: "Success",
    postStartDate: "/Date(1533707976000)/",
    postEndDate: null,
    lastModifiedDateTime: "/Date(1533715176000+0000)/",
    jobRequisition: {
      jobReqLocale: {
        results: [
          {
            locale: "en_US",
            jobTitle: "Internal title",
            jobDescription: "internal words",
            intJobDescHeader: null,
            intJobDescFooter: null,
            externalTitle: `Engineer ${id}`,
            extJobDescHeader: "<p>About us</p>",
            externalJobDescription: `<p>Build ${id}</p>`,
            extJobDescFooter: "<p>Apply now</p>",
          },
        ],
      },
    },
    ...extra,
  };
}

type Entities = Record<string, Array<Record<string, unknown>>>;

/** Answers like OData V2 with snapshot paging: only the link carries the position. */
function tenant(entities: Entities) {
  return ({ url }: FakeRequest) => {
    const entity = url.pathname.replace("/odata/v2/", "");
    const all = entities[entity];
    if (!all) return fakeResponse({ error: { code: "COE_GENERAL_FORBIDDEN" } }, 403);
    const token = url.searchParams.get("$skiptoken");
    const start = token ? Number(token) : 0;
    const size = Number(url.searchParams.get("$top") ?? 20);
    const next = start + size;
    return fakeResponse({
      d: {
        results: all.slice(start, next),
        ...(next < all.length
          ? { __next: `https://other-host.sapsf.eu/odata/v2/${entity}?$format=json&$skiptoken=${next}` }
          : {}),
      },
    });
  };
}

function sync(
  handler: Parameters<typeof fakeHttpClient>[0],
  scopeIds: string[],
  input: { checkpoint?: Record<string, unknown>; known?: Record<string, string> } = {}
) {
  const { client, requests } = fakeHttpClient(handler);
  const result = sapSuccessFactorsConnector(client).synchronize({
    connection,
    applicationImport: fakeImport(scopeIds.map(scope), input.checkpoint),
    syncStartedAt: "2026-12-01T00:00:00.000Z",
    knownArtifacts: Object.fromEntries(
      Object.entries(input.known ?? {}).map(([id, revision]) => [id, { revision, contentHash: "" }])
    ),
  });
  return { result, requests };
}

describe("sign-in", () => {
  const expired = (key: string) =>
    fakeConnection("sap_successfactors", {
      baseUrl: API,
      username: "api<user>",
      clientId: "client&key",
      tenantId: "acmeCo",
      refreshToken: key,
      expiresAt: "2020-01-01T00:00:00.000Z",
    });
  const handler = (request: FakeRequest) =>
    request.url.pathname === "/oauth/token"
      ? fakeResponse({ access_token: "fresh", token_type: "Bearer", expires_in: 86399 })
      : tenant({ FOJobCode: [] })(request);

  it("exchanges an assertion that SAP can verify with the registered certificate", async () => {
    const { client, requests } = fakeHttpClient(handler);
    const saved: unknown[] = [];
    const result = await sapSuccessFactorsConnector(client).discoverScopes({
      connection: expired(pem),
      onCredentialsRefreshed: async (credentials) => void saved.push(credentials),
    });

    const [request, ...rest] = requests;
    expect(request).toMatchObject({ method: "POST" });
    expect(request.url.href).toBe(`${API}/oauth/token`);
    const form = new URLSearchParams(request.body);
    const xml = Buffer.from(form.get("assertion")!, "base64").toString();
    form.delete("assertion");
    expect(Object.fromEntries(form)).toEqual({
      company_id: "acmeCo",
      client_id: "client&key",
      grant_type: "urn:ietf:params:oauth:grant-type:saml2-bearer",
    });
    expect(request.body).not.toContain("PRIVATE");

    const signature = /<ds:Signature .*<\/ds:Signature>/.exec(xml)![0];
    const signedInfo = /<ds:SignedInfo.*<\/ds:SignedInfo>/.exec(signature)![0];
    const value = /<ds:SignatureValue>(.*)<\/ds:SignatureValue>/.exec(signature)![1];
    expect(verify("sha256", Buffer.from(signedInfo), publicKey, Buffer.from(value, "base64"))).toBe(true);
    const unsigned = xml.replace(signature, "");
    expect(signedInfo).toContain(
      `<ds:DigestValue>${createHash("sha256").update(unsigned).digest("base64")}</ds:DigestValue>`
    );
    expect(signedInfo).toContain(`URI="#${/ ID="([^"]+)"/.exec(xml)![1]}"`);
    expect(unsigned).toContain(">api&lt;user&gt;</saml2:NameID>");
    expect(unsigned).toContain(`Recipient="${API}/oauth/token"`);
    expect(unsigned).toContain("<saml2:Audience>www.successfactors.com</saml2:Audience>");
    expect(unsigned).toMatch(/Name="api_key"><saml2:AttributeValue [^>]*>client&amp;key</);

    expect(rest[0].headers.authorization).toBe("Bearer fresh");
    expect(result.refreshedCredentials).toMatchObject({ accessToken: "fresh", refreshToken: pem });
    expect(Date.parse(result.refreshedCredentials!.expiresAt!)).toBeGreaterThan(Date.now() + 8e7);
    expect(saved).toEqual([result.refreshedCredentials]);
  });

  it.each([
    ["a PEM pasted into a single-line field", pem.replace(/\n/g, " ")],
    ["base64 without headers", pem.replace(/-----[^-]+-----/g, "").replace(/\n/g, "")],
    ["a PKCS#1 key", String(privateKey.export({ type: "pkcs1", format: "pem" }))],
    ["SAP's download, labelled encrypted when it is not", pem.replace(/PRIVATE/g, "ENCRYPTED PRIVATE")],
  ])("accepts %s", async (_name, key) => {
    const { client } = fakeHttpClient(handler);
    const result = await sapSuccessFactorsConnector(client).discoverScopes({ connection: expired(key) });
    expect(result.refreshedCredentials?.accessToken).toBe("fresh");
  });

  it("asks for reconnection on a bad key or a refusal, but not on an outage", async () => {
    const attempt = (key: string, status: number) =>
      sapSuccessFactorsConnector(
        fakeHttpClient(() => fakeResponse({}, status)).client
      ).discoverScopes({ connection: expired(key) });
    await expect(attempt("not a key", 200)).rejects.toThrow(/RSA private key/);
    await expect(attempt(pem, 401)).rejects.toBeInstanceOf(ApplicationAuthorizationError);
    await expect(attempt(pem, 503)).rejects.not.toBeInstanceOf(ApplicationAuthorizationError);
  });
});

describe("discoverScopes", () => {
  it("offers only the catalogues the API user may read", async () => {
    const { client, requests } = fakeHttpClient(tenant({ FOJobCode: [], JobRequisitionPosting: [] }));
    const { scopes } = await sapSuccessFactorsConnector(client).discoverScopes({ connection });
    expect(scopes.map(({ id }) => id)).toEqual([
      "postings:external",
      "postings:internal",
      "job_classifications",
    ]);
    expect(requests.every(({ url }) => url.searchParams.get("$top") === "1")).toBe(true);
  });

  it("does not hide an outage as a missing catalogue", async () => {
    const { client } = fakeHttpClient(() => fakeResponse({}, 500));
    await expect(sapSuccessFactorsConnector(client).discoverScopes({ connection })).rejects.toThrow("500");
  });
});

describe("synchronize", () => {
  it("imports a live posting with its public text only", async () => {
    const { result, requests } = sync(tenant({ JobRequisitionPosting: [posting("1")] }), ["postings:external"]);
    const { artifacts, completeSnapshotStartedAt, continuationRequired } = await result;
    expect(artifacts).toEqual([
      {
        remoteId: "posting:1:en_US",
        title: "Engineer 1",
        text: expect.stringMatching(/^Requisition ID: 271\n\nAbout us\s+Build 1\s+Apply now$/),
        canonicalUrl: null,
        revision: expect.stringMatching(/^[0-9a-f]{64}$/),
        updatedAt: "2018-08-08T07:59:36.000Z",
        metadata: { requisitionId: "271", locale: "en_US", board: "_external" },
      },
    ]);
    expect(continuationRequired).toBe(false);
    expect(completeSnapshotStartedAt).toBe("2026-12-01T00:00:00.000Z");
    const query = requests[0].url.searchParams;
    expect(query.get("$filter")).toBe(
      "boardId eq '_external' and (postingStatus eq 1 or postingStatus eq 2 or postingStatus eq 6)"
    );
    expect(query.get("$select")).not.toMatch(/salary|recruiter|postedBy/i);
    expect(query.get("paging")).toBe("snapshot");
  });

  it("leaves out postings that are not live now or not on the selected board", async () => {
    const { result } = sync(
      tenant({
        JobRequisitionPosting: [
          posting("1", { postingStatus: "Deleted" }),
          posting("2", { postEndDate: "/Date(1535740199000)/" }),
          posting("3", { postStartDate: "/Date(32503680000000)/" }),
          posting("4", { boardId: "_private_external" }),
          posting("5", { postingStatus: "Repost_Success" }),
        ],
      }),
      ["postings:external"]
    );
    const { artifacts, skipped } = await result;
    expect(artifacts.map(({ remoteId }) => remoteId)).toEqual(["posting:5:en_US"]);
    expect(skipped).toHaveLength(4);
  });

  it("imports job classifications and competencies, skipping inactive and undescribed ones", async () => {
    const { result } = sync(
      tenant({
        FOJobCode: [jobCode("A1"), jobCode("A2", { status: "I" }), jobCode("A3", { description: null })],
        CompetencyEntity: [
          {
            externalCode: "XYZ",
            status: "A",
            name_localized: "Teamwork",
            libName_defaultValue: "Core",
            category_localized: null,
            description_localized: "Works with others",
          },
        ],
      }),
      ["job_classifications", "competencies"]
    );
    const { artifacts, skipped } = await result;
    expect(artifacts.map(({ remoteId, title, text }) => [remoteId, title, text])).toEqual([
      ["job_classification:A1", "Job A1", "Job code: A1\n\nDoes A1 & more"],
      ["competency:XYZ", "Teamwork", "Library: Core\n\nWorks with others"],
    ]);
    expect(skipped).toEqual([
      { remoteId: "job_classification:A2", reason: "job_classification_inactive" },
      { remoteId: "job_classification:A3", reason: "empty_description" },
    ]);
  });

  it("reports unchanged items, and notices a changed title or text", async () => {
    const before = await sync(tenant({ FOJobCode: [jobCode("A1"), jobCode("A2")] }), ["job_classifications"]).result;
    const known = Object.fromEntries(before.artifacts.map((item) => [item.remoteId, item.revision!]));
    const after = await sync(
      tenant({ FOJobCode: [jobCode("A1"), jobCode("A2", { name: "Renamed" })] }),
      ["job_classifications"],
      { known }
    ).result;
    expect(after.unchangedRemoteIds).toEqual(["job_classification:A1"]);
    expect(after.artifacts.map(({ title }) => title)).toEqual(["Renamed"]);
  });

  it("resumes a bounded claim to completion, on the admin's own host", async () => {
    const codes = Array.from({ length: 130 }, (_, index) => `C${index}`);
    const handler = tenant({
      FOJobCode: codes.map((code) => jobCode(code)),
      JobRequisitionPosting: [posting("1")],
    });
    const claims: ApplicationConnectorResult[] = [];
    let checkpoint: Record<string, unknown> = {};
    do {
      const { result, requests } = sync(handler, ["job_classifications", "postings:external"], { checkpoint });
      claims.push(await result);
      expect(requests.length).toBeLessThanOrEqual(5);
      expect(requests.every(({ url }) => url.origin === API)).toBe(true);
      checkpoint = JSON.parse(JSON.stringify(claims.at(-1)!.checkpoint));
    } while (claims.at(-1)!.continuationRequired);

    expect(claims).toHaveLength(2);
    expect(claims[0].completeSnapshotStartedAt).toBeUndefined();
    expect(claims[1].completeSnapshotStartedAt).toBe("2026-12-01T00:00:00.000Z");
    expect(claims.flatMap(({ artifacts }) => artifacts.map(({ remoteId }) => remoteId))).toEqual([
      ...codes.map((code) => `job_classification:${code}`),
      "posting:1:en_US",
    ]);
    expect(Object.keys(checkpoint)).toEqual(["syncedAt"]);
  });

  it("reads a catalogue again when SAP dropped its snapshot, at most once an hour", async () => {
    const answer = tenant({ FOJobCode: [jobCode("A1")] });
    const checkpoint = {
      scanStartedAt: "2026-11-30T00:00:00.000Z",
      scopeIndex: 0,
      path: "/odata/v2/FOJobCode?$skiptoken=gone",
    };
    const dropped = (request: FakeRequest) =>
      request.url.searchParams.has("$skiptoken") ? fakeResponse({}, 400) : answer(request);
    const { artifacts, completeSnapshotStartedAt } = await sync(dropped, ["job_classifications"], { checkpoint }).result;
    expect(artifacts).toHaveLength(1);
    expect(completeSnapshotStartedAt).toBe(checkpoint.scanStartedAt);
    const again = (ago: number) => {
      const restartedAt = new Date(Date.now() - ago).toISOString();
      return sync(dropped, ["job_classifications"], { checkpoint: { ...checkpoint, restartedAt } }).result;
    };
    await expect(again(60_000)).rejects.toThrow("400");
    expect((await again(7_200_000)).artifacts).toHaveLength(1);
  });

  it("goes on without one refused catalogue, but never empties an Import over a lost permission", async () => {
    const { result } = sync(tenant({ FOJobCode: [jobCode("A1")] }), ["competencies", "job_classifications"]);
    const { artifacts, skipped } = await result;
    expect(artifacts).toHaveLength(1);
    expect(skipped).toEqual([{ remoteId: "competencies", reason: "scope_not_available" }]);
    await expect(sync(tenant({}), ["competencies", "job_classifications"]).result).rejects.toBeInstanceOf(
      ApplicationAccessDeniedError
    );
  });

  it.each([{}, { d: {} }, { d: { results: null } }])("refuses the unexpected list %j", async (body) => {
    await expect(sync(() => fakeResponse(body), ["competencies"]).result).rejects.toThrow("unexpected list");
  });
});
