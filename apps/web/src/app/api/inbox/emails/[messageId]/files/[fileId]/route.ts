import { OperationError, readEmailFileOp } from "@ciele/ops";
import { getSession } from "@/lib/auth";
import { CapabilityRefusedError } from "@/lib/authz";
import { runOperation } from "@/lib/operations";
import { withRequestDiagnostics } from "@/lib/request-diagnostics";

/**
 * One file of an email, for whoever can read its Conversation. The bytes stay
 * with the mail provider: this answers with a link that works for an hour.
 */
export const GET = withRequestDiagnostics("/api/inbox/emails/[messageId]/files/[fileId]", "console", async function GET(
  _request: Request,
  { params }: { params: Promise<{ messageId: string; fileId: string }> }
) {
  const session = await getSession();
  if (!session?.organization) return new Response("Unauthorized", { status: 401 });
  try {
    const { url } = await runOperation(readEmailFileOp, await params);
    if (!url) {
      return new Response("This file is no longer available. Email files are kept for 30 days.", { status: 404 });
    }
    return new Response(null, {
      status: 302,
      headers: { location: url, "cache-control": "private, no-store", "referrer-policy": "no-referrer" },
    });
  } catch (error) {
    if (error instanceof CapabilityRefusedError) return new Response("Forbidden", { status: 403 });
    if (error instanceof OperationError) return new Response("Not found", { status: 404 });
    throw error;
  }
});
