/**
 * Meetings: how an exported transcript becomes readable text, what the notes
 * written from it may hold, and how decisions join the Project's document.
 */
import { MEMORY_DOCUMENT_MAX_CHARS } from "./memory-documents";
import { clipWords } from "./task-suggestions";
import { mentionTokensToText } from "./work";

export const MEETING_SUMMARY_MAX_CHARS = 5_000;
export const MEETING_DECISION_MAX_CHARS = 500;
export const MEETING_DECISIONS_MAX = 20;
export const MEETING_TRANSCRIPT_MAX_CHARS = 200_000;

const ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", nbsp: " ", lrm: "", rlm: "" };
const CUE_TAG = /<\/?(?:c|i|b|u|v|ruby|rt|lang|font)\b[^>]*>|<\d[\d:.]*>/gi;
/** `Anna Rossi: ` at the start of a line. */
const NAMED = /^(\p{L}[\p{L}\p{N} .,'’()_-]{0,60}):\s+(.*)$/u;

/** One subtitle file as lines of speech, without its header, cue numbers and times. */
function readCues(text: string): string {
  const lines = text.split("\n").map((line) => line.trim());
  const spoken: { speaker: string | null; text: string }[] = [];
  let newCue = true;
  let skipping = false;
  for (const [index, line] of lines.entries()) {
    if (!line) {
      skipping = false;
      continue;
    }
    if (line.includes("-->")) {
      newCue = true;
      skipping = false;
      continue;
    }
    // A cue's number or id is the line right above its times.
    if (skipping || lines[index + 1]?.includes("-->")) continue;
    if (/^(WEBVTT|NOTE|STYLE|REGION)\b/.test(line) && (index === 0 || !lines[index - 1])) {
      skipping = true;
      continue;
    }
    for (const piece of line.split(/(?=<v[.\s])/i)) {
      const voice = /^<v(?:\.[^\s>]*)?\s+([^>]*)>/i.exec(piece)?.[1]?.trim();
      const said = piece
        .replace(CUE_TAG, "")
        .replace(/&(amp|lt|gt|nbsp|lrm|rlm);/g, (_, name: string) => ENTITIES[name]!)
        .trim();
      if (!said) continue;
      const named = voice ? null : NAMED.exec(said);
      const speaker = voice || named?.[1] || null;
      const words = named ? named[2]! : said;
      const last = spoken.at(-1);
      if (last && (speaker ? speaker === last.speaker : !newCue)) last.text += ` ${words}`;
      else spoken.push({ speaker, text: words });
      newCue = false;
    }
  }
  return spoken.map((line) => (line.speaker ? `${line.speaker}: ${line.text}` : line.text)).join("\n");
}

/** The text of an uploaded transcript. VTT and SRT lose their timing, everything else stays as written. */
export function cleanTranscript(name: string, text: string): string {
  const plain = text.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n").replaceAll("\0", "");
  return (/\.(vtt|srt)$/i.test(name.trim()) || /^WEBVTT\b/.test(plain) ? readCues(plain) : plain).trim();
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** What a model answered, within the limits: no empty or repeated decision, and no mention token. */
export function cleanMeetingNotes(raw: { summary: string; decisions: readonly string[] }): {
  summary: string;
  decisions: string[];
} {
  const decisions = new Map<string, string>();
  for (const decision of raw.decisions) {
    const text = clipWords(oneLine(mentionTokensToText(decision)), MEETING_DECISION_MAX_CHARS);
    if (text && !decisions.has(text.toLowerCase())) decisions.set(text.toLowerCase(), text);
  }
  return {
    summary: clipWords(mentionTokensToText(raw.summary).trim(), MEETING_SUMMARY_MAX_CHARS),
    decisions: [...decisions.values()].slice(0, MEETING_DECISIONS_MAX),
  };
}

/** A line of the decisions document as the words alone, so the same decision is found again. */
const decisionWords = (line: string) =>
  oneLine(line.replace(/^\s*[-*]\s+/, "").replace(/^\d{4}-\d{2}-\d{2}:\s*/, "")).toLowerCase();

export function projectHasDecision(body: string, decision: string): boolean {
  const words = decisionWords(decision);
  return body.split("\n").some((line) => decisionWords(line) === words);
}

/**
 * The Project's decisions document with these added, one dated line each. A
 * decision already there is skipped. Null when the result would not fit, since
 * the document is cut silently past its limit.
 */
export function appendProjectDecisions(
  body: string,
  date: string,
  decisions: readonly string[]
): { body: string; added: number } | null {
  let next = body.trimEnd();
  let added = 0;
  for (const decision of decisions) {
    const text = oneLine(decision);
    if (!text || projectHasDecision(next, text)) continue;
    next += `${next ? "\n" : ""}- ${date}: ${text}`;
    added += 1;
  }
  if (!added) return { body, added };
  return next.length > MEMORY_DOCUMENT_MAX_CHARS ? null : { body: next, added };
}
