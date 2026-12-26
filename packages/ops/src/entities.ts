/**
 * A domain entity an admin mutation can touch (#620, moved here from
 * `apps/web` so operations can declare what they mutated without knowing
 * anything about routes). The web app owns the entity→path table that turns
 * these into `revalidatePath` calls; this package only ever *declares*.
 *
 * Kinds are atomic and composable: an operation reports every entity it
 * affected, and overlapping paths dedupe on the web side.
 */
export type MutatedEntity =
  | { kind: "exportSchedules" }
  | { kind: "assistantList" }
  /** One Assistant's config: the dashboard card and the whole editor layout. */
  | { kind: "assistant"; id: string }
  /** An Assistant's Flow list: the editor page that renders the router. */
  | { kind: "flows"; assistantId: string }
  /** Any Assistant-editor sub-resource (knowledge, skills, goals, publish). */
  | { kind: "assistantEditor"; assistantId: string }
  /** The org Help Desk directory. */
  | { kind: "helpDeskList" }
  /** One Help Desk's detail page (channels, ticketing). */
  | { kind: "helpDesk"; id: string }
  /** The AI/org settings page (budget, prompt, provider connections). */
  | { kind: "aiSettings" }
  /** Settings → Crawling: the Organization's own crawler accounts. */
  | { kind: "crawlerSettings" }
  /** The org members roster. */
  | { kind: "members" }
  /** Settings → Roles and every Role picker (#1164). */
  | { kind: "roles" }
  /** Organization identity shown in settings and the app shell. */
  | { kind: "organization" }
  | { kind: "applicationConnection"; id: string }
  /** The org API keys page (#618). */
  | { kind: "apiKeys" }
  /** The operational Alerts page. */
  | { kind: "alerts" }
  /** The Improvements Kanban. */
  | { kind: "improvementList" }
  /** One Improvement's detail page. */
  | { kind: "improvement"; id: string }
  /**
   * Every Improvement's page, for the Tasks it lists (ADR-0027): a Task write
   * that links, unlinks or settles one, when the Improvement it left is not in
   * the input.
   */
  | { kind: "improvementTasks" }
  /** The conversation Inbox. */
  | { kind: "inbox" }
  /** How Conversations are sorted. Not `inbox`: Insights does not read it. */
  | { kind: "inboxTriage" }
  /** One Contact: the list and its page. */
  | { kind: "contact"; id: string }
  /** The Organization's Quick Texts (#1085): their settings page. */
  | { kind: "quickTexts" }
  /** Settings → Trash. */
  | { kind: "trash" }
  | { kind: "webhookSettings" }
  | { kind: "mcpSettings" }
  | { kind: "businessHoursSettings" }
  /** The org-level Knowledge hub (PRD #726). */
  | { kind: "knowledgeHub" }
  /** The AI Teammates roster (#768). */
  | { kind: "teammateList" }
  /** One Teammate's page: its configuration and its chat. */
  | { kind: "teammate"; id: string }
  /** The Teammate channel roster: the channels beside the 1:1 threads (#778). */
  | { kind: "channelList" }
  /** One channel: its transcript and its roster. */
  | { kind: "channel"; id: string }
  /** The Projects directory (#771). */
  | { kind: "projectList" }
  /** One Project's page: its description and its decisions document. */
  | { kind: "project"; id: string }
  /**
   * The cross-Project task views (#1050): My Tasks, All tasks and the
   * Organization calendar and timeline, plus the sidebar's My Tasks badge.
   */
  | { kind: "taskList" }
  /** One Task's full page; its drawer lives on whatever view is open. */
  | { kind: "task"; id: string }
  /** The Organization's Labels, shown on every task view. */
  | { kind: "taskLabels" }
  /** The signed-in Member's own Notifications page and its badge (#1048). */
  | { kind: "myNotifications" }
  /** Eval: the dataset library, the run history and every run's dashboard. */
  | { kind: "evaluations" }
  /**
   * The signed-in Member's own memory document, in their settings. Not keyed
   * by member id: the page only ever renders the caller's own (#767, story 19),
   * so an id would be a second way to say the same thing.
   */
  | { kind: "myMemory" };

/** The editor of each Assistant in `ids`, in order. */
export const assistantEditors = (ids: readonly string[]): MutatedEntity[] =>
  ids.map((assistantId) => ({ kind: "assistantEditor", assistantId }));
