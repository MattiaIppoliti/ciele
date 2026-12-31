import { revalidatePath } from "next/cache";
import { OperationError, defineOperation, type MutatedEntity, type OperationEffect } from "@ciele/ops";
import { z } from "zod";
import type { Db } from "@agent-hub/db";
import { observe } from "@agent-hub/diagnostics";
import { carryActionMessage } from "@/lib/action-error";
import { refuseInPublicDemo } from "@/lib/demo/refusal";
import { expireOrganizationInsights } from "@/lib/insights/cache";
import { expireBrand } from "@/lib/branding";
import { expireFindCaches } from "@/lib/find-cache";
import {
  requireMember,
  type MemberCapability,
  type MemberContext,
} from "@/lib/authz";

/**
 * The one shape every org-scoped admin mutation follows: resolve the Member
 * with the required capability, run the mutation against the request-scoped
 * Db, then revalidate the admin routes that render what was mutated.
 *
 * Revalidation targets are never hand-listed at call sites. Actions declare
 * WHICH domain entity they touched and the entity→path map below derives the
 * `revalidatePath` calls (path-based per ADR-0005, admin reads are
 * force-dynamic, so the only real effect is purging the client router cache).
 * Forgetting a path stops being possible; adding a route means extending the
 * map, once. The entity vocabulary lives in `@ciele/ops` (#620) so operations
 * can declare what they mutate without knowing about routes; the entity→path
 * table is web-shaped knowledge and stays here.
 *
 * Non-org-scoped actions (sign-out, org create/switch, profile, platform
 * settings) stay outside this helper on purpose: they are session-scoped, not
 * Member-capability-scoped.
 */

interface Revalidation {
  path: string;
  /**
   * Next's second argument. Omitted for a concrete path, which is the usual
   * case. `"layout"` also invalidates everything nested under it. `"page"` is
   * how a **dynamic** route is named for every one of its params at once
   * (`/teammates/[teammateId]`); passing a bracketed path without it warns and
   * does nothing, so the two always travel together.
   */
  scope?: "page" | "layout";
}

type EntityKind = MutatedEntity["kind"];
type EntityOf<K extends EntityKind> = Extract<MutatedEntity, { kind: K }>;

interface EntityRule<K extends EntityKind> {
  /** The admin routes that render this entity. */
  paths: (entity: EntityOf<K>) => Revalidation[];
  /**
   * Whether the Insights aggregate reads this entity. The overview counts
   * Conversations, answers, feedback and escalations per Assistant, so the
   * kinds that create or remove those rows expire the five-minute cache
   * (`lib/insights/report.ts`); the rest leave it alone.
   */
  insights: boolean;
}

/**
 * The single entity table (ADR-0005 as amended): one row per kind answers
 * both "which paths" and "does Insights care", so a new kind cannot be added
 * to one question and forgotten by the other.
 */
const ENTITY_RULES: { [K in EntityKind]: EntityRule<K> } = {
  exportSchedules: { paths: () => [{ path: "/insights/exports" }], insights: false },
  applicationConnection: { paths: () => [{ path: "/settings/applications" }], insights: false },
  assistantList: { paths: () => [{ path: "/assistants" }], insights: true },
  // Deleting an Assistant takes its Conversations with it, and the filter
  // options list the Assistants that exist.
  assistant: {
    paths: (entity) => [
      { path: "/assistants" },
      { path: `/assistants/${entity.id}`, scope: "layout" },
    ],
    insights: true,
  },
  // Both editor kinds expire the whole editor subtree: every SETUP section is
  // a nested route (`/assistants/{id}/knowledge`, `/flows`, …) that a page
  // revalidation of the editor root never reaches, which is how a Knowledge
  // write once left its own tab stale until an action routed around this table.
  flows: {
    paths: (entity) => [{ path: `/assistants/${entity.assistantId}`, scope: "layout" }],
    insights: false,
  },
  assistantEditor: {
    paths: (entity) => [{ path: `/assistants/${entity.assistantId}`, scope: "layout" }],
    insights: false,
  },
  helpDeskList: { paths: () => [{ path: "/help-desks" }], insights: false },
  helpDesk: {
    paths: (entity) => [{ path: `/help-desks/${entity.id}` }],
    insights: false,
  },
  aiSettings: { paths: () => [{ path: "/settings/ai" }], insights: false },
  crawlerSettings: {
    paths: () => [{ path: "/settings/crawling" }],
    insights: false,
  },
  members: { paths: () => [{ path: "/settings/members" }], insights: false },
  roles: { paths: () => [{ path: "/settings/roles", scope: "layout" }, { path: "/settings/members" }, { path: "/settings/api-keys" }], insights: false },
  organization: {
    paths: () => [{ path: "/settings/general" }, { path: "/settings/branding" }, { path: "/", scope: "layout" }],
    insights: false,
  },
  apiKeys: { paths: () => [{ path: "/settings/api-keys" }], insights: false },
  alerts: { paths: () => [{ path: "/alerts" }], insights: false },
  // An Improvement's linked messages carry the thumbs that make the Answer
  // Rating, and "Improve Answer" from the Inbox declares both kinds.
  improvementList: { paths: () => [{ path: "/improvements" }], insights: true },
  improvement: {
    paths: (entity) => [{ path: `/improvements/${entity.id}` }],
    insights: true,
  },
  // A Task write names no Improvement it unlinked from, so every page goes.
  improvementTasks: {
    paths: () => [{ path: "/improvements/[improvementId]", scope: "page" }],
    insights: false,
  },
  // Feedback on a message, a deleted Conversation, an escalation: all of it
  // is what the overview counts.
  inbox: { paths: () => [{ path: "/inbox" }], insights: true },
  inboxTriage: { paths: () => [{ path: "/inbox" }], insights: false },
  contact: { paths: (entity) => [{ path: "/contacts" }, { path: `/contacts/${entity.id}` }], insights: false },
  // The settings tab that manages them; the Inbox reads them on demand (#1085).
  quickTexts: { paths: () => [{ path: "/settings/quick-texts" }], insights: false },
  businessHoursSettings: { paths: () => [{ path: "/settings/business-hours" }, { path: "/help-desks" }], insights: false },
  mcpSettings: { paths: () => [{ path: "/settings/mcp-servers" }], insights: false },
  trash: { paths: () => [{ path: "/settings/trash" }], insights: false },
  webhookSettings: { paths: () => [{ path: "/settings/webhooks" }], insights: false },
  // The conversation rail lives in `/teammates`'s layout, so it has to be the
  // layout that expires: a Member who creates a teammate from inside another
  // thread would otherwise keep the rail they arrived with.
  teammateList: {
    paths: () => [{ path: "/teammates", scope: "layout" }],
    insights: false,
  },
  teammate: {
    paths: (entity) => [{ path: `/teammates/${entity.id}` }],
    insights: false,
  },
  // The channels share the Teammates rail (#778), so a channel change refreshes
  // that layout and not a list of its own.
  channelList: {
    paths: () => [{ path: "/teammates", scope: "layout" }],
    insights: false,
  },
  // A concrete path, so no `scope`: one channel page, one id.
  channel: {
    paths: (entity) => [{ path: `/teammates/channels/${entity.id}` }],
    insights: false,
  },
  // One entity or the other, but the same routes: Projects have no page of
  // their own since they moved into the Teammate configuration panel, so a
  // Project change reaches the roster (whose create dialog offers the live
  // Projects), every Teammate page, and the Improvements board, where an
  // Improvement names the Project it belongs to.
  project: {
    paths: (entity) => [...projectPaths(), { path: `/projects/${entity.id}`, scope: "layout" }],
    insights: false,
  },
  projectList: { paths: () => [...projectPaths(), ...workPaths()], insights: false },
  // The cross-Project task views (#1050) and every Project page, whose lists
  // draw the same Tasks.
  taskList: { paths: () => workPaths(), insights: false },
  // A Task's full page; its drawer rides `?task=` on whichever view is open,
  // which `taskList` already refreshes.
  task: { paths: (entity) => [{ path: `/tasks/${entity.id}` }], insights: false },
  taskLabels: { paths: () => workPaths(), insights: false },
  myNotifications: { paths: () => [{ path: "/notifications" }, { path: "/settings/notifications" }], insights: false },
  myMemory: { paths: () => [{ path: "/settings/memory" }], insights: false },
  // Synthetic runs create no Conversation, so Insights never sees them.
  evaluations: { paths: () => [{ path: "/eval", scope: "layout" }], insights: false },
  // The tab segments render the tables; the layout route carries nothing.
  knowledgeHub: {
    paths: () => [
      { path: "/library/websites" },
      { path: "/library/files" },
      { path: "/library/applications" },
      { path: "/library/faqs" },
    ],
    insights: false,
  },
};

/** Every work view (#1053): the Projects pages, My Tasks and the Organization's task views. */
function workPaths(): Revalidation[] {
  return [
    { path: "/projects", scope: "layout" },
    { path: "/my-tasks" },
    { path: "/tasks", scope: "layout" },
  ];
}

function projectPaths(): Revalidation[] {
  return [
    // The rail's create dialog offers the live Projects, and it is in the
    // layout.
    { path: "/teammates", scope: "layout" },
    // Every Teammate page at once: the Project a Teammate reads is picked
    // in its configuration panel, so which Teammates a Project change
    // reaches is not knowable from the entity.
    { path: "/teammates/[teammateId]", scope: "page" },
    { path: "/improvements" },
  ];
}

function ruleFor<K extends EntityKind>(entity: EntityOf<K>): EntityRule<K> {
  return ENTITY_RULES[entity.kind as K];
}

/**
 * Turns declared entities into deduped `revalidatePath` calls, then expires
 * the Organization's Find palette answers (any entity: they count nearly
 * everything) and its Insights cache when an entity feeds the aggregate.
 * Shared by `orgMutation` (server actions), the /api/v1 mutation runner and
 * the Teammate action loop, so an API write refreshes the admin UI exactly
 * like the equivalent web write. `organizationId` is required, not optional:
 * a caller that could omit it would silently skip the Insights expiry, and
 * every caller has the id at hand.
 */
export function revalidateEntities(
  entities: MutatedEntity[],
  organizationId: string,
) {
  // The cache expiries go first. Inside a streamed turn (a Teammate or Ciele AI
  // tool) `revalidatePath` can throw once the request store is gone, and its
  // caller swallows that; had the loop run first, the Find palette and Insights
  // would go on serving the state from before the mutation.
  if (entities.length > 0) expireFindCaches(organizationId);
  if (entities.some((entity) => entity.kind === "organization")) expireBrand(organizationId);
  if (entities.some((entity) => ruleFor(entity).insights)) {
    expireOrganizationInsights(organizationId);
  }
  const seen = new Set<string>();
  for (const entity of entities) {
    // One entity may fan out to many routes.
    for (const { path, scope } of ruleFor(entity).paths(entity)) {
      // `scope` is part of the identity, and the empty string stands for
      // "omitted" rather than a scope name, so an explicit `"page"` on the
      // same path stays a separate call.
      const key = `${scope ?? ""}:${path}`;
      if (seen.has(key)) continue;
      seen.add(key);
      revalidatePath(path, scope);
    }
  }
}

export interface OrgMutationOptions<T> {
  operation: { name: string; effect: OperationEffect };
  /** The Role capability requireMember enforces before the mutation runs. */
  capability: MemberCapability;
  /**
   * The Assistant the mutation is on, or how to find it, as `requireMember`
   * takes it: the Member's Role there then decides. Absent, their Organization
   * Role does.
   */
  assistantId?: string | null | ((db: Db) => Promise<string | null>);
  /**
   * What the mutation touched. Pass a function when the entity ids are only
   * known from the result (e.g. a create returning the new id).
   */
  entities: MutatedEntity[] | ((result: T) => MutatedEntity[]);
  /**
   * Revalidate only when this predicate accepts the result, for mutations
   * that sometimes change nothing (polling, validation-error returns).
   * Defaults to always revalidating.
   */
  revalidateIf?: (result: T) => boolean;
}

/**
 * Run `fn` as an org-scoped admin mutation. The result is returned untouched,
 * so create-then-redirect flows call `redirect()` after this resolves, by
 * then revalidation has already happened, matching the previous hand-written
 * ordering.
 */
export async function orgMutation<T>(
  options: OrgMutationOptions<T>,
  fn: (ctx: MemberContext) => Promise<T>
): Promise<T> {
  if (options.operation.effect !== "read") refuseInPublicDemo();
  const ctx = options.assistantId === undefined
    ? await requireMember(options.capability)
    : await requireMember(options.capability, { assistantId: options.assistantId });
  return observe({
    name: "org.mutation",
    context: { surface: "console", organizationId: ctx.organizationId },
  }, async () => {
    const op = defineOperation<undefined,T>({
      ...options.operation,
      capability: options.capability,
      agents: { withheld: "Written inside one Server Action, so no catalogue can list it." },
      input: z.undefined(),
      entities: (_input,result) => typeof options.entities === "function" ? options.entities(result) : options.entities,
      run: () => fn(ctx),
    });
    const result = await op.run({ organizationId: ctx.organizationId, userId: ctx.session.userId, actorEmail: ctx.session.email, role: ctx.session.role ?? "viewer", surface: "console", db: ctx.db },undefined).catch((error: unknown) => {
      // Same as `runOperation`: a refusal keeps its words in a production build.
      throw error instanceof OperationError ? carryActionMessage(error) : error;
    });
    if (!options.revalidateIf || options.revalidateIf(result)) {
      revalidateEntities(
        typeof options.entities === "function"
          ? options.entities(result)
          : options.entities,
        ctx.organizationId,
      );
    }
    return result;
  });
}
