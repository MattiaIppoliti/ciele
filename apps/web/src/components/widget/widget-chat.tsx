"use client";

import { Button as CieleButton, Dialog, DialogContent, DialogHeader, DialogTitle, DialogBody } from "@agent-hub/ui";
import dynamic from "next/dynamic";
import { lazy, Suspense, useCallback, useEffect, useEffectEvent, useRef, useState, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import type { QuickReplyButton, WidgetStyle, StudyModeSettings } from "@agent-hub/core";
import { googleFontHref, resolveWidgetStyle } from "@/lib/widget-style";
import { reviewStatusSentence } from "@/lib/review-status";
import type { ChatReplyPart } from "@agent-hub/agent/client";
import { consumeTurnStream, type TurnView } from "@agent-hub/agent/client";
import { feedbackReactionScore, openedConversationId, type FeedbackReactionId } from "@agent-hub/core";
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
import { canRecordVoice } from "@/components/chat/voice-input-button";
import { chatMessagesFromStored } from "@/components/chat/stored-messages";
import { patchLastBot, runTurn } from "@/components/chat/turn-session";
import { MAX_WIDGET_MESSAGE_CHARS } from "@/lib/widget-limits";
import { randomId } from "@/lib/random-id";
import {
  ESCAPE_OVERLAY_SELECTOR,
  cutOffAnswer,
  escapeAction,
  messageTooLongText,
  noticeLiveRole,
  readWidgetConversation,
  tooLongNotice,
  unansweredTurn,
  viewOpenerSelector,
  waitingNotice,
  withoutTooLongNotice,
  type LoadedWidgetConversation,
  type RetryableMessage,
  type WidgetNotice,
  type WidgetView,
} from "./widget-turn";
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
  composerClosed as isComposerClosed,
  latestHelpDeskId,
  visibleReplyParts,
} from "@/components/chat/visible-reply-parts";
import {
  READY_MESSAGE,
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
import {
  SATISFACTION_IDLE_MS,
  markAsked,
  readAsked,
  shouldAskForRating,
  type SatisfactionReason,
} from "./satisfaction";
import { visitorId } from "./visitor-id";
import type { EscalationDrafts } from "./widget-escalation-draft";
import {
  RESUME_TIMEOUT_MS,
  forgetConversation,
  rememberConversation,
  rememberedConversation,
  resumeDecision,
  widgetStore,
} from "./widget-resume";
import { createConversationLane, placeNotification } from "./widget-lane";
import {
  mergeById,
  nextLivePollDelay,
  openWaits,
  WAIT_TURN_PREFIX,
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
  // Plain text never mounts the lazy component: React.lazy starts fetching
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
 * parts render as beui StreamingResponse prose, and the last one carries the
 * completion actions (copy, the reaction wired to message feedback) and the
 * sources disclosure built from the turn's Concept→Source citations.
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
  onRetry,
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
  /** Sends the unanswered message again. Set only where that is possible. */
  onRetry?: () => void;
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
            {/* The block caret, written as an escape so no editor can re-encode
                it. Decoration: the text beside it is what a screen reader
                reads, and it holds still under reduced motion. */}
            <span aria-hidden="true" className="animate-pulse motion-reduce:animate-none">
              {"\u258D"}
            </span>
          </StreamingResponse>
        )}
        {lastTextIndex === -1 && msg.id && parts.length > 0 && (
          <EmojiFeedback
            value={msg.feedbackReaction ?? null}
            onChange={onVote}
          />
        )}
        {msg.retry && onRetry && (
          <CieleButton
            variant="secondary"
            size="sm"
            type="button"
            onClick={onRetry}
            className="press-control rounded-xl border px-4 py-2 text-sm font-semibold"
          >
            Try again
          </CieleButton>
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

const SatisfactionCard = dynamic(
  () => import("./satisfaction-card").then((module) => module.SatisfactionCard)
);

interface BotMsg extends TurnView {
  role: "bot";
  id: string | null;
  feedback: -1 | 0 | 1;
  feedbackReaction?: FeedbackReactionId | null;
  /** Set when a person from the support team wrote this (#1082). */
  author?: { name: string; title?: string; avatarSeed: string };
  /**
   * The message this bubble failed to answer, and the id of the turn that
   * carried it. Sending it again under the same id is what keeps the server
   * from saving the Visitor's words twice.
   */
  retry?: RetryableMessage;
}

/** A line about the Conversation itself: "Dana joined the conversation". */
type NoticeMsg = WidgetNotice;

type Msg = { role: "user"; id?: string; text: string; sentAt: string | null } | BotMsg | NoticeMsg;

/**
 * One running turn. `detached` is set when the Visitor moves to another
 * Conversation while it streams: the request is aborted, and whatever is
 * still in flight must not write into the transcript now on screen.
 */
interface RunningTurn {
  controller: AbortController;
  detached: boolean;
}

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

/** What a trigger's stream delivered, or null for one that said nothing. */
function deliveredNotification(
  bubble: BotMsg | null,
  done: { conversationId: string; messageId: string | null } | null
): { conversationId: string; bubble: BotMsg } | null {
  if (!bubble || !done) return null;
  return { conversationId: done.conversationId, bubble: { ...bubble, id: done.messageId } };
}

/** Whether this page can record never changes while it is open. */
const neverChanges = () => () => {};

/**
 * A stored transcript as this Widget shows it. One that ends on the Visitor's
 * own question says that its answer was cut off, and offers to ask again. One
 * in which they wait for a person says so: that line is the Widget's own, and
 * no stored message carries it.
 */
function reopenedMessages(loaded: LoadedWidgetConversation): Msg[] {
  const rows: Msg[] = chatMessagesFromStored(loaded.messages);
  if (loaded.live?.state === "waiting") return [...rows, waitingNotice()];
  const missing = cutOffAnswer(loaded);
  if (!missing) return rows;
  return [
    ...rows,
    {
      ...emptyBot(),
      phase: "done",
      parts: [{ type: "text", action: "fallback", text: missing.text }],
      retry: missing.retry ?? undefined,
    },
  ];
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
  satisfactionSurvey = false,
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
  /** Whether the Visitor is asked for a rating when the chat ends. */
  satisfactionSurvey?: boolean;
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
  // The Conversation on screen. What a request names is `lane.current()`,
  // read when it is sent (widget-lane.ts); this is the same id for rendering.
  const [conversationId, setConversationId] = useState<string | null>(null);
  const [lane] = useState(createConversationLane);
  // Who answers this Conversation (#1082, #1083): null until the server says.
  const [live, setLive] = useState<WidgetLiveState | null>(null);
  const lastVisitorMessageAt = useRef<number | null>(null);
  const liveCursor = useRef<string | null>(null);
  const [history, setHistory] = useState<WidgetConversationSummary[]>([]);
  const [historyOpen, setHistoryOpen] = useState(false);
  // The ?c= Context Hint is resolved client-side so the page shell can stay
  // static: one cached page per assistant, not per hint. Embeds can still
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
  // A page inside an http website has no microphone to offer, so its Widget
  // shows no button for one.
  const canRecord = useSyncExternalStore(neverChanges, canRecordVoice, () => false);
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
  // Held here, so the text outlives the support view and its forms.
  const [escalationDrafts] = useState<EscalationDrafts>(() => new Map());
  // Mirror of the preview panel's fullscreen: the layout centers in here,
  // and the embedding host (widget.js floater / docs drawer) is asked to
  // expand the iframe via postMessage, since the iframe can't resize itself.
  const [fullscreen, setFullscreen] = useState(false);
  const [feedbackOpen, setFeedbackOpen] = useState(false);
  // The rating card, and the Conversation it asks about.
  const [rating, setRating] = useState<{
    conversationId: string;
    reason: SatisfactionReason;
  } | null>(null);
  const turnRef = useRef<RunningTurn | null>(null);
  // Counts Conversation switches, so a slow load that a later pick or a New
  // chat overtook is dropped instead of replacing what the Visitor chose.
  const loadSeq = useRef(0);
  // Set by Try again, read by the effect that moves focus to the composer.
  const refocusComposer = useRef(false);
  // Why the last message was not sent at all (it was too long). Read out by
  // the transcript's status region, as the unanswered bubble's sentence is,
  // and by that region only: the line in the transcript is not a second one.
  const [refusal, setRefusal] = useState("");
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
    // Popup blocked → fall back to a top-level redirect (breaks out of the
    // iframe); the callback returns to `returnTo` with the gate cookie set.
    if (!popup || popup.closed) {
      (window.top ?? window).location.href = url;
    }
  }

  const gated = requireSignIn && (gate === null || !gate.authenticated);

  function updateLastBot(update: (bot: BotMsg) => BotMsg) {
    setMessages((prev) => patchLastBot(prev, update));
  }

  /**
   * Stops the running turn because the Visitor left its Conversation. The
   * composer is free at once, and nothing the turn still emits is applied.
   */
  function detachTurn() {
    const turn = turnRef.current;
    if (!turn) return;
    turn.detached = true;
    turnRef.current = null;
    turn.controller.abort();
    setPending(false);
  }

  /** The message did not go: its words return to the composer, with why. */
  function refuseTooLong(message: string, text: string) {
    setDraft(message);
    setRefusal(text);
    setMessages((prev) => [...withoutTooLongNotice(prev), tooLongNotice(text)]);
  }

  /**
   * The Visitor is in this Conversation: they wrote in it, picked it, or
   * asked for a person in it. Remembered, so the next page of the host site
   * opens on it (widget-resume.ts). A Conversation that only a proactive
   * trigger opened is not remembered until the Visitor answers it.
   */
  function enterConversation(id: string) {
    lane.enter(id);
    setConversationId(id);
    rememberConversation(widgetStore(), assistantId, id);
  }

  function send(text: string, options?: { faq?: boolean }) {
    const message = text.trim();
    if (!message || pending) return;
    // The route refuses a longer message; saying so here costs no request.
    // The composer stops typing at the limit, so this is dictation or a paste
    // into an older page.
    if (message.length > MAX_WIDGET_MESSAGE_CHARS) {
      refuseTooLong(message, messageTooLongText());
      return;
    }
    setDraft("");
    // Still talking: an untouched card goes, and can come back at the next end.
    setRating(null);
    const sentAt = new Date().toISOString();
    setMessages((prev) => [
      // Only the newest unanswered message can be sent again: an older one
      // would land after everything said since.
      ...withoutTooLongNotice(prev).map((row) =>
        row.role === "bot" && row.retry ? { ...row, retry: undefined } : row
      ),
      { role: "user", text: message, sentAt },
      emptyBot(),
    ]);
    void deliver({
      message,
      turnId: randomId(),
      faq: options?.faq === true,
    });
  }

  /** Sends the newest unanswered message again, as the same turn. */
  function retry() {
    const last = messages.at(-1);
    if (pending || last?.role !== "bot" || !last.retry) return;
    const again = last.retry;
    setMessages((prev) => {
      const failed = prev.at(-1);
      return failed?.role === "bot" && failed.retry
        ? [...prev.slice(0, -1), emptyBot()]
        : prev;
    });
    // The button leaves with the bubble; focus would fall to the page.
    refocusComposer.current = true;
    void deliver(again);
  }

  async function deliver(sending: RetryableMessage) {
    const { message } = sending;
    setPending(true);
    setRefusal("");
    // The two moments a Visitor hears (#817): the message going, and the
    // answer coming back on `done` below. Both mechanical, from the shared
    // vocabulary, so the widget and the console agree about this exchange.
    playFeedback("send");
    lastVisitorMessageAt.current = Date.now();
    // Two minutes back, so a Visitor clock ahead of the server's never skips
    // an operator's message; what was already shown is de-duplicated by id.
    liveCursor.current ??= new Date(Date.now() - 120_000).toISOString();

    const turn: RunningTurn = { controller: new AbortController(), detached: false };
    turnRef.current = turn;
    // An `error` event with no capacity code: the turn broke after it started.
    let erroredInStream = false;
    let answered = false;

    try {
      // Waits until it is known which Conversation this is in, and keeps
      // triggers out until the answer is whole.
      const outcome = await lane.request((conversationId) => runTurn<BotMsg>({
        signal: turn.controller.signal,
        turnId: sending.turnId,
        request: (signal, turnId) => {
          // Remembered before it goes, by the id the server will give it: a
          // Visitor who leaves the page at once never hears that id. Not after
          // New chat stopped this turn, which forgot the Conversation.
          if (!turn.detached) {
            rememberConversation(
              widgetStore(),
              assistantId,
              conversationId ?? openedConversationId(assistantId, turnId)
            );
          }
          return fetch(`/api/widget/${assistantId}/chat`, {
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
              ...(sending.faq ? { faq: true } : {}),
            }),
            signal,
          });
        },
        update: (apply) => {
          if (!turn.detached) updateLastBot(apply);
        },
        // The Conversation is known before the answer is: a turn that then
        // fails still leaves the next message, or a retry, in the same one.
        onStart: ({ conversationId }) => {
          if (!turn.detached) enterConversation(conversationId);
        },
        onEvent: (event) => {
          if (turn.detached) return;
          // An error after `done` (work that follows the saved answer) is
          // not an unanswered message: the answer is whole and stays as it is.
          if (event.type === "done") answered = true;
          if (event.type === "error" && !event.code && !answered) erroredInStream = true;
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
          if (turn.detached) return;
          enterConversation(conversationId);
          playFeedback("reply");
        },
      }), turn.controller.signal);
      // The Visitor moved to another Conversation: this turn has nothing left
      // to say on the one now on screen.
      if (turn.detached) return;
      // An abort is the Visitor's own. A failure has no toast here, so the
      // bubble says it: left alone, it renders as nothing at all.
      const unanswered = unansweredTurn(outcome, erroredInStream);
      if (unanswered?.kind === "too_long") {
        // Nothing was sent, so the message and its empty bubble leave the
        // transcript and the words go back to be shortened.
        setMessages((prev) => {
          const bot = prev.at(-1);
          const user = prev.at(-2);
          return bot?.role === "bot" && user?.role === "user" && user.text === message
            ? prev.slice(0, -2)
            : prev;
        });
        refuseTooLong(message, unanswered.text);
      } else if (unanswered) {
        const text = unanswered.text;
        // The last row is not a bubble when a person took over mid-turn, and
        // then an older answer must not be the one that apologises.
        setMessages((prev) =>
          prev.at(-1)?.role === "bot"
            ? patchLastBot(prev, (bot) => ({
                ...bot,
                phase: "done",
                parts: text
                  ? [...bot.parts, { type: "text", action: "fallback", text }]
                  : bot.parts,
                retry: sending,
              }))
            : prev
        );
      }
    } finally {
      if (turnRef.current === turn) {
        turnRef.current = null;
        setPending(false);
      }
    }
  }

  /**
   * Reports a proactive trigger and renders whatever it delivers (#541).
   *
   * A trigger with nothing configured for it streams zero bytes, and a silent
   * turn leaves the conversation untouched rather than showing an empty message.
   * Each trigger is reported once per mount; the delivery rule itself is
   * enforced server-side. When it is sent, and whether its Conversation becomes
   * this one, is the lane's to decide (widget-lane.ts).
   */
  const firedTriggers = useRef<Set<string>>(new Set());
  const fireTrigger = useCallback(
    (report: TriggerReport) => {
      const key = triggerReportKey(report);
      if (firedTriggers.current.has(key)) return;
      firedTriggers.current.add(key);
      void lane.trigger(
        async (conversationId) => {
          // The Visitor's next message waits for this answer, so it may not
          // take for ever either.
          const controller = new AbortController();
          const timeout = setTimeout(() => controller.abort(), RESUME_TIMEOUT_MS);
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
              signal: controller.signal,
            });
            if (!response.ok || !response.body) return null;
            let bubble: BotMsg | null = null;
            let done: { conversationId: string; messageId: string | null } | null = null;
            await consumeTurnStream<BotMsg>(response.body, {
              update: (apply) => {
                bubble = apply(bubble ?? { ...emptyBot(), phase: "done" });
              },
              onDone: (event) => {
                done = event;
              },
            });
            return deliveredNotification(bubble, done);
          } finally {
            clearTimeout(timeout);
          }
        },
        ({ bubble }) => {
          setConversationId(lane.current());
          // `turnRef` is set while a message the Visitor wrote is on its way.
          const sending = turnRef.current !== null;
          setMessages((prev) => placeNotification<Msg>(prev, bubble, sending));
          // The host owns the launcher, so only it can badge itself, and
          // only it knows whether the chat is currently on screen.
          window.parent?.postMessage(UNREAD_MESSAGE, "*");
        }
      );
    },
    [assistantId, anchored, lane]
  );

  // Proactive triggers. The floater script reports what only it can see: that
  // the host page loaded, its URL, and that the chat was opened (the frame is
  // warmed long before it is shown). Every other embed renders the chat visible
  // immediately, so for those mounting is opening.
  //
  // A report waits in the lane until this load has decided whether to reopen
  // the Conversation from the page before. Sent earlier, it would carry no
  // Conversation and its notification would open a second one. The lane also
  // holds it while the Visitor has to sign in, so the listener, and the word
  // to the launcher that it is there, do not wait for that.
  useEffect(() => {
    if (chatOpenFiresOnMount(new URLSearchParams(searchParams.toString()))) {
      fireTrigger({ trigger: "chat_open" });
    }
    function onMessage(event: MessageEvent) {
      const next = readTriggerMessage(event.data);
      if (next) fireTrigger(next);
    }
    window.addEventListener("message", onMessage);
    window.parent?.postMessage(READY_MESSAGE, "*");
    return () => window.removeEventListener("message", onMessage);
  }, [searchParams, fireTrigger]);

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
    const seq = ++loadSeq.current;
    const loaded = await readWidgetConversation(() =>
      fetch(
        `/api/widget/${assistantId}/conversations?visitorId=${visitorId()}&messages=${id}`,
        { cache: "no-store" }
      )
    );
    // A later pick, or a New chat, overtook this one.
    if (seq !== loadSeq.current) return;
    if (!loaded) {
      // Nothing changes: the chat the Visitor is in, and any answer still
      // streaming into it, stay as they are. Info, not error: inside the
      // Widget only a sent message and its answer make a sound.
      toast.info("Could not open that conversation");
      return;
    }
    // Stopped only now that the other transcript is in hand. Left running,
    // the answer would stream into the transcript that replaces it and its
    // `done` would point the next message back at the Conversation just left.
    detachTurn();
    attachments.clear();
    setRating(null);
    enterConversation(id);
    setHistoryOpen(false);
    const stored = loaded.messages;
    setMessages(reopenedMessages(loaded));
    seenLiveIds.current = new Set(stored.map((message) => message.id));
    liveCursor.current = stored.at(-1)?.createdAt ?? new Date().toISOString();
    lastVisitorMessageAt.current = null;
    setLive(loaded.live);
  }

  // The live poll (#1082, #1083): only while a person answers this
  // Conversation or is awaited, plus a slow check for a few minutes after the
  // Visitor last wrote so a takeover reaches them. Otherwise no requests.
  const seenLiveIds = useRef<Set<string>>(new Set());
  const liveState = live?.state ?? null;

  // Reopens the Conversation this browser was last in with the Assistant
  // (widget-resume.ts), so the chat does not empty when the Visitor moves to
  // another page of the host site. Once per load; after sign-in where the
  // Assistant asks for one, because the transcript belongs to the signed-in
  // Visitor; and never when the Visitor has picked a Conversation or started a
  // new chat in the meantime. A message they already wrote is a message in the
  // Conversation that comes back: it waits for this answer, and goes there.
  // A browser that remembers nothing asks the server nothing.
  useEffect(() => {
    if (gated || lane.settled()) return;
    const stillHere = lane.here();
    let cancelled = false;
    const controller = new AbortController();
    void (async () => {
      const store = widgetStore();
      const remembered = rememberedConversation(store, assistantId);
      // Not this Visitor's any more, or deleted: asking again cannot work.
      let gone = false;
      // Triggers wait for this answer, so it may not take for ever.
      const timeout = setTimeout(() => controller.abort(), RESUME_TIMEOUT_MS);
      const loaded = remembered
        ? await readWidgetConversation(async () => {
            const response = await fetch(
              `/api/widget/${assistantId}/conversations?visitorId=${visitorId()}&messages=${encodeURIComponent(remembered)}`,
              { cache: "no-store", signal: controller.signal }
            );
            gone = response.status === 404;
            return response;
          })
        : null;
      clearTimeout(timeout);
      if (cancelled) return;
      const now = loaded?.serverNow ?? Date.now();
      const decision = loaded
        ? resumeDecision({ messages: loaded.messages, live: loaded.live, now })
        : null;
      if (remembered && loaded && decision?.resume) {
        if (stillHere()) {
          const stored = loaded.messages;
          setConversationId(remembered);
          // Before what the Visitor wrote while this was loading.
          const reopened = reopenedMessages(loaded);
          setMessages((prev) => [...reopened, ...prev]);
          seenLiveIds.current = new Set(stored.map((message) => message.id));
          // Two minutes back when nothing is stored yet (a wait for a person
          // that began without a message), as a first turn does.
          liveCursor.current =
            stored.at(-1)?.createdAt ?? new Date(now - 120_000).toISOString();
          // The Widget goes on listening for a Member who takes over, for
          // what is left of the time it would have listened on the page before.
          lastVisitorMessageAt.current ??=
            decision.visitorIdleMs === null ? null : Date.now() - decision.visitorIdleMs;
          setLive(loaded.live);
          lane.enter(remembered);
        }
      } else if (remembered && (gone || decision)) {
        forgetConversation(store, assistantId, remembered);
      }
      lane.settle();
    })();
    return () => {
      cancelled = true;
      controller.abort();
    };
  }, [gated, assistantId, lane]);

  const waits = openWaits(messages).join();
  useEffect(() => {
    if (!conversationId) return;
    const nextDelay = (state: WidgetLiveState["state"] | null) =>
      nextLivePollDelay({
        state,
        lastVisitorMessageAt: lastVisitorMessageAt.current,
        now: Date.now(),
        waits: waits ? waits.split(",") : [],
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
        // Only what a person or the system wrote arrives this way, and what a
        // Flow said after a Wait: the Visitor's own words and the AI's other
        // answers are already on screen.
        const fresh = data.messages.filter(
          (message) =>
            (message.role === "operator" || message.role === "system" || message.requestId?.startsWith(WAIT_TURN_PREFIX)) &&
            !seenLiveIds.current.has(message.id)
        );
        for (const message of fresh) seenLiveIds.current.add(message.id);
        const latest = data.messages.at(-1)?.createdAt;
        if (latest) liveCursor.current = latest;
        if (fresh.length > 0) {
          setMessages((prev) => mergeById(prev as Array<Msg & { id: string }>, chatMessagesFromStored(fresh) as Array<Msg & { id: string }>));
          if (fresh.some((message) => message.role !== "system")) playFeedback("reply");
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
        // Read here and not between renders: opening another Conversation also
        // moves the state from "held" to "ai", and nobody left that one.
        if (
          liveState === "held" &&
          data.live.state === "ai" &&
          satisfactionSurvey &&
          !readAsked().includes(conversationId)
        ) {
          setRating({ conversationId, reason: "operator" });
        }
        setLive(data.live);
        return nextDelay(data.live.state);
      } catch {
        return nextDelay(liveState);
      }
    }, firstDelay);
  }, [assistantId, conversationId, liveState, pending, satisfactionSurvey, waits]);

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

  /** Shows the rating card if this is a moment to ask. Says whether it did. */
  function askForRating(reason: SatisfactionReason): boolean {
    if (!conversationId) return false;
    const ask = shouldAskForRating({
      reason,
      enabled: satisfactionSurvey,
      gated,
      conversationId,
      pending,
      chatShown: view === "chat" && !historyOpen,
      withPerson: liveState === "held" || liveState === "waiting",
      wroteThisSession: lastVisitorMessageAt.current !== null,
      hasReply: messages.some((message) => message.role === "bot" && Boolean(message.id)),
      draft,
      asked: readAsked().includes(conversationId),
    });
    if (ask) setRating({ conversationId, reason });
    return ask;
  }

  /** The Visitor closes the chat: asked once, then the next press closes. */
  function requestClose() {
    if (rating) markAsked(rating.conversationId);
    else if (askForRating("close")) return;
    setRating(null);
    close();
  }

  async function saveRating(id: string, score: number, comment?: string): Promise<boolean> {
    const response = await fetch(`/api/widget/${assistantId}/satisfaction`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        conversationId: id,
        visitorId: visitorId(),
        score,
        ...(comment ? { comment } : {}),
      }),
    });
    if (response.ok) markAsked(id);
    return response.ok;
  }

  const onIdle = useEffectEvent(() => {
    askForRating("idle");
  });
  // The launcher hides the frame without telling the chat, so going quiet is
  // also how a Visitor who closed it that way finds the card on return.
  useEffect(() => {
    if (!satisfactionSurvey || !conversationId || pending || rating) return;
    const timer = setTimeout(onIdle, SATISFACTION_IDLE_MS);
    return () => clearTimeout(timer);
  }, [satisfactionSurvey, conversationId, pending, rating, messages, draft, liveState, view, historyOpen]);

  const botReplies = messages.flatMap((message) =>
    message.role === "bot" ? [message.parts] : []
  );
  const recommendedHelpDeskId = latestHelpDeskId(botReplies);
  // A one-way notification closes the composer rather than letting the visitor
  // type into a dead end, unless they are already in this Conversation.
  const composerClosed = isComposerClosed({
    visitorWrote: messages.some((message) => message.role === "user"),
    replies: botReplies,
    live,
  });

  function newChat() {
    // A Conversation still loading must not land on top of the new chat.
    loadSeq.current += 1;
    // Nor may the next page of the host site reopen the one just left.
    lane.leave();
    forgetConversation(widgetStore(), assistantId);
    attachments.clear();
    detachTurn();
    // From the history view too: left open, it shows no composer to type in.
    setHistoryOpen(false);
    setRating(null);
    setRefusal("");
    setMessages([]);
    setConversationId(null);
    setLive(null);
    liveCursor.current = null;
    lastVisitorMessageAt.current = null;
    seenLiveIds.current = new Set();
  }

  // The sentence in the newest bubble when it could not answer.
  const lastRow = messages.at(-1);
  const unansweredText =
    lastRow?.role === "bot" && lastRow.retry
      ? (lastRow.parts
          .filter((part) => part.type === "text" && part.action === "fallback")
          .at(-1) as { text?: string } | undefined)?.text ?? ""
      : "";

  const applyFullscreen = useCallback((next: boolean) => {
    setFullscreen(next);
    // Hosts that know how (widget.js, the docs drawer) expand/restore the
    // iframe; a plain inline iframe simply centers its content.
    window.parent?.postMessage(
      next ? "ciele:fullscreen" : "ciele:restore",
      "*"
    );
  }, []);

  // Escape (`escapeAction`): whatever is open closes first, then the chat.
  // The launcher on the host page hears `ciele:close`, hides the frame and
  // takes focus back. In the support view the key is its Back button: the
  // view hands its own Back over through `supportBack`, and until its code
  // has loaded there is one step to take, out of it.
  const supportBack = useRef<(() => void) | null>(null);
  const supportOpen = view === "support";
  const onEscapeClose = useEffectEvent(requestClose);
  useEffect(() => {
    function onKey(event: KeyboardEvent) {
      const action = escapeAction({
        key: event.key,
        composing: event.isComposing,
        overlayOpen: document.querySelector(ESCAPE_OVERLAY_SELECTOR) !== null,
        supportOpen,
        historyOpen,
        fullscreen,
      });
      if (action === "none") return;
      event.preventDefault();
      if (action === "support-back") {
        if (supportBack.current) supportBack.current();
        else {
          setSupportHelpDeskId(undefined);
          setView("chat");
        }
      } else if (action === "close-history") setHistoryOpen(false);
      else if (action === "exit-fullscreen") applyFullscreen(false);
      else onEscapeClose();
    }
    // Capture, so "is something open" is read before that something closes.
    window.addEventListener("keydown", onKey, true);
    return () => window.removeEventListener("keydown", onKey, true);
  }, [supportOpen, historyOpen, fullscreen, applyFullscreen]);

  // Leaving the support or the history view unmounts the control that had
  // focus, and focus falls to the page: a keyboard or screen reader user
  // would start again from the top of the frame. It returns to the control
  // that opened the view, which is still here. Each view takes focus itself
  // when it opens (its title), so the way in and the way out are a pair.
  const rootRef = useRef<HTMLDivElement>(null);
  const shown: WidgetView = view === "support" ? "support" : historyOpen ? "history" : "chat";
  const lastShown = useRef(shown);
  useEffect(() => {
    const left = lastShown.current;
    lastShown.current = shown;
    if (shown !== "chat" || left === "chat") return;
    const active = document.activeElement;
    if (active && active !== document.body) return;
    (
      rootRef.current?.querySelector<HTMLElement>(viewOpenerSelector(left)) ??
      rootRef.current?.querySelector("textarea")
    )?.focus();
  }, [shown]);

  // Try again leaves with its bubble, and focus with it: it goes to the
  // composer once the bubble is gone.
  useEffect(() => {
    if (!pending || !refocusComposer.current) return;
    refocusComposer.current = false;
    rootRef.current?.querySelector("textarea")?.focus();
  }, [pending]);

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

  // Escalation view ("How would you like to contact …?")
  if (view === "support") {
    return (
      <WidgetEscalation
        assistantId={assistantId}
        conversationId={conversationId}
        brandColor={ws.buttonColor}
        initialHelpDeskId={supportHelpDeskId}
        drafts={escalationDrafts}
        backRef={supportBack}
        onBack={() => {
          setSupportHelpDeskId(undefined);
          setView("chat");
        }}
        onHide={close}
        inConversation={(run) => lane.request(run)}
        onConversationCreated={enterConversation}
        onWaiting={(waiting) => {
          // The Visitor stays in this chat and waits for a person (#1083).
          enterConversation(waiting.conversationId);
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
            waitingNotice(),
          ]);
          setSupportHelpDeskId(undefined);
          setView("chat");
        }}
      />
    );
  }

  // Chat view
  return (
    <StudyProvider replies={messages.flatMap(message => message.role === "bot" ? [message.parts] : [])} endpoint={studyMode?.enabled ? `/api/widget/${assistantId}/chat` : undefined} request={() => ({ visitorId: visitorId(), conversationId })} disabled={pending || gated}>
    <div
      ref={rootRef}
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
      {/* Header, shared with the editor preview (chat-header.tsx). */}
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
              : requestClose()
        }
        fullscreen={fullscreen}
        onToggleFullscreen={() => applyFullscreen(!fullscreen)}
        onSendFeedback={() => setFeedbackOpen(true)}
      />

      {/* History: full panel, mirrors the editor preview (replaces the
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
      {/* Body, the beui MessageScroller: follows streamed output while the
          visitor stays at the live edge, with a message navigation rail. */}
      <MessageScroller
        className="min-h-0 flex-1"
        busy={pending}
        // Said to a screen reader when a message got no answer or was not
        // sent. The scroller keeps this region mounted, outside the log that
        // is muted while a turn runs.
        status={refusal || unansweredText}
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
            <p key={i} role={noticeLiveRole(msg)} className="text-muted-foreground py-1 text-center text-xs">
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
              onRetry={
                i === messages.length - 1 && !pending && !gated && !composerClosed
                  ? retry
                  : undefined
              }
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
        {rating && (
          <SatisfactionCard
            key={rating.conversationId}
            takeFocus={rating.reason === "close"}
            onSave={(score, comment) => saveRating(rating.conversationId, score, comment)}
            onDone={() => {
              markAsked(rating.conversationId);
              setRating(null);
              if (rating.reason === "close") close();
            }}
          />
        )}
        {!hideEscalation && (
          <div className="flex justify-center pb-3">
            <CieleButton variant="secondary" size="sm"
              type="button"
              data-contact-support=""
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
            voiceInput={voiceEnabled && canRecord ? { endpoint: `/api/widget/${assistantId}/voice/transcribe`, visitorId } : undefined}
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
            onStop={() => turnRef.current?.controller.abort()}
            disabled={composerClosed}
            maxLength={MAX_WIDGET_MESSAGE_CHARS}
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

      {/* Send feedback (chat-level, from the ⋯ menu), the shared dialog. */}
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
