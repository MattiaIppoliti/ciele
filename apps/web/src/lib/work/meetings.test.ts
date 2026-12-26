import { afterEach, expect, it, vi } from "vitest";
import {
  TRANSCRIPT_FILE_MAX_BYTES,
  canAttend,
  decisionsLabel,
  meetingPeople,
  meetingTasksLabel,
  readTranscriptFile,
  requestMeetingNotes,
} from "./meetings";

afterEach(() => vi.unstubAllGlobals());

it("counts decisions and tasks, and says nothing about none", () => {
  expect([decisionsLabel(0), decisionsLabel(1), decisionsLabel(3)]).toEqual([null, "1 decision", "3 decisions"]);
  expect(meetingTasksLabel({ done: 0, total: 0 })).toBeNull();
  expect(meetingTasksLabel({ done: 2, total: 5 })).toBe("2 of 5 tasks done");
  expect(meetingTasksLabel({ done: 1, total: 1 })).toBe("1 of 1 task done");
});

it("names the people, those who left and the guests", () => {
  const person = (id: string) => (id === "a" ? { name: "Ana" } : null);
  expect(meetingPeople({ attendeeIds: ["a", "gone"], guests: " Bo " }, person)).toBe("Ana, Former member, Bo");
  expect(meetingPeople({ attendeeIds: ["x", "y"], guests: "" }, person)).toBe("2 former members");
});

it("offers a private Project's own people and the Owners and Admins", () => {
  expect(canAttend({ userId: "a", role: "viewer" }, null)).toBe(true);
  expect(canAttend({ userId: "a", role: "editor" }, ["b"])).toBe(false);
  expect(canAttend({ userId: "a", role: "admin" }, ["b"])).toBe(true);
});

it("answers a refusal in the route's words, and a gateway's page in ours", async () => {
  vi.stubGlobal("fetch", async () => Response.json({ error: "Meeting not found" }, { status: 404 }));
  expect(await requestMeetingNotes("m")).toEqual({ ok: false, error: "Meeting not found" });
  vi.stubGlobal("fetch", async () => new Response("<html>", { status: 504 }));
  expect(await requestMeetingNotes("m")).toEqual({ ok: false, error: "Could not write the summary. Try again." });
});

it("does not upload a file over the limit", async () => {
  const fetch = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const file = new File([new Uint8Array(TRANSCRIPT_FILE_MAX_BYTES + 1)], "a.txt");
  expect((await readTranscriptFile(file)).ok).toBe(false);
  expect(fetch).not.toHaveBeenCalled();
});
