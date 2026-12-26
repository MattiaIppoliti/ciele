import type {
  Alert,
  Capability,
  Conversation,
  MemberNotification,
  NotificationLineItem,
  NotificationTarget,
  NotificationApproval,
  Project,
  Role,
  Task,
  TaskComment,
  WorkMemberNotification,
} from "@agent-hub/core";
import {
  canReadProject,
  effectiveAssistantCapabilities,
  heldCapabilities,
  isConversationNotification,
  isWorkNotification,
  memberDisplayName,
  mentionTokensToText,
} from "@agent-hub/core";
import type { Db } from "./types";

/**
 * A Member's notices with what they point at, for the Notifications page, the
 * corner cards and the email job alike. Here because all three need it and it
 * takes a `Db`: the runtime cannot import the operations layer.
 */

/**
 * The Members who hold a Capability on one Assistant: their Organization Role,
 * replaced by their row on that Assistant or by its absence for a Member
 * limited to selected Assistants (ADR-0028).
 *
 * `db` has to see everybody's Assistant access. Those rows are readable by
 * Admins and by each Member for their own, so on a Member's RLS session a
 * colleague's Denied row is invisible and they would count as allowed. An
 * operation calls `membersWhoCan` instead, which goes through the host's port.
 */
export async function listMembersWhoCan(
  db: Pick<Db, "getAssistant" | "listMembers" | "listOrgRoles" | "listAssistantAccess">,
  organizationId: string,
  assistantId: string,
  capability: Capability
): Promise<string[]> {
  const assistant = await db.getAssistant(assistantId);
  if (assistant?.organizationId !== organizationId) return [];
  const [members, roles, access] = await Promise.all([
    db.listMembers(organizationId),
    db.listOrgRoles(organizationId),
    db.listAssistantAccess(assistantId),
  ]);
  const capabilitiesOf = (roleId: string | null | undefined) =>
    roles.find((role) => role.id === roleId)?.capabilities ?? null;
  const overrides = new Map(access.map((row) => [row.userId, row]));
  return members
    .filter((member) => {
      const row = overrides.get(member.userId);
      return effectiveAssistantCapabilities({
        base: heldCapabilities({ role: member.role, capabilities: capabilitiesOf(member.roleId) }),
        isOwner: member.role === "owner",
        scope: member.assistantScope ?? "all",
        override: row ? { role: row.role, capabilities: capabilitiesOf(row.roleId) } : null,
      }).includes(capability);
    })
    .map((member) => member.userId);
}

/** Who reads the notices, and what they may open now. */
export interface NoticeReader {
  organizationId: string;
  userId: string;
  role: Role | null;
  /** Organization-level Capabilities. */
  can(capability: Capability): boolean;
  canOnAssistant(assistantId: string, capability: Capability): Promise<boolean>;
}

/** A Member as the email job reads for them, on the system Db. */
export async function memberNoticeReader(db: Db, organizationId: string, userId: string): Promise<NoticeReader | null> {
  const [members, roles] = await Promise.all([db.listMembers(organizationId), db.listOrgRoles(organizationId)]);
  const member = members.find((row) => row.userId === userId);
  if (!member) return null;
  const capabilities = heldCapabilities({
    role: member.role,
    capabilities: roles.find((role) => role.id === member.roleId)?.capabilities ?? null,
  });
  return {
    organizationId,
    userId,
    role: member.role,
    can: (capability) => capabilities.includes(capability),
    canOnAssistant: async (assistantId, capability) =>
      (await listMembersWhoCan(db, organizationId, assistantId, capability)).includes(userId),
  };
}

/** A notification with what the page draws beside it, joined at read time (#1048). */
export interface WorkNotificationItem extends WorkMemberNotification {
  task: Pick<Task, "id" | "projectId" | "parentId" | "seq" | "title" | "status" | "priority" | "assigneeMemberId" | "dueDate">;
  project: Pick<Project, "id" | "key" | "name" | "color" | "icon">;
  /** The comment's words as plain text, or null for a deleted comment and the kinds without one. */
  excerpt: string | null;
  /** Who did it, by their current name; null for a departed Member or a Teammate the reader cannot see. */
  actorName: string | null;
  /** The second line. */
  subject: string;
}

export type NoticeItem = Exclude<MemberNotification, WorkMemberNotification> &
  Omit<NotificationTarget, "kind"> &
  Pick<NotificationLineItem, "improvementSeq" | "targetKind"> & {
    task: null;
    project: null;
    /** Always null: Ciele AI may run this read, and an Internal Note's words are not for a model. */
    excerpt: null;
    actorName: string | null;
    /** The second line: a Conversation's or an Improvement's title, an action's label, an export's name. */
    subject: string;
    conversation?: { id: string; title: string };
    approval?: NotificationApproval;
    routineTeammateId?: string | null;
    /** Sets the tone of an Alert's corner card. */
    alertType?: Alert["type"];
  };

export type NotificationItem = WorkNotificationItem | NoticeItem;

interface OpenNotices {
  rows: MemberNotification[];
  projects: Map<string, Project>;
  conversations: Map<string, Conversation>;
}

/**
 * The rows whose target the reader can still open. A Member who lost a Project,
 * an Assistant or a Capability keeps the row, and it leaves the page, the badge
 * and the email.
 */
export async function openMemberNotices(
  db: Db,
  rows: readonly MemberNotification[],
  reader: NoticeReader
): Promise<OpenNotices> {
  const { organizationId } = reader;
  const conversationIds = [...new Set(rows.flatMap((row) => (isConversationNotification(row) ? [row.conversationId] : [])))];
  const byAssistant = new Map<string, Promise<boolean>>();
  const mayOpen = async (assistantId: string) =>
    (await db.getAssistant(assistantId))?.organizationId === organizationId &&
    reader.canOnAssistant(assistantId, "inbox:view");
  const [projects, seats, found] = await Promise.all([
    rows.some(isWorkNotification) ? db.table("projects").list({ organizationId }) : [],
    rows.some(isWorkNotification) ? db.table("projectMembers").list({ organizationId }) : [],
    Promise.all(
      conversationIds.map(async (id) => {
        const conversation = await db.getConversation(id);
        if (!conversation?.assistantId) return null;
        const allowed = byAssistant.get(conversation.assistantId) ?? mayOpen(conversation.assistantId);
        byAssistant.set(conversation.assistantId, allowed);
        return (await allowed) ? conversation : null;
      })
    ),
  ]);
  const seated = new Map<string, string[]>();
  for (const seat of seats) seated.set(seat.projectId, [...(seated.get(seat.projectId) ?? []), seat.userId]);
  const readable = new Map(
    projects
      .filter((project) => canReadProject(project, seated.get(project.id) ?? [], reader))
      .map((project) => [project.id, project] as const)
  );
  const conversations = new Map(found.flatMap((row) => (row ? [[row.id, row] as const] : [])));
  const opens = (row: MemberNotification): boolean => {
    if (isWorkNotification(row)) return readable.has(row.projectId);
    if (isConversationNotification(row)) return conversations.has(row.conversationId);
    if (row.kind === "alert_raised") return reader.can("alerts:view");
    if (row.kind === "export_ready") return reader.can("insights:view");
    // Whoever is asked to approve may, whatever their Role.
    return row.kind === "approval_requested" || reader.can("improvements:view");
  };
  return { rows: rows.filter(opens), projects: readable, conversations };
}

const byId = <T extends { id: string }>(rows: readonly (T | null)[]) =>
  new Map(rows.flatMap((row) => (row ? [[row.id, row] as const] : [])));

/** The open rows with their targets joined, in the order given. */
export async function joinMemberNotices(
  db: Db,
  rows: readonly MemberNotification[],
  reader: NoticeReader
): Promise<NotificationItem[]> {
  if (!rows.length) return [];
  const { organizationId } = reader;
  const open = await openMemberNotices(db, rows, reader);
  const distinct = (pick: (row: MemberNotification) => string | null | undefined) => [
    ...new Set(open.rows.flatMap((row) => pick(row) ?? [])),
  ];
  const load = async <T extends { id: string }>(
    pick: (row: MemberNotification) => string | null | undefined,
    get: (id: string) => Promise<T | null>
  ) => byId(await Promise.all(distinct(pick).map(get)));
  const targetOf = (key: keyof NotificationTarget) => (row: MemberNotification) =>
    (row as NotificationTarget)[key] as string | null | undefined;

  const clocked = open.rows.flatMap((row) => (isConversationNotification(row) && row.responseTargetId ? [row.conversationId] : []));
  const [tasks, members, comments, teammates, improvements, alerts, approvals, jobs, clocks] = await Promise.all([
    open.rows.some(isWorkNotification) ? db.table("tasks").list({ organizationId }).then(byId) : new Map<string, Task>(),
    db.listMembers(organizationId),
    load<TaskComment>((row) => row.commentId, (id) => db.table("taskComments").get(id)),
    load((row) => row.actorTeammateId, (id) => db.table("teammates").get(id)),
    load(targetOf("improvementId"), (id) => db.getImprovement(id)),
    distinct(targetOf("alertId")).length ? db.listAlerts(organizationId).then(byId) : null,
    load(targetOf("approvalId"), (id) => db.table("actionApprovals").get(id)),
    load(targetOf("exportJobId"), (id) => db.getExportJob(id)),
    clocked.length ? db.listResponseTargets(organizationId, { conversationIds: [...new Set(clocked)] }).then(byId) : null,
  ]);
  const routineOf = (alertId: string) => {
    const key = alerts?.get(alertId)?.sourceKey;
    return key?.startsWith("routine:") ? key.slice("routine:".length) : null;
  };
  const routines = await load(
    (row) => (row.kind === "alert_raised" && row.event === "routine_failed" ? routineOf(row.alertId) : null),
    (id) => db.table("teammateRoutines").get(id)
  );
  const names = new Map(members.map((member) => [member.userId, memberDisplayName(member)]));
  const own = <T extends { organizationId: string }>(row: T | undefined) =>
    row?.organizationId === organizationId ? row : undefined;

  return open.rows.flatMap((row): NotificationItem[] => {
    const teammate = own(teammates.get(row.actorTeammateId ?? ""));
    // The Teammate that acted, not the Member who invoked it.
    const actorName = row.actorTeammateId
      ? (teammate?.name ?? null)
      : row.actorMemberId
        ? (names.get(row.actorMemberId) ?? null)
        : null;
    const shared = { task: null, project: null, excerpt: null, actorName };
    if (isWorkNotification(row)) {
      const project = open.projects.get(row.projectId);
      const task = tasks.get(row.taskId);
      if (!project || !task) return [];
      const comment = row.commentId ? comments.get(row.commentId) : undefined;
      return [
        {
          ...row,
          task: {
            id: task.id,
            projectId: task.projectId,
            parentId: task.parentId,
            seq: task.seq,
            title: task.title,
            status: task.status,
            priority: task.priority,
            assigneeMemberId: task.assigneeMemberId,
            dueDate: task.dueDate,
          },
          project: { id: project.id, key: project.key, name: project.name, color: project.color, icon: project.icon },
          excerpt: comment && !comment.deletedAt ? mentionTokensToText(comment.body) : null,
          actorName,
          subject: task.title,
        },
      ];
    }
    if (isConversationNotification(row)) {
      const conversation = open.conversations.get(row.conversationId)!;
      const title = conversation.title ?? (row.kind === "conversation_assigned" ? "Waiting Visitor" : "Conversation");
      const clock = row.responseTargetId ? clocks?.get(row.responseTargetId) : undefined;
      return [{ ...row, ...shared, conversation: { id: conversation.id, title }, subject: title, targetKind: clock?.kind }];
    }
    if (row.kind === "alert_raised") {
      const alert = alerts?.get(row.alertId);
      if (!alert) return [];
      const routine = own(routines.get(routineOf(alert.id) ?? ""));
      return [{ ...row, ...shared, subject: alert.title, alertType: alert.type, routineTeammateId: routine?.teammateId ?? null }];
    }
    if (row.kind === "approval_requested") {
      const approval = own(approvals.get(row.approvalId));
      if (!approval) return [];
      return [
        {
          ...row,
          ...shared,
          subject: approval.label,
          approval: {
            status: approval.status,
            decidedByName: approval.decidedByName,
            expiresAt: approval.expiresAt,
            requestedBy: approval.requestedBy,
            conversationId: approval.conversationId,
            channelId: approval.channelId ?? null,
            teammateId: approval.teammateId,
            ran: approval.executedAt !== null,
            remote: approval.operation.startsWith("mcp."),
          },
        },
      ];
    }
    if (row.kind === "export_ready") {
      const job = own(jobs.get(row.exportJobId));
      if (!job) return [];
      return [{ ...row, ...shared, subject: typeof job.params.name === "string" ? job.params.name : "Export" }];
    }
    const improvement = own(improvements.get(row.improvementId));
    if (!improvement) return [];
    return [{ ...row, ...shared, subject: improvement.title, improvementSeq: improvement.seq }];
  });
}
