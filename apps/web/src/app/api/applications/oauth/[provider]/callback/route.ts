import { NextResponse, type NextRequest } from "next/server";
import { getSession } from "@/lib/auth";
import { getDb } from "@/lib/data";
import { canAuthorizeApplicationProvider } from "@/lib/application-connections";
import { saveApplicationGrant } from "@/lib/application-grant";
import {
  APPLICATION_OAUTH_COOKIE,
  exchangeApplicationOAuthCode,
  isApplicationOAuthProvider,
  openApplicationOAuthTransaction,
} from "@/lib/application-oauth";
import {
  APPLICATION_CONNECTED_MESSAGE,
  type ApplicationConnectedMessage,
} from "@/lib/application-connected";

function completionPage(returnTo: string, provider: string): NextResponse {
  const inlineJson = (value: unknown) =>
    JSON.stringify(value).replaceAll("<", "\\u003c");
  const destination = inlineJson(returnTo);
  const payload: ApplicationConnectedMessage = { type: APPLICATION_CONNECTED_MESSAGE, provider };
  const message = inlineJson(payload);
  return new NextResponse(
    `<!doctype html><html><body><p>Connection complete. You can close this window.</p><script>if(window.opener){window.opener.postMessage(${message},window.location.origin);window.close()}else{window.location.href=${destination}}</script></body></html>`,
    { headers: { "content-type": "text/html; charset=utf-8" } }
  );
}

function clearTransaction(response: NextResponse): NextResponse {
  response.cookies.delete(APPLICATION_OAUTH_COOKIE);
  return response;
}

export async function GET(
  request: NextRequest,
  { params }: { params: Promise<{ provider: string }> }
) {
  const { provider } = await params;
  if (!isApplicationOAuthProvider(provider)) {
    return new Response("Unknown Application provider", { status: 404 });
  }
  const transaction = openApplicationOAuthTransaction(
    request.cookies.get(APPLICATION_OAUTH_COOKIE)?.value
  );
  if (
    !transaction ||
    transaction.provider !== provider ||
    transaction.nonce !== request.nextUrl.searchParams.get("state")
  ) {
    return new Response("Invalid or expired OAuth transaction", { status: 400 });
  }
  const session = await getSession();
  if (
    !session?.organization ||
    session.organization.id !== transaction.organizationId ||
    session.userId !== transaction.memberId ||
    !canAuthorizeApplicationProvider(provider, session)
  ) {
    return new Response("Forbidden", { status: 403 });
  }
  const sessionDb = await getDb();
  const consumed = await sessionDb.consumeApplicationOAuthNonce({
    nonce: transaction.nonce,
    organizationId: transaction.organizationId,
    memberId: transaction.memberId,
    consumedAt: new Date().toISOString(),
  });
  if (!consumed) {
    return clearTransaction(
      new NextResponse("Invalid or replayed OAuth transaction", { status: 400 })
    );
  }
  const code = request.nextUrl.searchParams.get("code");
  if (!code) {
    return clearTransaction(
      new NextResponse("Authorization was cancelled", { status: 400 })
    );
  }
  try {
    const callbackUri = new URL(
      `/api/applications/oauth/${provider}/callback`,
      request.url
    ).toString();
    if (callbackUri !== transaction.redirectUri) {
      return clearTransaction(
        new NextResponse("OAuth callback origin does not match", { status: 400 })
      );
    }
    const result = await exchangeApplicationOAuthCode({
      transaction,
      code,
    });
    const saved = await saveApplicationGrant({
      provider,
      grant: result,
      organizationId: transaction.organizationId,
      session,
      sessionDb,
      connectionId: transaction.connectionId,
    });
    if (!saved) {
      return clearTransaction(
        new NextResponse("Application Connection not found", { status: 404 })
      );
    }
    return clearTransaction(completionPage(transaction.returnTo, provider));
  } catch (error) {
    return clearTransaction(
      new NextResponse(
        error instanceof Error ? error.message : "OAuth callback failed",
        { status: 502 }
      )
    );
  }
}
