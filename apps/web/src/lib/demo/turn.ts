import type { ChannelEvent, RuntimeEvent } from "@agent-hub/agent/client";
import type { ChannelMessage } from "@agent-hub/core";

import type { DemoAnswer } from "./scripts";

/**
 * A scripted answer played as the stream a real turn writes: the steps one at a
 * time, then the text word by word, then its sources and follow-ups. The chat
 * screens cannot tell the two apart, so every part of them is the real one.
 */
type DemoEvent = RuntimeEvent | ChannelEvent;

const TEAMMATE_NAMES = { "tm-nora": "Nora", "tm-leo": "Leo", "tm-iris": "Iris" } as const;

/** What is written, and how long to wait before writing it. */
interface Beat {
  after: number;
  event: DemoEvent;
}

function* answerBeats(answer: DemoAnswer, conversationId: string, flowId: string | null): Generator<Beat> {
  const total = answer.steps.filter((step) => "tool" in step).length;
  let iteration = 0;
  for (const [index, step] of answer.steps.entries()) {
    if ("thought" in step) {
      for (const word of step.thought.split(/(?<=\s)/)) yield { after: 35, event: { type: "thought-delta", delta: word } };
      yield { after: 250, event: { type: "thought", text: step.thought } };
      continue;
    }
    iteration += 1;
    const callId = `demo-call-${index}-${crypto.randomUUID()}`;
    const durationMs = 600 + ((step.label.length * 37) % 500);
    yield {
      after: index === 0 ? 400 : 200,
      event: { type: "tool-start", callId, tool: step.tool, label: step.label, iteration, iterationLimit: Math.max(total, 5) },
    };
    yield {
      after: durationMs,
      event: { type: "tool-end", callId, tool: step.tool, ok: true, summary: step.found, durationMs },
    };
  }
  if (answer.flow) {
    // A new Flow is drafted on the canvas; from a saved one it is a proposal,
    // so the open Flow is never overwritten.
    const callId = `demo-flow-${crypto.randomUUID()}`;
    const tool = flowId ? "flows_propose" : "flows_draft";
    const { summary, patch } = answer.flow;
    yield { after: 200, event: { type: "tool-start", callId, tool, label: "Drafting the flow" } };
    yield {
      after: 700,
      event: {
        type: "tool-end", callId, tool, ok: true, summary, durationMs: 700,
        result: { payload: flowId ? { proposal: patch, rationale: summary } : { applied: "draft", summary, patch } },
      },
    };
  }
  yield { after: 300, event: { type: "text-start", action: "search_knowledge" } };
  for (const word of answer.text.split(/(?<=\s)/)) yield { after: 22, event: { type: "text-delta", delta: word } };
  yield { after: 0, event: { type: "text-end" } };
  if (answer.sources?.length) {
    yield { after: 80, event: { type: "part", part: { type: "sources", action: "search_knowledge", sources: answer.sources } } };
  }
  if (answer.helpDesk) {
    yield { after: 80, event: { type: "part", part: { type: "help_desk", action: "suggest_help_desk", label: answer.helpDesk } } };
  }
  if (answer.followUps?.length) {
    yield { after: 120, event: { type: "part", part: { type: "follow_ups", action: "follow_up_questions", questions: answer.followUps } } };
  }
  yield {
    after: 0,
    event: { type: "done", conversationId, messageId: `demo-msg-${crypto.randomUUID()}`, outcome: "answered" },
  };
}

/** One answer in a 1:1 chat, the widget, the Preview or the Flows Agent. */
export function* turnBeats(input: {
  answer: DemoAnswer;
  conversationId: string;
  flowId?: string | null;
}): Generator<Beat> {
  yield { after: 0, event: { type: "turn", conversationId: input.conversationId } };
  yield* answerBeats(input.answer, input.conversationId, input.flowId ?? null);
}

/** One message in a group chat: each colleague speaks in turn. */
export function* channelBeats(input: {
  answer: DemoAnswer;
  organizationId: string;
  channelId: string;
  postedId: string;
}): Generator<Beat> {
  let turns = 0;
  for (let answer: DemoAnswer | undefined = input.answer; answer; answer = answer.then) {
    const teammateId = answer.speaker ?? "tm-nora";
    turns += 1;
    yield { after: 250, event: { type: "channel-speaker", teammateId, teammateName: TEAMMATE_NAMES[teammateId] } };
    yield* answerBeats(answer, input.channelId, null);
    const message: ChannelMessage = {
      id: `demo-msg-${crypto.randomUUID()}`,
      organizationId: input.organizationId,
      channelId: input.channelId,
      authorType: "teammate",
      authorUserId: null,
      authorTeammateId: teammateId,
      content: [{ type: "text", action: "search_knowledge", text: answer.text }],
      mentions: [],
      chainId: input.postedId,
      trace: null,
      createdAt: new Date().toISOString(),
    };
    yield { after: 0, event: { type: "channel-message", message } };
  }
  yield { after: 0, event: { type: "channel-end", chainId: input.postedId, turns, capped: null } };
}

/** The beats as an ndjson body, in time. Ends early when the visitor stops it. */
export function playBeats(beats: Iterable<Beat>, signal: AbortSignal, speed = 1): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  return new ReadableStream({
    async start(controller) {
      try {
        for (const { after, event } of beats) {
          if (signal.aborted) break;
          if (after > 0 && speed > 0) await new Promise((resolve) => setTimeout(resolve, after * speed));
          controller.enqueue(encoder.encode(`${JSON.stringify(event)}\n`));
        }
        controller.close();
      } catch {
        // The visitor left mid-answer and the stream is already closed.
      }
    },
  });
}
