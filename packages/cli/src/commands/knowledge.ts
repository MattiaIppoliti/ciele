import { readFileSync } from "node:fs";
import { basename } from "node:path";
import { EXIT } from "../index.ts";
import { lines, table } from "../output.ts";
import { str, usage, type CommandContext, type FlagValue, confirmed } from "./shared.ts";

/**
 * `ciele collections|sources|faqs …` (#628). File inputs (`sources add-file`,
 * `faqs import`) read a local path and stream it as multipart, the server
 * does extraction/parsing exactly as it does for the admin app.
 */

const SOURCE_COLUMNS = [
  { key: "id", header: "Id" },
  { key: "name", header: "Name" },
  { key: "kind", header: "Kind" },
  { key: "status", header: "Status" },
  { key: "createdAt", header: "Created" },
];

const ORG_SOURCE_COLUMNS = [
  { key: "id", header: "Id" },
  { key: "name", header: "Name" },
  { key: "kind", header: "Kind" },
  { key: "status", header: "Status" },
  { key: "conceptCount", header: "Documents" },
  { key: "createdAt", header: "Created" },
];

const COLLECTION_COLUMNS = [
  { key: "id", header: "Id" },
  { key: "name", header: "Name" },
  { key: "description", header: "Description" },
];

function localFile(path: string, type?: string): File {
  const bytes = readFileSync(path);
  return new File([bytes], basename(path), type ? { type } : undefined);
}

/**
 * `--assistants a,b` for the commands that add knowledge: PRD #726 gives a
 * Collection no owner, so the links are the only reach and the server refuses
 * an empty set. Undefined when the flag is missing or empty, so the caller
 * prints usage instead of forwarding a request that cannot succeed.
 * `sources link` parses the flag itself, there an empty list legitimately
 * means "remove every link".
 */
function linkTargets(
  flags: Record<string, FlagValue>
): string[] | undefined {
  const ids = (str(flags.assistants) ?? "").split(",").filter(Boolean);
  return ids.length > 0 ? ids : undefined;
}

export async function collections(
  verb: string | undefined,
  ctx: CommandContext
): Promise<number> {
  const { client, rest, emit, deps } = ctx;
  if (verb !== "list" || !rest[0]) {
    return usage(deps, "collections list <assistantId>");
  }
  const { data } = await client.knowledge.collections(rest[0]);
  emit(table(data, COLLECTION_COLUMNS), { data });
  return EXIT.ok;
}

export async function sources(
  verb: string | undefined,
  ctx: CommandContext
): Promise<number> {
  const { client, rest, flags, emit, deps } = ctx;
  switch (verb) {
    case "documents": {
      if (!rest[0]) return usage(deps, "sources documents <sourceId> [--trust human-reviewed]");
      const trust = str(flags.trust);
      if (trust && trust !== "human-reviewed" && trust !== "machine-confirmed" && trust !== "unverified") return usage(deps, "Use --trust human-reviewed, machine-confirmed or unverified");
      const trustTier = trust === "human-reviewed" || trust === "machine-confirmed" || trust === "unverified" ? trust : undefined;
      const result = await client.knowledge.sourceDocuments(rest[0], { trustTier });
      emit(table(result.items, [{ key: "id", header: "ID" }, { key: "title", header: "Document" }, { key: "trustTier", header: "Trust" }]), result); return EXIT.ok;
    }
    case "review":
    case "remove-review": {
      if (!rest[0] || !rest[1] || !confirmed(flags)) return usage(deps, "sources <review|remove-review> <sourceId> <documentId> --yes");
      if (verb === "review") { const result = await client.knowledge.reviewDocument(rest[0], rest[1]); emit("Document marked as reviewed", result); }
      else { await client.knowledge.removeDocumentReview(rest[0], rest[1]); emit("Your review was removed", { documentId: rest[1] }); }
      return EXIT.ok;
    }
    case "usage": {
      if (!rest[0]) return usage(deps, "sources usage <sourceId>");
      const result = await client.knowledge.sourceUsage(rest[0]); emit(result ? `Cited in ${result.cited30} answers in 30 days` : "Citation figures are not available", result); return EXIT.ok;
    }

    case "list": {
      if (!rest[0]) return usage(deps, "sources list <collectionId>");
      const { data } = await client.knowledge.sources(rest[0]);
      emit(table(data, SOURCE_COLUMNS), { data });
      return EXIT.ok;
    }
    case "get": {
      if (!rest[0]) return usage(deps, "sources get <id>");
      const source = await client.knowledge.getSource(rest[0]);
      emit(table([source], SOURCE_COLUMNS), source);
      return EXIT.ok;
    }
    case "add-text": {
      const text = str(flags.text);
      const file = str(flags.file);
      const assistants = linkTargets(flags);
      if (!rest[0] || (!text && !file) || !assistants) {
        return usage(
          deps,
          "sources add-text <collectionId> (--text <t> | --file <path>) --assistants <a,b,…> [--name <n>]"
        );
      }
      const source = await client.knowledge.addTextSource(rest[0], {
        name: str(flags.name) ?? (file ? basename(file) : undefined),
        text: text ?? readFileSync(file!, "utf8"),
        assistantIds: assistants,
      });
      emit(`Created source ${source.id} (${source.status})`, source);
      return EXIT.ok;
    }
    case "add-url": {
      const url = str(flags.url) ?? rest[1];
      const assistants = linkTargets(flags);
      if (!rest[0] || !url || !assistants) {
        return usage(
          deps,
          "sources add-url <collectionId> --url <url> --assistants <a,b,…>"
        );
      }
      const source = await client.knowledge.addUrlSource(rest[0], url, assistants);
      emit(`Created source ${source.id} (${source.status})`, source);
      return EXIT.ok;
    }
    case "add-file": {
      const file = str(flags.file);
      const assistants = linkTargets(flags);
      if (!rest[0] || !file || !assistants) {
        return usage(
          deps,
          "sources add-file <collectionId> --file <path> --assistants <a,b,…>"
        );
      }
      const source = await client.knowledge.addFileSource(
        rest[0],
        localFile(file),
        assistants
      );
      emit(`Created source ${source.id} (${source.status})`, source);
      return EXIT.ok;
    }
    case "add-org": {
      // No collectionId: the server resolves the org Knowledge Library. This
      // is the verb to reach for after `ciele assistants create`, when there
      // is no Collection to name yet.
      const url = str(flags.url);
      const text = str(flags.text);
      const file = str(flags.file);
      const assistants = linkTargets(flags);
      const chosen = [url, text, file].filter(Boolean).length;
      if (chosen !== 1 || !assistants) {
        return usage(
          deps,
          "sources add-org (--url <url> | --text <t> | --file <path>) --assistants <a,b,…> [--name <n>]"
        );
      }
      const source = url
        ? await client.knowledge.addOrgUrlSource(url, assistants)
        : file
          ? await client.knowledge.addOrgFileSource(localFile(file), assistants)
          : await client.knowledge.addOrgTextSource({
              name: str(flags.name),
              text: text!,
              assistantIds: assistants,
            });
      emit(`Created source ${source.id} (${source.status})`, source);
      return EXIT.ok;
    }
    case "delete": {
      if (!rest[0]) return usage(deps, "sources delete <id> --yes");
      if (!confirmed(flags)) {
        deps.stderr("Deleting a source removes its Concepts. It stays in Trash for 30 days, unless an application sync wrote it. Re-run with --yes.");
        return EXIT.usage;
      }
      await client.knowledge.deleteSource(rest[0]);
      emit(`Deleted source ${rest[0]}`, { deleted: rest[0] });
      return EXIT.ok;
    }
    case "recrawl": {
      if (!rest[0]) return usage(deps, "sources recrawl <id>");
      await client.knowledge.recrawlSource(rest[0]);
      emit(`Re-crawl started for ${rest[0]}, poll with: ciele sources get ${rest[0]}`, {
        ok: true,
      });
      return EXIT.ok;
    }
    case "list-org": {
      const kinds = str(flags.kinds);
      const { items, total } = await client.knowledge.orgSources({
        kinds: kinds ? kinds.split(",") : undefined,
        status: str(flags.status),
        assistantId: str(flags.assistant),
        q: str(flags.q),
        page: flags.page ? Number(flags.page) : undefined,
        pageSize: flags.pageSize ? Number(flags.pageSize) : undefined,
      });
      emit(table(items, ORG_SOURCE_COLUMNS), { items, total });
      return EXIT.ok;
    }
    case "link": {
      const assistants = str(flags.assistants);
      if (!rest[0] || assistants === undefined) {
        return usage(
          deps,
          "sources link <id> --assistants <a,b,…>   (empty list unlinks all)"
        );
      }
      const { links } = await client.knowledge.setSourceLinks(
        rest[0],
        assistants ? assistants.split(",") : []
      );
      emit(
        `Linked to ${links.length} assistant${links.length === 1 ? "" : "s"}`,
        { links }
      );
      return EXIT.ok;
    }
    case "direct-access": {
      const assistant = str(flags.assistant);
      const state = rest[1];
      if (!rest[0] || !assistant || (state !== "on" && state !== "off")) {
        return usage(
          deps,
          "sources direct-access <id> <on|off> --assistant <assistantId>"
        );
      }
      const { links } = await client.knowledge.setDirectAccess(
        rest[0],
        assistant,
        state === "on"
      );
      emit(`Direct access ${state} for ${assistant}`, { links });
      return EXIT.ok;
    }
    default:
      return usage(
        deps,
        "sources <list|list-org|get|add-text|add-url|add-file|add-org|link|direct-access|delete|recrawl>"
      );
  }
}

export async function faqs(
  verb: string | undefined,
  ctx: CommandContext
): Promise<number> {
  const { client, rest, flags, emit, deps } = ctx;
  switch (verb) {
    case "get": {
      if (!rest[0]) return usage(deps, "faqs get <sourceId>");
      const result = await client.knowledge.getFaq(rest[0]); emit(`${result.question}\n${result.answer}`, result); return EXIT.ok;
    }
    case "update": {
      const question = str(flags.question); const answer = str(flags.answer);
      if (!rest[0] || !question || !answer || !confirmed(flags)) return usage(deps, "faqs update <sourceId> --question <q> --answer <a> --yes");
      const result = await client.knowledge.updateFaq(rest[0], { question, answer }); emit("FAQ updated", result); return EXIT.ok;
    }
    case "history": {
      if (!rest[0]) return usage(deps, "faqs history <sourceId>");
      const result = await client.knowledge.faqHistory(rest[0]); emit(table(result.data, [{ key: "id", header: "Version" }, { key: "actor", header: "Author" }, { key: "createdAt", header: "Time" }, { key: "question", header: "Question" }]), result); return EXIT.ok;
    }
    case "restore": {
      if (!rest[0] || !rest[1] || !confirmed(flags)) return usage(deps, "faqs restore <sourceId> <versionId> --yes");
      const result = await client.knowledge.restoreFaq(rest[0], rest[1]); emit("FAQ version restored", result); return EXIT.ok;
    }
    case "check": {
      const question = str(flags.question);
      if (!question) return usage(deps, "faqs check --question <q> [--collection <id>]");
      const result = await client.knowledge.checkFaqDuplicates({ question, collectionId: str(flags.collection) || undefined }); emit(table(result.data, [{ key: "sourceId", header: "Source" }, { key: "question", header: "Question" }, { key: "similarity", header: "Similarity" }]), result); return EXIT.ok;
    }

    case "add": {
      const question = str(flags.question);
      const answer = str(flags.answer);
      const assistants = linkTargets(flags);
      if (!rest[0] || !question || !answer || !assistants) {
        return usage(
          deps,
          "faqs add <collectionId> --question <q> --answer <a> --assistants <a,b,…>"
        );
      }
      const faq = await client.knowledge.addFaq(rest[0], {
        question,
        answer,
        assistantIds: assistants,
      });
      emit(`Created FAQ ${faq.id} ("${faq.question}")`, faq);
      return EXIT.ok;
    }
    case "import": {
      const file = str(flags.file);
      const assistants = linkTargets(flags);
      if (!rest[0] || !file || !assistants) {
        return usage(
          deps,
          "faqs import <collectionId> --file <faqs.csv> --assistants <a,b,…>"
        );
      }
      const result = await client.knowledge.importFaqs(
        rest[0],
        localFile(file, "text/csv"),
        assistants
      );
      const skipped =
        result.skipped.length > 0 ? `, skipped: ${result.skipped.join("; ")}` : "";
      emit(`Imported ${result.imported} FAQs${skipped}`, result);
      return EXIT.ok;
    }
    case "add-org": {
      const question = str(flags.question);
      const answer = str(flags.answer);
      const assistants = str(flags.assistants);
      if (!question || !answer || !assistants) {
        return usage(
          deps,
          "faqs add-org --question <q> --answer <a> --assistants <a,b,…>"
        );
      }
      const faq = await client.knowledge.addOrgFaq({
        question,
        answer,
        assistantIds: assistants.split(","),
      });
      emit(`Created FAQ ${faq.id} ("${faq.question}")`, faq);
      return EXIT.ok;
    }
    case "import-org": {
      const file = str(flags.file);
      const assistants = str(flags.assistants);
      if (!file || !assistants) {
        return usage(
          deps,
          "faqs import-org --file <faqs.csv> --assistants <a,b,…>"
        );
      }
      const result = await client.knowledge.importOrgFaqs(
        localFile(file, "text/csv"),
        assistants.split(",")
      );
      const skipped =
        result.skipped.length > 0 ? `, skipped: ${result.skipped.join("; ")}` : "";
      emit(`Imported ${result.imported} FAQs${skipped}`, result);
      return EXIT.ok;
    }
    case "export": {
      const csv = await client.knowledge.exportOrgFaqs();
      emit(csv, { csv });
      return EXIT.ok;
    }
    default:
      return usage(deps, "faqs <get|update|history|restore|check|add|add-org|import|import-org|export>");
  }
}

/**
 * `ciele knowledge search "<query>" [--assistant <id>]`: the passages that
 * answer the query, each with the Document and Source it came from. Retrieval
 * without an answer, so a script or a local model can quote and link them.
 */
export async function knowledge(
  verb: string | undefined,
  ctx: CommandContext
): Promise<number> {
  const { client, rest, flags, emit, deps } = ctx;
  switch (verb) {
    case "search": {
      const query = rest.join(" ").trim();
      if (!query) return usage(deps, 'knowledge search "<query>" [--assistant <id>]');
      const data = await client.knowledge.search({
        query,
        assistantId: str(flags.assistant),
      });
      // `lines` prints the same `(none)` every other empty answer does.
      const human = lines(
        data.results.map((hit) =>
          [
            `${hit.rank}. ${hit.documentTitle}${hit.sourceName ? ` (${hit.sourceName})` : ""}`,
            ...(hit.url ? [`   ${hit.url}`] : []),
            `   ${hit.content.replace(/\s+/g, " ").trim()}`,
          ].join("\n")
        )
      );
      emit(human, data);
      return EXIT.ok;
    }
    default:
      return usage(deps, 'knowledge search "<query>" [--assistant <id>]');
  }
}
