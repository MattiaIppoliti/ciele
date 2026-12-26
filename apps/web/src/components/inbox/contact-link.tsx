"use client";

import Link from "next/link";
import { useEffect, useState } from "react";
import { readConversationContactAction } from "@/app/(admin)/contacts/actions";

/**
 * "View contact" beside the person's name, when the Conversation has one. It
 * asks for itself and stays absent on any failure: the transcript never waits
 * for it. Mount it keyed by Conversation.
 */
export function ContactLink({ conversationId }: { conversationId: string }) {
  const [contactId, setContactId] = useState<string | null>(null);
  useEffect(() => {
    let stale = false;
    readConversationContactAction(conversationId)
      .then((result) => {
        if (!stale && result.ok) setContactId(result.value?.contactId ?? null);
      })
      .catch(() => {});
    return () => {
      stale = true;
    };
  }, [conversationId]);
  if (!contactId) return null;
  return (
    <Link href={`/contacts/${contactId}`} className="press-text shrink-0 text-sm underline underline-offset-4">
      View contact
    </Link>
  );
}
