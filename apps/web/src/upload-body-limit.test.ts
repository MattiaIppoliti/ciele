import { describe, expect, it } from "vitest";
import nextConfig from "../next.config";
import { validateKnowledgeFile } from "@/lib/storage/assets";

const MB = 1024 * 1024;

function megabytes(limit: unknown): number {
  const match = /^(\d+)mb$/.exec(String(limit));
  if (!match) throw new Error(`Expected a size in mb, got ${String(limit)}`);
  return Number(match[1]) * MB;
}

/** The largest file the upload forms accept, found by asking the validator. */
function largestAcceptedKnowledgeFile(): number {
  let size = MB;
  // Bounded, so a validator that lost its cap fails this test instead of hanging it.
  while (size < 1024 * MB && validateKnowledgeFile({ name: "a.pdf", size: size + MB }).ok) size += MB;
  return size;
}

describe("request body limits", () => {
  it("lets the largest knowledge file the forms accept reach its Server Action", () => {
    const largest = largestAcceptedKnowledgeFile();
    // The middleware buffers the body first and cuts it at its own limit, so a
    // file the validator accepts has to fit through both, with room for the
    // multipart envelope and the action's own arguments.
    expect(megabytes(nextConfig.experimental?.proxyClientMaxBodySize)).toBeGreaterThanOrEqual(largest + MB);
    expect(megabytes(nextConfig.experimental?.serverActions?.bodySizeLimit)).toBeGreaterThanOrEqual(largest + MB);
  });
});
