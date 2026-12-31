import type { SuggestedTask } from "@ciele/ops";
import {
  cleanSuggestions,
  messageText,
  summarizableMessages,
  taskKey,
  type Conversation,
  type ConversationSummary,
  type OperatorDraftResult,
  type Project,
  type StoredMessage,
  type Task,
} from "@agent-hub/core";

/**
 * The public demo's answers outside a chat: a drafted reply, a Conversation
 * Summary and suggested Tasks. Written for the rows of
 * `packages/db/src/public-demo-seed.ts`; `answers.test.ts` compares the two.
 * Pure: the route reads the rows, and no model runs.
 */

/** Said in every one of them, so nobody takes it for a model's answer. */
export const SAMPLE_NOTE = "Sample result. The demo contacts no model.";

const DRAFTS: Record<string, string> = {
  "conv-week-1":
    "No, the shipping is on us. We refund the full cost and you do not need to do anything.\n\nI am still waiting for the carrier. I will write to you here with the new date before the end of today.",
};

/** The console offers a draft to the Member who holds the chat, and the sample data has one. */
export function demoDraft(conversationId: string): OperatorDraftResult {
  const text = DRAFTS[conversationId];
  if (!text) return { ok: false, reason: "no_question" };
  return {
    ok: true,
    draft: {
      text: `${text}\n\n(${SAMPLE_NOTE})`,
      sources: [
        { conceptId: "concept-delivery-times", conceptTitle: "Scanner delivery times", collectionName: "Help center", sourceName: "Acme help center" },
      ],
    },
  };
}

type SummaryText = Pick<ConversationSummary, "wants" | "answered" | "open">;

const SUMMARIES: Record<string, SummaryText> = {
  "conv-week-1": {
    wants: "Blue Harbor wants the date of its late scanners. A second warehouse opens this week and needs them.",
    answered: "The assistant gave the 5 working days rule. A person took over, said sorry and asked the carrier for a new date.",
    open: "Tell Blue Harbor who pays for the shipping. Send the new delivery date when the carrier confirms it.",
  },
};

/** Null when the Conversation has no words to summarize. */
export function demoSummary(
  conversation: Pick<Conversation, "id" | "title">,
  messages: readonly StoredMessage[],
  now: Date
): ConversationSummary | null {
  const said = summarizableMessages(messages);
  const last = said.at(-1);
  if (!last) return null;
  const answer = said.findLast((message) => message.role !== "user");
  const summary = SUMMARIES[conversation.id] ?? {
    wants: conversation.title,
    answered: answer ? messageText(answer.content, " ") : "",
    open: "",
  };
  return {
    ...summary,
    answered: `${summary.answered}\n\n${SAMPLE_NOTE}`.trim(),
    throughMessageId: last.id,
    generatedAt: now.toISOString(),
    modelId: "sample",
  };
}

/** A suggested Task: `due` in days from today, `like` the id of a Task about the same work. */
interface SampleTask {
  title: string;
  description: string;
  due?: number;
  like?: string;
}

const TASKS: Record<string, SampleTask[]> = {
  "conversation:conv-week-1": [
    { title: "Send Blue Harbor the new delivery date", description: "Their scanners are late and the second warehouse opens this week.", due: 0 },
    { title: "Refund the shipping cost to Blue Harbor", description: "The handbook promises it for every late delivery.", due: 1 },
  ],
  "conversation:conv-week-4": [
    { title: "Decide on invoice INV-2068 of Fern and Co", description: "The invoice is €1,080. Above €500 the support lead has to agree.", due: 1 },
    { title: "Write the refund macro", description: "Say what happens with a refund after 30 days.", like: "tsk-8" },
  ],
  "project:prj-web": [
    { title: "Ask Jonas for the warehouse photos", description: "The new hero is done and still needs its picture.", due: 2, like: "tsk-6" },
    { title: "Tell current customers that their price stays", description: "Northwind and Blue Harbor keep their price until the end of their contracts.", due: 5 },
    { title: "Test the site on a phone", description: "Check the menu, the pricing page and the forms before the content freeze.", due: 7 },
  ],
  "project:prj-ops": [
    { title: "Agree the escalation rules", description: "Say which requests are urgent and who decides about a refund.", like: "tsk-9" },
    { title: "Ask who can cover the weekend", description: "The support hours include Saturday and Sunday from 10:00 to 16:00.", due: 3, like: "tsk-7" },
    { title: "Read the macros again every quarter", description: "Prices and delivery times change, and a macro does not follow them." },
  ],
  "project:prj-help": [
    { title: "Read the articles again before the relaunch", description: "The prices and the links have to match the new website.", due: 14 },
    { title: "Check what customers searched and did not find", description: "The conversations of the last three months show which article is missing.", due: 7 },
  ],
  "project:prj-live": [
    { title: "Ask the team how the chat goes", description: "It has been on for a few weeks. Are the quick texts still right?", due: 5 },
    { title: "Look at the chats that waited longest", description: "Mostly at the weekend, when fewer people answer.", due: 7 },
  ],
  "improvement:imp-1": [
    { title: "Confirm the rule for refunds after 30 days", description: "Ask the support lead to approve the suggested answer.", due: 1 },
    { title: "Add the rule to the Refunds article", description: "The article stops at day 30, so the assistant sends everybody to a person.", due: 3 },
    { title: "Write the refund macro", description: "Use the same words as the article.", like: "tsk-8" },
  ],
  "improvement:imp-2": [
    { title: "Show the delivery date on the order page", description: "Customers with a late order want their own date, not the general rule.", due: 5 },
    { title: "Link the order page in the delivery answer", description: "The answer repeats the 5 working days.", due: 5 },
  ],
};

export interface DemoSuggestionSource {
  source: string;
  id?: string;
  text?: string;
}

/** The lines somebody pasted, without their bullets: with no model they are the honest suggestion. */
const pastedTasks = (text: string): SampleTask[] =>
  text
    .split(/\n+|(?<=[.!?])\s+/)
    .map((line) => line.replace(/^\s*(?:[-*•]|\d+[.)])\s*/, "").replace(/[.;,]\s*$/, "").trim())
    .filter((line) => line.length > 3)
    .slice(0, 5)
    .map((title) => ({ title, description: "" }));

/** Null when the demo has nothing written for this source. */
export function demoSuggestions(
  { source, id, text }: DemoSuggestionSource,
  rows: { tasks: readonly Task[]; projects: readonly Project[] },
  now: Date
): SuggestedTask[] | null {
  const samples = source === "text" ? pastedTasks(text ?? "") : TASKS[`${source}:${id}`];
  if (!samples) return null;
  const cleaned = cleanSuggestions(
    samples.map(({ title, description, due }) => ({
      title,
      description: `${description}\n\n${SAMPLE_NOTE}`.trim(),
      dueDate: due === undefined ? null : new Date(now.getTime() + due * 86_400_000).toISOString().slice(0, 10),
    }))
  );
  return cleaned.map((task) => {
    const like = rows.tasks.find((row) => row.id === samples.find((sample) => sample.title === task.title)?.like);
    const project = rows.projects.find((row) => row.id === like?.projectId);
    return {
      ...task,
      similar: like && project ? { id: like.id, key: taskKey(project.key, like.seq), title: like.title, status: like.status } : null,
    };
  });
}
