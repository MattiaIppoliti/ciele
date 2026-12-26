import type {
  Flow,
  FlowAction,
  FlowActionSettings,
  FlowCondition,
  FlowConditionLogic,
  FlowTrigger,
  FlowTriggerSettings,
  HttpFlowMethod,
} from "@agent-hub/core";
import {
  DEFAULT_DWELL_SECONDS,
  branchSettingsIssue,
  flowPathIssue,
  waitSettingsIssue,
  connectorSettingsIssue,
  DEFAULT_HTTP_FLOW_METHODS,
  httpFlowMethods,
  flowTriggerKind,
  internalEventIssue,
  createTaskSettingsIssue,
  httpWebhookSettingsIssue,
  humanReviewSettingsIssue,
  respondSettingsIssue,
  isProactiveTrigger,
} from "@agent-hub/core";
import { TEMPLATE_VARIABLES } from "@agent-hub/agent/client";

import {
  FLOW_ACTIONS,
  actionsFitTrigger,
  partitionActionsForTrigger,
} from "@/lib/flow-actions";
import { draftActionSteps, replaceDraftActions } from "./flow-action-editor";
import {
  cleanFlowConditions,
  flowConditionDescription,
  flowConditionsSavable,
} from "@/lib/flow-conditions";

/**
 * The Flow Builder's editing engine: every rule about what a flow draft may
 * save, what a trigger change discards, and what payload a save sends. The
 * FlowBuilder component is a rendering adapter over this module; the rules
 * live here so they are testable through plain vitest (`.tsx` tests are not
 * picked up in this app) and stay in one place.
 */

export interface FlowDwell {
  minutes: number;
  seconds: number;
}

/** Everything the builder edits, the draft the status rules judge. */
export interface FlowDraft {
  name: string;
  trigger: FlowTrigger | null;
  dwell: FlowDwell;
  /**
   * "On HTTP request": the methods the Flow's endpoint answers (#843). Beside
   * `dwell` rather than inside a generic settings blob, for the same reason
   * `dwell` is: it belongs to one trigger, and the editor edits it as a field.
   */
  httpMethods: HttpFlowMethod[];
  /** "When an event happens": which event, and how low a rating has to be. */
  internalEvent?: FlowTriggerSettings["internalEvent"];
  conditionLogic: FlowConditionLogic;
  conditions: FlowCondition[];
  actions: FlowAction[];
  settings: FlowActionSettings;
  customMessage: string;
}

/**
 * The draft a stored Flow opens as, or the empty draft for a new one. Both
 * renderings of the builder start from this, so they start from the same place.
 */
export function draftFromFlow(flow: Flow | null): FlowDraft {
  return {
    name: flow?.name ?? "",
    trigger: flow ? flow.trigger : null,
    dwell: initialDwell(flow?.triggerSettings),
    httpMethods: flow ? httpFlowMethods(flow) : DEFAULT_HTTP_FLOW_METHODS,
    ...(flow?.triggerSettings?.internalEvent && { internalEvent: flow.triggerSettings.internalEvent }),
    conditionLogic: flow?.conditionLogic ?? "any",
    conditions: flow?.conditions ?? [],
    actions: flow?.actions ?? [],
    settings: flow?.actionSettings ?? {},
    customMessage: flow?.customMessage ?? "",
  };
}

/**
 * Whether a Flow on this trigger has a Conditions step at all.
 *
 * Only a message-triggered Flow does. A proactive Flow fires on a widget event
 * (#541), an inbound Flow is named by its URL (#843) and an event Flow names
 * its event: in none of these does a
 * classifier pick the Flow, so there is nothing for a condition to narrow, and
 * the runtime (`packages/core/src/http-flow.ts`, the proactive funnel) never
 * evaluates one. The canvas, the palette, the trigger switch and the save
 * payload all ask this one function, so they cannot disagree about it.
 */
export function triggerHasConditions(trigger: FlowTrigger | null): boolean {
  return trigger === null || flowTriggerKind(trigger) === "message";
}

/**
 * Time-on-page dwell for the editor: the stored minutes+seconds, or the
 * default when the flow has none (or stores an all-zero dwell).
 */
export function initialDwell(
  triggerSettings: FlowTriggerSettings | undefined
): FlowDwell {
  const stored = triggerSettings?.timeOnPage;
  const total =
    (stored?.minutes ?? 0) * 60 + (stored?.seconds ?? 0) || DEFAULT_DWELL_SECONDS;
  return { minutes: Math.floor(total / 60), seconds: total % 60 };
}

/** A problem with what an API request step holds, and the field it is in. */
export interface ApiRequestIssue {
  field: "url" | "body";
  message: string;
}

/** Template variables set aside, the way the runtime blanks them to read a URL. */
const URL_TOKEN = /\{\{[^}]+\}\}/g;

/** The tokens the runtime resolves in a body; it sends any other as written. */
const BODY_TOKEN = /\{\{([A-Za-z0-9_.]+)\}\}/g;

/**
 * The catalogue's variables, which hold text: bare in a JSON body, one of them
 * is never a JSON value. The user id is left out, because an identity provider
 * may give a number. A name outside this set is a value an earlier step
 * extracted, which may be a number, a list or an object.
 */
const TEXT_VARIABLES = new Set(
  TEMPLATE_VARIABLES.map(({ token }) => token.slice(2, -2)).filter((name) => name !== "user.id")
);

/** Reads the URL with every variable replaced by `value`, or null. */
function urlWith(template: string, value: string): URL | null {
  try {
    return new URL(template.replace(URL_TOKEN, value));
  } catch {
    return null;
  }
}

/** Why the runtime refuses this endpoint on every run, or null when it does not. */
function endpointProblem(template: string): string | null {
  const url = urlWith(template, "x");
  if (!url || (url.protocol !== "https:" && url.protocol !== "http:")) {
    return "The API request endpoint must be a URL that starts with https:// or http://";
  }
  if (url.username || url.password) {
    return "The API request endpoint cannot contain a username or a password. Use the Authentication setting";
  }
  // The origin lock (`resolveLockedUrl`): a variable never reaches the host, so
  // two values for it must name the same origin.
  if (urlWith(template, "y")?.origin !== url.origin) {
    return "The API request endpoint cannot have a variable in its host name";
  }
  return null;
}

/** Whether the step's own headers say that its body is something else than JSON. */
function sendsOtherContentType(
  headers: NonNullable<FlowActionSettings["api_request"]>["headers"]
): boolean {
  return (headers ?? []).some(
    ({ name, value }) =>
      name.trim().toLowerCase() === "content-type" &&
      value.trim() !== "" &&
      !value.toLowerCase().includes("json")
  );
}

/**
 * Whether an API request step can run at all, asked before it is saved. The
 * runtime refuses an endpoint that is not a URL and sends a body that is not
 * JSON as it is, and both fail only when a Visitor reaches the step.
 *
 * Template variables are set aside first, because their values exist only at
 * run time: in the URL they stand for one path or query character, in the body
 * for a value, which reads the same inside a string (`"{{user.name}}"`) and
 * bare (`{{order.total}}`). A variable that always holds text is a value only
 * inside a string.
 *
 * A body is judged as JSON unless the step sets another `Content-Type`: the
 * runtime sends a form-encoded or an XML body as it is written.
 *
 * A filled field is all this judges: an empty endpoint is `actionConfigured`'s
 * question. Nothing here runs when a Flow is read, so a Flow stored with such
 * a step still opens, shows the reason, and saves once the field is corrected.
 */
export function apiRequestIssue(
  settings: FlowActionSettings["api_request"]
): ApiRequestIssue | null {
  if (!settings) return null;
  // A Swagger-sourced step takes its method and URL from the definition.
  const typed = settings.endpoint !== "swagger";
  const url = settings.url?.trim() ?? "";
  if (typed && url) {
    const message = endpointProblem(url);
    if (message) return { field: "url", message };
  }
  // A typed GET sends no body, and the builder hides the field for it.
  const body = settings.bodyTemplate?.trim() ?? "";
  if (body && !(typed && settings.method === "GET") && !sendsOtherContentType(settings.headers)) {
    try {
      JSON.parse(body.replace(BODY_TOKEN, (_token, name: string) => (TEXT_VARIABLES.has(name) ? "x" : "1")));
    } catch {
      return { field: "body", message: "The API request body must be valid JSON" };
    }
  }
  return null;
}

/**
 * Per-action "is it configured enough to save?", the required settings each
 * Flow Action must carry before the editor may offer to persist it.
 */
export function actionConfigured(
  action: FlowAction,
  settings: FlowActionSettings,
  customMessage: string
): boolean {
  if (action === "notification")
    return Boolean(settings.notification?.content?.trim());
  if (action === "custom_message") return customMessage.trim().length > 0;
  if (action === "show_button") {
    const button = settings.show_button;
    if (button?.type === "help_desk") return Boolean(button.helpDeskId);
    if (button?.type === "send_text") return Boolean(button.text?.trim());
    if (button?.type === "faq") return Boolean(button.faqQuestion?.trim());
    return Boolean(button?.url?.trim());
  }
  if (action === "iframe") return Boolean(settings.iframe?.url?.trim());
  if (action === "api_request") {
    const api = settings.api_request;
    // A Swagger-sourced step names an operation instead of a URL (#837).
    const present = api?.endpoint === "swagger"
      ? Boolean(api.swaggerUrl?.trim() && api.operationId?.trim())
      : Boolean(api?.url?.trim());
    return present && apiRequestIssue(api) === null;
  }
  // Same rules the runtime applies (#842, #843), so a step that reads
  // "configured" here is one the dispatcher will actually run.
  if (action === "http_webhook") {
    return httpWebhookSettingsIssue(settings.http_webhook) === null;
  }
  if (action === "respond") return respondSettingsIssue(settings.respond) === null;
  if (action === "send_email") return Boolean(settings.send_email?.to?.trim());
  if (action === "create_task") return createTaskSettingsIssue(settings.create_task) === null;
  if (action === "handover") return Boolean(settings.handover?.assistantId);
  // The catalogue decides (#839): a catalogued action, a connection, and its
  // required fields. The connection's health is Publish's question, not the
  // editor's, a saved Flow may outlive the connection it names.
  if (action === "connector") return connectorSettingsIssue(settings.connector) === null;
  if (action === "wait") return waitSettingsIssue(settings.wait) === null;
  if (action === "branch") return branchSettingsIssue(settings.branch) === null;
  // Same rule Publish applies (#841), minus roster and sender health.
  if (action === "human_review") return humanReviewSettingsIssue(settings.human_review) === null;
  if (action === "follow_up_questions") {
    const followUp = settings.follow_up_questions;
    if (followUp?.mode !== "manual") return true;
    return (followUp.questions ?? []).some((q) => q.trim().length > 0);
  }
  return true;
}

export interface FlowDraftStatus {
  dwellOk: boolean;
  triggerOk: boolean;
  /** A proactive trigger collapses Conditions and the Response step (#541). */
  proactive: boolean;
  /** What stops an event Flow: no event chosen, or a Flow that starts itself. */
  eventIssue: string | null;
  configuredActions: boolean;
  /** Why a filled-in action still cannot run, the first one, null when none. */
  actionIssue: string | null;
  actionsMatchTrigger: boolean;
  responseOk: boolean;
  nameOk: boolean;
  conditionsOk: boolean;
  canSave: boolean;
  /** Why the save button is disabled, null when it isn't. */
  disabledHint: string | null;
}

/**
 * Judges a draft: which gates pass, whether it may save, and the one reason
 * shown when it may not. Gate order in the hint mirrors the builder's steps
 * (trigger → response → conditions → name).
 */
export function flowDraftStatus(
  draft: FlowDraft,
  options: { isDefaultFlow: boolean; isEdit: boolean }
): FlowDraftStatus {
  const { trigger, dwell, actions, conditions, name } =
    draft;
  const saveLabel = options.isEdit ? "Save changes" : "Create flow";

  const dwellSeconds = dwell.minutes * 60 + dwell.seconds;
  // A zero dwell would make "Time on page" indistinguishable from "On page
  // load", which is a trigger the admin could have picked instead.
  const dwellOk = trigger !== "time_on_page" || dwellSeconds > 0;
  const eventIssue =
    trigger === "internal_event" ? internalEventIssue({ internalEvent: draft.internalEvent }, actions) : null;
  const triggerOk = options.isDefaultFlow || (trigger !== null && dwellOk && eventIssue === null);
  const proactive = trigger !== null && isProactiveTrigger(trigger);
  const steps = draftActionSteps(draft);
  const configuredActions = steps.every((step) =>
    actionConfigured(step.action, step.settings, step.customMessage ?? "")
  );
  const actionIssue =
    steps
      .map((step) =>
        step.action === "api_request" ? apiRequestIssue(step.settings.api_request) : null
      )
      .find((issue) => issue !== null)?.message ?? null;
  // Belt to the braces in triggerChangePlan: the runtime refuses an action its
  // trigger may not run, so the editor must never offer to save that pair, a
  // refused save has to be a disabled button with a reason, never a 500.
  const actionsMatchTrigger = actionsFitTrigger(actions, trigger);
  // The rule the save, the Flows Agent and Publish apply.
  const pathIssue = flowPathIssue(
    { actions, actionSettings: draft.settings, customMessage: draft.customMessage },
    trigger ?? "message"
  );
  const responseOk =
    actions.length > 0 && actions.length <= 20 && configuredActions && actionsMatchTrigger && pathIssue === null;
  const nameOk = name.trim().length > 0;
  // An incomplete objective condition would reach the runtime as a condition
  // the gate has to ignore, refuse it here instead (spec #550).
  const conditionsOk = flowConditionsSavable(conditions);
  const canSave = triggerOk && responseOk && nameOk && conditionsOk;

  const disabledHint = !dwellOk
    ? "Set how long the user must stay on the page"
    : eventIssue
      ? eventIssue
    : !triggerOk
      ? `Set a trigger to enable ${saveLabel}`
      : actions.length === 0
        ? `Add a response action to enable ${saveLabel}`
        : actions.length > 20
          ? "A flow can contain at most 20 response actions"
          : !actionsMatchTrigger
          ? `Remove the actions this trigger cannot run: ${partitionActionsForTrigger(
              actions,
              trigger ?? "message"
            )
              .discarded.map((action) => FLOW_ACTIONS[action].label)
              .join(", ")}`
          : pathIssue
            ? pathIssue
          : !configuredActions
            ? actionIssue ?? "Complete the required settings for every response action"
            : !conditionsOk
              ? "Complete every condition you added"
              : !nameOk
                ? `Name the flow to enable ${saveLabel}`
                : null;

  return {
    dwellOk,
    triggerOk,
    proactive,
    eventIssue,
    configuredActions,
    actionIssue,
    actionsMatchTrigger,
    responseOk,
    nameOk,
    conditionsOk,
    canSave,
    disabledHint,
  };
}

export interface TriggerChangePlan {
  /** True when applying would discard work, so the admin must confirm first. */
  needsConfirmation: boolean;
  /** Actions the new trigger can still run. */
  kept: FlowAction[];
  /** Actions the new trigger cannot run, what the confirmation names. */
  discarded: FlowAction[];
  /** Crossing into a proactive or an inbound trigger drops the conditions. */
  clearsConditions: boolean;
}

/**
 * Plans a trigger change. The question is asked of the *actions*, not of the
 * previous trigger: "Remove trigger" nulls the trigger while leaving the
 * actions in place, so comparing trigger kinds saw no crossing and cleared
 * nothing, the editor then offered to save `custom_message` on `chat_open`,
 * a pair the server action refuses.
 */
export function triggerChangePlan(
  draft: Pick<FlowDraft, "actions" | "conditions">,
  next: FlowTrigger
): TriggerChangePlan {
  const { kept, discarded } = partitionActionsForTrigger(draft.actions, next);
  const clearsConditions = !triggerHasConditions(next) && draft.conditions.length > 0;
  return {
    needsConfirmation: discarded.length > 0 || clearsConditions,
    kept,
    discarded,
    clearsConditions,
  };
}

/**
 * Applies a (confirmed) trigger change: keeps whatever the new trigger can
 * still run, drops only what it cannot, and clears the state the new trigger
 * has no step for: the conditions (proactive and inbound triggers have no
 * Conditions step), the custom message (neither can run Message), and
 * orphaned notification settings.
 */
export function applyTriggerChange(draft: FlowDraft, next: FlowTrigger): FlowDraft {
  const { kept } = partitionActionsForTrigger(draft.actions, next);
  const dropsMessage = !triggerHasConditions(next);
  const settings = kept.includes("notification")
    ? draft.settings
    : { ...draft.settings, notification: undefined };
  return {
    ...replaceDraftActions({ ...draft, settings }, kept),
    trigger: next,
    conditions: triggerHasConditions(next) ? draft.conditions : [],
    customMessage: dropsMessage ? "" : draft.customMessage,
  };
}

/** What createFlowAction / updateFlowAction persist (minus the name). */
export interface FlowSavePayload {
  description: string;
  trigger: FlowTrigger;
  triggerSettings: FlowTriggerSettings;
  conditionLogic: FlowConditionLogic;
  conditions: FlowCondition[];
  actions: FlowAction[];
  actionSettings: FlowActionSettings;
  customMessage: string;
}

/**
 * Builds the save payload from a draft: conditions are cleaned, the flow
 * description is regenerated from them (the classifier catalogs flows by
 * description, keep it in sync with the builder's semantic conditions), a
 * trigger with no Conditions step saves none (a stale list on an inbound Flow
 * would be stored and never evaluated), and only Time-on-page stores a dwell,
 * every other trigger stores its own settings or an empty object rather than
 * a stale dwell from a previous choice.
 */
export function flowSavePayload(
  draft: FlowDraft,
  existing: Pick<Flow, "description"> | null
): FlowSavePayload {
  const cleanedConditions = triggerHasConditions(draft.trigger)
    ? cleanFlowConditions(draft.conditions)
    : [];
  const joined = flowConditionDescription(cleanedConditions);
  return {
    description: joined || existing?.description || "",
    trigger: draft.trigger ?? "message",
    triggerSettings:
      draft.trigger === "time_on_page"
        ? {
            timeOnPage: {
              minutes: draft.dwell.minutes,
              seconds: draft.dwell.seconds,
            },
          }
        : draft.trigger === "http_request"
          ? { httpRequest: { methods: draft.httpMethods } }
          : draft.trigger === "internal_event" && draft.internalEvent
            ? { internalEvent: draft.internalEvent }
            : {},
    conditionLogic: draft.conditionLogic,
    conditions: cleanedConditions,
    actions: draft.actions,
    actionSettings: draft.settings,
    customMessage: draft.customMessage,
  };
}
