"use client";

import { useEffect, useState } from "react";
import { Mail, Paperclip } from "lucide-react";
import type { StoredMessage } from "@agent-hub/core";
import { Badge, Button } from "@agent-hub/ui";
import { readConversationEmailsAction, resendEmailAction } from "@/app/(admin)/inbox/email-actions";
import { RollInText } from "@/components/motion/roll-in-text";
import { emailConfirmed, filesExpired, replyStatus, senderLine, type ReadEmails } from "@/lib/inbox/email";
import { startPolling } from "@/lib/poll-loop";
import { toast } from "@/lib/toast";
import { attempt } from "@/lib/work/attempt";
import { formatBytes } from "@/lib/work/files";

/** Often enough to see that a reply bounced. */
const REFRESH_MS = 30_000;

type Props =
  | { view: "mark" }
  | {
      view: "sender";
      conversationId: string;
      /** Raised by every new message, to read its email at once. */
      messageCount: number;
      emails: ReadEmails | null;
      /** A stable setter. */
      onRead: (read: ReadEmails) => void;
    }
  | {
      view: "message";
      message: StoredMessage;
      emails: ReadEmails | null;
      /** The viewer holds the Conversation, so may send a reply again. */
      mine: boolean;
      onRead: (read: ReadEmails) => void;
    };

/** What the Inbox adds to a Conversation that came by email. One component, so the page loads it once and late. */
export function EmailPart(props: Props) {
  if (props.view === "mark") {
    return (
      <>
        <Mail aria-hidden className="mr-1 inline size-3 align-[-1px]" />
        <span className="sr-only">Email: </span>
      </>
    );
  }
  return props.view === "sender" ? <Sender {...props} /> : <EmailOfMessage {...props} />;
}

function Sender({ conversationId, messageCount, emails, onRead }: Extract<Props, { view: "sender" }>) {
  const [failed, setFailed] = useState(false);
  useEffect(
    () =>
      startPolling(async (signal) => {
        if (document.visibilityState === "hidden") return REFRESH_MS;
        const read = await readConversationEmailsAction(conversationId).catch(() => null);
        if (signal.aborted) return null;
        setFailed(!read);
        if (read) onRead(read);
        return REFRESH_MS;
      }),
    [conversationId, messageCount, onRead]
  );
  if (emails?.conversationId !== conversationId) {
    return failed ? "Could not load the details of this email." : "Email";
  }
  return senderLine(emails) || "Email";
}

function EmailOfMessage({ message, emails, mine, onRead }: Extract<Props, { view: "message" }>) {
  const [quoted, setQuoted] = useState(false);
  const [sending, setSending] = useState(false);
  if (!emails || emails.conversationId !== message.conversationId) return null;

  if (message.role === "operator") {
    const status = replyStatus(emails, message);
    if (!status) return null;
    async function sendAgain() {
      setSending(true);
      const result = await attempt(() => resendEmailAction(message.id));
      const read = await readConversationEmailsAction(message.conversationId).catch(() => null);
      setSending(false);
      if (read) onRead(read);
      if (!result.ok) toast.error(result.error);
      else if (result.emailStatus === "failed") toast.error("The reply was not sent. Try again in a few minutes.");
    }
    return (
      <div role="status" className="text-muted-foreground flex min-h-6 flex-wrap items-center gap-2 text-xs">
        <RollInText text={sending ? "Sending…" : status.text} />
        {status.retry === "yes" && mine && emails.canSend && (
          <Button variant="outline" size="xs" type="button" disabled={sending} onClick={() => void sendAgain()}>
            Try again
          </Button>
        )}
        {status.retry === "late" && <span>Too late to try again. Write a new reply.</span>}
      </div>
    );
  }

  const email = emails.emails.find((row) => row.id === message.id);
  if (!email || (!email.automatic && !email.quotedText && email.attachments.length === 0)) return null;
  const expired = filesExpired(email, emails.readAt);
  return (
    <div className="mt-1 flex max-w-[75%] flex-col items-end gap-1.5 text-xs">
      {email.automatic && <Badge variant="outline">Automatic email</Badge>}
      {email.attachments.length > 0 && (
        <>
          <ul aria-label="Files" className="flex flex-col items-end gap-1">
            {email.attachments.map((file) => {
              const label = (
                <>
                  <Paperclip aria-hidden className="size-3 shrink-0" />
                  <span className="min-w-0 truncate">{file.name}</span>
                  <span className="text-muted-foreground shrink-0">{formatBytes(file.size)}</span>
                </>
              );
              return (
                <li key={file.id} className="flex max-w-full">
                  {expired ? (
                    <span className="text-muted-foreground flex max-w-full items-center gap-1.5">{label}</span>
                  ) : (
                    <a
                      href={`/api/inbox/emails/${encodeURIComponent(message.id)}/files/${encodeURIComponent(file.id)}`}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="press-text flex max-w-full items-center gap-1.5 underline underline-offset-4"
                    >
                      {label}
                    </a>
                  )}
                </li>
              );
            })}
          </ul>
          {expired ? (
            <p className="text-muted-foreground">
              {email.attachments.length === 1 ? "This file is" : "These files are"} no longer available. Email files
              are kept for 30 days.
            </p>
          ) : (
            !emailConfirmed(email) && (
              <p className="text-muted-foreground">
                {email.attachments.length === 1 ? "This file comes" : "These files come"} from an unverified sender.
              </p>
            )
          )}
        </>
      )}
      {email.quotedText && (
        <>
          <Button variant="ghost" size="xs" type="button" aria-expanded={quoted} onClick={() => setQuoted(!quoted)}>
            <RollInText text={quoted ? "Hide quoted text" : "Show quoted text"} />
          </Button>
          {quoted && (
            <div className="text-muted-foreground w-full rounded-xl border px-3 py-2 text-left whitespace-pre-wrap [overflow-wrap:anywhere]">
              {email.quotedText}
            </div>
          )}
        </>
      )}
    </div>
  );
}
