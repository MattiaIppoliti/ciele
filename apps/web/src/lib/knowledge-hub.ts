import type {
  AssistantSourceLink,
  OrgKnowledgeStatusCounts,
  SourceKind,
  OrgKnowledgeSourceSort,
  SourceStatus,
} from "@agent-hub/core";
import { clampPageSize, countLabel } from "@/lib/pagination";

/**
 * Pure derivations for the Library and the assistant editor's Knowledge
 * section (PRD #726): tab → kind buckets, the sub-nav health rollup, filter
 * parsing from URL search params, small row labels, and the editor's link
 * scoping. Client- and server-safe; the pages and their client components stay
 * thin shells over these.
 */

export type KnowledgeTabSlug = "websites" | "files" | "applications" | "faqs";

export const KNOWLEDGE_TAB_SLUGS: KnowledgeTabSlug[] = [
  "websites",
  "files",
  "applications",
  "faqs",
];

/** Which Source kinds each hub tab lists. */
export const KNOWLEDGE_TAB_KINDS: Record<KnowledgeTabSlug, SourceKind[]> = {
  websites: ["website", "url"],
  files: ["file", "text"],
  applications: ["application"],
  faqs: ["faq"],
};

/**
 * A tab's rows from Sources already on the client: its kinds, a case-blind
 * name match and an exact status. The Assistant's Knowledge tabs filter this
 * way; the Library does the same on the server, so both read the kind bucket
 * from `KNOWLEDGE_TAB_KINDS` rather than each spelling it out.
 */
export function tabSources<S extends { name: string; kind: SourceKind; status: string }>(
  sources: readonly S[],
  tab: KnowledgeTabSlug,
  filter: { query?: string; status?: string },
): S[] {
  const kinds = KNOWLEDGE_TAB_KINDS[tab];
  const query = (filter.query ?? "").toLowerCase();
  return sources.filter(
    (source) =>
      kinds.includes(source.kind) &&
      source.name.toLowerCase().includes(query) &&
      (!filter.status || source.status === filter.status),
  );
}

/** The hub tab that lists a given Source kind, the reverse of the map above. */
export function knowledgeTabForKind(kind: SourceKind): KnowledgeTabSlug {
  const slug = KNOWLEDGE_TAB_SLUGS.find((tab) =>
    KNOWLEDGE_TAB_KINDS[tab].includes(kind)
  );
  // Every kind sits in exactly one bucket; the fallback keeps a future kind
  // linking somewhere sane instead of producing a broken href.
  return slug ?? "files";
}

export function isKnowledgeTabSlug(value: string): value is KnowledgeTabSlug {
  return (KNOWLEDGE_TAB_SLUGS as string[]).includes(value);
}

/** The rail label, always the bucket's plain name. */
export const KNOWLEDGE_TAB_LABELS: Record<KnowledgeTabSlug, string> = {
  websites: "Websites",
  files: "Files",
  applications: "Applications",
  faqs: "FAQs",
};

/** The page heading, which may be longer than the rail label. */
export const KNOWLEDGE_TAB_TITLES: Record<KnowledgeTabSlug, string> = {
  websites: "Websites",
  files: "Files",
  applications: "Applications",
  faqs: "Questions and Answers",
};

/** A Source table's status-column filter rows, in menu order. */
export const SOURCE_STATUS_OPTIONS = [
  { value: "ready", label: "Ready" },
  { value: "processing", label: "Processing" },
  { value: "error", label: "Error" },
] as const;

/**
 * Sub-nav health dot rollup: error > processing > ready; null (no dot) for an
 * empty tab.
 */
export function tabHealth(
  counts: OrgKnowledgeStatusCounts
): SourceStatus | null {
  if (counts.error > 0) return "error";
  if (counts.processing > 0) return "processing";
  if (counts.ready > 0) return "ready";
  return null;
}

/** The Files tab's Direct access column summary. */
export function directAccessSummary(links: AssistantSourceLink[]): string {
  const on = links.filter((l) => l.directAccess).length;
  if (on === 0) return "No direct access";
  return countLabel(on, "assistant");
}

/** Human label for the hub's Type column. */
export function sourceTypeLabel(kind: SourceKind): string {
  switch (kind) {
    case "website":
      return "Entire website";
    case "url":
      return "Page";
    case "file":
      return "File";
    case "text":
      return "Text";
    case "application":
      return "Application";
    case "faq":
      return "FAQ";
  }
}

export interface HubSearchParams {
  unused?: boolean;
  q: string;
  status: "" | SourceStatus;
  assistant: string;
  page: number;
  /** Rows per page, chosen in the table footer and carried in the URL. */
  size: number;
  /**
   * The column header the reader clicked, and its direction. In the URL
   * because the table is paged on the server: sorting the fifty rows on
   * screen would be a different table, not a sorted one.
   */
  sort: "" | OrgKnowledgeSourceSort;
  ascending: boolean;
}

const STATUSES: SourceStatus[] = ["processing", "ready", "error"];
const SORTS: OrgKnowledgeSourceSort[] = [
  "createdAt",
  "name",
  "status",
  "updatedAt",
  "cited30",
];

/** Parses + clamps the hub's URL search params; garbage falls back to defaults. */
export function parseHubSearchParams(
  params: Record<string, string | string[] | undefined>
): HubSearchParams {
  const one = (v: string | string[] | undefined): string =>
    (Array.isArray(v) ? v[0] : v) ?? "";
  const status = one(params.status);
  const page = Number.parseInt(one(params.page), 10);
  return {
    ...(one(params.unused) === "1" ? { unused: true } : {}),
    q: one(params.q).slice(0, 200),
    status: (STATUSES as string[]).includes(status)
      ? (status as SourceStatus)
      : "",
    assistant: one(params.assistant),
    // An unrecognised name reads as no sort, which is the default order the
    // table had before its headers were clickable.
    sort: (SORTS as string[]).includes(one(params.sort))
      ? (one(params.sort) as OrgKnowledgeSourceSort)
      : "",
    ascending: one(params.dir) === "asc",
    page: Number.isFinite(page) && page >= 1 ? page : 1,
    // Clamped to an offered size: the page size reaches a LIMIT, so a
    // hand-typed `?size=100000` would turn one navigation into a table scan.
    size: clampPageSize(one(params.size)),
  };
}

/**
 * Narrows a Collection's contents to what one Assistant answers from: the
 * Sources linked to it, and the Concepts derived from those Sources.
 *
 * Collections are org-owned (#741) and hold whatever the Organization put
 * there, while retrieval reads the link set alone (#733), so the assistant
 * editor must scope by link, or it shows (and offers to delete) knowledge
 * belonging to a sibling assistant. A Concept with no Source is unreachable
 * by retrieval and therefore out of scope too.
 */
export function assistantScopedKnowledge<
  S extends { id: string },
  C extends { sourceId: string | null },
>(input: {
  linkedSourceIds: string[];
  sources: S[];
  concepts: C[];
}): { sources: S[]; concepts: C[] } {
  const linked = new Set(input.linkedSourceIds);
  return {
    sources: input.sources.filter((source) => linked.has(source.id)),
    concepts: input.concepts.filter(
      (concept) => concept.sourceId !== null && linked.has(concept.sourceId)
    ),
  };
}

/**
 * Per Source, the *other* Assistants that answer from it, the blast radius of
 * a delete in one Assistant's editor.
 *
 * A Source belongs to the Organization and may be linked to many Assistants
 * (PRD #726), so deleting it from one editor takes knowledge away from the
 * rest. The editor uses this to offer "remove from this assistant" (unlink)
 * where the Source is shared, and to name who else loses it if the admin picks
 * the org-wide delete instead. An entry is absent when nobody else is linked,
 * which is the plain-delete case.
 */
export function sharedAssistantNames(
  assistantId: string,
  items: Array<{ id: string; linkedAssistants: AssistantSourceLink[] }>
): Record<string, string[]> {
  const shared: Record<string, string[]> = {};
  for (const item of items) {
    const others = item.linkedAssistants
      .filter((link) => link.assistantId !== assistantId)
      .map((link) => link.assistantName)
      .filter((name) => name.length > 0)
      .sort((a, b) => a.localeCompare(b));
    if (others.length > 0) shared[item.id] = others;
  }
  return shared;
}

/**
 * The Sources that answer for this Assistant and no other, from every link the
 * Source has. The rest belong to the Organization: another Assistant answers
 * from them too, so a Role on this one does not change them.
 */
export function soleSourceIds(
  assistantId: string,
  items: Array<{ id: string; linkedAssistants: Array<{ assistantId: string }> }>
): string[] {
  return items
    .filter(
      (item) =>
        item.linkedAssistants.length > 0 &&
        item.linkedAssistants.every((link) => link.assistantId === assistantId)
    )
    .map((item) => item.id);
}

/** What a Member may do to the Sources in one Assistant's editor (ADR-0028). */
export interface SourceWriteAccess {
  /** The Capability on this Assistant, which their Role there can raise. */
  assistant: boolean;
  /** The Capability in the Organization, which a shared Source needs. */
  organization: boolean;
  /** The Sources that answer for this Assistant alone. */
  soleSourceIds: readonly string[];
}

/** Whether the server would accept a write on this Source from this Member. */
export function mayWriteSource(access: SourceWriteAccess, sourceId: string | null | undefined): boolean {
  if (!access.assistant) return false;
  return access.organization || Boolean(sourceId && access.soleSourceIds.includes(sourceId));
}

/** Every kind the editor lists goes to the Trash. Application Sources, which do not, have their own page. */
export const RESTORABLE = "You can restore from Trash for 30 days.";

/**
 * What the assistant editor's remove button offers for one Source, given who
 * else answers from it.
 *
 * Unshared, it is a plain delete. Shared, removing means *unlinking*: the
 * Source belongs to the Organization (PRD #726), so deleting it in one
 * assistant's editor would take knowledge away from siblings the editor may
 * not even have open, which is what it did, silently, before this. The
 * org-wide delete stays available as the second, named choice, and the
 * description says exactly who loses the knowledge.
 *
 * Copy only: the caller binds the actions and renders the strings.
 */
export function sourceRemovalChoice(input: {
  name: string;
  /** The other Assistants answering from this Source; empty or absent = none. */
  sharedWith: string[] | undefined;
  /** Label for the org-wide delete, e.g. "Delete website". */
  deleteLabel: string;
  /** One sentence naming what that delete takes with it. */
  deleteEffect: string;
  /**
   * False when the Source belongs to more than the Member's Role here covers:
   * only taking it off this Assistant is offered. Defaults to true.
   */
  mayDelete?: boolean;
}): {
  mode: "delete" | "unlink";
  name: string;
  description: string;
  confirmLabel: string;
  secondaryLabel?: string;
} {
  const others = input.sharedWith ?? [];
  if (input.mayDelete === false) {
    // The names are not given: this Member may not see every linked Assistant.
    return {
      mode: "unlink",
      name: input.name,
      description: "It stays in the Library and keeps answering for the other assistants linked to it.",
      confirmLabel: "Remove from this assistant",
    };
  }
  if (others.length === 0) {
    return {
      mode: "delete",
      name: input.name,
      description: `${input.deleteEffect} ${RESTORABLE}`,
      confirmLabel: input.deleteLabel,
    };
  }
  const named =
    others.length === 1
      ? others[0]
      : `${others.slice(0, -1).join(", ")} and ${others[others.length - 1]}`;
  return {
    mode: "unlink",
    name: input.name,
    description: `It stays in the Library and keeps answering for ${named}. Deleting it for the whole organization instead removes it everywhere: ${input.deleteEffect.charAt(0).toLowerCase()}${input.deleteEffect.slice(1)} ${RESTORABLE}`,
    confirmLabel: "Remove from this assistant",
    secondaryLabel: "Delete for the organization",
  };
}

/**
 * The same choice over a table selection.
 *
 * Per row `sourceRemovalChoice` can infer the outcome, because there is one
 * Source and it is either shared or it is not. Across twenty ticked rows it
 * cannot: half of them usually are. So one shared row is enough to make the
 * pair of outcomes the question, and a selection with none keeps the plain
 * delete it would have had.
 *
 * The rule that forces this: a FAQ *owns* its Source (PRD #726), so deleting
 * the Concept deletes the Source for the whole Organization. A bulk delete
 * that did not ask took knowledge away from assistants the editor never
 * opened, which is exactly what the per-row path exists to prevent.
 *
 * Copy only: the caller binds the actions and renders the strings.
 */
export function bulkRemovalChoice(input: {
  /** How many rows are ticked. */
  count: number;
  /** How many of them another Assistant also answers from. */
  sharedCount: number;
  noun: string;
  /** Only where adding an "s" is wrong ("FAQ" → "FAQs" is not). */
  pluralNoun?: string;
  /** Label for the org-wide delete, e.g. "Delete FAQs". */
  deleteLabel: string;
  /** One sentence naming what that delete takes with it. */
  deleteEffect: string;
  /** False when one ticked row is not the Member's to delete. Defaults to true. */
  mayDelete?: boolean;
}): {
  mode: "delete" | "unlink";
  title: string;
  description: string;
  confirmLabel: string;
  secondaryLabel?: string;
} {
  const one = input.count === 1;
  const what = countLabel(input.count, input.noun, input.pluralNoun);
  if (input.mayDelete === false) {
    return {
      mode: "unlink",
      title: `Remove ${what} from this assistant?`,
      description: one
        ? "It stays in the Library and keeps answering for the other assistants linked to it."
        : "They stay in the Library and keep answering for the other assistants linked to them.",
      confirmLabel: "Remove from this assistant",
    };
  }
  if (input.sharedCount === 0) {
    return {
      mode: "delete",
      title: `Delete ${what}?`,
      description: `${input.deleteEffect} ${RESTORABLE}`,
      confirmLabel: input.deleteLabel,
    };
  }
  // Counted, not named: listing the sibling assistants of twenty rows is a
  // paragraph nobody reads, and the number is the fact that decides. Removing
  // unlinks the whole selection, so the sentence has to say that all of them
  // stay in the Library while only the shared ones keep answering.
  const stay = one
    ? "It stays in the Library and keeps answering for the other assistants linked to it."
    : input.sharedCount === input.count
      ? "They stay in the Library and keep answering for the other assistants linked to them."
      : `They stay in the Library, and the ${input.sharedCount} shared with other assistants keep answering there.`;
  const it = one ? "it" : "them";
  return {
    mode: "unlink",
    title: `Remove ${what} from this assistant?`,
    description: `${stay} Deleting ${it} for the whole organization instead removes ${it} everywhere: ${input.deleteEffect.charAt(0).toLowerCase()}${input.deleteEffect.slice(1)} ${RESTORABLE}`,
    confirmLabel: "Remove from this assistant",
    secondaryLabel: "Delete for the organization",
  };
}
