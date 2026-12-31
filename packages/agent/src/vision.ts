import { generateText } from "ai";
import type { AiUsageInput, Provider, ProviderConnection } from "@agent-hub/core";
import type { Db } from "@agent-hub/db";
import { gatedCall } from "./gated-call";
import { resolveChatModel } from "./models";

/**
 * Reads an image: the closest thing to OCR this product has, and deliberately
 * not OCR.
 *
 * There is no optical-character-recognition component in Ciele, and adding one
 * would mean a second inference stack to keep, feed and secure for the one
 * input type a chat model already reads better than it would. So an image is
 * extracted the same way every other attachment is, by asking the
 * Organization's own provider connection what the picture says, and the answer
 * joins the pipeline at exactly the point a PDF's text does.
 *
 * Two consequences worth stating rather than discovering. It costs one model
 * call per image, metered through the usage ledger like any other; and it reads
 * *more* than characters, so a photograph of a shelf yields a description and a
 * screenshot yields its words. Both are what a reader of the conversation
 * wanted, which a character recogniser would not have given them.
 */

/** What a caller hands the extractor to turn image bytes into words. */
export type VisionReader = (input: {
  bytes: ArrayBuffer;
  mediaType: string;
  name: string;
}) => Promise<string>;

/**
 * The instruction. Transcription first, because a screenshot of an error or an
 * invoice is the common case and its words are the whole point; description
 * second, for the photograph where there are none. It asks for neither
 * commentary nor an opening line, because this text is pasted into a prompt,
 * not shown to anybody.
 */
const PROMPT = [
  "Read this image for a colleague who cannot see it.",
  "Transcribe every piece of text in it exactly, keeping the reading order and any table or form structure.",
  "Then, in one short paragraph, say what the image shows.",
  "Write nothing else: no preamble, no apology, no offer of help.",
].join(" ");

/** Output cap: an image's reading is context for a turn, not a document. */
const MAX_OUTPUT_TOKENS = 1_500;

/** Shown to whoever attached the image. */
export const IMAGE_BUDGET_MESSAGE =
  "Images cannot be read right now: the AI budget is used up. Files with text, such as a PDF, still work.";

/**
 * Builds a reader over the Organization's connections, or null when it holds
 * no credential any model can answer on.
 *
 * Null rather than a throwing reader, so the caller can say "images are not
 * available here" once, at upload, instead of accepting a file and failing on
 * it afterwards. A reached AI budget is only known per image, so the reader
 * throws {@link IMAGE_BUDGET_MESSAGE}.
 */
export function createVisionReader(input: {
  /** The system Db: the budget and the usage row are service role only. */
  db: Db;
  organizationId: string;
  assistantId: string | null;
  connections: ProviderConnection[];
  preferred: { provider: Provider; modelId: string };
  usage: Pick<AiUsageInput, "surface" | "spenders">;
}): VisionReader | null {
  // No KeyResolution: reading an image is the Organization's cost, never a
  // Member's personal subscription (ADR-0001, ADR-0007).
  const resolved = resolveChatModel(
    input.preferred.provider,
    input.preferred.modelId,
    input.connections
  );
  if (!resolved) return null;

  return async ({ bytes, mediaType }) => {
    const outcome = await gatedCall(
      {
        db: input.db,
        organizationId: input.organizationId,
        assistantId: input.assistantId,
        // The masker reads text, and what goes out here is a picture. The words
        // that come back are masked by the turn that uses them.
        masking: "caller",
        model: () => resolved,
        usage: { stage: "enrich", ...input.usage },
      },
      (model) =>
        generateText({
          model,
          maxOutputTokens: MAX_OUTPUT_TOKENS,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: PROMPT },
                { type: "image", image: new Uint8Array(bytes), mediaType },
              ],
            },
          ],
        })
    );
    if ("refused" in outcome) throw new Error(IMAGE_BUDGET_MESSAGE);
    return outcome.result.text.trim();
  };
}
