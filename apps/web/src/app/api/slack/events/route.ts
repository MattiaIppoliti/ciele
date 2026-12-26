import { after } from "next/server";
import {
  enqueueSlackMention,
  runDueSlackMentionJobs,
} from "@agent-hub/agent";
import { getWidgetDb } from "@/lib/widget-db";
import { getRuntimeDb } from "@/lib/runtime-db";
import { isSupabaseServiceConfigured } from "@/lib/supabase/service";
import { MAX_WEBHOOK_BYTES, boundedBody } from "@/lib/bounded-body";
import { parseSlackMention, verifySlackSignature } from "@/lib/slack/events";

export const maxDuration = 300;

export async function POST(request: Request) {
  const secret = process.env.SLACK_SIGNING_SECRET;
  const appId = process.env.SLACK_APPLICATION_APP_ID;
  if (!secret || !appId || !isSupabaseServiceConfigured())
    return new Response("Slack bot not configured", { status: 503 });
  if (Number(request.headers.get("content-length")) > MAX_WEBHOOK_BYTES)
    return new Response(null, { status: 413 });
  const body = await boundedBody(request);
  if (body === null) return new Response(null, { status: 413 });
  if (!verifySlackSignature(body, request.headers, secret))
    return new Response("Invalid signature", { status: 401 });
  let payload: Record<string, unknown>;
  try {
    const decoded = JSON.parse(body);
    if (!decoded || typeof decoded !== "object" || Array.isArray(decoded))
      throw new Error();
    payload = decoded;
  } catch {
    return new Response("Invalid JSON", { status: 400 });
  }
  if (
    payload.type === "url_verification" &&
    typeof payload.challenge === "string"
  ) {
    return Response.json({ challenge: payload.challenge });
  }
  const mention = parseSlackMention(payload, appId);
  if (!mention) return new Response(null, { status: 200 });
  try {
    const db = getRuntimeDb(getWidgetDb());
    if (await enqueueSlackMention(db, mention)) {
      after(async () => {
        await runDueSlackMentionJobs({ db }, { budgetMs: maxDuration * 1000 });
      });
    }
    return new Response(null, { status: 200 });
  } catch (error) {
    // Do not acknowledge an event that was not persisted. Slack retries three
    // times and disables the subscription after an hour of sustained failure,
    // so the cause has to be visible in the host's logs: the usual one is the
    // `answer_slack_mention` migration not yet applied to this database.
    console.error(
      "[slack] event not persisted; answering 503 so Slack retries. Apply the Slack migration before enabling events.",
      error,
    );
    return new Response("Slack event temporarily unavailable", { status: 503 });
  }
}
