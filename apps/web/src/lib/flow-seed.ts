import { portableFlowValue } from "@ciele/ops";
import {
  redactFlowSecrets,
  type Flow,
  type FlowActionSettings,
  type FlowActionStepSettings,
  type FlowInput,
} from "@agent-hub/core";
import { draftActionSteps } from "@/lib/flow-action-editor";
import { draftFromFlow, type FlowDraft } from "@/lib/flow-editor";
import { draftPatchFromAgent } from "@/lib/flows-agent";

/**
 * What a new Flow opens with when it does not start empty: a shipped template,
 * or a copy of a Flow the Member can read. Built on the server and handed to
 * the builder as plain data; nothing is stored until Create flow.
 *
 * The Flow Builder may import the `FlowSeed` type and nothing else from here:
 * `@ciele/ops` must stay out of its bundle.
 */
export interface FlowSeed {
  /** Names the starting point, so each one keeps its own unsaved draft. */
  key: string;
  /** The draft has no description of its own; the save falls back to this. */
  description: string;
  draft: FlowDraft;
}

export function seedFromInput(key: string, input: FlowInput): FlowSeed {
  return {
    key,
    description: input.description ?? "",
    draft: { ...draftFromFlow(null), ...draftPatchFromAgent(input) },
  };
}

/** What the target Assistant's builder can point at. */
export interface FlowCopyTarget {
  assistantId: string;
  helpDesks: readonly { id: string }[];
  faqs: readonly { id: string }[];
  connections: readonly { id: string }[];
  /** The other Assistants a Handover may name, never the target itself. */
  assistants: readonly { id: string }[];
}

const MAX_NAME = 200;
const COPY_SUFFIX = " (copy)";

/**
 * A Flow as the starting point of a new one. A reference the target Assistant
 * cannot use is cleared, so its step shows Needs setup instead of pointing at
 * nothing. Business hours, reviewers, Projects and Organization connections belong to
 * the Organization and stay. Credentials never travel.
 */
export function copyFlowSeed(
  source: Flow,
  target: FlowCopyTarget
): { seed: FlowSeed; needsCredentials: boolean } {
  const listed = {
    desk: target.helpDesks,
    connection: target.connections,
    assistant: target.assistants,
  };
  const settings = portableFlowValue(
    redactFlowSecrets(source).actionSettings,
    (kind, id) =>
      kind === "schedule" || kind === "mcp" || kind === "project" || listed[kind].some((row) => row.id === id)
        ? id
        : undefined
  ) as FlowActionSettings;
  clearUnknownFaq(settings, target.faqs);
  for (const step of settings.steps ?? []) clearUnknownFaq(step.settings, target.faqs);

  const draft = draftFromFlow(source);
  return {
    seed: {
      key: `from:${source.id}`,
      description: source.description,
      draft: {
        ...draft,
        name:
          source.assistantId === target.assistantId
            ? source.name.slice(0, MAX_NAME - COPY_SUFFIX.length) + COPY_SUFFIX
            : source.name,
        settings,
      },
    },
    needsCredentials: draftActionSteps(draft).some(
      (step) =>
        (step.action === "api_request" && sendsPrivateValues(step.settings.api_request)) ||
        (step.action === "http_webhook" &&
          (sendsPrivateValues(step.settings.http_webhook?.subscribe) ||
            sendsPrivateValues(step.settings.http_webhook?.unsubscribe)))
    ),
  };
}

/** `settings` is the copy's own object, made by `portableFlowValue`. */
function clearUnknownFaq(settings: FlowActionStepSettings, faqs: readonly { id: string }[]) {
  const button = settings.show_button;
  if (button?.type !== "faq" || faqs.some((faq) => faq.id === button.faqId)) return;
  delete button.faqId;
  delete button.faqQuestion;
}

function sendsPrivateValues(
  call: Pick<NonNullable<FlowActionStepSettings["api_request"]>, "auth" | "headers" | "queryParams"> | undefined
): boolean {
  return Boolean(
    (call?.auth && call.auth.type !== "none") || call?.headers?.length || call?.queryParams?.length
  );
}
