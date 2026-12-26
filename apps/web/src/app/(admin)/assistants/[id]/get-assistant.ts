import { cache } from "react";
import { leaveIfBlocked } from "@/lib/authz";
import { getDb } from "@/lib/data";
import { sessionBlockOf } from "@/lib/session-block";

/**
 * Request-scoped assistant lookup: the editor layout and its page both need
 * the assistant row, React cache() collapses them to one query per request.
 *
 * It runs beside the session check and not after it, so on a device that was
 * signed out this read is refused too, and has to lead to the same place
 * instead of the error page.
 */
export const getAssistantCached = cache(async (id: string) => {
  const db = await getDb();
  try {
    return await db.getAssistant(id);
  } catch (error) {
    if (sessionBlockOf(error)) await leaveIfBlocked();
    throw error;
  }
});
