import { Link2Off } from "lucide-react";
import { OperationError, openSharedChatOp, type SharedChat as SharedChatData } from "@ciele/ops";
import { PageCrumb } from "@/components/shell/top-bar-slots";
import { SharedChat } from "@/components/teammates/shared-chat";
import { EmptyState } from "@/components/ui/empty-state";
import { CapabilityRefusedError } from "@/lib/authz";
import { runOperation } from "@/lib/operations";

export const dynamic = "force-dynamic";

/**
 * A chat a colleague shared, read only. A link that was stopped, a deleted
 * chat, another Organization's and one that never existed are the same page, so
 * it never says which.
 */
export default async function SharedChatPage({ params }: { params: Promise<{ shareId: string }> }) {
  const { shareId } = await params;
  const chat = await open(shareId);
  return (
    <>
      <PageCrumb label="Shared chat" />
      {chat ? (
        <SharedChat chat={chat} />
      ) : (
        <EmptyState
          className="h-full justify-center"
          icon={<Link2Off size={24} />}
          title="This chat is not available"
          description="The link was turned off, the chat was deleted, or you do not have access. If you belong to more than one organization, switch to the one it was shared in."
        />
      )}
    </>
  );
}

async function open(shareId: string): Promise<SharedChatData | null> {
  try {
    return await runOperation(openSharedChatOp, { shareId });
  } catch (error) {
    const refused =
      error instanceof CapabilityRefusedError || (error instanceof OperationError && error.code === "not_found");
    if (refused) return null;
    throw error;
  }
}
