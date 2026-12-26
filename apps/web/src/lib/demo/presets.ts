/**
 * The preset messages under every composer of the public demo. Client-safe:
 * the chat screens draw them as buttons, and one click sends one.
 *
 * Each has a scripted answer in `scripts.ts`; `scripts.test.ts` fails when a
 * preset has none.
 */
export const DEMO_PRESETS = {
  ciele: [
    "Summarize this week's conversations",
    "Which answers need fixing?",
    "What is blocking the website relaunch?",
  ],
  nora: [
    "Summarize open escalations",
    "Draft a reply to a late delivery",
    "Find gaps in our help articles",
  ],
  leo: ["Summarize contract", "Prepare my next customer call", "Compare our plans"],
  iris: ["Write the weekly report", "Turn these notes into tasks", "Check overdue work"],
  channel: [
    "Plan the product launch",
    "Review last week's feedback",
    "Who should handle this refund?",
  ],
  assistant: [
    "How do I reset my password?",
    "What does the Business plan include?",
    "Talk to a person",
  ],
  flows: ["Add a refund flow", "Send urgent requests to a person", "Explain this flow"],
} as const satisfies Record<string, readonly string[]>;

export type DemoPersona = keyof typeof DEMO_PRESETS;

const TEAMMATE_PERSONAS: Record<string, DemoPersona> = {
  "tm-ciele": "ciele",
  "tm-nora": "nora",
  "tm-leo": "leo",
  "tm-iris": "iris",
};

/** Whose presets a Teammate shows. A Teammate the demo does not know gets Ciele AI's. */
export function teammatePersona(teammateId: string): DemoPersona {
  return TEAMMATE_PERSONAS[teammateId] ?? "ciele";
}
