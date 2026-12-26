import { InboxClient } from "@/components/inbox/inbox-client";
import { listResponseTargetsOp, listTriageOptionsOp } from "@ciele/ops";
import { requirePageMember } from "@/lib/authz";
import { runOperation } from "@/lib/operations";
import { can } from "@/lib/rbac";
import {
  inboxQueryFromFilters,
  inboxUrlStateFromSearchParams,
  narrowToConversations,
} from "@/lib/inbox/conversation-filter";

export const dynamic = "force-dynamic";

export default async function InboxPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { organizationId, role, db, reads, session, capabilities } = await requirePageMember();
  const access = { role, capabilities };
  const params = await searchParams;
  const requested =
    typeof params.conversation === "string" ? params.conversation : null;
  // The filters and search a shared link carries, so the first page the server
  // reads is already the filtered one rather than a default the client redoes.
  const { q, ...initialFilters } = inboxUrlStateFromSearchParams(params);
  const filterQuery = inboxQueryFromFilters(
    { ...initialFilters, search: q },
    { limit: 50 },
    session.userId,
  );
  const initialQuery =
    initialFilters.target === "late"
      ? narrowToConversations(
          filterQuery,
          (await runOperation(listResponseTargetsOp, { late: true })).map((target) => target.conversationId),
        )
      : filterQuery;

  const [page, requestedPage, assistants, triageOptions] = await Promise.all([
    db.getInboxPage(organizationId, initialQuery),
    requested
      ? db.getInboxPage(organizationId, {
          conversationIds: [requested],
          staff: "include",
          limit: 1,
        })
      : null,
    reads.assistantShellSummaries(),
    // Names for the assignees and Labels in the list. The Inbox opens without them.
    runOperation(listTriageOptionsOp, { assistantIds: [] }).catch(() => undefined),
  ]);
  const requestedConversation = requestedPage?.conversations[0];
  const conversations = requestedConversation
    ? [
        requestedConversation,
        ...page.conversations.filter((row) => row.id !== requestedConversation.id),
      ]
    : page.conversations;

  return (
    <InboxClient
      initialPage={{ ...page, conversations }}
      initialFilters={initialFilters}
      initialSearch={q}
      assistants={assistants.map((a) => ({ id: a.id, title: a.title }))}
      canEdit={can(access, "inbox:triage")}
      canViewReasoning={can(access, "inbox:reasoning")}
      // Legal hold suspends a committed deletion; same rung as the retention
      // setting it overrides (#801, CYB-12).
      canManageRetention={can(access, "inbox:legalHold")}
      canOperate={can(access, "inbox:operate")}
      currentUserId={session.userId}
      initialTriageOptions={triageOptions}
      canCreateTasks={can(access, "projects:edit")}
      canCreateLabels={can(access, "projects:edit")}
    />
  );
}
