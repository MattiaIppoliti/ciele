import { createHash } from "node:crypto";
import {
  collapseNotifications,
  isConversationNotification,
  notificationEventOf,
  notificationHref,
  notificationLine,
  notificationWants,
  taskKey,
} from "@agent-hub/core";
import { joinMemberNotices, memberNoticeReader, type NotificationItem } from "@agent-hub/db";
import { sendEmail, type EmailMessage } from "./email";
import { brandMemberEmail } from "./email-layout";
import { nonRetryable } from "./job-errors";
import type { JobHandler } from "./jobs";
import { platformAppOrigin } from "./template";

/**
 * The email half of Member Notifications: `queue_member_mail`
 * (20261228133000) opens one job per moment a Member is due an email, and the
 * job sends whatever is due by then as one message. So a burst is one email,
 * and what the Member read, archived or snoozed in the meantime is in none.
 */

/** One line of the email: one notice, or several that say the same. */
export type MailLine = NotificationItem & { count: number };

const MAX_LINES = 20;

/** The mail before the Organization's look: `paragraphs` and `cta` are what the body says. */
export interface MemberMailContent {
  subject: string;
  paragraphs: string[];
  cta: { label: string; url: string };
}

/** What may follow the line. A Conversation's title is the Visitor's words, so it stays in the app. */
function detailOf(line: MailLine): string {
  if (isConversationNotification(line) || line.kind === "export_ready") return "";
  // The Alert's own line already says its title.
  return line.kind === "alert_raised" && notificationEventOf(line) !== "routine_failed" ? "" : line.subject;
}

const CTA_LABELS: Partial<Record<NotificationItem["kind"], string>> = {
  improvement_assigned: "Open the improvement",
  improvement_closed: "Open the improvement",
  alert_raised: "Open Ciele",
  export_ready: "Open the export",
  approval_requested: "Open Ciele",
};

function single(line: MailLine, url: string): MemberMailContent {
  const said = notificationLine(line, line.count);
  const actor = line.actorName ?? (line.actorTeammateId ? "A Teammate" : "Someone");
  const detail = detailOf(line);
  const label = isConversationNotification(line) ? "Open the conversation" : (CTA_LABELS[line.kind] ?? "Open the task");
  const mail = (subject: string, text: string): MemberMailContent => ({ subject, paragraphs: [text], cta: { label, url } });
  if (line.count === 1) {
    const task = line.task && line.project ? taskKey(line.project.key, line.task.seq) : null;
    const improvement = `IMP-${"improvementSeq" in line ? line.improvementSeq : ""}`;
    switch (line.kind) {
      case "assigned":
        return mail(`${task} was assigned to you: ${detail}`, `${actor} assigned ${task} ("${detail}") to you.`);
      case "conversation_mentioned":
        return mail(said, `${said} on a conversation in the Inbox.`);
      case "improvement_assigned":
        return mail(`You were assigned ${improvement}: ${detail}`, `${actor} assigned improvement ${improvement} ("${detail}") to you.`);
      case "improvement_closed":
        return mail(`${improvement} was resolved: ${detail}`, `${actor} marked improvement ${improvement} ("${detail}") as done.`);
    }
  }
  return detail ? mail(`${said}: ${detail}`, `${said} ("${detail}").`) : mail(said, `${said}.`);
}

/** One line keeps a subject of its own; several share one email. */
export function memberMailContent(lines: readonly MailLine[], recipientId: string, origin: string): MemberMailContent {
  if (lines.length === 1) {
    const line = lines[0]!;
    // An approval its reader cannot open the chat of is decided on the page.
    return single(line, `${origin}${notificationHref(line, recipientId, line.count) ?? "/notifications"}`);
  }
  const listed = lines.slice(0, MAX_LINES).map((line) => {
    const detail = detailOf(line);
    return notificationLine(line, line.count) + (detail ? `: ${detail}` : "");
  });
  if (lines.length > MAX_LINES) listed.push(`And ${lines.length - MAX_LINES} more.`);
  return {
    subject: `${lines.length} new notifications in Ciele`,
    paragraphs: listed,
    cta: { label: "Open notifications", url: `${origin}/notifications` },
  };
}

export const memberMailHandler: JobHandler = {
  async perform(record, deps) {
    const { db } = deps;
    const { organizationId } = record;
    const recipientId = record.payload.memberId;
    if (typeof recipientId !== "string") throw nonRetryable("Invalid member mail job");
    const now = new Date();
    // The database set both times: its clock may be a moment ahead of this one.
    const dueBy = Math.max(now.getTime(), Date.parse(record.nextRunAt));
    const due = (
      await db
        .table("memberNotifications")
        .list({ organizationId, recipientId, emailedAt: null }, { orderBy: "createdAt", ascending: false })
    ).filter((row) => row.emailDueAt && Date.parse(row.emailDueAt) <= dueBy);
    if (!due.length) return;
    // Every due row is settled by this run, the ones left out too: a switch
    // turned off, or a row read and later marked unread, never mails an old notice.
    const settle = () => db.markMemberNotificationsEmailed(due.map((row) => row.id), now.toISOString());

    const [reader, members, [preferences]] = await Promise.all([
      memberNoticeReader(db, organizationId, recipientId),
      db.listMembers(organizationId),
      db.table("notificationPreferences").list({ organizationId, userId: recipientId }),
    ]);
    const to = members.find((member) => member.userId === recipientId)?.email;
    const wanted = due.filter(
      (row) =>
        !row.readAt &&
        !row.archivedAt &&
        !(row.snoozedUntil && Date.parse(row.snoozedUntil) > now.getTime()) &&
        notificationWants(preferences, notificationEventOf(row), "email")
    );
    const lines = reader && to ? collapseNotifications(await joinMemberNotices(db, wanted, reader)) : [];
    if (!to || !lines.length) return settle();

    const { subject, paragraphs, cta } = memberMailContent(lines, recipientId, platformAppOrigin());
    const message: EmailMessage = { to, subject, body: `${paragraphs.join("\n")}\n\n${cta.label}: ${cta.url}` };
    // The look is optional: a brand that cannot be read never holds the mail.
    const brand = await db.getOrganizationBrand(organizationId).catch(() => null);
    // The rows are in the key, so a retry that finds one more is not taken for
    // the same message with a different body.
    const batch = createHash("sha256").update(lines.flatMap((line) => line.ids).sort().join()).digest("hex").slice(0, 16);
    const delivery = await (deps.emailTransport ?? sendEmail)(
      brandMemberEmail(message, brand, { text: paragraphs[0]!, paragraphs, cta }),
      { idempotencyKey: `${record.id}:${batch}` }
    );
    // Without a transport there is nothing to retry, and nothing to catch up on later.
    if (!delivery.delivered && delivery.reason !== "not_configured") throw new Error(`Member mail ${delivery.reason}`);
    await settle();
  },
};
