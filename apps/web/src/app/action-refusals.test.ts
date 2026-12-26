import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { sealSecret } from "@agent-hub/core";
import { DEMO_ORG, getMockDb, type Db } from "@agent-hub/db";

vi.mock("server-only", () => ({}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn(), revalidateTag: vi.fn() }));
vi.mock("next/server", () => ({ after: vi.fn() }));
vi.mock("@/lib/authz", () => ({ requireMember: vi.fn(), requireSession: vi.fn() }));
vi.mock("@/lib/data", () => ({ getDb: vi.fn() }));
vi.mock("@/lib/platform", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/platform")>()),
  isPlatformOwner: () => false,
}));
vi.mock("@/lib/widget-db", () => ({ getWidgetDb: vi.fn(), invalidatePublication: vi.fn() }));

import { actionErrorMessage } from "@/lib/action-error";
import { requireMember, requireSession } from "@/lib/authz";
import { getDb } from "@/lib/data";
import { webOperationPorts } from "@/lib/op-ports";
import { getWidgetDb } from "@/lib/widget-db";
import { retryExportJobAction } from "./(admin)/insights/exports/actions";
import {
  addOrgWebsiteSourceAction,
  addWebsiteSourceAction,
  configureSlackBotAction,
  deleteApplicationConnectionAction,
  discoverApplicationScopesAction,
  evaluationDefaultContextAction,
  importFaqsAction,
  reprocessSourceAction,
  retrySourceIngestAction,
  switchOrganizationAction,
  updateAssistantAction,
  updatePlatformPromptAction,
  updateWebsiteSourceAction,
  uploadAssistantAvatarAction,
} from "./actions";

const FALLBACK = "Could not do it";

/**
 * What the Member reads in a production build, where the browser gets a fixed
 * sentence and the digest, never the thrown message.
 */
async function shown(run: () => Promise<unknown>): Promise<string> {
  try {
    await run();
  } catch (error) {
    const digest = (error as { digest?: string }).digest ?? "2854921937";
    const received = Object.assign(new Error("The specific message is omitted in production builds"), { digest });
    return actionErrorMessage(received, FALLBACK);
  }
  throw new Error("the action did not refuse");
}

describe("refusals an action writes for the Member", () => {
  let db: Db;

  beforeEach(() => {
    db = getMockDb();
    const session = { organization: DEMO_ORG, userId: "u-1", role: "owner", email: "member@example.test" };
    vi.mocked(requireMember).mockResolvedValue({ db, organizationId: DEMO_ORG.id, session } as never);
    vi.mocked(requireSession).mockResolvedValue(session as never);
    vi.mocked(getDb).mockResolvedValue(db);
    vi.mocked(getWidgetDb).mockReturnValue(db);
    vi.stubEnv("APP_ENCRYPTION_KEY", "action-refusals-test-key");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("knowledge: a Source, a website and a CSV", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Refusals" });
    const collection = await db.createCollection(assistant.id, { name: "Refusals" });
    const file = await db.createSource({ collectionId: collection.id, name: "a.pdf", kind: "file", config: {} });
    const site = await db.createSource({
      collectionId: collection.id,
      name: "Docs",
      kind: "website",
      config: { url: "https://public.example/docs" },
    });

    expect(await shown(() => reprocessSourceAction(assistant.id, collection.id, "gone"))).toBe("Source not found");
    expect(await shown(() => reprocessSourceAction(assistant.id, collection.id, file.id))).toContain("Re-upload the file");
    expect(await shown(() => retrySourceIngestAction(assistant.id, collection.id, "gone"))).toBe("Source not found");
    expect(await shown(() => retrySourceIngestAction(assistant.id, collection.id, file.id))).toContain("can't be retried");
    expect(
      await shown(() => addWebsiteSourceAction(assistant.id, collection.id, { name: "Docs", url: "not a url" })),
    ).toContain("website address");
    expect(await shown(() => addOrgWebsiteSourceAction({ name: "Docs", url: "https://public.example" }, []))).toBe(
      "Pick at least one assistant",
    );
    expect(
      await shown(() => updateWebsiteSourceAction(assistant.id, site.id, { name: "Docs", url: "https://other.example" })),
    ).toContain("The crawl URL cannot be changed");
    expect(await shown(() => importFaqsAction(new FormData()))).toBe("Missing assistant, collection, or file");
  });

  it("Application Connections and the Slack bot", async () => {
    expect(await shown(() => discoverApplicationScopesAction("gone"))).toBe("Application Connection not found");
    expect(await shown(() => deleteApplicationConnectionAction("gone"))).toBe("Application Connection not found");

    const connection = await db.createApplicationConnection({
      organizationId: DEMO_ORG.id,
      provider: "slack",
      name: "Slack",
      sealedCredentials: sealSecret(JSON.stringify({ accessToken: "t" })),
      providerAccountId: "T1",
      scopes: [],
      metadata: {},
    });
    expect(
      await shown(() => configureSlackBotAction(connection.id, { assistantId: "as_1", channelIds: ["C1"] })),
    ).toContain("Configure Slack event delivery");
    // From `saveSlackBotSettings`, which the action calls.
    expect(await shown(() => configureSlackBotAction("gone", null))).toBe("Slack connection not found");

    await db.updateApplicationConnection(connection.id, { status: "reauthorization_required" });
    expect(await shown(() => discoverApplicationScopesAction(connection.id))).toBe(
      "Reconnect this Application before browsing its content",
    );
  });

  it("an Assistant, an Organization, an export and Eval", async () => {
    expect(await shown(() => updateAssistantAction("gone", { voice: { enabled: true } as never }))).toBe("Assistant not found");
    expect(await shown(() => uploadAssistantAvatarAction("gone", new FormData()))).toBe("Assistant not found");
    vi.spyOn(db, "getCurrentOrg").mockResolvedValueOnce(null);
    expect(await shown(() => switchOrganizationAction("not-mine"))).toBe("Organization not found");
    expect(await shown(() => retryExportJobAction("gone"))).toBe("Export not found");
    expect(await shown(() => evaluationDefaultContextAction("gone", "answer"))).toBe("Assistant not found.");
    expect(await shown(() => evaluationDefaultContextAction("gone", "nope" as never))).toBe("Choose a valid stage.");
  });

  it("says which part of a voice selection is unavailable", async () => {
    const assistant = await db.createAssistant(DEMO_ORG.id, { title: "Voice" });
    expect(
      await shown(() =>
        updateAssistantAction(assistant.id, {
          voice: { ...assistant.voice, enabled: true, transcription: { provider: "openai", modelId: "gone" } } as never,
        }),
      ),
    ).toContain("Check your API connection in Settings");
  });

  it("does not name the platform prompt to somebody who is not its owner", async () => {
    expect(await shown(() => updatePlatformPromptAction("x"))).toBe("Not allowed");
  });

  it("an approved action whose colleague is gone", async () => {
    const ports = webOperationPorts(db, { organizationId: DEMO_ORG.id, memberId: "u-1", actorEmail: "member@example.test" });
    expect(
      await shown(() =>
        ports.runApprovedTeammateAction!({ teammateId: "gone", operation: "x", input: {}, requestedBy: null }),
      ),
    ).toBe("That colleague no longer exists");
  });
});
