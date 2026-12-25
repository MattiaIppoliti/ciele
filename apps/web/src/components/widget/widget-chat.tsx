"use client";

import { Button as CieleButton, Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody } from "@agent-hub/ui";
import dynamic from "next/dynamic";
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from "react";
import { useSearchParams } from "next/navigation";
import type { QuickReplyButton, WidgetStyle, StudyModeSettings } from "@agent-hub/core";
import { googleFontHref, resolveWidgetStyle } from "@/lib/widget-style";
import { reviewStatusSentence } from "@/lib/review-status";
import type { ChatReplyPart } from "@agent-hub/agent/client";
import { consumeTurnStream, type TurnView } from "@agent-hub/agent/client";
import { feedbackReactionScore, type FeedbackReactionId } from "@agent-hub/core";
import { playFeedback } from "@agent-hub/ui/feedback";
import { toast } from "@/lib/toast";
import { ChatHeader } from "@/components/chat/chat-header";
import { FULLSCREEN_GUTTER, WIDEN_TRANSITION } from "@/components/chat/fullscreen-motion";
import { ProgressLine } from "@/components/chat/progress-line";
import { StudyProvider } from "@/components/chat/study-context";
import { StudyMenu } from "@/components/chat/study-menu";
import { ComponentReplyPart } from "@/components/chat/component-part";
import { FeedbackDialog } from "@/components/chat/feedback-dialog";
import { IdentityGate } from "@/components/chat/identity-gate";
import { FlowButtonIcon } from "@/components/chat/flow-button-icon";
import { hasMarkdownSyntax } from "@/components/chat/markdown-detect";
import { ComposerPulse } from "@/components/chat/composer-pulse";
import { CHAT_CARD, CHAT_CARD_HOVER } from "@/components/chat/chat-card";
import { ThinkingPanel } from "@/components/chat/thinking-panel";
import {
  Message,
  MessageBubble,
  MessageBubbleContent,
  MessageContent,
  MessageScroller,
} from "@/components/agents/message";
import { PromptInput } from "@/components/agents/prompt-input";
import { SpeechPlayback } from "@/components/chat/speech-playback";
import { chatMessagesFromStored } from "@/components/chat/stored-messages";
import { patchLastBot, runTurn } from "@/components/chat/turn-session";
import { AUTO_CHAT_MODEL, toPromptModels, useChatModels } from "@/components/chat/use-chat-models";
import { useComposerTrigger, replaceToken } from "@/components/chat/use-composer-trigger";
import { useHelpDesks } from "@/components/chat/use-help-desks";
import { TriggerList, TriggerRow } from "@/components/chat/trigger-list";
import { useAttachments } from "@/components/chat/use-attachments";
import {
  AttachmentChips,
  AttachmentDropHint,
  AttachmentInput,
} from "@/components/chat/attachment-chips";
import { StreamingResponse } from "@/components/agents/streaming-response";
import { Citations, type CitationItem } from "@/components/agents/citations";
import { toCitationItems } from "@/components/chat/citation-items";
import {
  latestHelpDeskId,
  repliesClosed,
  visibleReplyParts,
} from "@/components/chat/visible-reply-parts";
import {
  UNREAD_MESSAGE,
  chatOpenFiresOnMount,
  readTriggerMessage,
  triggerReportKey,
  type TriggerReport,
} from "@/lib/widget-triggers";
import type { WidgetConversationSummary, WidgetMemory } from "./widget-history";
import { ArrowRight, ExternalLink, DraftingCompass } from "lucide-react";
import { Headphones, HelpCircle, Maximize2, Paperclip } from "lucide-react";
import { EmojiFeedback } from "@/components/chat/emoji-feedback";
import { sentAtLabel } from "@/lib/format";
import { startPolling } from "@/lib/poll-loop";
import { visitorId } from "./visitor-id";
import {
  mergeById,
  nextLivePollDelay,
  type WidgetLiveState,
} from "@/lib/widget-live";
import type { StoredMessage } from "@agent-hub/core";

const LazyChatMarkdown = lazy(async () => {
  const chatMarkdownModule = await import("@/components/chat/chat-markdown");
  return { default: chatMarkdownModule.ChatMarkdown };
});

function DeferredChatMarkdown({ text, className }: { text: string; className?: string }) {
  const plain = (
    <p className={`leading-relaxed whitespace-pre-wrap ${className ?? ""}`}>{text}</p>
  );
  // Plain text never mounts the lazy component â€” React.lazy starts fetching
  // on first render, so gating here keeps the markdown chunk off the initial
  // load (e.g. an unformatted welcome message) until a message needs it.
  if (!hasMarkdownSyntax(text)) return plain;
  return (
    <Suspense fallback={plain}>
      <LazyChatMarkdown text={text} className={className} />
    </Suspense>
  );
}

const IFRAME_SANDBOX = "allow-scripts allow-same-origin allow-forms allow-popups";

/**
 * Renders an `iframe` reply part: an inline embed sized by the flow's height
 * config, with an optional lightbox (fullscreen overlay) toggle when enabled.
 */
function IframeReplyPart({
  part,
}: {
  part: Extract<ChatReplyPart, { type: "iframe" }>;
}) {
  const [open, setOpen] = useState(false);
  const title = part.title?.trim() || "Embedded content";
  const height = `${part.height ?? 30}${part.heightUnit ?? "vh"}`;
  return (
    <div className="max-w-[90%]">
      {(part.title || part.lightbox) && (
        <div className="mb-1.5 flex items-center justify-between gap-2">
          {part.title ? (
            <span className="text-sm font-medium">{title}</span>
          ) : (
            <span />
          )}
          {part.lightbox && (
            <CieleButton
              variant="ghost"
              size="icon-sm"
              type="button"
              onClick={() => setOpen(true)}
              className="press-control text-muted-foreground hover:text-foreground"
              aria-label="Open in full screen"
            >
              <Maximize2 className="size-4" />
            </CieleButton>
          )}
        </div>
      )}
      <div className="overflow-hidden rounded-2xl border">
        <iframe
          src={part.url}
          title={title}
          sandbox={IFRAME_SANDBOX}
          className="w-full"
          style={{ height }}
        />
      </div>
      <Dialog open={open} onOpenChange={setOpen}>
        <DialogContent
          data-modal-layout="lightbox"
          className="h-[calc(100dvh-2rem)] sm:max-w-6xl"
        >
          <DialogHeader>
            <DialogTitle>{title}</DialogTitle>
          </DialogHeader>
          <DialogBody
            className="min-h-0 flex-1 overflow-hidden"
            data-modal-padding="none"
          >
            <iframe
              src={part.url}
              title={title}
              sandbox={IFRAME_SANDBOX}
              className="h-full w-full border-0"
            />
          </DialogBody>
        </DialogContent>
      </Dialog>
    </div>
  );
}

type SourcesPart = Extract<ChatReplyPart, { type: "sources" }>;

/**
 * Concept→Source citations for the widget: the shared builder, plus the one
 * thing only this surface offers.
 *
 * Direct access (PRD #726): a cited file the assistant may hand over links to
 * the publication-gated download endpoint. Every other citation renders as it
 * does everywhere else.
 */
function widgetCitations(
  sources: SourcesPart["sources"],
  assistantId?: string
): CitationItem[] {
  return toCitationItems(sources, (source) =>
    assistantId && source.directAccess && source.sourceId
      ? `/api/widget/${assistantId}/sources/${source.sourceId}/download?visitorId=${encodeURIComponent(visitorId())}`
      : undefined
  );
}

/**
 * One assistant turn: the agent-activity stream, then each reply part. Text
 * parts render as beui StreamingResponse prose â€” the last one carries the
 * completion actions (copy, ðŸ‘/ðŸ‘Ž wired to message feedback) and the sources
 * disclosure built from the turn's Conceptâ†’Source citations.
 */
function BotMessageView({
  msg,
  active,
  hideEscalation,
  brandColor,
  assistantId,
  onSend,
  onOpenSupport,
  onVote,
  voiceEnabled,
  conversationId,
}: {
  msg: BotMsg;
  active: boolean;
  hideEscalation: boolean;
  brandColor: string;
  assistantId: string;
  onSend: (text: string, options?: { faq?: boolean }) => void;
  onOpenSupport: (helpDeskId?: string) => void;
  onVote: (reaction: FeedbackReactionId | null) => void;
  voiceEnabled?: boolean;
  conversationId: string | null;
}) {
  const parts = visibleReplyParts(msg.parts, !hideEscalation);
  const lastTextIndex = parts.reduce(
    (acc, part, index) => (part.type === "text" ? index : acc),
    -1
  );
  const citationItems = widgetCitations(
    parts.flatMap((part) => (part.type === "sources" ? part.sources : [])),
    assistantId
  );
  const feedback = msg.feedbackReaction ?? null;
  // A person's reply (#1082): their name above it, and no rating, it is not
  // an AI answer.
  const fromPerson = Boolean(msg.author);

  return (
    <Message from="assistant">
      <MessageContent className="gap-2">
        {msg.author && (
          <span className="text-muted-foreground text-xs font-medium">
            {msg.author.name}
            {msg.author.title ? ` · ${msg.author.title}` : ""}
          </span>
        )}
        <ThinkingPanel
          steps={msg.steps}
          phase={msg.phase}
          searchCount={msg.searchCount}
          active={active}
        />
        {parts.map((part, j) => {
          if (part.type === "text") {
            const isLast = j === lastTextIndex;
            return (
              <StreamingResponse
                key={j}
                status="complete"
                reactionTarget={isLast && msg.id && !fromPerson ? { messageId: msg.id, assistantId, visitorId: visitorId() } : undefined}
                copyText={part.text}
                showActions={isLast && Boolean(msg.id) && !fromPerson}
                extraActions={isLast && voiceEnabled && conversationId && msg.id && !active ? (
                  <SpeechPlayback endpoint={`/api/widget/${assistantId}/voice/speech`} visitorId={visitorId} conversationId={conversationId} messageId={msg.id} text={parts.filter((item) => item.type === "text").map((item) => item.text).join("\n\n")} />
                ) : null}
                sources={isLast ? citationItems : []}
                feedback={isLast ? feedback : null}
                onFeedbackChange={(next) => {
                  onVote(next);
                }}
              >
                <DeferredChatMarkdown text={part.text} />
              </StreamingResponse>
            );
          }
          if (part.type === "progress") {
            return <ProgressLine key={j} text={part.text} />;
          }
          if (part.type === "notification") {
            // Proactive nudge: set apart from an answer, since the visitor
            // did not ask for it (accent edge + optional heading).
            return (
              <MessageBubble key={j}>
                <MessageBubbleContent
                  className="max-w-[90%] space-y-1 border-l-2 bg-muted/60 [&>span[aria-hidden]]:bg-transparent"
                  style={{ borderLeftColor: brandColor }}
                >
                  {part.title && <p className="font-medium">{part.title}</p>}
                  <DeferredChatMarkdown text={part.content} />
                </MessageBubbleContent>
              </MessageBubble>
            );
          }
          if (part.type === "help_desk") {
            return (
              <CieleButton variant="primary" size="sm" wrap
                key={j}
                type="button"
                onClick={() => onOpenSupport(part.helpDeskId)}
                className={`press flex max-w-[90%] items-center gap-3 rounded-2xl px-3.5 py-3 text-left transition-colors ${CHAT_CARD_HOVER} ${CHAT_CARD}`}
              >
                {part.showIcon !== false && (
                  <FlowButtonIcon
                    icon={part.icon}
                    className="size-5"
                    style={{ color: brandColor }}
                  />
                )}
                <span className="text-sm font-medium">{part.label}</span>
                <ArrowRight className="text-muted-foreground ml-auto size-4" />
              </CieleButton>
            );
          }
          if (part.type === "human_review") {
            // The gate's state, honest about the pause (#841): the waiting
            // text above it is the Flow's own words, this line is the status.
            return (
              <div
                key={j}
                className="text-muted-foreground max-w-[90%] rounded-2xl rounded-tl-sm border border-dashed px-3.5 py-2 text-xs"
              >
                {reviewStatusSentence(part.status)}
              </div>
            );
          }
          if (part.type === "clarify") {
            return (
              <div
                key={j}
                className="bg-muted/40 max-w-[90%] rounded-2xl rounded-tl-sm border border-dashed px-3.5 py-2.5 text-sm"
              >
                <div className="text-muted-foreground flex items-center gap-1.5">
                  <HelpCircle className="size-4" />
                  <span className="text-xs font-medium">Quick question first</span>
                </div>
                <p className="mt-1.5">{part.question}</p>
                {part.found && part.found.length > 0 && (
                  <div className="text-muted-foreground mt-2 text-xs">
                    <span>Here&apos;s what I found so far:</span>
                    <ul className="mt-1 list-disc space-y-0.5 pl-4">
                      {part.found.map((f) => (
                        <li key={f}>{f}</li>
                      ))}
                    </ul>
                  </div>
                )}
              </div>
            );
          }
          if (part.type === "sources") {
            // Folded into the last text part's sources disclosure; only a
            // sources-only reply (no text) renders the standalone list.
            if (lastTextIndex !== -1) return null;
            return (
              <Citations
                key={j}
                citations={widgetCitations(part.sources, assistantId)}
                className="max-w-[90%]"
              />
            );
          }
          if (part.type === "button") {
            if (part.buttonType === "send_text" || part.buttonType === "faq") {
              return (
                <CieleButton variant="primary" size="sm" wrap
                  key={j}
                  type="button"
                  onClick={() =>
                    onSend(part.text ?? "", { faq: part.buttonType === "faq" })
                  }
                  className="press-control inline-flex max-w-[90%] items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"

                >
                  {part.label}
                  {part.showIcon !== false && (
                    <FlowButtonIcon icon={part.icon} className="size-3.5" />
                  )}
                </CieleButton>
              );
            }
            return (
              <CieleButton variant="primary" size="sm" wrap render={<a href={part.url} target="_blank" rel="noopener noreferrer" />}
                key={j}

                className="press-control inline-flex max-w-[90%] items-center gap-2 rounded-xl px-4 py-2.5 text-sm font-semibold text-white transition-opacity hover:opacity-90"

              >
                {part.label}
                {part.showIcon !== false && (
                  <FlowButtonIcon icon={part.icon} className="size-3.5" />
                )}
              </CieleButton>
            );
          }
          if (part.type === "iframe") {
            return <IframeReplyPart key={j} part={part} />;
          }
          if (part.type === "component") {
            return (
              <ComponentReplyPart key={j} part={part} onAsk={onSend} />
            );
          }
          if (part.type === "follow_ups") {
            return (
              <div key={j} className="w-full max-w-[92%] pt-1">
                <div className="flex items-center gap-3">
                  <span className="text-muted-foreground text-sm">
                    Suggested questions
                  </span>
                  <hr className="flex-1" />
                </div>
                <div className="mt-2 space-y-2">
                  {part.questions.map((q) => (
                    <CieleButton variant="secondary" size="sm" wrap
                      key={q}
                      type="button"
                      onClick={() => onSend(q)}
                      className="press w-full rounded-xl border bg-background px-4 py-3 text-left text-sm leading-snug transition-colors hover:bg-muted"
                    >
                      {q}
                    </CieleButton>
                  ))}
                </div>
              </div>
            );
          }
          return null;
        })}
        {msg.streamingText !== null && (
          <StreamingResponse status="streaming">
            <DeferredChatMarkdown text={msg.streamingText} />
            <span className="animate-pulse">â, </span>
          </StreamingResponse>
        )}
        {lastTextIndex === -1 && msg.id && parts.length > 0 && (
          <EmojiFeedback
            value={msg.feedbackReaction ?? null}
            onChange={onVote}
          />
        )}
      </MessageContent>
    </Message>
  );
}

const WidgetHistory = dynamic(
  () => import("./widget-history").then((module) => module.WidgetHistory)
);
const WidgetEscalation = dynamic(
  () => import("./widget-escalation").then((module) => module.WidgetEscalation)
);

interface BotMsg extends TurnView {
  role: "bot";
  id: string | null;
  feedback: -1 | 0 | 1;
  feedbackReaction?: FeedbackReactionId | null;
  /** Set when a person from the support team wrote this (#1082). */
  author?: { name: string; title?: string; avatarSeed: string };
}

/** A line about the Conversation itself: "Dana joined the conversation". */
interface NoticeMsg {
  role: "notice";
  id?: string;
  text: string;
  sentAt?: string;
}

type Msg = { role: "user"; id?: string; text: string; sentAt: string | null } | BotMsg | NoticeMsg;

/** What a Visitor reads when the request itself failed and no turn answered. */
const TURN_FAILED = "I can't answer right now. Try again in a moment.";

function emptyBot(): BotMsg {
  return {
    role: "bot",
    id: null,
    flowName: null,
    steps: [],
    parts: [],
    streamingText: null,
    phase: "running",
    searchCount: 0,
    iteration: null,
    iterationLimit: null,
    terminal: null,
    feedback: 0,
  };
}

export function WidgetChat({
  assistantId,
  nickname,
  avatarUrl,
  welcomeMessage,
  aiDisclaimer = "",
  suggestedQuestions,
  quickReplies = [],
  brandColor,
  style,
  collections,
  contactLabel = "Contact support",
  hideEscalation = false,
  requireSignIn = false,
  modelChoice = false,
  skills = [],
  attachmentsEnabled = false,
  voiceEnabled = false,
  studyMode,
}: {
  assistantId: string;
  voiceEnabled?: boolean;
  nickname: string;
  avatarUrl?: string | null;
  welcomeMessage: string;
  /** Disclaimer under the chat window; empty string hides it. */
  aiDisclaimer?: string;
  suggestedQuestions: string[];
  quickReplies?: QuickReplyButton[];
  brandColor: string;
  /**
   * The full Style section (§4.7); optional so callers that only know the
   * brand color (the editor preview) render unchanged. Colors resolve through
   * `resolveWidgetStyle`, so the three chat colors fall back to `brandColor`.
   */
  style?: WidgetStyle | null;
  collections: Array<{ id: string; name: string }>;
  contactLabel?: string;
  hideEscalation?: boolean;
  /** When true, the visitor must complete SSO before the chat is usable. */
  requireSignIn?: boolean;
  /**
   * Whether this Assistant's admin opened the model picker. The rows are
   * fetched only when it did (`useChatModels`), because they depend on live
   * Provider Connections and this page is static per Publication.
   */
  modelChoice?: boolean;
  /**
   * The Assistant's Skills that carry an opening line, frozen into the
   * Publication like everything else the widget shows. `/` writes one into the
   * box; the Skill's prompt layer applies to every answer either way.
   */
  skills?: Array<{
    id: string;
    name: string;
    description: string;
    starter: string;
  }>;
  /** Whether this Assistant accepts files from Visitors. Off by default. */
  attachmentsEnabled?: boolean;
  studyMode?: StudyModeSettings;
}) {
  // Effective Style-section values. The legacy `brandColor` prop stays the
  // fallback, so a caller that passes only it (the editor preview) is
  // identical to a style whose specific colors were never set.
  const ws = resolveWidgetStyle({
    ...(style ?? {}),
    brandColor: style?.brandColor ?? brandColor,
  });
  const fontHref = googleFontHref(ws.fontFamily);

  const [messages, setMessages] = useState<Msg[]>([]);
  const [conversationId, setConversationId] = useState<string | null>(null);
  // Who answers this Conversation (#1082, #1083): null until the server says.
  const [live, setLive] = useState<WidgetLiveState | null>(null);
  const lastVisitorMessageAt = useRef<number | null>(null);
  const liveCursor = useRef<string | null>(null);
  const [history, setHistory] = useState<WidgetConversationSummary[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  // The ?c= Context Hint is resolved client-side so the page shell can stay
  // static â€” one cached page per assistant, not per hint. Embeds can still
  // anchor a conversation to a collection via the URL; there is no in-chat tag
  // control.
  const searchParams = useSearchParams();
  const [anchored] = useState(
    () =>
      collections.find(
        (collection) => collection.id === searchParams.get("c")
      ) ?? null
  );

  // Honor the host page's theme when embedded. A host (e.g. the docs site or
  // the floating launcher) forwards `?theme=dark|light|system`; the widget
  // can't read its embedder's theme cross-origin, so we toggle the `dark`
  // class (and matching `color-scheme`) from the param. Done client-side so
  // the page shell stays static/cached (like the ?c= hint).
  //
  // The host may also change theme *after* load (a light/dark toggle on the
  // embedding page); the launcher forwards those via a `ciele:theme`
  // postMessage, handled below, since the iframe src can't be re-read.
  useEffect(() => {
    const root = document.documentElement;
    const applyDark = (dark: boolean) => {
      root.classList.toggle("dark", dark);
      root.style.colorScheme = dark ? "dark" : "light";
    };
    const applyTheme = (theme: string): (() => void) | undefined => {
      if (theme === "system") {
        const mq = window.matchMedia("(prefers-color-scheme: dark)");
        applyDark(mq.matches);
        const onChange = (e: MediaQueryListEvent) => applyDark(e.matches);
        mq.addEventListener("change", onChange);
        return () => mq.removeEventListener("change", onChange);
      }
      applyDark(theme === "dark");
    };

    const initial = searchParams.get("theme");
    const cleanup = initial ? applyTheme(initial) : undefined;

    // Live theme changes from the embedding page (posted by widget.js).
    let mediaCleanup: (() => void) | undefined;
    function onMessage(event: MessageEvent) {
      const data = event.data;
      if (
        data &&
        typeof data === "object" &&
        data.type === "ciele:theme" &&
        typeof data.theme === "string"
      ) {
        mediaCleanup?.();
        mediaCleanup = applyTheme(data.theme);
      }
    }
    window.addEventListener("message", onMessage);
    return () => {
      cleanup?.();
      mediaCleanup?.();
      window.removeEventListener("message", onMessage);
    };
  }, [searchParams]);
  const [draft, setDraft] = useState("");
  const [pending, setPending] = useState(false);
  // The picker's rows, and the Visitor's standing choice within this session.
  // Not persisted: a model choice is a property of how someone is asking right
  // now, not of who they are, and a remembered one would silently outlive the
  // allow-list that justified it.
  const models = useChatModels(assistantId, modelChoice);
  const [model, setModel] = useState<string | undefined>();
  const fileInputRef = useRef<HTMLInputElement>(null);
  const attachments = useAttachments(async (file) => {
    const body = new FormData();
    body.set("file", file);
    body.set("visitorId", visitorId());
    const response = await fetch(`/api/widget/${assistantId}/attachments`, {
      method: "POST",
      body,
    });
    const payload = (await response.json().catch(() => null)) as {
      name?: string;
      chars?: number;
      token?: string;
      message?: string;
    } | null;
    if (!response.ok || !payload?.token) {
      return {
        ok: false as const,
        message: payload?.message ?? "That file could not be read.",
      };
    }
    return {
      ok: true as const,
      name: payload.name ?? file.name,
      chars: payload.chars ?? 0,
      token: payload.token,
    };
  });

  /**
   * `@` reaches a help desk. The desks are fetched when the composer is first
   * focused, not on load: a host page whose visitor never opens the chat pays
   * nothing, and by the time the `+` menu can be opened the answer is in, so
   * that menu offers the entry only when there is something behind it.
   */
  const [deskTriggerSeen, setDeskTriggerSeen] = useState(false);
  const desks = useHelpDesks(assistantId, deskTriggerSeen);
  const composerRef = useRef<HTMLDivElement>(null);
  const composerTextarea = () =>
    composerRef.current?.querySelector("textarea") ?? null;
  const skillTrigger = useComposerTrigger({
    trigger: "/",
    items: skills,
    textarea: composerTextarea,
    // The starter is the message: it replaces the token and whatever sat
    // before it, because someone who typed `/` was reaching for the menu, not
    // writing a sentence that happens to contain one.
    onPick: (skill, token) => {
      const element = composerTextarea();
      const caret = element ? element.selectionStart : draft.length;
      const next = replaceToken(draft, token, caret, skill.starter);
      setDraft(next.text);
      skillTrigger.settle(next.caret);
    },
  });
  /**
   * What the `+` offers. Only what this Assistant can actually serve, so the
   * button is absent rather than empty when it can serve nothing, and picking
   * an entry writes its trigger rather than opening a second copy of the list.
   */
  const composerActions = [
    ...(attachmentsEnabled
      ? [
          {
            value: "attach",
            label: "Attach a file",

            icon: <Paperclip />,
            disabled: attachments.full,
          },
        ]
      : []),
    ...(skills.length > 0
      ? [
          {
            value: "skill",
            label: "Use a skill",

            icon: <DraftingCompass />,
          },
        ]
      : []),
    ...(desks.length > 0
      ? [
          {
            value: "desk",
            label: "Contact a help desk",

            icon: <Headphones />,
          },
        ]
      : []),
  ];

  const deskTrigger = useComposerTrigger({
    trigger: "@",
    items: desks,
    textarea: composerTextarea,
    // Picking a desk is a command, not a word: the token leaves the draft
    // entirely and the support panel opens on that desk. Writing "@Billing"
    // into the message would send the Assistant a sentence about a menu.
    onPick: (desk, token) => {
      const element = composerTextarea();
      const caret = element ? element.selectionStart : draft.length;
      const next = replaceToken(draft, token, caret, "");
      setDraft(next.text);
      deskTrigger.settle(next.caret);
      openSupport(desk.id);
    },
  });
  const [view, setView] = useState<"chat" | "support">("chat");
  const [supportHelpDeskId, setSupportHelpDeskId] = useState<string>();
  // Mirror of the preview panel's fullscreen: the layout centers in here,
  // and the embedding host (widget.js floater / docs drawer) is asked to
  // expand the iframe via postMessage â€” the iframe can't resize itself.
  const [fullscreen, setFullscreen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  const abortRef = useRef<AbortController | null>(null);
  // Widget SSO gate. `null` while we don't yet know (avoids flashing the gate);
  // resolved from the per-visitor /session endpoint.
  const [gate, setGate] = useState<{
    authenticated: boolean;
    provider: string | null;
  } | null>(requireSignIn ? null : { authenticated: true, provider: null });
  // Memory folder availability (#666): true only for SSO-signed users of an
  // org whose long-term memory toggle is on, resolved server-side.
  const [memoriesOn, setMemoriesOn] = useState(false);
  const [memories, setMemories] = useState<WidgetMemory[]>([]);

  const refreshGate = useCallback(async () => {
    try {
      const res = await fetch(`/api/widget/${assistantId}/session`, {
        cache: "no-store",
      });
      if (!res.ok) return;
      const data = (await res.json()) as {
        authenticated: boolean;
        provider: string | null;
        memories?: boolean;
      };
      setGate({ authenticated: data.authenticated, provider: data.provider });
      setMemoriesOn(Boolean(data.memories));
    } catch {
      // Leave the gate as-is; the chat API is the authoritative enforcer.
    }
  }, [assistantId]);

  useEffect(() => {
    let cancelled = false;
    fetch(`/api/widget/${assistantId}/session`, { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data) => {
        if (cancelled || !data) return;
        if (requireSignIn) {
          setGate({ authenticated: data.authenticated, provider: data.provider });
        }
        setMemoriesOn(Boolean(data.memories));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [requireSignIn, assistantId]);

  // The login popup posts back on success (see /api/sso/[provider]/callback).
  useEffect(() => {
    if (!requireSignIn) return;
    function onMessage(event: MessageEvent) {
      // The callback posts from our own origin (the iframe's origin); ignore
      // anything else.
      if (event.origin !== window.location.origin) return;
      if (
        event.data &&
        typeof event.data === "object" &&
        event.data.type === "ciele-sso"
      ) {
        void refreshGate();
      }
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [requireSignIn, refreshGate]);

  function startLogin(provider: string) {
    const url = `/api/sso/${provider}/start?assistantId=${assistantId}&returnTo=${encodeURIComponent(
      window.location.href
    )}`;
    const popup = window.open(url, "ciele-sso-login", "width=480,height=680");
    // Popup blocked â†’ fall back to a top-level redirect (breaks out of the
    // iframe); the callback returns to `returnTo` with the gate cookie set.
    if (!popup || popup.closed) {
      (window.top ?? window).location.href = url;
    }
  }

  const gated = requireSignIn && (gate === null || !gate.authenticated);

  function updateLastBot(update: (bot: BotMsg) => BotMsg) {
    setMessages((prev) => patchLastBot(prev, update));
  }

  async function send(text: string, options?: { faq?: boolean }) {
    const message = text.trim();
    if (!message || pending) return;
    setDraft("");
    setPending(true);
    // The two moments a Visitor hears (#817): the message going, and the
    // answer coming back on `done` below. Both mechanical, from the shared
    // vocabulary, so the widget and the console agree about this exchange.
    playFeedback("send");
    const sentAt = new Date().toISOString();
    lastVisitorMessageAt.current = Date.now();
    // Two minutes back, so a Visitor clock ahead of the server's never skips
    // an operator's message; what was already shown is de-duplicated by id.
    liveCursor.current ??= new Date(Date.now() - 120_000).toISOString();
    setMessages((prev) => [
      ...prev,
      { role: "user", text: message, sentAt },
      emptyBot(),
    ]);

    const controller = new AbortController();
    abortRef.current = controller;

    try {
      const outcome = await runTurn<BotMsg>({
        signal: controller.signal,
        request: (signal, turnId) =>
          fetch(`/api/widget/${assistantId}/chat`, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              visitorId: visitorId(),
              conversationId,
              collectionId: anchored?.id ?? null,
              message,
              turnId,
              // Advisory: the Publication's allow-list decides, and a selector it
              // does not name runs the configured model rather than failing.
              model: model ?? null,
              // Sealed at intake; the route opens them. Re-sent every turn, which
              // is why the chips stay on screen.
              attachments: attachments.tokens,
              // The embedding page, forwarded by the launcher as `?u=`, since the
              // request's own referer is this iframe, not the host page. Gates URL
              // Flow Conditions server-side (spec #550).
              pageUrl: searchParams.get("u"),
              ...(options?.faq ? { faq: true } : {}),
            }),
            signal,
          }),
        update: updateLastBot,
        onEvent: (event) => {
          if (event.type !== "operator") return;
          // A person answers here, or is on the way: no AI reply is coming,
          // so the empty bubble goes and the Widget starts listening.
          setMessages((prev) => {
            const last = prev.at(-1);
            return last?.role === "bot" && !last.id && last.parts.length === 0 ? prev.slice(0, -1) : prev;
          });
          setLive((current) => ({
            state: event.state,
            operatorName: event.operatorName,
            waitExpiresAt: current?.waitExpiresAt ?? null,
            waitTimedOut: false,
            helpDeskId: current?.helpDeskId ?? null,
          }));
        },
        onDone: ({ conversationId }) => {
          setConversationId(conversationId);
          playFeedback("reply");
        },
      });
      // An abort is the Visitor's own. A failure has no toast here, so the
      // bubble says it: left alone, it renders as nothing at all. The last
      // row is not a bubble when a person took over mid-turn, and then an
      // older answer must not be the one that apologises.
      if (outcome.status === "failed") {
        setMessages((prev) =>
          prev.at(-1)?.role === "bot"
            ? patchLastBot(prev, (bot) => ({
                ...bot,
                phase: "done",
                parts: [...bot.parts, { type: "text", action: "fallback", text: TURN_FAILED }],
              }))
            : prev
        );
      }
    } finally {
      abortRef.current = null;
      setPending(false);
    }
  }

  /**
   * Reports a proactive trigger and renders whatever it delivers (#541).
   *
   * A trigger with nothing configured for it streams zero bytes, so the bot
   * bubble is appended lazily â€” on the first event â€” and a silent turn leaves the
   * conversation untouched rather than showing an empty message. Each trigger is
   * reported once per mount; the delivery rule itself is enforced server-side.
   */
  const firedTriggers = useRef<Set<string>>(new Set());
  const fireTrigger = useCallback(
    async (report: TriggerReport) => {
      const key = triggerReportKey(report);
      if (firedTriggers.current.has(key)) return;
      firedTriggers.current.add(key);
      try {
        const response = await fetch(`/api/widget/${assistantId}/trigger`, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            visitorId: visitorId(),
            conversationId,
            collectionId: anchored?.id ?? null,
            trigger: report.trigger,
            ...(report.url ? { pageUrl: report.url } : {}),
            ...(report.elapsedSeconds !== undefined
              ? { elapsedSeconds: report.elapsedSeconds }
              : {}),
          }),
        });
        if (!response.ok || !response.body) return;
        let appended = false;
        await consumeTurnStream<BotMsg>(response.body, {
          update: (apply) => {
            if (!appended) {
              appended = true;
              setMessages((prev) => [...prev, { ...emptyBot(), phase: "done" }]);
              // The host owns the launcher, so only it can badge itself â€” and
              // only it knows whether the chat is currently on screen.
              window.parent?.postMessage(UNREAD_MESSAGE, "*");
            }
            updateLastBot(apply);
          },
          onDone: ({ conversationId, messageId }) => {
            setConversationId(conversationId);
            if (appended) updateLastBot((bot) => ({ ...bot, id: messageId }));
          },
        });
      } catch {
        /* network error â€” a nudge is best-effort by nature */
      }
    },
    // The report carries whichever conversation is current when the event fires;
    // re-firing after it changes is a no-op thanks to the per-trigger guard.
    [assistantId, anchored, conversationId]
  );

  // Proactive triggers. The floater script reports what only it can see â€” that
  // the host page loaded, its URL, and that the chat was opened (the frame is
  // warmed long before it is shown). Every other embed renders the chat visible
  // immediately, so for those mounting is opening.
  useEffect(() => {
    if (gated) return;
    if (chatOpenFiresOnMount(new URLSearchParams(searchParams.toString()))) {
      void fireTrigger({ trigger: "chat_open" });
    }
    function onMessage(event: MessageEvent) {
      const report = readTriggerMessage(event.data);
      if (report) void fireTrigger(report);
    }
    window.addEventListener("message", onMessage);
    return () => window.removeEventListener("message", onMessage);
  }, [gated, searchParams, fireTrigger]);

  async function refreshHistory() {
    try {
      // no-store: the browser otherwise serves a cached list for this stable
      // GET URL, so a conversation created this session wouldn't show until a
      // full page reload.
      const response = await fetch(
        `/api/widget/${assistantId}/conversations?visitorId=${visitorId()}`,
        { cache: "no-store" }
      );
      const data = await response.json();
      setHistory(data.conversations ?? []);
    } catch {
      setHistory([]);
    }
  }

  async function refreshMemories() {
    if (!memoriesOn) return;
    try {
      const response = await fetch(`/api/widget/${assistantId}/memories`, {
        cache: "no-store",
      });
      if (!response.ok) return;
      const data = await response.json();
      setMemories(data.memories ?? []);
    } catch {
      /* folder simply stays as-is */
    }
  }

  async function deleteMemory(id: string) {
    try {
      const response = await fetch(
        `/api/widget/${assistantId}/memories?id=${encodeURIComponent(id)}`,
        { method: "DELETE" }
      );
      if (response.ok) {
        setMemories((prev) => prev.filter((m) => m.id !== id));
      }
    } catch {
      /* leave the list untouched */
    }
  }

  async function toggleHistory() {
    if (!historyOpen) await Promise.all([refreshHistory(), refreshMemories()]);
    setHistoryOpen(!historyOpen);
  }

  async function loadConversation(id: string) {
    const response = await fetch(
      `/api/widget/${assistantId}/conversations?visitorId=${visitorId()}&messages=${id}`,
      { cache: "no-store" }
    );
    const data = await response.json();
    attachments.clear();
    setConversationId(id);
    setHistoryOpen(false);
    const stored: StoredMessage[] = data.messages ?? [];
    setMessages(chatMessagesFromStored(stored));
    seenLiveIds.current = new Set(stored.map((message) => message.id));
    liveCursor.current = stored.at(-1)?.createdAt ?? new Date().toISOString();
    lastVisitorMessageAt.current = null;
    setLive(data.live ?? null);
  }

  // The live poll (#1082, #1083): only while a person answers this
  // Conversation or is awaited, plus a slow check for a few minutes after the
  // Visitor last wrote so a takeover reaches them. Otherwise no requests.
  const seenLiveIds = useRef<Set<string>>(new Set());
  const liveState = live?.state ?? null;
  useEffect(() => {
    if (!conversationId) return;
    const nextDelay = (state: WidgetLiveState["state"] | null) =>
      nextLivePollDelay({
        state,
        lastVisitorMessageAt: lastVisitorMessageAt.current,
        now: Date.now(),
      });
    const firstDelay = nextDelay(liveState);
    if (firstDelay === null) return;
    return startPolling(async (signal) => {
      if (pending) return nextDelay(liveState);
      try {
        const after = liveCursor.current ?? new Date(Date.now() - 60_000).toISOString();
        const response = await fetch(
          `/api/widget/${assistantId}/live?visitorId=${visitorId()}&conversationId=${encodeURIComponent(conversationId)}&after=${encodeURIComponent(after)}`,
          { cache: "no-store" }
        );
        if (!response.ok || signal.aborted) return nextDelay(liveState);
        const data = (await response.json()) as { live: WidgetLiveState; messages: StoredMessage[] };
        // Only what a person or the system wrote arrives this way: the
        // Visitor's own words and the AI's answers are already on screen.
        const fresh = data.messages.filter(
          (message) =>
            (message.role === "operator" || message.role === "system") &&
            !seenLiveIds.current.has(message.id)
        );
        for (const message of fresh) seenLiveIds.current.add(message.id);
        const latest = data.messages.at(-1)?.createdAt;
        if (latest) liveCursor.current = latest;
        if (fresh.length > 0) {
          setMessages((prev) => mergeById(prev as Array<Msg & { id: string }>, chatMessagesFromStored(fresh) as Array<Msg & { id: string }>));
          if (fresh.some((message) => message.role === "operator")) playFeedback("reply");
        }
        if (data.live.waitTimedOut && liveState === "waiting") {
          // Nobody took it: say so, hand back to the AI, and offer the
          // desk's other ways to get in touch (#1083).
          setMessages((prev) => [
            ...prev,
            { role: "notice", text: "No one on the team was free. You can keep chatting with the assistant or choose another way to reach us." },
          ]);
          if (data.live.helpDeskId) openSupport(data.live.helpDeskId);
        }
        setLive(data.live);
        return nextDelay(data.live.state);
      } catch {
        return nextDelay(liveState);
      }
    }, firstDelay);
  }, [assistantId, conversationId, liveState, pending]);

  async function vote(bot: BotMsg, reaction: FeedbackReactionId | null) {
    if (!bot.id) return;
    const nextReaction = bot.feedbackReaction === reaction ? null : reaction;
    const feedback = feedbackReactionScore(nextReaction);
    setMessages((prev) =>
      prev.map((m) => (m.role === "bot" && m.id === bot.id ? { ...m, feedback, feedbackReaction: nextReaction } : m))
    );
    await fetch(`/api/widget/${assistantId}/feedback`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ messageId: bot.id, visitorId: visitorId(), reaction: nextReaction }),
    });
  }

  function openSupport(helpDeskId?: string) {
    setSupportHelpDeskId(helpDeskId);
    setView("support");
  }

  function close() {
    window.parent?.postMessage("ciele:close", "*");
  }

  const botReplies = messages.flatMap((message) =>
    message.role === "bot" ? [message.parts] : []
  );
  const recommendedHelpDeskId = latestHelpDeskId(botReplies);
  // A one-way notification closes the composer rather than letting the visitor
  // type into a dead end.
  const composerClosed = repliesClosed(botReplies);

  function newChat() {
    attachments.clear();
    abortRef.current?.abort();
    setMessages([]);
    setConversationId(null);
    setLive(null);
    liveCursor.current = null;
    lastVisitorMessageAt.current = null;
    seenLiveIds.current = new Set();
  }

  const applyFullscreen = useCallback((next: boolean) => {
    setFullscreen(next);
    // Hosts that know how (widget.js, the docs drawer) expand/restore the
    // iframe; a plain inline iframe simply centers its content.
    window.parent?.postMessage(
      next ? "ciele:fullscreen" : "ciele:restore",
      "*"
    );
  }, []);

  // Escape exits fullscreen â€” same affordance as the editor preview.
  useEffect(() => {
    if (!fullscreen) return;
    function onKey(e: KeyboardEvent) {
      if (e.key === "Escape") applyFullscreen(false);
    }
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [fullscreen, applyFullscreen]);

  async function submitConversationFeedback(text: string): Promise<boolean> {
    if (!conversationId) {
      toast.info("Send a message first, then share feedback on the conversation.");
      return false;
    }
    const response = await fetch(
      `/api/widget/${assistantId}/conversation-feedback`,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          conversationId,
          visitorId: visitorId(),
          text,
        }),
      }
    );
    if (!response.ok) throw new Error("feedback failed");
    return true;
  }

  // â”€â”€ Escalation view ("How would you like to contact â€¦?") â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  if (view === "support") {
    return (
      <WidgetEscalation
        assistantId={assistantId}
        conversationId={conversationId}
        brandColor={ws.buttonColor}
        initialHelpDeskId={supportHelpDeskId}
        onBack={() => {
          setSupportHelpDeskId(undefined);
          setView("chat");
        }}
        onHide={close}
        onConversationCreated={setConversationId}
        onWaiting={(waiting) => {
          // The Visitor stays in this chat and waits for a person (#1083).
          setConversationId(waiting.conversationId);
          liveCursor.current ??= new Date(Date.now() - 120_000).toISOString();
          setLive({
            state: "waiting",
            operatorName: null,
            waitExpiresAt: waiting.expiresAt,
            waitTimedOut: false,
            helpDeskId: waiting.helpDeskId,
          });
          setMessages((prev) => [
            ...prev,
            { role: "notice", text: "You asked to talk to a person. Someone from the team will join here shortly." },
          ]);
          setSupportHelpDeskId(undefined);
          setView("chat");
        }}
      />
    );
  }

  // â”€â”€ Chat view â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€â”€
  return (
    <StudyProvider replies={messages.flatMap(message => message.role === "bot" ? [message.parts] : [])} endpoint={studyMode?.enabled ? `/api/widget/${assistantId}/chat` : undefined} request={() => ({ visitorId: visitorId(), conversationId })} disabled={pending || gated}>
    <div
      className="text-foreground relative flex h-screen flex-col bg-background"
      style={{
        ["--brand" as string]: ws.bubbleColor,
        fontFamily: ws.fontFamily ? `"${ws.fontFamily}", sans-serif` : undefined,
        fontSize: ws.fontSize !== 14 ? ws.fontSize : undefined,
      }}
    >
      {fontHref ? <link rel="stylesheet" href={fontHref} /> : null}
      {gated && (
        <IdentityGate
          provider={gate?.provider ?? null}
          loading={gate === null}
          onLogin={startLogin}
          brandColor={ws.buttonColor}
        />
      )}
      {/* Header â€” shared with the editor preview (chat-header.tsx). */}
      <ChatHeader
        headerColor={ws.headerColor || undefined}
        nickname={nickname}
        avatarUrl={avatarUrl}
        historyOpen={historyOpen}
        onToggleHistory={toggleHistory}
        onNewChat={newChat}
        onClose={() =>
          historyOpen
            ? setHistoryOpen(false)
            : fullscreen
              ? applyFullscreen(false)
              : close()
        }
        fullscreen={fullscreen}
        onToggleFullscreen={() => applyFullscreen(!fullscreen)}
        onSendFeedback={() => setFeedbackOpen(true)}
      />

      {/* History â€” full panel, mirrors the editor preview (replaces the
          chat body while open rather than stacking a list above it). */}
      {historyOpen ? (
        <WidgetHistory
          conversations={history}
          activeId={conversationId}
          onSelect={loadConversation}
          onNewChat={newChat}
          memoryFolder={
            memoriesOn ? { memories, onDelete: deleteMemory } : null
          }
        />
      ) : (
      <>
      {/* Body â€” beui MessageScroller: follows streamed output while the
          visitor stays at the live edge, with a message navigation rail. */}
      <MessageScroller
        className="min-h-0 flex-1"
        busy={pending}
        navigation="rail"
        viewportClassName={`py-5 ${WIDEN_TRANSITION} ${
          fullscreen ? FULLSCREEN_GUTTER : "px-4"
        }`}
        contentClassName="space-y-4"
      >
        {welcomeMessage && (
          <DeferredChatMarkdown text={welcomeMessage} className="text-[0.9375rem]" />
        )}
        {messages.length === 0 && (
          <div className={fullscreen ? "grid grid-cols-2 gap-3 pt-1" : "space-y-2 pt-1"}>
            {quickReplies.map((button) => (
              <CieleButton variant="primary" size="sm" wrap
                key={button.id}
                type="button"
                onClick={() => {
                  if (button.type === "escalation") openSupport();
                  else if (button.type === "external_link" && button.url)
                    window.open(button.url, "_blank", "noopener,noreferrer");
                  else if (button.text)
                    send(button.text, { faq: button.type === "faq" });
                }}
                className="press flex w-full items-center justify-center gap-1.5 rounded-lg border px-4 py-2.5 text-center text-[0.9375rem] font-medium transition-colors hover:bg-muted"

              >
                {button.label}
                {button.type === "external_link" && (
                  <ExternalLink className="size-3.5 shrink-0" />
                )}
                {button.type === "escalation" && (
                  <Headphones className="size-3.5 shrink-0" />
                )}
              </CieleButton>
            ))}
            {suggestedQuestions.map((q) => (
              <CieleButton variant="secondary" size="sm" wrap
                key={q}
                type="button"
                onClick={() => send(q)}
                className="press text-foreground w-full rounded-lg bg-foreground/10 px-4 py-2.5 text-center text-[0.9375rem] transition-colors hover:bg-foreground/15"
              >
                {q}
              </CieleButton>
            ))}
          </div>
        )}

        {messages.map((msg, i) =>
          msg.role === "notice" ? (
            <p key={i} role="status" className="text-muted-foreground py-1 text-center text-xs">
              {msg.text}
            </p>
          ) : msg.role === "user" ? (
            <Message key={i} from="user" animateIn className="group relative">
              <MessageContent>
                <MessageBubble>
                  <MessageBubbleContent className="max-w-[85%] text-white [&>span[aria-hidden]]:bg-(--brand)">
                    {msg.text}
                  </MessageBubbleContent>
                </MessageBubble>
                {msg.sentAt && (
                  <span className="text-muted-foreground/80 pointer-events-none absolute right-1 -bottom-4 text-2xs whitespace-nowrap opacity-0 transition-opacity duration-150 group-hover:opacity-100">
                    {sentAtLabel(msg.sentAt)}
                  </span>
                )}
              </MessageContent>
            </Message>
          ) : (
            <BotMessageView
              voiceEnabled={voiceEnabled}
              conversationId={conversationId}
              key={i}
              msg={msg}
              active={pending && i === messages.length - 1}
              hideEscalation={hideEscalation}
              brandColor={ws.buttonColor}
              assistantId={assistantId}
              onSend={send}
              onOpenSupport={openSupport}
              onVote={(value) => vote(msg, value)}
            />
          )
        )}
      </MessageScroller>

      {/* Composer */}
      <div
        className={`${WIDEN_TRANSITION} ${
          fullscreen ? "px-[max(1.5rem,calc((100%-56rem)/2))] pb-6" : "px-4 pb-4"
        }`}
      >
        {!hideEscalation && (
          <div className="flex justify-center pb-3">
            <CieleButton variant="secondary" size="sm"
              type="button"
              onClick={() => openSupport(recommendedHelpDeskId)}
              className="press bg-muted hover:bg-muted/80 rounded-xl border px-5 py-2.5 text-sm font-semibold transition-colors"
            >
              {contactLabel}
            </CieleButton>
          </div>
        )}
        {attachmentsEnabled && (
          <AttachmentInput
            inputRef={fileInputRef}
            accept={attachments.accept}
            onPick={(file) => void attachments.attach(file)}
          />
        )}
        <AttachmentChips
          entries={attachments.entries}
          onRemove={attachments.remove}
        />
        <div
          className="relative"
          ref={composerRef}
          {...(attachmentsEnabled ? attachments.dropProps : {})}
        >
          {attachmentsEnabled && attachments.dragging && (
            <AttachmentDropHint label="Drop to attach" />
          )}
        {skillTrigger.open && (
          <TriggerList
            label="Use a skill"
            items={skillTrigger.matches}
            highlighted={skillTrigger.highlighted}
            onHighlight={skillTrigger.setHighlighted}
            onPick={skillTrigger.pick}
            renderItem={(skill) => (
              <TriggerRow
                name={skill.name}
                hint={skill.description || skill.starter}
                icon={<DraftingCompass />}
              />
            )}
          />
        )}
        {deskTrigger.open && (
          <TriggerList
            label="Contact a help desk"
            items={deskTrigger.matches}
            highlighted={deskTrigger.highlighted}
            onHighlight={deskTrigger.setHighlighted}
            onPick={deskTrigger.pick}
            renderItem={(desk) => (
              <TriggerRow
                name={desk.name}
                hint={
                  desk.channels.length === 1
                    ? desk.channels[0].name
                    : `${desk.channels.length} ways to get in touch`
                }
                icon={<Headphones />}
              />
            )}
          />
        )}
        <ComposerPulse loading={pending}>
          <PromptInput
            leadingAction={<StudyMenu settings={studyMode} disabled={pending || composerClosed} onSelect={prefix => { setDraft(prefix + draft.replace(/^@(quiz|dwords|truefalse|flashcards|study)\s*/i, "")); composerTextarea()?.focus(); }} />}
            voiceInput={voiceEnabled ? { endpoint: `/api/widget/${assistantId}/voice/transcribe`, visitorId } : undefined}
            value={draft}
            onValueChange={(value) => {
              setDraft(value);
              if (!deskTriggerSeen && value.includes("@")) setDeskTriggerSeen(true);
              deskTrigger.sync(value);
              skillTrigger.sync(value);
            }}
            models={toPromptModels(models, true)}
            model={model ?? AUTO_CHAT_MODEL}
            onModelChange={setModel}
            onSubmit={(value) => {
              // A file still being read would be dropped from this message
              // without saying so; the chip says "reading…" while it is.
              if (attachments.busy) return;
              // The sent message took its `@` with it, so the dismissal keyed to
              // that index has to go too, or the next message starting with `@`
              // is silently treated as the one already dismissed.
              deskTrigger.reset();
              skillTrigger.reset();
              if (!composerClosed) send(value);
            }}
            onSelect={(event) => {
              deskTrigger.sync(event.currentTarget.value);
              skillTrigger.sync(event.currentTarget.value);
            }}
            onKeyDown={(event) => {
              deskTrigger.handleKeyDown(event);
              skillTrigger.handleKeyDown(event);
            }}
            onBlur={() => {
              deskTrigger.close();
              skillTrigger.close();
            }}
            actions={composerActions}
            onAction={(action) => {
              if (action === "attach") {
                fileInputRef.current?.click();
              } else if (action === "skill") {
                skillTrigger.openFromButton(draft, setDraft);
              } else if (action === "desk") {
                setDeskTriggerSeen(true);
                deskTrigger.openFromButton(draft, setDraft);
              }
            }}
            loading={pending}
            onStop={() => abortRef.current?.abort()}
            disabled={composerClosed}
            minRows={1}
            maxRows={6}
            onFocus={() => {
              setDeskTriggerSeen(true);
            }}
            onPaste={attachmentsEnabled ? attachments.onPaste : undefined}
            placeholder={
              composerClosed
                ? "Replies are off for this message"
                : live?.state === "waiting"
                  ? "Waiting for someone from the team to join…"
                  : live?.state === "held"
                    ? `Reply to ${live.operatorName ?? "the support team"}…`
                    : `Ask ${nickname}…`
            }
            aria-label={`Ask ${nickname}`}
          />
        </ComposerPulse>
        </div>
        {aiDisclaimer && (
          <p className="text-muted-foreground mt-3 text-xs leading-snug">
            {aiDisclaimer}
          </p>
        )}
      </div>
      </>
      )}

      {/* Send feedback (chat-level, from the â‹¯ menu) â€” shared dialog. */}
      <FeedbackDialog
        open={feedbackOpen}
        onOpenChange={setFeedbackOpen}
        nickname={nickname}
        onSubmit={submitConversationFeedback}
      />
    </div>
    </StudyProvider>
  );
}
