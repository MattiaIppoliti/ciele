import { NDJSON_HEADERS } from "@agent-hub/agent";
import { DEMO_ORG } from "@agent-hub/db";
import { NextResponse } from "next/server";

import { DEMO_ID_HEADER, DEMO_SURFACE_HEADER, type DemoSurface } from "@/lib/demo/gate";
import { isPublicDemo } from "@/lib/demo/mode";
import { teammatePersona, type DemoPersona } from "@/lib/demo/presets";
import { demoAnswer } from "@/lib/demo/scripts";
import { channelBeats, playBeats, turnBeats } from "@/lib/demo/turn";

export const maxDuration = 60;

/** Longer than any real question; only its first words are ever repeated. */
const MAX_MESSAGE = 4000;

function personaOf(surface: DemoSurface, id: string): DemoPersona {
  return surface === "teammate" ? teammatePersona(id) : surface;
}

const text = (value: unknown) => (typeof value === "string" ? value : "");

/**
 * Every chat of the public demo, answered from a script. The middleware sends
 * the real chat routes here (`lib/demo/gate.ts`); anywhere else it is a 404.
 * Reads and writes nothing: the reply is a function of the message.
 */
export async function POST(request: Request) {
  if (!isPublicDemo()) return new NextResponse(null, { status: 404 });
  // Set by the middleware on every request that reaches this route.
  const surface = (request.headers.get(DEMO_SURFACE_HEADER) ?? "assistant") as DemoSurface;
  const id = request.headers.get(DEMO_ID_HEADER) ?? "";
  const body = (await request.json().catch(() => null)) as Record<string, unknown> | null;
  const message = text(body?.message).trim().slice(0, MAX_MESSAGE);
  if (!message) return NextResponse.json({ error: "Write a message first" }, { status: 400 });

  const answer = demoAnswer(personaOf(surface, id), message);
  if (surface === "channel") {
    const postedId = `demo-post-${crypto.randomUUID()}`;
    const beats = channelBeats({ answer, organizationId: DEMO_ORG.id, channelId: id, postedId });
    return new Response(playBeats(beats, request.signal), {
      headers: { ...NDJSON_HEADERS, "X-Channel-Message-Id": postedId },
    });
  }
  const beats = turnBeats({
    answer,
    conversationId: text(body?.conversationId) || `demo-${crypto.randomUUID()}`,
    flowId: text(body?.flowId) || null,
  });
  return new Response(playBeats(beats, request.signal), { headers: NDJSON_HEADERS });
}
