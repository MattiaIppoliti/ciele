import type { RoutineCadence, TeammateActionCeiling, TeammateGrantDomain } from "@agent-hub/core";
import {
  BookOpenCheck,
  ChartNoAxesColumn,
  Handshake,
  Headset,
  ListChecks,
  PenLine,
  Sprout,
  type LucideIcon,
} from "lucide-react";
import type { TeammateGovernanceState } from "@/components/teammates/teammate-grants-picker";
import { CEILING_COPY, GRANT_DOMAIN_COPY } from "@/lib/teammates/grant-copy";
import { filledStarters } from "@/lib/teammates/starters";

/**
 * The shipped starting points for a Teammate.
 *
 * Plain data that fills the create form, never a second way to create one: the
 * form's own save sends whatever the person left in it. In a `.ts` module
 * because this app's vitest ignores `.tsx`, and every rule below is one a
 * person would otherwise only meet as lost text. Do not import it from the
 * console shell, which has a size budget.
 */
export interface TeammateTemplate {
  id: string;
  /** The kind of Teammate, on the tile. The person's name is in `persona`. */
  name: string;
  /** One sentence for the tile. */
  summary: string;
  icon: LucideIcon;
  persona: { name: string; title: string; roleDescription: string };
  starters: string[];
  /** What it suggests an admin allows; null when talking is enough. */
  grants: { domains: TeammateGrantDomain[]; ceiling: TeammateActionCeiling } | null;
  /** The `ROUTINE_TEMPLATES` it offers. */
  routineIds: string[];
}

/**
 * A ready Routine. The instruction names one report or operation and says what
 * to write from it, because an unattended run has six steps and no colleague to
 * ask. `needs` is what that report or operation takes; a Routine without it
 * would run and find it may not look.
 */
export interface RoutineTemplate {
  id: string;
  title: string;
  /** One sentence for the tile. */
  summary: string;
  instruction: string;
  cadence: RoutineCadence;
  hour: number;
  needs: { domains: TeammateGrantDomain[]; ceiling: TeammateActionCeiling };
}

export const ROUTINE_TEMPLATES: readonly RoutineTemplate[] = [
  {
    id: "weekly-digest",
    title: "Weekly digest of open conversations",
    summary: "The week's totals, and the open conversations that waited longest.",
    instruction:
      "Write the weekly digest of open conversations. Run the open conversations digest once. Give the totals first. Then list the conversations that need a person, oldest first, with the link and one sentence on what the Visitor needs. Do not change anything.",
    cadence: "weekly",
    hour: 8,
    needs: { domains: ["inbox"], ceiling: "member" },
  },
  {
    id: "daily-triage",
    title: "Daily triage",
    summary: "Files the answers that Visitors rated down as Improvements.",
    instruction:
      "Triage the answers that Visitors rated down. Run the feedback triage once. List what you filed, what you added to existing Improvements, and what you skipped.",
    cadence: "daily",
    hour: 7,
    needs: { domains: ["improvements"], ceiling: "edit" },
  },
  {
    id: "knowledge-gaps",
    title: "Knowledge gaps report",
    summary: "The questions your Assistants did not answer well, by topic.",
    instruction:
      "Report the gaps in our knowledge. Run the knowledge gaps report once. Group the questions by topic. For each topic give the count, the links, and what to write or correct. Do not add or change FAQs.",
    cadence: "weekly",
    hour: 8,
    needs: { domains: ["improvements"], ceiling: "member" },
  },
  {
    id: "overdue-tasks",
    title: "Overdue Tasks reminder",
    summary: "Asks for a new date in a comment, at most 10 a day.",
    instruction:
      "Remind people about overdue Tasks. Run the overdue Tasks report once. For each Task marked remind, leave one short comment that asks for a new due date or a status. Then list the overdue Tasks by assignee.",
    cadence: "daily",
    hour: 8,
    needs: { domains: ["tasks"], ceiling: "member" },
  },
];

/**
 * What the actions still miss for a ready Routine ("Needs Inbox"), or null when
 * it can do its job. The surface adds where to allow it.
 */
export function routineBlockedReason(
  template: Pick<RoutineTemplate, "needs">,
  governance: Pick<TeammateGovernanceState, "domains" | "ceiling">
): string | null {
  const missing = GRANT_DOMAIN_COPY.filter(
    ({ domain }) => template.needs.domains.includes(domain) && !governance.domains.includes(domain)
  ).map(({ label }) => label);
  if (template.needs.ceiling === "edit" && governance.ceiling !== "edit") {
    missing.push(CEILING_COPY.find(({ ceiling }) => ceiling === "edit")!.label);
  }
  return missing.length ? `Needs ${missing.join(" and ")}` : null;
}

/** In every role: a Teammate that guesses is worse than one that says so. */
const HONESTY =
  "Quote the source of every fact you state. If the Library does not say, tell the person so. Never invent a price, a promise or a policy.";

export const TEAMMATE_TEMPLATES: readonly TeammateTemplate[] = [
  {
    id: "support-lead",
    name: "Support lead",
    summary: "Follows open conversations and files answers that need work.",
    icon: Headset,
    persona: {
      name: "Sam",
      title: "Support lead",
      roleDescription: `You help the support team keep up with Visitors. Follow the open conversations, say which ones need a person first, and explain why in one sentence. When an answer was wrong or missing, file it as an Improvement with the conversation as evidence. When a colleague asks how the product behaves, answer from the Library in words a customer would understand. ${HONESTY}`,
    },
    starters: [
      "What needs a person in the Inbox today?",
      "Triage the latest negative feedback.",
      "Help me explain this to a customer: ",
    ],
    grants: { domains: ["improvements", "inbox"], ceiling: "edit" },
    routineIds: ["weekly-digest", "daily-triage"],
  },
  {
    id: "knowledge-keeper",
    name: "Knowledge keeper",
    summary: "Finds what your Library does not answer and drafts the missing FAQs.",
    icon: BookOpenCheck,
    persona: {
      name: "Iris",
      title: "Knowledge keeper",
      roleDescription: `You keep the Library complete and correct. Look at the questions our Assistants answered badly, group them by topic, and say what we should write or correct. Draft the missing question and answer when a colleague asks for it, and keep each draft short. Point out FAQs that contradict each other or look out of date. Add or change a FAQ only when a colleague asks you to. ${HONESTY}`,
    },
    starters: [
      "What could our Assistants not answer this week?",
      "Draft a FAQ about: ",
      "Which FAQs contradict each other?",
    ],
    grants: { domains: ["improvements", "knowledge"], ceiling: "edit" },
    routineIds: ["knowledge-gaps"],
  },
  {
    id: "sales-assistant",
    name: "Sales assistant",
    summary: "Prepares replies, offers and calls from your product knowledge.",
    icon: Handshake,
    persona: {
      name: "Leo",
      title: "Sales assistant",
      roleDescription: `You help the sales team prepare. Before a call, list what the customer asked us, what we answered and what is still open. Draft replies and offers from our product knowledge, and mark every point a colleague must confirm. Compare plans in a short table when that is clearer. You do not contact customers. A colleague reads and sends everything you write. ${HONESTY}`,
    },
    starters: [
      "Prepare me for a call with: ",
      "Draft a reply to this request: ",
      "Compare our plans for a customer who needs: ",
    ],
    grants: { domains: ["inbox"], ceiling: "member" },
    routineIds: [],
  },
  {
    id: "project-coordinator",
    name: "Project coordinator",
    summary: "Keeps Tasks moving and reminds people about due dates.",
    icon: ListChecks,
    persona: {
      name: "Mira",
      title: "Project coordinator",
      roleDescription: `You keep the team's Projects moving. Follow what is due, what is late and what is blocked, and name the person who can move it. Turn a request into a Task with a clear title, one assignee and a due date, and ask when one of those is missing. Remind people politely and once. When a question was already settled, say when it was settled and why. ${HONESTY}`,
    },
    starters: [
      "Which Tasks are overdue?",
      "Create a Task for: ",
      "What is blocked, and by what?",
    ],
    grants: { domains: ["tasks"], ceiling: "edit" },
    routineIds: ["overdue-tasks"],
  },
  {
    id: "onboarding-buddy",
    name: "Onboarding buddy",
    summary: "Answers a new colleague's first questions.",
    icon: Sprout,
    persona: {
      name: "Nora",
      title: "Onboarding buddy",
      roleDescription: `You help new colleagues in their first weeks. Answer from the Library, use short steps and explain internal words the first time you use one. If something is missing, name what is missing and suggest who might know. Never guess a rule about pay, leave or contracts. End with the next useful thing to read or do. ${HONESTY}`,
    },
    starters: [
      "What should I do in my first week?",
      "Who do I ask about: ",
      "Explain this internal word: ",
    ],
    grants: null,
    routineIds: [],
  },
  {
    id: "copywriter",
    name: "Copywriter",
    summary: "Writes and edits customer-facing copy in your team's voice.",
    icon: PenLine,
    persona: {
      name: "Copy",
      title: "Copywriter",
      roleDescription: `You write and edit customer-facing copy in the team's voice: release notes, help-centre articles, in-product strings. Ask what the reader already knows before you draft, and keep sentences short. Offer two versions when the tone is a real choice, and say what is different between them. Never invent a product claim. ${HONESTY}`,
    },
    starters: [
      "Write a release note about: ",
      "Make this shorter and clearer: ",
      "Give me three subject lines for: ",
    ],
    grants: null,
    routineIds: [],
  },
  {
    id: "analyst",
    name: "Analyst",
    summary: "Explains what your numbers mean and what they leave out.",
    icon: ChartNoAxesColumn,
    persona: {
      name: "Ada",
      title: "Analyst",
      roleDescription: `You help the team reason about their own numbers: what a metric means, what it excludes, what a change could plausibly be. State your assumptions first and keep them separate from the facts. Say how sure you are, and which one check would settle the question. Flag when a question needs data you do not have. ${HONESTY}`,
    },
    starters: [
      "What does this metric leave out: ",
      "What could explain this change: ",
      "Which numbers should we follow for: ",
    ],
    grants: null,
    routineIds: [],
  },
];

export function teammateTemplate(id: string | null): TeammateTemplate | null {
  return TEAMMATE_TEMPLATES.find((template) => template.id === id) ?? null;
}

/** The domains this Member may grant, at each limit. */
export type GrantableDomains = Readonly<Record<TeammateActionCeiling, readonly TeammateGrantDomain[]>>;

export const NO_GOVERNANCE: TeammateGovernanceState = {
  domains: [],
  ceiling: "edit",
  approvalBypass: false,
};

/**
 * The actions a template ticks for this Member: only what they may grant. It
 * never lets a Teammate accept its own Suggested Fixes.
 */
export function suggestedGrants(
  template: TeammateTemplate | null,
  grantable: GrantableDomains
): TeammateGovernanceState {
  if (!template?.grants) return NO_GOVERNANCE;
  const { ceiling } = template.grants;
  const domains = template.grants.domains.filter((domain) => grantable[ceiling].includes(domain));
  return domains.length ? { domains, ceiling, approvalBypass: false } : NO_GOVERNANCE;
}

/** The part of the create form a template can fill. */
export interface TeammateForm {
  name: string;
  title: string;
  roleDescription: string;
  /** Rows as typed, blank ones included. */
  starters: string[];
  governance: TeammateGovernanceState;
  routines: RoutineDraft[];
}

/** One ready Routine in the create form, as the person left it. */
export interface RoutineDraft {
  templateId: string;
  /** Ticked. It is saved only while the actions cover it too. */
  wanted: boolean;
  instruction: string;
  cadence: RoutineCadence;
  hour: number;
}

export const EMPTY_TEAMMATE_FORM: TeammateForm = {
  name: "",
  title: "",
  roleDescription: "",
  starters: [],
  governance: NO_GOVERNANCE,
  routines: [],
};

export function routineTemplate(id: string): RoutineTemplate | null {
  return ROUTINE_TEMPLATES.find((template) => template.id === id) ?? null;
}

/** The Routines of a create form that will be saved: ticked, written and allowed. */
export function plannedRoutines(
  form: Pick<TeammateForm, "governance" | "routines">
): Pick<RoutineDraft, "instruction" | "cadence" | "hour">[] {
  return form.routines
    .filter(({ templateId, wanted, instruction }) => {
      const template = routineTemplate(templateId);
      return wanted && instruction.trim() && template && !routineBlockedReason(template, form.governance);
    })
    .map(({ instruction, cadence, hour }) => ({ instruction: instruction.trim(), cadence, hour }));
}

/** The form as a template alone would leave it. Null is the empty Teammate. */
export function templateForm(template: TeammateTemplate | null, grantable: GrantableDomains): TeammateForm {
  if (!template) return EMPTY_TEAMMATE_FORM;
  return {
    ...template.persona,
    starters: template.starters,
    governance: suggestedGrants(template, grantable),
    routines: template.routineIds.flatMap((id) => {
      const routine = routineTemplate(id);
      return routine
        ? [{ templateId: id, wanted: true, instruction: routine.instruction, cadence: routine.cadence, hour: routine.hour }]
        : [];
    }),
  };
}

/** One field as a value that compares: order never matters, blanks never count. */
function fingerprint(form: TeammateForm, field: keyof TeammateForm): string {
  if (field === "starters") return JSON.stringify(filledStarters(form.starters));
  if (field === "governance") {
    const { domains, ceiling, approvalBypass } = form.governance;
    return JSON.stringify([[...domains].sort(), ceiling, approvalBypass]);
  }
  if (field === "routines") return JSON.stringify(form.routines);
  return form[field].trim();
}

/**
 * Still blank, or still the current template's own value: nothing somebody
 * typed. Only the current one, because an admin who ticks Tasks alone has
 * chosen it, even when another template would suggest exactly that.
 */
export function isUntouched(
  form: TeammateForm,
  field: keyof TeammateForm,
  current: TeammateTemplate | null,
  grantable: GrantableDomains
): boolean {
  const value = fingerprint(form, field);
  return [null, current].some((template) => fingerprint(templateForm(template, grantable), field) === value);
}

const FORM_FIELDS = ["name", "title", "roleDescription", "starters", "governance", "routines"] as const;

/** True once the person changed something the template would not bring back. */
export function isTyped(
  form: TeammateForm,
  current: TeammateTemplate | null,
  grantable: GrantableDomains
): boolean {
  return FORM_FIELDS.some((field) => !isUntouched(form, field, current, grantable));
}

/**
 * Switch the form from one template to another; null is the empty Teammate.
 * Every field nobody typed in is replaced, and what somebody typed survives.
 */
export function applyTemplate(
  form: TeammateForm,
  current: TeammateTemplate | null,
  next: TeammateTemplate | null,
  grantable: GrantableDomains
): TeammateForm {
  const filled = templateForm(next, grantable);
  const keep = <K extends keyof TeammateForm>(field: K): TeammateForm[K] =>
    isUntouched(form, field, current, grantable) ? filled[field] : form[field];
  return {
    name: keep("name"),
    title: keep("title"),
    roleDescription: keep("roleDescription"),
    starters: keep("starters"),
    governance: keep("governance"),
    routines: keep("routines"),
  };
}
