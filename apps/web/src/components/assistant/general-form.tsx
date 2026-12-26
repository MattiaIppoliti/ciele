"use client";

import { StatusBadge as StatusPill } from "@/components/spaceui/status-badge";

import { useId, useRef, useState, useTransition, type ReactNode } from "react";
import type {
  Assistant,
  ModelRef,
  ModelSource,
  Provider,
  QuickReplyButton,
  QuickReplyType,
  PlatformEvalModel,
} from "@agent-hub/core";
import { modelSelector, sameModel, shortId } from "@agent-hub/core";

import { PROVIDER_NAMES, currentModelId } from "@agent-hub/agent/client";
import { actionErrorMessage } from "@/lib/action-error";
import { modelCatalogWith } from "@/lib/platform-model-catalog";
import {
  ModelAllowList,
  modelAllowListSummary,
} from "@/components/chat/model-allow-list";
import { ModelSourceSelect } from "@/components/chat/model-source-select";
import { AvatarUpload } from "@/components/settings/avatar-upload";
import { FieldHeader } from "@/components/settings/field-header";
import {
  SectionTimeline,
  TimelineSection,
} from "@/components/settings/section-timeline";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { GripVertical, Plus, X } from "lucide-react";
import { moveOrderedId, reorderItemsByIds } from "@/lib/list-order";
import { bottomBarRef } from "@/components/shell/bottom-bar";
import { toast } from "@/lib/toast";
import { MARKDOWN_TOOLBAR_BASIC, MarkdownEditor } from "@/components/ui/markdown-editor";
import { updateAssistantAction, uploadAssistantAvatarAction } from "@/app/actions";

import { Button } from "@agent-hub/ui";
import { Hint } from "@agent-hub/ui";
import { Input } from "@agent-hub/ui";
import { Switch } from "@/components/ui/motion-switch";
import { RollInText } from "@/components/motion/roll-in-text";
import { RollingNumber } from "@/components/motion/rolling-number";
import { formatCount } from "@/lib/format";
import {
  SortableHandle,
  SortableItem,
  SortableList,
} from "@/components/ui/sortable-list";
import { Textarea } from "@/components/ui/textarea";
import { useUnsavedChanges } from "@/components/ui/use-unsaved-changes";
import { useConfirmDelete } from "@/components/ui/confirm-delete-modal";
import { useTopBarFormActions } from "@/components/settings/form-actions";

import { VoiceSettings, EMPTY_VOICE_SETTINGS } from "./voice-settings";

const TITLE_MAX = 200;
const SUGGESTED_QUESTION_MAX = 500;
const DESCRIPTION_MAX = 500;
const AI_DISCLAIMER_MAX = 1000;
const ANSWERING_STYLE_MAX = 10000;
const QUICK_REPLY_MAX = 50;

const QUICK_REPLY_TYPES: Array<{ value: QuickReplyType; label: string }> = [
  { value: "send_text", label: "Send text into chat" },
  { value: "escalation", label: "Escalation" },
  { value: "external_link", label: "Open external link" },
  { value: "faq", label: "FAQ" },
];

function quickReplyTypeLabel(type: QuickReplyType): string {
  return QUICK_REPLY_TYPES.find((t) => t.value === type)?.label ?? type;
}

/** The on/off pill beside a section's switch. */
function StatePill({ on, children }: { on: boolean; children: ReactNode }) {
  return <StatusPill status={on ? "online" : "offline"} primaryText={children} />;
}

/** `n/max` under a field: only the changing half rolls. */
function CharCount({ value, max }: { value: number; max: number }) {
  return (
    <p className="text-muted-foreground mt-1 text-right text-xs tabular-nums">
      <RollingNumber value={value} />/{formatCount(max)}
    </p>
  );
}

/**
 * The General section. Cancel discards the draft by remounting the form on
 * the saved Assistant, which resets every field at once instead of each one
 * by hand, and is exactly what reopening the page would show.
 */
export function GeneralForm(props: Omit<Parameters<typeof GeneralFormBody>[0], "onDiscard">) {
  const [version, setVersion] = useState(0);
  return (
    <GeneralFormBody key={version} {...props} onDiscard={() => setVersion((v) => v + 1)} />
  );
}

function GeneralFormBody({
  assistant,
  canEdit,
  unavailableProviders,
  platformModels,
  modelSources,
  onDiscard,
}: {
  /** False for a Role that may read the Assistant but not edit it: Save stays off. */
  canEdit: boolean;
  /** Throws the draft away (see `GeneralForm`). */
  onDiscard: () => void;
  assistant: Assistant;
  /** Providers this Organization has no credential for; the picker skips them. */
  unavailableProviders: Provider[];
  platformModels: PlatformEvalModel[];
  /** Sources per catalogue model (`modelSourcesByModel`), for the Source select. */
  modelSources: Record<string, ModelSource[]>;
}) {
  const modelCatalog = modelCatalogWith(platformModels);
  const [isPending, startTransition] = useTransition();
  // Its own transition, so an avatar upload never reads as "Saving…".
  const [isUploading, startUpload] = useTransition();
  const fieldId = useId();
  const titleRef = useRef<HTMLInputElement>(null);
  const [titleError, setTitleError] = useState("");

  const [title, setTitle] = useState(assistant.title);
  const [nickname, setNickname] = useState(assistant.nickname);
  const [avatarUrl, setAvatarUrl] = useState(assistant.avatarUrl ?? "");
  const [avatarPreviewUrl, setAvatarPreviewUrl] = useState("");
  const [description, setDescription] = useState(assistant.description);
  const [welcomeMessage, setWelcomeMessage] = useState(
    assistant.welcomeMessage
  );
  const [aiDisclaimer, setAiDisclaimer] = useState(assistant.aiDisclaimer);
  const [questions, setQuestions] = useState<string[]>(
    assistant.suggestedQuestions
  );
  const [quickReplies, setQuickReplies] = useState<QuickReplyButton[]>(
    assistant.quickReplies ?? []
  );
  const [answeringStyle, setAnsweringStyle] = useState(
    assistant.answeringStyle
  );
  const [simplifiedThinking, setSimplifiedThinking] = useState(
    assistant.simplifiedThinking
  );
  const [satisfactionSurvey, setSatisfactionSurvey] = useState(
    assistant.satisfactionSurvey ?? false
  );
  const [modelProvider, setModelProvider] = useState<Provider>(
    assistant.modelProvider
  );
  // A retired model (Haiku 4.5, gpt-5.1-mini) opens on the model that now
  // answers in its place, which is also what the runtime already runs.
  const [modelId, setModelId] = useState(() =>
    currentModelId(assistant.modelProvider, assistant.modelId)
  );
  const [modelSource, setModelSource] = useState<ModelSource | null>(
    assistant.modelSource ?? null
  );
  const [allowedModels, setAllowedModels] = useState<ModelRef[]>(
    assistant.allowedModels ?? []
  );
  const configured: ModelRef = {
    provider: modelProvider,
    modelId,
    ...(modelSource ? { source: modelSource } : {}),
  };
  const [voice, setVoice] = useState(assistant.voice ?? EMPTY_VOICE_SETTINGS);
  const [attachmentsEnabled, setAttachmentsEnabled] = useState(
    assistant.attachmentsEnabled ?? false
  );
  // The shared sortable primitive makes the complete quick-reply card follow
  // the pointer and swaps it only after it crosses a neighbouring card.
  const [draggedReplyId, setDraggedReplyId] = useState<string | null>(null);
  const [reorderAnnouncement, setReorderAnnouncement] = useState("");

  const voiceDirty =
    JSON.stringify(voice) !== JSON.stringify(assistant.voice ?? EMPTY_VOICE_SETTINGS);
  // A configured model that moved is implicitly in the picker, so drop any
  // duplicate of it rather than storing the same model twice.
  const extraModels = allowedModels.filter((ref) => !sameModel(ref, configured));
  const modelSourceDirty = modelSource !== (assistant.modelSource ?? null);
  const satisfactionDirty = satisfactionSurvey !== (assistant.satisfactionSurvey ?? false);
  const dirty =
    voiceDirty ||
    satisfactionDirty ||
    title !== assistant.title ||
    nickname !== assistant.nickname ||
    description !== assistant.description ||
    welcomeMessage !== assistant.welcomeMessage ||
    aiDisclaimer !== assistant.aiDisclaimer ||
    answeringStyle !== assistant.answeringStyle ||
    simplifiedThinking !== assistant.simplifiedThinking ||
    modelProvider !== assistant.modelProvider ||
    // Compared against the resolved id the state opened on, or a retired
    // model would load the form already dirty.
    modelId !== currentModelId(assistant.modelProvider, assistant.modelId) ||
    modelSourceDirty ||
    JSON.stringify(allowedModels) !==
      JSON.stringify(assistant.allowedModels ?? []) ||
    attachmentsEnabled !== (assistant.attachmentsEnabled ?? false) ||
    JSON.stringify(questions) !== JSON.stringify(assistant.suggestedQuestions) ||
    JSON.stringify(quickReplies) !==
      JSON.stringify(assistant.quickReplies ?? []);

  // A reload or closed tab would drop every unsaved field without a word, and
  // so would the sidebar, the top bar or another SETUP section: the browser
  // prompts for the first two, the hook asks before the links.
  const { confirmDelete, confirmDeleteModal } = useConfirmDelete();
  useUnsavedChanges({ dirty: canEdit && dirty, saving: isPending, confirmDelete });

  // The same Cancel and Save in the top bar.
  const formActions = useTopBarFormActions({
    dirty,
    saving: isPending,
    saveDisabled: isUploading || !canEdit,
    onSave: handleSave,
    onCancel: onDiscard,
  });

  function handleSave() {
    if (!title.trim()) {
      setTitleError("Enter a title for this assistant.");
      titleRef.current?.focus();
      return;
    }
    startTransition(async () => {
      try {
      await updateAssistantAction(assistant.id, {
        title: title.trim(),
        nickname: nickname.trim(),
        description,
        welcomeMessage,
        aiDisclaimer,
        suggestedQuestions: questions.map((q) => q.trim()).filter(Boolean),
        quickReplies: quickReplies
          .map((b) => ({ ...b, label: b.label.trim() }))
          .filter((b) => b.label),
        answeringStyle,
        simplifiedThinking,
        modelProvider,
        modelId,
        // Only when it moved, so saving the rest of the form never needs the
        // `model_source` column during the deploy window before it exists.
        ...(modelSourceDirty ? { modelSource } : {}),
        ...(satisfactionDirty ? { satisfactionSurvey } : {}),
        allowedModels: extraModels,
        attachmentsEnabled,
        ...(voiceDirty ? { voice } : {}),
      });
      toast.success("Settings saved");
      } catch (error) {
        toast.error(actionErrorMessage(error, "Could not save settings"));
      }
    });
  }

  async function uploadAvatar(file: File) {
    const previewUrl = URL.createObjectURL(file);
    setAvatarPreviewUrl(previewUrl);
    const form = new FormData();
    form.set("file", file);
    try {
      const result = await uploadAssistantAvatarAction(assistant.id, form);
      if (result.error) {
        toast.error(result.error);
        return;
      }
      if (result.avatarUrl) {
        setAvatarUrl(result.avatarUrl);
        toast.success("Avatar uploaded");
      }
    } catch (error) {
      toast.error(actionErrorMessage(error, "Could not upload the avatar"));
    } finally {
      // A failed upload must not leave the local preview posing as the logo.
      URL.revokeObjectURL(previewUrl);
      setAvatarPreviewUrl("");
    }
  }

  return (
    <div className="pt-6 pb-16">
      <SectionTimeline>
      <TimelineSection title="Identity" boxed>
      <div className="space-y-5">
      {/* Logo */}
      <div className="space-y-2">
        <FieldHeader
          title="Assistant logo"

        />
        <AvatarUpload
          value={avatarPreviewUrl || avatarUrl}
          onFile={(file) =>
            startUpload(async () => {
              await uploadAvatar(file);
            })
          }
          fallback={
            <span className="bg-primary text-primary-foreground flex size-full items-center justify-center text-2xl font-semibold">
              {title.slice(0, 1).toUpperCase() || "?"}
            </span>
          }
        />
      </div>

      {/* Title */}
      <div className="space-y-2">
        <FieldHeader
          title="Assistant title"
          htmlFor={`${fieldId}-title`}

        />
        <Input
          ref={titleRef}
          id={`${fieldId}-title`}
          aria-describedby={titleError ? `${fieldId}-title-error` : undefined}
          aria-invalid={titleError ? true : undefined}
          name="title"
          autoComplete="off"
          // The limits the save validates: past them it failed with a server
          // error instead of a message.
          maxLength={TITLE_MAX}
          value={title}
          onChange={(e) => {
            setTitle(e.target.value);
            if (titleError && e.target.value.trim()) setTitleError("");
          }}
        />
        {titleError && (
          <p id={`${fieldId}-title-error`} className="text-destructive text-sm">
            {titleError}
          </p>
        )}
      </div>

      {/* Nickname */}
      <div className="space-y-2">
        <FieldHeader
          title="Nickname"
          htmlFor={`${fieldId}-nickname`}

        />
        <Input
          id={`${fieldId}-nickname`}

          name="nickname"
          autoComplete="off"
          maxLength={TITLE_MAX}
          value={nickname}
          onChange={(e) => setNickname(e.target.value)}
        />
      </div>

      {/* Description */}
      <div className="space-y-2">
        <FieldHeader
          title="Description"
          htmlFor={`${fieldId}-description`}

        />
        <div>
          <Textarea
            id={`${fieldId}-description`}

            name="description"
            value={description}
            maxLength={DESCRIPTION_MAX}
            onChange={(e) => setDescription(e.target.value)}
            rows={3}
            className="resize-none"
          />
          <CharCount value={description.length} max={DESCRIPTION_MAX} />
        </div>
      </div>
      </div>
      </TimelineSection>

      <TimelineSection title="Messaging" boxed>
      <div className="space-y-5">
      {/* Welcome message */}
      <div className="space-y-2">
        <FieldHeader
          title="Welcome message"
          htmlFor={`${fieldId}-welcome`}

        />
        <MarkdownEditor
          id={`${fieldId}-welcome`}
          name="welcomeMessage"
          value={welcomeMessage}
          onChange={setWelcomeMessage}
          toolbar={MARKDOWN_TOOLBAR_BASIC}
          rows={5}
        />
      </div>

      {/* AI Disclaimer */}
      <div className="space-y-2">
        <FieldHeader
          title="AI Disclaimer"
          htmlFor={`${fieldId}-disclaimer`}
          hint="Leave empty to hide."
        />
        <div>
          <Textarea
            id={`${fieldId}-disclaimer`}
            aria-describedby={`${fieldId}-disclaimer-hint`}
            name="aiDisclaimer"
            value={aiDisclaimer}
            maxLength={AI_DISCLAIMER_MAX}
            onChange={(e) => setAiDisclaimer(e.target.value)}
            rows={3}
            placeholder="AI answers are not perfect, so please double-check any critical information."
            className="resize-none"
          />
          <CharCount value={aiDisclaimer.length} max={AI_DISCLAIMER_MAX} />
        </div>
      </div>
      </div>
      </TimelineSection>

      <TimelineSection title="Model & knowledge" boxed>
      <div className="space-y-5">
      {/* Model */}
      <div className="space-y-2">
        <FieldHeader
          title="Model"
          hint="Widget uses organization credentials. Preview uses your default model."
        />
        {/* Stacked until the page column has room for the three side by side;
            its width, not the window's, since both sidebars can take from it. */}
        <div className="flex flex-col gap-2 @lg:flex-row">
          <Select value={modelProvider} onValueChange={(provider) => {
            const next = provider as Provider;
            setModelProvider(next);
            setModelId(modelCatalog[next][0].id);
            setModelSource(null);
          }} className="w-full @lg:w-40">
            <SelectTrigger aria-label="Model provider">
              <SelectValue>{PROVIDER_NAMES[modelProvider]}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {/* Providers without a static catalog (openai_compatible) are
                  not offered per-assistant: the runtime reaches them through
                  cross-provider fallback with the connection's chat model. */}
              {(Object.keys(PROVIDER_NAMES) as Provider[])
                .filter((p) => modelCatalog[p].length > 0)
                .map((p) => (
                  <SelectItem key={p} value={p}>
                    {PROVIDER_NAMES[p]}
                  </SelectItem>
                ))}
            </SelectContent>
          </Select>
          <Select value={modelId} onValueChange={(next) => {
            setModelId(next);
            setModelSource(null);
          }} className="min-w-0 flex-1">
            <SelectTrigger aria-label="Model">
              <SelectValue>{modelCatalog[modelProvider].find((m) => m.id === modelId)?.label ?? modelId}</SelectValue>
            </SelectTrigger>
            <SelectContent>
              {modelCatalog[modelProvider].map((m) => (
                <SelectItem key={m.id} value={m.id}>
                  {m.label}
                  <span className="text-muted-foreground ml-auto font-mono text-xs">{m.id}</span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
          <ModelSourceSelect
            sources={modelSources[modelSelector({ provider: modelProvider, modelId })] ?? []}
            value={modelSource}
            onChange={setModelSource}
          />
        </div>
      </div>

      {/* Models the chat window offers */}
      <div className="space-y-2">
        <FieldHeader
          title="Let visitors choose the model"
          hint="Leave empty to hide the picker."
        />
        <ModelAllowList
          catalog={modelCatalog}
          configured={configured}
          value={allowedModels}
          onChange={setAllowedModels}
          unavailable={unavailableProviders}
          sources={modelSources}
        />
        <p className="text-muted-foreground text-xs">
          Published chat: {modelAllowListSummary(extraModels, unavailableProviders)}
          {extraModels.length > 0 && " Preview lists selected models and marks missing connections as unavailable."}
        </p>
      </div>

      {/* Visitor attachments */}
      <div className="space-y-2">
        <FieldHeader
          title="Let visitors attach files"
          htmlFor={`${fieldId}-attachments`}
          hint="PDF, Office, text, images. Read once; never stored."
        />
        <div className="flex items-center gap-3">
          <Switch
            id={`${fieldId}-attachments`}
            aria-describedby={`${fieldId}-attachments-hint`}
            checked={attachmentsEnabled}
            onCheckedChange={setAttachmentsEnabled}
            aria-label="Let visitors attach files"
          />
          <span className="text-muted-foreground text-sm">
            {attachmentsEnabled
              ? "Visitors can attach files."
              : "Visitors cannot attach files."}
          </span>
        </div>
      </div>
      </div>
      </TimelineSection>

      <TimelineSection title="Voice mode">
        <VoiceSettings assistantId={assistant.id} value={voice} onChange={setVoice} variant="embedded" />
      </TimelineSection>

      <TimelineSection title="Behavior" boxed>
      <div className="space-y-5">
      {/* Answering style (the assistant's system prompt) */}
      <div className="space-y-2">
        <FieldHeader
          title="Answering style"
          htmlFor={`${fieldId}-style`}
          hint="Platform rules still apply."
        />
        <div>
          <Textarea
            id={`${fieldId}-style`}
            aria-describedby={`${fieldId}-style-hint`}
            name="answeringStyle"
            value={answeringStyle}
            maxLength={ANSWERING_STYLE_MAX}
            onChange={(e) => setAnsweringStyle(e.target.value)}
            rows={8}
            placeholder={
              "e.g. You are the virtual assistant for Acme Corp. Be warm and concise, use bullet points for procedures, and always end factual answers with the relevant team to contact…"
            }
            className="resize-y"
          />
          <CharCount value={answeringStyle.length} max={ANSWERING_STYLE_MAX} />
        </div>
      </div>

      {/* Simplified thinking */}
      <div className="border-t pt-5">
        <div className="flex flex-col gap-3 @lg:flex-row @lg:items-start @lg:justify-between @lg:gap-4">
          <div className="min-w-0">
            <FieldHeader
              title="Simplified thinking"
              htmlFor={`${fieldId}-thinking`}
              hint="Short progress updates in chat and Inbox."
            />
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <StatePill on={simplifiedThinking}>
              <RollInText text={simplifiedThinking ? "On" : "Off"} />
            </StatePill>
            <Switch
              id={`${fieldId}-thinking`}
              aria-describedby={`${fieldId}-thinking-hint`}
              checked={simplifiedThinking}
              onCheckedChange={setSimplifiedThinking}
              aria-label="Simplified thinking"
            />
          </div>
        </div>
      </div>

      {/* Satisfaction rating */}
      <div className="border-t pt-5">
        <div className="flex flex-col gap-3 @lg:flex-row @lg:items-start @lg:justify-between @lg:gap-4">
          <div className="min-w-0">
            <FieldHeader
              title="Satisfaction rating"
              htmlFor={`${fieldId}-satisfaction`}
              hint="Ask visitors to rate the chat when it ends."
            />
          </div>
          <div className="flex shrink-0 items-center gap-3">
            <StatePill on={satisfactionSurvey}>
              <RollInText text={satisfactionSurvey ? "On" : "Off"} />
            </StatePill>
            <Switch
              id={`${fieldId}-satisfaction`}
              aria-describedby={`${fieldId}-satisfaction-hint`}
              checked={satisfactionSurvey}
              onCheckedChange={setSatisfactionSurvey}
              aria-label="Satisfaction rating"
            />
          </div>
        </div>
      </div>
      </div>
      </TimelineSection>

      <TimelineSection title="Shortcuts" boxed>
      <div className="space-y-5">
      {/* Suggested questions */}
      <div className="space-y-2">
        <FieldHeader
          title="Suggested questions"

        />
        <div className="space-y-2">
          {questions.map((q, i) => (
            <div key={i} className="flex items-center gap-2">
              <Input
                value={q}
                onChange={(e) =>
                  setQuestions(
                    questions.map((cur, j) => (j === i ? e.target.value : cur))
                  )
                }
                placeholder="e.g. How do I reset my password?"
                // The hint is not a value: Tab moves on instead of filling it in.
                data-text-completion="off"
                aria-label={`Suggested question ${i + 1}`}
                autoComplete="off"
                maxLength={SUGGESTED_QUESTION_MAX}
              />
              <Hint label="Remove question">
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={`Remove question ${i + 1}`}
                  onClick={() =>
                    setQuestions(questions.filter((_, j) => j !== i))
                  }
                >
                  <X className="size-4" />
                </Button>
              </Hint>
            </div>
          ))}
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={() => setQuestions([...questions, ""])}
          >
            <Plus className="size-4" /> Add question
          </Button>
        </div>
      </div>

      {/* Quick reply buttons */}
      <div className="space-y-2">
        <FieldHeader
          title="Quick reply buttons"

        />
        <SortableList
          values={quickReplies.map((button) => button.id)}
          onReorder={(ids) =>
            setQuickReplies((current) => reorderItemsByIds(current, ids))
          }
          className="space-y-2"
        >
          <p className="sr-only" aria-live="polite">{reorderAnnouncement}</p>
          {quickReplies.map((button, i) => {
            const patchButton = (patch: Partial<QuickReplyButton>) =>
              setQuickReplies(
                quickReplies.map((cur, j) =>
                  j === i ? { ...cur, ...patch } : cur
                )
              );
            const move = (dir: -1 | 1) => {
              const j = i + dir;
              if (j < 0 || j >= quickReplies.length) return;
              const ids = moveOrderedId(
                quickReplies.map((reply) => reply.id),
                button.id,
                quickReplies[j]!.id
              );
              setQuickReplies(reorderItemsByIds(quickReplies, ids));
              setReorderAnnouncement(
                `${button.label || "Button"} moved to position ${j + 1} of ${quickReplies.length}`
              );
            };
            return (
              <SortableItem
                key={button.id}
                value={button.id}
                onDragStart={() => setDraggedReplyId(button.id)}
                onDragEnd={() => setDraggedReplyId(null)}
              >
                <div
                  className={`space-y-2 rounded-xl border p-3 transition-[background-color,box-shadow] ${
                    draggedReplyId === button.id
                      ? "bg-muted/50 ring-primary/50 ring-2"
                      : draggedReplyId
                        ? "ring-primary/20"
                        : ""
                  }`}
                >
                  <div className="flex items-center gap-2">
                    <Hint label="Drag to reorder" side="left">
                      <SortableHandle
                        aria-label={`Drag ${button.label || "button"} to reorder it`}
                        onKeyDown={(event) => {
                          if (event.key === "ArrowUp") {
                            event.preventDefault();
                            move(-1);
                          }
                          if (event.key === "ArrowDown") {
                            event.preventDefault();
                            move(1);
                          }
                        }}
                        className="text-muted-foreground/60 hover:text-foreground focus-visible:ring-ring flex h-9 w-7 shrink-0 touch-none items-center justify-center rounded-md outline-none transition-colors select-none focus-visible:ring-2 data-[dragging=true]:cursor-grabbing md:cursor-grab"
                        data-dragging={draggedReplyId === button.id}
                      >
                        <GripVertical className="size-5" />
                      </SortableHandle>
                    </Hint>
                  <Input
                    value={button.label}
                    onChange={(e) => patchButton({ label: e.target.value })}
                    placeholder="Button name"
                    aria-label={`Quick reply ${i + 1} name`}
                    autoComplete="off"
                    className="flex-1"
                  />
                  <Select value={button.type} onValueChange={(type) => patchButton({ type: type as QuickReplyType })} className="w-48">
                    <SelectTrigger aria-label={`Quick reply ${i + 1} type`}>
                      <SelectValue>{quickReplyTypeLabel(button.type)}</SelectValue>
                    </SelectTrigger>
                    <SelectContent>
                      {QUICK_REPLY_TYPES.map((t) => (
                        <SelectItem key={t.value} value={t.value}>
                          {t.label}
                        </SelectItem>
                      ))}
                    </SelectContent>
                  </Select>
                  <Hint label="Remove button">
                    <Button
                      type="button"
                      variant="ghost"
                      size="icon-sm"
                      aria-label={`Remove button ${i + 1}`}
                      onClick={() =>
                        setQuickReplies(quickReplies.filter((_, j) => j !== i))
                      }
                    >
                      <X className="size-4" />
                    </Button>
                  </Hint>
                  </div>
                {(button.type === "send_text" || button.type === "faq") && (
                  <Input
                    value={button.text ?? ""}
                    onChange={(e) => patchButton({ text: e.target.value })}
                    placeholder={
                      button.type === "faq"
                        ? "FAQ question to answer"
                        : "Message sent into the chat"
                    }
                    aria-label={
                      button.type === "faq"
                        ? `Quick reply ${i + 1} FAQ question`
                        : `Quick reply ${i + 1} message`
                    }
                    autoComplete="off"
                  />
                )}
                {button.type === "external_link" && (
                  <Input
                    value={button.url ?? ""}
                    onChange={(e) => patchButton({ url: e.target.value })}
                    placeholder="https://example.com/page"
                    aria-label={`Quick reply ${i + 1} link URL`}
                    type="url"
                    inputMode="url"
                    autoComplete="off"
                    spellCheck={false}
                  />
                )}
                </div>
              </SortableItem>
            );
          })}
        </SortableList>
        <div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={quickReplies.length >= QUICK_REPLY_MAX}
            onClick={() =>
              setQuickReplies([
                ...quickReplies,
                { id: shortId(), label: "", type: "send_text" },
              ])
            }
          >
            <Plus className="size-4" /> Add button (
            <span className="tabular-nums">
              <RollingNumber value={quickReplies.length} />/{formatCount(QUICK_REPLY_MAX)}
            </span>
            )
          </Button>
        </div>
      </div>
      </div>
      </TimelineSection>
      </SectionTimeline>

      {/* Save bar */}
      {/* `z-10`: above the fields scrolling under it, or a select trigger (its
          focus ring stacks it) paints over the bar. */}
      <div ref={bottomBarRef} className="bg-content sticky bottom-0 z-10 -mx-2 flex items-center justify-end gap-3 border-t px-2 py-4">
        {/* The live region stays mounted: one that appears together with its
            text is not reliably announced. */}
        <span role="status" aria-live="polite" className="text-muted-foreground text-sm">
          {dirty && <RollInText text="Unsaved changes" />}
        </span>
        {formActions}
      </div>
      {confirmDeleteModal}
    </div>
  );
}
