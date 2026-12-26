"use client";


import {
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
  useTransition,
  type ReactNode,
} from "react";
import Link from "next/link";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import type {
  Flow,
  FlowActionStep,
  FlowTrigger,
  FlowTrust,
} from "@agent-hub/core";
import { MousePointerClick, Trash2, Workflow, type LucideIcon } from "lucide-react";
import { ArrowDown, ArrowUp, Copy, Check, ChevronDown, ChevronLeft, Info, LayoutList, ListFilter, MessageSquareReply, Redo2, Undo2, Zap } from "lucide-react";
import { AnimatedIcon } from "@/components/ui/animated-icon";
import { bottomBarRef } from "@/components/shell/bottom-bar";
import { actionErrorMessage } from "@/lib/action-error";
import { toast } from "@/lib/toast";
import { toastTrashed } from "@/lib/trash";
import {
  draftDiffers,
  draftSavedLabel,
  flowDraftKey,
  parseStoredDraft,
  serializeDraft,
  type RestoredDraft,
} from "@/lib/flow-draft-storage";
import { createFlowAction, deleteFlowAction, updateFlowAction } from "@/app/actions";
import { adoptFlowsAgentThreadAction } from "@/app/(admin)/assistants/[id]/flows/flows-agent-actions";
import { DialogBody, DialogFooter,
  Badge,
  Button,
  Card,
  CardContent,
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  Hint,
  Input,
} from "@agent-hub/ui";
import {
  actionsFitTrigger,
  actionPickerFor,
  FLOW_ACTIONS,
  FLOW_TRIGGER_LABELS,
  partitionActionsForTrigger,
} from "@/lib/flow-actions";
import {
  actionConfigured,
  applyTriggerChange,
  draftFromFlow,
  flowDraftStatus,
  flowSavePayload,
  triggerChangePlan,
  triggerHasConditions,
  type FlowDraft,
} from "@/lib/flow-editor";
import {
  canRedo,
  canUndo,
  createDraftHistory,
  recordDraft,
  redoDraft,
  undoDraft,
} from "@/lib/flow-draft-history";
import {
  flowViewKey,
  parseFlowView,
  type FlowView,
} from "@/lib/flow-canvas";
import { cn } from "@/lib/utils";
import { draftActionSteps, duplicateActionStep, insertDraftAction, moveActionStep, patchDraftActionSettings, patchDraftCustomMessage, removeActionStep, removeBranchPath, replaceDraftActions, setStepPath, siblingSteps } from "@/lib/flow-action-editor";
import { SlidingPanel, useSlidingDirection } from "@/components/motion/sliding-panel";
import { isTypingTarget } from "@/lib/typing-target";
import { TrustBadge } from "@/components/assistant/trust-badge";
import { isRedirectError, useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { RollInText } from "@/components/motion/roll-in-text";
import { useShell } from "@/components/shell/shell-provider";
import {
  FlowActionConfig,
  FlowConditionsConfig,
  FlowTriggerConfig,
  actionHasConfig,
  type AssistantOption,
  type FaqOption,
  type FlowStepHandlers,
  type HelpDeskOption,
} from "@/components/assistant/flow-step-config";
import type { ConnectorConnectionOption } from "@/lib/connector-options";
import type { FlowSeed } from "@/lib/flow-seed";
import { useDeferredStoredValue } from "@/components/assistant/use-deferred-stored-value";
import {
  draftPatchFromAgent,
  ensureReviewBeforeConnectorWrites,
  mergeAgentSettings,
} from "@/lib/flows-agent";

// Keep the two optional tools behind the editor's rendering seam: choosing
// the Form must not download React Flow or the agent's rich transcript.
const FlowCanvasView = dynamic(
  () => import("@/components/assistant/flow-canvas-view").then((m) => m.FlowCanvasView),
  {
    loading: () => (
      <div role="status" className="text-muted-foreground flex flex-1 items-center justify-center text-sm">
        Loading canvas…
      </div>
    ),
  }
);
const BranchPathSteps = dynamic(() => import("@/components/assistant/flow-branch-config").then((m) => m.BranchPathSteps));
const RunsInSelect = dynamic(() => import("@/components/assistant/flow-branch-config").then((m) => m.RunsInSelect));
const FlowTestDialog = dynamic(() => import("@/components/assistant/flow-test-panel").then((m) => m.FlowTestDialog), {
  ssr: false,
});
const FlowsAgentPanel = dynamic(
  () => import("@/components/assistant/flows-agent-panel").then((m) => m.FlowsAgentPanel),
  {
    loading: () => (
      <div role="status" className="text-muted-foreground w-80 shrink-0 border-l p-5 text-sm">
        Loading Flows Agent…
      </div>
    ),
  }
);

/**
 * The Flow Builder: one draft, two renderings (spec #836, #837).
 *
 * The **form** is the three-step Trigger → Conditions → Response editor; the
 * **canvas** draws the same draft as a chain of nodes. Both are adapters over
 * `src/lib/flow-editor.ts` (rules), `src/lib/flow-draft-history.ts` (undo) and
 * `src/lib/flow-canvas.ts` (projection), which is where the behaviour is
 * tested, vitest ignores `.tsx` in this app. Switching renderings never
 * touches the draft, and Save sends the same payload from either.
 */

function StepCard({
  icon: Icon,
  title,
  badge,
  subtitle,
  defaultOpen = true,
  children,
}: {
  icon: LucideIcon;
  title: string;
  badge: "required" | "optional" | null;
  subtitle?: string;
  defaultOpen?: boolean;
  children: ReactNode;
}) {
  const [open, setOpen] = useState(defaultOpen);
  // The heading holds the button, not the other way round: a heading inside
  // a button is flattened into the button's name and leaves the outline.
  return (
    <Card className="overflow-hidden">
      <h2>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          aria-expanded={open}
          className="hover:bg-muted/40 press flex w-full items-center gap-3 px-4 py-3 text-left transition-colors"
        >
          <Icon className="text-muted-foreground size-4 shrink-0" />
          <span className="min-w-0 flex-1">
            <span className="flex items-center gap-2">
              <span className="text-sm font-semibold">{title}</span>
              {badge && (
                <Badge variant="outline" className="text-muted-foreground rounded-full capitalize">
                  {badge}
                </Badge>
              )}
            </span>
            {subtitle && <span className="text-muted-foreground block text-xs">{subtitle}</span>}
          </span>
          <ChevronDown
            className={cn(
              "text-muted-foreground size-4 shrink-0 transition-transform",
              open && "rotate-180"
            )}
          />
        </button>
      </h2>
      {open && <CardContent className="border-t px-4 pt-4 pb-4">{children}</CardContent>}
    </Card>
  );
}

function StatusItem({
  ok,
  required,
  label,
  rolling = false,
}: {
  ok: boolean;
  required: boolean;
  label: string;
  /** Rolls between values, for the one item whose wording changes. */
  rolling?: boolean;
}) {
  return (
    <span
      className={cn(
        "flex items-center gap-1.5 text-sm",
        ok ? "text-foreground" : required ? "text-muted-foreground" : "text-muted-foreground/70"
      )}
    >
      {ok ? (
        <Check aria-hidden className="size-4 text-emerald-600" strokeWidth={3} />
      ) : (
        <span
          aria-hidden
          className={cn(
            "size-3.5 rounded-full border-2",
            required ? "border-muted-foreground/60" : "border-muted-foreground/30"
          )}
        />
      )}
      {rolling ? <RollInText text={label} /> : label}
      {/* The tick is the only difference between done and not, and a screen
          reader never sees it. */}
      {!ok && <span className="sr-only"> (not done)</span>}
    </span>
  );
}

export function FlowBuilder({
  assistantId,
  flow,
  seed: openedSeed,
  notice,
  memberId,
  canEdit,
  assistants,
  helpDesks,
  faqs,
  connections,
  trust,
  agentProviderReady,
}: {
  assistantId: string;
  flow: Flow | null;
  /** What a new Flow starts from when it is not empty. The page keys on it. */
  seed?: FlowSeed;
  /** Where the seed came from, rendered by the page to stay out of this bundle. */
  notice?: ReactNode;
  /** The signed-in Member, for browser-stored preferences keyed per person. */
  memberId: string;
  /** False for a Viewer: both renderings open read-only, nothing saves. */
  canEdit: boolean;
  /** Other assistants in the org, for the Handover action. */
  assistants: AssistantOption[];
  /** The Organization's Application Connections a Connector may use (#839). */
  connections: ConnectorConnectionOption[];
  /** Help desks available to a response Button of type Help desk. */
  helpDesks: HelpDeskOption[];
  /** FAQ questions available to a response Button of type FAQ. */
  faqs: FaqOption[];
  /** Materialized trust for this flow, when it exists. */
  trust: FlowTrust | null;
  /**
   * Whether the Flows Agent has a provider to run on (#838): an Organization
   * Provider Connection, or the opt-in that lets this Member's own subscription
   * run their Teammate turns. The page computes it; the panel disables its
   * composer when it is false.
   */
  agentProviderReady: boolean;
}) {
  const router = useRouter();
  const isEdit = flow !== null;
  const isDefaultFlow = flow?.isDefault ?? false;

  // One history for both renderings and for the Flows Agent (#838).
  // The seed is held from the first render: a save refreshes the page, and a
  // new but equal seed would make the writer below store the saved draft again.
  const [seed] = useState(openedSeed);
  const savedDraft = useMemo(() => seed?.draft ?? draftFromFlow(flow), [flow, seed]);
  const [history, setHistory] = useState(() => createDraftHistory(savedDraft));
  const draft = history.present;

  /**
   * The draft is kept in this browser between visits (#837), so a reload or a
   * trip to another page does not lose half a Flow. Both renderings edit one
   * draft, so both get this from the one place that owns it.
   *
   * Restored after mount rather than during it, the way the view preference is:
   * the server rendered the saved Flow, and the first client paint has to agree
   * with that before anything replaces it.
   */
  const draftKey = flowDraftKey(memberId, assistantId, flow?.id ?? (seed ? `new:${seed.key}` : null));
  const [restored, setRestored] = useState<RestoredDraft | null>(null);
  const startedRef = useRef(false);
  // Two refs, not one. `startedRef` stops a restore replacing the history
  // twice (the read re-runs when `savedDraft` changes after a save, and by
  // then the history is this session's); `readyRef` is what holds the writer
  // off until the read has actually happened. With one flag the writer ran on
  // mount, found the draft identical to the saved Flow (it was, nothing had
  // been restored yet) and deleted the very draft the deferred read was about
  // to restore.
  const readyRef = useRef(false);
  useDeferredStoredValue(
    draftKey,
    (raw) => parseStoredDraft(raw, savedDraft),
    (stored) => {
      // The read has happened, whatever it found: the writer below may run.
      readyRef.current = true;
      if (startedRef.current || !stored) return;
      startedRef.current = true;
      setHistory(createDraftHistory(stored.draft));
      setRestored(stored);
    }
  );

  // Written on every edit; storage is the external system this effect exists to
  // synchronise, and it holds no React state of its own. `serializeDraft`
  // returns null once the draft matches the saved Flow again, which is how an
  // undo back to the start clears the draft rather than leaving one behind
  // claiming changes that are no longer there.
  useEffect(() => {
    if (!canEdit || !readyRef.current) return;
    const raw = serializeDraft(draft, savedDraft, new Date());
    try {
      if (raw === null) window.localStorage.removeItem(draftKey);
      else window.localStorage.setItem(draftKey, raw);
    } catch {
      /* private mode, or the quota; the draft is a convenience either way */
    }
  }, [draft, savedDraft, draftKey, canEdit]);

  /**
   * Whether there is a draft, derived rather than stored: it is exactly "the
   * draft differs from the saved Flow", which is the same question
   * `serializeDraft` answers, so the line and the storage can never disagree.
   * The restored draft keeps its own timestamp only until the first edit; after
   * that the draft is this session's, and "just now" is the honest answer.
   */
  const hasDraft = canEdit && draftDiffers(draft, savedDraft);
  const draftLabel =
    restored && draft === restored.draft
      ? draftSavedLabel(restored.savedAt, new Date())
      : "Draft saved";

  /** Saving or deleting the Flow retires its draft: it has nothing left to resume. */
  const clearStoredDraft = useCallback(() => {
    try {
      window.localStorage.removeItem(draftKey);
    } catch {
      /* private mode */
    }
  }, [draftKey]);

  /**
   * Every edit goes through here. `key` coalesces keystrokes on one field into
   * one undo step; a discrete edit (add an action, pick a trigger) passes none.
   */
  const update = useCallback(
    (
      patch: Partial<FlowDraft> | ((current: FlowDraft) => Partial<FlowDraft>),
      key?: string
    ) => {
      setHistory((current) =>
        recordDraft(
          current,
          {
            ...current.present,
            ...(typeof patch === "function" ? patch(current.present) : patch),
          },
          { key }
        )
      );
    },
    []
  );
  const undo = useCallback(() => setHistory((h) => undoDraft(h)), []);
  const redo = useCallback(() => setHistory((h) => redoDraft(h)), []);

  /**
   * Back to the saved Flow, as one edit: the storage writer then drops the
   * stored draft on its own, and Undo brings the changes back.
   */
  const discardDraft = useCallback(() => {
    update(savedDraft);
    toast.info("Changes discarded. Undo brings them back.");
  }, [update, savedDraft]);

  /**
   * The Flows Agent (#838): a validated `flows.draft` hand-back lands here as
   * one edit, through the same `update` a manual edit takes, so it is one Undo
   * step and Save sends it like anything else. Settings merge per action so a
   * patch that adds one action cannot erase a neighbour's configuration.
   */
  const applyAgentPatch = useCallback(
    (raw: Parameters<typeof draftPatchFromAgent>[0]) =>
      update((current) => {
        // A Connector write gets a Human review in front of it by default (#841).
        const patch = ensureReviewBeforeConnectorWrites(raw, current);
        const next = draftPatchFromAgent(patch);
        const settings = mergeAgentSettings(current.settings, patch);
        // The op checked the pairing rule against the trigger the model
        // named; the draft is the authority on which one it actually is.
        const trigger = next.trigger !== undefined ? next.trigger : current.trigger;
        const actions = next.actions ?? current.actions;
        if (!triggerHasConditions(trigger) && (next.conditions ?? current.conditions).length) {
          toast.error("This trigger cannot have conditions. The draft was not changed.");
          return current;
        }
        if (trigger && !actionsFitTrigger(actions, trigger)) {
          const { kept, discarded } = partitionActionsForTrigger(actions, trigger);
          toast.error(
            `“${FLOW_TRIGGER_LABELS[trigger]}” cannot run ${discarded
              .map((action) => FLOW_ACTIONS[action].label)
              .join(", ")}; left out of the draft.`
          );
          next.actions = kept;
        }
        const patched = settings ? { ...current, ...next, settings } : { ...current, ...next };
        return next.actions && !patch.actionSettings?.steps
          ? replaceDraftActions({ ...patched, actions: current.actions }, next.actions)
          : patched;
      }),
    [update]
  );
  // The Flows Agent docks in the workspace's right rail, where the Preview
  // sits, so "open" is a rail question, not a local flag (#837). It stays
  // mounted once opened, the way the Preview does, so closing it does not throw
  // the conversation away.
  const [agentMounted, setAgentMounted] = useState(false);
  // Null until the first click, so the dialog's code loads only then.
  const [testing, setTesting] = useState<boolean | null>(null);
  // The prompt waiting for the panel, carrying an id: the panel outlives every
  // ask, so a second one with the same words has to be distinguishable from the
  // one already sent. Cleared the moment the panel takes it, which is what stops
  // a Canvas→Form→Canvas round trip from replaying it as a new turn.
  const [agentPrompt, setAgentPrompt] = useState<{ id: string; text: string } | null>(null);
  // The panel lives inside the Canvas view, so the Form unmounts it. Holding
  // the conversation id here is what makes a round trip resume the thread
  // instead of opening a blank one.
  const [agentConversationId, setAgentConversationId] = useState<string | null>(null);

  // Keyed by the fields the patch touches, so typing in one field coalesces
  // while toggling a switch and then typing next to it stay two steps.
  const patchSettings = useCallback<FlowStepHandlers["patchSettings"]>(
    (key, patch, id) =>
      update(
        (current) => patchDraftActionSettings(current, key, patch, id),
        `settings.${id ?? key}.${Object.keys(patch).sort().join(",")}`
      ),
    [update]
  );

  /** A trigger change awaiting confirmation because it discards configuration. */
  const [pendingTrigger, setPendingTrigger] = useState<FlowTrigger | null>(null);
  const [isPending, startTransition] = useTransition();
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  const { rightRail, openRightRail, closeRightRail } = useShell();
  const agentOpen = rightRail === "agent";
  const openAgent = useCallback(() => {
    setAgentMounted(true);
    openRightRail("agent");
  }, [openRightRail]);
  const askAgent = useCallback(
    (message: string) => {
      setAgentPrompt({ id: crypto.randomUUID(), text: message });
      openAgent();
    },
    [openAgent]
  );

  // Which rendering; remembered per Member in this browser. Restored after
  // mount (deferred, like the Preview launcher does) so the server-rendered
  // form and the first client paint agree.
  const viewKey = flowViewKey(memberId);
  const [view, setView] = useState<FlowView>("form");
  const slideDirection = useSlidingDirection(view, ["form", "canvas"]);
  useDeferredStoredValue(viewKey, parseFlowView, (stored) => {
    if (stored) setView(stored);
  });
  // The canvas's node panel: shown while a step is selected, and dropped when
  // the rendering switches, since the form has no node to show it for. It
  // floats over the canvas and holds no seat in the workspace's right rail, so
  // selecting a step evicts neither the Preview nor the Flows Agent. (It used
  // to claim the rail, back when it carried the Add palette; that palette is
  // now the canvas's own `+`.)
  const [nodePanelOpen, setNodePanelOpen] = useState(false);
  function chooseView(next: FlowView) {
    setView(next);
    setNodePanelOpen(false);
    try {
      window.localStorage.setItem(viewKey, next);
    } catch {
      /* private mode */
    }
  }

  // Undo / Redo shortcuts, in both renderings, but never while typing in a
  // field: the browser's own text undo owns those keystrokes.
  useEffect(() => {
    if (!canEdit) return;
    function onKeyDown(event: KeyboardEvent) {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== "z") return;
      if (isTypingTarget(event.target)) return;
      event.preventDefault();
      if (event.shiftKey) redo();
      else undo();
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [undo, redo, canEdit]);

  const flowsHref = `/assistants/${assistantId}/flows`;

  const status = flowDraftStatus(draft, { isDefaultFlow, isEdit });
  const {
    dwellOk,
    triggerOk,
    proactive,
    responseOk,
    conditionsOk,
    canSave,
    disabledHint,
  } =
    status;

  /**
   * Picks a trigger, clearing configuration the new trigger cannot express.
   * Crossing the reactive/proactive line invalidates the whole Response step (and
   * any conditions), so the admin is asked first rather than losing work silently.
   */
  const chooseTrigger = useCallback(
    (next: FlowTrigger) => {
      if (triggerChangePlan(draft, next).needsConfirmation) {
        setPendingTrigger(next);
        return;
      }
      update({ trigger: next });
    },
    [draft, update]
  );

  function applyPendingTrigger() {
    if (pendingTrigger === null) return;
    const applied = applyTriggerChange(draft, pendingTrigger);
    setPendingTrigger(null);
    update(applied);
  }

  function save() {
    if (!canSave || !canEdit) return;
    const payload = flowSavePayload(draft, flow ?? seed ?? null);
    startTransition(async () => {
      // A failed save stays on the page with the draft intact: leaving would
      // strand the edits behind a toast that already went away.
      try {
        if (isEdit) {
          await updateFlowAction(flow.id, {
            ...(flow.builtIn ? {} : { name: draft.name.trim() }),
            ...payload,
          });
          toast.success("Flow updated");
        } else {
          const created = await createFlowAction(assistantId, {
            name: draft.name.trim(),
            ...payload,
          });
          // The Flows Agent thread held on the new-Flow canvas follows the Flow
          // it became; a failure here loses nothing the Editor can see now.
          await adoptFlowsAgentThreadAction(assistantId, created.id).catch(() => undefined);
          toast.success("Flow created");
        }
      } catch (error) {
        if (isRedirectError(error)) throw error;
        toast.error(actionErrorMessage(error, "The flow could not be saved"));
        return;
      }
      clearStoredDraft();
      router.push(flowsHref);
    });
  }

  function handleDelete() {
    if (!flow || !canEdit) return;
    const target = flow;
    confirmDelete({
      title: <>Delete &ldquo;{target.name}&rdquo;?</>,
      description:
        "It moves to Trash. You can restore it for 30 days.",
      confirmLabel: "Delete flow",
      onConfirm: async () => {
        toastTrashed("Flow", [await deleteFlowAction(target.id)]);
        clearStoredDraft();
        router.push(flowsHref);
      },
    });
  }

  const stepHandlers = useMemo<FlowStepHandlers>(
    () => ({
      chooseTrigger,
      removeTrigger: () => update({ trigger: null }),
      setDwell: (dwell) => update({ dwell }, "dwell"),
      setHttpMethods: (httpMethods) => update({ httpMethods }, "httpMethods"),
      setInternalEvent: (internalEvent) => update({ internalEvent }, "internalEvent"),
      setConditionLogic: (conditionLogic) => update({ conditionLogic }),
      // Same count = a field inside a condition is being typed, so coalesce;
      // a different count is a condition added or removed, its own step.
      setConditions: (conditions) =>
        update(
          { conditions },
          conditions.length === draft.conditions.length ? "conditions" : undefined
        ),
      addAction: (action, index, path) => update((current) => insertDraftAction(current, action, index, path)),
      setStepPath: (id, path) => update((current) => setStepPath(current, id, path)),
      removeAction: (action, id) => {
        const target = id ?? draftActionSteps(draft).find((step) => step.action === action)?.id ?? "";
        const remove = () => update((current) => removeActionStep(current, target));
        if (!draftActionSteps(draft).some((step) => step.path?.branchId === target)) return remove();
        confirmDelete({
          title: "Remove this branch?",
          description: "The steps in its paths are removed too.",
          confirmLabel: "Remove branch",
          onConfirm: remove,
        });
      },
      removePath: (branchId, pathId) => {
        const remove = () => update((current) => removeBranchPath(current, branchId, pathId));
        if (siblingSteps(draftActionSteps(draft), { branchId, pathId }).length === 0) return remove();
        confirmDelete({
          title: "Remove this path?",
          description: "The steps in it are removed too.",
          confirmLabel: "Remove path",
          onConfirm: remove,
        });
      },
      duplicateAction: (id) => {
        const copyId = `action:copy:${crypto.randomUUID()}`;
        update((current) => duplicateActionStep(current, id, copyId));
        return copyId;
      },
      moveAction: (id, to) => update((current) => moveActionStep(current, id, to)),
      setActions: (actions) => update((current) => replaceDraftActions(current, actions)),
      patchSettings,
      setCustomMessage: (customMessage, id) => update((current) => patchDraftCustomMessage(current, customMessage, id), `customMessage.${id ?? "legacy"}`),
    }),
    [chooseTrigger, update, patchSettings, draft, confirmDelete]
  );

  const canDelete = isEdit && canEdit && !flow.builtIn;

  const header = (
    <div className="flex flex-wrap items-center gap-3">
      <Link
        href={flowsHref}
        className="text-muted-foreground press-text flex items-center gap-1 text-sm font-medium hover:opacity-70"
      >
        <ChevronLeft className="size-4" strokeWidth={3} />
        All flows
      </Link>
      <span aria-hidden className="text-muted-foreground">/</span>
      <Input
        value={draft.name}
        onChange={(e) => update({ name: e.target.value }, "name")}
        placeholder="Name this flow…"
        aria-label="Flow name"
        name="name"
        autoComplete="off"
        disabled={!canEdit || (isEdit && flow.builtIn)}
        // A floor, so the row wraps before the name does: with the Preview open
        // the other controls used to squeeze this field down to a few letters.
        className="h-9 min-w-48 flex-1 font-semibold"
      />
      {isEdit &&
        (trust ? (
          <div className="shrink-0">
            <TrustBadge trust={trust} />
          </div>
        ) : null)}
      {canEdit && (
        <div className="flex items-center gap-1">
          <Hint label="Undo (⌘Z)">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Undo"
              disabled={!canUndo(history)}
              onClick={undo}
            >
              <Undo2 className="size-4" />
            </Button>
          </Hint>
          <Hint label="Redo (⇧⌘Z)">
            <Button
              type="button"
              variant="ghost"
              size="icon"
              aria-label="Redo"
              disabled={!canRedo(history)}
              onClick={redo}
            >
              <Redo2 className="size-4" />
            </Button>
          </Hint>
        </div>
      )}
      {/* Form ↔ Canvas: two renderings of one draft. Toggle buttons rather
          than tabs: there is no tab panel to point at, the whole editor swaps. */}
      <div
        role="group"
        aria-label="Editor view"
        className="border-input flex items-center rounded-lg border p-0.5"
      >
        {(
          [
            { value: "form", label: "Form", icon: LayoutList },
            { value: "canvas", label: "Canvas", icon: Workflow },
          ] as const
        ).map((option) => (
          <button
            key={option.value}
            type="button"
            aria-pressed={view === option.value}
            onClick={() => chooseView(option.value)}
            className={cn(
              "press-control flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs font-medium transition-colors",
              view === option.value
                ? "bg-primary text-primary-foreground"
                : "text-muted-foreground hover:text-foreground"
            )}
          >
            <option.icon className="size-3.5" />
            {option.label}
          </button>
        ))}
      </div>
      {view === "canvas" && canEdit && (
        <Hint label={agentOpen ? "Hide Flows Agent" : "Flows Agent"}>
          <Button
            type="button"
            variant={agentOpen ? "default" : "outline"}
            size="sm"
            aria-pressed={agentOpen}
            onClick={() => (agentOpen ? closeRightRail("agent") : openAgent())}
          >
            <Zap className="size-4" /> Agent
          </Button>
        </Hint>
      )}
      {canEdit && (
        <Button type="button" variant="outline" size="sm" onClick={() => setTesting(true)}>
          Test
        </Button>
      )}
      {testing !== null && (
        <FlowTestDialog
          key={draft.trigger}
          open={testing}
          onOpenChange={setTesting}
          assistantId={assistantId}
          flow={flow}
          draft={draft}
        />
      )}
      {/* Quiet reassurance, not a control: it says the draft in this browser is
          current, which is the question an Editor who just reloaded has. */}
      {hasDraft && (
        <div className="flex items-center gap-1">
          <Hint label="Your unsaved changes are kept in this browser until you save or discard them.">
            <span className="text-muted-foreground hidden text-xs sm:inline">
              <RollInText text={draftLabel} />
            </span>
          </Hint>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            onClick={discardDraft}
          >
            Discard
          </Button>
        </div>
      )}
      {isEdit && (
        <div className="flex items-center gap-2">
          <Button
            variant="ghost"
            nativeButton={false}
            render={<Link href={`${flowsHref}/${flow.id}/runs`} />}
          >
            Runs
          </Button>
          {/* Delete used to live in the canvas's own menu; with that menu gone
              it is one control in both renderings. */}
          {canDelete && (
            <Button
              type="button"
              variant="destructive"
              onClick={handleDelete}
            >
              Delete
            </Button>
          )}
          <Button
            variant="ghost"
            nativeButton={false}
            render={<Link href={flowsHref} />}
          >
            {canEdit ? "Cancel" : "Close"}
          </Button>
        </div>
      )}
    </div>
  );

  const footer = (
    <div ref={bottomBarRef} className="sticky bottom-2 z-20 flex flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border bg-card/95 px-3 py-2 shadow-light backdrop-blur">
      <StatusItem ok={triggerOk} required label="Trigger set" />
      <StatusItem
        rolling
        ok={!triggerHasConditions(draft.trigger) || (draft.conditions.length > 0 && conditionsOk)}
        required={false}
        label={
          !triggerHasConditions(draft.trigger)
            ? "No conditions for this trigger"
            : draft.conditions.length === 0
              ? "No conditions added"
              : conditionsOk
                ? "Conditions added"
                : "Conditions need setup"
        }
      />
      <StatusItem ok={responseOk} required label="Response added" />
      <div className="ml-auto flex items-center gap-4">
        {canEdit && disabledHint && (
          <span className="text-muted-foreground flex items-center gap-1.5 text-sm">
            <Info className="size-4" /> {disabledHint}
          </span>
        )}
        {canEdit ? (
          <Button
            loading={isPending}
            type="button"
            disabled={!canSave || isPending}
            onClick={save}
          >
            <RollInText text={isPending ? "Saving…" : isEdit ? "Save changes" : "Create flow"} />
          </Button>
        ) : (
          <span className="text-muted-foreground text-sm">Read-only</span>
        )}
      </div>
    </div>
  );

  const triggerDialog = (
    <Dialog
      open={pendingTrigger !== null}
      onOpenChange={(open) => {
        if (!open) setPendingTrigger(null);
      }}
    >
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>Change the trigger?</DialogTitle>
        </DialogHeader>
        <DialogBody>
          <p className="text-muted-foreground text-sm">
            {pendingTrigger === null
              ? null
              : (() => {
                  const plan = triggerChangePlan(draft, pendingTrigger);
                  return `“${FLOW_TRIGGER_LABELS[pendingTrigger]}” cannot run ${plan.discarded
                    .map((action) => FLOW_ACTIONS[action].label)
                    .join(", ")}${
                    plan.clearsConditions
                      ? ", and a flow that starts on its own has no conditions"
                      : ""
                  }. Changing the trigger removes ${
                    plan.clearsConditions ? "them" : "those actions"
                  }; everything else is kept.`;
                })()}
          </p>
        </DialogBody>
        <DialogFooter className="flex justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            onClick={() => setPendingTrigger(null)}
          >
            Keep current trigger
          </Button>
          <Button type="button" onClick={applyPendingTrigger}>
            Change and clear
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );

  if (view === "canvas") {
    return (
      <SlidingPanel activeKey={view} direction={slideDirection}>
      <div
        className={cn(
          "flex h-full min-h-0 flex-col",
          isPending && "pointer-events-none opacity-70"
        )}
      >
        <div className="border-b px-4 py-3 sm:px-5">
          {header}
          {notice}
        </div>
        {/* Canvas left, the rail right (#837). The Flows Agent docks where the
            Preview does and wears its chrome, so the two swap rather than
            stack; the canvas's own node panel is the rail's third tenant. */}
        <div className="relative flex min-h-0 flex-1">
          <FlowCanvasView
            assistantId={assistantId}
            flowId={flow?.id ?? null}
            memberId={memberId}
            readOnly={!canEdit}
            draft={draft}
            status={status}
            isDefaultFlow={isDefaultFlow}
            helpDesks={helpDesks}
            faqs={faqs}
            assistants={assistants}
            connections={connections}
            handlers={stepHandlers}
            panelOpen={nodePanelOpen}
            onOpenPanel={() => setNodePanelOpen(true)}
            onClosePanel={() => setNodePanelOpen(false)}
            onOpenPreview={() => openRightRail("preview")}
            onAskAgent={canEdit ? askAgent : undefined}
            agentOpen={agentOpen}
          />
          {canEdit && agentMounted && (
            <FlowsAgentPanel
              assistantId={assistantId}
              flowId={flow?.id ?? null}
              draft={draft}
              onDraftPatch={applyAgentPatch}
              collapsed={!agentOpen}
              onCollapsedChange={(collapsed) =>
                collapsed ? closeRightRail("agent") : openAgent()
              }
              prompt={agentPrompt}
              onPromptSent={() => setAgentPrompt(null)}
              resumeConversationId={agentConversationId}
              onConversationChange={setAgentConversationId}
              providerReady={agentProviderReady}
            />
          )}
        </div>
        <div className="px-4 pb-2 sm:px-5">{footer}</div>
        {triggerDialog}
        {confirmDeleteModal}
      </div>
      </SlidingPanel>
    );
  }

  const steps = draftActionSteps(draft);
  const picker = actionPickerFor(draft.trigger);
  const renderStep = (step: FlowActionStep, index: number, count: number): ReactNode => {
    const action = step.action;
    const meta = FLOW_ACTIONS[action];
    const Icon = meta.icon;
    return (
      <div key={step.id} className="space-y-3 rounded-lg border bg-background p-3">
        <div className="flex items-start gap-3">
          <Icon className="text-muted-foreground mt-0.5 size-4 shrink-0" />
          <div className="min-w-0 flex-1">
            <div className="flex items-center gap-2">
              <h3 className="text-sm font-medium">{meta.label}</h3>
              {!actionConfigured(action, step.settings, step.customMessage ?? "") && (
                <Badge variant="outline">Needs setup</Badge>
              )}
              {meta.beta && (
                <Badge
                  variant="outline"
                  className="text-muted-foreground rounded-full"
                >
                  beta
                </Badge>
              )}
            </div>
            <p className="text-muted-foreground text-sm">{meta.subtitle}</p>
          </div>
          {/* Order is the run order, and these are its keyboard
              route; the canvas reorders by dragging too. */}
          {canEdit && count > 1 && (
            <div className="flex gap-1">
              <Hint label={`Move ${meta.label} earlier`}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Move ${meta.label} earlier`}
                  disabled={index === 0}
                  onClick={() =>
                    stepHandlers.moveAction(step.id, index - 1)
                  }
                >
                  <ArrowUp className="size-4" />
                </Button>
              </Hint>
              <Hint label={`Move ${meta.label} later`}>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Move ${meta.label} later`}
                  disabled={index === count - 1}
                  onClick={() =>
                    stepHandlers.moveAction(step.id, index + 1)
                  }
                >
                  <ArrowDown className="size-4" />
                </Button>
              </Hint>
            </div>
          )}
          {canEdit && !proactive && (
            <Hint label={`Copy ${meta.label}`}>
              <Button type="button" variant="ghost" size="icon" disabled={draft.actions.length >= 20} aria-label={`Copy ${meta.label}`}
                onClick={() => stepHandlers.duplicateAction(step.id)}><Copy className="size-4" /></Button>
            </Hint>
          )}
          {canEdit && (
            <Hint label={`Remove ${meta.label}`}>
              <Button
                type="button"
                variant="outline"
                size="icon"
                aria-label={`Remove ${meta.label}`}
                onClick={() => stepHandlers.removeAction(action, step.id)}
              >
                <AnimatedIcon icon={Trash2} size={16} />
              </Button>
            </Hint>
          )}
        </div>
        {action !== "branch" && draft.actions.includes("branch") && (
          <RunsInSelect step={step} steps={steps} onChange={(path) => stepHandlers.setStepPath(step.id, path)} />
        )}
        {actionHasConfig(action) && (
          <FlowActionConfig
            action={action}
            assistantId={assistantId}
            settings={step.settings}
            customMessage={step.customMessage ?? ""}
            helpDesks={helpDesks}
            faqs={faqs}
            assistants={assistants}
            connections={connections}
            onPatchSettings={(key, patch) => patchSettings(key, patch, step.id)}
            onCustomMessageChange={(message) => stepHandlers.setCustomMessage(message, step.id)}
            onRemovePath={(pathId) => stepHandlers.removePath(step.id, pathId)}
            draft={draft}
            stepId={step.id}
          />
        )}
        {action === "branch" && (
          <BranchPathSteps
            branch={step}
            steps={steps}
            canEdit={canEdit}
            picker={picker}
            renderStep={renderStep}
            onAdd={(added, path) => stepHandlers.addAction(added, undefined, path)}
          />
        )}
      </div>
    );
  };

  return (
    <SlidingPanel activeKey={view} direction={slideDirection} panelClassName="overflow-y-auto">
    <div
      className={cn(
        "mx-auto max-w-2xl px-4 py-5 sm:px-5",
        isPending && "pointer-events-none opacity-70"
      )}
    >
      {header}
      {notice}

      {/* A disabled fieldset is how a Viewer reads the same form without a
          second, read-only rendering of every field. */}
      {/* The sticky footer covers the bottom of the viewport; a scroll margin on
          every field keeps a focused one from landing underneath it. The
          scroller is the console's, so this is the side of it we own. */}
      <fieldset disabled={!canEdit} className="mt-4 min-w-0 space-y-4 pb-3 [&_*]:scroll-mb-20">
        <StepCard
          icon={MousePointerClick}
          title="Trigger"
          badge={isDefaultFlow ? null : "required"}

          defaultOpen={!triggerOk}
        >
          <FlowTriggerConfig
            isDefaultFlow={isDefaultFlow}
            trigger={draft.trigger}
            dwell={draft.dwell}
            dwellOk={dwellOk}
            proactive={proactive}
            onChoose={chooseTrigger}
            onRemove={stepHandlers.removeTrigger}
            onDwellChange={stepHandlers.setDwell}
            httpMethods={draft.httpMethods}
            flowId={flow?.id ?? null}
            onHttpMethodsChange={stepHandlers.setHttpMethods}
            internalEvent={draft.internalEvent}
            onInternalEventChange={stepHandlers.setInternalEvent}
          />
        </StepCard>

        <StepCard
          icon={ListFilter}
          title="Conditions"
          badge={isDefaultFlow ? null : "optional"}

          defaultOpen={draft.conditions.length > 0}
        >
          <FlowConditionsConfig
            isDefaultFlow={isDefaultFlow}
            trigger={draft.trigger}
            proactive={!triggerHasConditions(draft.trigger)}
            conditionLogic={draft.conditionLogic}
            conditions={draft.conditions}
            onLogicChange={stepHandlers.setConditionLogic}
            onConditionsChange={stepHandlers.setConditions}
          />
        </StepCard>

        <StepCard
          icon={MessageSquareReply}
          title="Response"
          badge={isDefaultFlow ? null : "required"}

          defaultOpen={!responseOk}
        >
          <div className="space-y-3">
            {siblingSteps(steps).map((step, index, shared) => renderStep(step, index, shared.length))}

            {canEdit && (
              <div>
                <p className="text-sm font-semibold">Add an action</p>
                <div className="mt-2 grid gap-2 sm:grid-cols-2">
                  {picker.map(
                    (key) => {
                      const meta = FLOW_ACTIONS[key];
                      const Icon = meta.icon;
                      const added = siblingSteps(steps).some((step) => step.action === key);
                      return (
                        <button
                          key={key}
                          type="button"
                          disabled={added}
                          onClick={() => stepHandlers.addAction(key)}
                          className="hover:bg-muted/50 press flex items-start gap-2.5 rounded-lg border bg-card px-3 py-2.5 text-left transition-colors disabled:pointer-events-none disabled:opacity-40"
                        >
                          <Icon className="text-foreground/70 mt-0.5 size-5 shrink-0" />
                          <span className="min-w-0">
                            <span className="flex items-center gap-2 text-sm font-semibold">
                              {meta.label}
                              {meta.beta && (
                                <Badge
                                  variant="outline"
                                  className="text-muted-foreground rounded-full"
                                >
                                  beta
                                </Badge>
                              )}
                            </span>
                            <span className="text-muted-foreground block text-sm">
                              {meta.subtitle}
                            </span>
                          </span>
                        </button>
                      );
                    }
                  )}
                </div>
              </div>
            )}
          </div>
        </StepCard>
      </fieldset>

      {triggerDialog}
      {footer}
      {confirmDeleteModal}
    </div>
    </SlidingPanel>
  );
}
