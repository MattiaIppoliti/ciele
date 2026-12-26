/**
 * What "Write summary and decisions" answers in the public demo, by Meeting:
 * the two of `public-demo-seed.ts`, from the words of their transcripts.
 */
export const DEMO_MEETING_NOTES: Record<string, { summary: string; decisions: string[] }> = {
  "mtg-escalations": {
    summary:
      "The team looked at last month's escalations. Most were stopped warehouses, and two waited more than an hour because nobody knew whose turn it was. They agreed on who takes urgent cases. What to tell the customer is left for the next meeting.",
    decisions: ["A stopped warehouse is always urgent.", "Andrea takes urgent cases before noon, Martina after noon."],
  },
  "mtg-launch": {
    summary:
      "The team checked what is missing before the website goes live. The pricing page needs one more day for its copy. The hero is ready and waits for a photo, which Jonas sends on Monday. The partner logos are not needed for the launch.",
    decisions: [
      "The hero uses a real warehouse photo, no stock photos.",
      "The launch does not wait for the partner logos.",
    ],
  },
};
