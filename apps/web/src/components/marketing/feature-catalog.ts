import type { GlobalView } from "@/components/home/preview-model";
import {
  Archive,
  Bell,
  BookText,
  ChartLine,
  CircleHelp,
  FlaskConical,
  LayoutGrid,
  Lock,
  Bot,
  Plane,
  Terminal,
  Workflow,
  type LucideIcon,
} from "lucide-react";

/* One entry per feature the nav's Features group lists. Each becomes
   /features/<slug>: an eyebrow, a headline, and a picture of the surface it
   describes, either a live pane from the marketing dashboard mock (the five
   org-wide screens it already draws) or a purpose-built mock of the assistant
   editor section. Copy stays inside what ships today. */

export type FeatureShot =
  /** One of the five panes the home-page dashboard mock already renders. */
  | { kind: "pane"; view: GlobalView }
  /** A mock of an assistant-editor section, drawn in feature-mocks.tsx. */
  | {
      kind: "mock";
      mock:
        | "knowledge"
        | "flows"
        | "publishing"
        | "authentication"
        | "alerts"
        | "developers";
    }
  /** A Teammate chat playing a scripted turn on loop. Org-wide, not an
   *  assistant-editor section, so it lights the Teammates nav row. */
  | { kind: "teammates" };

export interface FeatureEntry {
  slug: string;
  /** Same icon the corresponding console navigation item uses. */
  icon: LucideIcon;
  /** Label in the nav, and the breadcrumb inside the screenshot. */
  label: string;
  /** Small line above the headline, the job this surface does. */
  eyebrow: string;
  headline: string;
  /** One or two sentences under the headline. Sits over the screenshot. */
  standfirst: string;
  shot: FeatureShot;
  /** Three supporting points, shown under the screenshot. */
  points: { title: string; body: string }[];
  /** Page <title>: says what the feature is to a reader who has only the
   *  search result, where the nav label alone means nothing. */
  metaTitle: string;
  /** Page description. */
  meta: string;
  /** An optional second act: another claim over another picture, a static
   *  mock, or the widget preview playing its scripted conversation on loop. */
  coda?: {
    eyebrow: string;
    headline: string;
    body: string;
    mock: "kanban" | "preview" | "group";
  };
}

export const FEATURES: FeatureEntry[] = [
  {
    slug: "assistants",
    icon: LayoutGrid,
    label: "Assistants",
    eyebrow: "One place",
    headline: "Every assistant in one dashboard",
    standfirst:
      "Create an assistant, give it a name and a job, and edit it beside a live preview of the widget your visitors will see.",
    shot: { kind: "pane", view: "Assistants" },
    metaTitle: "Build and manage AI assistants | Ciele",
    meta: "Create, edit and duplicate the assistants your organization runs, each with its own knowledge, flows and channels.",
    points: [
      {
        title: "As many as you need",
        body: "Run one assistant per audience, customers, staff, new joiners, each with its own knowledge, tone and escalation routes. Duplicate one to start the next.",
      },
      {
        title: "Edited beside its preview",
        body: "Every setting is applied to a live widget next to the form, so you see the welcome message, quick replies and colors exactly as a visitor will.",
      },
      {
        title: "Answers in your voice",
        body: "An answering style guide, a disclaimer and starter buttons shape how the assistant opens a conversation and how it phrases what it knows.",
      },
    ],
    coda: {
      eyebrow: "The live preview",
      headline: "Watch it answer while you edit",
      body: "The editor's preview runs the whole turn in front of you: the flow it matched, the sources it read, the API it queried and the answer it streamed, before any visitor sees it.",
      mock: "preview",
    },
  },
  {
    slug: "teammates",
    icon: Bot,
    label: "Teammates",
    eyebrow: "Inside the company",
    headline: "AI Teammates who read what you read",
    standfirst:
      "A Teammate is an AI colleague your people talk to in the console. It answers from the knowledge you give it, and it can do the work it has been granted.",
    shot: { kind: "teammates" },
    metaTitle: "Internal AI teammates for your team | Ciele",
    meta: "AI colleagues your team chats with in the console, scoped to the knowledge you choose and the actions you grant.",
    points: [
      {
        title: "Internal by construction",
        body: "A conversation belongs to an assistant or to a Teammate, never both. Your team's chat cannot land in the Inbox or count toward the Insights your visitors move, because the schema will not hold it there.",
      },
      {
        title: "Granted, not assumed",
        body: "A Teammate does nothing until you grant it a domain, and the absence of a grant is a refusal rather than a default. Each one sits under a ceiling you set, and that ceiling stops at publishing. Administering the organization is not a rung on the ladder.",
      },
      {
        title: "It remembers three things",
        body: "What you told it about how you work, what it has learned doing the job, and the project it is attached to. All three go into every turn whole, because the top few sentences of your own conventions is a worse input than none.",
      },
    ],
    coda: {
      eyebrow: "A room, not an inbox",
      headline: "Name two, and two answer",
      body: "A Teammate is not a private assistant each person keeps to themselves. Put several in a group, name the ones you want with @, and they each answer the one message from their own knowledge, on their own reply, under their own face. Nobody who was not named says anything, and a single message is capped at ten replies so a room cannot talk to itself.",
      mock: "group",
    },
  },
  {
    slug: "knowledge",
    icon: BookText,
    label: "Knowledge",
    eyebrow: "Grounding",
    headline: "Answers from your own content",
    standfirst:
      "Point an assistant at your websites, the tools your team already works in, your files and your FAQs. It answers from those, and cites the source behind every claim.",
    shot: { kind: "mock", mock: "knowledge" },
    metaTitle: "AI answers from your knowledge base | Ciele",
    meta: "Crawl websites, connect SharePoint, Confluence, Salesforce, ServiceNow and more, upload files and curate FAQs. Assistants answer from your organization's content and cite the source.",
    points: [
      {
        title: "Crawled and kept current",
        body: "Add a site and it is crawled, chunked and re-crawled on a schedule. Filters decide which sections are in scope; login-protected pages and linked files can come along.",
      },
      {
        title: "The tools you already work in",
        body: "Connect SharePoint, Confluence, Notion, Salesforce, ServiceNow, Zendesk, Slack, Google Drive and others, and import what you choose: published articles, named channels, one folder. The connection runs on the account that authorised it, so an assistant never reaches further than the person who connected it could.",
      },
      {
        title: "Files and curated FAQs",
        body: "Upload documents, or write question-and-answer pairs when you want an exact reply. Import FAQs in bulk from a CSV and export them the same way.",
      },
      {
        title: "Every answer traceable",
        body: "Retrieval resolves to a concept and the source it came from, so a reviewer can open the page behind any sentence the assistant wrote.",
      },
    ],
  },
  {
    slug: "flows",
    icon: Workflow,
    label: "Flows",
    eyebrow: "Routing",
    headline: "Decide what happens, turn by turn",
    standfirst:
      "Flows are the router. Intent classification picks the one that matches, then its actions run in order, no guessing what the model will do.",
    shot: { kind: "mock", mock: "flows" },
    metaTitle: "AI chatbot flows and routing | Ciele",
    meta: "Route each conversation through an ordered list of flows, with verbatim messages, retrieval, API calls, escalation and handover as actions.",
    points: [
      {
        title: "Triggered by more than a message",
        body: "A flow can fire on a message, on page load, after a dwell time, or when the chat opens. Proactive triggers deliver a notification without calling the model at all.",
      },
      {
        title: "Conditions before classification",
        body: "URL and schedule conditions are hard gates: a flow that should only run on the pricing pages, or only during office hours, never even enters the classifier.",
      },
      {
        title: "Actions you compose",
        body: "Send a verbatim message, search knowledge with citations, call an API, email someone, open an iframe, flag an improvement or hand over to a help desk, in the order you set.",
      },
    ],
  },
  {
    slug: "help-desks",
    icon: CircleHelp,
    label: "Help desks",
    eyebrow: "Escalation",
    headline: "A way through to a human",
    standfirst:
      "When the assistant cannot answer, it offers the right desk, with the channel, the form and the opening hours you configured.",
    shot: { kind: "pane", view: "Help Desks" },
    metaTitle: "AI to human help desk escalation | Ciele",
    meta: "Organization-level help desks with email, phone, live chat, ticketing and API channels, each with its own form and availability.",
    points: [
      {
        title: "Channels per desk",
        body: "Email, phone, live chat, an external link, a ticket in your service desk, or an API endpoint. Each channel carries its own name, the label a visitor actually taps.",
      },
      {
        title: "Forms that arrive filled in",
        body: "Build the form field by field, and attach the chat summary or the full transcript, so whoever picks it up already has the context.",
      },
      {
        title: "Open when you are",
        body: "Set weekly hours and special dates per channel. Outside them the desk steps back rather than promising a reply nobody will send.",
      },
    ],
  },
  {
    slug: "publishing",
    icon: Plane,
    label: "Publishing",
    eyebrow: "Distribution",
    headline: "One assistant, every channel",
    standfirst:
      "Publish to your website as a floating launcher, open it as a side panel, or embed it in a page. Same assistant, one snippet each.",
    shot: { kind: "mock", mock: "publishing" },
    metaTitle: "Embed an AI chat widget on your website | Ciele",
    meta: "Publish an assistant to your website as a floating launcher, a side panel or an iframe embed, from one snippet per channel.",
    points: [
      {
        title: "Copy one snippet",
        body: "Each channel gives you the exact markup to paste, a script for the launcher, an iframe for an in-page embed, already carrying the assistant's id.",
      },
      {
        title: "Publishing is a snapshot",
        body: "What visitors get is the published version, not your draft. Keep editing; the widget changes when you publish again.",
      },
      {
        title: "Native wherever it lands",
        body: "Colors, launcher icon, corner, size and typography are yours to set, so the widget reads as part of the page rather than a bolted-on box.",
      },
    ],
  },
  {
    slug: "inbox",
    icon: Archive,
    label: "Inbox",
    eyebrow: "Review",
    headline: "Read what your assistants said",
    standfirst:
      "Every conversation, end to end: which flow handled each turn, which sources the answer cited, and how the visitor rated it.",
    shot: { kind: "pane", view: "Inbox" },
    metaTitle: "AI conversation inbox and transcripts | Ciele",
    meta: "Review every conversation with workflow markers, citations, ratings, session context and escalation status.",
    points: [
      {
        title: "The whole turn, not the summary",
        body: "Workflow markers show which flow answered; sources sit under the answer; tool calls and their results are inspectable where the runtime used them.",
      },
      {
        title: "Session context beside it",
        body: "Launch URL, browser, language and location sit in the side rail, enough to understand why an answer landed the way it did.",
      },
      {
        title: "Take it with you",
        body: "Export a single transcript as a PDF, or the full message-level record as JSON when someone needs the data rather than the reading.",
      },
    ],
  },
  {
    slug: "improvements",
    icon: FlaskConical,
    label: "Improvements",
    eyebrow: "Quality",
    headline: "Bad answers become tracked work",
    standfirst:
      "Flag an answer from the Inbox, or let an escalation raise one for you. Each item lands on a board with an owner and a priority.",
    shot: { kind: "pane", view: "Improvements" },
    metaTitle: "Improve AI answer quality | Ciele",
    meta: "A board for answer quality: items raised from the Inbox or automatically on escalation, triaged with owners and priorities.",
    points: [
      {
        title: "Raised where you noticed it",
        body: "Flag the answer while you are reading it and the item keeps the message, its sources and the link back to the conversation.",
      },
      {
        title: "Raised for you on escalation",
        body: "When a desk has auto-generate switched on, the last AI answer before a visitor asked for a human becomes an item, the moments most worth fixing.",
      },
      {
        title: "Triaged like any other work",
        body: "Lanes, priorities, tags, assignees and occurrence counts, so the answer ten people hit gets fixed before the one that happened once.",
      },
    ],
    coda: {
      eyebrow: "On the card",
      headline: "Every item keeps its context",
      body: "Status, priority and owner sit on the card, and the answer that raised it travels with it, from flagged to done, without losing the conversation behind it.",
      mock: "kanban",
    },
  },
  {
    slug: "insights",
    icon: ChartLine,
    label: "Insights",
    eyebrow: "Measurement",
    headline: "Know how the answers are landing",
    standfirst:
      "Resolution rate, ratings, escalations, languages and volume, over any window, filtered to the assistants you care about.",
    shot: { kind: "pane", view: "Insights" },
    metaTitle: "AI assistant analytics | Ciele",
    meta: "Track resolution rate, answer ratings, escalations, languages and conversation volume across your assistants.",
    points: [
      {
        title: "The numbers that decide something",
        body: "Resolution rate and ratings tell you whether to change an answer; escalations and volume tell you where the pressure is.",
      },
      {
        title: "Counted honestly",
        body: "A conversation that only received a proactive notification is not counted as an answered question. Notifications are their own number.",
      },
      {
        title: "Out of the dashboard",
        body: "Export the underlying rows when the reporting has to happen somewhere else.",
      },
    ],
    coda: {
      eyebrow: "From number to fix",
      headline: "A rating is the start of the work",
      body: "Every metric here points at conversations, and a bad one becomes a card on the Improvements board, status, priority, owner, and the answer that caused it.",
      mock: "kanban",
    },
  },
  {
    slug: "authentication",
    icon: Lock,
    label: "Authentication",
    eyebrow: "Identity",
    headline: "Answers for a known visitor",
    standfirst:
      "Put the chat behind your own sign-in, from Microsoft Entra ID to Okta or Google Workspace, and let the assistant work from a verified identity instead of a typed one.",
    shot: { kind: "mock", mock: "authentication" },
    metaTitle: "SSO for your AI chat widget | Ciele",
    meta: "Require sign-in with Entra ID, Okta, Auth0, Google Workspace or Clerk before the chat starts, and send a verified identity claim to your own API so each visitor gets their own data.",
    points: [
      {
        title: "Sign in first",
        body: "Connect Microsoft Entra ID, Okta, Auth0, Google Workspace, Clerk or another OpenID Connect provider once for the organization. An assistant that requires it asks the visitor to sign in before the chat starts.",
      },
      {
        title: "A claim the token proves",
        body: "Choose email or username as the identity claim and Ciele reads it from the signed token. An API integration can send it on, so each signed-in visitor gets only their own data.",
      },
      {
        title: "Remembered, if you switch it on",
        body: "Long-term memory carries durable facts into a signed-in visitor's later conversations. It is off by default, and the visitor can read and delete what was kept.",
      },
    ],
  },
  {
    slug: "alerts",
    icon: Bell,
    label: "Alerts",
    eyebrow: "Operations",
    headline: "You hear when something breaks",
    standfirst:
      "An integration whose credentials stop working raises an alert, and clears it once the connection recovers. No silent decay.",
    shot: { kind: "mock", mock: "alerts" },
    metaTitle: "AI assistant integration alerts | Ciele",
    meta: "Operational alerts for integrations that stop working, resolved automatically when the connection recovers.",
    points: [
      {
        title: "Raised by the system",
        body: "A crawl that fails, a credential that expires, the platform notices and files it, rather than leaving the assistant to answer from stale knowledge.",
      },
      {
        title: "Cleared by the fix",
        body: "When the next run succeeds the alert resolves itself. The ones left standing are the ones that still need a person.",
      },
      {
        title: "Visible from anywhere",
        body: "The count sits in the sidebar, so an unhealthy integration is not something you have to go looking for.",
      },
    ],
  },
  {
    slug: "developers",
    icon: Terminal,
    label: "Developers",
    eyebrow: "API, CLI, MCP",
    headline: "Run Ciele from your own tools and agents",
    standfirst:
      "One operations layer behind three doors: a REST API, the ciele command line, and an MCP server your coding agent connects to. A call passes the same role check as the console button it mirrors.",
    shot: { kind: "mock", mock: "developers" },
    metaTitle: "AI assistant API, CLI and MCP server | Ciele",
    meta: "The Ciele API, the ciele CLI and the MCP server: manage assistants, flows, knowledge and more from a script or an AI agent, under the same role checks as the console.",
    points: [
      {
        title: "One implementation, three doors",
        body: "A console button and an API call execute the same operation, with the same role check. The API covers assistants, flows, knowledge, publishing, the Inbox, help desks, teammates, tasks, members and roles, and the CLI and the MCP server call that same API. A few actions stay in the console on purpose, such as uploading an avatar or posting in a Teammate channel.",
      },
      {
        title: "Snippets on the page you are already on",
        body: "Open the developer panel on a screen that has API operations and it shows them as CLI, cURL and MCP calls, with the ids in front of you already filled in.",
      },
      {
        title: "Your agent connects in one line",
        body: "Point Claude Code, Cursor or any MCP client at the hosted endpoint with an organization API key. Coarse tools rather than one per endpoint, so the agent picks the right one.",
      },
    ],
    coda: {
      eyebrow: "Scoped by the key, not by trust",
      headline: "A key can only do what its role allows",
      body: "An API key is capped at the role of whoever minted it, and every call re-checks that role in the operations layer. Publishing and organization administration need the roles that carry them. A read-only MCP server refuses a write before the request leaves the process.",
      mock: "preview",
    },
  },
];

export function findFeature(slug: string): FeatureEntry | undefined {
  return FEATURES.find((feature) => feature.slug === slug);
}
