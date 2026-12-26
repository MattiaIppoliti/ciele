import type {
  Concept,
  Conversation,
  Flow,
  ImprovementPriority,
  ImprovementStatus,
  Source,
  StoredMessage,
  StoredTurnTrace,
  SupportChannel,
  Teammate,
} from "@agent-hub/core";
import {
  DEFAULT_AI_DISCLAIMER,
  DEFAULT_FLOWS,
  defaultChannelAvailability,
  defaultChannelConversationData,
  okfActor,
} from "@agent-hub/core";

import type { MockStore } from "./mock";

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
 */

/** Whether this process is the public demo. The web app's twin is `lib/demo/mode.ts`. */
export function isPublicDemoStore(): boolean {
  return process.env.NEXT_PUBLIC_CIELE_DEMO === "1" && !process.env.NEXT_PUBLIC_SUPABASE_URL;
}

const SUPPORT = "Vrp47KxooVPk";
const TEAM = "GlQMYjuZ6xcO";
const MODEL = { modelProvider: "google" as const, modelId: "gemini-3.5-flash" };
const HOUR = 3_600_000;

const ago = (hours: number) => new Date(Date.now() - hours * HOUR).toISOString();

export function seedPublicDemo(store: MockStore, org: string, member: string): void {
  seedAssistants(store, org);
  seedKnowledge(store, org, member);
  seedHelpDesks(store, org);
  seedInbox(store);
  seedImprovements(store, org, member);
  seedTeammates(store, org, member);
  seedChannels(store, org, member);
  seedExtras(store, org, member);
}

// ---------------------------------------------------------------------------
// Assistants and Flows

function seedAssistants(store: MockStore, org: string) {
  const at = ago(24 * 40);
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
    updatedAt: ago(20),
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
  });
  store.assistants.set(TEAM, {
    ...base,
    id: TEAM,
    title: "Acme Team Guide",
    nickname: "Team Guide",
    description: "Helps people who work at Acme: time off, equipment, expenses and the support handbook.",
    welcomeMessage: "Hi! Ask me about working at Acme.",
    suggestedQuestions: ["How do I reset my password?", "What does the Business plan include?", "Talk to a person"],
    style: { brandColor: "#0f766e", position: "right" },
    helpDeskSettings: { aiRecommended: true, contactButtonLabel: "Ask the office", selectedIds: ["desk-support"] },
    quickReplies: [],
  });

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
      actions: ["search_knowledge", "show_button"],
      actionSettings: {
        show_button: { label: "Track my order", type: "external_link", url: "https://acme.example/orders" },
      },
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
  ["plans", "Plans and prices", "Starter costs €12 per seat a month, for up to 10 seats. Business costs €30 per seat a month and adds unlimited warehouses, single sign on, the API and support replies within 4 hours. Enterprise adds a named contact and a 99.9% uptime agreement; the price is agreed with sales."],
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

function seedKnowledge(store: MockStore, org: string, member: string) {
  const at = ago(24 * 12);
  const collections = [
    [`org-library-${org}`, "Knowledge Library", "Organization-wide knowledge added from the Knowledge hub"],
    ["col-help", "Help center", "The public help articles and the FAQs"],
    ["col-contracts", "Contracts and billing", "Customer contracts and the invoice list"],
    ["col-handbook", "Team handbook", "How the support team works"],
  ] as const;
  for (const [id, name, description] of collections) {
    store.collections.set(id, { id, organizationId: org, name, description, createdAt: at });
  }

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
      excluded: false, recrawlSchedule: null, summary: null, summaryGenerated: null, createdAt: at,
    });
    store.chunks.set(`chunk-${id}`, {
      id: `chunk-${id}`, conceptId: id, collectionId, sourceId, content: `${frontmatter.title}\n\n${body}`, embedding: null,
    });
  };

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
  const at = ago(24 * 38);
  const desks = [
    ["desk-support", "Customer support", "Accounts, orders, deliveries and refunds. The team replies within 4 working hours."],
    ["desk-sales", "Sales", "Plans, prices, contracts and demos for new and current customers."],
  ] as const;
  for (const [id, name, description] of desks) {
    store.helpDesks.set(id, {
      id, organizationId: org, name, description, autoGenerateImprovements: id === "desk-support",
      ticketingIntegration: null, ticketingTarget: null, createdAt: at, updatedAt: at,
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
      ...base, id: "ch-sales-email", helpDeskId: "desk-sales", kind: "email", name: "Write to sales", position: 0,
      config: { destinationEmail: "sales@acme.example" }, formTitle: "Tell us about your team",
      form: [field("f-email", "user_email", "Email"), field("f-text", "long_text", "Message")],
      confirmationMessage: "Thanks! Sales replies within one working day. This is a demo, so nothing was sent.",
    },
  ];
  for (const channel of channels) store.supportChannels.set(channel.id, channel);
  for (const [i, memberId] of ["u-martina", "u-andrea"].entries()) {
    store.helpDeskOperators.set(`op-${i}`, {
      id: `op-${i}`, organizationId: org, helpDeskId: "desk-support", memberId, capacity: 3, createdAt: at, updatedAt: at,
    });
  }
}

// ---------------------------------------------------------------------------
// Inbox

type Topic = "password" | "delivery" | "plans" | "refund" | "scanner" | "export";

const TOPICS: Record<Topic, { question: string; answer: string; concept: string; title: string; source: string; flow: string }> = {
  password: { question: "How do I reset my password?", answer: "Open the sign in page and choose **Forgot password**. We email you a reset link that works for 30 minutes.", concept: "concept-reset-your-password", title: "Reset your password", source: "Acme help center", flow: "Default behavior" },
  delivery: { question: "My scanners have not arrived. When will they be here?", answer: "Scanners usually arrive within 5 working days. If yours are late, we refund the shipping cost and send you a new date the same day.", concept: "concept-delivery-times", title: "Scanner delivery times", source: "Acme help center", flow: "Delivery status" },
  plans: { question: "What does the Business plan include?", answer: "Business costs €30 per seat a month. It adds unlimited warehouses, single sign on, the API and support replies within 4 hours.", concept: "concept-plans", title: "Plans and prices", source: "Acme help center", flow: "Plans and prices" },
  refund: { question: "Can I get a refund after 30 days?", answer: "A first payment can be refunded in full for 30 days. I could not find a rule for later requests, so a person should check yours.", concept: "concept-refunds", title: "Refunds", source: "Acme help center", flow: "Default behavior" },
  scanner: { question: "How do I connect a new scanner?", answer: "Hold the trigger for 5 seconds until the light turns blue, then choose **Add scanner** in the app and scan the code on the screen.", concept: "concept-connect-a-scanner", title: "Connect a scanner", source: "Acme help center", flow: "Default behavior" },
  export: { question: "Can I export my orders to Excel?", answer: "Yes. Open **Orders**, choose **Export** and pick CSV or Excel. The file arrives by email within a few minutes.", concept: "concept-faq-export", title: "Can I export my orders?", source: "Can I export my orders?", flow: "Default behavior" },
};

/** The past week, written by hand: [topic, hours ago, name, city, rating, escalated]. */
const WEEK: readonly [Topic, number, string | null, string, -1 | 0 | 1, boolean][] = [
  ["delivery", 2, "Blue Harbor team", "Rotterdam", -1, true],
  ["password", 5, null, "Dublin", 1, false],
  ["plans", 9, "Priya", "London", 1, false],
  ["refund", 21, "Fern and Co", "Bristol", -1, true],
  ["delivery", 27, null, "Lyon", 0, false],
  ["password", 33, "Jonas", "Hamburg", 1, false],
  ["scanner", 50, null, "Madrid", 1, false],
  ["delivery", 56, "Mei", "Milan", 0, true],
  ["export", 74, null, "Porto", 1, false],
  ["plans", 80, null, "Vienna", 0, false],
  ["password", 101, null, "Paris", 0, false],
  ["refund", 128, "Omar", "Leeds", 0, false],
];

function answerTrace(id: string, topic: (typeof TOPICS)[Topic]): StoredTurnTrace {
  return {
    searchCount: 1,
    steps: [
      { id: `${id}-s1`, kind: "step", stage: "classify", label: "Classifying intent", status: "done", detail: `Matched flow “${topic.flow}”` },
      { id: `${id}-s2`, kind: "tool", tool: "searchKnowledge", label: `Searching knowledge for “${topic.title}”`, input: { queries: [topic.title] }, status: "done", detail: "3 concepts found", durationMs: 380 },
      { id: `${id}-s3`, kind: "tool", tool: "readyToAnswer", label: "Getting ready to answer…", input: { status: "answer" }, status: "done", detail: "Ready to answer", result: { status: "answer" }, durationMs: 0 },
    ],
  };
}

function addVisitorConversation(
  store: MockStore,
  id: string,
  [topicKey, hours, name, city, feedback, escalated]: (typeof WEEK)[number]
) {
  const topic = TOPICS[topicKey];
  const conversation: Conversation = {
    id, assistantId: SUPPORT, teammateId: null, subjectType: "visitor", subjectId: `visitor-${id}`,
    collectionId: "col-help", title: topic.question,
    metadata: {
      ...(name ? { userName: name, userRole: "Customer" } : {}),
      launchUrl: "https://acme.example/support", os: "Windows", browser: "Google Chrome", language: "en-GB", city,
      resolution: "1920x1080", escalated,
      ...(escalated ? { escalationHelpDesk: "Customer support", escalationHelpDeskId: "desk-support", escalationSummary: `The customer asked: ${topic.question}` } : {}),
    },
    sessionState: {}, sessionVersion: 0, pinned: false, createdAt: ago(hours + 0.05), updatedAt: ago(hours),
  };
  store.conversations.set(id, conversation);
  const flowId = `flow-support-${slug(topic.flow)}`;
  const messages: StoredMessage[] = [
    { id: `${id}-q`, conversationId: id, role: "user", content: [{ type: "text", text: topic.question }], flowId: null, flowName: null, feedback: 0, trace: null, createdAt: ago(hours + 0.05) },
    {
      id: `${id}-a`, conversationId: id, role: "assistant",
      content: [
        { type: "text", action: "search_knowledge", text: topic.answer },
        { type: "sources", action: "search_knowledge", sources: [{ conceptId: topic.concept, conceptTitle: topic.title, collectionName: "Help center", sourceName: topic.source }] },
        ...(escalated ? [{ type: "help_desk", action: "suggest_help_desk", label: "Contact support" }] : []),
      ],
      flowId, flowName: topic.flow, feedback, trace: answerTrace(id, topic), createdAt: ago(hours + 0.045),
    },
  ];
  for (const message of messages) store.messages.set(message.id, message);
}

function seedInbox(store: MockStore) {
  WEEK.forEach((row, i) => addVisitorConversation(store, `conv-week-${i + 1}`, row));
  // The five weeks before, so Insights has a line to draw. All older than seven
  // days: "this week" in a scripted answer means the twelve above.
  const topics = Object.keys(TOPICS) as Topic[];
  const cities = ["London", "Berlin", "Lisbon", "Oslo", "Turin", "Ghent", "Prague"];
  for (let i = 0; i < 84; i += 1) {
    const hours = 8 * 24 + i * 7.7;
    const rating = i % 9 === 4 ? -1 : i % 3 === 0 ? 1 : 0;
    addVisitorConversation(store, `conv-past-${i + 1}`, [topics[(i * 5 + (i >> 2)) % topics.length], hours, null, cities[i % cities.length], rating, i % 7 === 3]);
  }
}

// ---------------------------------------------------------------------------
// Improvements

function seedImprovements(store: MockStore, org: string, member: string) {
  type Row = [string, string, ImprovementStatus, ImprovementPriority, string[], string | null, string | null, number];
  const rows: Row[] = [
    ["Say what happens with a refund after 30 days", "Two customers asked this week. The help article stops at 30 days, so the answer sends everybody to a person.", "to_do", "high", ["refunds"], "u-martina", "conv-week-4-a", 20],
    ["Give a delivery date, not only the general rule", "Customers with a late order want their own date. The answer repeats the 5 working days.", "to_do", "high", ["deliveries"], null, "conv-week-1-a", 2],
    ["Explain passwords for single sign on", "The answer sends people to a reset link that does not work when their company manages the password.", "in_progress", "medium", ["accounts"], "u-andrea", "conv-week-11-a", 98],
    ["Add the yearly price to the plans answer", "People ask for the price of a year right after the price of a month.", "in_review", "low", ["plans"], "u-valeria", "conv-week-10-a", 78],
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

function seedTeammates(store: MockStore, org: string, member: string) {
  const at = ago(24 * 30);
  const people: Pick<Teammate, "id" | "name" | "title" | "roleDescription" | "collectionIds" | "systemKind">[] = [
    { id: "tm-ciele", name: "Ciele AI", title: "", roleDescription: "", collectionIds: [], systemKind: "ciele_ai" },
    { id: "tm-nora", name: "Nora", title: "Support", roleDescription: "Follows escalations, drafts replies to customers and keeps the help articles complete.", collectionIds: ["col-help", "col-handbook"], systemKind: null },
    { id: "tm-leo", name: "Leo", title: "Sales", roleDescription: "Knows every contract, prepares customer calls and compares plans.", collectionIds: ["col-contracts", "col-help"], systemKind: null },
    { id: "tm-iris", name: "Iris", title: "Operations", roleDescription: "Writes the weekly report, turns notes into tasks and watches the due dates.", collectionIds: ["col-handbook"], systemKind: null },
  ];
  for (const person of people) {
    store.teammates.set(person.id, {
      ...person, organizationId: org, avatarSeed: person.id, ownerId: member, editorIds: [], visibility: "org", sourceIds: [],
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
    ["rtn-iris", "tm-iris", "Write the weekly report: what was finished, what is late and what needs a decision.", "weekly", 8, 80],
    ["rtn-nora", "tm-nora", "List the escalations nobody has answered yet, oldest first.", "daily", 7, 9],
  ] as const;
  for (const [id, teammateId, instruction, cadence, hour, hours] of routines) {
    store.teammateRoutines.set(id, {
      id, organizationId: org, teammateId, instruction, cadence, hour, enabled: true, createdBy: member,
      lastRunAt: ago(hours), lastStatus: "ok", lastDetail: "", createdAt: at, updatedAt: ago(hours),
    });
  }

  // The visitor's own past chats, so the sidebar and a reopened thread have content.
  const chats = [
    ["chat-leo", "tm-leo", 26, "Which contracts renew next year?", "One contract ends next year: **Blue Harbor**, on May 31, 2027. It renews for 12 months unless they cancel 30 days before.\n\nNorthwind runs until February 29, 2028.", [["concept-blue-harbor", "Blue Harbor contract.pdf"], ["concept-northwind", "Northwind contract.pdf"]]],
    ["chat-nora", "tm-nora", 52, "What do we promise when a delivery is late?", "An apology, a new date the same day and a refund of the shipping cost.\n\nThe handbook also asks us to reply within 4 working hours.", [["concept-delivery-times", "Scanner delivery times"], ["concept-handbook", "Support handbook.docx"]]],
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
        ...(sources.length > 0 ? [{ type: "sources", action: "search_knowledge", sources: sources.map(([conceptId, conceptTitle]) => ({ conceptId, conceptTitle, collectionName: "Contracts and billing", sourceName: conceptTitle })) }] : []),
      ],
      flowId: null, flowName: null, feedback: 0,
      trace: { searchCount: 1, steps: [{ id: `${id}-s`, kind: "tool", tool: "searchKnowledge", label: `Searching knowledge for “${question}”`, input: { queries: [question] }, status: "done", detail: `${Math.max(1, sources.length)} concepts found`, durationMs: 420 }] },
      createdAt: ago(hours + 0.045),
    });
  }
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
    id: "conn-google", organizationId: org, type: "api_key", provider: "google", displayName: "Google (demo)",
    encryptedKey: null, keyHint: "demo", config: {}, createdBy: member, createdAt: at, preferredForEmbedding: false,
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
    ["alert-crm", "integration", "CRM access expired", "The access of the CRM connection ran out. It was connected again and the sync restarted.", "resolved", 90, 82],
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
}

function seedEvaluation(store: MockStore, org: string) {
  const at = ago(46);
  const examples = (["password", "delivery", "plans", "scanner", "export"] as const).map((topic) => ({
    id: `ex-${topic}`,
    inputs: { question: TOPICS[topic].question },
    reference_outputs: { answer_contains: [TOPICS[topic].answer.split(" ").slice(0, 2).join(" ")], flow_name: TOPICS[topic].flow },
  }));
  const candidates = [
    { provider: "google" as const, modelId: "gemini-3.5-flash" },
    { provider: "openai" as const, modelId: "gpt-5.4-mini" },
  ];
  store.evaluationDatasets.set("eval-questions", { id: "eval-questions", organizationId: org, name: "Common customer questions", examples, createdAt: at, updatedAt: at });
  store.evaluationRuns.set("eval-run-1", {
    id: "eval-run-1", organizationId: org, assistantId: SUPPORT, assistantName: "Acme Support", assistantModel: candidates[0],
    datasetId: "eval-questions", datasetName: "Common customer questions", examples, stage: "answer", candidates, status: "completed",
    results: candidates.flatMap((candidate, c) =>
      examples.map((example, i) => ({
        exampleId: example.id, candidate, answer: TOPICS[example.id.slice(3) as Topic].answer,
        flowId: `flow-support-${slug(TOPICS[example.id.slice(3) as Topic].flow)}`, flowName: TOPICS[example.id.slice(3) as Topic].flow,
        sourceUrls: ["https://help.acme.example"], latencyMs: 1500 + i * 210 + c * 640, inputTokens: 4200 + i * 130, outputTokens: 240 + i * 18,
        costEur: c === 0 ? 0.0021 : 0.0034, accuracy: !(c === 1 && i === 3), autonomous: true, error: null,
      }))
    ),
    error: null, createdAt: at, updatedAt: ago(45.9),
  });
}
