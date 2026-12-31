import type {
  BusinessHours,
  Concept,
  Conversation,
  ConversationTriage,
  Flow,
  FlowActionStep,
  FlowRunStep,
  ImprovementPriority,
  ImprovementStatus,
  MemberNotification,
  ResponseTargetKind,
  ProjectMeeting,
  Source,
  StoredMessage,
  StoredTurnTrace,
  SupportChannel,
  Teammate,
} from "@agent-hub/core";
import {
  AI_OPERATOR,
  DEFAULT_AI_DISCLAIMER,
  DEFAULT_FLOWS,
  NO_TRIAGE,
  TRASH_DAYS,
  chooseBranchPath,
  defaultChannelAvailability,
  defaultChannelConversationData,
  estimateCostEur,
  flowActionSteps,
  flowRunFailure,
  flowRunState,
  memberDisplayName,
  okfActor,
  responseTargetDue,
  stepRuns,
} from "@agent-hub/core";

import type { MockStore } from "./mock";
import { snapshotForTrash } from "./mock-trash";
import { CUSTOMERS, HISTORY_DAYS, TEAMMATES_DAYS, seededRandom } from "./public-demo-history";
import { seedPublicDemoLedger } from "./public-demo-ledger";

/**
 * The invented company behind the public demo (`NEXT_PUBLIC_CIELE_DEMO=1`):
 * Acme, which sells order software and the barcode scanners that go with it.
 *
 * Two rules. **Every id is fixed**, because the demo runs on several server
 * processes at once and each seeds its own store: a link made by one has to
 * open on another. And **the scripted answers quote these rows**
 * (`apps/web/src/lib/demo/scripts.ts`), so a number changed here is changed
 * there too; `scripts.test.ts` compares the two.
 *
 * Dates move with the day the store is built, contracts aside.
 *
 * And one figure has one origin: what Insights, Costs, Observability and Usage
 * count comes from the Conversations here (`public-demo-ledger.ts`), so two
 * pages can never tell two stories.
 */

/** Whether this process is the public demo. The web app's twin is `lib/demo/mode.ts`. */
export function isPublicDemoStore(): boolean {
  return process.env.NEXT_PUBLIC_CIELE_DEMO === "1" && !process.env.NEXT_PUBLIC_SUPABASE_URL;
}

const SUPPORT = "Vrp47KxooVPk";
const TEAM = "GlQMYjuZ6xcO";
const MODEL = { modelProvider: "google" as const, modelId: "gemini-3.5-flash" };
const HOUR = 3_600_000;
const SUPPORT_HOURS = "hours-support";
const SCANNER_CHECK = "Is the light blue now? If not, charge the scanner for 10 minutes and hold the trigger again.";

const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

export function seedPublicDemo(store: MockStore, org: string, member: string): void {
  seedAssistants(store, org);
  seedKnowledge(store, org, member);
  seedHelpDesks(store, org);
  seedPeople(store, member);
  seedGovernance(store, org, member);
  seedInbox(store);
  seedImprovements(store, org, member);
  seedTeammates(store, org, member);
  seedChannels(store, org, member);
  seedExtras(store, org, member);
  seedTrash(store, org, member);
  seedApplications(store, org, member);
  seedMeetings(store, org, member);
  seedWorkHistory(store, org, member);
  seedPastProjects(store, org, member);
  seedInboxWork(store, org, member);
  seedContacts(store, org);
  seedEmail(store, org);
  seedFlowRuns(store, org);
  seedExports(store, org, member);
  seedNotifications(store, org, member);
  // Last: spend, turns and verdicts are counted from the rows above.
  seedPublicDemoLedger(store, org, { support: SUPPORT, team: TEAM });
}

// ---------------------------------------------------------------------------
// Assistants and Flows

function seedAssistants(store: MockStore, org: string) {
  const at = ago(24 * (HISTORY_DAYS + 2));
  const base = {
    organizationId: org,
    ...MODEL,
    allowedDomains: [],
    answeringStyle: "Short, friendly answers in plain English. Give the next step when there is one.",
    simplifiedThinking: false,
    chatLauncherEnabled: true,
    aiDisclaimer: DEFAULT_AI_DISCLAIMER,
    tools: {},
    requireSignIn: false,
    createdAt: at,
    updatedAt: ago(51),
  };
  store.assistants.set(SUPPORT, {
    ...base,
    id: SUPPORT,
    title: "Acme Support",
    nickname: "Acme Support",
    description: "Answers customers on the Acme website: accounts, plans, orders and scanner deliveries.",
    welcomeMessage: "Hi! I can help with your account, your plan and your scanner deliveries. What do you need?",
    suggestedQuestions: ["How do I reset my password?", "What does the Business plan include?", "Talk to a person"],
    style: { brandColor: "#2563eb", position: "right" },
    helpDeskSettings: {
      aiRecommended: true,
      contactButtonLabel: "Contact support",
      selectedIds: ["desk-support", "desk-sales"],
    },
    quickReplies: [],
    satisfactionSurvey: true,
  });
  store.assistants.set(TEAM, {
    ...base,
    id: TEAM,
    title: "Acme Team Guide",
    nickname: "Team Guide",
    description: "Helps people who work at Acme: time off, equipment, expenses and the support handbook.",
    welcomeMessage: "Hi! Ask me about working at Acme.",
    suggestedQuestions: ["How many days off do I have?", "How do I claim an expense?", "How do I get a new laptop?"],
    style: { brandColor: "#0f766e", position: "right" },
    helpDeskSettings: { aiRecommended: true, contactButtonLabel: "Ask the office", selectedIds: ["desk-support"] },
    quickReplies: [],
    createdAt: ago(24 * 9),
    updatedAt: ago(20.5),
  });

  /** Every step names its own settings, so a Branch and its Paths read as the builder saves them. */
  const inSteps = (steps: FlowActionStep[]) => ({ actions: steps.map((step) => step.action), actionSettings: { steps } });
  type Spec = Partial<Flow> & Pick<Flow, "name" | "description" | "actions">;
  const own: Spec[] = [
    {
      name: "Plans and prices",
      description: "The customer asks what a plan includes, what it costs, or how to change plan",
      actions: ["search_knowledge", "follow_up_questions"],
      actionSettings: {
        search_knowledge: { searchGuidelines: "Prefer the current price list over older pages." },
        follow_up_questions: { mode: "manual", questions: ["How do I change plan?", "Is there a yearly discount?"] },
      },
    },
    {
      name: "Delivery status",
      description: "The customer asks where a scanner order is, or says a delivery is late",
      ...inSteps([
        { id: "delivery-answer", action: "search_knowledge", settings: { search_knowledge: { searchGuidelines: "Give the delivery promise first." } } },
        { id: "delivery-track", action: "show_button", settings: { show_button: { label: "Track my order", type: "external_link", url: "https://acme.example/orders" } } },
        {
          id: "delivery-hours", action: "branch",
          settings: {
            branch: {
              paths: [{ id: "open", label: "Support is open", rules: [{ id: "rule-open", kind: "business_hours", businessHoursId: SUPPORT_HOURS, match: "open" }] }],
            },
          },
        },
        {
          id: "delivery-person", action: "show_button", path: { branchId: "delivery-hours", pathId: "open" },
          settings: { show_button: { label: "Ask a person", type: "help_desk", helpDeskId: "desk-support" } },
        },
        {
          id: "delivery-closed", action: "custom_message", path: { branchId: "delivery-hours", pathId: "else" }, settings: {},
          customMessage: "Our support team is closed now. Leave your email with Contact support and we reply when we open.",
        },
      ]),
    },
    {
      name: "Scanner setup",
      description: "The customer wants to connect a scanner, or a scanner does not connect",
      ...inSteps([
        { id: "scanner-answer", action: "search_knowledge", settings: { search_knowledge: {} } },
        { id: "scanner-wait", action: "wait", settings: { wait: { amount: 10, unit: "minutes" } } },
        { id: "scanner-check", action: "custom_message", settings: {}, customMessage: SCANNER_CHECK },
      ]),
    },
    {
      name: "Late reply alert",
      description: "Tells the support lead when a customer waits too long for a person",
      trigger: "internal_event",
      triggerSettings: { internalEvent: { type: "response_target.missed" } },
      actions: ["send_email"],
      actionSettings: { send_email: { to: "support-lead@acme.example" } },
    },
  ];
  const builtIn = DEFAULT_FLOWS.filter((flow) => flow.name !== "Socratic flow").map((flow) => ({
    ...flow,
    ...(flow.name === "Human Help Needed" ? { enabled: true, actions: ["suggest_help_desk" as const] } : {}),
    ...(flow.isDefault ? { actions: ["search_knowledge" as const] } : {}),
  }));
  for (const assistantId of [SUPPORT, TEAM]) {
    const specs = [
      ...builtIn.filter((flow) => !flow.isDefault),
      ...(assistantId === SUPPORT ? own : []),
      ...builtIn.filter((flow) => flow.isDefault),
    ];
    specs.forEach((spec, position) => {
      const id = `flow-${assistantId === SUPPORT ? "support" : "team"}-${slug(spec.name)}`;
      store.flows.set(id, {
        assistantId,
        builtIn: false,
        enabled: true,
        trigger: "message",
        triggerSettings: {},
        conditionLogic: "any",
        conditions: [],
        actionSettings: {},
        customMessage: "",
        isDefault: false,
        ...spec,
        id,
        position,
      });
    });
  }
}

const slug = (text: string) => text.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");

// ---------------------------------------------------------------------------
// Knowledge

/** [slug, title, body] of each article in the help centre. */
const ARTICLES = [
  ["reset-your-password", "Reset your password", "Open the sign in page and choose Forgot password. Enter your work email and we send a reset link, which works for 30 minutes. If your company signs in with single sign on, ask your own IT team: Acme does not hold that password."],
  ["plans", "Plans and prices", "Starter costs €12 per seat a month, for up to 10 seats and one warehouse, with a support reply on the next working day. Business costs €30 per seat a month and adds unlimited warehouses, single sign on, the API and support replies within 4 hours. Enterprise adds a named contact and a 99.9% uptime agreement; the price is agreed with sales."],
  ["change-plan", "Change your plan", "An account owner opens Settings, then Billing, and chooses Change plan. An upgrade starts at once and is charged for the days left in the period. A downgrade starts at the next renewal."],
  ["delivery-times", "Scanner delivery times", "Scanners arrive in 5 working days inside the EU. When a delivery is late, we refund the shipping cost and send a new date the same day."],
  ["refunds", "Refunds", "A first payment can be refunded in full for 30 days. Scanners can be returned within 30 days of delivery, unused and in their box."],
  ["connect-a-scanner", "Connect a scanner", "Hold the trigger for 5 seconds until the light turns blue, then choose Add scanner in the Acme app and scan the code on the screen."],
] as const;

const DOCUMENTS = [
  ["src-northwind", "Northwind contract.pdf", "Customer: Northwind. Plan: Business, 120 seats. Price: €43,200 a year, billed quarterly at €10,800. Term: March 1, 2026 to February 29, 2028. Renewal: automatic for 12 months unless cancelled 60 days before the end. Contact: operations team at Northwind."],
  ["src-blue-harbor", "Blue Harbor contract.pdf", "Customer: Blue Harbor. Plan: Business, 40 seats. Price: €14,400 a year, billed quarterly at €3,600. Term: June 1, 2026 to May 31, 2027. Renewal: automatic for 12 months unless cancelled 30 days before the end. Includes 24 barcode scanners."],
  ["src-invoices", "Invoice list.xlsx", "Northwind: Q1 to Q3 invoices of €10,800 each, all paid. Blue Harbor: invoice INV-2071 of €3,600, open, not yet due. Fern and Co: invoice INV-2068 of €1,080, open, 12 days overdue."],
  ["src-handbook", "Support handbook.docx", "Reply to every customer within 4 working hours. Escalate a refund above €500 to the support lead. A late delivery gets an apology, the new date and a shipping refund. Requests about security or a stopped warehouse are urgent."],
] as const;

const FAQS = [
  ["faq-free-trial", "Is there a free trial?", "Yes. Every plan starts with 14 free days and no card is needed."],
  ["faq-export", "Can I export my orders?", "Yes. Open Orders, choose Export and pick CSV or Excel. The file arrives by email within a few minutes."],
  ["faq-warranty", "How long is the scanner warranty?", "Scanners have a two year warranty. We replace a faulty one within 3 working days."],
] as const;

/**
 * No search in the demo reads a vector, but a passage without one is reported
 * as "missing embeddings" with a Re-embed button that a visitor cannot use.
 */
const SAMPLE_EMBEDDING = [0];

function knowledgeWriters(store: MockStore, at: string) {
  const addSource = (id: string, collectionId: string, name: string, kind: Source["kind"], assistants: string[], more: Partial<Source> = {}) => {
    store.sources.set(id, {
      id, collectionId, name, kind, status: "ready", error: "", config: {}, recrawlSchedule: "never",
      lastCrawledAt: null, originalObjectPath: null, activeGenerationId: `gen-${id}`, createdAt: at, updatedAt: at, ...more,
    });
    for (const assistantId of assistants) {
      store.assistantSources.set(`${assistantId}:${id}`, { assistantId, sourceId: id, directAccess: false, createdAt: at });
    }
  };
  const addConcept = (id: string, collectionId: string, sourceId: string, path: string, frontmatter: Concept["frontmatter"], body: string) => {
    store.concepts.set(id, {
      id, collectionId, sourceId, generationId: `gen-${sourceId}`, path, frontmatter, body,
      excluded: false, recrawlSchedule: null, createdAt: at,
      // The first sentence, so a Document opens with a summary and not with "Summary unavailable".
      summary: body.split(/(?<=\.) /)[0]!, summaryGenerated: { by: okfActor.process("document-summary"), at },
    });
    store.chunks.set(`chunk-${id}`, {
      id: `chunk-${id}`, conceptId: id, collectionId, sourceId, content: `${frontmatter.title}\n\n${body}`, embedding: SAMPLE_EMBEDDING,
    });
  };
  return { addSource, addConcept };
}

function seedKnowledge(store: MockStore, org: string, member: string) {
  const at = ago(24 * HISTORY_DAYS);
  const { addSource, addConcept } = knowledgeWriters(store, at);
  const collections = [
    [`org-library-${org}`, "Knowledge Library", "Organization-wide knowledge added from the Knowledge hub"],
    ["col-help", "Help center", "The public help articles and the FAQs"],
    ["col-contracts", "Contracts and billing", "Customer contracts and the invoice list"],
    ["col-handbook", "Team handbook", "How the team works: support rules, time off, expenses and equipment"],
  ] as const;
  for (const [id, name, description] of collections) {
    store.collections.set(id, { id, organizationId: org, name, description, createdAt: at });
  }

  addSource("src-help", "col-help", "Acme help center", "website", [SUPPORT, TEAM], {
    config: { url: "https://help.acme.example" }, recrawlSchedule: "weekly", lastCrawledAt: ago(30),
  });
  for (const [path, title, body] of ARTICLES) {
    const url = `https://help.acme.example/${path}`;
    addConcept(`concept-${path}`, "col-help", "src-help", `web/${path}.md`, {
      type: "Web Page", title, description: url, resource: url,
      generated: { by: okfActor.process("website-crawl"), at },
      sources: [{ id: path, resource: url, title }],
    }, body);
  }
  for (const [id, name, body] of DOCUMENTS) {
    const handbook = id === "src-handbook";
    const collectionId = handbook ? "col-handbook" : "col-contracts";
    addSource(id, collectionId, name, "file", handbook ? [TEAM] : []);
    addConcept(`concept-${id.slice(4)}`, collectionId, id, `${slug(name)}.md`, {
      type: "Document", title: name, description: `Imported from file source "${name}"`,
      generated: { by: okfActor.process("okf-ingest-passthrough"), at },
      sources: [{ id: slug(name), resource: `file source "${name}"`, title: name }],
    }, body);
  }
  for (const [id, question, answer] of FAQS) {
    addSource(`src-${id}`, "col-help", question, "faq", [SUPPORT]);
    addConcept(`concept-${id}`, "col-help", `src-${id}`, `faq/${id}.md`, {
      type: "FAQ", title: question, description: answer,
      generated: { by: okfActor.human(member), at }, verified: [{ by: okfActor.human(member), at }],
    }, answer);
  }
}

// ---------------------------------------------------------------------------
// Help desks

function seedHelpDesks(store: MockStore, org: string) {
  const at = ago(24 * (HISTORY_DAYS + 1));
  const desks = [
    ["desk-support", "Customer support", "Helps customers with their account, orders, scanner deliveries, invoices and refunds. Ask this desk when a delivery is late, a scanner is faulty, a warehouse has stopped or a payment looks wrong. The team replies within 4 working hours."],
    ["desk-sales", "Sales", "Helps new and current customers choose a plan and agree a contract. Ask this desk about Enterprise prices, extra seats, a renewal, a change of contract or a demo for a team. Sales replies within one working day."],
  ] as const;
  for (const [id, name, description] of desks) {
    store.helpDesks.set(id, {
      id, organizationId: org, name, description, autoGenerateImprovements: id === "desk-support",
      ticketingIntegration: null, ticketingTarget: null, createdAt: at, updatedAt: at,
      // The handbook's 4 working hours to reply, and two working days to finish.
      ...(id === "desk-support" ? { firstReplyTargetMinutes: 240, solveTargetMinutes: 960, targetBusinessHoursId: SUPPORT_HOURS } : {}),
    });
  }
  const base = {
    enabled: true, conversationData: defaultChannelConversationData(), availability: defaultChannelAvailability(),
    createdAt: at, updatedAt: at,
  };
  const field = (id: string, type: "user_email" | "short_text" | "long_text", label: string) => ({
    id, type, label, required: true, showInForm: true, ...(type === "user_email" ? { useAsReplyTo: true } : {}),
  });
  const channels: SupportChannel[] = [
    {
      ...base, id: "ch-support-email", helpDeskId: "desk-support", kind: "email", name: "Send us an email", position: 0,
      config: { destinationEmail: "support@acme.example" }, formTitle: "How can we help?",
      form: [field("f-email", "user_email", "Email"), field("f-subject", "short_text", "Subject"), field("f-text", "long_text", "Description")],
      confirmationMessage: "Thanks! We reply within 4 working hours. This is a demo, so nothing was sent.",
    },
    {
      ...base, id: "ch-support-phone", helpDeskId: "desk-support", kind: "phone", name: "Call us", position: 1,
      config: { phoneNumber: "+44 20 7946 0123", phoneCountry: "GB" }, formTitle: "", form: [], confirmationMessage: "",
    },
    {
      // Offered in the Widget only while an operator is Available, and here nobody is.
      ...base, id: "ch-support-live", helpDeskId: "desk-support", kind: "live_operator", name: "Chat with a person", position: 2,
      config: { waitTimeoutMinutes: 10 }, formTitle: "", form: [field("f-email", "user_email", "Email")], confirmationMessage: "",
    },
    {
      ...base, id: "ch-sales-email", helpDeskId: "desk-sales", kind: "email", name: "Write to sales", position: 0,
      config: { destinationEmail: "sales@acme.example" }, formTitle: "Tell us about your team",
      form: [field("f-email", "user_email", "Email"), field("f-text", "long_text", "Message")],
      confirmationMessage: "Thanks! Sales replies within one working day. This is a demo, so nothing was sent.",
    },
  ];
  for (const channel of channels) store.supportChannels.set(channel.id, channel);
  for (const [i, memberId] of ["u-martina", "u-andrea", "demo-user"].entries()) {
    store.helpDeskOperators.set(`op-${i}`, {
      id: `op-${i}`, organizationId: org, helpDeskId: "desk-support", memberId, capacity: 3, createdAt: at, updatedAt: at,
    });
  }
}

// ---------------------------------------------------------------------------
// Inbox

type Topic = "password" | "delivery" | "plans" | "refund" | "scanner" | "export";

const TOPICS: Record<Topic, { question: string; answer: string; concept: string; title: string; source: string; sourceId: string; flow: string }> = {
  password: { question: "How do I reset my password?", answer: "Open the sign in page and choose **Forgot password**. We email you a reset link that works for 30 minutes.", concept: "concept-reset-your-password", title: "Reset your password", source: "Acme help center", sourceId: "src-help", flow: "Default behavior" },
  delivery: { question: "My scanners have not arrived. When will they be here?", answer: "Scanners usually arrive within 5 working days. If yours are late, we refund the shipping cost and send you a new date the same day.", concept: "concept-delivery-times", title: "Scanner delivery times", source: "Acme help center", sourceId: "src-help", flow: "Delivery status" },
  plans: { question: "What does the Business plan include?", answer: "Business costs €30 per seat a month. It adds unlimited warehouses, single sign on, the API and support replies within 4 hours.", concept: "concept-plans", title: "Plans and prices", source: "Acme help center", sourceId: "src-help", flow: "Plans and prices" },
  refund: { question: "Can I get a refund after 30 days?", answer: "A first payment can be refunded in full for 30 days. I could not find a rule for later requests, so a person should check yours.", concept: "concept-refunds", title: "Refunds", source: "Acme help center", sourceId: "src-help", flow: "Default behavior" },
  scanner: { question: "How do I connect a new scanner?", answer: "Hold the trigger for 5 seconds until the light turns blue, then choose **Add scanner** in the app and scan the code on the screen.", concept: "concept-connect-a-scanner", title: "Connect a scanner", source: "Acme help center", sourceId: "src-help", flow: "Scanner setup" },
  export: { question: "Can I export my orders to Excel?", answer: "Yes. Open **Orders**, choose **Export** and pick CSV or Excel. The file arrives by email within a few minutes.", concept: "concept-faq-export", title: "Can I export my orders?", source: "Can I export my orders?", sourceId: "src-faq-export", flow: "Default behavior" },
};

/** Other words for the same question: two visitors seldom write the same line. */
const ALSO_ASKED: Record<Topic, readonly string[]> = {
  password: ["I forgot my password. What now?", "I cannot sign in, my password does not work.", "Where can I change my password?"],
  delivery: ["My order is late. Can you give me the new date?", "How long does a scanner order take?", "I ordered 6 scanners last week. Where are they?"],
  plans: ["How much is Business for 15 people?", "Which plan has single sign on?", "Do I need Business to add a second warehouse?"],
  refund: ["We want to cancel. Do we get our money back?", "Can I return two scanners we do not need?", "How do refunds work?"],
  scanner: ["The scanner does not connect to the app.", "The light on my scanner stays red. What do I do?", "How do I add a second scanner?"],
  export: ["How do I download my order list?", "I need last month's orders as a CSV file.", "Can I get my orders in a spreadsheet?"],
};

/** What a visitor asks next, and the answer from the same help center. */
const NEXT_QUESTION: Record<Topic, readonly [question: string, answer: string]> = {
  password: ["We use single sign on. Is it the same for us?", "No. With single sign on your company holds the password, so ask your own IT team."],
  delivery: ["And if they do not arrive by then?", "Then we refund the shipping cost and send you a new date the same day."],
  plans: ["Can I change plan in the middle of the month?", "Yes. An upgrade starts at once and you pay for the days left in the period. A downgrade starts at the next renewal."],
  refund: ["Does the box have to be unopened?", "The scanners must be unused and in their box. You have 30 days from the delivery."],
  scanner: ["The light is blue now. Where is Add scanner?", "In the Acme app. Choose **Add scanner** and scan the code on the screen."],
  export: ["Does it include the orders of last year?", "I could not find a limit on the dates in our help pages. Pick the period before you export and check the file."],
};

/** The devices people write from, and the page they had open. */
const DEVICES = [
  ["Windows", "Google Chrome", "1920x1080"], ["macOS", "Safari", "1512x982"], ["Windows", "Microsoft Edge", "1536x864"],
  ["iOS", "Safari", "390x844"], ["Android", "Google Chrome", "412x915"], ["macOS", "Google Chrome", "1728x1117"], ["Windows", "Firefox", "1920x1200"],
] as const;
const PAGE: Record<Topic, string> = { password: "login", delivery: "orders", plans: "pricing", refund: "support", scanner: "support/scanners", export: "orders" };

/** [topic, hours ago, name, city, rating, escalated] of one visitor chat. */
type Chat = [Topic, number, string | null, string, -1 | 0 | 1, boolean];

/** The past week, written by hand. */
const WEEK: readonly Chat[] = [
  ["delivery", 2, "Blue Harbor team", "Rotterdam", -1, true],
  ["password", 5, null, "Dublin", 1, false],
  ["plans", 9, "Priya Raman", "London", 1, false],
  ["refund", 21, "Fern and Co", "Bristol", -1, true],
  ["delivery", 27, null, "Lyon", 0, false],
  ["password", 33, "Lukas Weber", "Hamburg", 1, false],
  ["scanner", 50, null, "Madrid", 1, false],
  ["delivery", 56, "Mei Lin", "Milan", 0, true],
  ["export", 74, null, "Porto", 1, false],
  ["plans", 98, null, "Vienna", 0, false],
  ["password", 126, null, "Paris", 0, false],
  ["refund", 153, "Omar Haddad", "Leeds", 0, false],
];

function answerTrace(id: string, topic: (typeof TOPICS)[Topic], n: number): StoredTurnTrace {
  return {
    searchCount: 1,
    steps: [
      { id: `${id}-s1`, kind: "step", stage: "classify", label: "Classifying intent", status: "done", detail: `Matched flow “${topic.flow}”` },
      { id: `${id}-s2`, kind: "tool", tool: "searchKnowledge", label: `Searching knowledge for “${topic.title}”`, input: { queries: [topic.title] }, status: "done", detail: `${2 + (n % 3)} concepts found`, durationMs: 310 + ((n * 83) % 340) },
      { id: `${id}-s3`, kind: "tool", tool: "readyToAnswer", label: "Getting ready to answer…", input: { status: "answer" }, status: "done", detail: "Ready to answer", result: { status: "answer" }, durationMs: 0 },
    ],
  };
}

/** Which topic a Conversation is about. Its title is the visitor's own words. */
const topicOfConversation = new Map<string, Topic>();

function addVisitorConversation(store: MockStore, id: string, [topicKey, hours, name, city, feedback, escalated]: Chat, n: number, wording: number, goesOn: boolean) {
  const topic = TOPICS[topicKey];
  topicOfConversation.set(id, topicKey);
  const question = wording === 0 ? topic.question : ALSO_ASKED[topicKey][wording - 1]!;
  const [os, browser, resolution] = DEVICES[n % DEVICES.length]!;
  // Six to thirty seconds to answer, as a real turn with a search takes.
  const answering = (6 + ((n * 7) % 24)) / 3600;
  const conversation: Conversation = {
    id, assistantId: SUPPORT, teammateId: null, subjectType: "visitor", subjectId: `visitor-${id}`,
    collectionId: "col-help", title: question,
    metadata: {
      ...(name ? { userName: name, userRole: "Customer" } : {}),
      launchUrl: `https://acme.example/${PAGE[topicKey]}`, os, browser, language: "en-GB", city, resolution, escalated,
      preflight: { spokenLanguage: "en", escalationIntent: escalated, endedAtFrustration: feedback === -1 || (escalated && n % 2 === 0) ? 2 : n % 4 === 0 ? 1 : 0 },
      ...(escalated ? { escalationHelpDesk: "Customer support", escalationHelpDeskId: "desk-support", escalationSummary: `The customer asked: ${question}` } : {}),
    },
    sessionState: {}, sessionVersion: 0, pinned: false, createdAt: ago(hours + 0.05), updatedAt: ago(hours),
  };
  store.conversations.set(id, conversation);
  const flowId = `flow-support-${slug(topic.flow)}`;
  // The Scanner setup Flow waits ten minutes and then writes again.
  const waited = topicKey === "scanner" ? 1 / 6 : 0;
  const start = hours + 0.05 + waited;
  if (waited) conversation.createdAt = ago(start);
  const asks = (key: string, at: number, text: string): StoredMessage => ({
    id: `${id}-${key}`, conversationId: id, role: "user", content: [{ type: "text", text }], flowId: null, flowName: null, feedback: 0, trace: null, createdAt: ago(at),
  });
  const answers = (key: string, at: number, text: string, rating: -1 | 0 | 1, more: StoredMessage["content"] = []): StoredMessage => ({
    id: `${id}-${key}`, conversationId: id, role: "assistant",
    content: [
      { type: "text", action: "search_knowledge", text },
      { type: "sources", action: "search_knowledge", sources: [{ conceptId: topic.concept, conceptTitle: topic.title, collectionName: "Help center", sourceName: topic.source, sourceId: topic.sourceId }] },
      ...more,
    ],
    flowId, flowName: topic.flow, feedback: rating, trace: answerTrace(`${id}-${key}`, topic, n), createdAt: ago(at),
  });
  const messages: StoredMessage[] = [
    asks("q", start, question),
    answers("a", start - answering, topic.answer, feedback, escalated ? [{ type: "help_desk", action: "suggest_help_desk", label: "Contact support" }] : []),
  ];
  if (goesOn) {
    // They read the answer for a minute or two and ask the next thing.
    const again = start - answering - (50 + ((n * 31) % 110)) / 3600;
    const [next, reply] = NEXT_QUESTION[topicKey];
    messages.push(asks("q2", again, next), answers("a2", again - answering, reply, 0));
    conversation.updatedAt = ago(Math.min(hours, again - answering));
  }
  if (waited) {
    messages.push({ id: `${id}-w`, requestId: `wait-${id}`, conversationId: id, role: "assistant", content: [{ type: "text", action: "custom_message", text: SCANNER_CHECK }], flowId, flowName: topic.flow, feedback: 0, trace: null, createdAt: ago(start - answering - waited) });
  }
  for (const message of messages) store.messages.set(message.id, message);
}

/**
 * Hours ago of each older Conversation, newest first, back through two
 * years. The gaps get wider with age: Acme has more customers now than then.
 */
const PAST = ((): number[] => {
  const hours: number[] = [];
  for (let at = 8 * 24; at < (HISTORY_DAYS - 6) * 24; at += 12.5 + Math.max(0, hours.length - 46) * 0.02) hours.push(at);
  return hours;
})();

/**
 * When the n-th older Conversation took place, in hours ago. Customers write on
 * working days between 7 and 20, and only now and then at the weekend.
 */
function pastHours(i: number): number {
  const at = new Date(Date.now() - PAST[i]! * HOUR);
  const handled = HANDLED.some(([number]) => number === i + 1);
  while ((at.getUTCDay() === 0 || at.getUTCDay() === 6) && (handled || i % 4 !== 0)) at.setUTCDate(at.getUTCDate() - 1);
  at.setUTCHours(handled ? 10 : 7 + ((i * 47) % 13), (i * 29) % 60, (i * 17) % 60, 0);
  // Never inside this week: a scripted answer counts the twelve chats in it.
  while (Date.now() - at.getTime() < 7.1 * 24 * HOUR) at.setUTCDate(at.getUTCDate() - 1);
  return (Date.now() - at.getTime()) / HOUR;
}

function seedInbox(store: MockStore) {
  const seen = new Map<Topic, number>();
  WEEK.forEach((row, i) => {
    // The first of each topic asks in the words the articles use, the next ones in their own.
    const wording = seen.get(row[0]) ?? 0;
    seen.set(row[0], wording + 1);
    addVisitorConversation(store, `conv-week-${i + 1}`, row, i, wording, false);
  });
  // The weeks before, so Insights has a line to draw. All older than seven
  // days: "this week" in a scripted answer means the twelve above.
  const topics = Object.keys(TOPICS) as Topic[];
  for (let i = 0; i < PAST.length; i += 1) {
    const rating = i % 9 === 4 ? -1 : i % 3 === 0 ? 1 : 0;
    const escalated = i % 7 === 3;
    const customer = CUSTOMERS[(i * 3 + (i >> 4)) % CUSTOMERS.length]!;
    addVisitorConversation(
      store, `conv-past-${i + 1}`, [topics[(i * 5 + (i >> 2)) % topics.length]!, pastHours(i), escalated || i % 5 === 2 ? customer[0] : null, customer[3], rating, escalated],
      i, (i * 3 + (i >> 1)) % 4, !escalated && (i % 5 === 0 || i % 5 === 2)
    );
    const row = store.conversations.get(`conv-past-${i + 1}`)!;
    row.metadata.language = customer[4];
    // Somebody who gave a name is the same visitor each time they come back.
    if (row.metadata.userName) row.subjectId = `visitor-${slug(customer[0])}`;
  }
}

// ---------------------------------------------------------------------------
// Improvements

function seedImprovements(store: MockStore, org: string, member: string) {
  type Row = [string, string, ImprovementStatus, ImprovementPriority, string[], string | null, string | null, number];
  const rows: Row[] = [
    ["Say what happens with a refund after 30 days", "Two customers asked this week. The help article stops at 30 days, so the answer sends everybody to a person.", "to_do", "high", ["refunds"], "u-martina", "conv-week-4-a", 20],
    ["Give a delivery date, not only the general rule", "Customers with a late order want their own date. The answer repeats the 5 working days.", "to_do", "high", ["deliveries"], null, "conv-week-1-a", 2],
    ["Explain passwords for single sign on", "The answer sends people to a reset link that does not work when their company manages the password.", "in_progress", "medium", ["accounts"], "u-andrea", "conv-week-11-a", 124],
    ["Add the yearly price to the plans answer", "People ask for the price of a year right after the price of a month.", "in_review", "low", ["plans"], "u-valeria", "conv-week-10-a", 96],
    ["Shorten the scanner instructions", "Now three steps instead of a paragraph.", "done", "medium", ["scanners"], "u-martina", "conv-week-7-a", 49],
  ];
  rows.forEach(([title, description, status, priority, tags, assigneeId, messageId, hours], i) => {
    const id = `imp-${i + 1}`;
    store.improvements.set(id, {
      id, organizationId: org, seq: i + 1, title, description, status, priority, tags, assigneeId, dueDate: null,
      projectId: null, createdBy: member, createdAt: ago(hours), updatedAt: ago(Math.max(1, hours - 1)),
    });
    if (messageId) {
      store.improvementMessages.set(`impmsg-${i + 1}`, { id: `impmsg-${i + 1}`, improvementId: id, messageId, createdAt: ago(hours) });
    }
  });
  store.improvementMessages.set("impmsg-6", { id: "impmsg-6", improvementId: "imp-1", messageId: "conv-week-12-a", createdAt: ago(20) });
  store.improvementProposals.set("prop-1", {
    id: "prop-1", organizationId: org, improvementId: "imp-1", status: "draft",
    payload: {
      draftQuestion: "Can I get a refund after 30 days?",
      draftAnswer: "After 30 days we do not refund a payment, but you can cancel the renewal at any time. If something went wrong on our side, contact support and we look at your case.",
      rationale: "Two customers asked and the help article has no rule after day 30.",
      sources: [{ conceptId: "concept-refunds", conceptTitle: "Refunds", sourceName: "Acme help center" }],
      model: "gemini-3.5-flash", targetAssistantId: SUPPORT, targetCollectionId: "col-help",
    },
    dismissReason: "", acceptedConceptId: null, createdAt: ago(18), updatedAt: ago(18),
  });
}

// ---------------------------------------------------------------------------
// Teammates

/** Hours since a Routine's last slot: today or yesterday at `hour` UTC, or the last such `weekday`. */
function hoursSinceSlot(hour: number, weekday?: number): number {
  const at = new Date();
  at.setUTCHours(hour, 1, 0, 0);
  while (at.getTime() > Date.now() || (weekday !== undefined && at.getUTCDay() !== weekday)) at.setUTCDate(at.getUTCDate() - 1);
  return (Date.now() - at.getTime()) / HOUR;
}

function seedTeammates(store: MockStore, org: string, member: string) {
  const at = ago(24 * (TEAMMATES_DAYS + 1));
  const people: Pick<Teammate, "id" | "name" | "title" | "roleDescription" | "collectionIds" | "systemKind">[] = [
    { id: "tm-ciele", name: "Ciele AI", title: "", roleDescription: "", collectionIds: [], systemKind: "ciele_ai" },
    { id: "tm-nora", name: "Nora", title: "Support", roleDescription: "Follows escalations, drafts replies to customers and keeps the help articles complete.", collectionIds: ["col-help", "col-handbook"], systemKind: null },
    { id: "tm-leo", name: "Leo", title: "Sales", roleDescription: "Knows every contract, prepares customer calls and compares plans.", collectionIds: ["col-contracts", "col-help"], systemKind: null },
    { id: "tm-iris", name: "Iris", title: "Operations", roleDescription: "Writes the weekly report, turns notes into tasks and watches the due dates.", collectionIds: ["col-handbook"], systemKind: null },
  ];
  const starters: Record<string, string[]> = {
    // Each has a scripted answer; `scripts.test.ts` holds the two together.
    "tm-nora": ["Summarize open escalations", "Draft a reply to a late delivery"],
    "tm-leo": ["Prepare my next customer call", "Compare our plans"],
    "tm-iris": ["Write the weekly report", "Check overdue work"],
  };
  for (const person of people) {
    store.teammates.set(person.id, {
      ...person, starters: starters[person.id] ?? null, organizationId: org, avatarSeed: person.id, ownerId: member, editorIds: [], visibility: "org", sourceIds: [],
      ...MODEL, assistantId: null, actionCeiling: "edit", approvalBypass: false,
      projectId: person.id === "tm-iris" ? "prj-ops" : null, deletedAt: null, createdAt: at, updatedAt: at,
    });
  }
  const grants = [["tm-nora", "inbox"], ["tm-nora", "improvements"], ["tm-nora", "knowledge"], ["tm-leo", "tasks"], ["tm-iris", "tasks"], ["tm-iris", "inbox"]] as const;
  for (const [teammateId, domain] of grants) {
    const id = `grant-${teammateId}-${domain}`;
    store.teammateGrants.set(id, { id, organizationId: org, teammateId, domain, grantedBy: member, createdAt: at });
  }
  const routines = [
    ["rtn-iris", "tm-iris", "Write the weekly report: what was finished, what is late and what needs a decision.", "weekly", 8, hoursSinceSlot(8, 1)],
    ["rtn-nora", "tm-nora", "List the escalations nobody has answered yet, oldest first.", "daily", 7, hoursSinceSlot(7)],
  ] as const;
  for (const [id, teammateId, instruction, cadence, hour, hours] of routines) {
    store.teammateRoutines.set(id, {
      id, organizationId: org, teammateId, instruction, cadence, hour, enabled: true, createdBy: member,
      lastRunAt: ago(hours), lastStatus: "ok", lastDetail: "", createdAt: at, updatedAt: ago(hours),
    });
  }

  // The visitor's own past chats, so the sidebar and a reopened thread have content.
  const chats = [
    ["chat-leo", "tm-leo", 26, "Which contracts renew next year?", "One contract ends next year: **Blue Harbor**, on May 31, 2027. It renews for 12 months unless they cancel 30 days before.\n\nNorthwind runs until February 29, 2028.", [["concept-blue-harbor", "Blue Harbor contract.pdf", "Contracts and billing"], ["concept-northwind", "Northwind contract.pdf", "Contracts and billing"]]],
    ["chat-nora", "tm-nora", 52, "What do we promise when a delivery is late?", "An apology, a new date the same day and a refund of the shipping cost.\n\nThe handbook also asks us to reply within 4 working hours.", [["concept-delivery-times", "Scanner delivery times", "Help center"], ["concept-handbook", "Support handbook.docx", "Team handbook"]]],
    ["chat-iris", "tm-iris", 78, "What is due this week in Support operations?", "One task is due soon: **OPS-1, Draft the weekend rota**. OPS-2, the refund macro, follows a few days later and is already in progress.", []],
  ] as const;
  for (const [id, teammateId, hours, question, answer, sources] of chats) {
    store.conversations.set(id, {
      id, assistantId: null, teammateId, subjectType: "member", subjectId: member, collectionId: null, title: question,
      metadata: {}, sessionState: {}, sessionVersion: 0, pinned: false, createdAt: ago(hours + 0.05), updatedAt: ago(hours),
    });
    store.messages.set(`${id}-q`, { id: `${id}-q`, conversationId: id, role: "user", content: [{ type: "text", text: question }], flowId: null, flowName: null, feedback: 0, trace: null, createdAt: ago(hours + 0.05) });
    store.messages.set(`${id}-a`, {
      id: `${id}-a`, conversationId: id, role: "assistant",
      content: [
        { type: "text", action: "search_knowledge", text: answer },
        ...(sources.length > 0 ? [{ type: "sources", action: "search_knowledge", sources: sources.map(([conceptId, conceptTitle, collectionName]) => ({ conceptId, conceptTitle, collectionName, sourceName: conceptId === "concept-delivery-times" ? "Acme help center" : conceptTitle })) }] : []),
      ],
      flowId: null, flowName: null, feedback: 0,
      trace: { searchCount: 1, steps: [{ id: `${id}-s`, kind: "tool", tool: "searchKnowledge", label: `Searching knowledge for “${question}”`, input: { queries: [question] }, status: "done", detail: `${Math.max(1, sources.length)} concepts found`, durationMs: 420 }] },
      createdAt: ago(hours + 0.045),
    });
  }
  // One of them is shared, so the link and its read only page can be opened.
  store.conversationShares.set("5b0c7a52-3f1e-4c8a-9d27-6e4f10b8a3c1", {
    id: "5b0c7a52-3f1e-4c8a-9d27-6e4f10b8a3c1", organizationId: org, conversationId: "chat-leo", memberId: member,
    sharedThrough: ago(26.045), createdAt: ago(25), updatedAt: ago(25),
  });
}

// ---------------------------------------------------------------------------
// Group chats

function seedChannels(store: MockStore, org: string, member: string) {
  type Line = [author: string, hours: number, text: string];
  const channels: { id: string; name: string; projectId: string | null; people: string[]; lines: Line[] }[] = [
    {
      id: "chn-launch", name: "Product launch", projectId: "prj-web", people: ["u-martina", "u-marco"],
      lines: [
        ["u-martina", 30, "The new hero is done. @Iris what is left before we can launch?"],
        ["tm-iris", 29.98, "Three things are open: the launch brief, the pricing page copy and the footer links. The footer links are 2 days late, so I would start there."],
        ["u-marco", 28, "I will ask for the pricing copy today. @Leo will the new prices change current contracts?"],
        ["tm-leo", 27.98, "No. Northwind and Blue Harbor keep their price until the end of their contracts."],
      ],
    },
    {
      id: "chn-feedback", name: "Customer feedback", projectId: null, people: ["u-valeria", "u-andrea"],
      lines: [
        ["u-valeria", 24, "@Nora what do customers complain about most this week?"],
        ["tm-nora", 23.98, "Late scanners. Three conversations are about a delivery, and two of them ended with a person."],
        ["u-andrea", 22, "I am writing a macro for refunds. I will share it here when it is ready."],
      ],
    },
  ];
  const teammates = ["tm-nora", "tm-leo", "tm-iris"];
  for (const channel of channels) {
    const at = ago(24 * 9);
    store.teammateChannels.set(channel.id, {
      id: channel.id, organizationId: org, name: channel.name, projectId: channel.projectId, createdBy: member, createdAt: at, updatedAt: ago(channel.lines[channel.lines.length - 1][1]),
    });
    for (const seat of [member, ...channel.people, ...teammates]) {
      const id = `${channel.id}-${seat}`;
      const isTeammate = seat.startsWith("tm-");
      store.teammateChannelParticipants.set(id, {
        id, organizationId: org, channelId: channel.id, userId: isTeammate ? null : seat, teammateId: isTeammate ? seat : null,
        addedBy: member, lastReadAt: isTeammate ? null : ago(1), createdAt: at,
      });
    }
    let chain: string | null = null;
    channel.lines.forEach(([author, hours, text], i) => {
      const id = `${channel.id}-m${i + 1}`;
      const isTeammate = author.startsWith("tm-");
      store.channelMessages.set(id, {
        id, organizationId: org, channelId: channel.id, authorType: isTeammate ? "teammate" : "member",
        authorUserId: isTeammate ? null : author, authorTeammateId: isTeammate ? author : null,
        content: [isTeammate ? { type: "text", action: "search_knowledge", text } : { type: "text", text }],
        mentions: teammates.filter((seat) => !isTeammate && text.includes(`@${store.teammates.get(seat)?.name}`)),
        chainId: isTeammate ? chain : null, trace: null, createdAt: ago(hours),
      });
      if (!isTeammate) chain = id;
    });
  }
}

// ---------------------------------------------------------------------------
// The rest of the console

function seedExtras(store: MockStore, org: string, member: string) {
  const at = ago(24 * 20);
  const skills = [
    ["skill-reply", "Customer reply", "Writes a short, warm reply with one clear next step.", "Write a reply to the customer in under 90 words. Start with the answer, end with one next step.", "Draft a reply to a late delivery"],
    ["skill-report", "Weekly report", "Turns the week into five lines a manager can read.", "Report in this order: finished, late, needs a decision. One line each.", "Write the weekly report"],
    ["skill-brief", "Call brief", "Prepares a customer call from the contract and the last conversations.", "List the contract facts, open issues and three questions to ask.", "Prepare my next customer call"],
  ] as const;
  for (const [id, name, description, prompt, starter] of skills) {
    store.skills.set(id, { id, organizationId: org, name, description, prompt, starter, createdAt: at, updatedAt: at });
  }
  store.assistantSkills.set(SUPPORT, ["skill-reply"]);

  const texts = [
    ["qt-hello", "Greeting", "Hi! I am taking over from here. Give me a minute to read your messages.", null],
    ["qt-late", "Late delivery", "I am sorry your scanners are late. Here is the new date, and we refund the shipping cost today.", "Orders"],
  ] as const;
  for (const [id, title, body, folder] of texts) {
    store.quickTexts.set(id, { id, organizationId: org, title, body, folder, createdBy: member, createdAt: at, updatedAt: at });
  }

  store.connections.set("conn-google", {
    id: "conn-google", organizationId: org, type: "api_key", provider: "google", displayName: "Google Gemini",
    // Not a key. A connection without a readable one shows its models as unavailable, and the
    // demo never calls them: its gate answers every chat and its Db refuses to start a run.
    encryptedKey: "plain:sample", keyHint: "demo", config: {}, createdBy: member, createdAt: at, preferredForEmbedding: false,
  });

  const memories = [
    ["mem-user", { memberId: member }, "user", "Prefers short answers with the next step at the end."],
    ["mem-iris", { teammateId: "tm-iris" }, "agent", "The weekly report goes out on Monday morning. Finished work comes first."],
    ["mem-ops", { projectId: "prj-ops" }, "project", "Refunds above €500 go to the support lead. Urgent means security or a stopped warehouse."],
  ] as const;
  for (const [id, owner, scope, body] of memories) {
    store.memoryDocuments.set(id, {
      id, organizationId: org, memberId: null, teammateId: null, projectId: null, ...owner, scope, body, createdAt: at, updatedAt: ago(70),
    });
  }

  const goals = [
    ["goal-password", "How do I reset my password?", "pass", "Cites the password article."],
    ["goal-refund", "Can I get a refund after 30 days?", "fail", "The answer names no rule after day 30."],
  ] as const;
  for (const [id, question, lastResult, lastDetail] of goals) {
    store.goals.set(id, {
      id, organizationId: org, assistantId: SUPPORT, question, status: "active", expectations: { mustCiteSources: true },
      lastRunAt: ago(8), lastResult, lastDetail, createdAt: at,
    });
  }

  const alerts = [
    ["alert-crawl", "crawl", "Two pages of the help center did not load", "The weekly crawl of https://help.acme.example read 6 of 8 pages. The other two answered too slowly.", "active", 30, null],
    ["alert-crm", "integration", "Zendesk access expired", "The sign in to Zendesk ran out. Marco connected it again.", "resolved", 90, 82],
    ["alert-crawl-old", "crawl", "The help center crawl failed", "https://help.acme.example did not answer. The next crawl worked.", "resolved", 24 * 41, 24 * 40],
    ["alert-ingest", "ingestion", "A document could not be read", "The file “Returns form.pdf” is a scan with no text. A new version was uploaded.", "resolved", 24 * 133, 24 * 131],
    ["alert-limit", "provider", "The AI provider refused requests", "Google Gemini answered with a rate limit for 12 minutes. The answers work again.", "resolved", 24 * 78, 24 * 78 - 1],
  ] as const;
  for (const [id, type, title, detail, status, hours, resolved] of alerts) {
    store.alerts.set(id, {
      id, organizationId: org, type, title, detail, status, sourceKey: id, detectedAt: ago(hours),
      resolvedAt: resolved === null ? null : ago(resolved), resolvedBy: resolved === null ? null : "u-marco",
    });
  }

  seedEvaluation(store, org);

  const rota = store.tasks.get("tsk-7");
  if (rota) store.tasks.set(rota.id, { ...rota, assigneeMemberId: null, assigneeTeammateId: "tm-iris" });
  const macro = store.tasks.get("tsk-8");
  if (macro) store.tasks.set(macro.id, { ...macro, conversationId: "conv-week-4", improvementId: "imp-1" });
}

/** The second model answers in fewer words. */
const evaluationTokens = (i: number, c: number) => ({ inputTokens: 4180 + ((i * 397) % 760), outputTokens: 236 + ((i * 53) % 90) - c * 64 });

function seedEvaluation(store: MockStore, org: string) {
  const at = ago(46);
  const examples = (["password", "delivery", "plans", "scanner", "export"] as const).map((topic) => ({
    id: `ex-${topic}`,
    inputs: { question: TOPICS[topic].question },
    reference_outputs: { answer_contains: [TOPICS[topic].answer.split(" ").slice(0, 2).join(" ")], flow_name: TOPICS[topic].flow },
  }));
  const candidates = [
    { provider: "google" as const, modelId: "gemini-3.5-flash" },
    { provider: "google" as const, modelId: "gemini-2.5-flash-lite" },
  ];
  store.evaluationDatasets.set("eval-questions", { id: "eval-questions", organizationId: org, name: "Common customer questions", examples, createdAt: at, updatedAt: at });
  store.evaluationRuns.set("eval-run-1", {
    id: "eval-run-1", organizationId: org, assistantId: SUPPORT, assistantName: "Acme Support", assistantModel: candidates[0],
    datasetId: "eval-questions", datasetName: "Common customer questions", examples, stage: "answer", candidates, status: "completed",
    results: candidates.flatMap((candidate, c) =>
      examples.map((example, i) => ({
        exampleId: example.id, candidate, answer: TOPICS[example.id.slice(3) as Topic].answer,
        flowId: `flow-support-${slug(TOPICS[example.id.slice(3) as Topic].flow)}`, flowName: TOPICS[example.id.slice(3) as Topic].flow,
        sourceUrls: ["https://help.acme.example"], latencyMs: (c === 0 ? 1900 : 1240) + ((i * 370) % 890), ...evaluationTokens(i, c),
        costEur: estimateCostEur(candidate.provider, candidate.modelId, evaluationTokens(i, c).inputTokens, evaluationTokens(i, c).outputTokens), accuracy: !(c === 1 && i === 3), autonomous: true, error: null,
      }))
    ),
    error: null, createdAt: at, updatedAt: ago(45.9),
  });
}

// ---------------------------------------------------------------------------
// Trash

/** Four things deleted this month, each made as the live ones are and then moved. */
function seedTrash(store: MockStore, org: string, member: string) {
  const at = ago(24 * 50);
  const flow = [...store.flows.values()].find((item) => item.assistantId === SUPPORT && item.name === "Delivery status")!;
  store.flows.set("flow-support-summer-offer", {
    ...flow, id: "flow-support-summer-offer", name: "Summer offer", enabled: false,
    description: "The customer asks about the summer discount", actions: ["search_knowledge"], actionSettings: {},
  });
  const [question, answer] = ["Do you ship to Norway?", "Yes. Orders to Norway take 7 working days and include customs."];
  store.sources.set("src-faq-norway", {
    ...store.sources.get(`src-${FAQS[0][0]}`)!, id: "src-faq-norway", name: question, createdAt: at,
  });
  const concept = store.concepts.get(`concept-${FAQS[0][0]}`)!;
  store.concepts.set("concept-faq-norway", {
    ...concept, id: "concept-faq-norway", sourceId: "src-faq-norway", path: "faq/faq-norway.md", body: answer,
    frontmatter: { ...concept.frontmatter, title: question, description: answer },
  });
  store.assistantSources.set(`${SUPPORT}:src-faq-norway`, {
    ...store.assistantSources.get(`${SUPPORT}:src-${FAQS[0][0]}`)!, sourceId: "src-faq-norway",
  });
  store.sources.set("src-price-list-old", {
    ...store.sources.get("src-handbook")!, id: "src-price-list-old", name: "Price list last year.pdf", createdAt: at,
  });
  store.helpDesks.set("desk-events", {
    ...store.helpDesks.get("desk-sales")!, id: "desk-events", name: "Events",
    description: "Trade fairs and customer days.", createdAt: at, updatedAt: at,
  });
  const deleted = [
    ["flow", "flow-support-summer-offer", 26],
    ["faq", "src-faq-norway", 24 * 6],
    ["source", "src-price-list-old", 24 * 11],
    ["help_desk", "desk-events", 24 * 19],
  ] as const;
  for (const [kind, id, hours] of deleted) {
    const item = snapshotForTrash(store, org, kind, id, member)!;
    for (const row of item.rows) (store[row.map] as Map<string, unknown>).delete(row.key);
    const deletedAt = ago(hours);
    const expiresAt = new Date(Date.parse(deletedAt) + TRASH_DAYS * 86_400_000).toISOString();
    store.trash.set(`trash-${id}`, { ...item, id: `trash-${id}`, deletedAt, expiresAt });
  }
}

/** What Acme reads from other platforms: [id, provider, name, account, OAuth scopes]. */
const CONNECTIONS = [
  ["app-salesforce", "salesforce", "Salesforce", "acme.my.salesforce.com", ["api", "refresh_token"], 402],
  ["app-servicenow", "servicenow", "ServiceNow", "acme.service-now.com", ["useraccount"], 318],
  ["app-sharepoint", "sharepoint", "SharePoint", "acme.sharepoint.com", ["Sites.Read.All"], 275],
  ["app-confluence", "confluence", "Confluence", "acme.atlassian.net", ["read:confluence-content.all"], 231],
  ["app-zendesk", "zendesk", "Zendesk", "acme.zendesk.com", ["hc:read"], 188],
  ["app-drive", "google_drive", "Google Drive", "alex.reed@acme.example", ["drive.readonly"], HISTORY_DAYS],
] as const;

type RemoteDocument = readonly [id: string, title: string, body: string];
/** The Imports on those connections, each with the documents its last sync left in the Library. */
const IMPORTS: readonly {
  id: string; connection: (typeof CONNECTIONS)[number][0]; name: string; collection: string; assistants: string[];
  scope: readonly [id: string, label: string, kind: string]; synced: number; skipped?: string; documents: readonly RemoteDocument[];
}[] = [
  {
    id: "imp-salesforce", connection: "app-salesforce", name: "Customer support articles", collection: "col-help", assistants: [SUPPORT],
    scope: ["Support", "Support", "category"], synced: 5,
    documents: [
      ["sf-replace-scanner", "Replace a faulty scanner", "Open Devices, choose the scanner and then Report a fault. We send a replacement within 3 working days, with a label for the old one. Send the faulty scanner back within 14 days."],
      ["sf-add-warehouse", "Add a warehouse", "An account owner opens Settings, then Warehouses, and chooses Add warehouse. Enter the address and the opening hours. Starter includes one warehouse, Business has no limit."],
      ["sf-invoice-copy", "Get a copy of an invoice", "Open Settings, then Billing. Every invoice of the past 24 months is there as a PDF. To send new invoices to another address, change the billing email on the same page."],
      ["sf-late-order", "An order shows as late", "An order turns late when its shipping date has passed and no scan was recorded. Check that the parcel was scanned at the packing table, then choose Refresh status."],
    ],
  },
  {
    id: "imp-servicenow", connection: "app-servicenow", name: "IT knowledge base", collection: "col-handbook", assistants: [TEAM],
    scope: ["kb-it", "IT", "knowledge_base"], synced: 6,
    documents: [
      ["snow-laptop", "Request a laptop", "Open the IT portal and choose New equipment. Your manager approves the request the same day. A new laptop arrives in 3 working days, a replacement in one."],
      ["snow-vpn", "Connect to the VPN", "Install the VPN app from the IT portal and sign in with your Acme account. Use it on every network outside the office. If it does not connect, restart the app first."],
      ["snow-phishing", "Report a suspicious email", "Do not open links or files. Choose Report in your mail app and IT checks the message within one hour. If you already typed your password, call the IT desk now."],
    ],
  },
  {
    id: "imp-sharepoint", connection: "app-sharepoint", name: "Policies and benefits", collection: "col-handbook", assistants: [TEAM],
    scope: ["site-people", "People", "site"], synced: 7, skipped: "Password protected file",
    documents: [
      ["sp-time-off", "Time off policy.docx", "Everybody has 26 days off a year plus public holidays. Ask for more than five days in a row at least three weeks before. Up to five unused days move to the next year and end on March 31."],
      ["sp-expenses", "Travel and expenses.docx", "Send expenses within 30 days, with a photo of the receipt. Meals on a trip are paid up to €45 a day. A trip above €800 needs approval from your manager before you book."],
      ["sp-equipment", "Home office equipment.docx", "Acme pays up to €400 for a desk, a chair or a screen in your first year. Order from the approved shops and keep the invoice."],
    ],
  },
  {
    id: "imp-confluence", connection: "app-confluence", name: "Product release notes", collection: "col-help", assistants: [SUPPORT, TEAM],
    scope: ["space-prod", "Product", "space"], synced: 5.5,
    documents: [
      ["cf-release-48", "Release 4.8", "Orders can be split over two warehouses. The export to Excel keeps your column order. Scanners show their battery level in the device list."],
      ["cf-release-47", "Release 4.7", "The packing table works without a connection for up to 30 minutes and sends the scans later. Single sign on supports a second identity provider."],
    ],
  },
  {
    id: "imp-zendesk", connection: "app-zendesk", name: "Troubleshooting guides", collection: "col-help", assistants: [SUPPORT],
    scope: ["cat-trouble", "Troubleshooting", "category"], synced: 4,
    documents: [
      ["zd-light-red", "The scanner light is red", "A red light means that the battery is almost empty or the scanner is too far from its base. Charge it for 10 minutes and stand within 30 metres of the base."],
      ["zd-label-printer", "Labels print too light", "Open the printer, clean the print head with a dry cloth and set the darkness to 12. If the label is still light, change the ribbon."],
      ["zd-login-loop", "The sign in page opens again and again", "The browser blocks cookies for acme.example. Allow them, close every Acme tab and sign in again."],
    ],
  },
];

/** The platforms Acme reads from, so Applications shows real connections, syncs and documents. */
function seedApplications(store: MockStore, org: string, member: string) {
  for (const [id, provider, name, account, scopes, days] of CONNECTIONS) {
    const at = ago(24 * days);
    const owner = provider === "google_drive" ? member : null;
    store.applicationConnections.set(id, {
      id, organizationId: org, ownerType: owner ? "member" : "organization", ownerMemberId: owner, provider, name,
      status: "connected", sealedCredentials: "", scopes: [...scopes], providerAccountId: account, metadata: {}, error: "",
      // Zendesk was connected again when its access ran out: the resolved Alert.
      lastConnectedAt: ago(provider === "zendesk" ? 82 : 24 * Math.min(days, 9)), createdAt: at, updatedAt: at,
    });
  }

  const addImport = (id: string, connectionId: string, collectionId: string, name: string, [scopeId, label, kind]: readonly [string, string, string], assistantIds: string[], at: string, syncedHours: number, sourceIds: string[], skipped?: string) => {
    const synced = ago(syncedHours);
    const provider = store.applicationConnections.get(connectionId)!.provider;
    store.applicationImports.set(id, {
      id, organizationId: org, connectionId, collectionId, name, config: { selectedScopes: [{ id: scopeId, label, kind }] }, cadence: "daily", enabled: true,
      status: "ready", checkpoint: {}, error: "", lastSyncedAt: synced, nextSyncAt: ago(syncedHours - 24), reservedBytes: 0, assistantIds, createdAt: at, updatedAt: synced,
    });
    let bytes = 0;
    for (const sourceId of sourceIds) {
      const source = store.sources.get(sourceId)!;
      store.sources.set(sourceId, { ...source, kind: "application", config: { applicationProvider: provider, applicationImportId: id, remoteId: sourceId } });
      const contentBytes = [...store.concepts.values()].filter((row) => row.sourceId === sourceId).reduce((sum, row) => sum + row.body.length, 0);
      bytes += contentBytes;
      store.applicationSources.set(`${id}:${sourceId}`, {
        id: `map-${sourceId}`, importId: id, sourceId, remoteId: sourceId, canonicalUrl: null, revision: "1", contentHash: sourceId, contentBytes,
        remoteMimeType: source.name.endsWith(".pdf") ? "application/pdf" : source.name.endsWith(".docx") ? "application/vnd.openxmlformats-officedocument.wordprocessingml.document" : "text/html",
        remoteUpdatedAt: source.updatedAt, lastSeenAt: synced, removedAt: null, createdAt: at, updatedAt: source.updatedAt,
      });
    }
    store.applicationSyncRuns.set(`sync-${id}`, {
      id: `sync-${id}`, importId: id, status: "succeeded", discovered: sourceIds.length + (skipped ? 1 : 0), upserted: 0, unchanged: sourceIds.length, deleted: 0,
      skipped: skipped ? 1 : 0, failed: 0, enqueued: 0, providerCalls: sourceIds.length + 1, bytes, durationMs: 900 + sourceIds.length * 640,
      skippedReasons: skipped ? [{ remoteId: `${id}-skipped`, reason: skipped }] : [], error: "", startedAt: synced, completedAt: synced,
    });
  };

  // Linked to no Assistant, so an Assistant's page also has an Import to link.
  addImport("imp-contracts", "app-drive", "col-contracts", "Customer contracts", ["folder-contracts", "Contracts", "folder"], [], store.sources.get("src-northwind")!.createdAt, 7, ["src-northwind", "src-blue-harbor"]);
  for (const item of IMPORTS) {
    const connection = store.applicationConnections.get(item.connection)!;
    item.documents.forEach(([id, title, body], i) => {
      const at = ago(24 * (12 + i * 17) + item.synced);
      const { addSource, addConcept } = knowledgeWriters(store, at);
      addSource(`src-${id}`, item.collection, title, "application", item.assistants);
      addConcept(`concept-${id}`, item.collection, `src-${id}`, `${connection.provider}/${id}.md`, {
        type: "Document", title, description: `Imported from ${connection.name}`,
        generated: { by: okfActor.process("okf-ingest-passthrough"), at },
        sources: [{ id, resource: `${connection.name} · ${item.scope[1]}`, title }],
      }, body);
    });
    addImport(item.id, item.connection, item.collection, item.name, item.scope, item.assistants, connection.createdAt, item.synced, item.documents.map(([id]) => `src-${id}`), item.skipped);
  }
}

/**
 * One Meeting with its notes, one with only a transcript: the demo answers
 * "Write summary and decisions" for that one (`lib/demo/meeting-notes.ts`).
 */
function seedMeetings(store: MockStore, org: string, member: string) {
  const add = (
    id: string,
    projectId: string,
    hours: number,
    meeting: Pick<ProjectMeeting, "title" | "attendeeIds" | "guests" | "summary" | "decisions" | "notesModel">,
    lines: string[]
  ) => {
    const at = ago(hours);
    store.projectMeetings.set(id, {
      id, organizationId: org, projectId, metOn: at.slice(0, 10), ...meeting, createdBy: member, createdAt: at, updatedAt: at,
    });
    store.meetingTranscripts.set(`${id}-t`, {
      id: `${id}-t`, organizationId: org, projectId, meetingId: id, body: lines.join("\n"), createdAt: at,
    });
  };
  add("mtg-escalations", "prj-ops", 74, {
    title: "Escalation rules",
    attendeeIds: [member, "u-andrea", "u-martina"],
    guests: "",
    summary:
      "The team went through the last month of escalated conversations. Most of them were stopped warehouses, and two waited too long because nobody knew who had to answer. They agreed on who takes an urgent case and when. The wording for customers is still open.",
    decisions: [
      "A stopped warehouse is always urgent.",
      "Andrea takes urgent cases before noon, Martina after noon.",
    ],
    notesModel: "gemini-3.5-flash",
  }, [
    "Andrea: Most of last month's escalations were stopped warehouses. Two of them waited more than an hour.",
    "Martina: Because nobody knew whose turn it was.",
    "Andrea: Then a stopped warehouse is always urgent. I take the mornings, until noon.",
    "Martina: Fine. I take the afternoons.",
    "Andrea: Somebody has to write the rules down so the whole desk has them.",
    "Martina: And we still need to agree on what we tell the customer. Next time.",
  ]);
  const rules = store.tasks.get("tsk-9");
  if (rules) store.tasks.set(rules.id, { ...rules, meetingId: "mtg-escalations" });
  add("mtg-launch", "prj-web", 28, {
    title: "Website launch check",
    attendeeIds: [member, "u-martina", "u-valeria"],
    guests: "Jonas, the photographer",
    summary: "",
    decisions: [],
    notesModel: null,
  }, [
    "Martina: The pricing page is in review. I need one more day for the copy.",
    "Valeria: The hero is done. We only miss the photo.",
    "Jonas: I can send ten photos of the warehouse on Monday.",
    "Martina: Good. Then we use a real warehouse and no stock photos.",
    "Valeria: Agreed. Do we launch with the partner logos?",
    "Martina: No, they can come later. The launch does not wait for them.",
    "Valeria: Then I pick the hero photo as soon as Jonas sends them.",
  ]);
}

/** What each Task asks for, and how many days ago it was written. */
const TASK_NOTES: Record<string, [description: string, daysAgo: number]> = {
  "tsk-1": ["One page: who the new site is for, what changes and the launch date. Waits for the pricing copy.", 14],
  "tsk-2": ["Check that the three plans and their prices match the help center.", 12],
  "tsk-3": ["Four links in the footer lead to pages of the old site.", 6],
  "tsk-4": ["A new first screen for the home page, for wide screens and for phones.", 20],
  "tsk-5": ["Ask partners for a logo we may show. Not needed for the launch.", 18],
  "tsk-6": ["Choose one of Jonas's warehouse photos.", 5],
  "tsk-7": ["Who answers on Saturday and Sunday, 10:00 to 16:00.", 0.375],
  "tsk-8": ["A saved reply for refunds after 30 days. Use the words of the help article.", 3],
  "tsk-9": ["Write down which requests are urgent, who takes them and what we tell the customer.", 3],
};

function seedWorkHistory(store: MockStore, org: string, member: string) {
  for (const project of store.projects.values()) {
    const createdAt = `${project.startDate}T09:00:00.000Z`;
    store.projects.set(project.id, { ...project, createdAt, updatedAt: ago(26) });
  }
  for (const [id, [description, daysAgo]] of Object.entries(TASK_NOTES)) {
    const task = store.tasks.get(id)!;
    store.tasks.set(id, { ...task, description, createdAt: ago(24 * daysAgo), updatedAt: ago(24 * Math.min(daysAgo, 2)), completedAt: task.status === "done" ? ago(120) : null });
  }
  const activity = [
    ["act-1", "tsk-4", "task.completed", "u-valeria", null, {}, 120],
    ["act-2", "tsk-2", "task.status", "u-martina", null, { from: "in_progress", to: "in_review" }, 52],
    ["act-3", "tsk-3", "task.priority", "u-martina", null, { from: "high", to: "urgent" }, 30],
    ["act-4", "tsk-8", "task.status", "u-andrea", null, { from: "to_do", to: "in_progress" }, 26],
    ["act-5", "tsk-7", "task.created", member, "tm-iris", {}, 9],
  ] as const;
  for (const [id, taskId, verb, actorMemberId, actorTeammateId, data, hours] of activity) {
    const task = store.tasks.get(taskId);
    if (!task) continue;
    const key = store.projects.get(task.projectId)?.key ?? "";
    store.workActivity.set(id, {
      id, organizationId: org, projectId: task.projectId, taskId, actorMemberId, actorTeammateId, verb,
      data: { taskKey: `${key}-${task.seq}`, taskTitle: task.title, ...data }, createdAt: ago(hours),
    });
  }
  store.savedViews.set("view-urgent", {
    id: "view-urgent", organizationId: org, projectId: "prj-web", name: "Urgent and high", layout: "list",
    query: { filters: [{ field: "priority", op: "is", values: ["urgent", "high"] }], sort: { field: "due", direction: "asc" }, group: "status", text: "" },
    createdBy: member, createdAt: ago(200), updatedAt: ago(200),
  });
}

/** The Projects the team already finished, so a board is not the first thing they ever planned. */
function seedPastProjects(store: MockStore, org: string, member: string) {
  const day = (days: number) => ago(24 * days).slice(0, 10);
  const projects = [
    {
      id: "prj-help", key: "HLP", name: "Help center rewrite", icon: "book", color: "amber", leadId: "u-valeria", start: 164, end: 101,
      description: "Shorter articles, one answer each, so customers and the assistant find them.",
      tasks: [
        ["List the 40 most asked questions", "u-andrea", 158], ["Agree the style of an article", "u-valeria", 151], ["Rewrite the delivery articles", "u-martina", 137],
        ["Rewrite the billing articles", "u-valeria", 126], ["Add screenshots of the scanner app", "u-andrea", 113], ["Remove the old help center", "u-marco", 102],
      ],
    },
    {
      id: "prj-live", key: "CHT", name: "Live chat for support", icon: "message", color: "purple", leadId: member, start: 92, end: 38,
      description: "A person answers in the chat when the assistant cannot.",
      tasks: [
        ["Choose who answers, and when", member, 88], ["Set the support hours", "u-martina", 79], ["Write the quick texts", "u-andrea", 68],
        ["Test the chat with five customers", "u-martina", 52], ["Train the team", "u-valeria", 44], ["Turn it on for everybody", "u-marco", 38],
      ],
    },
  ] as const;
  for (const project of projects) {
    store.projects.set(project.id, {
      id: project.id, organizationId: org, name: project.name, description: project.description, archived: false, createdBy: member,
      createdAt: ago(24 * (project.start + 3)), updatedAt: ago(24 * project.end), key: project.key, status: "completed", leadId: project.leadId,
      startDate: day(project.start), dueDate: day(project.end - 2), color: project.color, icon: project.icon, visibility: "organization",
    });
    project.tasks.forEach(([title, assigneeMemberId, done], i) => {
      const id = `tsk-${project.key.toLowerCase()}-${i + 1}`;
      store.tasks.set(id, {
        ...store.tasks.get("tsk-4")!, id, projectId: project.id, seq: i + 1, title, description: "", assigneeMemberId, startDate: null, dueDate: day(done - 1),
        estimateMinutes: null, priority: "medium", rank: `${String.fromCharCode(65 + i)}V`, completedAt: ago(24 * done),
        createdBy: project.leadId, createdAt: ago(24 * (project.start + 2) - i), updatedAt: ago(24 * done),
      });
      store.workActivity.set(`act-${id}`, {
        id: `act-${id}`, organizationId: org, projectId: project.id, taskId: id, actorMemberId: assigneeMemberId, actorTeammateId: null, verb: "task.completed",
        data: { taskKey: `${project.key}-${i + 1}`, taskTitle: title }, createdAt: ago(24 * done),
      });
    });
    store.taskCounters.set(project.id, project.tasks.length + 1);
  }
}

/** When each colleague joined, in days ago. Their names and addresses are in `mock.ts`. */
function seedPeople(store: MockStore, member: string) {
  const joined: Record<string, number> = { [member]: 735, "u-marco": 734, "u-martina": 733, "u-andrea": 516, "u-valeria": 343, "u-marianna": 129 };
  for (const [id, days] of Object.entries(joined)) {
    const person = store.members.get(id);
    if (person) store.members.set(id, { ...person, createdAt: ago(24 * days) });
  }
}

function seedGovernance(store: MockStore, org: string, member: string) {
  const at = ago(24 * 20);
  const open = (id: string, opensHour = 9, closesHour = 18) => ({ enabled: true, ranges: [{ id, opensHour, opensMinute: 0, closesHour, closesMinute: 0 }] });
  // The weekend counts too, so a customer who waits since the day before yesterday is late on any day.
  store.businessHours.set(SUPPORT_HOURS, {
    id: SUPPORT_HOURS, organizationId: org, name: "Support hours", timezone: "Europe/London", isDefault: true, holidays: [],
    hours: {
      monday: open("mon"), tuesday: open("tue"), wednesday: open("wed"), thursday: open("thu"), friday: open("fri"), saturday: open("sat", 10, 16), sunday: open("sun", 10, 16),
    },
    createdAt: at, updatedAt: at,
  });

  /** Newest first, inside the 180 days an audit record is kept. */
  const entries: [operation: string, memberId: string, label: string, detail: string | null, changes: Record<string, { before: string; after: string }>, hours: number][] = [
    ["assistants.publish", "u-martina", "Acme Team Guide", "Version 1", {}, 20],
    ["apiKeys.revoke", "u-marco", "Old reporting key", null, {}, 27],
    ["flows.update", "u-martina", "Delivery status", "Acme Support", {}, 49],
    ["assistants.publish", member, "Acme Support", "Version 14", {}, 50],
    ["assistants.update", member, "Acme Support", null, {}, 51],
        ["helpDesks.update", member, "Customer support", null, {}, 98],
    ["members.updateRole", "u-marco", "valeria.ashby@acme.example", "Editor role", { Role: { before: "Viewer", after: "Editor" } }, 150],
    ["assistants.create", "u-martina", "Acme Team Guide", null, {}, 24 * 9],
    ["flows.create", "u-martina", "Late reply alert", "Acme Support", {}, 24 * 11],
    ["audit.export", "u-marco", "Audit log", null, {}, 24 * 16],
    ["assistants.publish", "u-martina", "Acme Support", "Version 13", {}, 24 * 21],
    ["knowledge.websites.create", "u-valeria", "Acme help center", null, {}, 24 * 34],
    ["assistants.publish", "u-martina", "Acme Support", "Version 12", {}, 24 * 88],
    ["contacts.merge", "u-andrea", "Contacts", null, {}, 24 * 104],
    ["members.updateRole", "u-marco", "andrea.bell@acme.example", "Editor role", { Role: { before: "Support Agent", after: "Editor" } }, 24 * 121],
    ["organization.update", member, "Acme", null, {}, 24 * 139],
    ["trash.delete", "u-valeria", "Price list 2024.pdf", null, {}, 24 * 162],
  ];
  for (const [i, [operation, memberId, targetLabel, targetDetail, changes, hours]] of entries.entries()) {
    const id = `aud-${i + 1}`;
    const person = store.members.get(memberId);
    store.auditEntries.set(id, {
      id, organizationId: org, createdAt: ago(hours), operation, effect: "consequential", entities: [], memberId,
      memberName: person ? memberDisplayName(person) : null, memberEmail: person?.email ?? null, apiKeyId: null, teammateId: null, agentAuthor: null,
      surface: "console", outcome: "ok", targetLabel, targetDetail, changes,
    });
  }
}

// ---------------------------------------------------------------------------
// What the team does with a Conversation

/** Past Conversations a person answered: [number, name, city, operator, reply, hours to the reply, hours to the close, rating, comment]. */
const HANDLED: readonly [number, string, string, string, string, number, number, number, string | null][] = [
  [4, "Omar Haddad", "Leeds", "u-martina", "Hi Omar, your payment is older than 30 days, so I cannot refund it. I cancelled the renewal for you.", 0.6, 1, 3, null],
  [11, "Fern and Co", "Bristol", "u-andrea", "Hi, this scanner needs the latest version of the app. Please update it and scan the code again.", 23, 24, 2, "The answer was right, but it took a day."],
  [39, "Blue Harbor team", "Rotterdam", "u-andrea", "Hi, your first scanners left our warehouse today. We refunded the shipping cost.", 1, 2, 5, "Fast and friendly."],
  [46, "Northwind operations", "Hamburg", "u-martina", "Hi, your 120 seats keep their price until February 2028. Nothing changes for you.", 23, 25, 4, null],
];

/** What a person writes when a chat about this topic reaches them. */
const REPLIES: Record<Topic, string> = {
  password: "your company signs in with single sign on, so your own IT team holds that password. I sent them the steps.",
  delivery: "I asked the carrier and your scanners arrive tomorrow before noon. We refunded the shipping cost.",
  plans: "Business is the right plan for your team. I sent a quote to your email.",
  refund: "I checked your account and refunded the last payment. It reaches your bank in 3 to 5 days.",
  scanner: "the scanner needed the latest update. I started it from here, please try again in ten minutes.",
  export: "the export was too large for one file. I split it by month and sent it to your email.",
};

const hoursSince = (iso: string) => (Date.now() - Date.parse(iso)) / HOUR;

function seedInboxWork(store: MockStore, org: string, member: string) {
  const at = ago(24 * 20);
  for (const [id, name, color] of [["lbl-delivery", "Delivery", "blue"], ["lbl-billing", "Billing", "green"]] as const) {
    store.taskLabels.set(id, { id, organizationId: org, name, color, createdAt: at, updatedAt: at });
  }
  const label: Record<Topic, string[]> = { delivery: ["lbl-delivery"], refund: ["lbl-billing"], plans: ["lbl-billing"], password: [], scanner: [], export: [] };
  const nameOf = (id: string) => memberDisplayName(store.members.get(id)!);

  const edit = (id: string, patch: Partial<Conversation>) => {
    const row = store.conversations.get(id)!;
    store.conversations.set(id, { ...row, ...patch, metadata: { ...row.metadata, ...patch.metadata } });
  };
  const triage = (id: string, patch: Partial<ConversationTriage>) => {
    const conversation = store.conversations.get(id)!;
    const assigned = patch.assigneeMemberId ? { assignedAt: patch.openedAt ?? patch.closedAt ?? conversation.updatedAt, assignedBy: patch.assigneeMemberId } : {};
    edit(id, { triage: { ...NO_TRIAGE, labelIds: label[topicOfConversation.get(id)!], ...assigned, ...patch } });
  };
  /** Adds what was said after the first answer. A person's line carries who wrote it. */
  const say = (id: string, lines: readonly [role: StoredMessage["role"], hours: number, text: string, author?: string][]) => {
    lines.forEach(([role, hours, text, author], i) => {
      const byAi = role === "assistant";
      store.messages.set(`${id}-m${i + 1}`, {
        id: `${id}-m${i + 1}`, conversationId: id, role, content: [byAi ? { type: "text", action: "custom_message", text } : { type: "text", text }],
        flowId: byAi ? "flow-support-human-help-needed" : null, flowName: byAi ? "Human Help Needed" : null, feedback: 0, trace: null,
        ...(author ? { authorMemberId: author, authorName: nameOf(author) } : {}), createdAt: ago(hours),
      });
    });
    edit(id, { updatedAt: ago(lines.at(-1)![1]) });
  };
  const schedule = store.businessHours.get(SUPPORT_HOURS)!;
  const clock = (id: string, kind: ResponseTargetKind, startedAt: string, doneAt: string | null) => {
    const desk = store.helpDesks.get("desk-support")!;
    const due = responseTargetDue(new Date(startedAt), (kind === "solve" ? desk.solveTargetMinutes : desk.firstReplyTargetMinutes)!, schedule)!;
    const key = `target-${kind}-${id}`;
    const dueAt = due.dueAt.toISOString();
    store.responseTargets.set(key, {
      id: key, organizationId: org, conversationId: id, helpDeskId: desk.id, kind, startedAt, warnAt: due.warnAt.toISOString(), dueAt, doneAt,
    });
    // The notices below are written by hand, so the clock has nothing left to raise.
    if (dueAt < (doneAt ?? new Date().toISOString())) store.responseTargetNotices.set(key, "missed");
    else if (!doneAt && due.warnAt.getTime() <= Date.now()) store.responseTargetNotices.set(key, "warned");
  };
  const live = { escalationChannelId: "ch-support-live", escalationOption: "Chat with a person" };

  // The visitor of the demo holds this one, so the reply box and Draft with AI are open.
  say("conv-week-1", [
    ["user", 2.03, "They should have been here three days ago. We open a second warehouse this week and we need them."],
    ["assistant", 2.025, "I am sorry about that. A person from Customer support can check your order. Please wait a moment."],
    ["system", 1.95, `${nameOf(member)} joined the conversation`, member],
    ["operator", 1.9, "Hi, I am taking over from here. I am sorry your scanners are late. I am asking the carrier for the new date now.", member],
    ["user", 1.85, "Thank you. Do we have to pay for the shipping?"],
  ]);
  edit("conv-week-1", {
    metadata: { ...live, escalatedAt: ago(2), operatorRequestFields: [{ label: "Email", value: "operations@blueharbor.example" }] },
    operator: { ...AI_OPERATOR, state: "held", memberId: member, memberName: nameOf(member), heldAt: ago(1.95) },
  });
  triage("conv-week-1", { status: "open", openedAt: ago(2), priority: "high", assigneeMemberId: member });
  clock("conv-week-1", "first_reply", ago(2), ago(1.9));
  clock("conv-week-1", "solve", ago(2), null);

  say("conv-week-4", [
    ["user", 20.98, "We stopped using Acme after six weeks. Invoice INV-2068 of €1,080 is still open. Can you cancel it?"],
    ["assistant", 20.975, "I cannot cancel an invoice. A person from Customer support can decide this with you."],
    ["user", 20.95, "Please. I do not know if I still have to pay it."],
    ["assistant", 20.945, "Your request is with Customer support now. They reply within 4 working hours."],
  ]);
  edit("conv-week-4", {
    metadata: {
      escalatedAt: ago(20.95), escalationChannelId: "ch-support-email", escalationOption: "Send us an email",
      csatScore: 2, csatComment: "I still do not know if we have to pay the invoice.",
      summary: {
        wants: "Fern and Co stopped using Acme after six weeks and want invoice INV-2068 of €1,080 cancelled.",
        answered: "A first payment can be refunded in full for 30 days. The assistant cannot cancel an invoice, so it passed the request to Customer support.",
        open: "Decide if invoice INV-2068 is cancelled. It is above €500, so the support lead has to agree.",
        throughMessageId: "conv-week-4-m4", generatedAt: ago(19), modelId: MODEL.modelId,
      },
    },
  });
  triage("conv-week-4", { status: "open", openedAt: ago(20.95), priority: "high", assigneeMemberId: "u-andrea" });

  // Mei asked for a person, the wait ran out and nobody has written yet.
  edit("conv-week-8", {
    metadata: { ...live, escalatedAt: ago(56), operatorRequestFields: [{ label: "Email", value: "mei@lumastore.example" }] },
    operator: {
      ...AI_OPERATOR, state: "waiting", waitingSince: ago(56), waitingHelpDeskId: "desk-support", waitingChannelId: "ch-support-live",
      waitTimeoutMinutes: 10, assignedMemberId: "u-martina", assignedAt: ago(56),
    },
  });
  triage("conv-week-8", { status: "open", openedAt: ago(56), priority: "urgent", assigneeMemberId: member, assignedAt: ago(3), assignedBy: "u-martina" });
  clock("conv-week-8", "first_reply", ago(56), null);
  clock("conv-week-8", "solve", ago(56), null);

  triage("conv-week-12", { status: "closed", closedAt: ago(148), priority: "low", assigneeMemberId: "u-martina" });
  const ratings = [["conv-week-2", 5], ["conv-week-3", 5, "Quick and clear, thank you."], ["conv-week-6", 4], ["conv-week-7", 5], ["conv-week-9", 4]] as const;
  for (const [id, csatScore, csatComment] of ratings) edit(id, { metadata: { csatScore, ...(csatComment ? { csatComment } : {}) } });

  // The weeks before: every escalation is closed, and about a third of the visitors rated the chat.
  const handled = new Map(HANDLED.map((row) => [`conv-past-${row[0]}`, row]));
  const past = [...store.conversations.values()].filter((row) => row.id.startsWith("conv-past-"));
  const random = seededRandom(0x0de5_c0de);
  /** Two years of requests: a person joins, answers and closes, and one in eight waits too long. */
  const answerOld = (row: Conversation) => {
    const { escalated, userName } = row.metadata;
    if (random() < 0.34) {
      const roll = random();
      edit(row.id, { metadata: { csatScore: escalated ? 2 + Math.floor(roll * 4) : roll < 0.12 ? 2 : roll < 0.24 ? 3 : roll < 0.55 ? 4 : 5 } });
    }
    if (!escalated) return;
    const started = hoursSince(row.updatedAt);
    const operators = ["u-martina", "u-valeria", "u-andrea", "u-marco"].filter((id) => Date.parse(store.members.get(id)!.createdAt!) < Date.parse(row.updatedAt));
    const operator = operators[Math.floor(random() * operators.length)] ?? member;
    const reply = random() < 0.12 ? 6 + random() * 5 : 0.2 + random() * 1.8;
    const close = reply + 0.3 + random() * 3;
    triage(row.id, { status: "closed", closedAt: ago(started - close), priority: random() < 0.2 ? "high" : "medium", assigneeMemberId: operator });
    edit(row.id, { metadata: { ...live, escalatedAt: row.updatedAt } });
    clock(row.id, "first_reply", row.updatedAt, ago(started - reply));
    clock(row.id, "solve", row.updatedAt, ago(started - close));
    say(row.id, [
      ["system", started - reply + 0.05, `${nameOf(operator)} joined the conversation`, operator],
      ["operator", started - reply, `Hi ${userName!.split(" ")[0]}, ${REPLIES[topicOfConversation.get(row.id)!]}`, operator],
    ]);
  };
  past.forEach((row) => {
    if (!handled.has(row.id)) return answerOld(row);
    const started = hoursSince(row.updatedAt);
    const [, name, city, operator, reply, replyAfter, closeAfter, csatScore, csatComment] = handled.get(row.id)!;
    triage(row.id, {
      status: "closed", closedAt: ago(started - closeAfter), priority: "medium", assigneeMemberId: operator,
    });
    edit(row.id, { metadata: { ...live, userName: name, userRole: "Customer", city, escalatedAt: row.updatedAt, csatScore, ...(csatComment ? { csatComment } : {}) } });
    clock(row.id, "first_reply", row.updatedAt, ago(started - replyAfter));
    clock(row.id, "solve", row.updatedAt, ago(started - closeAfter));
    say(row.id, [["system", started - replyAfter + 0.05, `${nameOf(operator)} joined the conversation`, operator], ["operator", started - replyAfter, reply, operator]]);
  });

  const notes = [
    ["note-1", "conv-week-1", "u-martina", `The carrier answers before the end of today. @[${nameOf(member)}](member:${member}) can you tell them that the shipping cost is on us?`, [member], 1.7],
    ["note-2", "conv-week-4", "u-andrea", "The invoice is €1,080. The handbook sends refunds above €500 to the support lead, so I asked for a decision.", [], 18],
    ["note-3", "conv-week-8", "u-martina", "I cannot find a new date for this order. Somebody has to write to Mei today.", [], 3],
  ] as const;
  for (const [id, conversationId, authorMemberId, body, mentions, hours] of notes) {
    store.conversationNotes.set(id, {
      id, organizationId: org, conversationId, authorMemberId, body, mentions: [...mentions], createdAt: ago(hours), editedAt: null, deletedAt: null,
    });
  }
}

/** The people who left an email with a help desk. Nobody signs in at Acme, so every email here was typed. */
function seedContacts(store: MockStore, org: string) {
  const lastWrote = new Map<string, string>();
  for (const row of store.messages.values()) {
    if (row.role === "user" && row.createdAt > (lastWrote.get(row.conversationId) ?? "")) lastWrote.set(row.conversationId, row.createdAt);
  }
  const people = [
    ["ct-blue-harbor", "Blue Harbor team", "operations@blueharbor.example", [["Company", "Blue Harbor"], ["Plan", "Business, 40 seats"], ["Renewal", "May 31, 2027"]], ["conv-week-1", "conv-past-39"]],
    ["ct-fern", "Fern and Co", "accounts@fernandco.example", [["Company", "Fern and Co"], ["Plan", "Business, 12 seats"]], ["conv-week-4", "conv-past-11"]],
    ["ct-mei", "Mei Lin", "mei@lumastore.example", [["Company", "Luma Store"]], ["conv-week-8"]],
    ["ct-northwind", "Northwind operations", "operations@northwind.example", [["Company", "Northwind"], ["Plan", "Business, 120 seats"]], ["conv-past-46"]],
    ["ct-omar", "Omar Haddad", "omar@haddadtools.example", [["Company", "Haddad Tools"]], ["conv-past-4"]],
  ] as const;
  // Everybody else who asked for a person in the past two years, newest first.
  const asked = [...store.conversations.values()].filter((row) => row.metadata.escalated);
  const regulars = CUSTOMERS.flatMap(([name, company, plan]) => {
    const theirs = asked.filter((row) => row.metadata.userName === name).map((row) => row.id);
    const [first, last] = [name.split(" ")[0]!.toLowerCase(), slug(company)];
    return theirs.length ? [[`ct-${last}`, name, `${first}@${last}.example`, [["Company", company], ["Plan", plan]], theirs] as const] : [];
  });
  for (const [id, name, email, fields, conversationIds] of [...people, ...regulars]) {
    const seen = conversationIds.map((conversationId) => store.conversations.get(conversationId)!);
    const first = seen.at(-1)!.createdAt;
    store.contacts.set(id, {
      id, organizationId: org, name, email, fields: fields.map(([label, value]) => ({ label, value })), createdAt: first, updatedAt: seen[0]!.updatedAt,
    });
    store.contactIdentities.set(JSON.stringify([org, "email", email]), { organizationId: org, kind: "email", value: email, contactId: id, verified: false });
    for (const conversation of seen) {
      const wrote = lastWrote.get(conversation.id)!;
      store.contactConversations.set(conversation.id, {
        conversationId: conversation.id, organizationId: org, contactId: id, assistantId: SUPPORT, matchedBy: "typed_email",
        firstSeenAt: conversation.createdAt, lastSeenAt: wrote,
      });
    }
  }
  const notes = [
    ["ctn-1", "ct-blue-harbor", "u-valeria", "They open a second warehouse this week. Late scanners cost them more than most customers.", 30],
    ["ctn-2", "ct-fern", "u-andrea", "Prefers email. Two open points: the invoice and the refund rule after 30 days.", 18],
  ] as const;
  for (const [id, contactId, authorMemberId, body, hours] of notes) {
    store.contactNotes.set(id, { id, organizationId: org, contactId, authorMemberId, body, createdAt: ago(hours), editedAt: null });
  }
}

/** One finished email thread, older than this week: a scripted answer counts twelve chats in it. */
function seedEmail(store: MockStore, org: string) {
  const id = "conv-email-1";
  const addressId = "eml-support";
  const correspondent = "accounts@northwind.example";
  const at = ago(24 * 30);
  store.emailAddresses.set(addressId, { id: addressId, organizationId: org, assistantId: SUPPORT, localPart: "acme-7k2m9q", enabled: true, createdBy: "u-marco", createdAt: at, updatedAt: at });
  store.conversations.set(id, {
    id, assistantId: SUPPORT, teammateId: null, subjectType: "visitor", subjectId: `email-${id}`, collectionId: null, title: "Copy of our Q3 invoice",
    metadata: { origin: "email" }, sessionState: {}, sessionVersion: 0, pinned: false,
    triage: { ...NO_TRIAGE, status: "closed", closedAt: ago(213), labelIds: ["lbl-billing"], assigneeMemberId: "u-martina", assignedAt: ago(215.5), assignedBy: "u-martina" },
    createdAt: ago(216), updatedAt: ago(214),
  });
  store.emailThreads.set(id, { id, organizationId: org, addressId, replyToken: "sample-thread-token-1", correspondent, subject: "Copy of our Q3 invoice", createdAt: ago(216) });
  const emails = [
    ["in", 216, "Hello,\n\ncould you send us the Q3 invoice again? We need it for our books.\n\nNorthwind accounts", null],
    ["out", 215, "Hi,\n\nthe Q3 invoice is €10,800 and it is paid. I sent the copy to your billing address again.\n\nAcme Support", null],
    ["in", 214, "Thank you, it arrived.", "On the Q3 invoice, Acme Support wrote:\n> the Q3 invoice is €10,800 and it is paid."],
  ] as const;
  emails.forEach(([direction, hours, text, quotedText], i) => {
    const messageId = `${id}-m${i + 1}`;
    const incoming = direction === "in";
    store.messages.set(messageId, {
      id: messageId, conversationId: id, role: incoming ? "user" : "operator", content: [{ type: "text", text }], flowId: null, flowName: null, feedback: 0, trace: null,
      ...(incoming ? {} : { authorMemberId: "u-martina", authorName: memberDisplayName(store.members.get("u-martina")!) }), createdAt: ago(hours),
    });
    store.emailMessages.set(messageId, {
      id: messageId, organizationId: org, conversationId: id, addressId, correspondent, sender: null, direction, providerEmailId: null,
      rfcMessageId: `<${messageId}@northwind.example>`, quotedText, automatic: false, attachments: [],
      authentication: incoming ? { spf: "pass", dkim: "pass", dmarc: "pass" } : null, status: incoming ? "received" : "sent", createdAt: ago(hours),
    });
  });
}

/** One run for each answer of the past four weeks, and those the missed targets started. */
function seedFlowRuns(store: MockStore, org: string) {
  const calendars: BusinessHours[] = [store.businessHours.get(SUPPORT_HOURS)!];
  const add = (id: string, flow: Flow, conversationId: string, createdAt: string, steps: FlowRunStep[], pausedMs = 0) => {
    const { failedAction, failedMessage } = flowRunFailure(steps);
    const durationMs = steps.reduce((total, step) => total + step.durationMs, 0);
    store.httpFlowRuns.set(id, {
      id, organizationId: org, assistantId: flow.assistantId, flowId: flow.id, publicationId: null, trigger: flow.trigger,
      eventType: flow.triggerSettings.internalEvent?.type ?? null, method: null, status: null, state: flowRunState(steps), steps, conversationId,
      ran: steps.map((step) => step.type as Flow["actions"][number]), failedAction, failedMessage, durationMs, createdAt,
      finishedAt: new Date(Date.parse(createdAt) + durationMs + pausedMs).toISOString(),
    });
  };
  const answers = [...store.messages.values()].filter((row) => /-a2?$/.test(row.id) && row.flowId && hoursSince(row.createdAt) < 24 * 29);
  answers.forEach((answer, n) => {
    const flow = store.flows.get(answer.flowId!)!;
    const taken: Record<string, string> = {};
    const steps = flowActionSteps(flow).flatMap((step, index): FlowRunStep[] => {
      if (!stepRuns(step, taken)) return [];
      const done = { path: String(index), ...(flow.actionSettings.steps ? { stepId: step.id } : {}), type: step.action, state: "succeeded" as const, durationMs: step.action === "search_knowledge" ? 1500 + ((n * 137) % 1400) : 3 };
      // The answer had arrived, so only its suggestions are missing.
      if (step.action === "follow_up_questions" && n % 11 === 5) return [{ ...done, state: "failed", durationMs: 8000, detail: "The model took too long to answer." }];
      if (step.action !== "branch") return [done];
      const path = chooseBranchPath(step.settings.branch!, {}, calendars, new Date(answer.createdAt));
      taken[step.id] = path.id;
      return [{ ...done, detail: `Path taken: ${path.label}` }];
    });
    add(`run-${answer.id}`, flow, answer.conversationId, answer.createdAt, steps, steps.some((step) => step.type === "wait") ? 600_000 : 0);
  });
  const alert = store.flows.get("flow-support-late-reply-alert")!;
  for (const target of store.responseTargets.values()) {
    if (store.responseTargetNotices.get(target.id) !== "missed") continue;
    const failed = target.conversationId === "conv-past-46";
    add(`run-${target.id}`, alert, target.conversationId, target.dueAt, [
      { path: "0", type: "send_email", state: failed ? "failed" : "succeeded", durationMs: failed ? 5200 : 640, ...(failed ? { detail: "The email could not be sent." } : {}) },
    ]);
  }
}

/** Two finished exports. The file is made from the same rows when somebody downloads it (`/api/insights/exports`). */
function seedExports(store: MockStore, org: string, member: string) {
  const day = (back: number) => ago(24 * back).slice(0, 10);
  const jobs = [
    ["export-demo-done", "Last 30 days", "insights_overview", "csv", 30, 0.71],
    ["export-demo-year", "Conversations of the year", "insights_overview", "xlsx", HISTORY_DAYS, 24 * 5],
  ] as const;
  for (const [id, name, kind, format, days, hours] of jobs) {
    store.exportJobs.set(id, {
      id, organizationId: org, kind, status: "done", format, params: { name, kind, from: day(days - 1 + Math.floor(hours / 24)), to: day(Math.floor(hours / 24)), aggregate: days > 90 ? "monthly" : "daily" },
      storagePath: `org/${org}/exports/${id}.${format}`, error: "", attempts: 1, maxAttempts: 3, lockedAt: null, lockedBy: null,
      requestedBy: member, createdAt: ago(hours), updatedAt: ago(hours - 0.01),
    });
  }
}

/** One notice of each kind that has something to open, beside the three about Tasks. */
function seedNotifications(store: MockStore, org: string, member: string) {
  const base = { organizationId: org, recipientId: member, commentId: null, actorMemberId: null, actorTeammateId: null, archivedAt: null, snoozedUntil: null, projectId: null, taskId: null };
  const missed = [...store.responseTargets.values()].filter((target) => target.conversationId === "conv-week-8" && store.responseTargetNotices.get(target.id) === "missed");
  const rows: MemberNotification[] = [
    { ...base, id: "ntf-note", kind: "conversation_mentioned", conversationId: "conv-week-1", noteId: "note-1", actorMemberId: "u-martina", createdAt: ago(1.7), readAt: null },
    { ...base, id: "ntf-given", kind: "conversation_given", conversationId: "conv-week-8", actorMemberId: "u-martina", createdAt: ago(3), readAt: null },
    ...missed.map((target): MemberNotification => ({
      ...base, id: `ntf-${target.id}`, kind: "response_target_missed", conversationId: target.conversationId, responseTargetId: target.id, createdAt: target.dueAt, readAt: null,
    })),
    { ...base, id: "ntf-export", kind: "export_ready", exportJobId: "export-demo-done", createdAt: ago(0.7), readAt: ago(0.5) },
    { ...base, id: "ntf-alert", kind: "alert_raised", alertId: "alert-crawl", createdAt: ago(30), readAt: ago(28) },
    { ...base, id: "ntf-done", kind: "improvement_closed", improvementId: "imp-5", actorMemberId: "u-martina", createdAt: ago(48), readAt: ago(47) },
  ];
  for (const row of rows) store.memberNotifications.set(row.id, row);
}
