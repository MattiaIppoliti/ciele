import type { CapabilityRequirement, TeammateActionDomain, TeammateGrantDomain } from "@agent-hub/core";
import {
  capabilityTier,
  actionRefusal,
  ceilingAllowsCapability,
  mayAcceptSuggestedFix,
} from "@agent-hub/core";
import type { MutatedEntity } from "./entities";
import {
  OperationError,
  type Operation,
  type OperationContext,
  type TeammateActor,
} from "./operation";
import {
  getImprovementOp,
  listImprovementsOp,
  updateImprovementOp,
  acceptSuggestedFixOp,
  dismissSuggestedFixOp,
  proposeSuggestedFixOp,
  triageFeedbackOp,
} from "./improvements";
import {
  getConversationOp,
  listInboxConversationsOp,
  setConversationPinnedOp,
} from "./inbox";
import { listAssistantsOp } from "./assistants";
import { recordProjectDecisionOp, rememberAboutMemberOp } from "./memory";
import {
  createOrgFaqOp,
  getOrgFaqOp,
  listCollectionsOp,
  listOrgFaqsOp,
  listOrgKnowledgeSourcesOp,
  updateOrgFaqOp,
} from "./knowledge";
import { draftFlowOp, getFlowOp, listFlowsOp, proposeFlowOp } from "./flows";
import { createTaskOp, getTaskOp, listTasksOp, updateTaskOp } from "./tasks";
import { createTaskCommentOp, listTaskCommentsOp } from "./task-comments";
import { knowledgeGapsOp, openConversationsDigestOp, overdueTasksOp } from "./routine-reports";

/**
 * What a granted domain actually lets an AI Teammate do (#770).
 *
 * The spec's line is "granted domains' operations from the ops layer become
 * turn tools", and the honest reading of that is *curated*, not *all*. There
 * are ~130 operations; a Teammate handed 19 knowledge tools would spend its
 * turn choosing between them, and two of those 19 delete things. So each domain
 * lists the operations that make sense for a colleague to ask for in a
 * sentence, and the list is the contract, checked by a test that pins it.
 *
 * Three exclusions are deliberate rather than incidental, and the coverage test
 * asserts each one by name:
 *
 * - **`inbox.conversations.delete`** declares `capability: "member"` (an
 *   intentional choice for API keys, see the note in `inbox.ts`), so a *member*
 *   ceiling would admit it. Destroying a customer conversation is not something
 *   any ceiling should buy, so it is off the list entirely.
 * - **`knowledge.sources.delete` / `.unlink`** would let a Teammate at the
 *   default `edit` ceiling remove the organization's knowledge. Adding a FAQ is
 *   reversible by editing it; removing a crawled Source is not.
 * - **Everything publish-and-above.** Nothing here declares `publish`, and the
 *   maximum ceiling is `edit`, so those actions are never offered.
 *
 * Adding a domain costs one entry here plus the check constraint. Adding an
 * operation to an existing domain costs one line and a test update, which is
 * the friction we want in front of "the Teammate can now also…".
 */

/**
 * An operation stored in the catalogue, its input and output erased. The
 * catalogue is heterogeneous by nature and every caller re-parses through
 * `operation.input` anyway, so the erased form loses nothing real.
 */
export type CatalogedOperation = Operation<unknown, unknown>;

export interface TeammateActionSpec {
  operation: CatalogedOperation;
  /**
   * The grant that put it on the list, shown on the transcript card, or
   * `memory` for the two ungated memory writes, which have no grant row.
   */
  domain: TeammateActionDomain;
  /**
   * Short phrase the Thinking panel shows while the call runs ("Move an
   * improvement"). Beside the description because both are user-visible copy
   * about the same action, and splitting them across two files is how they
   * drift.
   */
  label: string;
  /**
   * What the model is told the tool does. Written as an instruction to a
   * colleague, not as an API summary, and it names the consequence when there
   * is one ("a colleague still has to accept it").
   */
  description: string;
  /**
   * A gate beyond domain + ceiling. Only the accept path has one: the ADR-0017
   * amendment is a per-Teammate decision, not a domain.
   */
  requires?: (actor: TeammateActor) => boolean;
  /**
   * What the invoking surface, not the model, should receive from the result
   * (#838). Only the two Flows Agent hand-backs declare one: the canvas applies
   * the patch, the model only ever sees the summary.
   */
  clientPayload?: (result: unknown) => Record<string, unknown>;
}

const IMPROVEMENTS: TeammateActionSpec[] = [
  {
    operation: listImprovementsOp,
    label: "Read the improvements board",
    domain: "improvements",
    description:
      "List the answer-quality improvements on this organization's board, with their status, priority and assignee.",
  },
  {
    operation: getImprovementOp,
    label: "Read an improvement",
    domain: "improvements",
    description:
      "Read one improvement in full: its description, the flagged answers linked to it, and any Suggested Fix already drafted.",
  },
  {
    operation: knowledgeGapsOp,
    label: "Read the knowledge gaps report",
    domain: "improvements",
    description:
      "Read the knowledge gaps report: up to 20 questions from the last 7 days that visitors rated down or that went to a person, newest first, with the open improvement on each and a link. Takes no arguments and is already limited, so call it once.",
  },
  {
    operation: updateImprovementOp,
    label: "Move an improvement",
    domain: "improvements",
    description:
      "Track an answer gap: change its description, status, priority, assignee, project, tags or due date. Stored statuses mean to_do=triage, in_progress=fix, in_review=validate, done=resolved, archived=inactive. Read linked evidence before proposing a correction. Only a Member records validation evidence, and changing status does not test or publish an Assistant.",
  },
  {
    operation: proposeSuggestedFixOp,
    label: "Draft a Suggested Fix",
    domain: "improvements",
    description:
      "Draft a Suggested Fix for an improvement: the FAQ question and answer that would have let the assistant answer correctly. This only drafts it. Unless you have been granted approval-bypass, a colleague still has to accept it before it becomes knowledge.",
  },
  {
    operation: triageFeedbackOp,
    label: "Triage recent feedback",
    domain: "improvements",
    description:
      "Scan the conversations visitors rated down recently and file the new problems on the improvements board. It deduplicates against what is already open, attaches the flagged answers as evidence, files at most 5 new items per run, and labels each one so a colleague can see what you filed. Takes no arguments.",
  },
  {
    operation: dismissSuggestedFixOp,
    label: "Dismiss a Suggested Fix",
    domain: "improvements",
    description:
      "Dismiss the Suggested Fix on an improvement with a reason. This never touches knowledge.",
  },
  {
    operation: acceptSuggestedFixOp,
    label: "Accept a Suggested Fix",
    domain: "improvements",
    // Registered only for a Teammate an admin trusted with both halves; every
    // other Teammate has no accept tool at all, which is what makes it say "a
    // colleague has to accept this" instead of trying and being refused.
    requires: (actor) => mayAcceptSuggestedFix(actor, actor.grants),
    description:
      "Accept the Suggested Fix on an improvement, writing it into the organization's knowledge as a FAQ. Use this only when the draft is clearly correct.",
  },
];

const KNOWLEDGE: TeammateActionSpec[] = [
  {
    // Not a knowledge operation, and here anyway: `knowledge.collections.list`
    // and `knowledge.org.faqs.create` both take an Assistant id, and without
    // this the Teammate has a domain it cannot use, because it has no way to
    // learn one. A read at `member` capability, in the domain whose writes
    // need it, beats a fourth grantable domain nobody would understand.
    operation: listAssistantsOp,
    label: "List assistants",
    domain: "knowledge",
    description:
      "List this organization's assistants. Knowledge is linked to assistants, so most knowledge calls need one of these ids.",
  },
  {
    operation: listCollectionsOp,
    label: "List knowledge collections",
    domain: "knowledge",
    description: "List the Knowledge Collections in this organization's Library.",
  },
  {
    operation: listOrgKnowledgeSourcesOp,
    label: "List knowledge sources",
    domain: "knowledge",
    description:
      "List the Sources in the Library: websites, files and the FAQs behind the answers.",
  },
  {
    operation: listOrgFaqsOp,
    label: "List FAQs",
    domain: "knowledge",
    description: "List the organization's curated FAQ question-and-answer pairs.",
  },
  {
    operation: getOrgFaqOp,
    label: "Read a FAQ",
    domain: "knowledge",
    description: "Read one FAQ in full.",
  },
  {
    operation: createOrgFaqOp,
    label: "Add a FAQ",
    domain: "knowledge",
    description:
      "Add a FAQ to the Library, so the assistant can answer this question from now on.",
  },
  {
    operation: updateOrgFaqOp,
    label: "Correct a FAQ",
    domain: "knowledge",
    description: "Correct an existing FAQ's question or answer.",
  },
];

const INBOX: TeammateActionSpec[] = [
  {
    operation: listInboxConversationsOp,
    label: "List conversations",
    domain: "inbox",
    description:
      "List the conversations visitors had with this organization's assistants.",
  },
  {
    operation: openConversationsDigestOp,
    label: "Read the open conversations digest",
    domain: "inbox",
    description:
      "Read the open conversations digest: how many conversations were new, escalated and rated down in the last 7 days, and the 15 oldest open ones with a link and why they are open. Takes no arguments and is already limited, so call it once.",
  },
  {
    operation: getConversationOp,
    label: "Read a conversation",
    domain: "inbox",
    description:
      "Read one conversation: the full transcript, its sources and its escalation state.",
  },
  {
    operation: setConversationPinnedOp,
    label: "Pin a conversation",
    domain: "inbox",
    description: "Pin or unpin a conversation in the Inbox.",
  },
];

/**
 * The two writes a Teammate performs on its own memory (#771), kept apart from
 * the grant catalogue on purpose.
 *
 * A grant is an admin saying "this agent may act on our board, our knowledge,
 * our inbox". Remembering what a colleague told it, and writing down what the
 * team decided, is not that: it is the thing that makes it a colleague rather
 * than a search box, and gating it behind a row would leave every ungranted
 * Teammate re-asking the same question forever.
 *
 * The safety here is structural instead. Neither tool takes a target: the
 * profile is always the Member on the other end of this turn, and the Project
 * is always the one the Teammate is attached to. There is no input a prompt
 * injection could bend toward somebody else's document.
 */
const MEMORY: TeammateActionSpec[] = [
  {
    operation: rememberAboutMemberOp,
    label: "Update what you know about them",
    // Not a granted domain: these two are ungated, and the card says what the
    // write touched rather than inventing a grant.
    domain: "memory",
    description:
      "Rewrite your notes about the colleague you are talking to: their name, timezone, how they like to work. Pass the WHOLE document as it should now read, not just the new part. They can see and edit it in their settings, so write only what they would be comfortable reading back.",
  },
  {
    operation: recordProjectDecisionOp,
    label: "Record a project decision",
    domain: "memory",
    description:
      "Write down a decision or convention the team has settled, in the project's decisions document. Pass the WHOLE document as it should now read. Use this when something is decided, not for every passing opinion.",
  },
];

/**
 * The memory tools this Teammate can use. Both are ungated; the Project one
 * needs somewhere to write, so it appears only when the Teammate is attached
 * to a Project (offering it otherwise means it calls it and is told no).
 */
export function teammateMemoryActions(
  actor: TeammateActor
): TeammateActionSpec[] {
  return MEMORY.filter(
    (spec) =>
      spec.operation.name !== recordProjectDecisionOp.name ||
      Boolean(actor.projectId)
  );
}

/**
 * The Flows Agent's domain (#838). Two reads and two hand-backs: `flows.draft`
 * and `flows.propose` write no row, they return a validated change for the
 * canvas to apply or the Editor to accept. `flows.create`, `flows.update`,
 * `flows.delete` and `flows.reorder` are excluded by name: the agent must never
 * change what a widget runs without the Editor pressing Save.
 */
const FLOWS: TeammateActionSpec[] = [
  {
    operation: listFlowsOp,
    label: "List the assistant's flows",
    domain: "flows",
    description:
      "List every flow of the assistant (name, trigger, actions), to avoid duplicating an intent another flow already routes.",
  },
  {
    operation: getFlowOp,
    label: "Read a flow",
    domain: "flows",
    description: "Read one flow in full: trigger, conditions, actions and their settings.",
  },
  {
    operation: draftFlowOp,
    label: "Change the open flow",
    domain: "flows",
    description:
      "Change the flow open on the canvas. Pass only the fields you change (name, trigger, conditionLogic, conditions, actions, actionSettings, customMessage) and a one-sentence summary. The change lands in the editor's unsaved draft; you never save.",
    clientPayload: (result) => result as Record<string, unknown>,
  },
  {
    operation: proposeFlowOp,
    label: "Propose a new flow",
    domain: "flows",
    description:
      "Propose a complete new flow for a second intent that should not live in the open flow. The editor sees it as a card and decides whether to create it.",
    clientPayload: (result) => result as Record<string, unknown>,
  },
];

/**
 * Projects' Tasks (#1069). Reads, create, update and a comment; `tasks.delete`,
 * `tasks.archive` and the bulk update are left out by name, because the
 * ceiling cannot keep them out (both are `edit`, like the update an agent
 * legitimately needs) and a hard delete takes subtasks, comments and files
 * with it. A write here records the Teammate as the actor and the Member who
 * asked as the one it acted for, so Activity reads "Teammate for Member".
 */
const TASKS: TeammateActionSpec[] = [
  {
    operation: listTasksOp,
    label: "List tasks",
    domain: "tasks",
    description:
      "List tasks in the projects you can see: one project's or every project's, optionally only one person's or only some statuses.",
  },
  {
    operation: overdueTasksOp,
    label: "Read the overdue Tasks report",
    domain: "tasks",
    description:
      "Read the overdue Tasks report: up to 25 unfinished tasks past their due date, oldest first, with the assignee's name, the days late and a link. `remind` marks the ones to leave a reminder comment on now, 10 at most. Takes no arguments and is already limited, so call it once.",
  },
  {
    operation: getTaskOp,
    label: "Read a task",
    domain: "tasks",
    description: "Read one task in full: its fields, subtasks, labels and what blocks it.",
  },
  {
    operation: createTaskOp,
    label: "Create a task",
    domain: "tasks",
    description:
      "Create a task in a project, with a title and, if you know them, a description, an assignee, a priority and dates.",
  },
  {
    operation: updateTaskOp,
    label: "Update a task",
    domain: "tasks",
    description:
      "Change a task: its status, assignee, priority, dates, title or description, its labels, or what blocks it.",
  },
  {
    operation: listTaskCommentsOp,
    label: "Read a task's comments",
    domain: "tasks",
    description: "Read the comments on one task, oldest first.",
  },
  {
    operation: createTaskCommentOp,
    label: "Comment on a task",
    domain: "tasks",
    description:
      "Leave a comment on a task. Mention a colleague as @[Name](member:<id>) to notify them.",
  },
];

export const TEAMMATE_ACTION_CATALOG: Record<
  TeammateGrantDomain,
  readonly TeammateActionSpec[]
> = {
  improvements: IMPROVEMENTS,
  knowledge: KNOWLEDGE,
  inbox: INBOX,
  flows: FLOWS,
  tasks: TASKS,
};

/**
 * The actions this Teammate may take, in catalogue order.
 *
 * Three filters, and they only ever narrow: the grant rows pick the domains,
 * the ceiling caps what may be reached inside them, and the per-action gate
 * handles approval-bypass. An empty result is the normal state of a Teammate
 * nobody granted anything, and it means the turn registers no action tools.
 */
export function teammateActions(actor: TeammateActor): TeammateActionSpec[] {
  const granted = new Set(actor.grants);
  return Object.entries(TEAMMATE_ACTION_CATALOG)
    .filter(([domain]) => granted.has(domain as TeammateGrantDomain))
    .flatMap(([, specs]) => specs)
    .filter(
      (spec) =>
        ceilingAllowsCapability(actor.ceiling, capabilityTier(spec.operation.capability as CapabilityRequirement)) &&
        (spec.requires?.(actor) ?? true)
    );
}

/**
 * What running one catalogued action produced.
 *
 * Named apart from the runtime's `TeammateActionOutcome` (the host port's
 * narrower view: entities plus result) because two exported interfaces with one
 * name and two shapes is a coin flip at every import.
 */
export interface TeammateActionRun {
  /** The operation's catalogue name, e.g. `improvements.update`. */
  operation: string;
  domain: TeammateActionDomain;
  /** What it mutated, as the operation itself declared. Empty for a read. */
  entities: MutatedEntity[];
  result: unknown;
}

/**
 * Run one catalogued action as the Teammate.
 *
 * The gate runs here as well as at registration time, and that repetition is
 * the point: registration decides what the model is *offered*, this decides
 * what actually executes, and a bug in the first must not become a capability.
 * A tool call naming something the Teammate was not granted is refused with a
 * sentence written for the model, not a stack trace.
 */
export async function runTeammateAction(
  ctx: OperationContext,
  operationName: string,
  rawInput: unknown
): Promise<TeammateActionRun> {
  const actor = ctx.teammate;
  if (!actor) {
    throw new OperationError(
      "invalid_input",
      "This operation ran without a Teammate to run as"
    );
  }
  const spec = [...teammateActions(actor), ...teammateMemoryActions(actor)].find(
    (candidate) => candidate.operation.name === operationName
  );
  if (!spec) {
    // `improvements.fix.accept` → `improvements`, for the refusal sentence.
    const domain = operationName.split(".")[0] ?? operationName;
    throw new OperationError("invalid_input", actionRefusal(domain));
  }
  const input = spec.operation.input.parse(rawInput);
  ctx.signal?.throwIfAborted();
  const result = await spec.operation.run(ctx, input);
  return {
    operation: spec.operation.name,
    domain: spec.domain,
    entities: spec.operation.entities(input, result),
    result,
  };
}

/**
 * The Capabilities a grant arms a Teammate with: every catalogued action of
 * the domain its ceiling reaches. A Member may grant a domain only when they
 * hold all of them (ADR-0028, "nobody hands on what they do not hold"),
 * because a Teammate acts with its grants, not with the invoker's Role.
 */
export function grantedCapabilities(domain: TeammateGrantDomain, ceiling: TeammateActor["ceiling"]): string[] {
  const specs = TEAMMATE_ACTION_CATALOG[domain] ?? [];
  const wanted = specs
    .map((spec) => spec.operation.capability as CapabilityRequirement)
    .filter((capability) => capability !== "member" && ceilingAllowsCapability(ceiling, capabilityTier(capability)));
  return [...new Set(wanted)];
}
