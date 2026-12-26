import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { EXIT, runCli, type CliDeps } from "./index.ts";
import { memoryConfigStore } from "./testing.ts";

/** Command groups added in #628, against a stubbed fetch. */

interface Captured {
  url: string;
  method: string;
  body?: string;
  formFile?: { field: string; name: string; text: string };
  /** Non-file multipart fields, e.g. the JSON-encoded `assistantIds`. */
  formFields?: Record<string, string>;
}

function harness(
  respond: (c: Captured) => { status?: number; json?: unknown } = () => ({
    json: {},
  })
) {
  const calls: Captured[] = [];
  const out: string[] = [];
  const err: string[] = [];
  const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
    const captured: Captured = {
      url: String(input),
      method: init?.method ?? "GET",
      body: typeof init?.body === "string" ? init.body : undefined,
    };
    if (init?.body instanceof FormData) {
      for (const [field, value] of init.body.entries()) {
        if (value instanceof File) {
          captured.formFile ??= { field, name: value.name, text: await value.text() };
        } else {
          captured.formFields = { ...captured.formFields, [field]: value };
        }
      }
    }
    calls.push(captured);
    const { status = 200, json = {} } = respond(captured);
    return new Response(status === 204 ? null : JSON.stringify(json), {
      status,
      headers: { "content-type": "application/json" },
    });
  }) as typeof fetch;

  const deps: CliDeps = {
    env: { CIELE_API_KEY: "ciele_sk_test", CIELE_BASE_URL: "http://self.host" },
    stdout: (t) => out.push(t),
    stderr: (t) => err.push(t),
    config: memoryConfigStore(),
    fetchImpl,
  };
  return { deps, calls, out, err };
}

const tmp = () => mkdtempSync(join(tmpdir(), "ciele-cli-"));

describe("webhook commands", () => {
  it("requires confirmation, creates with a one-time secret, and supports pause, resume and delivery reads", async () => {
    const file = join(tmp(), "webhook.json");
    const input = { name: "Support events", url: "https://example.com/events", eventTypes: ["conversation.escalated"] };
    writeFileSync(file, JSON.stringify(input));
    const { deps, calls, out } = harness((request) => {
      if (request.method === "POST") return { status: 201, json: { subscription: { id: "wh1", ...input }, secret: "generated-signing-secret" } };
      if (request.method === "PATCH") return { json: { id: "wh1", ...JSON.parse(request.body ?? "{}") } };
      return { json: { data: [] } };
    });
    expect(await runCli(["webhooks", "create", "--file", file], deps)).toBe(EXIT.usage);
    expect(calls).toHaveLength(0);
    expect(await runCli(["webhooks", "create", "--file", file, "--yes"], deps)).toBe(EXIT.ok);
    expect(JSON.parse(calls[0].body ?? "{}")).toEqual(input);
    expect(out.join("\n")).toContain("generated-signing-secret");
    expect(await runCli(["webhooks", "pause", "wh1", "--yes"], deps)).toBe(EXIT.ok);
    expect(JSON.parse(calls[1].body ?? "{}")).toEqual({ paused: true });
    expect(await runCli(["webhooks", "resume", "wh1", "--yes"], deps)).toBe(EXIT.ok);
    expect(JSON.parse(calls[2].body ?? "{}")).toEqual({ paused: false });
    expect(await runCli(["webhooks", "deliveries", "wh1"], deps)).toBe(EXIT.ok);
    expect(calls[3].url).toMatch(/\/webhooks\/wh1\/deliveries$/);
  });
});

describe("flows commands", () => {
  it("create merges --file JSON with flags (flags win) and posts it", async () => {
    const dir = tmp();
    const file = join(dir, "flow.json");
    writeFileSync(
      file,
      JSON.stringify({ name: "from-file", trigger: "message", actions: ["message"] })
    );
    const { deps, calls } = harness(() => ({ json: { id: "f1", name: "Fees" } }));
    const code = await runCli(
      ["flows", "create", "a1", "--file", file, "--name", "Fees"],
      deps
    );
    expect(code).toBe(EXIT.ok);
    expect(calls[0].url).toBe("http://self.host/api/v1/assistants/a1/flows");
    expect(JSON.parse(calls[0].body!)).toEqual({
      name: "Fees",
      trigger: "message",
      actions: ["message"],
    });
  });

  it("reorder splits --ids; delete demands --yes", async () => {
    const { deps, calls } = harness(() => ({ json: { data: [] } }));
    await runCli(["flows", "reorder", "a1", "--ids", "f2,f1"], deps);
    expect(calls[0].url).toContain("/assistants/a1/flows/reorder");
    expect(JSON.parse(calls[0].body!)).toEqual({ orderedIds: ["f2", "f1"] });

    expect(await runCli(["flows", "delete", "f1"], deps)).toBe(EXIT.usage);
    expect(calls).toHaveLength(1); // the refused delete never hit the network
  });
});

describe("project commands", () => {
  it("set-document reads a local file and archiving is offered instead of delete", async () => {
    const dir = tmp();
    const path = join(dir, "notes.md");
    writeFileSync(path, "Ship before the freeze.");
    const { deps, calls } = harness(() => ({ json: { id: "p1", body: "x" } }));

    expect(
      await runCli(
        ["projects", "set-document", "p1", "--file", path, "--note", "kickoff"],
        deps
      )
    ).toBe(EXIT.ok);
    expect(calls[0]).toMatchObject({ method: "PUT" });
    expect(calls[0].url).toContain("/projects/p1/document");
    expect(JSON.parse(calls[0].body!)).toEqual({
      body: "Ship before the freeze.",
      note: "kickoff",
    });

    // Deleting cascades the project's decisions, so it asks, and it names the
    // reversible alternative rather than only refusing.
    expect(await runCli(["projects", "delete", "p1"], deps)).toBe(EXIT.usage);
    expect(await runCli(["projects", "delete", "p1", "--yes"], deps)).toBe(EXIT.ok);
    expect(calls[1]).toMatchObject({ method: "DELETE" });
  });

  it("teammates set-memory writes the whole agent document", async () => {
    const { deps, calls } = harness(() => ({ json: { id: "m1", body: "x" } }));
    expect(
      await runCli(
        ["teammates", "set-memory", "t1", "--body", "Refunds go to billing."],
        deps
      )
    ).toBe(EXIT.ok);
    expect(calls[0]).toMatchObject({ method: "PUT" });
    expect(calls[0].url).toContain("/teammates/t1/memory");
    expect(JSON.parse(calls[0].body!).body).toBe("Refunds go to billing.");
  });
});

describe("provisioning a teammate from the CLI", () => {
  it("keeps every --routine, not only the last one", async () => {
    const { deps, calls } = harness(() => ({
      json: { teammate: { id: "t1", name: "Triage" }, governance: null, routines: [], partial: null },
    }));

    expect(
      await runCli(
        [
          "teammates",
          "provision",
          "--name",
          "Triage",
          "--routine",
          "Morning sweep:daily:8",
          "--routine",
          "Weekly digest:weekly",
        ],
        deps
      )
    ).toBe(EXIT.ok);

    // The flag parser used to overwrite on repeat, so the second routine won
    // and the first vanished with no warning.
    const body = JSON.parse(calls[0].body!);
    expect(body.routines).toEqual([
      { instruction: "Morning sweep", cadence: "daily", hour: 8 },
      { instruction: "Weekly digest", cadence: "weekly", hour: undefined },
    ]);
  });

  it("exits 1, not 2, when the server refuses a step", async () => {
    const { deps } = harness(() => ({
      json: {
        teammate: { id: "t1", name: "Half" },
        governance: null,
        routines: [],
        partial: "grants",
        reason: "needs manageMembers",
      },
    }));
    expect(
      await runCli(["teammates", "provision", "--name", "Half", "--grants", "inbox"], deps)
    ).toBe(EXIT.error);
  });
});

describe("flow authoring and operator commands", () => {
  it("draft and validate post the file and store nothing", async () => {
    const dir = tmp();
    const patch = join(dir, "patch.json");
    writeFileSync(patch, JSON.stringify({ actions: ["connector"] }));
    const { deps, calls } = harness(() => ({ json: { patch: {}, proposal: {} } }));

    expect(
      await runCli(
        ["flows", "draft", "--file", patch, "--summary", "add a refund branch"],
        deps
      )
    ).toBe(EXIT.ok);
    expect(calls[0]).toMatchObject({ method: "POST" });
    expect(calls[0].url).toContain("/flows/draft");
    expect(JSON.parse(calls[0].body!).summary).toBe("add a refund branch");

    expect(
      await runCli(
        ["flows", "validate", "a1", "--file", patch, "--rationale", "own flow"],
        deps
      )
    ).toBe(EXIT.ok);
    expect(calls[1].url).toContain("/assistants/a1/flows/validate");

    // Both need their prose argument: an unexplained draft is what the Flows
    // Agent's tool contract refuses, and the CLI should not spend a round trip
    // finding that out.
    expect(await runCli(["flows", "draft", "--file", patch], deps)).toBe(EXIT.usage);
    expect(await runCli(["flows", "validate", "a1", "--file", patch], deps)).toBe(
      EXIT.usage
    );
    expect(calls).toHaveLength(2);
  });

  it("runs reads a flow's recent runs", async () => {
    const { deps, calls } = harness(() => ({ json: { data: [] } }));
    expect(await runCli(["flows", "runs", "f1", "--limit", "5", "--state", "failed"], deps)).toBe(EXIT.ok);
    expect(calls[0]).toMatchObject({ method: "GET" });
    expect(calls[0].url).toContain("/flows/f1/runs");
    expect(calls[0].url).toContain("limit=5");
    expect(calls[0].url).toContain("state=failed");
  });
});

describe("teammate governance commands", () => {
  it("set-grants sends the whole set, and an empty --domains revokes", async () => {
    const { deps, calls } = harness(() => ({
      json: { teammateId: "t1", domains: [], ceiling: "edit", approvalBypass: false },
    }));

    expect(
      await runCli(
        ["teammates", "set-grants", "t1", "--domains", "improvements,inbox"],
        deps
      )
    ).toBe(EXIT.ok);
    expect(calls[0]).toMatchObject({ method: "PUT" });
    expect(JSON.parse(calls[0].body!).domains).toEqual(["improvements", "inbox"]);

    // `--domains ""` is a revoke and must be sent; omitting the flag is not.
    expect(
      await runCli(["teammates", "set-grants", "t1", "--domains", ""], deps)
    ).toBe(EXIT.ok);
    expect(JSON.parse(calls[1].body!).domains).toEqual([]);
    expect(await runCli(["teammates", "set-grants", "t1"], deps)).toBe(EXIT.usage);
    expect(calls).toHaveLength(2);
  });

  // The parser does no kebab/camel normalisation, so a flag advertised as
  // `--approval-bypass` and read as `flags.approvalBypass` is inert: it exits 0
  // with a success line having sent nothing. Both commands that take it assert
  // it here, because a governance dial that silently does nothing is worse than
  // one that refuses.
  it("reads --approval-bypass under the name it advertises", async () => {
    const { deps, calls } = harness(() => ({
      json: { teammateId: "t1", domains: ["inbox"], ceiling: "edit", approvalBypass: true },
    }));

    expect(
      await runCli(
        ["teammates", "set-grants", "t1", "--domains", "inbox", "--approval-bypass"],
        deps
      )
    ).toBe(EXIT.ok);
    expect(JSON.parse(calls[0].body!).approvalBypass).toBe(true);

    const provision = harness(() => ({
      json: {
        teammate: { id: "t1", name: "Armed" },
        governance: { teammateId: "t1", domains: ["inbox"], ceiling: "edit", approvalBypass: true },
        routines: [],
        partial: null,
      },
    }));
    expect(
      await runCli(
        ["teammates", "provision", "--name", "Armed", "--grants", "inbox", "--approval-bypass"],
        provision.deps
      )
    ).toBe(EXIT.ok);
    expect(JSON.parse(provision.calls[0].body!).approvalBypass).toBe(true);
  });

  it("add-routine needs an instruction and a cadence; delete-routine needs --yes", async () => {
    const { deps, calls } = harness(() => ({
      json: { id: "r1", cadence: "daily" },
    }));

    expect(
      await runCli(["teammates", "add-routine", "t1", "--instruction", "Triage"], deps)
    ).toBe(EXIT.usage);
    expect(
      await runCli(
        ["teammates", "add-routine", "t1", "--instruction", "Triage", "--cadence", "daily"],
        deps
      )
    ).toBe(EXIT.ok);
    expect(calls[0].url).toContain("/teammates/t1/routines");

    // Stopping unattended work is destructive enough to confirm.
    expect(await runCli(["teammates", "delete-routine", "r1"], deps)).toBe(EXIT.usage);
    expect(
      await runCli(["teammates", "delete-routine", "r1", "--yes"], deps)
    ).toBe(EXIT.ok);
    expect(calls[1]).toMatchObject({ method: "DELETE" });
  });
});

describe("flow commands", () => {
  it("flows catalog asks the deployment and needs no ids", async () => {
    const { deps, calls } = harness(() => ({
      json: {
        triggers: [
          { trigger: "message", proactive: false, allowedActions: ["search_knowledge"] },
          { trigger: "page_load", proactive: true, allowedActions: ["notification"] },
        ],
        actions: ["search_knowledge", "notification"],
        conditionKinds: ["url", "schedule"],
        conditionLogic: ["any", "all"],
        actionsWithSettings: ["search_knowledge"],
        notes: [],
      },
    }));

    expect(await runCli(["flows", "catalog"], deps)).toBe(EXIT.ok);
    expect(calls[0]).toMatchObject({ method: "GET" });
    expect(calls[0].url).toContain("/flows/catalog");
  });
});

describe("assistants ask", () => {
  it("posts the question and prints the answer, its citations and how to continue", async () => {
    const { deps, calls, out } = harness(() => ({
      json: {
        conversationId: "conv-1",
        messageId: "msg-1",
        flowName: null,
        answer: "Open the Library, then Applications.",
        sources: [
          {
            documentId: "c1",
            documentTitle: "Connect Salesforce",
            sourceId: "s1",
            sourceName: "Salesforce",
            collectionName: "Knowledge Library",
            url: "https://help.example/sf",
          },
        ],
        error: null,
      },
    }));
    const code = await runCli(
      ["assistants", "ask", "a1", "How", "do", "I", "connect?", "--conversation", "conv-0"],
      deps
    );
    expect(code).toBe(EXIT.ok);
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://self.host/api/v1/assistants/a1/ask" });
    expect(JSON.parse(calls[0].body!)).toEqual({
      question: "How do I connect?",
      conversationId: "conv-0",
    });
    const printed = out.join("\n");
    expect(printed).toContain("Open the Library, then Applications.");
    expect(printed).toContain("[1] Connect Salesforce https://help.example/sf");
    expect(printed).toContain("Continue with --conversation conv-1");
  });

  it("exits non-zero when the turn failed, and needs a question", async () => {
    const { deps } = harness(() => ({
      json: { conversationId: "c", messageId: null, flowName: null, answer: "Sorry.", sources: [], error: "boom" },
    }));
    expect(await runCli(["assistants", "ask", "a1", "Hi"], deps)).toBe(EXIT.error);
    const { deps: bare, calls } = harness();
    expect(await runCli(["assistants", "ask", "a1"], bare)).toBe(EXIT.usage);
    expect(calls).toHaveLength(0);
  });
});

describe("knowledge commands", () => {
  it("knowledge search posts the whole query and prints each passage with its Source", async () => {
    const { deps, calls, out } = harness(() => ({
      json: {
        query: "reset my password",
        assistantId: "a1",
        results: [
          {
            rank: 1,
            content: "Go to the account page\nand choose Reset.",
            documentId: "c1",
            documentTitle: "Reset your password",
            sourceId: "s1",
            sourceName: "Help center",
            collectionName: "Knowledge Library",
            url: "https://help.example/reset",
            score: 0.8,
          },
        ],
      },
    }));
    const code = await runCli(
      ["knowledge", "search", "reset", "my", "password", "--assistant", "a1"],
      deps
    );
    expect(code).toBe(EXIT.ok);
    expect(calls[0]).toMatchObject({ method: "POST", url: "http://self.host/api/v1/knowledge/search" });
    expect(JSON.parse(calls[0].body!)).toEqual({ query: "reset my password", assistantId: "a1" });
    expect(out.join("\n")).toContain("1. Reset your password (Help center)");
    expect(out.join("\n")).toContain("   Go to the account page and choose Reset.");
  });

  it("knowledge search without a query prints usage and sends nothing", async () => {
    const { deps, calls } = harness();
    expect(await runCli(["knowledge", "search"], deps)).not.toBe(EXIT.ok);
    expect(calls).toHaveLength(0);
  });

  it("sources add-text reads a local file; add-file uploads multipart", async () => {
    const dir = tmp();
    const textPath = join(dir, "handbook.txt");
    writeFileSync(textPath, "Tuition is due in October.");
    const { deps, calls } = harness(() => ({
      json: { id: "s1", status: "processing" },
    }));

    await runCli(
      ["sources", "add-text", "c1", "--file", textPath, "--assistants", "a1"],
      deps
    );
    expect(JSON.parse(calls[0].body!)).toEqual({
      kind: "text",
      name: "handbook.txt",
      text: "Tuition is due in October.",
      assistantIds: ["a1"],
    });

    await runCli(
      ["sources", "add-file", "c1", "--file", textPath, "--assistants", "a1,a2"],
      deps
    );
    expect(calls[1].formFile).toMatchObject({
      field: "file",
      name: "handbook.txt",
      text: "Tuition is due in October.",
    });
    // Multipart carries no arrays, so the links travel as a JSON field.
    expect(calls[1].formFields).toEqual({ assistantIds: '["a1","a2"]' });
  });

  it("sources add-org posts to the Library and needs exactly one input", async () => {
    const dir = tmp();
    const path = join(dir, "handbook.txt");
    writeFileSync(path, "Tuition is due in October.");
    const { deps, calls } = harness(() => ({
      json: { id: "s1", status: "processing" },
    }));

    await runCli(
      ["sources", "add-org", "--url", "https://example.com/help", "--assistants", "a1"],
      deps
    );
    expect(calls[0].url).toContain("/knowledge/sources");
    expect(JSON.parse(calls[0].body!)).toEqual({
      kind: "url",
      url: "https://example.com/help",
      assistantIds: ["a1"],
    });

    await runCli(
      ["sources", "add-org", "--file", path, "--assistants", "a1"],
      deps
    );
    expect(calls[1].formFile).toMatchObject({ field: "file", name: "handbook.txt" });

    // Two inputs is as much a usage error as none: the verb picks one shape.
    expect(
      await runCli(
        ["sources", "add-org", "--url", "https://x.test", "--text", "hi", "--assistants", "a1"],
        deps
      )
    ).toBe(EXIT.usage);
    expect(await runCli(["sources", "add-org", "--text", "hi"], deps)).toBe(
      EXIT.usage
    );
    expect(calls).toHaveLength(2);
  });

  it("faqs import streams the local CSV as multipart", async () => {
    const dir = tmp();
    const csv = join(dir, "faqs.csv");
    writeFileSync(csv, "question,answer\nQ1,A1\n");
    const { deps, calls, out } = harness(() => ({
      json: { imported: 1, skipped: [] },
    }));
    const code = await runCli(
      ["faqs", "import", "c1", "--file", csv, "--assistants", "a1"],
      deps
    );
    expect(code).toBe(EXIT.ok);
    expect(calls[0].url).toContain("/collections/c1/faqs/import");
    expect(calls[0].formFile?.name).toBe("faqs.csv");
    expect(calls[0].formFields).toEqual({ assistantIds: '["a1"]' });
    expect(out[0]).toContain("Imported 1");
  });

  /**
   * PRD #726 made the Assistant links mandatory server-side. Every add asks
   * for them up front rather than spending a round trip on a request the
   * operations layer is going to refuse.
   */
  it("every knowledge add refuses without --assistants, before the network", async () => {
    const dir = tmp();
    const path = join(dir, "faqs.csv");
    writeFileSync(path, "question,answer\nQ1,A1\n");
    const { deps, calls } = harness();

    const attempts: string[][] = [
      ["sources", "add-text", "c1", "--text", "body"],
      ["sources", "add-url", "c1", "--url", "https://example.com/help"],
      ["sources", "add-file", "c1", "--file", path],
      ["faqs", "add", "c1", "--question", "Q", "--answer", "A"],
      ["faqs", "import", "c1", "--file", path],
    ];
    for (const argv of attempts) {
      expect(await runCli(argv, deps), argv.join(" ")).toBe(EXIT.usage);
    }
    // An empty list is not an answer here either (unlike `sources link`).
    expect(
      await runCli(["faqs", "add", "c1", "--question", "Q", "--answer", "A", "--assistants", ""], deps)
    ).toBe(EXIT.usage);
    expect(calls).toHaveLength(0);
  });
});

describe("publish commands", () => {
  it("status/create/restore hit the right routes; remove demands --yes", async () => {
    const { deps, calls } = harness(({ url }) =>
      url.endsWith("/publish") && !url.includes("republish")
        ? { json: { published: false } }
        : { json: { version: 2, publicationId: "p2" } }
    );
    await runCli(["publish", "status", "a1"], deps);
    expect(calls[0].method).toBe("GET");
    await runCli(["publish", "create", "a1"], deps);
    expect(calls[1].method).toBe("POST");
    await runCli(["publish", "restore", "a1", "p1"], deps);
    expect(calls[2].url).toContain("/assistants/a1/republish");
    expect(JSON.parse(calls[2].body!)).toEqual({ publicationId: "p1" });

    expect(await runCli(["publish", "remove", "a1"], deps)).toBe(EXIT.usage);
    expect(calls).toHaveLength(3);
  });
});

describe("teammates commands", () => {
  it("builds the persona requests, and refuses to retire one without --yes", async () => {
    const { deps, calls, err } = harness(({ method }) =>
      method === "DELETE" ? { status: 204 } : { json: { id: "tm1", name: "Nora" } }
    );
    await runCli(
      ["teammates", "create", "--name", "Nora", "--title", "Support Copywriter"],
      deps
    );
    expect(calls[0].method).toBe("POST");
    expect(JSON.parse(calls[0].body!)).toMatchObject({
      name: "Nora",
      title: "Support Copywriter",
    });

    await runCli(["teammates", "update", "tm1", "--role", "You draft notes."], deps);
    expect(calls[1].method).toBe("PATCH");
    expect(JSON.parse(calls[1].body!)).toEqual({ roleDescription: "You draft notes." });

    // A soft delete is still a delete: it needs saying out loud.
    expect(await runCli(["teammates", "delete", "tm1"], deps)).toBe(EXIT.usage);
    expect(err.join(" ")).toContain("--yes");
    expect(calls).toHaveLength(2);
    await runCli(["teammates", "delete", "tm1", "--yes"], deps);
    expect(calls[2].method).toBe("DELETE");
    expect(calls[2].url).toContain("/teammates/tm1");
  });

  it("reads the key holder's own thread and one conversation in it", async () => {
    const { deps, calls } = harness(() => ({ json: { data: [] } }));
    await runCli(["teammates", "conversations", "tm1"], deps);
    expect(calls[0].url).toContain("/teammates/tm1/conversations");
    await runCli(["teammates", "conversation", "tm1", "c1"], deps);
    expect(calls[1].url).toContain("/teammates/tm1/conversations/c1");
  });
});

describe("channels commands", () => {
  it("opens a channel from flags and shapes its roster by id", async () => {
    const { deps, calls } = harness(({ method }) =>
      method === "DELETE" || method === "POST"
        ? { status: 204 }
        : { json: { id: "ch1", name: "Launch week" } }
    );
    await runCli(
      [
        "channels",
        "create",
        "--name",
        "Launch week",
        "--teammates",
        "tm1,tm2",
        "--members",
        "u1",
      ],
      deps
    );
    expect(calls[0].method).toBe("POST");
    expect(JSON.parse(calls[0].body!)).toEqual({
      name: "Launch week",
      teammateIds: ["tm1", "tm2"],
      memberIds: ["u1"],
      projectId: undefined,
    });

    await runCli(["channels", "add-member", "ch1", "u2", "u3"], deps);
    expect(JSON.parse(calls[1].body!)).toEqual({ userIds: ["u2", "u3"] });
    expect(calls[1].url).toContain("/channels/ch1/members");

    await runCli(["channels", "remove-teammate", "ch1", "tm2"], deps);
    expect(calls[2].method).toBe("DELETE");
    expect(calls[2].url).toContain("/channels/ch1/teammates/tm2");
  });

  it("unbinds a Project with --project none, and closing needs --yes", async () => {
    const { deps, calls, err } = harness(({ method }) =>
      method === "DELETE" ? { status: 204 } : { json: { id: "ch1" } }
    );
    await runCli(["channels", "update", "ch1", "--project", "none"], deps);
    // `none` is an absence, and an empty string would be a name.
    expect(JSON.parse(calls[0].body!)).toEqual({ projectId: null });

    // Closing a channel takes its transcript with it, unlike retiring a
    // Teammate, which keeps one.
    expect(await runCli(["channels", "delete", "ch1"], deps)).toBe(EXIT.usage);
    expect(err.join(" ")).toContain("--yes");
    await runCli(["channels", "delete", "ch1", "--yes"], deps);
    expect(calls[1].method).toBe("DELETE");
  });

  it("has no verb for sending a message", async () => {
    const { deps, calls } = harness();
    // A message starts a chain of model turns, which runs in the console.
    expect(await runCli(["channels", "post", "ch1", "hello"], deps)).toBe(
      EXIT.usage
    );
    expect(calls).toEqual([]);
  });
});

describe("conversations commands", () => {
  it("list forwards filters; export --out writes the records to disk", async () => {
    const dir = tmp();
    const outPath = join(dir, "export.json");
    const { deps, calls } = harness(({ url }) =>
      url.includes("/export")
        ? { json: { data: [{ ConversationId: "c1" }] } }
        : { json: { data: [], nextCursor: null } }
    );
    await runCli(
      ["conversations", "list", "--assistant", "a1", "--limit", "5"],
      deps
    );
    const listUrl = new URL(calls[0].url);
    expect(listUrl.searchParams.get("assistantId")).toBe("a1");
    expect(listUrl.searchParams.get("limit")).toBe("5");

    const code = await runCli(
      ["conversations", "export", "c1", "c2", "--out", outPath],
      deps
    );
    expect(code).toBe(EXIT.ok);
    expect(JSON.parse(calls[1].body!)).toEqual({ conversationIds: ["c1", "c2"] });
    expect(JSON.parse(readFileSync(outPath, "utf8"))).toEqual([
      { ConversationId: "c1" },
    ]);
  });

  it("pins, sends feedback, and deletes with destructive confirmation", async () => {
    const { deps, calls } = harness(({ method }) =>
      method === "DELETE" ? { status: 204 } : { json: { id: "c1", pinned: true } }
    );
    expect(await runCli(["conversations", "pin", "c1"], deps)).toBe(EXIT.ok);
    expect(
      await runCli(["conversations", "feedback", "c1", "--text", "Follow up"], deps)
    ).toBe(EXIT.ok);
    expect(await runCli(["conversations", "delete", "c1"], deps)).toBe(EXIT.usage);
    expect(await runCli(["conversations", "delete", "c1", "--yes"], deps)).toBe(EXIT.ok);
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "PATCH /api/v1/conversations/c1",
      "POST /api/v1/conversations/c1/feedback",
      "DELETE /api/v1/conversations/c1",
    ]);
  });
});

describe("improvements commands", () => {
  it("update maps flags to the patch (empty → null, tags split)", async () => {
    const { deps, calls } = harness(() => ({ json: { id: "i1" } }));
    await runCli(
      [
        "improvements", "update", "i1",
        "--status", "in_progress",
        "--priority", "none",
        "--tags", "billing,urgent",
        "--assignee", "",
        "--due", "2026-09-01",
      ],
      deps
    );
    expect(calls[0].method).toBe("PATCH");
    // "none" is the cleared priority, a value the column holds. Sending null
    // for it hit the column's `not null` and came back as a 500 (#1043).
    expect(JSON.parse(calls[0].body!)).toEqual({
      status: "in_progress",
      priority: "none",
      tags: ["billing", "urgent"],
      assigneeId: null,
      dueDate: "2026-09-01",
    });
  });
});

describe("--file JSON input", () => {
  it("sends a --file holding a bare number instead of exiting with it", async () => {
    const dir = tmp();
    const skillPath = join(dir, "skill.json");
    writeFileSync(skillPath, "5");
    const { deps, calls } = harness(() => ({ json: { id: "s1" } }));
    expect(await runCli(["skills", "create", "--file", skillPath], deps)).toBe(EXIT.ok);
    expect(calls[0].body).toBe("5");
    expect(await runCli(["skills", "create"], deps)).toBe(EXIT.usage);
    expect(calls).toHaveLength(1);
  });
});

describe("memories commands", () => {
  it("lists a subject and requires --yes before wiping it", async () => {
    const { deps, calls } = harness(({ method }) =>
      method === "GET" ? { json: { data: [] } } : { status: 204 }
    );
    expect(await runCli(["memories", "list", "user@example.com"], deps)).toBe(EXIT.ok);
    expect(calls[0].url).toContain("/memories/subjects/user%40example.com");
    expect(await runCli(["memories", "wipe", "user@example.com"], deps)).toBe(EXIT.usage);
    expect(calls).toHaveLength(1);
    expect(await runCli(["memories", "wipe", "user@example.com", "--yes"], deps)).toBe(EXIT.ok);
    expect(calls[1].method).toBe("DELETE");
  });
});

describe("SSO identity commands", () => {
  it("sets and clears the verified SSO identity claim", async () => {
    const { deps, calls } = harness(({ body }) => ({
      json: JSON.parse(body ?? "{}"),
    }));
    await runCli(["sso", "identity", "email"], deps);
    await runCli(["sso", "identity", "none"], deps);
    expect(calls.map((call) => JSON.parse(call.body!))).toEqual([
      { identityClaim: "email" },
      { identityClaim: null },
    ]);
  });
});

describe("help desk commands", () => {
  it("creates a desk and adds a channel from JSON", async () => {
    const dir = tmp();
    const channelPath = join(dir, "email-channel.json");
    writeFileSync(
      channelPath,
      JSON.stringify({
        kind: "email",
        name: "Email admissions",
        config: { destinationEmail: "admissions@example.edu" },
      })
    );
    const { deps, calls } = harness(({ url }) =>
      url.endsWith("/channels")
        ? { json: { id: "channel-1", kind: "email", name: "Email admissions" } }
        : { json: { id: "desk-1", name: "Admissions" } }
    );

    expect(
      await runCli(
        ["help-desks", "create", "--name", "Admissions", "--description", "Applications"],
        deps
      )
    ).toBe(EXIT.ok);
    expect(JSON.parse(calls[0].body!)).toEqual({
      name: "Admissions",
      description: "Applications",
    });

    expect(
      await runCli(
        ["help-desks", "add-channel", "desk-1", "--file", channelPath],
        deps
      )
    ).toBe(EXIT.ok);
    expect(calls[1].url).toBe("http://self.host/api/v1/help-desks/desk-1/channels");
    expect(JSON.parse(calls[1].body!)).toMatchObject({ kind: "email" });

    const update = (...flags: string[]) => runCli(["help-desks", "update", "desk-1", ...flags], deps);
    expect(await update("--first-reply-minutes", "15", "--solve-minutes", "none", "--target-hours", "bh-1")).toBe(EXIT.ok);
    expect(JSON.parse(calls[2].body!)).toEqual({
      firstReplyTargetMinutes: 15,
      solveTargetMinutes: null,
      targetBusinessHoursId: "bh-1",
    });
    expect(await update("--solve-minutes", "soon")).toBe(EXIT.usage);
    expect(calls).toHaveLength(3);
  });
});

describe("skills, goals, and alerts commands", () => {
  it("creates a Skill, attaches it, creates a Goal, and resolves an Alert", async () => {
    const dir = tmp();
    const skillFile = join(dir, "skill.json");
    const goalFile = join(dir, "goal.json");
    writeFileSync(skillFile, JSON.stringify({ name: "Tone", prompt: "Be concise." }));
    writeFileSync(
      goalFile,
      JSON.stringify({
        question: "When is tuition due?",
        expectations: { mustCiteSources: true },
      })
    );
    const { deps, calls } = harness(({ url, method }) => {
      if (url.endsWith("/skills") && method === "POST") return { json: { id: "s1" } };
      if (url.endsWith("/skills") && method === "PATCH") return { json: { data: [{ id: "s1" }] } };
      if (url.endsWith("/goals")) return { json: { id: "g1" } };
      return { json: { id: "alert-1", status: "resolved" } };
    });

    expect(await runCli(["skills", "create", "--file", skillFile], deps)).toBe(EXIT.ok);
    expect(await runCli(["assistants", "set-skills", "a1", "--ids", "s1"], deps)).toBe(EXIT.ok);
    expect(await runCli(["goals", "create", "a1", "--file", goalFile], deps)).toBe(EXIT.ok);
    expect(await runCli(["alerts", "resolve", "alert-1"], deps)).toBe(EXIT.ok);

    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "POST /api/v1/skills",
      "PATCH /api/v1/assistants/a1/skills",
      "POST /api/v1/assistants/a1/goals",
      "POST /api/v1/alerts/alert-1/resolve",
    ]);
  });
});

describe("organization administration commands", () => {
  it("invites a member, changes a role, and mints an API key", async () => {
    const { deps, calls, out } = harness(({ url }) => {
      if (url.endsWith("/invites")) return { json: { id: "invite-1" } };
      if (url.endsWith("/api-keys")) {
        return {
          json: {
            apiKey: { id: "key-2", name: "CI", role: "editor" },
            secret: "ciele_sk_once",
          },
        };
      }
      return { json: { ok: true } };
    });

    expect(
      await runCli(
        ["invites", "create", "--email", "dev@example.edu", "--role", "viewer"],
        deps
      )
    ).toBe(EXIT.ok);
    expect(
      await runCli(["members", "set-role", "user-2", "--role", "editor"], deps)
    ).toBe(EXIT.ok);
    expect(
      await runCli(["api-keys", "create", "--name", "CI", "--role", "editor"], deps)
    ).toBe(EXIT.ok);
    expect(out[2]).toContain("ciele_sk_once");
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "POST /api/v1/invites",
      "PATCH /api/v1/members/user-2",
      "POST /api/v1/api-keys",
    ]);
  });
});

describe("roles commands (#1164)", () => {
  it("lists Roles, creates one from Capabilities, gives it to a member, and moves the defaults", async () => {
    const { deps, calls, out } = harness(({ url }) => {
      if (url.endsWith("/roles") && !url.includes("defaults")) {
        return {
          json: {
            data: [{ id: "role-1", name: "Editor", key: "editor", capabilities: ["flows:edit"], builtIn: true, edited: false, locked: false, memberCount: 2, memberDefault: true, assistantDefault: false }],
            id: "role-2",
            name: "Reviewer",
            capabilities: ["knowledge:view", "knowledge:edit"],
          },
        };
      }
      if (url.includes("/members/")) return { json: { userId: "user-2", role: "viewer", roleName: "Reviewer" } };
      return { json: { data: [] } };
    });
    expect(await runCli(["roles", "list"], deps)).toBe(EXIT.ok);
    expect(out[0]).toContain("Editor");
    expect(
      await runCli(["roles", "create", "--name", "Reviewer", "--capabilities", "knowledge:edit", "--available", "organization,assistant"], deps)
    ).toBe(EXIT.ok);
    expect(await runCli(["members", "set-role", "user-2", "--role-id", "role-2"], deps)).toBe(EXIT.ok);
    expect(out.at(-1)).toContain("Reviewer");
    expect(await runCli(["roles", "set-defaults", "--member", "role-2"], deps)).toBe(EXIT.ok);
    expect(await runCli(["roles", "delete", "role-2"], deps)).toBe(EXIT.usage);
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "GET /api/v1/roles",
      "POST /api/v1/roles",
      "PATCH /api/v1/members/user-2",
      "PUT /api/v1/roles/defaults",
    ]);
    expect(JSON.parse(String(calls[1]!.body))).toMatchObject({ capabilities: ["knowledge:edit"], organizationLevel: true, assistantLevel: true });
    expect(JSON.parse(String(calls[2]!.body))).toEqual({ roleId: "role-2" });
  });
});

describe("integration and provider commands", () => {
  it("configures an Assistant API, SSO, and an OpenAI-compatible provider", async () => {
    const dir = tmp();
    const apiFile = join(dir, "api.json");
    const ssoFile = join(dir, "sso.json");
    const providerFile = join(dir, "provider.json");
    writeFileSync(apiFile, JSON.stringify({
      name: "Student API",
      baseUrl: "https://api.example.edu",
      authType: "none",
      endpoints: [{ id: "courses", name: "Courses", purpose: "List", method: "GET", path: "/courses" }],
    }));
    writeFileSync(ssoFile, JSON.stringify({
      provider: "entra",
      clientId: "client",
      tenantId: "tenant",
      clientSecret: "secret",
    }));
    writeFileSync(providerFile, JSON.stringify({
      displayName: "Local",
      baseUrl: "http://127.0.0.1:11434/v1",
      chatModel: "llama3",
    }));
    const { deps, calls } = harness(() => ({ json: { ok: true } }));

    expect(await runCli(["api-integrations", "set", "a1", "--file", apiFile], deps)).toBe(EXIT.ok);
    expect(await runCli(["sso", "connect", "--file", ssoFile], deps)).toBe(EXIT.ok);
    expect(await runCli(["providers", "create-compatible", "--file", providerFile], deps)).toBe(EXIT.ok);
    expect(calls.map((call) => `${call.method} ${new URL(call.url).pathname}`)).toEqual([
      "PUT /api/v1/assistants/a1/api-integration",
      "PUT /api/v1/sso/connection",
      "POST /api/v1/providers/openai-compatible",
    ]);
  });
});

describe("emitJson", () => {
  it("prints a fetched record as pretty JSON, so a get verb does not recurse", async () => {
    const { deps, out } = harness(() => ({ json: { id: "h1", name: "Registrar" } }));
    expect(await runCli(["help-desks", "get", "h1"], deps)).toBe(EXIT.ok);
    expect(out.join("")).toContain('"name": "Registrar"');
  });
});


it("requires confirmation before changing the business hours timezone", async () => {
  const { deps, calls } = harness(() => ({ json: { timezone: "Europe/Rome" } }));
  expect(await runCli(["business-hours", "timezone", "Europe/Rome"], deps)).toBe(EXIT.usage);
  expect(calls).toHaveLength(0);
  expect(await runCli(["business-hours", "timezone", "Europe/Rome", "--yes"], deps)).toBe(EXIT.ok);
  expect(calls[0]).toMatchObject({ method: "PATCH", body: JSON.stringify({ timezone: "Europe/Rome" }) });
  expect(calls[0].url).toMatch(/business-hours\/timezone$/);
});

describe("portable bundles and scheduled exports", () => {
  it("prints a bundle to stdout and posts it as a new Assistant", async () => {
    const bundle = { bundleVersion: 1, assistant: { title: "Portable" }, flows: [], skills: [], collections: [], apiIntegration: null };
    const file = join(tmp(), "assistant.json"); writeFileSync(file, JSON.stringify(bundle));
    const { deps, calls, out } = harness(request => ({ json: request.method === "GET" ? bundle : { assistantId: "new-assistant", report: [] } }));
    expect(await runCli(["assistants", "export", "a1"], deps)).toBe(EXIT.ok);
    expect(JSON.parse(out[0])).toEqual(bundle);
    expect(await runCli(["assistants", "import", file], deps)).toBe(EXIT.ok);
    expect(calls[0].url).toMatch(/\/assistants\/a1\/export$/);
    expect(JSON.parse(calls[1].body ?? "{}")).toEqual({ bundle });
  });
  it("requires confirmation for schedule writes and pauses without replacing filters", async () => {
    const { deps, calls } = harness(() => ({ json: { id: "schedule1" } }));
    expect(await runCli(["exports", "pause", "schedule1"], deps)).toBe(EXIT.usage);
    expect(calls).toHaveLength(0);
    expect(await runCli(["exports", "pause", "schedule1", "--yes"], deps)).toBe(EXIT.ok);
    expect(calls[0].url).toMatch(/\/exports\/schedules\/schedule1$/);
    expect(JSON.parse(calls[0].body ?? "{}")).toEqual({ enabled: false });
  });
});

describe("audit-log", () => {
  it("lists entries with the filters as query parameters and System for no member", async () => {
    const { deps, calls, out } = harness(() => ({
      json: {
        data: [
          {
            createdAt: "2026-11-04T12:10:00.000Z",
            operation: "members.updateRole",
            outcome: "ok",
            surface: "api",
            memberId: null,
            memberName: null,
            memberEmail: null,
            apiKeyId: null,
            teammateId: null,
            targetLabel: "viewer@example.com",
            targetDetail: "Editor role",
          },
        ],
      },
    }));
    expect(
      await runCli(
        ["audit-log", "list", "--action", "members.updateRole,apiKeys.create", "--actor", "system", "--from", "2026-11-01", "--oldest-first", "--limit", "20"],
        deps
      )
    ).toBe(EXIT.ok);
    const url = new URL(calls[0].url);
    expect(url.pathname).toBe("/api/v1/audit-log");
    expect(url.searchParams.get("action")).toBe("members.updateRole,apiKeys.create");
    expect(url.searchParams.get("actor")).toBe("system");
    expect(url.searchParams.get("from")).toBe("2026-11-01");
    expect(url.searchParams.get("order")).toBe("oldest");
    expect(url.searchParams.get("limit")).toBe("20");
    expect(out.join("\n")).toContain("System");
    expect(out.join("\n")).toContain("viewer@example.com (Editor role)");
  });

  it("prints usage for an unknown verb and sends nothing", async () => {
    const { deps, calls } = harness();
    expect(await runCli(["audit-log", "delete"], deps)).toBe(EXIT.usage);
    expect(calls).toHaveLength(0);
  });
});

describe("members assistants", () => {
  it("sends the scope and each assistant:role pair as the rows to keep", async () => {
    const { deps, calls } = harness(() => ({ json: { userId: "u1", scope: "selected", access: [{ assistantId: "a1", role: "editor" }] } }));
    expect(
      await runCli(["members", "set-assistants", "u1", "--scope", "selected", "--assistants", "a1:editor,a2:viewer"], deps)
    ).toBe(EXIT.ok);
    expect(calls[0].method).toBe("PUT");
    expect(calls[0].url).toContain("/members/u1/assistants");
    expect(JSON.parse(calls[0].body!)).toEqual({
      scope: "selected",
      access: [
        { assistantId: "a1", role: "editor" },
        { assistantId: "a2", role: "viewer" },
      ],
    });
  });

  it("refuses a pair without a known role and sends nothing", async () => {
    const { deps, calls } = harness();
    expect(await runCli(["members", "set-assistants", "u1", "--scope", "selected", "--assistants", "a1:owner"], deps)).toBe(EXIT.usage);
    expect(await runCli(["members", "set-assistants", "u1", "--scope", "some"], deps)).toBe(EXIT.usage);
    expect(calls).toHaveLength(0);
  });
});
