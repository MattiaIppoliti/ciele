import { beforeEach, expect, it, vi } from "vitest";
import { TRANSCRIPT_FILE_MAX_BYTES } from "@/lib/work/meetings";

const mocks = vi.hoisted(() => ({ session: vi.fn() }));
vi.mock("@/lib/auth", () => ({ getSession: mocks.session }));
import { POST } from "./route";

const post = (name: string, content: BlobPart) => {
  const body = new FormData();
  body.set("file", new File([content], name));
  return POST(new Request("http://localhost/api/work/meetings/transcript", { method: "POST", body }));
};
const signedIn = (...capabilities: string[]) =>
  mocks.session.mockResolvedValue({ organization: { id: "org" }, userId: "member", role: "editor", capabilities });

beforeEach(() => signedIn("projects:edit"));

it("answers the words of a subtitle file, without its times", async () => {
  const response = await post("Weekly.VTT", "WEBVTT\n\n00:01.000 --> 00:02.000\n<v Ana>Hello</v>");
  expect(await response.json()).toEqual({ text: "Ana: Hello" });
});

it("refuses without a session or the Capability", async () => {
  mocks.session.mockResolvedValue(null);
  expect((await post("a.txt", "words")).status).toBe(401);
  signedIn("projects:view");
  expect((await post("a.txt", "words")).status).toBe(403);
});

it("refuses another type, a file that is not what its name says, an empty one and one that is too long", async () => {
  expect((await post("a.exe", "words")).status).toBe(400);
  const fake = await post("a.pdf", "a secret word");
  expect(fake.status).toBe(400);
  expect(await fake.text()).not.toContain("secret");
  expect((await post("a.srt", "1\n00:00:01,000 --> 00:00:02,000\n")).status).toBe(400);
  expect((await post("a.txt", "x".repeat(200_001))).status).toBe(413);
  expect((await post("a.txt", new Uint8Array(TRANSCRIPT_FILE_MAX_BYTES + 1))).status).toBe(413);
});
