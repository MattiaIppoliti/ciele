import { describe, expect, it } from "vitest";
import { DEMO_MEMBER, DEMO_ORG, getMockDb } from "@agent-hub/db";
import { runDueJobs } from "./jobs";

const db = getMockDb();
const org = DEMO_ORG.id;

describe("reindex_source", () => {
  it("makes a Source from the Trash searchable again, without an Assistant and without doing it twice", async () => {
    const assistant = await db.createAssistant(org, { title: "Owner" });
    const collection = await db.createCollection(assistant.id, { name: "Files" });
    const source = await db.createSource({ collectionId: collection.id, name: "Guide.txt", kind: "file", config: {} });
    await db.updateSource(source.id, { status: "ready" });
    const document = (path: string) =>
      db.createConcept({ collectionId: collection.id, sourceId: source.id, path, frontmatter: { type: "Document", title: path }, body: "The library opens at nine." });
    const [first, second] = [await document("one.md"), await document("two.md")];
    const trashId = await db.moveToTrash(org, "source", source.id, DEMO_MEMBER.userId);
    expect(await db.restoreFromTrash(org, trashId)).toBe("restored");
    // One Document was indexed by an attempt that then stopped.
    await db.saveChunks([{ conceptId: second.id, collectionId: collection.id, sourceId: source.id, content: "kept", position: 0, embedding: null, embeddingSpace: null }]);

    expect(await runDueJobs({ db }, { kinds: ["reindex_source"] })).toMatchObject({ claimed: 1, succeeded: 1 });
    expect((await db.listDocumentChunks(first.id)).items[0]?.text).toContain("opens at nine");
    expect((await db.listDocumentChunks(second.id)).items.map((chunk) => chunk.text)).toEqual(["kept"]);
    expect((await db.getSource(source.id))?.status).toBe("ready");
  });
});
