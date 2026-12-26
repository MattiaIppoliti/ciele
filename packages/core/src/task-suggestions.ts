/**
 * Tasks proposed from words somebody wrote. Pure: nothing here is stored, and
 * a Member reviews every one before it becomes a Task.
 */
import type { TaskSuggestion } from "./types";
import { mentionTokensToText } from "./work";

/** More than this is a plan to discuss, not a list to tick. */
const MAX_SUGGESTIONS = 10;
const TITLE_CHARS = 500;
const DESCRIPTION_CHARS = 2_000;
const OPEN_POINT_TITLE_CHARS = 120;

/** `text` cut at a word, never longer than `max`. */
export function clipWords(text: string, max: number): string {
  if (text.length <= max) return text;
  const cut = text.slice(0, max);
  return cut.slice(0, cut.lastIndexOf(" ") > 0 ? cut.lastIndexOf(" ") : max);
}

/** The Task the "Still open" part of a Conversation Summary starts from: its first sentence, and all of it. */
export function openPointTask(open: string): { title: string; description: string } {
  const description = mentionTokensToText(open).trim();
  const [first = ""] = description.split(/(?<=[.!?])\s+|\n/, 1);
  return { title: clipWords(first.replace(/\.$/, ""), OPEN_POINT_TITLE_CHARS), description };
}

function calendarDay(value: string | null): string | null {
  const day = value?.trim() ?? "";
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const date = new Date(`${day}T00:00:00.000Z`);
  // `2026-02-30` parses to March, so the day has to survive the round trip.
  return !Number.isNaN(date.getTime()) && date.toISOString().startsWith(day) ? day : null;
}

/**
 * What a model answered, made safe to show and to create: within the Task
 * limits, no empty or repeated title, no day that does not exist, and no
 * mention token, which would notify a Member when the Task is created.
 */
export function cleanSuggestions(raw: readonly TaskSuggestion[]): TaskSuggestion[] {
  const seen = new Set<string>();
  const clean: TaskSuggestion[] = [];
  for (const { title: rawTitle, description, dueDate } of raw) {
    const title = clipWords(mentionTokensToText(rawTitle).replace(/\s+/g, " ").trim(), TITLE_CHARS);
    const key = title.toLowerCase();
    if (!title || seen.has(key)) continue;
    seen.add(key);
    clean.push({
      title,
      description: clipWords(mentionTokensToText(description).trim(), DESCRIPTION_CHARS),
      dueDate: calendarDay(dueDate),
    });
    if (clean.length === MAX_SUGGESTIONS) break;
  }
  return clean;
}
