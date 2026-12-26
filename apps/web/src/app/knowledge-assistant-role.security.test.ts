import { beforeEach, describe, expect, it, vi } from "vitest";
import { capabilitiesForLadderRole, type Role } from "@agent-hub/core";
import { DEMO_ORG, getMockDb } from "@agent-hub/db";

/**
 * A Member raised to Editor on one Assistant (ADR-0028) edits that Assistant's
 * knowledge, and the server takes what the Knowledge page shows them. The Role
 * reaches a Source only while the Source answers for that Assistant alone:
 * shared with another Assistant, even one this Member cannot see, or linked to
 * none, it belongs to the Organization and the Organization Role decides.
 *
 * The real actions over the real authorization; only the crawler is stubbed.
 */

const mocks = vi.hoisted(() => ({
  session: vi.fn(),
  grants: new Map<string, unknown>(),
  hidden: new Set<string>(),
  restart: vi.fn(),
  finalize: vi.fn(),
  begin: vi.fn(),
}));

vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn(), updateTag: vi.fn() }));
vi.mock("next/server", async (importOriginal) => ({
  ...(await importOriginal<typeof import("next/server")>()),
  after: vi.fn(),
}));
vi.mock("next/navigation", () => ({
  redirect: (path: string) => { throw new Error(`redirect:${path}`); },
  notFound: () => { throw new Error("notFound"); },
}));
vi.mock("@/lib/auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth")>()),
  getSession: mocks.session,
}));
vi.mock("@agent-hub/agent", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@agent-hub/agent")>()),
  beginWebsiteCrawl: mocks.begin,
  finalizeWebsiteCrawl: mocks.finalize,
  restartWebsiteCrawl: mocks.restart,
}));
vi.mock("@/lib/data", () => ({
  // The Member's own session: their Role per Assistant, and like RLS, no link
  // to an Assistant they cannot see.
  getDb: async () =>
    new Proxy(getMockDb(), {
      get(target, property, receiver) {
        if (property === "getMemberAssistantGrant") {
          return async (_org: string, _user: string, assistantId: string) => mocks.grants.get(assistantId) ?? mocks.grants.get("*");
        }
        if (property === "listSourceAssistantLinks") {
          return async (id: string) =>
            (await target.listSourceAssistantLinks(id)).filter((link) => !mocks.hidden.has(link.assistantId));
        }
        return Reflect.get(target, property, receiver);
      },
    }),
}));

import {
  addWebsiteSourceAction,
  deleteConceptAction,
  deleteOrgSourceAction,
  deleteOrgSourcesAction,
  pollWebsiteCrawlAction,
  recrawlSourceAction,
  renameSourceAction,
  reprocessSourceAction,
  retrySourceIngestAction,
  setRecrawlScheduleAction,
  updateOrgFaqAction,
  updateWebsiteSourceAction,
} from "./actions";
import { soleSourceIdsFor } from "@/lib/source-links";

const db = getMockDb();
const REFUSED = /Your role does not allow this/;
const websiteInput = (url: string) => ({ name: "Edited", url }) as Parameters<typeof addWebsiteSourceAction>[2];

function signIn(role: Role) {
  mocks.session.mockResolvedValue({
    userId: "member-a", email: "member-a@example.org", organization: DEMO_ORG, role, roleId: null, roleName: role,
    capabilities: capabilitiesForLadderRole(role), demo: false, organizations: [DEMO_ORG], profile: null,
  });
}

/** Two Assistants, and Sources that answer for the first, both, or neither. */
async function seed() {
  const mine = await db.createAssistant(DEMO_ORG.id, { title: "Front desk" });
  const other = await db.createAssistant(DEMO_ORG.id, { title: "Back office" });
  const library = await db.getOrCreateOrgLibraryCollection(DEMO_ORG.id);
  const source = async (name: string, kind: "website" | "faq" | "file", assistantIds: string[]) => {
    const created = await db.createSource({
      collectionId: library.id, name, kind, config: kind === "website" ? { url: `https://${name}.example` } : {},
    });
    await db.setSourceAssistantLinks(created.id, assistantIds);
    const concept = await db.createConcept({
      collectionId: library.id, sourceId: created.id, path: `${name}.md`,
      frontmatter: { type: kind === "faq" ? "FAQ" : "Document", title: name }, body: "Body",
    });
    return { ...created, conceptId: concept.id };
  };
  return { mine: mine.id, other: other.id, collectionId: library.id, source };
}

beforeEach(() => {
  vi.clearAllMocks();
  mocks.grants.clear();
  mocks.hidden.clear();
  mocks.begin.mockResolvedValue({ started: true });
  mocks.finalize.mockResolvedValue("ready");
  mocks.restart.mockResolvedValue(undefined);
  signIn("viewer");
  mocks.grants.set("*", { role: "viewer", scope: "all", override: null });
});

const raise = (assistantId: string) =>
  mocks.grants.set(assistantId, { role: "viewer", scope: "all", override: { role: "editor" } });

type World = Awaited<ReturnType<typeof seed>>;

/** Every write the Knowledge page offers on one Source, named by the Member's own Assistant. */
function writes(world: World, website: { id: string; conceptId: string; config: { url?: string } }, faq: { id: string; conceptId: string }) {
  return {
    "edit website": () => updateWebsiteSourceAction(world.mine, website.id, websiteInput(website.config.url!)),
    "re-crawl schedule": () => setRecrawlScheduleAction(world.mine, website.id, "daily"),
    "crawl poll": () => pollWebsiteCrawlAction(world.mine, world.collectionId, website.id),
    "re-crawl now": () => recrawlSourceAction(website.id),
    "retry": () => retrySourceIngestAction(world.mine, world.collectionId, website.id),
    "rename": () => renameSourceAction(website.id, "Renamed", world.mine),
    "edit FAQ": () => updateOrgFaqAction(faq.id, "Question", "Answer"),
    "delete a document": () => deleteConceptAction(world.mine, website.conceptId),
    "delete FAQ": () => deleteConceptAction(world.mine, faq.conceptId),
    "delete Source": () => deleteOrgSourceAction(website.id),
  };
}

async function expectAllRefused(world: World, assistantIds: string[]) {
  const website = await world.source(`site-${assistantIds.length}`, "website", assistantIds);
  const faq = await world.source(`faq-${assistantIds.length}`, "faq", assistantIds);
  for (const [name, write] of Object.entries(writes(world, website, faq))) {
    await expect(write(), name).rejects.toThrow(REFUSED);
  }
  await expect(reprocessSourceAction(world.mine, world.collectionId, website.id)).rejects.toThrow(REFUSED);
  await expect(deleteOrgSourcesAction([website.id, faq.id])).rejects.toThrow(REFUSED);
  expect(mocks.restart).not.toHaveBeenCalled();
  expect(mocks.finalize).not.toHaveBeenCalled();
  expect(await db.getSource(website.id)).toMatchObject({ name: website.name });
  expect(await db.getSource(faq.id)).toMatchObject({ name: faq.name });
}

describe("a Viewer raised to Editor on one Assistant", () => {
  it("may do what the page shows on a Source that answers for that Assistant alone", async () => {
    const world = await seed();
    raise(world.mine);
    const website = await world.source("own-site", "website", [world.mine]);
    const faq = await world.source("own-faq", "faq", [world.mine]);

    await expect(addWebsiteSourceAction(world.mine, world.collectionId, websiteInput("https://new.example"))).resolves.toEqual({ started: true });
    for (const [name, write] of Object.entries(writes(world, website, faq))) {
      await expect(write().then(() => "accepted"), name).resolves.toBe("accepted");
    }
    expect(await db.getSource(website.id)).toBeNull();
    expect(await db.getSource(faq.id)).toBeNull();

    // Past the check: this file has no stored original to read again.
    const file = await world.source("own-file", "file", [world.mine]);
    await expect(reprocessSourceAction(world.mine, world.collectionId, file.id)).rejects.toThrow(/before originals were stored/);
    await deleteOrgSourcesAction([file.id]);
    expect(await db.getSource(file.id)).toBeNull();
  });

  it("is refused on a Source shared with another Assistant", async () => {
    const world = await seed();
    raise(world.mine);
    await expectAllRefused(world, [world.mine, world.other]);
  });

  it("is refused when the other Assistant is one they cannot see", async () => {
    const world = await seed();
    raise(world.mine);
    mocks.hidden.add(world.other);
    await expectAllRefused(world, [world.mine, world.other]);
  });

  it("is refused on a Source that sits in the Library alone", async () => {
    const world = await seed();
    raise(world.mine);
    await expectAllRefused(world, []);
  });

  it("is refused on another Assistant's Source, whichever Assistant they name", async () => {
    const world = await seed();
    raise(world.mine);
    await expectAllRefused(world, [world.other]);
    await expect(addWebsiteSourceAction(world.other, world.collectionId, websiteInput("https://new.example"))).rejects.toThrow(REFUSED);
  });

  it("is refused a bulk delete as soon as one Source is not theirs alone", async () => {
    const world = await seed();
    raise(world.mine);
    const own = await world.source("bulk-own", "file", [world.mine]);
    const shared = await world.source("bulk-shared", "file", [world.mine, world.other]);
    await expect(deleteOrgSourcesAction([own.id, shared.id])).rejects.toThrow(REFUSED);
    expect(await db.getSource(own.id)).not.toBeNull();
  });
});

describe("everyone else keeps the access they had", () => {
  it("refuses a Viewer with no Role on the Assistant", async () => {
    const world = await seed();
    await expectAllRefused(world, [world.mine]);
    await expect(addWebsiteSourceAction(world.mine, world.collectionId, websiteInput("https://new.example"))).rejects.toThrow(REFUSED);
  });

  it("refuses an Organization Editor denied on the Assistant", async () => {
    const world = await seed();
    signIn("editor");
    mocks.grants.set("*", { role: "editor", scope: "all", override: null });
    mocks.grants.set(world.mine, { role: "editor", scope: "all", override: { role: "denied" } });
    await expectAllRefused(world, [world.mine]);
  });

  it("lets an Organization Editor change a shared Source and a Library one", async () => {
    const world = await seed();
    signIn("editor");
    mocks.grants.set("*", { role: "editor", scope: "all", override: null });
    for (const links of [[world.mine, world.other], []]) {
      const site = await world.source("editor-site", "website", links);
      await setRecrawlScheduleAction(world.mine, site.id, "daily");
      expect((await db.getSource(site.id))?.recrawlSchedule).toBe("daily");
      await deleteOrgSourceAction(site.id);
      expect(await db.getSource(site.id)).toBeNull();
    }
  });
});

describe("the Knowledge page's own list of Sources", () => {
  it("names the ones that answer for this Assistant alone, counting links the Member cannot see", async () => {
    const world = await seed();
    mocks.hidden.add(world.other);
    const own = await world.source("list-own", "faq", [world.mine]);
    const shared = await world.source("list-shared", "faq", [world.mine, world.other]);
    const ids = await soleSourceIdsFor(DEMO_ORG.id, world.mine);
    expect(ids).toContain(own.id);
    expect(ids).not.toContain(shared.id);
  });
});
