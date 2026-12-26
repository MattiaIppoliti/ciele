import { marketingMetadata } from "@/lib/marketing/seo";
import { MarketingHero } from "@/components/marketing/marketing-hero";

type ReleaseBlock =
  | { type: "p"; text: string }
  | { type: "h3"; text: string }
  | { type: "ul"; items: string[] };

type Release = {
  id: string;
  title: string;
  date: string;
  dateTime: string;
  blocks: ReleaseBlock[];
};

export const metadata = marketingMetadata({
  title: "Change Log | Ciele",
  description: "See what’s new in Ciele, release by release.",
  path: "/change-log",
});

/* One entry per minor version. The releases are cut by a nightly job, so a
   minor often has several patch tags a day apart: its entry carries the newest
   patch's number and date, and says which patches it covers. Only what a person
   using Ciele can see goes here; a release that changed nothing visible says so
   in one line and is still listed, because a gap reads as a missing release. */
const RELEASES: Release[] = [
  {
    id: "1-10-2",
    title: "1.10.2",
    date: "December 25, 2026",
    dateTime: "2026-12-25",
    blocks: [
      { type: "p", text: "The 1.10 releases, 1.10.0 to 1.10.2, make the console quicker to open and plainer to read." },
      {
        type: "ul",
        items: [
          "Console and site pages open without waiting on a loading skeleton.",
          "The chat widget tells a Visitor when a message could not be answered, where it used to show an empty reply.",
          "Settings shows the tabs that your Role can open.",
          "Labels that were cut off or hidden in the console are readable, and error messages use plain words.",
          "A knowledge refresh that fails to index keeps the version that was already live.",
          "The cookie banner names the site of a self-hosted deployment.",
        ],
      },
    ],
  },
  {
    id: "1-9-0",
    title: "1.9.0",
    date: "November 6, 2026",
    dateTime: "2026-11-06",
    blocks: [
      {
        type: "ul",
        items: [
          "Build custom Roles from granular capabilities, and edit the built-in Roles or reset them to their defaults.",
          "Give a Member a different Role on one Assistant.",
          "Use the new built-in Data Viewer Role for people who only read Insights.",
          "Manage Roles through the API, CLI, and MCP server.",
        ],
      },
    ],
  },
  {
    id: "1-8-0",
    title: "1.8.0",
    date: "November 5, 2026",
    dateTime: "2026-11-05",
    blocks: [
      {
        type: "ul",
        items: [
          "Limit a Member to the Assistants you select.",
          "Set how long Conversations, messages, Improvements, and audit records are kept, in a new Data retention tab.",
          "Read the audit log as a table with filters, and through the API, CLI, and MCP server.",
          "Move an Improvement through Triage, Fix, Validate, and Resolved, and filter the board by priority, assignee, Project, or Assistant.",
          "Teammates keep long conversations and long Skills within the model's limits.",
          "Right-click a row to change its attributes.",
        ],
      },
    ],
  },
  {
    id: "1-7-1",
    title: "1.7.1",
    date: "October 27, 2026",
    dateTime: "2026-10-27",
    blocks: [
      { type: "p", text: "The 1.7 releases, 1.7.0 and 1.7.1, bring people into the conversation and connect Ciele to more of the tools around it." },
      { type: "h3", text: "Inbox and Help Desks" },
      {
        type: "ul",
        items: [
          "Take over a live Conversation from the Inbox and reply as a person, with Quick Texts in the reply box.",
          "Add a Live operator channel with a waiting queue, operators for each desk, and an Available or Away status.",
          "File a Salesforce Case or a ServiceNow record from the Create a ticket channel.",
          "Attach an AI-written chat summary to an escalation.",
          "Use the new built-in Support Agent Role for people who answer Visitors.",
        ],
      },
      { type: "h3", text: "Knowledge and Assistants" },
      {
        type: "ul",
        items: [
          "Mark Documents as reviewed, restore an earlier version of a FAQ, and check a new FAQ for duplicates.",
          "Export an Assistant as a bundle and import it as a new Assistant.",
          "Share one set of business hours and holidays across Help Desk channels and Flows.",
        ],
      },
      { type: "h3", text: "Integrations and operations" },
      {
        type: "ul",
        items: [
          "Connect reviewed remote MCP servers to Teammates and Assistants.",
          "Send signed webhooks when something happens in your Organization.",
          "Create and update Salesforce Cases from a Flow.",
          "Schedule Insights exports and send them to Members.",
        ],
      },
    ],
  },
  {
    id: "1-6-0",
    title: "1.6.0",
    date: "October 25, 2026",
    dateTime: "2026-10-25",
    blocks: [
      {
        type: "ul",
        items: [
          "Maintenance release, with no change to what you see in the console, the widget, or the API.",
        ],
      },
    ],
  },
  {
    id: "1-5-0",
    title: "1.5.0",
    date: "October 24, 2026",
    dateTime: "2026-10-24",
    blocks: [
      {
        type: "ul",
        items: [
          "Maintenance release, with no change to what you see in the console, the widget, or the API.",
        ],
      },
    ],
  },
  {
    id: "1-4-0",
    title: "1.4.0",
    date: "October 22, 2026",
    dateTime: "2026-10-22",
    blocks: [
      { type: "p", text: "Ciele 1.4 adds Projects and Tasks, so the work around your assistants lives beside them." },
      {
        type: "ul",
        items: [
          "Plan work in Projects and Tasks, with List, Board, Table, Calendar, and Timeline views and Saved Views.",
          "Comment on a Task with mentions and reactions, attach files, and follow updates in Notifications.",
          "Reach Tasks from the API, the CLI, the MCP server, and the Teammates you grant them to.",
          "Mask personal data before a model reads it, with the new PII masking Guardrail.",
          "Move around the console with keyboard shortcuts, and search Tasks and Projects in Find.",
          "Invite several people in one step, and compare what each Role can do in a matrix.",
          "Start a Teammate chat from a new composer with drafts, a Teammate picker, and History.",
        ],
      },
    ],
  },
  {
    id: "1-3-0",
    title: "1.3.0",
    date: "October 18, 2026",
    dateTime: "2026-10-18",
    blocks: [
      {
        type: "ul",
        items: [
          "Copy a step in a Flow. The copy has its own settings.",
          "See the availability of each published Assistant in Observability.",
          "Fixed clearing the priority of an Improvement.",
        ],
      },
    ],
  },
  {
    id: "1-2-2",
    title: "1.2.2",
    date: "October 8, 2026",
    dateTime: "2026-10-08",
    blocks: [
      { type: "p", text: "This entry covers 1.2.0 to 1.2.2." },
      {
        type: "ul",
        items: [
          "Give a Teammate its own browser, workspace files, and terminal. An admin switches each one on.",
          "Browse the public component library that the console is built from.",
          "Swipe a row to triage it in the Inbox and in chat lists, and use a full-screen menu on phones and tablets.",
        ],
      },
    ],
  },
  {
    id: "1-1-8",
    title: "1.1.8",
    date: "October 4, 2026",
    dateTime: "2026-10-04",
    blocks: [
      { type: "p", text: "This entry covers 1.1.0 to 1.1.8." },
      {
        type: "ul",
        items: [
          "Chat with Ciele AI, the AI layer of your whole Organization, from a new Chat sidebar.",
          "Find pages, Assistants, and Conversations in a new palette with previews and filters.",
          "Work in a redesigned console shell, with Settings in a dialog and filters in the top bar.",
          "Delete an API key after you revoke it.",
          "Approve a Teammate action again when its first run failed.",
        ],
      },
    ],
  },
  {
    id: "1-0-7",
    title: "1.0.7",
    date: "September 29, 2026",
    dateTime: "2026-09-29",
    blocks: [
      { type: "p", text: "This entry covers the releases after 1.0.6, up to 1.0.7." },
      { type: "h3", text: "Assistants and Knowledge" },
      {
        type: "ul",
        items: [
          "Add Guardrails that check a Visitor message before any Flow runs.",
          "Give an Assistant a voice mode, with microphone input and spoken answers.",
          "Let Visitors practise with interactive study exercises.",
          "Upload PowerPoint and Excel files as Knowledge.",
          "Crawl a website with no page limit, and follow the progress of a crawl.",
          "Knowledge search reranks its results before the Assistant answers.",
        ],
      },
      { type: "h3", text: "Insights and models" },
      {
        type: "ul",
        items: [
          "Follow spend, latency, and answer accuracy in the new Costs and Observability dashboards.",
          "Create exports as CSV, JSON, or XLSX.",
          "Compare two or three models on your own dataset in Eval.",
          "Use AI Gateway as a model source, and choose the source for each model.",
        ],
      },
      { type: "h3", text: "Developers" },
      {
        type: "ul",
        items: [
          "Search Knowledge and ask a published Assistant from the API, CLI, and MCP server.",
          "Read the complete OpenAPI reference in the documentation.",
          "Share a filtered view of the Inbox, Improvements, or Insights by its link.",
          "Rotate the encryption key of a self-hosted deployment.",
        ],
      },
    ],
  },
  {
    id: "1-0-6",
    title: "1.0.6",
    date: "September 23, 2026",
    dateTime: "2026-09-23",
    blocks: [
      { type: "p", text: "This release expanded Knowledge, AI Teammates, and the tools teams use to run assistants." },
      { type: "h3", text: "Knowledge" },
      {
        type: "ul",
        items: [
          "Browse a source through its documents, summaries, and extracted content.",
          "Review and manage assistant memories from the Knowledge area.",
          "Add spreadsheet-shaped knowledge tables and inspect their records.",
        ],
      },
      { type: "h3", text: "Assistants and Flows" },
      {
        type: "ul",
        items: [
          "Configure AI Teammates with their own conversations, groups, and knowledge scope.",
          "Use tools, Skills, mentions, and file attachments in teammate conversations.",
          "Build Flows in a visual canvas, with an AI flow builder and HTTP triggers.",
          "Improve answer checks with pre-flight routing, verification, and clearer Insights.",
        ],
      },
      { type: "h3", text: "Integrations and operations" },
      {
        type: "ul",
        items: [
          "Connect published Assistants to Slack with organization provider credentials.",
          "Track usage by spender and add credit packs.",
          "Configure organization-owned crawl credentials and follow same-site redirects.",
          "Use expanded API, CLI, and MCP coverage for Flows and Teammates.",
        ],
      },
    ],
  },
  {
    id: "1-0-2",
    title: "1.0.2",
    date: "September 2, 2026",
    dateTime: "2026-09-02",
    blocks: [
      {
        type: "ul",
        items: [
          "Added Teammates and the Library to the interactive product preview.",
          "Improved console responsiveness and completed a security hardening review.",
        ],
      },
    ],
  },
  {
    id: "1-0-1",
    title: "1.0.1",
    date: "September 1, 2026",
    dateTime: "2026-09-01",
    blocks: [
      {
        type: "ul",
        items: [
          "Fixed Library hydration so the page remains stable after navigation.",
          "Added recovery for browser tabs that have been open while the app updated.",
          "Refreshed product documentation and marketing pages to match the current product.",
        ],
      },
    ],
  },
  {
    id: "1-0-0",
    title: "1.0.0",
    date: "August 29, 2026",
    dateTime: "2026-08-29",
    blocks: [
      {
        type: "p",
        text: "Ciele 1.0 introduced the core assistant workspace. Teams can configure assistants, connect knowledge, route conversations with Flows, test changes in Preview, publish a chat widget, and review conversations and outcomes.",
      },
      {
        type: "p",
        text: "The first release also included Help Desks, organization settings, and the self-hosted edition.",
      },
    ],
  },
];

function ReleaseContent({ block }: { block: ReleaseBlock }) {
  if (block.type === "h3") {
    return (
      <h3 className="text-foreground pt-2 text-sm font-semibold">{block.text}</h3>
    );
  }
  if (block.type === "ul") {
    return (
      <ul className="text-muted-foreground list-disc space-y-2 pl-4 text-sm leading-relaxed marker:text-primary/60">
        {block.items.map((item) => (
          <li key={item}>{item}</li>
        ))}
      </ul>
    );
  }
  return (
    <p className="text-muted-foreground text-sm leading-relaxed">{block.text}</p>
  );
}

export default function ChangeLogPage() {
  return (
    <main className="relative px-4 pb-20 pt-28 sm:px-8 sm:pt-36 lg:px-12">
      <div className="mx-auto w-full max-w-3xl">
        <MarketingHero eyebrow="Product updates" title="Change Log">
          <p className="text-muted-foreground mt-6 text-base leading-relaxed">
            A clear record of what’s new in Ciele. Follow product updates across
            Knowledge, Assistants, Flows, and the tools around them.
          </p>
        </MarketingHero>

        <ol aria-label="Release history" className="changelog">
          {RELEASES.map((release, index) => (
            <li key={release.id} id={release.id} className="changelog-item">
              <span aria-hidden="true" className="changelog-line" />
              <span
                aria-hidden="true"
                className={`changelog-indicator ${index === 0 ? "changelog-latest" : "changelog-past"}`}
              >
                <span className="changelog-check" />
              </span>

              <div className="changelog-heading">
                <h2 className="text-foreground text-sm font-semibold">
                  Ciele {release.title}
                </h2>
                <span className="changelog-badge">
                  {index === 0 ? "Latest release" : "Released"}
                </span>
                <time
                  dateTime={release.dateTime}
                  className="text-muted-foreground text-xs sm:ml-auto"
                >
                  {release.date}
                </time>
              </div>

              <details open className="changelog-card shadow-light">
                <summary className="changelog-summary press-text">
                  <span className="flex items-center gap-2">
                    <span aria-hidden="true" className="changelog-avatar text-2xs">
                      C
                    </span>
                    <span className="text-muted-foreground text-xs font-medium">
                      Ciele team
                    </span>
                    <span className="sr-only">
                      — Release notes for Ciele {release.title}
                    </span>
                  </span>
                  <span aria-hidden="true" className="changelog-chevron" />
                </summary>
                <div className="changelog-content">
                  {release.blocks.map((block, blockIndex) => (
                    <ReleaseContent key={blockIndex} block={block} />
                  ))}
                </div>
              </details>
            </li>
          ))}
        </ol>
      </div>
    </main>
  );
}
