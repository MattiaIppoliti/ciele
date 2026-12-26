import type { EscalationFormField } from "@/lib/escalation-desks";
import { randomId } from "@/lib/random-id";

/**
 * What a Visitor typed in the support forms, kept per channel until a submit
 * succeeds. The Widget holds it above the support view, which is unmounted
 * each time the Visitor goes back to the chat.
 */
export interface EscalationDraft {
  values: Record<string, string>;
  /**
   * Names one submission to the server, which files a request once per id. It
   * stays with the text: a request that may have arrived is repeated, not
   * filed again, however the Visitor comes back to the form.
   */
  submissionId: string;
}

export type EscalationDrafts = Map<string, EscalationDraft>;

/** Initial values honoring "Use placeholder as default value". */
export function initialFormValues(
  fields: EscalationFormField[]
): Record<string, string> {
  const values: Record<string, string> = {};
  for (const field of fields) {
    values[field.id] =
      field.usePlaceholderAsDefault && field.placeholder
        ? field.placeholder
        : "";
  }
  return values;
}

/** The channel's form as the Visitor left it, or a fresh one. */
export function openEscalationDraft(
  drafts: EscalationDrafts,
  channelId: string,
  fields: EscalationFormField[]
): EscalationDraft {
  const kept = drafts.get(channelId);
  if (kept) return kept;
  const draft = { values: initialFormValues(fields), submissionId: randomId() };
  drafts.set(channelId, draft);
  return draft;
}

/** One field changed. Answers the new values, for the form to show. */
export function editEscalationDraft(
  drafts: EscalationDrafts,
  channelId: string,
  fieldId: string,
  value: string
): Record<string, string> {
  const draft = openEscalationDraft(drafts, channelId, []);
  draft.values = { ...draft.values, [fieldId]: value };
  return draft.values;
}

/**
 * The server said how a submission ended. `sent`: the text is delivered, and
 * the form starts empty next time. `refused`: nothing was filed, so the text
 * stays and the next submit is a new attempt.
 */
export function settleEscalationDraft(
  drafts: EscalationDrafts,
  channelId: string,
  outcome: "sent" | "refused"
): void {
  if (outcome === "sent") drafts.delete(channelId);
  else {
    const draft = drafts.get(channelId);
    if (draft) draft.submissionId = randomId();
  }
}
