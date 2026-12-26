import { extractSourceText } from "./extract";
import {
  ApplicationAccessDeniedError,
  ApplicationArtifactSkipError,
  ApplicationAuthorizationError,
  ApplicationRateLimitError,
  applicationRetryAfterMs,
  trustedUrl,
  type ApplicationHttpClient,
} from "./application-provider-http";

export const FILE_MAX_BYTES = 20 * 1024 * 1024;

export function supportedApplicationFile(name: string): boolean {
  return /\.(pdf|docx|pptx|xlsx|txt|md|csv|html?)$/i.test(name);
}

/**
 * Downloads one remote file and extracts its text. A file that cannot be read
 * throws `ApplicationArtifactSkipError`; anything a retry could fix throws
 * something else, so the Import fails instead of dropping the file.
 */
export async function extractApplicationFile(
  client: ApplicationHttpClient,
  url: string,
  name: string,
  options: {
    allowedHosts: string[];
    headers?: Record<string, string>;
    method?: string;
    /**
     * Hosts one redirect may land on, for APIs that answer a download with a
     * signed URL. The credential headers never follow it. Without this, a
     * redirect is refused: the egress guard vets targets for SSRF, but cannot
     * know which hosts belong to the provider.
     */
    redirectHosts?: string[];
  }
): Promise<string> {
  const { allowedHosts, headers = {}, method, redirectHosts } = options;
  let response = await client(trustedUrl(url, allowedHosts), {
    method,
    headers,
    maxResponseBytes: FILE_MAX_BYTES,
    maxRedirects: 0,
    ...(redirectHosts ? { redirect: "manual" as const } : {}),
  });
  let signed = !Object.keys(headers).some((key) => key.toLowerCase() === "authorization");
  if (redirectHosts && response.status >= 300 && response.status < 400) {
    const location = response.headers.get("location");
    if (!location) throw new Error("File download redirected without a location");
    signed = true;
    response = await client(
      trustedUrl(new URL(location, url).toString(), redirectHosts),
      { maxResponseBytes: FILE_MAX_BYTES, maxRedirects: 0 }
    );
  }
  if (response.status === 429) {
    throw new ApplicationRateLimitError(applicationRetryAfterMs(response.headers));
  }
  if (response.status === 401 || response.status === 403) {
    if (!signed) {
      throw response.status === 401
        ? new ApplicationAuthorizationError()
        : new ApplicationAccessDeniedError();
    }
    throw new Error(`Signed file download returned HTTP ${response.status}`);
  }
  if (response.status === 408 || response.status === 425 || response.status >= 500) {
    throw new Error(`Transient file download returned HTTP ${response.status}`);
  }
  if (!response.ok) {
    throw new ApplicationArtifactSkipError(
      `File download returned HTTP ${response.status}`
    );
  }
  const bytes = response.bytes ?? new TextEncoder().encode(response.text);
  try {
    return (
      await extractSourceText({
        kind: "file",
        name,
        bytes: Uint8Array.from(bytes).buffer,
      })
    ).text;
  } catch (error) {
    throw new ApplicationArtifactSkipError(
      error instanceof Error ? error.message : "File extraction failed"
    );
  }
}
