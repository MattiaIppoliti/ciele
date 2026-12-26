import { getContactOp, listContactConversationsOp, listContactNotesOp } from "@ciele/ops";
import { ContactPage } from "@/components/contacts/contact-page";
import { PageCrumb } from "@/components/shell/top-bar-slots";
import { contactName } from "@/lib/contacts";
import { runPageOperation } from "@/lib/operations";

export const dynamic = "force-dynamic";

export default async function ContactDetailPage({ params }: { params: Promise<{ contactId: string }> }) {
  const { contactId } = await params;
  const [detail, conversations, notes] = await Promise.all([
    runPageOperation(getContactOp, { id: contactId }),
    runPageOperation(listContactConversationsOp, { id: contactId }),
    runPageOperation(listContactNotesOp, { contactId }),
  ]);
  return (
    <>
      <PageCrumb label={contactName(detail.contact)} />
      <ContactPage
        detail={detail}
        notes={notes}
        conversations={conversations.map((row) => ({
          id: row.id,
          title: row.title,
          assistantTitle: row.assistantTitle,
          updatedAt: row.updatedAt,
          rating: row.metadata.csatScore ?? null,
          escalated: row.metadata.escalated === true,
        }))}
      />
    </>
  );
}
