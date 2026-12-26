/**
 * What the Meetings pages say and ask, pure or a plain request, so it is
 * tested here and not in a component.
 */

const plural = (n: number, noun: string) => `${n} ${noun}${n === 1 ? "" : "s"}`;

/** `3 decisions`, or null when there are none to count. */
export function decisionsLabel(count: number): string | null {
  return count ? plural(count, "decision") : null;
}

/** `2 of 5 tasks done`, or null when no Task came from it. */
export function meetingTasksLabel({ done, total }: { done: number; total: number }): string | null {
  return total ? `${done} of ${plural(total, "task")} done` : null;
}

/** Everyone who was there. A Member who left the Organization has no name to show any more. */
export function meetingPeople(
  meeting: { attendeeIds: readonly string[]; guests: string },
  person: (id: string) => { name: string } | null
): string {
  const names = meeting.attendeeIds.flatMap((id) => person(id)?.name ?? []);
  const former = meeting.attendeeIds.length - names.length;
  return [
    ...names,
    ...(former ? [former === 1 ? "Former member" : `${former} former members`] : []),
    ...(meeting.guests.trim() ? [meeting.guests.trim()] : []),
  ].join(", ");
}

/** The Members a Meeting may list: those who can see its Project. */
export function canAttend(
  person: { userId: string; role: string },
  projectMemberIds: readonly string[] | null
): boolean {
  return (
    !projectMemberIds || projectMemberIds.includes(person.userId) || person.role === "owner" || person.role === "admin"
  );
}

type Answer<T> = { ok: true; value: T } | { ok: false; error: string };

async function post<T>(url: string, body: FormData | undefined, failed: string): Promise<Answer<T>> {
  try {
    const response = await fetch(url, { method: "POST", body });
    // A gateway timeout answers HTML, not our JSON.
    const answer = (await response.json().catch(() => null)) as (T & { error?: string }) | null;
    return response.ok && answer ? { ok: true, value: answer } : { ok: false, error: answer?.error ?? failed };
  } catch {
    return { ok: false, error: "Check your connection, then try again." };
  }
}

export function requestMeetingNotes(id: string): Promise<Answer<{ summary: string; decisions: string[] }>> {
  return post(`/api/work/meetings/${encodeURIComponent(id)}/notes`, undefined, "Could not write the summary. Try again.");
}

export const TRANSCRIPT_FILE_TYPES = [".txt", ".md", ".vtt", ".srt", ".docx", ".pdf"] as const;
export const TRANSCRIPT_FILE_MAX_BYTES = 4 * 1024 * 1024;
export const TRANSCRIPT_FILE_TOO_BIG = "This file is too big. The limit is 4 MB.";

/** The text of a transcript file. Nothing is stored. */
export function readTranscriptFile(file: File): Promise<Answer<{ text: string }>> {
  if (file.size > TRANSCRIPT_FILE_MAX_BYTES) return Promise.resolve({ ok: false, error: TRANSCRIPT_FILE_TOO_BIG });
  const body = new FormData();
  body.set("file", file);
  return post("/api/work/meetings/transcript", body, "Could not read this file. Try again.");
}
