/**
 * What a colleague may read of a reply in a Shared Chat. The kept parts are
 * named, so a new kind of part stays private until somebody adds it here and to
 * `read_shared_chat` in the database, which the Db contract suite compares.
 */
import type { SharedChatMessage } from "./types";

const KEPT_COMPONENTS = new Set(["table", "records_table", "filter_table"]);
/** Cards the reader is told about, because the text around them can mention one. */
const NOTED = new Set(["action_approval", "teammate_referral"]);

const isRecord = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);

export function sharedReplyParts(
  content: readonly unknown[],
  canReadSource: (sourceId: string) => boolean
): Pick<SharedChatMessage, "content" | "omitted"> {
  let omitted = false;
  const kept = content.flatMap((part): unknown[] => {
    if (!isRecord(part)) return [];
    if (part.type === "text" || part.type === "clarify") return [part];
    if (part.type === "component") return KEPT_COMPONENTS.has(String(part.name)) ? [part] : [];
    if (part.type === "sources") {
      const sources = (Array.isArray(part.sources) ? part.sources : []).filter((source) => {
        const id = isRecord(source) ? source.sourceId : null;
        return typeof id !== "string" || canReadSource(id);
      });
      return sources.length > 0 ? [{ ...part, sources }] : [];
    }
    if (NOTED.has(String(part.type))) omitted = true;
    return [];
  });
  return { content: kept, omitted };
}
