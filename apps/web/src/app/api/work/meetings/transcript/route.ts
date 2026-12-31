import { MEETING_TRANSCRIPT_MAX_CHARS, cleanTranscript } from "@agent-hub/core";
import { extractSourceText } from "@agent-hub/agent";
import { consoleSession } from "@/lib/console-route";
import { can } from "@/lib/rbac";
import { withRequestDiagnostics } from "@/lib/request-diagnostics";
import { TRANSCRIPT_FILE_MAX_BYTES, TRANSCRIPT_FILE_TOO_BIG, TRANSCRIPT_FILE_TYPES } from "@/lib/work/meetings";

export const maxDuration = 60;

const refuse = (error: string, status = 400) => Response.json({ error }, { status });

/**
 * The text of a transcript file, for the box the Member checks before saving.
 * Nothing is stored: not the file, not the text.
 */
export const POST = withRequestDiagnostics("/api/work/meetings/transcript", "console", async function POST(request: Request) {
  const session = await consoleSession(request);
  if (session instanceof Response) return session;
  if (!can(session, "projects:edit")) return refuse("Your Role cannot change meetings.", 403);

  // The form around the file is small; past this the file is over the limit.
  if (Number(request.headers.get("content-length") ?? 0) > TRANSCRIPT_FILE_MAX_BYTES + 64 * 1024) {
    return refuse(TRANSCRIPT_FILE_TOO_BIG, 413);
  }
  const file = (await request.formData().catch(() => null))?.get("file");
  if (!(file instanceof File)) return refuse("Choose a file.");
  if (file.size > TRANSCRIPT_FILE_MAX_BYTES) return refuse(TRANSCRIPT_FILE_TOO_BIG, 413);
  const name = file.name.toLowerCase();
  const type = TRANSCRIPT_FILE_TYPES.find((ending) => name.endsWith(ending));
  if (!type) return refuse("Choose a TXT, MD, VTT, SRT, DOCX or PDF file.");

  let text: string;
  try {
    const extracted = await extractSourceText({
      kind: "file",
      // Subtitles are plain text to the extractor.
      name: type === ".vtt" || type === ".srt" ? "transcript.txt" : name,
      bytes: await file.arrayBuffer(),
    });
    text = cleanTranscript(name, extracted.text.replace(/^<!-- page:\d+ -->\n/gm, ""));
  } catch {
    // A parser's own message can quote the file, so it is neither shown nor logged.
    return refuse("Could not read this file. Try another format, or paste the text.");
  }
  if (!text) return refuse("There is no text in this file.");
  if (text.length > MEETING_TRANSCRIPT_MAX_CHARS) {
    return refuse("This transcript is too long. The limit is 200,000 characters.", 413);
  }
  return Response.json({ text });
});
