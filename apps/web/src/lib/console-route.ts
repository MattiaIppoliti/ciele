import { ZodError } from "zod";
import { OperationError, type Operation } from "@ciele/ops";
import { getSession } from "@/lib/auth";
import { CapabilityRefusedError, type OrgSession } from "@/lib/authz";
import { runOperation } from "@/lib/operations";
import { isSameOriginRequest } from "@/lib/same-origin";

/**
 * How a console route handler starts, and how it runs an operation: the twin
 * of `runApiOperation` for a caller with a session cookie instead of a key.
 * Every handler that changes something goes through here
 * (`console-route.security.test.ts`), so the question a Server Action gets
 * answered by the framework, "did one of our own pages send this?", is asked
 * in one place.
 */

/** Answers about one Member are never kept by a browser or a proxy. */
export const NO_STORE = { "Cache-Control": "private, no-store" } as const;

const refuse = (status: number, error: string) => Response.json({ error }, { status, headers: NO_STORE });

const READS = new Set(["GET", "HEAD"]);

/** The signed-in Member with an Organization, or the refusal to return. */
export async function consoleSession(request: Request): Promise<OrgSession | Response> {
  if (!READS.has(request.method) && !isSameOriginRequest(request.headers)) return refuse(403, "Forbidden");
  const session = await getSession();
  return session?.organization ? (session as OrgSession) : refuse(401, "Unauthorized");
}

const STATUS: Partial<Record<OperationError["code"], number>> = { not_found: 404, conflict: 409 };

export interface ConsoleOperationOptions {
  /** Cancels the operation: the request's own signal, or that and a timeout. */
  signal?: AbortSignal;
  /** For a Member whose Role does not include the Capability. */
  forbidden?: string;
  /** For input the operation does not accept. */
  invalid?: string;
}

/**
 * Runs one operation for the signed-in Member. Returns its result, or the
 * refusal as `{ error }`: 401 and 403 as above, 400 for bad input, 404, 409,
 * and the operation's own words for whatever it refused. Anything else is a
 * failure and is thrown.
 */
export async function runConsoleOperation<In, Out>(
  request: Request,
  op: Operation<In, Out>,
  /** A function when it reads the body, so nobody signed out gets a body read. */
  input: In | (() => Promise<unknown>),
  { signal, forbidden = "Forbidden", invalid = "Invalid input" }: ConsoleOperationOptions = {}
): Promise<{ result: Out } | Response> {
  const session = await consoleSession(request);
  if (session instanceof Response) return session;
  try {
    const rawInput = typeof input === "function" ? await (input as () => Promise<unknown>)() : input;
    return { result: await runOperation(op, rawInput as In, { signal }) };
  } catch (error) {
    // Nobody reads the answer to a cancelled request; a timeout is a failure.
    if (signal && request.signal.aborted) return new Response(null, { status: 499 });
    if (signal?.aborted) return refuse(504, "Timed out");
    if (error instanceof CapabilityRefusedError) return refuse(403, forbidden);
    if (error instanceof ZodError) return refuse(400, invalid);
    if (error instanceof OperationError) return refuse(STATUS[error.code] ?? 400, error.message);
    throw error;
  }
}
