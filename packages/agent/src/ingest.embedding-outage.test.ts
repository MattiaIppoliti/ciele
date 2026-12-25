import { beforeEach, describe, expect, it, vi } from "vitest";
import { getMockDb, DEMO_ORG, type Db } from "@agent-hub/db";

vi.mock("./apify", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./apify")>()),
  getRunState: vi.fn(),
  fetchCrawledPages: vi.fn(),
}));
vi.mock("./embeddings", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./embeddings")>()),
  embedTextsWithStatus: vi.fn(),
}));

import { fetchCrawledPages, getRunState } from "./apify";
import { embedTextsWithStatus } from "./embeddings";
import { finalizeWebsiteCrawl, ingestSource } from "./ingest";

/**
 * An embedding provider outage must never replace knowledge that answers with
 * chunks semantic search cannot see. Only the provider call is faked: staging,
 * cutover and the Source lifecycle run for real on the mock Db.
 */
const embed = vi.mocked(embedTextsWithStatus);
const working = async (texts: string[]) => ({
  embeddings: texts.map(() => [1, 0, 0]),
  mode: "ok" as const,
});
const down = async (texts: string[]) => ({
  embeddings: texts.map(() => null),
  mode: "error" as const,
});

const embeddingAlerts = async (db: Db, assistantId: string) =>
  (await db.listAlerts(DEMO_ORG.id)).filter(
    (alert) => alert.sourceKey === `embedding:${assistantId}` && alert.status === "active"
  );

beforeEach(() => {
  embed.mockReset();
  embed.mockImplementation(working);
});

describe("website re-crawl during an embedding outage", () => {
  const page = (name: string) => ({
    url: `https://x.edu/${name}`,
    title: `Page ${name}`,
    text: `Content ${name}.`,
  });

  async function seed(db: Db, name: string) {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: name });
    const collection = await db.createCollection(assistant.id, { name });
    const source = await db.createSource({
      collectionId: collection.id,
      name,
      kind: "website",
      config: { url: "https://x.edu", crawlRunId: "run_1", crawlDatasetId: "ds_1" },
    });
    vi.mocked(getRunState).mockResolvedValue({ status: "SUCCEEDED", datasetId: "ds_1" });
    const crawl = async (...names: string[]) => {
      const current = (await db.getSource(source.id))!;
      await db.updateSource(source.id, {
        status: "processing",
        config: { ...current.config, crawlRunId: "run_1", crawlDatasetId: "ds_1" },
      });
      vi.mocked(fetchCrawledPages).mockResolvedValue(names.map(page));
      return finalizeWebsiteCrawl({
        db,
        assistantId: assistant.id,
        collectionId: collection.id,
        sourceId: source.id,
      });
    };
    const titles = async () =>
      (await db.listConcepts(collection.id)).map((c) => c.frontmatter.title).sort();
    return { db, assistant, source, crawl, titles };
  }

  it("keeps the live version, stays claimable by the sweep, and recovers on the next crawl", async () => {
    const { db, assistant, source, crawl, titles } = await seed(getMockDb(), "outage-recrawl");
    expect(await crawl("old")).toBe("ready");
    const crawledAt = (await db.getSource(source.id))!.lastCrawledAt;

    // The provider dies on the second page: the first one alone must not surface.
    embed.mockImplementationOnce(working).mockImplementation(down);
    expect(await crawl("new-a", "new-b")).toBe("ready");

    expect(await titles()).toEqual(["Page old"]);
    const kept = (await db.getSource(source.id))!;
    expect(kept.status).toBe("ready");
    expect(kept.lastCrawledAt).toBe(crawledAt);
    expect(kept.config.crawlIngestGenerationId).toBeUndefined();
    const alerts = await embeddingAlerts(db, assistant.id);
    expect(alerts).toHaveLength(1);
    expect(alerts[0].detail).toMatch(/previous version stays live/);

    embed.mockImplementation(working);
    expect(await crawl("new-a", "new-b")).toBe("ready");
    expect(await titles()).toEqual(["Page new-a", "Page new-b"]);
    expect(await embeddingAlerts(db, assistant.id)).toHaveLength(0);
  });

  it("still publishes a first crawl, searchable lexically", async () => {
    const { db, assistant, crawl, titles } = await seed(getMockDb(), "outage-first-crawl");
    embed.mockImplementation(down);

    expect(await crawl("first")).toBe("ready");

    expect(await titles()).toEqual(["Page first"]);
    expect((await embeddingAlerts(db, assistant.id))[0].detail).toMatch(/only lexically/);
  });
});

describe("file re-ingest during an embedding outage", () => {
  it("fails the attempt with the live version intact, and a retry publishes the new one", async () => {
    const db = getMockDb();
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "outage-file" });
    const collection = await db.createCollection(assistant.id, { name: "outage-file" });
    const source = await db.createSource({
      collectionId: collection.id,
      name: "Handbook.pdf",
      kind: "file",
      config: {},
    });
    const ingest = (rawText: string) =>
      ingestSource({
        db,
        assistantId: assistant.id,
        collectionId: collection.id,
        source,
        rawText,
        connections: [],
      });
    const bodies = async () =>
      (await db.listConcepts(collection.id)).map((concept) => concept.body).join("\n");
    expect(await ingest("Old handbook.")).toBe(true);

    embed.mockImplementation(down);
    expect(await ingest("New handbook.")).toBe(false);
    expect(await bodies()).toContain("Old handbook.");
    expect(await bodies()).not.toContain("New handbook.");

    embed.mockImplementation(working);
    expect(await ingest("New handbook.")).toBe(true);
    expect(await bodies()).toContain("New handbook.");
    expect(await bodies()).not.toContain("Old handbook.");
  });
});
