import { describe, expect, it } from "vitest";
import { z } from "zod";
import { CieleClient } from "@ciele/client";
import { callTool } from "./server.ts";
import { buildTools, type CieleTool } from "./tools.ts";

/** Tool calls against a stubbed fetch: request shapes + the read-only gate. */

interface Captured {
  url: string;
  method: string;
  body?: string;
  formFile?: { name: string; text: string };
  /** The JSON-encoded `assistantIds` multipart field (PRD #726 links). */
  formLinks?: string;
}

function harness(
  respond: (c: Captured) => { status?: number; json?: unknown } = () => ({
    json: { ok: true },
  })
) {
  const calls: Captured[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const captured: Captured = {
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    if (init?.body instanceof FormData) {
      const value = init.body.get("file");
      if (value instanceof File) {
        captured.formFile = { name: value.name, text: await value.text() };
      }
      const links = init.body.get("assistantIds");
      if (typeof links === "string") captured.formLinks = links;
    }
    calls.push(captured);
    const { status = 200, json = {} } = respond(captured);
    return new Response(status === 204 ? null : JSON.stringify(json), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const client = new CieleClient({
    apiKey: "ciele_sk_test",
    baseUrl: "http://self.host",
    fetch: fetchImpl,
  });
  const tools = new Map(buildTools(client).map((t) => [t.name, t]));
  const tool = (name: string): CieleTool => {
    const found = tools.get(name);
    if (!found) throw new Error(`no tool ${name}`);
    return found;
  };
  return { calls, tool, tools };
}

describe("ciele MCP tools", () => {
  it("keeps webhook reads available in read-only mode and refuses subscription writes", async () => {
    const { calls, tool } = harness();
    const configuration = tool("manage_configuration");
    for (const action of ["webhook_list", "webhook_deliveries"]) {
      const result = await callTool(configuration, { action, id: "wh1" }, true);
      expect(result.isError).not.toBe(true);
    }
    expect(calls).toHaveLength(2);
    expect(calls[1].url).toMatch(/\/webhooks\/wh1\/deliveries$/);
    for (const action of ["webhook_create", "webhook_update", "webhook_pause", "webhook_resume", "webhook_delete", "webhook_test"]) {
      const result = await callTool(configuration, { action, id: "wh1", input: {}, patch: {} }, true);
      expect(result.isError).toBe(true);
    }
    expect(calls).toHaveLength(2);
    await callTool(configuration, { action: "webhook_pause", id: "wh1" }, false);
    expect(JSON.parse(calls[2].body ?? "{}")).toEqual({ paused: true });
  });

  it("registers the coarse tool set covering every domain", () => {
    const { tools } = harness();
    expect([...tools.keys()].sort()).toEqual([
      "ciele_identity",
      "manage_assistants",
      // Teammate channels (#778): the group threads, read and shaped. No post
      // action, because a message starts a chain of model turns.
      "manage_channels",
      "manage_configuration",
      "manage_flows",
      "manage_help_desks",
      "manage_improvements",
      "manage_integrations",
      "manage_knowledge",
      "manage_memories",
      "manage_organization",
      "manage_projects",
      "manage_sso",
      // The work inside Projects (#1069).
      "manage_tasks",
      "manage_teammates",
      "publish_assistant",
      "read_inbox",
    ]);
  });

  it("searches the knowledge, read-only included, and needs a query", async () => {
    const { calls, tool } = harness(() => ({
      json: { query: "vpn", assistantId: null, results: [] },
    }));

    // A read-only agent's first job is answering from the knowledge.
    const result = await callTool(tool("manage_knowledge"), { action: "search", query: "vpn" }, true);
    expect(result.isError).toBeUndefined();
    expect(calls[0]).toMatchObject({ method: "POST" });
    expect(calls[0].url).toContain("/knowledge/search");
    expect(JSON.parse(calls[0].body!)).toEqual({ query: "vpn" });

    await callTool(
      tool("manage_knowledge"),
      { action: "search", query: "vpn", assistantId: "a1" },
      false
    );
    expect(JSON.parse(calls[1].body!)).toEqual({ query: "vpn", assistantId: "a1" });

    const missing = await callTool(tool("manage_knowledge"), { action: "search" }, false);
    expect(missing.isError).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("asks an Assistant, and read-only refuses it because it creates a Conversation", async () => {
    const { calls, tool } = harness(() => ({
      json: { conversationId: "conv", messageId: "m", flowName: null, answer: "Yes.", sources: [], error: null },
    }));
    const refused = await callTool(
      tool("manage_assistants"),
      { action: "ask", id: "a1", question: "Open on Sunday?" },
      true
    );
    expect(refused.isError).toBe(true);
    expect(calls).toHaveLength(0);

    await callTool(
      tool("manage_assistants"),
      { action: "ask", id: "a1", question: "Open on Sunday?", conversationId: "conv-0" },
      false
    );
    expect(calls[0]).toMatchObject({ method: "POST" });
    expect(calls[0].url).toContain("/assistants/a1/ask");
    expect(JSON.parse(calls[0].body!)).toEqual({ question: "Open on Sunday?", conversationId: "conv-0" });
  });

  it("reaches Projects and the Agent memory layer, and not the User one", async () => {
    const { calls, tool } = harness(() => ({ json: { ok: true } }));

    await callTool(
      tool("manage_projects"),
      { action: "set_document", id: "p1", body: "Ship it.", note: "kickoff" },
      false
    );
    expect(calls[0]).toMatchObject({ method: "PUT" });
    expect(calls[0].url).toContain("/projects/p1/document");

    await callTool(
      tool("manage_teammates"),
      { action: "set_memory", id: "t1", body: "Refunds go to billing." },
      false
    );
    expect(calls[1].url).toContain("/teammates/t1/memory");

    // The User layer is console-only by design: an API key acts as the Member
    // who minted it, so an action here would expose that Member's own document.
    const names = buildTools(null as never).flatMap((t) => [
      t.name,
      ...Object.keys(t.schema),
    ]);
    expect(names).not.toContain("manage_my_memory");
  });

  it("checks a Flow without writing it, and read-only still allows that", async () => {
    const { calls, tool } = harness(() => ({ json: { patch: {}, proposal: {} } }));

    await callTool(
      tool("manage_flows"),
      { action: "draft", summary: "add a refund branch", flow: { actions: ["connector"] } },
      false
    );
    expect(calls[0]).toMatchObject({ method: "POST" });
    expect(calls[0].url).toContain("/flows/draft");

    await callTool(
      tool("manage_flows"),
      { action: "validate", assistantId: "a1", rationale: "own flow", flow: { name: "R" } },
      false
    );
    expect(calls[1].url).toContain("/assistants/a1/flows/validate");

    // Neither stores anything, so a read-only server must not refuse them:
    // checking your work is the one thing a read-only agent should be able to
    // do before asking a human to write.
    for (const action of ["draft", "validate"]) {
      const result = await callTool(
        tool("manage_flows"),
        {
          action,
          summary: "s",
          rationale: "r",
          assistantId: "a1",
          flow: { name: "R" },
        },
        true
      );
      expect(result.isError, action).toBeUndefined();
    }

    await callTool(tool("manage_flows"), { action: "runs", id: "f1", state: "failed", offset: 20 }, false);
    expect(calls[4].url).toContain("/flows/f1/runs?offset=20&state=failed");
  });

  it("arms a Teammate: grants as a whole set, routines by id", async () => {
    const { calls, tool } = harness(() => ({ json: { ok: true } }));

    await callTool(
      tool("manage_teammates"),
      { action: "set_grants", id: "t1", domains: ["improvements"], ceiling: "edit" },
      false
    );
    expect(calls[0]).toMatchObject({ method: "PUT" });
    expect(calls[0].url).toContain("/teammates/t1/grants");
    expect(JSON.parse(calls[0].body!)).toEqual({
      domains: ["improvements"],
      ceiling: "edit",
    });

    // An empty set is a revoke and must reach the server; a *missing* set is a
    // caller mistake and must not.
    await callTool(
      tool("manage_teammates"),
      { action: "set_grants", id: "t1", domains: [] },
      false
    );
    expect(JSON.parse(calls[1].body!).domains).toEqual([]);
    const refusal = await callTool(
      tool("manage_teammates"),
      { action: "set_grants", id: "t1" },
      false
    );
    expect(refusal.isError).toBe(true);
    expect(calls).toHaveLength(2);

    await callTool(
      tool("manage_teammates"),
      { action: "add_routine", id: "t1", instruction: "Triage", cadence: "daily", hour: 8 },
      false
    );
    expect(calls[2]).toMatchObject({ method: "POST" });
    expect(calls[2].url).toContain("/teammates/t1/routines");

    await callTool(
      tool("manage_teammates"),
      { action: "delete_routine", routineId: "r1" },
      false
    );
    expect(calls[3]).toMatchObject({ method: "DELETE" });
    expect(calls[3].url).toContain("/routines/r1");
  });

  it("lets read-only inspect a Teammate's grants but never change them", async () => {
    const { tool } = harness(() => ({ json: { domains: [] } }));
    expect(
      (await callTool(tool("manage_teammates"), { action: "grants", id: "t1" }, true))
        .isError
    ).toBeUndefined();
    expect(
      (
        await callTool(
          tool("manage_teammates"),
          { action: "set_grants", id: "t1", domains: ["inbox"] },
          true
        )
      ).isError
    ).toBe(true);
  });

  // `provision` forwarded only `input`, while the tool advertises the
  // governance dials and a Routine at the top level. An agent that put them
  // there got a Teammate that answers and cannot act, reported as a full
  // success — the exact outcome `provision` exists to prevent.
  it("carries the top-level governance and routine fields into provision", async () => {
    const { calls, tool } = harness(() => ({
      json: { teammate: { id: "t1" }, governance: null, routines: [], partial: null },
    }));
    const result = await callTool(
      tool("manage_teammates"),
      {
        action: "provision",
        input: { name: "Triage" },
        domains: ["improvements"],
        ceiling: "member",
        approvalBypass: true,
        instruction: "Triage new feedback",
        cadence: "daily",
        hour: 8,
      },
      false
    );
    expect(result.isError).toBeUndefined();
    expect(JSON.parse(calls[0].body!)).toEqual({
      name: "Triage",
      grants: ["improvements"],
      ceiling: "member",
      approvalBypass: true,
      routines: [{ instruction: "Triage new feedback", cadence: "daily", hour: 8 }],
    });
  });

  it("asks the deployment for the Flow catalogue rather than remembering one", async () => {
    const { calls, tool } = harness(() => ({
      json: { actions: ["search_knowledge"], conditionKinds: ["url"] },
    }));
    const result = await callTool(tool("manage_flows"), { action: "catalog" }, false);
    expect(result.isError).toBeUndefined();
    expect(calls[0]).toMatchObject({
      method: "GET",
      url: "http://self.host/api/v1/flows/catalog",
    });
    // A compiled-in copy would go stale against a newer deployment, which is
    // the one thing a catalogue must not do.
    expect(JSON.parse(result.content[0].text).actions).toEqual(["search_knowledge"]);
  });

  it("allows the catalogue in read-only mode: it is a read", async () => {
    const { tool } = harness(() => ({ json: { actions: [] } }));
    expect(
      (await callTool(tool("manage_flows"), { action: "catalog" }, true)).isError
    ).toBeUndefined();
  });

  it("adds knowledge to the Library without a collection id", async () => {
    const { calls, tool } = harness();

    await callTool(
      tool("manage_knowledge"),
      { action: "add_org_url", url: "https://example.com/help", assistantIds: ["a1"] },
      false
    );
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: "http://self.host/api/v1/knowledge/sources",
    });
    expect(JSON.parse(calls[0].body!)).toEqual({
      kind: "url",
      url: "https://example.com/help",
      assistantIds: ["a1"],
    });

    await callTool(
      tool("manage_knowledge"),
      {
        action: "add_org_file",
        name: "notes.txt",
        fileBase64: Buffer.from("hello").toString("base64"),
        assistantIds: ["a1"],
      },
      false
    );
    expect(calls[1].url).toContain("/knowledge/sources");
    expect(calls[1].formFile).toEqual({ name: "notes.txt", text: "hello" });
    expect(calls[1].formLinks).toBe('["a1"]');

    // The Library has no owner, so an add that names no Assistant is refused
    // here and spends no round trip.
    const refusal = await callTool(
      tool("manage_knowledge"),
      { action: "add_org_text", text: "hello" },
      false
    );
    expect(refusal.isError).toBe(true);
    expect(calls).toHaveLength(2);
  });

  it("tool calls become the right API requests", async () => {
    const { calls, tool } = harness();

    await callTool(tool("manage_assistants"), { action: "create", title: "Bot" }, false);
    expect(calls[0]).toMatchObject({
      method: "POST",
      url: "http://self.host/api/v1/assistants",
    });
    expect(JSON.parse(calls[0].body!).title).toBe("Bot");

    await callTool(
      tool("manage_flows"),
      { action: "update", id: "f1", flow: { enabled: false } },
      false
    );
    expect(calls[1]).toMatchObject({ method: "PATCH" });
    expect(calls[1].url).toContain("/flows/f1");

    await callTool(
      tool("manage_knowledge"),
      {
        action: "add_file",
        collectionId: "c1",
        name: "notes.txt",
        fileBase64: Buffer.from("hello").toString("base64"),
        assistantIds: ["a1"],
      },
      false
    );
    expect(calls[2].formFile).toEqual({ name: "notes.txt", text: "hello" });
    expect(calls[2].formLinks).toBe('["a1"]');

    await callTool(
      tool("manage_knowledge"),
      {
        action: "import_faqs",
        collectionId: "c1",
        csvText: "question,answer\nQ,A\n",
        assistantIds: ["a1"],
      },
      false
    );
    expect(calls[3].url).toContain("/collections/c1/faqs/import");
    expect(calls[3].formFile?.name).toBe("faqs.csv");
    expect(calls[3].formLinks).toBe('["a1"]');

    await callTool(tool("publish_assistant"), { action: "publish", assistantId: "a1" }, false);
    expect(calls[4]).toMatchObject({ method: "POST" });
    expect(calls[4].url).toContain("/assistants/a1/publish");

    await callTool(
      tool("read_inbox"),
      { action: "export", conversationIds: ["c1", "c2"] },
      false
    );
    expect(JSON.parse(calls[5].body!)).toEqual({ conversationIds: ["c1", "c2"] });

    await callTool(
      tool("manage_memories"),
      { action: "list", subjectId: "user@example.com" },
      false
    );
    expect(calls[6].url).toContain("/memories/subjects/user%40example.com");

    await callTool(
      tool("manage_sso"),
      { action: "set_identity", identityClaim: "email" },
      false
    );
    expect(JSON.parse(calls[7].body!)).toEqual({ identityClaim: "email" });

    await callTool(
      tool("manage_help_desks"),
      { action: "create", input: { name: "Admissions" } },
      false
    );
    expect(calls[8]).toMatchObject({ method: "POST" });
    expect(calls[8].url).toContain("/help-desks");

    await callTool(
      tool("manage_configuration"),
      { action: "assistant_skills_set", assistantId: "a1", skillIds: ["s1"] },
      false
    );
    expect(JSON.parse(calls[9].body!)).toEqual({ skillIds: ["s1"] });

    await callTool(
      tool("manage_organization"),
      { action: "member_set_role", id: "u1", role: "editor" },
      false
    );
    expect(JSON.parse(calls[10].body!)).toEqual({ role: "editor" });

    await callTool(
      tool("manage_integrations"),
      { action: "provider_set_embedding", connectionId: null },
      false
    );
    expect(JSON.parse(calls[11].body!)).toEqual({ connectionId: null });
  });

  it("read-only mode refuses every mutation before it reaches the network", async () => {
    const { calls, tool, tools } = harness();
    const mutating: Array<[string, Record<string, unknown>]> = [
      ["manage_assistants", { action: "delete", id: "a1" }],
      ["manage_assistants", { action: "create", title: "x" }],
      ["manage_flows", { action: "reorder", assistantId: "a1", orderedIds: [] }],
      ["manage_knowledge", { action: "add_text", collectionId: "c1", text: "x" }],
      ["manage_knowledge", { action: "delete_source", sourceId: "s1" }],
      ["publish_assistant", { action: "unpublish", assistantId: "a1" }],
      ["manage_improvements", { action: "update", id: "i1", patch: {} }],
      ["manage_memories", { action: "wipe", subjectId: "s1" }],
      ["manage_memories", { action: "disable" }],
      ["manage_sso", { action: "set_identity", identityClaim: "email" }],
      ["manage_sso", { action: "validate" }],
      ["read_inbox", { action: "delete", conversationId: "c1" }],
      ["manage_help_desks", { action: "delete", id: "h1" }],
      ["manage_configuration", { action: "alert_resolve", id: "a1" }],
      ["manage_organization", { action: "api_key_revoke", id: "k1" }],
      ["manage_integrations", { action: "provider_delete", id: "p1" }],
    ];
    for (const [name, args] of mutating) {
      const result = await callTool(tool(name), args, true);
      expect(result.isError).toBe(true);
      expect(result.content[0].text).toContain("Read-only mode");
    }
    expect(calls).toHaveLength(0);

    // Reads still work in read-only mode.
    const listed = await callTool(tool("manage_assistants"), { action: "list" }, true);
    expect(listed.isError).toBeUndefined();
    const status = await callTool(
      tool("publish_assistant"),
      { action: "status", assistantId: "a1" },
      true
    );
    expect(status.isError).toBeUndefined();
    expect(calls.length).toBe(2);

    // Every tool declares read-only-safe reads.
    expect(tools.get("ciele_identity")!.mutates({})).toBe(false);
    expect(tools.get("read_inbox")!.mutates({ action: "export" })).toBe(false);
    expect(tools.get("read_inbox")!.mutates({ action: "pin" })).toBe(true);
    expect(tools.get("manage_memories")!.mutates({ action: "list" })).toBe(false);
    expect(tools.get("manage_sso")!.mutates({ action: "status" })).toBe(false);
    expect(tools.get("manage_help_desks")!.mutates({ action: "list" })).toBe(false);
    expect(tools.get("manage_configuration")!.mutates({ action: "goal_list" })).toBe(false);
    expect(tools.get("manage_organization")!.mutates({ action: "member_list" })).toBe(false);
    expect(tools.get("manage_integrations")!.mutates({ action: "provider_list" })).toBe(false);
    // The channel oversight reads: `listOrgChannelsOp` / `readOrgChannelOp`
    // mutate nothing (both declare `entities: () => []`), so read-only mode
    // must not refuse them. Missing from READ_ACTIONS they were unusable.
    expect(tools.get("manage_channels")!.mutates({ action: "oversight" })).toBe(false);
    expect(tools.get("manage_channels")!.mutates({ action: "oversight_read" })).toBe(false);
    expect(tools.get("manage_channels")!.mutates({ action: "list" })).toBe(false);
    expect(tools.get("manage_channels")!.mutates({ action: "delete" })).toBe(true);
  });

  it("missing per-action fields and API errors become error results, not throws", async () => {
    const { tool } = harness(() => ({
      status: 403,
      json: { error: { code: "forbidden", message: "role too low" } },
    }));

    const missing = await callTool(tool("manage_assistants"), { action: "get" }, false);
    expect(missing.isError).toBe(true);
    expect(missing.content[0].text).toContain('"id" is required');

    const denied = await callTool(
      tool("manage_assistants"),
      { action: "delete", id: "a1" },
      false
    );
    expect(denied.isError).toBe(true);
    expect(denied.content[0].text).toBe("403 forbidden: role too low");
  });

  it("results serialize as JSON text content", async () => {
    const { tool } = harness(() => ({ json: { data: [{ id: "a1" }] } }));
    const result = await callTool(tool("manage_assistants"), { action: "list" }, false);
    expect(result.content[0].type).toBe("text");
    expect(JSON.parse(result.content[0].text)).toEqual({ data: [{ id: "a1" }] });
  });

  /**
   * 2026-07-28 asks servers to return tools in a deterministic order so
   * clients can cache and LLM prompt caches hit (#701). `buildTools` returns
   * an array literal, which already satisfies it, this locks that in, because
   * the obvious future refactor (build from a map/registry) would silently
   * break it.
   */
  it("returns tools in a deterministic order", () => {
    const names = () =>
      buildTools(
        new CieleClient({ apiKey: "ciele_sk_test", baseUrl: "http://self.host" })
      ).map((tool) => tool.name);

    expect(names()).toEqual(names());
    expect(names()[0]).toBe("ciele_identity");
  });

  /**
   * SEP-2106 loosened `inputSchema` to any JSON Schema 2020-12. Every tool
   * declares a raw Zod shape that `server.ts` wraps in `z.object`, so what
   * reaches the wire must be an object schema, a tool whose schema is not an
   * object would be rejected by a strict client.
   */
  it("every tool declares an object-shaped input schema", () => {
    const { tools } = harness();
    for (const tool of tools.values()) {
      const jsonSchema = z.toJSONSchema(z.object(tool.schema));
      expect(jsonSchema.type, `${tool.name} input schema`).toBe("object");
      if (tool.name !== "ciele_identity") {
        // Every domain tool discriminates on `action`.
        expect(Object.keys(jsonSchema.properties ?? {})).toContain("action");
      }
    }
  });
});


it("keeps Business hours reads in read-only mode and blocks schedule/timezone writes", async () => {
  const { calls, tool } = harness();
  const configuration = tool("manage_configuration");
  expect((await callTool(configuration, { action: "business_hours_list" }, true)).isError).not.toBe(true);
  expect(calls).toHaveLength(1);
  for (const action of ["business_hours_create", "business_hours_update", "business_hours_delete", "business_hours_timezone"]) {
    expect((await callTool(configuration, { action, id: "hours", input: {}, patch: {} }, true)).isError).toBe(true);
  }
  expect(calls).toHaveLength(1);
  await callTool(configuration, { action: "business_hours_timezone", input: { timezone: "Europe/Rome" } }, false);
  expect(calls[1]).toMatchObject({ method: "PATCH", body: JSON.stringify({ timezone: "Europe/Rome" }) });
});

it("exposes portable and schedule reads in read-only mode while blocking mutations", async () => {
  const { calls, tool } = harness();
  const assistants = tool("manage_assistants"); const configuration = tool("manage_configuration");
  expect((await callTool(assistants, { action: "export", id: "a1" }, true)).isError).not.toBe(true);
  expect((await callTool(configuration, { action: "export_schedule_list" }, true)).isError).not.toBe(true);
  expect(calls).toHaveLength(2);
  expect((await callTool(assistants, { action: "import", bundle: {} }, true)).isError).toBe(true);
  expect((await callTool(configuration, { action: "export_schedule_update", id: "s1", patch: { enabled: false } }, true)).isError).toBe(true);
  expect(calls).toHaveLength(2);
  await callTool(configuration, { action: "export_schedule_update", id: "s1", patch: { enabled: false } }, false);
  expect(JSON.parse(calls[2].body ?? "{}")).toEqual({ enabled: false });
});
