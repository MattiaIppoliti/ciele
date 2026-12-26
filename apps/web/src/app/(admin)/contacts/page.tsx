import { listContactsOp } from "@ciele/ops";
import { ContactsList } from "@/components/contacts/contacts-list";
import { runPageOperation } from "@/lib/operations";

export const dynamic = "force-dynamic";

export default async function ContactsPage() {
  return <ContactsList initialPage={await runPageOperation(listContactsOp, {})} />;
}
