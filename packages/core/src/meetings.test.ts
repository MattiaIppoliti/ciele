import { describe, expect, it } from "vitest";
import { appendProjectDecisions, cleanMeetingNotes, cleanTranscript, projectHasDecision } from "./meetings";
import { MEMORY_DOCUMENT_MAX_CHARS } from "./memory-documents";

describe("cleanTranscript", () => {
  it("reads a VTT export: voices become names, one speaker's lines are joined", () => {
    const vtt = [
      "\uFEFFWEBVTT",
      "Kind: captions",
      "",
      "NOTE made by a tool",
      "",
      "4f1c-0/12-0",
      "00:00:01.000 --> 00:00:03.000 align:start",
      "<v Anna Rossi>We move the launch &amp; the mail</v>",
      "",
      "4f1c-0/13-0",
      "00:00:03.000 --> 00:00:05.000",
      "<v Anna Rossi>to <i>Friday</i>.</v>",
      "",
      "4f1c-0/14-0",
      "00:00:05.000 --> 00:00:06.000",
      "<v Bo>Agreed.</v>",
    ].join("\r\n");
    expect(cleanTranscript("Weekly.VTT", vtt)).toBe("Anna Rossi: We move the launch & the mail to Friday.\nBo: Agreed.");
  });

  it("reads an SRT export and keeps every spoken word, numbers included", () => {
    const srt = "1\n00:00:01,000 --> 00:00:02,000\nAnna: How many seats?\n\n2\n00:00:02,000 --> 00:00:03,000\nBo: The answer is\n42\n\n3\n00:00:03,000 --> 00:00:04,000\nNo name here\n";
    expect(cleanTranscript("call.srt", srt)).toBe("Anna: How many seats?\nBo: The answer is 42\nNo name here");
  });

  it("leaves plain text as it was written", () => {
    const notes = "Anna: one\nAnna: two\n\n1\n<v is not a tag here";
    expect(cleanTranscript("notes.txt", notes)).toBe(notes);
  });
});

describe("cleanMeetingNotes", () => {
  it("clips, drops empty and repeated decisions, and turns mention tokens into names", () => {
    const notes = cleanMeetingNotes({
      summary: `  @[Ana](member:u-1) presented. ${"word ".repeat(2_000)}`,
      decisions: ["Ship on Friday", " ship on  friday ", "", "Ask @[Ana](member:u-1)", ...Array.from({ length: 30 }, (_, i) => `Item ${i}`)],
    });
    expect(notes.summary).toMatch(/^@Ana presented\./);
    expect(notes.summary.length).toBeLessThanOrEqual(5_000);
    expect(notes.decisions.slice(0, 3)).toEqual(["Ship on Friday", "Ask @Ana", "Item 0"]);
    expect(notes.decisions).toHaveLength(20);
  });
});

describe("appendProjectDecisions", () => {
  it("adds dated lines and skips a decision that is there already", () => {
    const body = "Tone: friendly\n- 2026-12-01: Ship on Friday\n";
    expect(projectHasDecision(body, "ship on friday")).toBe(true);
    expect(appendProjectDecisions(body, "2026-12-26", ["Ship on Friday", "Keep two\nlanguages", "Keep two languages"])).toEqual({
      body: "Tone: friendly\n- 2026-12-01: Ship on Friday\n- 2026-12-26: Keep two languages",
      added: 1,
    });
    expect(appendProjectDecisions("", "2026-12-26", ["One"])).toEqual({ body: "- 2026-12-26: One", added: 1 });
  });

  it("refuses to pass the document's limit instead of losing its end", () => {
    const line = "- 2026-12-26: One";
    const fits = "x".repeat(MEMORY_DOCUMENT_MAX_CHARS - line.length - 1);
    expect(appendProjectDecisions(fits, "2026-12-26", ["One"])?.body).toHaveLength(MEMORY_DOCUMENT_MAX_CHARS);
    expect(appendProjectDecisions(`${fits}x`, "2026-12-26", ["One"])).toBeNull();
  });
});
