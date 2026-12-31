import { z } from "zod";
import type {
  MemberNotification,
  MemberNotificationKind,
  NotificationChannel,
  NotificationChannels,
  NotificationEvent,
  NotificationPreferences,
} from "@agent-hub/core";
import { MEMBER_NOTIFICATION_KINDS, NOTIFICATION_EVENTS, collapseNotifications, notificationWants } from "@agent-hub/core";
import { joinMemberNotices, openMemberNotices, type NoticeReader, type NotificationItem } from "@agent-hub/db";
import { reportError } from "@agent-hub/diagnostics";
import type { ConversationAssignment } from "./conversation-triage";
import { OperationError, authorizeOperation, contextAllows, defineOperation, type OperationContext } from "./operation";
import { workId as id } from "./work-schemas";

export type { NotificationItem, WorkNotificationItem } from "@agent-hub/db";

/**
 * A Member's own notifications (#1048). Every read and write here derives the
 * recipient from the context and takes none as input: there is no shape of call
 * that reads somebody else's, which is also what the RLS policy says.
 */

function me(ctx: OperationContext): string {
  if (!ctx.userId) throw new OperationError("invalid_input", "Notifications belong to a Member.");
  return ctx.userId;
}

/** In the list: not archived, and not snoozed past now. A snooze that has passed needs no job to undo it. */
function inTriage(row: MemberNotification, now = Date.now()): boolean {
  return !row.archivedAt && !(row.snoozedUntil && Date.parse(row.snoozedUntil) > now);
}

/**
 * Every notification of the caller that belongs in the app, newest first.
 * Unbounded on purpose: the retention sweep keeps a recipient to 90 days of
 * rows, and a cap here once made "mark all read" and the badge skip whatever
 * fell past it. A row its Member wants by email only stays out of every read,
 * and of "mark all read", which would take its email with it.
 */
async function recipientRows(ctx: OperationContext, filter: Partial<MemberNotification> = {}): Promise<MemberNotification[]> {
  const rows = await ctx.db
    .table("memberNotifications")
    .list({ organizationId: ctx.organizationId, recipientId: me(ctx), ...filter }, { orderBy: "createdAt", ascending: false });
  // Absent one migration behind (20261228133000): shown.
  return rows.filter((row) => row.inApp !== false);
}

/** The caller, as the join asks what they may open now. */
function readerOf(ctx: OperationContext): NoticeReader {
  return {
    organizationId: ctx.organizationId,
    userId: me(ctx),
    role: ctx.role,
    can: (capability) => contextAllows(ctx, capability),
    canOnAssistant: async (assistantId, capability) =>
      (await authorizeOperation(ctx, { name: "inbox.open", capability, assistant: () => assistantId }, {})).allowed,
  };
}

/** The caller's rows among `ids`, read by id; anybody else's id simply matches nothing. */
async function mine(ctx: OperationContext, ids: readonly string[]): Promise<MemberNotification[]> {
  const recipientId = me(ctx);
  const rows = await Promise.all([...new Set(ids)].map((rowId) => ctx.db.table("memberNotifications").get(rowId)));
  return rows.filter(
    (row): row is MemberNotification =>
      !!row && row.recipientId === recipientId && row.organizationId === ctx.organizationId
  );
}

export const listMemberNotificationsOp = defineOperation({
  name: "notifications.list",
  capability: "member",
  effect: "read",
  agents: "offered",
  input: z.object({
    kinds: z.array(z.enum(MEMBER_NOTIFICATION_KINDS)).optional(),
    unreadOnly: z.boolean().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  }),
  entities: () => [],
  run: async (ctx, input): Promise<MemberNotification[]> => {
    const kinds = input.kinds ? new Set<MemberNotificationKind>(input.kinds) : null;
    const now = Date.now();
    return (await recipientRows(ctx))
      .filter((row) => inTriage(row, now) && (!kinds || kinds.has(row.kind)) && (!input.unreadOnly || !row.readAt))
      .slice(0, input.limit ?? 200);
  },
});

export const countUnreadNotificationsOp = defineOperation({
  name: "notifications.unreadCount",
  capability: "member",
  effect: "read",
  agents: "offered",
  input: z.object({}),
  entities: () => [],
  // Exactly the unread lines the Notifications page can show, or the badge holds
  // a number nothing on the page can clear: counted from the rows, because a
  // snooze hides until a moment (no equality filter says that), a target the
  // reader can no longer open leaves the page, and rows that say the same thing
  // are one line there.
  run: async (ctx): Promise<number> => {
    if (!ctx.userId) return 0;
    const now = Date.now();
    const shown = (await recipientRows(ctx, { readAt: null })).filter((row) => inTriage(row, now));
    return collapseNotifications((await openMemberNotices(ctx.db, shown, readerOf(ctx))).rows).length;
  },
});

export const notificationPulseOp = defineOperation({
  name: "notifications.pulse",
  capability: "member",
  effect: "read",
  agents: { withheld: "It is what an open console asks once a minute and says nothing by itself." },
  input: z.object({}),
  entities: () => [],
  // Asked once a minute by every open console, so it reads a handful of rows and
  // joins nothing: a new id is what tells the page to read again.
  run: async (ctx): Promise<{ newestId: string | null }> => {
    if (!ctx.userId) return { newestId: null };
    const rows = await ctx.db
      .table("memberNotifications")
      .list({ organizationId: ctx.organizationId, recipientId: me(ctx) }, { orderBy: "createdAt", ascending: false, limit: 20 });
    return { newestId: rows.find((row) => row.inApp !== false)?.id ?? null };
  },
});

/** Marks some (or all) of the caller's notifications read or unread. */
export const markNotificationsOp = defineOperation({
  name: "notifications.mark",
  capability: "member",
  effect: "write",
  agents: "offered",
  input: z.object({ ids: z.array(id).max(500).optional(), all: z.boolean().optional(), read: z.boolean() }),
  entities: () => [{ kind: "myNotifications" as const }],
  run: async (ctx, input): Promise<number> => {
    const wanted = input.all ? await recipientRows(ctx) : await mine(ctx, input.ids ?? []);
    const readAt = input.read ? new Date().toISOString() : null;
    let changed = 0;
    for (const row of wanted) {
      if (Boolean(row.readAt) === input.read) continue;
      await ctx.db.table("memberNotifications").update(row.id, { readAt });
      changed += 1;
    }
    return changed;
  },
});

/** Archives the caller's notifications, or brings them back (the undo). */
export const archiveNotificationsOp = defineOperation({
  name: "notifications.archive",
  capability: "member",
  effect: "write",
  agents: "offered",
  input: z.object({ ids: z.array(id).min(1).max(500), archived: z.boolean() }),
  entities: () => [{ kind: "myNotifications" as const }],
  run: async (ctx, input): Promise<number> => {
    const archivedAt = input.archived ? new Date().toISOString() : null;
    const rows = await mine(ctx, input.ids);
    for (const row of rows) await ctx.db.table("memberNotifications").update(row.id, { archivedAt });
    return rows.length;
  },
});

/** Hides the caller's notifications until `until`, or wakes them now with null. */
export const snoozeNotificationsOp = defineOperation({
  name: "notifications.snooze",
  capability: "member",
  effect: "write",
  agents: "offered",
  input: z.object({ ids: z.array(id).min(1).max(500), until: z.string().datetime().nullable() }),
  entities: () => [{ kind: "myNotifications" as const }],
  run: async (ctx, input): Promise<number> => {
    const rows = await mine(ctx, input.ids);
    for (const row of rows) await ctx.db.table("memberNotifications").update(row.id, { snoozedUntil: input.until });
    return rows.length;
  },
});

/** Deletes the caller's notifications for good; the Task and its comments are untouched. */
export const deleteNotificationsOp = defineOperation({
  name: "notifications.delete",
  capability: "member",
  effect: "consequential",
  agents: "offered",
  input: z.object({ ids: z.array(id).min(1).max(500) }),
  entities: () => [{ kind: "myNotifications" as const }],
  run: async (ctx, input): Promise<number> => {
    const rows = await mine(ctx, input.ids);
    for (const row of rows) await ctx.db.table("memberNotifications").delete(row.id);
    return rows.length;
  },
});

/** Every event with both of its switches resolved, and how email is delivered. */
export interface ResolvedNotificationPreferences {
  channels: Record<NotificationEvent, Record<NotificationChannel, boolean>>;
  emailCadence: "now" | "daily";
}

function resolved(row: NotificationPreferences | null): ResolvedNotificationPreferences {
  return {
    channels: Object.fromEntries(
      NOTIFICATION_EVENTS.map(({ key }) => [
        key,
        { inApp: notificationWants(row, key, "inApp"), email: notificationWants(row, key, "email") },
      ])
    ) as ResolvedNotificationPreferences["channels"],
    emailCadence: row?.emailCadence ?? "now",
  };
}

async function preferencesRow(ctx: OperationContext): Promise<NotificationPreferences | null> {
  const [row] = await ctx.db
    .table("notificationPreferences")
    .list({ organizationId: ctx.organizationId, userId: me(ctx) });
  return row ?? null;
}

export const getNotificationPreferencesOp = defineOperation({
  name: "notifications.preferences.get",
  capability: "member",
  effect: "read",
  agents: "offered",
  input: z.object({}),
  entities: () => [],
  run: async (ctx): Promise<ResolvedNotificationPreferences> => resolved(await preferencesRow(ctx)),
});

const eventKeys = NOTIFICATION_EVENTS.map((event) => event.key) as [NotificationEvent, ...NotificationEvent[]];

/** One switch, or how email is delivered. A change applies to new events only. */
export const setNotificationPreferencesOp = defineOperation({
  name: "notifications.preferences.set",
  capability: "member",
  effect: "write",
  agents: "offered",
  input: z.union([
    z.object({ event: z.enum(eventKeys), channel: z.enum(["inApp", "email"]), on: z.boolean() }).strict(),
    z.object({ emailCadence: z.enum(["now", "daily"]) }).strict(),
  ]),
  entities: () => [{ kind: "myNotifications" as const }],
  run: async (ctx, input): Promise<ResolvedNotificationPreferences> => {
    const row = await preferencesRow(ctx);
    const unavailable = () =>
      new OperationError("invalid_input", "This is not available yet. Try again in a few minutes.");
    let patch: Pick<NotificationPreferences, "channels" | "emailCadence">;
    if ("event" in input) {
      const { event, channel, on } = input;
      if (channel === "inApp" && !on && NOTIFICATION_EVENTS.some((info) => info.key === event && info.locked)) {
        throw new OperationError("invalid_input", "Set yourself to Away to stop these.");
      }
      const channels: NotificationChannels = { ...row?.channels };
      channels[event] = { ...channels[event], [channel === "inApp" ? "in_app" : "email"]: on };
      patch = { channels };
    } else patch = { emailCadence: input.emailCadence };
    const table = ctx.db.table("notificationPreferences");
    try {
      return resolved(
        row
          ? await table.update(row.id, patch)
          : await table.insert({ organizationId: ctx.organizationId, userId: me(ctx), channels: {}, ...patch })
      );
    } catch (error) {
      // PostgREST and Postgres for "no such column": one migration behind.
      if (["PGRST204", "42703"].includes((error as { code?: string }).code ?? "")) throw unavailable();
      throw error;
    }
  },
});

/**
 * Tells each Member who was just assigned a Conversation, never the one who did
 * the assigning. The assignment is saved by then, so this never fails it.
 */
export async function raiseConversationAssignments(
  ctx: OperationContext,
  assignments: readonly ConversationAssignment[]
): Promise<void> {
  const rows = assignments.flatMap(({ conversationId, toMemberId }) =>
    toMemberId && toMemberId !== ctx.userId
      ? [
          {
            organizationId: ctx.organizationId,
            recipientId: toMemberId,
            kind: "conversation_given" as const,
            conversationId,
            projectId: null,
            taskId: null,
            actorMemberId: ctx.userId || null,
            actorTeammateId: ctx.teammate?.id ?? null,
          },
        ]
      : []
  );
  if (!rows.length) return;
  try {
    if (ctx.ports?.workLog) return await ctx.ports.workLog.notify(rows);
    for (const row of rows) await ctx.db.table("memberNotifications").insert(row);
  } catch (error) {
    reportError("notifications.assignments", error, { organizationId: ctx.organizationId });
  }
}

/**
 * The Notifications page's read: the caller's rows with what they point at
 * joined, so a renamed Task never shows a stale title. A row whose target the
 * caller can no longer open is left out rather than leaked.
 */
export const notificationTriageOp = defineOperation({
  name: "notifications.triage",
  capability: "member",
  effect: "read",
  agents: "offered",
  input: z.object({
    unreadOnly: z.boolean().optional(),
    limit: z.number().int().min(1).max(500).optional(),
  }),
  entities: () => [],
  run: async (ctx, input): Promise<NotificationItem[]> => {
    if (!ctx.userId) return [];
    const now = Date.now();
    const wanted = (await recipientRows(ctx))
      .filter((row) => inTriage(row, now) && (!input.unreadOnly || !row.readAt))
      .slice(0, input.limit ?? 200);
    return joinMemberNotices(ctx.db, wanted, readerOf(ctx));
  },
});
