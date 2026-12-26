/* Pure model behind the marketing hero's live dashboard mock (see
   app-preview.tsx). No React, no DOM, just the mock data, the idle
   view-cycling reducer, and the chart math, so all of it is unit-testable
   through the node vitest harness (preview-model.test.ts). The pane
   components (preview-panes.tsx) and the shell (app-preview.tsx) are thin
   renderers over these values. */

import type { TaskPriority, TaskStatus, WorkColor } from "@agent-hub/core";
import { IMPROVEMENT_WORKFLOW } from "@agent-hub/core";

/* ---------------------------------------------------------------- */
/* Views + idle cycling                                              */
/* ---------------------------------------------------------------- */

/* Every sidebar row that is not decorative has a pane behind it, in sidebar
   order. The sidebar casts a clicked label to this type, so a label missing
   here has no entry in GLOBAL_PANES and the mock renders `undefined` (React
   #130). preview-nav.test.ts pins the two lists together. */
export const GLOBAL_VIEWS = [
  "Dashboard",
  "Assistants",
  "Help Desks",
  "Inbox",
  "Contacts",
  "Teammates",
  "Library",
  "Improvements",
  "Insights",
  "Eval",
  "My Tasks",
  "Notifications",
  "Projects",
  "All tasks",
] as const;

export type GlobalView = (typeof GLOBAL_VIEWS)[number];

export type View =
  | { kind: "global"; label: GlobalView }
  | { kind: "setup"; slug: string };

/* Idle showcase step: advance to the next global view, wrapping around.
   From a setup view (or anywhere non-global) it resumes at the first global
   view. Pure so the cadence logic can be tested without a timer. */
export function nextView(current: View): View {
  const index =
    current.kind === "global" ? GLOBAL_VIEWS.indexOf(current.label) : -1;
  return {
    kind: "global",
    label: GLOBAL_VIEWS[(index + 1) % GLOBAL_VIEWS.length],
  };
}

/* ---------------------------------------------------------------- */
/* Assistants                                                        */
/* ---------------------------------------------------------------- */

export type PreviewAssistant = {
  title: string;
  nickname: string;
  description: string;
  id: string;
  wide?: boolean;
};

export const ASSISTANTS: PreviewAssistant[] = [
  {
    title: "Acme Helpdesk",
    nickname: "Ace",
    description:
      "Front-line IT assistant for Acme employees, resolves access issues, password resets and software questions straight from the internal knowledge base.",
    id: "aK3mPqR7xT2w",
    wide: true,
  },
  {
    title: "HR Buddy",
    nickname: "Hera",
    description:
      "Answers people-ops questions about benefits, leave policies and payroll dates, escalating sensitive cases to the People team.",
    id: "bN8sWvY4jL9c",
  },
  {
    title: "Sales Copilot",
    nickname: "Ping",
    description:
      "Helps prospects compare Acme plans, pricing and integrations, and books demos with the right account executive.",
    id: "cQ5tZxU1mH6d",
  },
  {
    title: "Onboarding Guide",
    nickname: "Scout",
    description:
      "Walks new hires through their first 30 days, accounts, tools, required training and who to ask for what.",
    id: "dR2vAyE9nJ4f",
  },
  {
    title: "Docs Navigator",
    nickname: "Codex",
    description:
      "Surfaces answers from Acme's product documentation and changelogs, with citations back to the source pages.",
    id: "eS7wBzI3kM8g",
  },
  {
    title: "Acme Intranet",
    nickname: "Atlas",
    description:
      "Answers questions from Acme's intranet, company news, internal policies, org charts and workplace services.",
    id: "fT4xCzO6pN1h",
  },
];

/* ---------------------------------------------------------------- */
/* Help Desks                                                        */
/* ---------------------------------------------------------------- */

export const HELP_DESKS = [
  {
    name: "IT Support",
    description:
      "Access issues, software troubleshooting, network support and guidance on Acme's internal digital tools.",
  },
  {
    name: "People Support",
    description:
      "Workplace questions, wellbeing resources and confidential routes to the right internal team.",
  },
  {
    name: "Billing",
    description:
      "Invoices, payment methods, plan changes, refunds and account-specific billing questions.",
  },
  {
    name: "Onboarding",
    description:
      "Setup, requirements, timelines and launch steps for new customers and partners.",
  },
];

/* ---------------------------------------------------------------- */
/* Inbox                                                             */
/* ---------------------------------------------------------------- */

export const CONVERSATIONS = [
  {
    who: "Jordan Miller",
    initials: "JM",
    snippet: "How do I reset my VPN passphrase from home?",
    topic: "IT Knowledge Base",
    date: "17 Jul 2026",
    active: true,
  },
  {
    who: "Visitor",
    initials: "V",
    snippet: "What's the difference between the Team and Scale plans?",
    topic: "Plans and prices",
    date: "17 Jul 2026",
  },
  {
    who: "Lin Chen",
    initials: "LC",
    snippet: "When is the payroll cutoff this month?",
    topic: "People handbook",
    date: "17 Jul 2026",
  },
  {
    who: "Visitor",
    initials: "V",
    snippet: "Does the API support webhooks for order events?",
    topic: "Acme Docs",
    date: "16 Jul 2026",
  },
  {
    who: "Sara Novak",
    initials: "SN",
    snippet: "Which trainings are mandatory in my first week?",
    topic: "Acme Intranet",
    date: "16 Jul 2026",
  },
  {
    who: "Visitor",
    initials: "V",
    snippet: "Can I change the billing address on an invoice?",
    topic: "Plans and prices",
    date: "16 Jul 2026",
  },
  {
    who: "Omar Haddad",
    initials: "OH",
    snippet: "My laptop does not see the office printer.",
    topic: "IT Knowledge Base",
    date: "15 Jul 2026",
  },
];

/** The right rail beside the open Conversation: [label, value] per card. */
export const CONVERSATION_DETAILS: { title: string; fields: [string, string][] }[] = [
  {
    title: "Conversation details",
    fields: [
      ["Assistant", "Acme Helpdesk"],
      ["Collection", "IT Knowledge Base"],
      ["Timestamp", "17 Jul 2026 12:41"],
      ["Conversation ID", "conv-4821"],
    ],
  },
  {
    title: "Session",
    fields: [
      ["Launch URL", "help.acme.com"],
      ["OS", "Windows"],
      ["Browser", "Google Chrome"],
      ["Language", "en-GB"],
      ["City", "London"],
      ["Resolution", "1920x1080"],
    ],
  },
  { title: "Escalation", fields: [["Status", "Not escalated"]] },
];

/* ---------------------------------------------------------------- */
/* Dashboard                                                         */
/* ---------------------------------------------------------------- */

export const DASHBOARD_CARDS = [
  { title: "Waiting for a person", value: "2", rows: ["VPN passphrase reset", "Refund for order 1042"] },
  { title: "My Tasks", value: "3", rows: ["Write the launch brief", "Review the pricing page"] },
  { title: "Alerts", value: "1", rows: ["Acme Docs could not be crawled"] },
  { title: "Improvements", value: "5", rows: ["2 in triage", "3 being fixed or checked"] },
];

/* ---------------------------------------------------------------- */
/* Contacts                                                          */
/* ---------------------------------------------------------------- */

export const CONTACTS = [
  { name: "Jordan Miller", email: "j.miller@acme.com", conversations: 6, lastSeen: "Today" },
  { name: "Lin Chen", email: "l.chen@acme.com", conversations: 3, lastSeen: "Today" },
  { name: "Sara Novak", email: "s.novak@acme.com", conversations: 4, lastSeen: "Today" },
  { name: "Omar Haddad", email: "omar@northwind.example", conversations: 2, lastSeen: "Yesterday" },
  { name: "Elena Fischer", email: "elena@brightlab.example", conversations: 1, lastSeen: "2 days ago" },
];

/* ---------------------------------------------------------------- */
/* Teammates, one group chat                                        */
/* ---------------------------------------------------------------- */

/* `seed` feeds the same generated-avatar helper the console uses
   (`@/lib/avatar`, Squishmoji), so everybody has a stable drawn face. */
export type ChatPerson = {
  id: string;
  name: string;
  seed: string;
  /** Teammates only: their name is followed by "AI" and their face moves. */
  ai?: boolean;
};

export const CHAT_PEOPLE: ChatPerson[] = [
  { id: "alex", name: "Alex Carter", seed: "alex.carter@acme.com" },
  { id: "priya", name: "Priya Nair", seed: "priya.nair@acme.com" },
  { id: "tomas", name: "Tomás Reyes", seed: "tomas.reyes@acme.com" },
  { id: "juno", name: "Juno", seed: "juno-chief-of-staff", ai: true },
  { id: "sable", name: "Sable", seed: "sable-release-writer", ai: true },
  { id: "milo", name: "Milo", seed: "milo-support-lead", ai: true },
];

export const CHAT_GROUPS = ["Launch week", "Customer feedback"];

/** The history below the groups: a folder per day, its conversations inside. */
export const CHAT_HISTORY = [
  { day: "Yesterday", with: "sable", title: "Draft the July changelog" },
  { day: "15 Jul 2026", with: "milo", title: "Which answers need fixing?" },
  { day: "14 Jul 2026", with: "juno", title: "What is due this week?" },
];

export type ChatMessage = {
  /** A CHAT_PEOPLE id. */
  from: string;
  time: string;
  text: string;
  /** The Teammate this message names with @. */
  mention?: string;
  /** Answers a Teammate gave under this message. */
  replies?: ChatMessage[];
};

export const CHAT_MESSAGES: ChatMessage[] = [
  {
    from: "alex",
    time: "Jul 17, 09:02 AM",
    mention: "juno",
    text: "how is the launch week release going overall?",
    replies: [
      {
        from: "juno",
        time: "Jul 17, 09:03 AM",
        text: "On track: 14 of 16 launch tasks are done. Still open: the pricing page copy, in legal review with Priya, and the status page banner, which ships tomorrow.",
      },
    ],
  },
  {
    from: "priya",
    time: "Jul 17, 09:10 AM",
    mention: "sable",
    text: "can you draft the release notes from the merged work?",
    replies: [
      {
        from: "sable",
        time: "Jul 17, 09:11 AM",
        text: "Draft ready: 9 changes grouped under Knowledge, Flows and Console. I left out the two that are not merged yet.",
      },
    ],
  },
];

export const CHAT_PROMPTS = ["Plan the product launch", "Review last week's feedback", "Who should handle this refund?"];

export function chatPerson(id: string): ChatPerson {
  const person = CHAT_PEOPLE.find((candidate) => candidate.id === id);
  if (!person) throw new Error(`Unknown chat person: ${id}`);
  return person;
}

/* ---------------------------------------------------------------- */
/* Library, the org-level knowledge hub                             */
/* ---------------------------------------------------------------- */

export const LIBRARY_TABS = [
  { label: "Websites", count: 3, live: true },
  { label: "Files", count: 12, live: true },
  { label: "Applications", count: 0, live: false },
  { label: "FAQs", count: 8, live: true },
];

export const LIBRARY_WEBSITES = [
  {
    name: "Acme Docs",
    url: "https://docs.acme.com",
    content: "20 Documents",
    assistant: "Docs Navigator",
    cited: 214,
    updated: "17 Jul 2026 09:12",
  },
  {
    name: "IT Knowledge Base",
    url: "https://help.acme.com",
    content: "48 Documents",
    assistant: "Acme Helpdesk",
    cited: 386,
    updated: "16 Jul 2026 18:30",
  },
  {
    name: "Acme Intranet",
    url: "https://intranet.acme.com",
    content: "112 Documents",
    assistant: "Acme Intranet",
    cited: 97,
    updated: "17 Jul 2026 07:55",
  },
];

/* ---------------------------------------------------------------- */
/* Improvements                                                      */
/* ---------------------------------------------------------------- */

export type PreviewImprovement = {
  id: string;
  title: string;
  tag: string;
  messages: number;
  date: string;
  priority: "high" | "medium" | "low";
  /** A CHAT_PEOPLE id. */
  assignee: string;
};

/* The lanes' tones are the console's own per-status colours. */
export const IMPROVEMENT_LANES: {
  label: string;
  hint: string;
  tone: string;
  items: PreviewImprovement[];
}[] = [
  {
    label: IMPROVEMENT_WORKFLOW.to_do.label,
    hint: "Review the flagged answers, describe the expected answer, and assign an owner.",
    tone: "bg-muted/50",
    items: [
      { id: "IMP-12", title: "Clarify VPN reset steps for external contractors", tag: "access", messages: 4, date: "17 Jul 2026", priority: "high", assignee: "tomas" },
      { id: "IMP-11", title: "Add a pricing FAQ for annual billing", tag: "pricing", messages: 2, date: "16 Jul 2026", priority: "high", assignee: "alex" },
    ],
  },
  {
    label: IMPROVEMENT_WORKFLOW.in_progress.label,
    hint: "Correct the knowledge, Flow, or instructions responsible for the answer gap.",
    tone: "bg-tone-blue text-tone-blue-ink border-tone-blue-ink/40",
    items: [
      { id: "IMP-9", title: "New answer for the parental leave policy update", tag: "people", messages: 3, date: "15 Jul 2026", priority: "medium", assignee: "priya" },
    ],
  },
  {
    label: IMPROVEMENT_WORKFLOW.in_review.label,
    hint: "Replay the original question in Preview, check its Sources, and confirm the customer widget uses the fix.",
    tone: "bg-tone-amber text-tone-amber-ink border-tone-amber-ink/40",
    items: [
      { id: "IMP-8", title: "Webhook payload examples for order events", tag: "api", messages: 5, date: "14 Jul 2026", priority: "low", assignee: "alex" },
      { id: "IMP-6", title: "Rewrite the day one checklist", tag: "onboarding", messages: 1, date: "12 Jul 2026", priority: "medium", assignee: "tomas" },
    ],
  },
  {
    label: IMPROVEMENT_WORKFLOW.done.label,
    hint: "The owner marked this answer gap resolved. This status is not an automated test or deployment result.",
    tone: "bg-tone-green text-tone-green-ink border-tone-green-ink/40",
    items: [
      { id: "IMP-5", title: "Shorten the refund instructions", tag: "refunds", messages: 2, date: "10 Jul 2026", priority: "medium", assignee: "priya" },
    ],
  },
];

export type ImprovementLane = (typeof IMPROVEMENT_LANES)[number];

/** Move one item to the end of another lane. A no-op returns the same array. */
export function moveImprovement(lanes: ImprovementLane[], id: string, to: string): ImprovementLane[] {
  const from = lanes.find((lane) => lane.items.some((item) => item.id === id));
  const item = from?.items.find((candidate) => candidate.id === id);
  if (!from || !item || from.label === to || !lanes.some((lane) => lane.label === to)) return lanes;
  return lanes.map((lane) => ({
    ...lane,
    items:
      lane.label === to ? [...lane.items, item] : lane.items.filter((candidate) => candidate.id !== id),
  }));
}

/* ---------------------------------------------------------------- */
/* Insights, the figures panel and two trends                       */
/* ---------------------------------------------------------------- */

export const STATS: { label: string; value: string; note?: string }[] = [
  { label: "AI resolution rate", value: "91%" },
  { label: "Answer rating", value: "94%", note: "412 positive and 26 negative" },
  { label: "Number of conversations", value: "1,284" },
  { label: "Escalated to human", value: "37" },
  { label: "Languages spoken", value: "9" },
  { label: "Number of AI answers", value: "2,965", note: "2,965 user messages" },
  { label: "Unique users", value: "846" },
  { label: "Avg. conversation time", value: "1 min 42 s", note: "From the start to the last message" },
];

export const TRENDS = [
  {
    label: "Average conversation time",
    value: "1 min 42 s",
    note: "From the conversation's start to its last message",
    ticks: ["2 min", "1 min 30 s", "1 min", "30 s"],
    points: [62, 70, 66, 78, 74, 84, 80, 72, 76, 88, 82, 85],
  },
  {
    label: "Questions per conversation",
    value: "2.3",
    note: "Messages the Visitor sent",
    ticks: ["3", "2.3", "1.5", "0.8"],
    points: [58, 54, 63, 60, 68, 64, 72, 78, 70, 74, 81, 77],
  },
];

export const TREND_BOX = { width: 320, height: 120 };

/** A line through 0 to 100 values across TREND_BOX, and the area under it. */
export function trendPaths(points: number[]): { line: string; area: string } {
  const { width, height } = TREND_BOX;
  const step = width / Math.max(1, points.length - 1);
  const line = points
    .map((value, i) => `${i ? "L" : "M"}${(i * step).toFixed(1)},${(height * (1 - value / 100)).toFixed(1)}`)
    .join(" ");
  return { line, area: `${line} L${width},${height} L0,${height} Z` };
}

/* ---------------------------------------------------------------- */
/* Eval                                                             */
/* ---------------------------------------------------------------- */

export const EVAL_RUNS = [
  { date: "17 Jul 2026 10:20", assistant: "Acme Helpdesk", dataset: "Common IT questions", stage: "Answer", models: 3, accuracy: "92%", cost: "€0.0412" },
  { date: "16 Jul 2026 16:05", assistant: "Sales Copilot", dataset: "Plan routing", stage: "Classifier", models: 2, accuracy: "96%", cost: "€0.0068" },
  { date: "14 Jul 2026 09:48", assistant: "Docs Navigator", dataset: "API search", stage: "Reranker", models: 2, accuracy: "89%", cost: "€0.0115" },
];

/* ---------------------------------------------------------------- */
/* Work: tasks, projects and notifications                          */
/* ---------------------------------------------------------------- */

export type PreviewProject = {
  name: string;
  key: string;
  description: string;
  icon: "globe" | "briefcase" | "rocket";
  color: WorkColor;
  status: string;
  /** Background and ink of the status pill, the console's tone for it. */
  statusTone: string;
  done: number;
  total: number;
  target: string;
  /** A CHAT_PEOPLE id. */
  lead: string;
  starred?: boolean;
};

export const PROJECTS: PreviewProject[] = [
  { name: "Partner program", key: "PAR", description: "Terms, onboarding and the portal for the first ten partners.", icon: "rocket", color: "purple", status: "In progress", statusTone: "bg-tone-blue text-tone-blue-ink", done: 8, total: 10, target: "2 Aug 2026", lead: "priya" },
  { name: "Support operations", key: "OPS", description: "How the help desk runs: rotas, macros and the escalation rules.", icon: "briefcase", color: "green", status: "Planning", statusTone: "bg-tone-gray text-tone-gray-ink", done: 1, total: 3, target: "18 Sep 2026", lead: "tomas" },
  { name: "Website relaunch", key: "WEB", description: "The new public site: content, design and the launch itself.", icon: "globe", color: "blue", status: "In progress", statusTone: "bg-tone-blue text-tone-blue-ink", done: 3, total: 5, target: "25 Jul 2026", lead: "alex", starred: true },
];

export type PreviewTask = {
  key: string;
  title: string;
  /** A PROJECTS key. */
  project: string;
  status: TaskStatus;
  priority: TaskPriority;
  /** A CHAT_PEOPLE id. */
  assignee: string;
  due?: { text: string; tone: string };
  label?: { name: string; dot: string };
};

const CONTENT = { name: "Content", dot: "bg-tone-amber-ink" };
const BUG = { name: "Bug", dot: "bg-tone-red-ink" };
const DESIGN = { name: "Design", dot: "bg-tone-purple-ink" };

export const TASKS: PreviewTask[] = [
  { key: "OPS-1", title: "Draft the weekend rota", project: "OPS", status: "to_do", priority: "medium", assignee: "tomas", due: { text: "22 Jul", tone: "" } },
  { key: "OPS-2", title: "Write the refund macro", project: "OPS", status: "in_progress", priority: "high", assignee: "priya", due: { text: "24 Jul", tone: "" }, label: CONTENT },
  { key: "OPS-3", title: "Agree the escalation rules", project: "OPS", status: "to_do", priority: "medium", assignee: "alex" },
  { key: "WEB-1", title: "Write the launch brief", project: "WEB", status: "in_progress", priority: "high", assignee: "alex", due: { text: "Today", tone: "text-tone-amber-ink" }, label: CONTENT },
  { key: "WEB-2", title: "Review the pricing page copy", project: "WEB", status: "in_review", priority: "medium", assignee: "priya", due: { text: "Tomorrow", tone: "text-tone-amber-ink" }, label: CONTENT },
  { key: "WEB-3", title: "Fix the broken footer links", project: "WEB", status: "to_do", priority: "urgent", assignee: "alex", due: { text: "15 Jul", tone: "text-tone-red-ink" }, label: BUG },
  { key: "WEB-4", title: "Design the new hero", project: "WEB", status: "done", priority: "medium", assignee: "tomas", due: { text: "12 Jul", tone: "text-muted-foreground" }, label: DESIGN },
  { key: "WEB-5", title: "Collect partner logos", project: "WEB", status: "backlog", priority: "low", assignee: "priya" },
];

/** My Tasks groups the signed-in Member's own tasks by when they are due. */
export const MY_TASK_GROUPS = [
  { label: "Overdue", keys: ["WEB-3"] },
  { label: "Today", keys: ["WEB-1"] },
  { label: "No due date", keys: ["OPS-3"] },
];

export const NOTIFICATIONS = [
  {
    day: "Today",
    items: [
      { who: "Priya Nair", initials: "PN", tone: "bg-tone-blue text-tone-blue-ink", what: "mentioned you on WEB-1", kind: "mention", title: "Write the launch brief", quote: "Can you add the launch date before Friday, @alex?", project: "WEB", ago: "27 min ago", unread: true },
      { who: "Tomás Reyes", initials: "TR", tone: "bg-tone-green text-tone-green-ink", what: "assigned you OPS-3", kind: "assigned", title: "Agree the escalation rules", project: "OPS", ago: "5 h ago", unread: true },
    ],
  },
  {
    day: "Yesterday",
    items: [
      { who: "Priya Nair", initials: "PN", tone: "bg-tone-blue text-tone-blue-ink", what: "changed the status of WEB-3", kind: "status", title: "Fix the broken footer links", project: "WEB", ago: "1 day ago", unread: false },
    ],
  },
] satisfies {
  day: string;
  items: { who: string; initials: string; tone: string; what: string; kind: "mention" | "assigned" | "status"; title: string; quote?: string; project: string; ago: string; unread: boolean }[];
}[];
