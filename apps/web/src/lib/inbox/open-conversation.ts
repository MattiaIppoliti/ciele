import type {
  AnswerVerdict,
  ConversationOperator,
  ConversationSummary,
  FeedbackReactionId,
  ImprovementMessageLink,
  MessageReaction,
  ReviewRequest,
  StoredMessage,
} from "@agent-hub/core";
import { feedbackReactionScore } from "@agent-hub/core";
import { mergeById } from "@/lib/widget-live";

/**
 * The Conversation open in the Inbox: its transcript and what hangs off it.
 *
 * Every read and save here can answer after the Member has opened another
 * Conversation, so each one names the Conversation it was for and an answer
 * for one no longer open is dropped here, not by each caller. Framework-free;
 * a component reads it with `useSyncExternalStore`.
 */
export interface OpenConversation {
  id: string | null;
  /** Null until read. */
  messages: StoredMessage[] | null;
  failed: boolean;
  reactions: MessageReaction[];
  links: ImprovementMessageLink[];
  verdicts: AnswerVerdict[];
  reviews: ReviewRequest[];
  summary: ConversationSummary | null;
  /** Who answers it, as the operator panel last read it. */
  operator: ConversationOperator | null;
}

/** What one read of a Conversation answers. */
export interface ConversationRead {
  messages: StoredMessage[];
  reactions: MessageReaction[];
  improvementLinks: ImprovementMessageLink[];
  answerVerdicts: AnswerVerdict[];
  reviews: ReviewRequest[];
  summary: ConversationSummary | null;
}

export interface OpenConversationPorts<Read extends ConversationRead> {
  read(id: string): Promise<Read>;
  readLinks(id: string): Promise<ImprovementMessageLink[]>;
  readReviews(id: string): Promise<ReviewRequest[]>;
  saveFeedback(messageId: string, feedback: -1 | 0 | 1, reaction: FeedbackReactionId | null): Promise<unknown>;
}

const empty = (id: string | null): OpenConversation => ({
  id,
  messages: null,
  failed: false,
  reactions: [],
  links: [],
  verdicts: [],
  reviews: [],
  summary: null,
  operator: null,
});

export type OpenConversationStore<Read extends ConversationRead> = ReturnType<typeof createOpenConversation<Read>>;

export function createOpenConversation<Read extends ConversationRead>(
  initialId: string | null,
  ports: OpenConversationPorts<Read>
) {
  let state = empty(initialId);
  // Opening the same Conversation twice is two reads, and only the last counts.
  let generation = 0;
  const listeners = new Set<() => void>();

  const set = (next: OpenConversation) => {
    state = next;
    for (const listener of listeners) listener();
  };
  const patch = (changes: Partial<OpenConversation>) => set({ ...state, ...changes });
  const patchMessage = (messageId: string, changes: Partial<StoredMessage>) =>
    patch({ messages: state.messages?.map((m) => (m.id === messageId ? { ...m, ...changes } : m)) ?? null });

  return {
    getState: () => state,
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },

    /** Shows a Conversation. Answers what was read, or null when it failed or another was opened meanwhile. */
    async open(id: string): Promise<Read | null> {
      const mine = ++generation;
      set(empty(id));
      try {
        const read = await ports.read(id);
        if (mine !== generation) return null;
        patch({
          messages: read.messages,
          reactions: read.reactions,
          links: read.improvementLinks,
          verdicts: read.answerVerdicts,
          reviews: read.reviews,
          summary: read.summary,
        });
        return read;
      } catch {
        if (mine === generation) patch({ failed: true });
        return null;
      }
    },

    close() {
      generation++;
      set(empty(null));
    },

    /**
     * Reads the Improvement links and reviews again, applied together: a half
     * refreshed pane is worse than a stale one. False when it could not, and
     * what was on screen stays.
     */
    async refreshLinks(): Promise<boolean> {
      const { id } = state;
      const mine = generation;
      if (!id) return true;
      try {
        const [links, reviews] = await Promise.all([ports.readLinks(id), ports.readReviews(id)]);
        if (mine === generation) patch({ links, reviews });
        return true;
      } catch {
        return mine !== generation;
      }
    },

    /** Messages that arrived for a Conversation after it was read. */
    receive(id: string, messages: StoredMessage[]) {
      if (id === state.id && state.messages) patch({ messages: mergeById(state.messages, messages) });
    },

    setOperator(id: string, operator: ConversationOperator | null) {
      if (id === state.id) patch({ operator });
    },

    /** Shown at once and put back when it could not be saved, which answers false. */
    async setFeedback(messageId: string, reaction: FeedbackReactionId | null): Promise<boolean> {
      const before = state.messages?.find((m) => m.id === messageId);
      const feedback = feedbackReactionScore(reaction);
      patchMessage(messageId, { feedback, feedbackReaction: reaction });
      try {
        await ports.saveFeedback(messageId, feedback, reaction);
        return true;
      } catch {
        if (before) patchMessage(messageId, { feedback: before.feedback, feedbackReaction: before.feedbackReaction });
        return false;
      }
    },
  };
}
