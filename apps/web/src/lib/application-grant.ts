import { defineOperation } from "@ciele/ops";
import { z } from "zod";
import {
  applicationConnectionOwnerType,
  sealSecret,
  type ApplicationProvider,
} from "@agent-hub/core";
import { connectorAlertKey } from "@agent-hub/agent";
import type { Db } from "@agent-hub/db";
import type { Session } from "@/lib/auth";
import { canReconnectApplicationConnection } from "@/lib/application-connections";
import type { ApplicationGrant } from "@/lib/application-oauth-providers";
import { revalidateEntities } from "@/lib/org-mutation";
import { getWidgetDb } from "@/lib/widget-db";

/**
 * Seals a verified grant into its Application Connection, new or renewed. One
 * copy for the two ways to connect: the OAuth callback and an API key. False
 * when the Connection to renew is not one this Member may reconnect.
 */
export async function saveApplicationGrant(input: {
  provider: ApplicationProvider;
  grant: ApplicationGrant;
  organizationId: string;
  session: Session;
  sessionDb: Db;
  connectionId?: string;
}): Promise<boolean> {
  const { provider, grant, organizationId, session, sessionDb, connectionId } = input;
  const memberId = session.userId;
  const ownerType = applicationConnectionOwnerType(provider);
  const visible = connectionId
    ? await sessionDb.getSafeApplicationConnection(connectionId)
    : null;
  if (
    connectionId &&
    (!visible ||
      visible.organizationId !== organizationId ||
      visible.provider !== provider ||
      !canReconnectApplicationConnection(visible, memberId, session))
  ) {
    return false;
  }
  const authorization = defineOperation({
    name: "applications.connections.authorize",
    capability: "member",
    effect: "consequential",
    agents: "offered",
    input: z.undefined(),
    entities: (_input, id: string) => [{ kind: "applicationConnection" as const, id }],
    run: async () => {
      const mutationDb = getWidgetDb();
      const account = {
        name: grant.name,
        sealedCredentials: sealSecret(JSON.stringify(grant.credentials)),
        scopes: grant.scopes,
        providerAccountId: grant.providerAccountId,
      };
      if (!visible) {
        const created = await mutationDb
          .createApplicationConnection({
            ...account,
            organizationId,
            ownerMemberId: ownerType === "member" ? memberId : undefined,
            provider,
            metadata: grant.metadata,
          })
          .catch((error: unknown) => {
            // Two consents finishing together: the unique index keeps the first.
            if ((error as { code?: unknown } | null)?.code === "23505") {
              throw new Error("This Application is already connected. Reload the page to see it.");
            }
            throw error;
          });
        return created.id;
      }
      await mutationDb.updateApplicationConnection(visible.id, {
        ...account,
        ...(ownerType === "member" ? { ownerType, ownerMemberId: memberId } : {}),
        // Keep the opt-in only when the same Slack installation is renewed.
        // Choosing a different workspace/app must never publish its knowledge there.
        metadata: {
          ...(provider === "slack" &&
          visible.providerAccountId === grant.providerAccountId &&
          visible.metadata.slackAppId === grant.metadata.slackAppId
            ? { slackBot: visible.metadata.slackBot }
            : {}),
          ...grant.metadata,
        },
        status: "connected",
        error: "",
        lastConnectedAt: new Date().toISOString(),
      });
      // A reconnect clears the Alert a failed Connector call raised (#839),
      // and the Alerts page and its sidebar badge render that row, so they are
      // revalidated the way every other alert mutation does it (ADR-0005).
      await mutationDb.resolveAlertsByKey(organizationId, connectorAlertKey(visible.id));
      revalidateEntities([{ kind: "alerts" }], organizationId);
      return visible.id;
    },
  });
  await authorization.run(
    {
      organizationId,
      userId: memberId,
      actorEmail: session.email,
      role: session.role ?? "viewer",
      db: sessionDb,
      surface: "console",
    },
    undefined
  );
  return true;
}
