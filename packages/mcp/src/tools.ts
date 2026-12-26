import { z, type ZodRawShape } from "zod";
import type { CieleClient } from "@ciele/client";

/**
 * The ciele MCP tool set (#629): coarse domain tools with an `action`
 * discriminator, 17 tools, not one per endpoint, so an agent picks reliably.
 * Every v1-perimeter operation is reachable through one of these.
 *
 * Handlers return plain JSON-able data; the server layer (server.ts) wraps
 * it as MCP content, applies the read-only guard, and turns thrown
 * `ToolInputError`s / `CieleApiError`s into error results.
 */

/** A caller-attributable input problem (missing field for the action). */
export class ToolInputError extends Error {}

export interface CieleTool {
  name: string;
  description: string;
  schema: ZodRawShape;
  /** Whether this call would write, the read-only mode gate. */
  mutates(args: Record<string, unknown>): boolean;
  run(args: Record<string, unknown>): Promise<unknown>;
}

function need(args: Record<string, unknown>, key: string): string {
  const value = args[key];
  if (typeof value !== "string" || value.length === 0) {
    throw new ToolInputError(`"${key}" is required for this action`);
  }
  return value;
}

function needObject(args: Record<string, unknown>, key: string): Record<string, unknown> {
  const value = args[key];
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new ToolInputError(`"${key}" is required for this action`);
  }
  return value as Record<string, unknown>;
}

/**
 * A non-empty list of ids, for the channel roster actions (#778). An empty list
 * would be a call that changes nothing, so the server is told nothing and the
 * agent is told what to send instead.
 */
function needList(args: Record<string, unknown>, key: string): string[] {
  const value = args[key];
  if (!Array.isArray(value) || value.length === 0) {
    throw new ToolInputError(`"${key}" must be a non-empty array of ids`);
  }
  return value.map(String);
}

/**
 * The Assistants an added knowledge item links to (PRD #726). A Collection has
 * no owner, so these links are the only reach and the server refuses an empty
 * set; refusing here instead spends no round trip and tells the agent what to
 * send. `set_links` deliberately does not use this: there an empty array means
 * "remove every link".
 */
function needLinkTargets(args: Record<string, unknown>): string[] {
  const value = args.assistantIds;
  const ids = Array.isArray(value) ? value.map(String).filter(Boolean) : [];
  if (ids.length === 0) {
    throw new ToolInputError(
      '"assistantIds" is required for this action: name at least one Assistant to link this knowledge to'
    );
  }
  return ids;
}

const READ_ACTIONS = new Set([
  // Knowledge search returns passages and stores nothing: no Conversation.
  "search",
  "list",
  "get",
  "review_list",
  "review_get",
  "status",
  "list_collections",
  "list_sources",
  "list_org_sources",
  "get_access",
  "get_source",
  "list_documents", "get_faq", "faq_history", "check_faq_duplicates", "source_usage",
  "export",
  "export_faqs",
  "subjects",
  "settings",
  // Teammates (#768): reading one Member's own thread mutates nothing.
  "conversations",
  "conversation",
  "grants",
  "runtime",
  "routines",
  "memory",
  // The Flow catalogue: a read, and the one action that needs no ids at all.
  "catalog",
  // `draft` and `validate` answer with what would be stored and store nothing.
  "draft",
  "validate",
  "runs",
  "agent_thread",
  "agent_conversation",
  // Channel oversight (#778): two reads, kept separate from `list`/`get` so an
  // oversight surface can never be the default one. Both operations declare no
  // mutated entities, so read-only has nothing to refuse.
  "oversight",
  "oversight_read",
  // The work domain (#1069): a task's thread, the Labels and a Project's
  // milestones are reads.
  "list_comments",
  "labels",
  "list_milestones",
]);

const byAction = (args: Record<string, unknown>) =>
  !READ_ACTIONS.has(String(args.action));

const teammateRuntimeInput = z.object({
  harness: z.discriminatedUnion("kind", [z.object({ kind: z.literal("ciele") }).strict(), z.object({ kind: z.literal("ag_ui"), connectionId: z.string() }).strict()]),
  internet: z.boolean(),
  computer: z.object({ browser: z.boolean(), files: z.boolean(), terminal: z.boolean() }).strict(),
}).strict();

/** A write-guard for a tool with its own read set: mutates unless the action is listed. */
const mutatesUnless =
  (...reads: string[]) =>
  (args: Record<string, unknown>) =>
    !reads.includes(String(args.action));

const paging = { limit: z.number().optional(), cursor: z.string().optional() };

const optStr = (args: Record<string, unknown>, key: string) => args[key] as string | undefined;
const optNum = (args: Record<string, unknown>, key: string) => args[key] as number | undefined;

const unknownAction = (args: Record<string, unknown>) =>
  new ToolInputError(`Unknown action "${args.action}"`);

export function buildTools(client: CieleClient): CieleTool[] {
  return [
    {
      name: "ciele_identity",
      description:
        "Who and where you are: the deployment's API version and shipped domains, plus the Organization and Role this API key acts with. Call this first to learn what you may do.",
      schema: {},
      mutates: () => false,
      run: async () => ({
        meta: await client.meta(),
        whoami: await client.whoami(),
      }),
    },
    {
      name: "manage_assistants",
      description:
        "Ask an Assistant a question with `ask` (id + question): it answers as its published widget would, Flows and knowledge search included, and returns the answer with the Sources it cited; pass the returned conversationId to ask a follow-up. It creates a Conversation, so read-only mode refuses it; to read the knowledge without an answer use manage_knowledge `search`. Also list, read, create, update, duplicate or delete the Organization's Assistants. `list` supports limit/cursor; `update` takes a `patch` object; `delete` needs an admin-tier key: the Assistant stays in Trash for 30 days, where a person can restore it in the console, but its Conversations are deleted at once.",
      schema: {
        action: z.enum(["export", "import", "get_access", "set_access", "clear_access", "ask", "list", "get", "create", "update", "delete", "duplicate"]),
        bundle: z.record(z.string(), z.unknown()).optional().describe("Portable Assistant bundle (import)"),
        userId: z.string().optional().describe("Member id (access overrides)"),
        role: z.enum(["denied","viewer","editor","admin"]).optional().describe("Assistant access override"),
        id: z.string().optional().describe("Assistant id (ask/get/update/delete/duplicate)"),
        question: z.string().optional().describe("What to ask the Assistant (ask)"),
        conversationId: z
          .string()
          .optional()
          .describe("A previous answer's conversationId, to continue that thread (ask)"),
        title: z.string().optional().describe("Title (create)"),
        nickname: z.string().optional(),
        description: z.string().optional(),
        patch: z.record(z.string(), z.unknown()).optional().describe("Fields to change (update)"),
        ...paging,
      },
      mutates: byAction,
      run: async (args) => {
        switch (args.action) {
          case "export": return client.assistants.exportBundle(need(args, "id"));
          case "import": return client.assistants.importBundle(needObject(args, "bundle"));
          case "get_access": return client.assistants.access(need(args,"id"));
          case "set_access": {
            const role = args.role;
            if (role !== "denied" && role !== "viewer" && role !== "editor" && role !== "admin") throw new ToolInputError("An access role is required");
            await client.assistants.setAccess(need(args,"id"),need(args,"userId"),role); return { updated:true };
          }
          case "clear_access": await client.assistants.clearAccess(need(args,"id"),need(args,"userId")); return { cleared:true };
          case "list":
            return client.assistants.list({
              limit: optNum(args, "limit"),
              cursor: optStr(args, "cursor"),
            });
          case "get":
            return client.assistants.get(need(args, "id"));
          case "create":
            return client.assistants.create({
              title: need(args, "title"),
              nickname: optStr(args, "nickname"),
              description: optStr(args, "description"),
            });
          case "update":
            if (!args.patch) throw new ToolInputError('"patch" is required for update');
            return client.assistants.update(need(args, "id"), args.patch);
          case "delete":
            await client.assistants.delete(need(args, "id"));
            return { deleted: args.id };
          case "duplicate":
            return client.assistants.duplicate(need(args, "id"));
          case "ask":
            return client.assistants.ask(need(args, "id"), {
              question: need(args, "question"),
              conversationId: (optStr(args, "conversationId")) || undefined,
            });
          default:
            throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_flows",
      description:
        "The Assistant's routing: list an Assistant's Flows, read one (full trigger/conditions/actions config), create, update (incl. enabled true/false), reorder, or delete. The Default behavior flow is locked and cannot be deleted. `flow` carries the FlowInput/FlowPatch body for create/update: call `catalog` FIRST to learn which triggers, actions and condition kinds exist and which pair with which, the server refuses anything outside that list rather than storing it, then `draft` (a patch) or `validate` (a whole Flow) to see what would be stored without storing it, including the human-review action the runtime inserts ahead of a Connector write. `runs` reads a Flow's recent runs: what started each one, how it ended and which step failed.",
      schema: {
        action: z.enum([
          "catalog",
          "list",
          "get",
          "create",
          "draft",
          "validate",
          "runs",
          "agent_thread",
          "agent_conversation",
          "update",
          "delete",
          "reorder",
        ]),
        assistantId: z.string().optional().describe("Required for list/create/reorder"),
        id: z.string().optional().describe("Flow id (get/update/delete)"),
        flow: z.record(z.string(), z.unknown()).optional().describe("FlowInput (create) / FlowPatch (update)"),
        orderedIds: z.array(z.string()).optional().describe("Full order for reorder; Default stays last"),
        summary: z.string().optional().describe("One sentence on what the patch changes (draft)"),
        rationale: z.string().optional().describe("Why this belongs in its own Flow (validate)"),
        currentTrigger: z.string().optional().describe("The open Flow's trigger, when a draft patches only the actions"),
        conversationId: z.string().optional().describe("agent_conversation"),
        limit: z.number().optional().describe("How many runs to return (runs)"),
        offset: z.number().optional().describe("How many of the newest runs to skip (runs)"),
        state: z.enum(["succeeded", "failed", "waiting", "stopped"]).optional().describe("Only runs with this result (runs)"),
      },
      mutates: byAction,
      run: async (args) => {
        switch (args.action) {
          // Served by the deployment, not restated here: the same arrays its
          // zod schemas are built from, so the catalogue cannot describe a Flow
          // the API would then refuse, and an older `ciele-mcp` against a newer
          // server still answers with the server's catalogue.
          case "catalog":
            return client.flows.catalog();
          // Three reads and two checks. `draft` and `validate` store nothing:
          // they answer with what *would* be stored, which is the only way to
          // see the human-review action the runtime inserts ahead of a
          // Connector write before committing to it.
          case "draft":
            if (!args.flow) throw new ToolInputError('"flow" carries the patch for draft');
            return client.flows.draft({
              summary: need(args, "summary"),
              currentTrigger: optStr(args, "currentTrigger"),
              patch: args.flow as never,
            });
          case "validate":
            if (!args.flow) throw new ToolInputError('"flow" is required for validate');
            return client.flows.validate(need(args, "assistantId"), {
              rationale: need(args, "rationale"),
              flow: args.flow as never,
            });
          case "runs":
            return client.flows.runs(need(args, "id"), optNum(args, "limit"), {
              offset: optNum(args, "offset"),
              state: args.state as never,
            });
          case "agent_thread":
            return client.flows.agentThread(
              need(args, "assistantId"),
              optStr(args, "id")
            );
          case "agent_conversation":
            return client.flows.agentConversation(
              need(args, "assistantId"),
              need(args, "conversationId")
            );
          case "list":
            return client.flows.list(need(args, "assistantId"));
          case "get":
            return client.flows.get(need(args, "id"));
          case "create":
            if (!args.flow) throw new ToolInputError('"flow" is required for create');
            return client.flows.create(
              need(args, "assistantId"),
              args.flow as never
            );
          case "update":
            if (!args.flow) throw new ToolInputError('"flow" is required for update');
            return client.flows.update(need(args, "id"), args.flow as never);
          case "delete":
            await client.flows.delete(need(args, "id"));
            return { deleted: args.id };
          case "reorder":
            if (!Array.isArray(args.orderedIds)) {
              throw new ToolInputError('"orderedIds" is required for reorder');
            }
            return client.flows.reorder(
              need(args, "assistantId"),
              args.orderedIds as string[]
            );
          default:
            throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_knowledge",
      description:
        "The Organization's knowledge. To answer a question from it, use search: it returns the passages that match the query, each with its Document, Source and URL to cite, and generates no answer (pass assistantId to search only what that Assistant answers from, omit it to search the whole Library). The rest manages it: list org-wide items (list_org_sources, filter by kinds/status/assistant), list an Assistant's Collections, list/read a Collection's Sources (poll get_source until status leaves 'processing'), add sources to a named Collection (add_text/add_url/add_file) or straight to the org Knowledge Library with no Collection id (add_org_text/add_org_url/add_org_file, which is what a newly created Assistant needs, since it has no Collection to name yet), replace a source's linked assistants (set_links), flip per-assistant direct access on a file (set_direct_access), delete a source (it stays in Trash for 30 days, except one an application sync wrote), re-crawl a website source, add one FAQ (add_faq collection-scoped, add_org_faq org-level), bulk-import FAQs from CSV text, or export every FAQ as CSV (export_faqs). Every action that adds knowledge takes assistantIds: a Collection has no owner, so those links are the only thing that puts the knowledge in an Assistant's reach, and an empty set is refused.",
      schema: {
        action: z.enum([
          "search",
          "list_collections",
          "list_sources",
          "list_org_sources",
          "get_source",
          "list_documents", "review_document", "remove_review", "get_faq", "update_faq", "faq_history", "restore_faq", "check_faq_duplicates", "source_usage",
          "add_text",
          "add_url",
          "add_file",
          "add_org_text",
          "add_org_url",
          "add_org_file",
          "set_links",
          "set_direct_access",
          "delete_source",
          "recrawl",
          "add_faq",
          "add_org_faq",
          "import_faqs",
          "import_org_faqs",
          "export_faqs",
        ]),
        assistantId: z
          .string()
          .optional()
          .describe("Required for list_collections; narrows search to that Assistant's Sources"),
        collectionId: z
          .string()
          .optional()
          .describe(
            "Required for list_sources/add_text/add_url/add_file/add_faq/import_faqs; the add_org_* actions take none"
          ),
        documentId: z.string().optional(),
        versionId: z.string().optional(),
        sourceId: z.string().optional().describe("Required for get_source/delete_source/recrawl"),
        name: z
          .string()
          .optional()
          .describe("Source name (add_text/add_org_text) / file name (add_file/add_org_file)"),
        text: z.string().optional().describe("Raw text (add_text/add_org_text)"),
        url: z.string().optional().describe("Page URL (add_url/add_org_url)"),
        fileBase64: z
          .string()
          .optional()
          .describe("File bytes, base64 (add_file/add_org_file)"),
        question: z.string().optional(),
        answer: z.string().optional(),
        csvText: z.string().optional().describe("CSV content (import_faqs/import_org_faqs)"),
        assistantIds: z
          .array(z.string())
          .optional()
          .describe(
            "Linked assistants. Required by every add (add_text/add_url/add_file/add_org_text/add_org_url/add_org_file/add_faq/import_faqs/add_org_faq/import_org_faqs); for set_links it is the replacement set, where an empty array removes every link"
          ),
        directAccess: z.boolean().optional().describe("set_direct_access"),
        kinds: z.array(z.string()).optional().describe("Kind filter (list_org_sources)"),
        status: z.string().optional().describe("Status filter (list_org_sources)"),
        q: z.string().optional().describe("Name search (list_org_sources)"),
        query: z
          .string()
          .optional()
          .describe("The question to search the knowledge for (search)"),
      },
      mutates: byAction,
      run: async (args) => {
        switch (args.action) {
          case "search":
            return client.knowledge.search({
              query: need(args, "query"),
              assistantId: (optStr(args, "assistantId")) || undefined,
            });
          case "list_collections":
            return client.knowledge.collections(need(args, "assistantId"));
          case "list_sources":
            return client.knowledge.sources(need(args, "collectionId"));
          case "list_documents": return client.knowledge.sourceDocuments(need(args, "sourceId"));
          case "review_document": return client.knowledge.reviewDocument(need(args, "sourceId"), need(args, "documentId"));
          case "remove_review": await client.knowledge.removeDocumentReview(need(args, "sourceId"), need(args, "documentId")); return { removed: true };
          case "get_faq": return client.knowledge.getFaq(need(args, "sourceId"));
          case "update_faq": return client.knowledge.updateFaq(need(args, "sourceId"), { question: need(args, "question"), answer: need(args, "answer") });
          case "faq_history": return client.knowledge.faqHistory(need(args, "sourceId"));
          case "restore_faq": return client.knowledge.restoreFaq(need(args, "sourceId"), need(args, "versionId"));
          case "check_faq_duplicates": return client.knowledge.checkFaqDuplicates({ question: need(args, "question"), collectionId: optStr(args, "collectionId") || undefined });
          case "source_usage": return client.knowledge.sourceUsage(need(args, "sourceId"));
          case "get_source":
            return client.knowledge.getSource(need(args, "sourceId"));
          case "add_text":
            return client.knowledge.addTextSource(need(args, "collectionId"), {
              name: optStr(args, "name"),
              text: need(args, "text"),
              assistantIds: needLinkTargets(args),
            });
          case "add_url":
            return client.knowledge.addUrlSource(
              need(args, "collectionId"),
              need(args, "url"),
              needLinkTargets(args)
            );
          case "add_file": {
            const bytes = Buffer.from(need(args, "fileBase64"), "base64");
            return client.knowledge.addFileSource(
              need(args, "collectionId"),
              new File([bytes], (args.name as string) || "upload.bin"),
              needLinkTargets(args)
            );
          }
          case "add_org_text":
            return client.knowledge.addOrgTextSource({
              name: optStr(args, "name"),
              text: need(args, "text"),
              assistantIds: needLinkTargets(args),
            });
          case "add_org_url":
            return client.knowledge.addOrgUrlSource(
              need(args, "url"),
              needLinkTargets(args)
            );
          case "add_org_file": {
            const bytes = Buffer.from(need(args, "fileBase64"), "base64");
            return client.knowledge.addOrgFileSource(
              new File([bytes], (args.name as string) || "upload.bin"),
              needLinkTargets(args)
            );
          }
          case "delete_source":
            await client.knowledge.deleteSource(need(args, "sourceId"));
            return { deleted: args.sourceId };
          case "recrawl":
            return client.knowledge.recrawlSource(need(args, "sourceId"));
          case "add_faq":
            return client.knowledge.addFaq(need(args, "collectionId"), {
              question: need(args, "question"),
              answer: need(args, "answer"),
              assistantIds: needLinkTargets(args),
            });
          case "import_faqs":
            return client.knowledge.importFaqs(
              need(args, "collectionId"),
              new File([need(args, "csvText")], "faqs.csv", { type: "text/csv" }),
              needLinkTargets(args)
            );
          case "list_org_sources":
            return client.knowledge.orgSources({
              kinds: args.kinds as string[] | undefined,
              status: optStr(args, "status"),
              assistantId: optStr(args, "assistantId"),
              q: optStr(args, "q"),
            });
          case "set_links":
            return client.knowledge.setSourceLinks(
              need(args, "sourceId"),
              (args.assistantIds as string[] | undefined) ?? []
            );
          case "set_direct_access":
            return client.knowledge.setDirectAccess(
              need(args, "sourceId"),
              need(args, "assistantId"),
              args.directAccess === true
            );
          case "add_org_faq":
            return client.knowledge.addOrgFaq({
              question: need(args, "question"),
              answer: need(args, "answer"),
              assistantIds: needLinkTargets(args),
            });
          case "import_org_faqs":
            return client.knowledge.importOrgFaqs(
              new File([need(args, "csvText")], "faqs.csv", { type: "text/csv" }),
              needLinkTargets(args)
            );
          case "export_faqs":
            return { csv: await client.knowledge.exportOrgFaqs() };
          default:
            throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_memories",
      description:
        "Inspect long-term-memory settings and subjects, or perform erasure. Read actions: settings/subjects/list. Write actions: enable/disable/delete/wipe. Subject and memory access stays Organization-scoped on the server.",
      schema: {
        action: z.enum(["settings", "enable", "disable", "subjects", "list", "delete", "wipe"]),
        subjectId: z.string().optional(),
        memoryId: z.string().optional(),
        ...paging,
      },
      mutates: mutatesUnless("settings", "subjects", "list"),
      run: async (args) => {
        switch (args.action) {
          case "settings":
            return client.memories.settings();
          case "enable":
            return client.memories.setEnabled(true);
          case "disable":
            return client.memories.setEnabled(false);
          case "subjects":
            return client.memories.subjects({ limit: optNum(args, "limit"), cursor: optStr(args, "cursor") });
          case "list":
            return client.memories.list(need(args, "subjectId"));
          case "delete":
            await client.memories.delete(need(args, "memoryId"));
            return { deleted: args.memoryId };
          case "wipe":
            await client.memories.wipe(need(args, "subjectId"));
            return { wiped: args.subjectId };
          default:
            throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_sso",
      description:
        "Inspect or configure the Organization's verified SSO identity claim, the value an API Integration request can pin with {{identity.claim}}. `status` is read-only; `set_identity` sets a claim name or clears it with null. Configuration requires an admin-tier key and resets SSO validation.",
      schema: {
        action: z.enum(["status", "set_identity", "validate", "connection", "connect", "disconnect"]),
        identityClaim: z.string().nullable().optional(),
        input: z.record(z.string(), z.unknown()).optional().describe("Full SSO connection input for connect"),
      },
      mutates: mutatesUnless("status", "connection"),
      run: async (args) => {
        switch (args.action) {
          case "status":
            return client.sso.identity();
          case "set_identity":
            if (!("identityClaim" in args)) {
              throw new ToolInputError('"identityClaim" is required for set_identity');
            }
            return client.sso.setIdentityClaim(args.identityClaim as string | null);
          case "validate":
            return client.sso.validate();
          case "connection":
            return client.sso.connection();
          case "connect":
            return client.sso.connect(needObject(args, "input") as never);
          case "disconnect":
            await client.sso.disconnect();
            return { disconnected: true };
          default:
            throw unknownAction(args);
        }
      },
    },
    {
      name: "publish_assistant",
      description:
        "Publication lifecycle (admin-tier key for writes): `status` (is it live, which version), `publish` (freeze the current config into a new immutable snapshot and serve it), `unpublish` (take the widget offline), `republish` (roll back to an earlier publicationId).",
      schema: {
        action: z.enum(["status", "publish", "unpublish", "republish"]),
        assistantId: z.string(),
        publicationId: z.string().optional().describe("Required for republish"),
      },
      mutates: byAction,
      run: async (args) => {
        const assistantId = need(args, "assistantId");
        switch (args.action) {
          case "status":
            return client.publish.status(assistantId);
          case "publish":
            return client.publish.publish(assistantId);
          case "unpublish":
            await client.publish.unpublish(assistantId);
            return { unpublished: assistantId };
          case "republish":
            return client.publish.republish(assistantId, need(args, "publicationId"));
          default:
            throw unknownAction(args);
        }
      },
    },
    {
      name: "read_inbox",
      description:
        "Review and curate end-user Conversations: list/get/export transcripts, pin/unpin, send conversation feedback, set message feedback, or permanently delete a conversation. Also the Human review gate's requests: list them, read one, or decide one (approve/reject; an assignee or an Owner/Admin key).",
      schema: {
        action: z.enum(["list", "get", "export", "pin", "unpin", "feedback", "message_feedback", "delete", "review_list", "review_get", "review_decide"]),
        reviewId: z.string().optional().describe("Required for review_get and review_decide"),
        status: z.string().optional().describe("review_list: pending | approved | rejected | expired"),
        decision: z.enum(["approved", "rejected"]).optional().describe("Required for review_decide"),
        inputs: z.record(z.string(), z.string()).optional().describe("review_decide: the reviewer inputs by field id"),
        conversationId: z.string().optional().describe("Required for get"),
        conversationIds: z.array(z.string()).optional().describe("Required for export"),
        messageId: z.string().optional(),
        text: z.string().optional(),
        feedback: z.union([z.literal(-1), z.literal(0), z.literal(1)]).optional(),
        assistantId: z.string().optional(),
        ...paging,
      },
      mutates: byAction,
      run: async (args) => {
        switch (args.action) {
          case "list":
            return client.conversations.list({
              assistantId: optStr(args, "assistantId"),
              limit: optNum(args, "limit"),
              cursor: optStr(args, "cursor"),
            });
          case "get":
            return client.conversations.get(need(args, "conversationId"));
          case "export":
            if (!Array.isArray(args.conversationIds)) {
              throw new ToolInputError('"conversationIds" is required for export');
            }
            return client.conversations.export(args.conversationIds as string[]);
          case "pin":
          case "unpin":
            return client.conversations.setPinned(
              need(args, "conversationId"),
              args.action === "pin"
            );
          case "feedback":
            return client.conversations.feedback(
              need(args, "conversationId"),
              need(args, "text")
            );
          case "message_feedback":
            if (![1, 0, -1].includes(args.feedback as number)) {
              throw new ToolInputError('"feedback" must be -1, 0, or 1');
            }
            return client.messages.setFeedback(
              need(args, "messageId"),
              args.feedback as -1 | 0 | 1
            );
          case "delete":
            await client.conversations.delete(need(args, "conversationId"));
            return { deleted: args.conversationId };
          case "review_list":
            return client.reviews.list({
              status: optStr(args, "status"),
              conversationId: optStr(args, "conversationId"),
              assistantId: optStr(args, "assistantId"),
            });
          case "review_get":
            return client.reviews.get(need(args, "reviewId"));
          case "review_decide": {
            const decision = args.decision;
            if (decision !== "approved" && decision !== "rejected") {
              throw new ToolInputError('"decision" must be approved or rejected');
            }
            return client.reviews.decide(need(args, "reviewId"), {
              decision,
              inputs: (args.inputs ?? {}) as Record<string, string>,
            });
          }
          default:
            throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_improvements",
      description:
        "The answer-quality kanban: `list` items (filter by search, status, priority, assigneeId, assistantId or projectId; the answer carries per-status `counts` for the same filters), `get` one (with the flagged messages and any drafted fix), `update` status/priority/tags/assigneeId/projectId/dueDate/title/description via `patch`, e.g. move a card to in_progress or done. Stages: to_do is triage, in_progress fix, in_review validate, done resolved. Priority is high, medium, low or none; send \"none\" to clear it, never null.",
      schema: {
        action: z.enum(["list", "get", "update"]),
        id: z.string().optional().describe("Improvement id (get/update)"),
        patch: z.record(z.string(), z.unknown()).optional().describe("ImprovementPatch (update)"),
        ...paging,
        search: z.string().max(300).optional().describe("Matches title, IMP-n key or tag (list)"),
        status: z.enum(["to_do", "in_progress", "in_review", "done", "archived"]).optional().describe("One stage (list)"),
        priority: z.enum(["high", "medium", "low", "none"]).optional(),
        assigneeId: z.string().nullable().optional().describe("Member id; null lists unassigned work (list)"),
        assistantId: z.string().optional().describe("Only items with evidence from this Assistant (list)"),
        projectId: z.string().optional().describe("Only items in this Project (list)"),
      },
      mutates: byAction,
      run: async (args) => {
        switch (args.action) {
          case "list":
            return client.improvements.list({
              limit: optNum(args, "limit"),
              cursor: optStr(args, "cursor"),
              search: optStr(args, "search"),
              status: args.status as "to_do" | "in_progress" | "in_review" | "done" | "archived" | undefined,
              priority: args.priority as "high" | "medium" | "low" | "none" | undefined,
              assigneeId: args.assigneeId as string | null | undefined,
              assistantId: optStr(args, "assistantId"),
              projectId: optStr(args, "projectId"),
            });
          case "get":
            return client.improvements.get(need(args, "id"));
          case "update":
            if (!args.patch) throw new ToolInputError('"patch" is required for update');
            return client.improvements.update(need(args, "id"), args.patch as never);
          default:
            throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_teammates",
      description:
        "Manage the Organization's AI Teammates: the internal agents Members chat with in the console. Delete moves it to Trash for 30 days: a retired Teammate answers nothing more while its Conversations stay readable. The key acts as the Member who minted it, so `conversations` reads that Member's own thread. Use `provision` to stand one up in a single call (persona + grants + routines). A newly created Teammate can answer questions and nothing else: `set_grants` is what lets it act (improvements/knowledge/inbox; absence is refusal, there is no default) and needs an admin-tier key, and `add_routine` is what makes it run unattended (max 5 per Teammate).",
      schema: {
        action: z.enum([
          "list",
          "get",
          "create",
          "update",
          "delete",
          "conversations",
          "conversation",
          "grants",
          "set_grants",
          "routines",
          "add_routine",
          "update_routine",
          "delete_routine",
          "memory",
          "set_memory",
          "provision",
          "runtime",
          "set_runtime",
          "ag_ui",
        ]),
        id: z.string().optional().describe("Teammate id"),
        conversationId: z.string().optional(),
        routineId: z.string().optional().describe("Routine id (update_routine/delete_routine)"),
        config: z.record(z.string(), z.unknown()).optional().describe("Execution configuration (set_runtime): harness, internet, computer; requires an admin key"),
        input: z.record(z.string(), z.unknown()).optional(),
        patch: z.record(z.string(), z.unknown()).optional(),
        domains: z
          .array(z.string())
          .optional()
          .describe(
            "Granted domains for set_grants (the whole set, an empty array revokes everything); the domains to grant for provision"
          ),
        ceiling: z
          .string()
          .optional()
          .describe('Capability ceiling (set_grants, provision): "member" or "edit"'),
        approvalBypass: z.boolean().optional().describe("set_grants, provision"),
        instruction: z.string().optional().describe("What the Routine tells the Teammate to do"),
        cadence: z.string().optional().describe("daily | weekly | monthly"),
        hour: z.number().optional().describe("UTC hour 0-23 the Routine runs at (default 8)"),
        body: z.string().optional().describe("Whole memory document (set_memory); the previous body is kept in history"),
        note: z.string().optional().describe("Why the memory changed (set_memory)"),
      },
      mutates: byAction,
      run: async (args) => {
        const id = () => need(args, "id");
        switch (args.action) {
          case "list": return client.teammates.list();
          case "get": return client.teammates.get(id());
          case "create": return client.teammates.create(needObject(args, "input") as never);
          // The one composite action: create + grants + routines. Prefer it
          // over `create` when the caller described what the Teammate should
          // *do*, since `create` alone leaves it unable to do any of it.
          case "provision": {
            // The governance dials and a Routine are advertised at the top
            // level (they belong to `set_grants` / `add_routine`), so an agent
            // naturally puts them there for this action too. Forwarding only
            // `input` dropped them without a word and answered `partial: null`,
            // which is the inert Teammate this action exists to prevent.
            // `input` wins on conflict: it is the more specific place to say it.
            const routine =
              typeof args.instruction === "string"
                ? [
                    {
                      instruction: args.instruction,
                      cadence: args.cadence ?? "daily",
                      ...(args.hour === undefined ? {} : { hour: args.hour }),
                    },
                  ]
                : undefined;
            return client.teammates.provision({
              ...(args.domains === undefined ? {} : { grants: args.domains }),
              ...(args.ceiling === undefined ? {} : { ceiling: args.ceiling }),
              ...(args.approvalBypass === undefined
                ? {}
                : { approvalBypass: args.approvalBypass }),
              ...(routine === undefined ? {} : { routines: routine }),
              ...needObject(args, "input"),
            } as never);
          }
          case "update": return client.teammates.update(id(), needObject(args, "patch") as never);
          case "delete": await client.teammates.delete(id()); return { deleted: args.id };
          case "conversations": return client.teammates.conversations(id());
          case "conversation": return client.teammates.conversation(id(), need(args, "conversationId"));
          case "grants": return client.teammates.grants(id());
          case "runtime": return client.teammates.runtime(id());
          case "set_runtime": return client.teammates.setRuntime(id(), teammateRuntimeInput.parse(needObject(args, "config")));
          case "ag_ui": {
            const response = await client.teammates.agUi(id(), needObject(args, "input"));
            return { contentType: response.headers.get("content-type"), events: await response.text() };
          }
          case "set_grants":
            if (!Array.isArray(args.domains)) {
              throw new ToolInputError(
                '"domains" is required for set_grants: send the whole set, an empty array revokes everything'
              );
            }
            return client.teammates.setGrants(id(), {
              domains: (args.domains as unknown[]).map(String),
              ceiling: optStr(args, "ceiling"),
              approvalBypass: args.approvalBypass as boolean | undefined,
            });
          case "routines": return client.teammates.routines(id());
          case "add_routine":
            return client.teammates.addRoutine(id(), {
              instruction: need(args, "instruction"),
              cadence: need(args, "cadence"),
              hour: optNum(args, "hour"),
            });
          case "update_routine":
            if (!args.patch) throw new ToolInputError('"patch" is required for update_routine');
            return client.teammates.updateRoutine(need(args, "routineId"), args.patch);
          case "delete_routine":
            await client.teammates.deleteRoutine(need(args, "routineId"));
            return { deleted: args.routineId };
          case "memory": return client.teammates.memory(id());
          case "set_memory":
            return client.teammates.setMemory(id(), {
              body: need(args, "body"),
              note: optStr(args, "note"),
            });
          default: throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_projects",
      description:
        "Projects: the container of the work (its Tasks, milestones and files), the shared workspace an AI Teammate attaches to, and the owner of the Project memory layer. `set_milestones` replaces the whole list, so send back every milestone to keep with its id. `get` returns the Project with its memory document and that document's history; `set_document` replaces the body and keeps the previous one, so a revert is a restore. Delete cascades the Project's Tasks, files and decisions and detaches its Teammates: archive (`update` with `{\"archived\":true}`) is the move that keeps the record.",
      schema: {
        action: z.enum(["list", "get", "create", "update", "delete", "set_document", "list_milestones", "set_milestones"]),
        id: z.string().optional().describe("Project id"),
        name: z.string().optional().describe("Project name (create)"),
        description: z.string().optional(),
        patch: z.record(z.string(), z.unknown()).optional().describe("Fields to change (update)"),
        body: z.string().optional().describe("Whole document (set_document)"),
        note: z.string().optional().describe("Why it changed, shown in history"),
        milestones: z
          .array(z.object({ id: z.string().optional(), name: z.string(), date: z.string() }))
          .optional()
          .describe("The whole milestone list, dates YYYY-MM-DD (set_milestones)"),
      },
      mutates: byAction,
      run: async (args) => {
        const id = () => need(args, "id");
        switch (args.action) {
          case "list": return client.projects.list();
          case "get": return client.projects.get(id());
          case "create":
            return client.projects.create({
              name: need(args, "name"),
              description: optStr(args, "description"),
            });
          case "update":
            if (!args.patch) throw new ToolInputError('"patch" is required for update');
            return client.projects.update(id(), args.patch);
          case "delete":
            await client.projects.delete(id());
            return { deleted: args.id };
          case "set_document":
            return client.projects.setDocument(id(), {
              body: need(args, "body"),
              note: optStr(args, "note"),
            });
          case "list_milestones": return client.projects.milestones(id());
          case "set_milestones":
            if (!args.milestones) throw new ToolInputError('"milestones" is required for set_milestones');
            return client.projects.setMilestones(id(), args.milestones as { id?: string; name: string; date: string }[]);
          default: throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_tasks",
      description:
        "Tasks: the work inside Projects. `list` narrows by `projectId`, `assignee` (a userId), `status` (comma-separated: backlog, to_do, in_progress, in_review, done), `label`, `dueFrom`/`dueTo` (YYYY-MM-DD), `q` (text) and `improvementId`, and pages with `cursor`. `update` takes `patch` with any of title, description, status, priority (urgent/high/medium/low/none), assigneeMemberId, startDate, dueDate (YYYY-MM-DD), plus `labelIds` and `blockedBy` to replace those lists, `position` ({afterId, beforeId}) to reorder, `projectId` to move it, and `archived` to archive or restore it. `comment` posts as the key's Member; mention someone as @[Name](member:<userId>). `delete` takes the task's subtasks, comments and files with it. `labels` lists the Labels; `set_label` creates one (no `id`), changes one (`id`), or deletes one (`id` and `delete: true`).",
      schema: {
        action: z.enum(["list", "get", "create", "update", "delete", "list_comments", "comment", "labels", "set_label"]),
        id: z.string().optional().describe("Task id, or Label id for set_label"),
        projectId: z.string().optional().describe("Project id (list, create; update moves the task)"),
        assignee: z.string().optional().describe("Assignee userId (list)"),
        status: z.string().optional().describe("Comma-separated statuses (list)"),
        label: z.string().optional().describe("Label id (list)"),
        dueFrom: z.string().optional().describe("YYYY-MM-DD (list)"),
        dueTo: z.string().optional().describe("YYYY-MM-DD (list)"),
        q: z.string().optional().describe("Text in the title or description (list)"),
        improvementId: z.string().optional().describe("Tasks resolving this Improvement (list)"),
        cursor: z.string().optional().describe("nextCursor from the previous page (list)"),
        title: z.string().optional().describe("Task title (create)"),
        description: z.string().optional(),
        priority: z.string().optional(),
        assigneeMemberId: z.string().optional(),
        dueDate: z.string().optional().describe("YYYY-MM-DD"),
        patch: z.record(z.string(), z.unknown()).optional().describe("Fields to change (update)"),
        labelIds: z.array(z.string()).optional().describe("Replaces the task's labels (create, update)"),
        blockedBy: z.array(z.string()).optional().describe("Replaces what blocks the task (update)"),
        position: z
          .object({ afterId: z.string().nullable().optional(), beforeId: z.string().nullable().optional() })
          .optional()
          .describe("Where the task goes in the order (update)"),
        archived: z.boolean().optional().describe("Archive (true) or restore (false) (update)"),
        delete: z.boolean().optional().describe("Delete the Label (set_label with id)"),
        body: z.string().optional().describe("Comment text (comment)"),
        name: z.string().optional().describe("Label name (set_label)"),
        color: z.string().optional().describe("Label color: gray, blue, green, amber, red, purple"),
      },
      mutates: byAction,
      run: async (args) => {
        const id = () => need(args, "id");
        switch (args.action) {
          case "list":
            return client.tasks.list({
              projectId: optStr(args, "projectId"),
              assignee: optStr(args, "assignee"),
              status: optStr(args, "status"),
              label: optStr(args, "label"),
              dueFrom: optStr(args, "dueFrom"),
              dueTo: optStr(args, "dueTo"),
              q: optStr(args, "q"),
              improvementId: optStr(args, "improvementId"),
              cursor: optStr(args, "cursor"),
            });
          case "get": return client.tasks.get(id());
          case "create":
            return client.tasks.create({
              projectId: need(args, "projectId"),
              title: need(args, "title"),
              description: optStr(args, "description"),
              priority: optStr(args, "priority") as never,
              assigneeMemberId: optStr(args, "assigneeMemberId"),
              dueDate: optStr(args, "dueDate"),
              labelIds: args.labelIds as string[] | undefined,
            });
          case "update":
            if (!args.patch && !args.labelIds && !args.blockedBy && !args.position && !args.projectId && args.archived === undefined) {
              throw new ToolInputError('"patch", "labelIds", "blockedBy", "position", "projectId" or "archived" is required for update');
            }
            return client.tasks.update(id(), {
              patch: args.patch as never,
              labelIds: args.labelIds as string[] | undefined,
              blockedBy: args.blockedBy as string[] | undefined,
              position: args.position as never,
              projectId: optStr(args, "projectId"),
              archived: args.archived as boolean | undefined,
            });
          case "delete": return client.tasks.delete(id());
          case "list_comments": return client.tasks.comments(id());
          case "comment": return client.tasks.comment(id(), need(args, "body"));
          case "labels": return client.tasks.labels();
          case "set_label": {
            const labelId = optStr(args, "id");
            if (!labelId) return client.tasks.createLabel({ name: need(args, "name"), color: optStr(args, "color") as never });
            if (args.delete === true) return client.tasks.deleteLabel(labelId);
            const name = optStr(args, "name");
            const color = optStr(args, "color");
            if (!name && !color) throw new ToolInputError('"name", "color" or "delete" is required to change a Label');
            return client.tasks.updateLabel(labelId, { ...(name ? { name } : {}), ...(color ? { color: color as never } : {}) });
          }
          default: throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_channels",
      description:
        "Read and shape the Organization's Teammate channels: the group threads where Members and AI Teammates work on one thing. Membership is the visibility rule and the key acts as the Member who minted it, so `list` returns that Member's channels. There is no post action: a message in a channel starts a bounded chain of Teammate turns, which runs on the console's streaming surface.",
      schema: {
        action: z.enum([
          "list",
          "get",
          "create",
          "update",
          "delete",
          "add_member",
          "remove_member",
          "add_teammate",
          "remove_teammate",
          "oversight",
          "oversight_read",
        ]),
        id: z.string().optional().describe("Channel id"),
        userId: z.string().optional(),
        userIds: z.array(z.string()).optional(),
        teammateId: z.string().optional(),
        teammateIds: z.array(z.string()).optional(),
        input: z.record(z.string(), z.unknown()).optional(),
        patch: z.record(z.string(), z.unknown()).optional(),
      },
      mutates: byAction,
      run: async (args) => {
        const id = () => need(args, "id");
        switch (args.action) {
          // Owner/Admin only, and separate actions rather than a flag: a flag
          // on a read is how an oversight surface becomes the default one.
          case "oversight": return client.channels.oversight();
          case "oversight_read": return client.channels.oversightRead(need(args, "id"));
          case "list": return client.channels.list();
          case "get": return client.channels.get(id());
          case "create": return client.channels.create(needObject(args, "input") as never);
          case "update": return client.channels.update(id(), needObject(args, "patch") as never);
          case "delete": await client.channels.delete(id()); return { deleted: args.id };
          case "add_member":
            await client.channels.addMembers(id(), needList(args, "userIds"));
            return { added: args.userIds };
          case "remove_member":
            await client.channels.removeMember(id(), need(args, "userId"));
            return { removed: args.userId };
          case "add_teammate":
            await client.channels.addTeammates(id(), needList(args, "teammateIds"));
            return { added: args.teammateIds };
          case "remove_teammate":
            await client.channels.removeTeammate(id(), need(args, "teammateId"));
            return { removed: args.teammateId };
          default: throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_help_desks",
      description:
        "Manage Help Desks, escalation channels, channel order, and the ticketing target (an Organization-owned Salesforce or ServiceNow application connection). Credential-bearing responses are always redacted by the server.",
      schema: {
        action: z.enum(["list", "get", "create", "update", "delete", "add_channel", "update_channel", "delete_channel", "reorder_channels", "set_ticketing", "disconnect_ticketing"]),
        id: z.string().optional().describe("Help Desk id"),
        channelId: z.string().optional(),
        input: z.record(z.string(), z.unknown()).optional(),
        patch: z.record(z.string(), z.unknown()).optional(),
        orderedIds: z.array(z.string()).optional(),
      },
      mutates: byAction,
      run: async (args) => {
        const id = () => need(args, "id");
        switch (args.action) {
          case "list": return client.helpDesks.list();
          case "get": return client.helpDesks.get(id());
          case "create": return client.helpDesks.create(needObject(args, "input") as never);
          case "update": return client.helpDesks.update(id(), needObject(args, "patch") as never);
          case "delete": await client.helpDesks.delete(id()); return { deleted: args.id };
          case "add_channel": return client.helpDesks.addChannel(id(), needObject(args, "input") as never);
          case "update_channel": return client.helpDesks.updateChannel(id(), need(args, "channelId"), needObject(args, "patch") as never);
          case "delete_channel": await client.helpDesks.deleteChannel(id(), need(args, "channelId")); return { deleted: args.channelId };
          case "reorder_channels":
            if (!Array.isArray(args.orderedIds)) throw new ToolInputError('"orderedIds" is required for reorder_channels');
            return client.helpDesks.reorderChannels(id(), args.orderedIds as string[]);
          case "set_ticketing": return client.helpDesks.setTicketing(id(), needObject(args, "input") as never);
          case "disconnect_ticketing": return client.helpDesks.disconnectTicketing(id());
          default: throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_configuration",
      description:
        "Manage reusable Skills, per-Assistant Skill selection and standing Goals, operational Alerts, the Inbox's Quick Texts (saved replies), signed outbound webhook subscriptions, and Organization business hours, holidays and default timezone.",
      schema: {
        action: z.enum(["export_schedule_list", "export_schedule_create", "export_schedule_update", "export_schedule_delete", "skill_list", "skill_create", "skill_update", "skill_delete", "assistant_skills_get", "assistant_skills_set", "goal_list", "goal_create", "goal_update", "goal_delete", "alert_list", "alert_resolve", "quick_text_list", "quick_text_create", "quick_text_update", "quick_text_delete", "business_hours_list", "business_hours_create", "business_hours_update", "business_hours_delete", "business_hours_timezone", "webhook_list", "webhook_create", "webhook_update", "webhook_pause", "webhook_resume", "webhook_delete", "webhook_deliveries", "webhook_test"]),
        id: z.string().optional().describe("Skill, Alert, Quick Text or webhook subscription id"),
        assistantId: z.string().optional(),
        goalId: z.string().optional(),
        input: z.record(z.string(), z.unknown()).optional(),
        patch: z.record(z.string(), z.unknown()).optional(),
        skillIds: z.array(z.string()).optional(),
      },
      mutates: mutatesUnless("export_schedule_list", "skill_list", "assistant_skills_get", "goal_list", "alert_list", "quick_text_list", "business_hours_list", "webhook_list", "webhook_deliveries"),
      run: async (args) => {
        switch (args.action) {
          case "export_schedule_list": return client.exportSchedules.list();
          case "export_schedule_create": return client.exportSchedules.create(needObject(args, "input") as never);
          case "export_schedule_update": return client.exportSchedules.update(need(args, "id"), needObject(args, "patch") as never);
          case "export_schedule_delete": await client.exportSchedules.delete(need(args, "id")); return { deleted: args.id };
          case "skill_list": return client.skills.list();
          case "skill_create": return client.skills.create(needObject(args, "input") as never);
          case "skill_update": return client.skills.update(need(args, "id"), needObject(args, "patch") as never);
          case "skill_delete": await client.skills.delete(need(args, "id")); return { deleted: args.id };
          case "assistant_skills_get": return client.assistants.skills(need(args, "assistantId"));
          case "assistant_skills_set":
            if (!Array.isArray(args.skillIds)) throw new ToolInputError('"skillIds" is required for assistant_skills_set');
            return client.assistants.setSkills(need(args, "assistantId"), args.skillIds as string[]);
          case "goal_list": return client.goals.list(need(args, "assistantId"));
          case "goal_create": return client.goals.create(need(args, "assistantId"), needObject(args, "input") as never);
          case "goal_update": return client.goals.update(need(args, "assistantId"), need(args, "goalId"), needObject(args, "patch") as never);
          case "goal_delete": await client.goals.delete(need(args, "assistantId"), need(args, "goalId")); return { deleted: args.goalId };
          case "alert_list": return client.alerts.list();
          case "alert_resolve": return client.alerts.resolve(need(args, "id"));
          case "business_hours_list": return client.businessHours.list();
          case "business_hours_create": return client.businessHours.create(needObject(args, "input") as never);
          case "business_hours_update": return client.businessHours.update(need(args, "id"), needObject(args, "patch") as never);
          case "business_hours_delete": await client.businessHours.delete(need(args, "id")); return { deleted: args.id };
          case "business_hours_timezone": return client.businessHours.setTimezone(need(needObject(args, "input"), "timezone"));
          case "webhook_list": return client.webhooks.list();
          case "webhook_create": return client.webhooks.create(needObject(args, "input") as never);
          case "webhook_update": return client.webhooks.update(need(args, "id"), needObject(args, "patch") as never);
          case "webhook_pause": return client.webhooks.update(need(args, "id"), { paused: true });
          case "webhook_resume": return client.webhooks.update(need(args, "id"), { paused: false });
          case "webhook_delete": await client.webhooks.delete(need(args, "id")); return { deleted: args.id };
          case "webhook_deliveries": return client.webhooks.deliveries(need(args, "id"));
          case "webhook_test": return client.webhooks.test(need(args, "id"));
          case "quick_text_list": return client.quickTexts.list();
          case "quick_text_create": return client.quickTexts.create(needObject(args, "input") as never);
          case "quick_text_update": return client.quickTexts.update(need(args, "id"), needObject(args, "patch") as never);
          case "quick_text_delete": await client.quickTexts.delete(need(args, "id")); return { deleted: args.id };
          default: throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_organization",
      description:
        "Manage Organization settings, Members, Roles and their Capabilities, invitation links and API keys, read the plan's usage meters and who spent its credits, and read the audit log of configuration changes. Secret keys are returned only once on creation; Role checks match the app.",
      schema: {
        action: z.enum(["get", "update", "member_list", "member_set_role", "member_remove", "invite_list", "invite_create", "invite_revoke", "api_key_list", "api_key_create", "api_key_revoke", "usage_meters", "usage_spenders", "audit_log_list", "member_assistants_get", "member_assistants_set", "role_list", "role_get", "role_create", "role_update", "role_reset", "role_delete", "role_defaults_set"]),
        id: z.string().optional().describe("Member user id, Invite id, API key id, or Role id"),
        roleId: z.string().optional().describe("member_set_role: a Role id from role_list, custom Roles included; wins over role"),
        input: z.record(z.string(), z.unknown()).optional(),
        patch: z.record(z.string(), z.unknown()).optional(),
        role: z.enum(["owner", "admin", "editor", "viewer", "support_agent"]).optional(),
        from: z.string().optional().describe("Usage window start, ISO instant; for audit_log_list a date or ISO instant, inclusive"),
        to: z.string().optional().describe("Usage window end, ISO instant; for audit_log_list a date (the whole day) or ISO instant, inclusive"),
        actions: z.array(z.string()).optional().describe("audit_log_list: operation names such as members.updateRole"),
        actor: z.string().optional().describe("audit_log_list: a Member's user id, or system"),
        order: z.enum(["newest", "oldest"]).optional().describe("audit_log_list: newest first by default"),
        before: z.string().optional().describe("audit_log_list: the last entry's createdAt, to read further back"),
        beforeId: z.string().optional().describe("audit_log_list: the last entry's id"),
        limit: z.number().optional().describe("audit_log_list: entries to return, 100 by default, at most 1000"),
        scope: z.enum(["all", "selected"]).optional().describe("member_assistants_set: all, or only the listed Assistants"),
        access: z.array(z.object({ assistantId: z.string(), role: z.enum(["denied", "viewer", "editor", "admin"]), roleId: z.string().optional() })).optional().describe("member_assistants_set: every row the Member keeps; replaces the rest. roleId names a Role offered on Assistants"),
      },
      mutates: mutatesUnless("get", "member_list", "invite_list", "api_key_list", "usage_meters", "usage_spenders", "audit_log_list", "member_assistants_get", "role_list", "role_get"),
      run: async (args) => {
        switch (args.action) {
          case "get": return client.organization.get();
          case "update": return client.organization.update(needObject(args, "patch") as never);
          case "member_list": return client.members.list();
          case "member_set_role":
            return client.members.setRole(
              need(args, "id"),
              typeof args.roleId === "string" ? { roleId: args.roleId } : (need(args, "role") as never)
            );
          case "role_list": return client.roles.list();
          case "role_get": return client.roles.get(need(args, "id"));
          case "role_create": return client.roles.create(needObject(args, "input") as never);
          case "role_update": return client.roles.update(need(args, "id"), needObject(args, "patch") as never);
          case "role_reset": return client.roles.reset(need(args, "id"));
          case "role_delete": await client.roles.delete(need(args, "id")); return { deleted: args.id };
          case "role_defaults_set": return client.roles.setDefaults(needObject(args, "input") as never);
          case "member_remove": await client.members.remove(need(args, "id")); return { removed: args.id };
          case "invite_list": return client.invites.list();
          case "invite_create": return client.invites.create(needObject(args, "input") as never);
          case "invite_revoke": await client.invites.revoke(need(args, "id")); return { revoked: args.id };
          case "api_key_list": return client.apiKeys.list();
          case "api_key_create": return client.apiKeys.create(needObject(args, "input") as never);
          case "api_key_revoke": await client.apiKeys.revoke(need(args, "id")); return { revoked: args.id };
          case "usage_meters": return client.usage.meters();
          case "usage_spenders": return client.usage.spenders({
            ...(typeof args.from === "string" ? { from: args.from } : {}),
            ...(typeof args.to === "string" ? { to: args.to } : {}),
          });
          case "member_assistants_get": return client.members.assistants(need(args, "id"));
          case "member_assistants_set": {
            if (args.scope !== "all" && args.scope !== "selected") throw new ToolInputError('"scope" must be all or selected for member_assistants_set');
            if (!Array.isArray(args.access)) throw new ToolInputError('"access" is required for member_assistants_set');
            return client.members.setAssistants(need(args, "id"), { scope: args.scope, access: args.access as never });
          }
          case "audit_log_list": return client.auditLog.list({
            ...(Array.isArray(args.actions) ? { actions: args.actions as string[] } : {}),
            ...(typeof args.actor === "string" ? { actor: args.actor } : {}),
            ...(typeof args.from === "string" ? { from: args.from } : {}),
            ...(typeof args.to === "string" ? { to: args.to } : {}),
            ...(args.order === "oldest" || args.order === "newest" ? { order: args.order } : {}),
            ...(typeof args.before === "string" ? { before: args.before } : {}),
            ...(typeof args.beforeId === "string" ? { beforeId: args.beforeId } : {}),
            ...(typeof args.limit === "number" ? { limit: args.limit } : {}),
          });
          default: throw unknownAction(args);
        }
      },
    },
    {
      name: "manage_integrations",
      description:
        "Manage an Assistant's API integration, Organization model Provider Connections (including the preferred embedding provider), and the Application Connections a Connector Flow action runs through: list them, read the Connector catalogue, or compute the re-consent a Connection needs.",
      schema: {
        action: z.enum(["api_get", "api_set", "api_delete", "provider_list", "provider_create_api_key", "provider_create_compatible", "provider_create_federated", "provider_delete", "provider_set_embedding", "application_list", "application_connectors", "application_reconsent"]),
        id: z.string().optional().describe("Assistant, Provider Connection or Application Connection id"),
        input: z.record(z.string(), z.unknown()).optional(),
        connectionId: z.string().nullable().optional(),
        provider: z.string().optional().describe("Filter Application Connections or Connector actions by provider"),
      },
      // Re-consent computes a URL and writes nothing; the grant happens in a
      // browser, which is why it stays readable under CIELE_MCP_READ_ONLY.
      mutates: mutatesUnless("api_get", "provider_list", "application_list", "application_connectors", "application_reconsent"),
      run: async (args) => {
        switch (args.action) {
          case "application_list": return client.applications.list(typeof args.provider === "string" ? args.provider : undefined);
          case "application_connectors": return client.applications.connectors(typeof args.provider === "string" ? args.provider : undefined);
          case "application_reconsent": return client.applications.reconsent(need(args, "id"), (args.input ?? {}) as never);
          case "api_get": return client.apiIntegrations.get(need(args, "id"));
          case "api_set": return client.apiIntegrations.set(need(args, "id"), needObject(args, "input") as never);
          case "api_delete": await client.apiIntegrations.delete(need(args, "id")); return { deleted: args.id };
          case "provider_list": return client.providers.list();
          case "provider_create_api_key": return client.providers.createApiKey(needObject(args, "input") as never);
          case "provider_create_compatible": return client.providers.createCompatible(needObject(args, "input") as never);
          case "provider_create_federated": return client.providers.createFederated(needObject(args, "input"));
          case "provider_delete": await client.providers.delete(need(args, "id")); return { deleted: args.id };
          case "provider_set_embedding":
            if (!("connectionId" in args)) throw new ToolInputError('"connectionId" is required for provider_set_embedding');
            return client.providers.setEmbedding(args.connectionId as string | null);
          default: throw unknownAction(args);
        }
      },
    },
  ];
}
