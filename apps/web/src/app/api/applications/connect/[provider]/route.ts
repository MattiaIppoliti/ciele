import { NextResponse, type NextRequest } from "next/server";
import { z } from "zod";
import { getSession } from "@/lib/auth";
import { getDb } from "@/lib/data";
import { canAuthorizeApplicationProvider } from "@/lib/application-connections";
import { saveApplicationGrant } from "@/lib/application-grant";
import {
  APPLICATION_KEY_PROVIDERS,
  isApplicationKeyProvider,
} from "@/lib/application-oauth-providers";

const Body = z.object({
  connectionName: z.string().max(200).optional(),
  baseUrl: z.string().max(500).optional(),
  username: z.string().trim().max(200).optional(),
  companyId: z.string().trim().max(200).optional(),
  clientId: z.string().trim().max(500).optional(),
  // SAP SuccessFactors takes a private key here.
  apiKey: z.string().trim().min(1).max(8000),
  connectionId: z.string().max(200).optional(),
});

/**
 * Connects a provider that authenticates with an API key. The key is checked
 * against the provider, sealed, and never returned.
 */
export async function POST(
  request: NextRequest,
  { params }: { params: Promise<{ provider: string }> }
) {
  const { provider } = await params;
  if (!isApplicationKeyProvider(provider)) {
    return NextResponse.json({ error: "Unknown Application provider" }, { status: 404 });
  }
  const session = await getSession();
  if (!session?.organization) {
    return NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  }
  if (!canAuthorizeApplicationProvider(provider, session)) {
    return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  }
  const body = Body.safeParse(await request.json().catch(() => null));
  if (!body.success) {
    return NextResponse.json({ error: "Fill in every field" }, { status: 400 });
  }
  if (!process.env.APP_ENCRYPTION_KEY) {
    return NextResponse.json(
      { error: "APP_ENCRYPTION_KEY is required to connect Applications" },
      { status: 503 }
    );
  }
  const { apiKey, connectionId, ...settings } = body.data;
  try {
    const saved = await saveApplicationGrant({
      provider,
      grant: await APPLICATION_KEY_PROVIDERS[provider]({ settings, apiKey }),
      organizationId: session.organization.id,
      session,
      sessionDb: await getDb(),
      connectionId,
    });
    return saved
      ? NextResponse.json({ connected: true })
      : NextResponse.json({ error: "Application Connection not found" }, { status: 404 });
  } catch (error) {
    return NextResponse.json(
      { error: error instanceof Error ? error.message : "The connection failed" },
      { status: 502 }
    );
  }
}
