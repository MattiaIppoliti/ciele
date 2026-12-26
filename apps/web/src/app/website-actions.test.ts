import { beforeEach, describe, expect, it, vi } from "vitest";
import { DEMO_ORG, getMockDb, type Db } from "@agent-hub/db";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("node:dns/promises", () => ({
  lookup: vi.fn().mockResolvedValue([{ address: "93.184.216.34", family: 4 }]),
}));
vi.mock("@/lib/authz", () => ({
  requireMember: vi.fn(),
  requireSession: vi.fn(),
}));

import { lookup } from "node:dns/promises";
import { requireMember } from "@/lib/authz";
import {
  addOrgWebsiteSourceAction,
  addWebsiteSourceAction,
  recrawlSourceAction,
  updateWebsiteSourceAction,
} from "./actions";

describe("Website Source actions", () => {
  const requireMemberMock = vi.mocked(requireMember);
  let db: Db;

  beforeEach(() => {
    db = getMockDb();
    requireMemberMock.mockReset();
    // runOperation-backed actions read the session too (org, role, email).
    requireMemberMock.mockResolvedValue({
      db,
      organizationId: DEMO_ORG.id,
      session: {
        organization: DEMO_ORG,
        userId: "test-user",
        role: "editor",
        email: "test@ciele.local",
      },
    } as never);
  });

  async function seed(name: string) {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: name });
    const collection = await db.createCollection(assistant.id, { name });
    return { assistant, collection };
  }

  it("persists the configured provider when adding a Website Source", async () => {
    const { assistant, collection } = await seed("action-add-provider");

    await addWebsiteSourceAction(assistant.id, collection.id, {
      name: "Local docs",
      url: "https://public.example/docs",
      crawlerProvider: "local",
    });

    const [source] = await db.listSources(collection.id);
    expect(source.config).toMatchObject({
      crawlerProvider: "local",
      resolvedCrawlerProvider: "local",
      crawlRunId: "local",
    });
  });

  it("links the new Website Source to the assistant that added it", async () => {
    const { assistant, collection } = await seed("action-add-links");

    await addWebsiteSourceAction(assistant.id, collection.id, {
      name: "Local docs",
      url: "https://public.example/docs",
      crawlerProvider: "local",
    });

    // Retrieval reads the link set alone (#733), and `createSource` stopped
    // auto-linking when Collections became org-owned: without an explicit link
    // the site would be crawled, indexed, and never retrieved.
    const [source] = await db.listSources(collection.id);
    expect(await db.listAssistantSourceIds(assistant.id)).toEqual([source.id]);
  });

  it("refuses an address that cannot be crawled before any Source exists", async () => {
    const { assistant, collection } = await seed("action-add-bad-url");

    for (const url of ["not a url", "ftp://public.example/docs"]) {
      await expect(
        addWebsiteSourceAction(assistant.id, collection.id, {
          name: "Docs",
          url,
          crawlerProvider: "local",
        }),
      ).rejects.toThrow("website address");
    }

    // The crawl URL cannot be edited afterwards, so a Source created with a
    // bad one was a row stuck in Error that could only be deleted.
    expect(await db.listSources(collection.id)).toEqual([]);

    // The Library's "Add website" writes through its own action.
    const library = await db.getOrCreateOrgLibraryCollection(DEMO_ORG.id);
    const before = (await db.listSources(library.id)).length;
    await expect(
      addOrgWebsiteSourceAction({ name: "Docs", url: "ftp://public.example/docs" }, [assistant.id]),
    ).rejects.toThrow("website address");
    expect(await db.listSources(library.id)).toHaveLength(before);
  });

  it("says whether the crawl started, and why not", async () => {
    const { assistant, collection } = await seed("action-add-result");

    expect(
      await addWebsiteSourceAction(assistant.id, collection.id, {
        name: "Local docs",
        url: "https://public.example/docs",
        crawlerProvider: "local",
      }),
    ).toEqual({ started: true });

    const refused = await addWebsiteSourceAction(assistant.id, collection.id, {
      name: "Loopback",
      url: "http://localhost:9/",
      crawlerProvider: "local",
    });
    expect(refused.started).toBe(false);
    expect(refused).toMatchObject({ reason: expect.stringMatching(/\S/) });
  });

  it("takes the Source back when the crawler refuses the address", async () => {
    const { assistant, collection } = await seed("action-add-refused-address");
    const lookupMock = vi.mocked(lookup);

    // A loopback host, a private address, and a host that does not resolve:
    // each parses as a website address, and none can ever crawl.
    for (const url of ["http://localhost:9/", "https://10.0.0.8/docs", "https://missing.example/docs"]) {
      if (url.includes("missing")) lookupMock.mockRejectedValueOnce(Object.assign(new Error("ENOTFOUND"), { code: "ENOTFOUND" }));
      const result = await addWebsiteSourceAction(assistant.id, collection.id, {
        name: "Unreachable",
        url,
        crawlerProvider: "local",
      });
      expect(result).toEqual({ started: false, created: false, reason: expect.stringMatching(/\S/) });
    }
    // The address cannot be edited afterwards, so the row would be stuck in
    // Error with delete as its only action. Its link goes with it.
    expect(await db.listSources(collection.id)).toEqual([]);
    expect(await db.listAssistantSourceIds(assistant.id)).toEqual([]);

    // The Library's "Add website" writes through its own action.
    const library = await db.getOrCreateOrgLibraryCollection(DEMO_ORG.id);
    const before = (await db.listSources(library.id)).length;
    expect(
      await addOrgWebsiteSourceAction({ name: "Unreachable", url: "http://192.168.1.10/" }, [assistant.id]),
    ).toMatchObject({ started: false, created: false });
    expect(await db.listSources(library.id)).toHaveLength(before);
  });

  it("audits a Source that was taken back as a refusal, not as a creation", async () => {
    const { assistant, collection } = await seed("action-add-audit");
    const outcomes = async (operation: string) =>
      (await db.listAuditEntries(DEMO_ORG.id, { operations: [operation] })).map((entry) => entry.outcome);
    const add = (url: string) =>
      addWebsiteSourceAction(assistant.id, collection.id, { name: "Docs", url, crawlerProvider: "local" });

    const before = await outcomes("knowledge.websites.create");
    await add("http://localhost:9/");
    expect(await outcomes("knowledge.websites.create")).toEqual(["invalid_input", ...before]);
    await add("https://public.example/docs");
    expect(await outcomes("knowledge.websites.create")).toEqual(["ok", "invalid_input", ...before]);

    const libraryBefore = await outcomes("knowledge.org.websites.create");
    await addOrgWebsiteSourceAction({ name: "Docs", url: "http://localhost:9/" }, [assistant.id]);
    expect(await outcomes("knowledge.org.websites.create")).toEqual(["invalid_input", ...libraryBefore]);
  });

  it("keeps the Source when the address lookup fails for the moment", async () => {
    const { assistant, collection } = await seed("action-add-dns-down");
    vi.mocked(lookup).mockRejectedValueOnce(Object.assign(new Error("getaddrinfo EAI_AGAIN"), { code: "EAI_AGAIN" }));

    const result = await addWebsiteSourceAction(assistant.id, collection.id, {
      name: "Docs",
      url: "https://public.example/docs",
      crawlerProvider: "local",
    });
    expect(result).toEqual({ started: false, created: true, reason: expect.stringContaining("Try again") });
    const [source] = await db.listSources(collection.id);
    expect(source).toMatchObject({ status: "error" });

    // Retry is the way back, and it works once the resolver answers.
    await recrawlSourceAction(source.id);
    expect(await db.getSource(source.id)).toMatchObject({ config: { crawlRunId: "local" } });
  });

  it("keeps the Source when the start fails for a reason a retry can clear", async () => {
    const { assistant, collection } = await seed("action-add-start-failed");

    // No managed crawler is connected, so the provider cannot be resolved:
    // nothing is wrong with the address, and connecting one makes Retry work.
    const result = await addWebsiteSourceAction(assistant.id, collection.id, {
      name: "Docs",
      url: "https://public.example/docs",
      crawlerProvider: "apify",
    });
    expect(result).toMatchObject({ started: false, created: true });

    const [source] = await db.listSources(collection.id);
    expect(source).toMatchObject({ status: "error", config: { url: "https://public.example/docs" } });
  });

  it("updates the configured provider without replacing in-flight run identity", async () => {
    const { assistant, collection } = await seed("action-update-provider");
    const source = await db.createSource({
      collectionId: collection.id,
      name: "Docs",
      kind: "website",
      config: {
        url: "https://public.example/docs",
        crawlerProvider: "local",
        resolvedCrawlerProvider: "local",
        crawlRunId: "local",
        crawlDatasetId: "local",
      },
    });

    await updateWebsiteSourceAction(assistant.id, source.id, {
      name: "Docs",
      url: "https://public.example/docs",
      crawlerProvider: "apify",
    });

    expect((await db.getSource(source.id))?.config).toMatchObject({
      crawlerProvider: "apify",
      resolvedCrawlerProvider: "local",
      crawlRunId: "local",
      crawlDatasetId: "local",
    });
  });

  it("refuses a changed crawl URL without changing the source label or configuration", async () => {
    const { assistant, collection } = await seed("immutable-url");
    const source = await db.createSource({ collectionId: collection.id, name: "Original", kind: "website", config: { url: "https://public.example/docs" } });
    await expect(updateWebsiteSourceAction(assistant.id, source.id, { name: "Changed", url: "https://another.example", crawlerProvider: "local" })).rejects.toThrow("crawl URL cannot be changed");
    expect(await db.getSource(source.id)).toMatchObject({ name: "Original", config: { url: "https://public.example/docs" } });
  });

  it("starts manual re-crawls with fresh run metadata", async () => {
    const { collection } = await seed("action-recrawl-provider");
    const source = await db.createSource({
      collectionId: collection.id,
      name: "Docs",
      kind: "website",
      config: {
        url: "https://public.example/docs",
        crawlerProvider: "local",
        resolvedCrawlerProvider: "apify",
        crawlRunId: "old-run",
        crawlDatasetId: "old-dataset",
      },
    });

    await recrawlSourceAction(source.id);

    expect((await db.getSource(source.id))?.config).toMatchObject({
      resolvedCrawlerProvider: "local",
      crawlRunId: "local",
      crawlDatasetId: "local",
    });
  });
});
