import type { ChatReplyPart } from "@agent-hub/agent/client";
import type { FlowPatch } from "@agent-hub/core";

import { DEMO_PRESETS, type DemoPersona } from "./presets";

/**
 * What the public demo's chats answer.
 *
 * A preset message, and each follow-up it offers, has its own steps, answer and
 * sources. Everything else gets one of {@link GENERIC}, with steps that quote
 * what was typed. No model runs.
 *
 * The figures are the ones the demo's own pages show. They come from
 * `packages/db/src/public-demo-seed.ts`, and `scripts.test.ts` compares them.
 */

/** One row in the Thinking panel. */
export type DemoStep =
  | { thought: string }
  | { tool: string; label: string; found: string };

export type DemoSource = Extract<ChatReplyPart, { type: "sources" }>["sources"][number];

export interface DemoAnswer {
  steps: DemoStep[];
  text: string;
  sources?: DemoSource[];
  followUps?: string[];
  /** Offers the way to a person, as the runtime's own escalation part does. */
  helpDesk?: string;
  /** Who answers in a group chat; Nora when absent. */
  speaker?: "tm-nora" | "tm-leo" | "tm-iris";
  /** A second colleague in a group chat, after the first. */
  then?: DemoAnswer;
  /** The Flows Agent's change to the canvas. */
  flow?: { summary: string; patch: FlowPatch };
}

const search = (query: string, found: string): DemoStep => ({
  tool: "searchKnowledge",
  label: `Searching knowledge for “${query}”`,
  found,
});
const read = (name: string, found = "Read"): DemoStep => ({
  tool: "readKnowledgeSource",
  label: `Reading “${name}”`,
  found,
});
const look = (label: string, found: string): DemoStep => ({ tool: "listRecords", label, found });
const think = (thought: string): DemoStep => ({ thought });

const file = (id: string, name: string, collectionName = "Contracts and billing"): DemoSource => ({
  conceptId: `concept-${id}`,
  conceptTitle: name,
  collectionName,
  sourceName: name,
  sourceId: `src-${id}`,
});
const article = (id: string, title: string): DemoSource => ({
  conceptId: `concept-${id}`,
  conceptTitle: title,
  collectionName: "Help center",
  sourceName: "Acme help center",
  sourceId: "src-help",
});

const NORTHWIND = file("northwind", "Northwind contract.pdf");
const BLUE_HARBOR = file("blue-harbor", "Blue Harbor contract.pdf");
const INVOICES = file("invoices", "Invoice list.xlsx");
const HANDBOOK = file("handbook", "Support handbook.docx", "Team handbook");
const TIME_OFF = file("sp-time-off", "Time off policy.docx", "Team handbook");
const EXPENSES = file("sp-expenses", "Travel and expenses.docx", "Team handbook");
const LAPTOP = file("snow-laptop", "Request a laptop", "Team handbook");
const PASSWORD = article("reset-your-password", "Reset your password");
const PLANS = article("plans", "Plans and prices");
const CHANGE_PLAN = article("change-plan", "Change your plan");
const DELIVERY = article("delivery-times", "Scanner delivery times");
const REFUNDS = article("refunds", "Refunds");

type Scripts = Record<string, DemoAnswer>;

const CIELE: Scripts = {
  "Summarize this week's conversations": {
    steps: [
      look("Reading the Inbox for the past 7 days", "12 conversations"),
      think("Twelve conversations. I will group them by subject, then check which ones ended with a person."),
      look("Checking escalations and ratings", "3 escalated, 5 rated up, 2 rated down"),
    ],
    text: "**12 conversations this week.** The assistant solved 9 and passed 3 to a person.\n\n- **Deliveries:** 3, two of them escalated\n- **Passwords:** 3, all solved\n- **Plans:** 2, all solved\n- **Refunds:** 2, one escalated\n- **Scanner setup and exports:** 2, all solved\n\nCustomers rated 5 answers up and 2 down. Both low ratings are on questions the help center does not fully answer.\n\n**Next step:** fix the refund answer first, two customers asked about it.",
    followUps: ["Show the escalated conversations", "Which answers need fixing?"],
  },
  "Show the escalated conversations": {
    steps: [look("Filtering the Inbox by escalated", "3 conversations")],
    text: "Three conversations went to a person this week:\n\n1. **Blue Harbor team**, late scanners, the newest\n2. **Fern and Co**, refund after 30 days\n3. **Mei Lin**, late scanners\n\nAll three are with the **Customer support** desk. You find them in the Inbox with the Escalated filter.",
    followUps: ["Which answers need fixing?", "What is blocking the website relaunch?"],
  },
  "Which answers need fixing?": {
    steps: [
      look("Opening Improvements", "4 open items"),
      think("Two items have high priority and nobody has started them. Those come first."),
      look("Reading the linked conversations", "5 answers"),
    ],
    text: "Four answers are open. Start with these two:\n\n1. **IMP-1, refund after 30 days.** Two customers asked. The article stops at day 30, so everybody is sent to a person.\n2. **IMP-2, delivery date.** Customers want their own date and get the general rule.\n\n**IMP-3** (passwords with single sign on) is in progress and **IMP-4** (yearly price) is in review.\n\n**Next step:** IMP-1 already has a suggested answer. Read it and accept it.",
    followUps: ["Show the suggested answer for IMP-1", "Summarize this week's conversations"],
  },
  "Show the suggested answer for IMP-1": {
    steps: [look("Opening IMP-1", "1 suggested answer"), read("Refunds")],
    text: "**Can I get a refund after 30 days?**\n\n> After 30 days we do not refund a payment, but you can cancel the renewal at any time. If something went wrong on our side, contact support and we look at your case.\n\nIt is a draft. Once a person accepts it, the assistant uses it from the next question.",
    sources: [REFUNDS],
    followUps: ["Which answers need fixing?", "What is blocking the website relaunch?"],
  },
  "What is blocking the website relaunch?": {
    steps: [
      look("Opening the project Website relaunch", "6 tasks"),
      look("Checking dates and dependencies", "1 overdue, 1 blocked"),
      think("The launch brief waits for the pricing page. The footer links are late but block nothing else."),
    ],
    text: "Two things hold it back:\n\n1. **WEB-2, Review the pricing page copy.** It is in review with Martina and due tomorrow. **WEB-1, Write the launch brief**, waits for it.\n2. **WEB-3, Fix the broken footer links.** It is urgent and 2 days late. It blocks no other task.\n\nThe new hero (WEB-4) is done.\n\n**Next step:** ask Martina to finish the pricing copy today, then the brief can start.",
    followUps: ["Write a message to Martina", "Which answers need fixing?"],
  },
  "Write a message to Martina": {
    steps: [look("Reading WEB-2", "In review, due tomorrow"), think("Short and kind, with the reason it matters.")],
    text: "Here is a draft:\n\n> Hi Martina, the launch brief waits for the pricing page copy (WEB-2). Could you finish the review today? If something is missing, tell me and I will get it for you. Thank you!\n\nI can post it as a comment on the task once you say so.",
    followUps: ["What is blocking the website relaunch?", "Summarize this week's conversations"],
  },
};

const NORA: Scripts = {
  "Summarize open escalations": {
    steps: [
      look("Reading escalated conversations", "3 conversations"),
      read("Support handbook.docx"),
      think("The handbook asks for a reply within 4 working hours. Mei has waited the longest."),
    ],
    text: "Three escalations are open, oldest first:\n\n1. **Mei Lin, late scanners.** Waiting the longest. Needs a new date and a shipping refund.\n2. **Fern and Co, refund after 30 days.** Needs a decision, our rules stop at day 30.\n3. **Blue Harbor team, late scanners.** The newest one. They have 24 scanners in their contract, so this one is large.\n\n**Next step:** answer Mei now. Our promise is 4 working hours.",
    sources: [HANDBOOK],
    followUps: ["Draft a reply to Mei", "Find gaps in our help articles"],
  },
  "Draft a reply to Mei": {
    steps: [look("Opening the conversation with Mei", "2 messages"), read("Scanner delivery times")],
    text: "> Hi Mei, I am sorry your scanners are late. I am checking with the carrier now and will send you the new date today. We also refund the shipping cost, you do not need to do anything for it.\n>\n> Acme Support\n\n**Before you send it:** ask the warehouse for the date, I do not have it.",
    sources: [DELIVERY],
    followUps: ["Summarize open escalations", "Find gaps in our help articles"],
  },
  "Draft a reply to a late delivery": {
    steps: [
      search("late delivery promise", "2 concepts found"),
      read("Scanner delivery times"),
      read("Support handbook.docx"),
    ],
    text: "> Hi, I am sorry your order is late. It should have reached you within 5 working days.\n>\n> I will send you a new delivery date before the end of today, and we refund the shipping cost.\n>\n> If you need a scanner before then, tell me and I will look for a faster way.\n>\n> Acme Support\n\nIt follows our handbook: an apology, a new date and the shipping refund.",
    sources: [DELIVERY, HANDBOOK],
    followUps: ["Make it shorter", "Summarize open escalations"],
  },
  "Make it shorter": {
    steps: [think("Keep the apology, the date and the refund. Drop the rest.")],
    text: "> Hi, I am sorry your order is late. You get a new delivery date from me today, and we refund the shipping cost.\n>\n> Acme Support",
    sources: [HANDBOOK],
    followUps: ["Summarize open escalations", "Find gaps in our help articles"],
  },
  "Find gaps in our help articles": {
    steps: [
      look("Reading low rated answers", "2 conversations"),
      search("refund after 30 days", "1 concept found"),
      search("password with single sign on", "1 concept found"),
      think("The articles exist, but each one stops before the question customers really ask."),
    ],
    text: "Three gaps came up this week:\n\n1. **Refunds:** nothing about a request after 30 days\n2. **Deliveries:** the general rule, but no way to find your own date\n3. **Passwords:** one sentence for companies with single sign on, easy to miss\n\n**Next step:** write the refund rule first. Two customers asked and both answers ended in a dead end.",
    sources: [REFUNDS, DELIVERY, PASSWORD],
    followUps: ["Write the missing refund article", "Summarize open escalations"],
  },
  "Write the missing refund article": {
    steps: [read("Refunds"), read("Support handbook.docx"), think("I can state what we do today. The rule after day 30 needs a person to confirm it.")],
    text: "**Refunds after 30 days**\n\nAfter 30 days we do not refund a payment. You can cancel the renewal at any time, and your plan stays active until the end of the period.\n\nIf something went wrong on our side, contact support and we look at your case.\n\n**To confirm:** the handbook only says that refunds above €500 go to the support lead. Ask them to approve this text.",
    sources: [REFUNDS, HANDBOOK],
    followUps: ["Find gaps in our help articles", "Draft a reply to a late delivery"],
  },
};

const LEO: Scripts = {
  "Summarize contract": {
    steps: [
      search("Northwind contract", "1 concept found"),
      read("Northwind contract.pdf"),
      search("Northwind invoices", "1 concept found"),
      think("The terms are clear and every invoice is paid, so the renewal date is what matters."),
    ],
    text: "The **Northwind** contract is active: 120 seats on the Business plan, €43,200 a year, billed quarterly.\n\nIt runs from March 1, 2026 to February 29, 2028 and renews automatically unless cancelled 60 days before. All invoices are paid.\n\n**Next step:** book the renewal call by November 2027.",
    sources: [NORTHWIND, INVOICES],
    followUps: ["Draft the renewal email", "Show unpaid invoices"],
  },
  "Draft the renewal email": {
    steps: [read("Northwind contract.pdf"), think("The renewal is automatic, so the email is an invitation to talk, not a reminder to pay.")],
    text: "**Subject:** Your Acme plan for 2028\n\n> Hi,\n>\n> your Business plan with 120 seats runs until February 29, 2028 and renews by itself after that.\n>\n> Before it does, I would like to hear how the past two years went and whether 120 seats still fit your team. Would 30 minutes in November work for you?\n>\n> Best regards",
    sources: [NORTHWIND],
    followUps: ["Show unpaid invoices", "Prepare my next customer call"],
  },
  "Show unpaid invoices": {
    steps: [search("open invoices", "1 concept found"), read("Invoice list.xlsx")],
    text: "Northwind has none. Two other customers have an open invoice:\n\n- **Fern and Co:** INV-2068, €1,080, 12 days overdue\n- **Blue Harbor:** INV-2071, €3,600, not due yet\n\nTogether they are €4,680.\n\n**Next step:** write to Fern and Co. They also have an open refund request, so talk to Nora first.",
    sources: [INVOICES],
    followUps: ["Prepare my next customer call", "Summarize contract"],
  },
  "Prepare my next customer call": {
    steps: [
      search("Blue Harbor contract", "1 concept found"),
      read("Blue Harbor contract.pdf"),
      look("Checking their latest conversations", "1 escalated conversation"),
      read("Invoice list.xlsx"),
    ],
    text: "Your next call is with **Blue Harbor**.\n\n**Contract:** Business plan, 40 seats, €14,400 a year, until May 31, 2027. It includes 24 scanners.\n\n**Open points**\n- Their scanners are late and the conversation is with support\n- Invoice INV-2071 of €3,600 is open but not due yet\n\n**Ask them**\n1. How many people wait for a scanner today?\n2. Are 40 seats still enough?\n3. Who decides about the renewal in May?\n\n**Next step:** get the new delivery date from Nora before the call.",
    sources: [BLUE_HARBOR, INVOICES],
    followUps: ["Write the opening for the call", "Show unpaid invoices"],
  },
  "Write the opening for the call": {
    steps: [think("Start with the late scanners. They will bring it up anyway.")],
    text: "> Thanks for making the time. Before anything else: your scanners are late, and I am sorry. I have the new date here, and the shipping cost is on us.\n>\n> Once that is clear, I would like to hear how the first months went and what your team needs for next year.",
    sources: [BLUE_HARBOR],
    followUps: ["Prepare my next customer call", "Compare our plans"],
  },
  "Compare our plans": {
    steps: [search("plans and prices", "1 concept found"), read("Plans and prices")],
    text: "| | Starter | Business | Enterprise |\n|---|---|---|---|\n| Price per seat a month | €12 | €30 | Agreed with sales |\n| Seats | Up to 10 | No limit | No limit |\n| Warehouses | 1 | No limit | No limit |\n| Single sign on and API | No | Yes | Yes |\n| Support reply | Next working day | 4 hours | Named contact |\n\nMost customers move to **Business** when they need a second warehouse or an 11th seat.\n\n**Next step:** offer Enterprise only when they ask for an uptime agreement.",
    sources: [PLANS],
    followUps: ["Price 50 seats on Business", "Summarize contract"],
  },
  "Price 50 seats on Business": {
    steps: [read("Plans and prices"), think("50 seats at €30 a month, for 12 months.")],
    text: "**50 seats on Business cost €1,500 a month, €18,000 a year.**\n\nBilled quarterly, that is €4,500 every three months. The first payment can be refunded in full for 30 days.",
    sources: [PLANS, REFUNDS],
    followUps: ["Compare our plans", "Prepare my next customer call"],
  },
};

const IRIS: Scripts = {
  "Write the weekly report": {
    steps: [
      look("Reading Website relaunch", "6 tasks"),
      look("Reading Support operations", "3 tasks"),
      look("Counting conversations", "12 this week"),
      think("Finished work first, then what is late, then what needs a decision."),
    ],
    text: "**Weekly report**\n\n**Finished**\n- The new hero for the website (WEB-4)\n\n**In progress**\n- Launch brief (WEB-1), waiting for the pricing copy\n- Refund macro (OPS-2), with Andrea\n\n**Late**\n- Broken footer links (WEB-3), 2 days\n\n**Needs a decision**\n- Escalation rules (OPS-3) have no date yet\n\n**Support:** 12 conversations, 9 solved by the assistant, 3 passed to a person.",
    followUps: ["Shorten it for the leadership team", "Check overdue work"],
  },
  "Shorten it for the leadership team": {
    steps: [think("Three lines: where we stand, the risk, the decision.")],
    text: "The website relaunch is on track, with one late task (footer links, 2 days). Support handled 12 conversations and 9 needed no person. We need a date for the new escalation rules.",
    followUps: ["Check overdue work", "Turn these notes into tasks"],
  },
  "Turn these notes into tasks": {
    steps: [
      look("Reading the notes in Product launch", "4 messages"),
      look("Comparing with open tasks", "2 already exist"),
      think("The footer links and the pricing copy are already tasks. Three things are new."),
    ],
    text: "I read the notes in your **Product launch** group. Two points already have a task, and three are new:\n\n| Task | Owner | Due |\n|---|---|---|\n| Ask Valeria for two hero photos | Marco | In 2 days |\n| Tell current customers their price stays | Leo | In 5 days |\n| Test the site on a phone | Martina | In 7 days |\n\n**Next step:** say \"Create these tasks\" and I add them to Website relaunch.",
    followUps: ["Create these tasks", "Check overdue work"],
  },
  "Create these tasks": {
    steps: [look("Preparing 3 tasks for Website relaunch", "Waiting for you")],
    text: "The three tasks are ready for **Website relaunch**.\n\nIn your own workspace I would add them now and tell each owner. This is a demo, so nothing is saved and the board stays as it is.",
    followUps: ["Check overdue work", "Write the weekly report"],
  },
  "Check overdue work": {
    steps: [
      look("Checking due dates in 2 projects", "1 overdue"),
      think("One task is late. Two more are due in the next days, so I add them as a warning."),
    ],
    text: "One task is late:\n\n- **WEB-3, Fix the broken footer links.** Urgent, 2 days late, with you.\n\nTwo are close:\n\n- **WEB-1, Write the launch brief.** Due today, still blocked by the pricing copy.\n- **WEB-2, Review the pricing page copy.** Due tomorrow, with Martina.\n\n**Next step:** give WEB-3 to somebody who is free today. It is a small job.",
    followUps: ["Suggest a new plan for this week", "Write the weekly report"],
  },
  "Suggest a new plan for this week": {
    steps: [look("Reading who has time", "Andrea and Valeria"), think("Keep the launch date. Move only what blocks nothing.")],
    text: "1. **Today:** Valeria fixes the footer links (WEB-3)\n2. **Tomorrow:** Martina finishes the pricing copy (WEB-2)\n3. **The day after:** you write the launch brief (WEB-1)\n\nThe launch date does not move. The hero photo (WEB-6) can wait until the brief is done.",
    followUps: ["Check overdue work", "Turn these notes into tasks"],
  },
};

const CHANNEL: Scripts = {
  "Plan the product launch": {
    speaker: "tm-iris",
    steps: [look("Reading Website relaunch", "6 tasks, 1 overdue"), think("The content freeze is in two weeks, so I plan backwards from it.")],
    text: "Here is a plan in three steps:\n\n1. **This week:** footer links, pricing copy, launch brief\n2. **Next week:** hero photo and a test on a phone\n3. **In two weeks:** content freeze, then the launch\n\nThe footer links are 2 days late. Who can take them today?",
    then: {
      speaker: "tm-leo",
      steps: [read("Northwind contract.pdf"), read("Blue Harbor contract.pdf")],
      text: "I will tell our customers. **Northwind** and **Blue Harbor** keep their price until the end of their contracts, so the message is short and good news.",
      sources: [NORTHWIND, BLUE_HARBOR],
      followUps: ["Draft the message to customers", "Review last week's feedback"],
    },
  },
  "Draft the message to customers": {
    speaker: "tm-leo",
    steps: [think("They want to know one thing: does my price change?")],
    text: "> We are launching a new website. Your plan, your price and your sign in stay the same. If you cannot find something, write to us and we show you where it is.",
    followUps: ["Plan the product launch", "Who should handle this refund?"],
  },
  "Review last week's feedback": {
    speaker: "tm-nora",
    steps: [look("Reading ratings from the past 7 days", "5 up, 2 down"), look("Reading low rated conversations", "2 conversations")],
    text: "Customers rated 5 answers up and 2 down.\n\n**They like:** password resets, plans, scanner setup and exports.\n\n**They do not like:** late scanners with no date, and refunds after 30 days with no clear rule.",
    then: {
      speaker: "tm-iris",
      steps: [look("Comparing with open tasks", "1 match")],
      text: "The refund macro (OPS-2) is already in progress with Andrea. Nobody owns the delivery dates yet, so I suggest a new task for it.",
      followUps: ["Who should own the delivery dates?", "Who should handle this refund?"],
    },
  },
  "Who should own the delivery dates?": {
    speaker: "tm-iris",
    steps: [look("Reading who works on support", "Martina and Andrea")],
    text: "**Martina.** She answers most delivery questions, and Andrea is busy with the refund macro until next week.",
    followUps: ["Review last week's feedback", "Plan the product launch"],
  },
  "Who should handle this refund?": {
    speaker: "tm-nora",
    steps: [look("Opening the refund request", "Fern and Co"), read("Support handbook.docx")],
    text: "The open request is from **Fern and Co**. Our handbook sends refunds above €500 to the support lead.",
    sources: [HANDBOOK],
    then: {
      speaker: "tm-leo",
      steps: [read("Invoice list.xlsx")],
      text: "Their open invoice is €1,080, so this one goes to the **support lead**. It is also 12 days overdue. Please settle both in one call.",
      sources: [INVOICES],
      followUps: ["Write a note for the support lead", "Review last week's feedback"],
    },
  },
  "Write a note for the support lead": {
    speaker: "tm-nora",
    steps: [think("The facts, the open question and what we suggest.")],
    text: "> Fern and Co ask for a refund after 30 days. Their invoice INV-2068 of €1,080 is 12 days overdue. Our rules stop at day 30. We suggest cancelling the invoice and closing the account kindly. Can you decide today?",
    followUps: ["Who should handle this refund?", "Plan the product launch"],
  },
};

const ASSISTANT: Scripts = {
  "How do I reset my password?": {
    steps: [search("reset password", "2 concepts found"), read("Reset your password")],
    text: "1. Open the sign in page and choose **Forgot password**\n2. Enter your work email\n3. Open the link we send you. It works for **30 minutes**\n\nDoes your company use single sign on? Then ask your own IT team, because Acme does not hold that password.",
    sources: [PASSWORD],
    followUps: ["The reset link does not arrive", "What does the Business plan include?"],
  },
  "The reset link does not arrive": {
    steps: [search("reset email missing", "1 concept found"), read("Reset your password")],
    text: "Three things to check:\n\n1. Look in your spam folder\n2. Make sure you entered your **work** email\n3. If your company uses single sign on, no email is sent. Your IT team can help\n\nStill nothing? A person can look at your account.",
    sources: [PASSWORD],
    helpDesk: "Contact support",
    followUps: ["Talk to a person"],
  },
  "What does the Business plan include?": {
    steps: [search("Business plan", "2 concepts found"), read("Plans and prices")],
    text: "The **Business plan** costs €30 per seat a month and includes:\n\n- Unlimited warehouses\n- Single sign on\n- The Acme API\n- Support replies within 4 hours\n\nYou can try it free for 14 days, no card needed.",
    sources: [PLANS],
    followUps: ["How do I change plan?", "How do I reset my password?"],
  },
  "How do I change plan?": {
    steps: [search("change plan", "1 concept found"), read("Change your plan")],
    text: "An account owner opens **Settings**, then **Billing**, and chooses **Change plan**.\n\n- An **upgrade** starts at once. You pay for the days left in the period\n- A **downgrade** starts at the next renewal",
    sources: [CHANGE_PLAN],
    followUps: ["What does the Business plan include?", "Talk to a person"],
  },
  "Talk to a person": {
    steps: [look("Finding the right help desk", "Customer support")],
    text: "Of course. Our **Customer support** team replies within 4 working hours. Choose how you want to reach them.",
    helpDesk: "Contact support",
    followUps: ["How do I reset my password?", "What does the Business plan include?"],
  },
  "How many days off do I have?": {
    steps: [search("time off", "1 concept found"), read("Time off policy.docx")],
    text: "You have **26 days** a year, plus public holidays.\n\n- More than five days in a row? Ask at least **three weeks** before\n- Up to five unused days move to the next year and end on March 31",
    sources: [TIME_OFF],
    followUps: ["How do I claim an expense?", "How do I get a new laptop?"],
  },
  "How do I claim an expense?": {
    steps: [search("expenses", "1 concept found"), read("Travel and expenses.docx")],
    text: "Send it within **30 days**, with a photo of the receipt.\n\n- Meals on a trip are paid up to **€45** a day\n- A trip above **€800** needs a yes from your manager before you book",
    sources: [EXPENSES],
    followUps: ["How many days off do I have?", "How do I get a new laptop?"],
  },
  "How do I get a new laptop?": {
    steps: [search("new laptop", "1 concept found"), read("Request a laptop")],
    text: "1. Open the IT portal and choose **New equipment**\n2. Your manager approves the request the same day\n3. A new laptop arrives in **3 working days**, a replacement in one",
    sources: [LAPTOP],
    followUps: ["How do I claim an expense?", "How many days off do I have?"],
  },
};

const FLOWS: Scripts = {
  "Add a refund flow": {
    steps: [
      look("Reading the other flows", "No flow covers refunds"),
      search("refund rules", "2 concepts found"),
      think("Answer from the help center first, then offer the support desk for a case that needs a person."),
    ],
    text: "I drafted a **Refund request** flow:\n\n1. **When** a customer asks for money back or wants to return a scanner\n2. **Answer** from the help center\n3. **Offer** a button to Customer support\n\nRead it before you publish. The help center has no rule after day 30 yet.",
    flow: {
      summary: "Drafted the refund flow",
      patch: {
        name: "Refund request",
        description: "The customer asks for a refund or wants to return a scanner",
        trigger: "message",
        conditionLogic: "any",
        conditions: [
          {
            id: "refund-request",
            kind: "conversation_context",
            description: "The customer asks for a refund or wants to return a scanner",
            examples: [
              { message: "Can I get my money back?", note: "Asks for a refund", shouldTrigger: true },
              { message: "How much does Business cost?", note: "A question about price", shouldTrigger: false },
            ],
          },
        ],
        actions: ["search_knowledge", "show_button"],
        actionSettings: {
          search_knowledge: { searchGuidelines: "Answer from the refund article. Never promise a refund." },
          show_button: { label: "Ask for a refund", type: "help_desk", helpDeskId: "desk-support" },
        },
      },
    },
    followUps: ["Send urgent requests to a person", "Explain this flow"],
  },
  "Send urgent requests to a person": {
    steps: [
      look("Reading the help desks", "Customer support, Sales"),
      read("Support handbook.docx"),
      think("The handbook calls two things urgent: security, and a stopped warehouse. No search here, speed matters."),
    ],
    text: "I drafted an **Urgent request** flow:\n\n1. **When** a customer reports a security problem or a stopped warehouse\n2. **Say** that a person is taking over\n3. **Show** the button to Customer support\n\nIt skips the search on purpose, so the customer reaches a person at once.",
    flow: {
      summary: "Drafted the urgent request flow",
      patch: {
        name: "Urgent request",
        description: "The customer reports a security problem or a stopped warehouse",
        trigger: "message",
        conditionLogic: "any",
        conditions: [
          {
            id: "urgent-request",
            kind: "conversation_context",
            description: "The customer reports a security problem or a stopped warehouse",
            examples: [
              { message: "Nobody in our warehouse can work!", note: "Work has stopped", shouldTrigger: true },
              { message: "How do I add a scanner?", note: "An ordinary question", shouldTrigger: false },
            ],
          },
        ],
        actions: ["custom_message", "show_button"],
        customMessage: "This sounds urgent. A person from our team will take over now.",
        actionSettings: {
          show_button: { label: "Reach support now", type: "help_desk", helpDeskId: "desk-support" },
        },
      },
    },
    followUps: ["Add a refund flow", "Explain this flow"],
  },
  "Explain this flow": {
    steps: [look("Reading the open flow", "Trigger, conditions and response")],
    text: "Read this flow from top to bottom:\n\n1. **Trigger:** what starts it, usually a customer's message\n2. **Conditions:** when it applies. Ciele compares the message with the description and the examples\n3. **Response:** what happens, one action after the other\n\nFlows are checked in order, and the first match answers. If none matches, **Default behavior** does.",
    followUps: ["Add a refund flow", "Send urgent requests to a person"],
  },
};

export const DEMO_SCRIPTS: Record<DemoPersona, Scripts> = {
  ciele: CIELE,
  nora: NORA,
  leo: LEO,
  iris: IRIS,
  channel: CHANNEL,
  assistant: ASSISTANT,
  flows: FLOWS,
};

/** Under every generic answer, so nobody takes it for a real one. */
export const SAMPLE_LINE = "*Sample answer. Try one of the questions below for a complete one.*";

/** How much of a typed question a step repeats. */
const QUOTE_LIMIT = 60;

/** Prewritten answers for anything typed freely. The steps quote the question. */
const GENERIC: readonly ((quote: string) => Pick<DemoAnswer, "steps" | "text">)[] = [
  (quote) => ({
    steps: [
      search(quote, "3 concepts found"),
      read("the closest match"),
      think("The document covers the subject. I will answer from it and name the source."),
    ],
    text: "I found three documents close to your question and read the best match. With your own content connected, the answer would stand here in a few lines, with a link to the page it comes from.\n\nIf the page did not say enough, I would tell you so instead of guessing.",
  }),
  (quote) => ({
    steps: [
      think(`The question is “${quote}”. First I check what is written down, then what customers asked before.`),
      search(quote, "2 concepts found"),
      look("Looking for similar conversations", "4 conversations"),
    ],
    text: "I compared two documents with four earlier conversations about the same subject. They agree, so the short answer would be safe to share.\n\nIn your workspace you would read that answer here, followed by one clear next step.",
  }),
  (quote) => ({
    steps: [
      search(quote, "1 concept found"),
      think("One result is thin. I try the same question in other words."),
      search("the same question, in other words", "3 concepts found"),
    ],
    text: "The first search found little, so I asked the same thing in other words and found more. That is how I work in your workspace too: I search again before I answer.\n\nYour own documents decide how complete the answer is.",
  }),
  (quote) => ({
    steps: [
      look(`Working out who can help with “${quote}”`, "1 teammate, 1 help desk"),
      search(quote, "2 concepts found"),
    ],
    text: "I looked for two things: what your documents say, and who in the team knows more. With your data I would answer from the documents and suggest the right person for the rest.\n\nNobody has to repeat the question, because the conversation goes with it.",
  }),
];

const key = (text: string) => text.trim().toLowerCase().replace(/[’‘]/g, "'").replace(/[\s.?!]+$/g, "");

/** The scripted answer to a preset or one of its follow-ups, or null. */
export function scriptedAnswer(persona: DemoPersona, message: string): DemoAnswer | null {
  const wanted = key(message);
  for (const [question, answer] of Object.entries(DEMO_SCRIPTS[persona])) {
    if (key(question) === wanted) return answer;
  }
  return null;
}

export const GENERIC_COUNT = GENERIC.length;

/** One of the prewritten answers, for a message no script knows. */
export function genericAnswer(persona: DemoPersona, message: string, pick: number): DemoAnswer {
  const line = message.replace(/\s+/g, " ").trim();
  const quote = line.length > QUOTE_LIMIT ? `${line.slice(0, QUOTE_LIMIT).trimEnd()}…` : line;
  const { steps, text } = GENERIC[pick % GENERIC.length](quote);
  return { steps, text: `${text}\n\n${SAMPLE_LINE}`, followUps: [...DEMO_PRESETS[persona]] };
}

export function demoAnswer(persona: DemoPersona, message: string): DemoAnswer {
  return scriptedAnswer(persona, message) ?? genericAnswer(persona, message, Math.floor(Math.random() * GENERIC.length));
}
