import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type {
  AiUsageStage,
  ConversationTriagePatch,
  InboxQuery,
  TurnTimings,
  ExportJobFormat,
  ExportJobKind,
  FlowCondition,
  UsageOperation,
  UsageSurface,
} from "@agent-hub/core";
import {
  ASSISTANT_GOAL_CAP,
  BUILTIN_ROLE_KEYS,
  CAPABILITIES,
  builtinRoleDefaults,
  IMPROVEMENT_STATUS_VALUES,
  MEMORIES_PER_SUBJECT_CAP,
  OUTBOUND_WEBHOOK_EXAMPLES,
  TRASH_DAYS,
  type TrashKind,
  trashDaysLeft,
  type FlowEventType,
  type FlowEvent,
  OUTBOUND_WEBHOOK_EVENTS,
  isOutboundWebhookEvent,
  isOutboundWebhookEventType,
  memberDisplayName,
  USAGE_OPERATIONS,
  USAGE_SURFACES,
  apiKeySecretHint,
  defaultChannelAvailability,
  sourceUsage,
  latencyBucketOf,
  buildPublicationConfig,
  generateApiKeySecret,
  hashApiKeySecret,
  mentionToken,
  notificationWants,
  shortId,
} from "@agent-hub/core";
import { OrgPinnedDbError, createOrgPinnedDb } from "./org-pinned";
import { TRASH_GONE, TRASH_HELD } from "./trash";
import type { Db } from "./types";

/**
 * Db contract tests: interface-level behavior every Db adapter must share.
 * The suite is written against a context factory so the same expectations can
 * run over the Supabase adapter (with a test database); that is what makes it
 * a contract and what catches mockâ†”supabase drift. Semantics pinned here are
 * the drift-prone ones: creation defaults, patch semantics, cascades,
 * per-org counters, Publication versioning, metadata merge, lexical search.
 */

/** A fresh Project key (#1046): unique per Organization, and tests share one. */
function projectKey(): string {
  return `K${Math.random().toString(36).slice(2, 6).toUpperCase().padEnd(4, "X")}`;
}

/**
 * Everything adapter-specific the suite needs. Ids must be well-formed for the
 * adapter's key types (the mock uses opaque strings; Supabase org/user keys
 * are uuids), so no case may hardcode a literal id.
 */
export interface DbContractContext {
  db: Db;
  /** Privileged runtime adapter for internal claim/lease/budget RPCs. */
  systemDb?: Db;
  /** The organization every org-scoped call runs against; the caller is an owner-role member of it. */
  organizationId: string;
  /** The organization's name at setup time (asserted untouched by partial patches). */
  organizationName: string;
  /** The caller's user id (stamped into createdBy-style fields). */
  userId: string;
  /** Well-formed for the adapter's org key type, but matching no organization. */
  missingOrganizationId: string;
  /**
   * A different organization whose rows must never surface in
   * `organizationId`-scoped reads. Adapters with referential integrity should
   * seed it for real; the mock only needs a non-matching id.
   */
  foreignOrganizationId: string;
  /** Existing Assistant owned by `foreignOrganizationId`. */
  foreignAssistantId: string;
  /**
   * The stored `timings` of an Organization's runtime events, oldest first.
   * No `Db` method reads them back (the runbook's SQL does), so each adapter
   * reads its own storage for the round-trip case.
   */
  listRuntimeEventTimings: (organizationId: string) => Promise<unknown[]>;
  /** Optional cleanup after the suite (drop seeded org, close clients). */
  teardown?: () => Promise<void> | void;
}

export type DbContractContextFactory = () =>
  | Promise<DbContractContext>
  | DbContractContext;

export function describeDbContract(
  adapter: string,
  makeContext: DbContractContextFactory
) {
  describe(`Db contract (${adapter})`, () => {
    let ctx: DbContractContext;
    let db: Db;
    let systemDb: Db;

    // Generous timeout: the PGlite context boots Postgres and applies every
    // migration in this hook.
    beforeAll(async () => {
      ctx = await makeContext();
      db = ctx.db;
      systemDb = ctx.systemDb ?? db;
    }, 120_000);

    afterAll(async () => {
      await ctx.teardown?.();
    });

    const newAssistant = () =>
      db.createAssistant(ctx.organizationId, { title: "Contract Fixture" });
    describe("scheduled Insights exports", () => {
      it("claims one latest slot atomically, rolls its date window, and queues ready mail", async () => {
        const schedule = await db.table("exportSchedules").insert({ organizationId: ctx.organizationId, name: "Weekly contract", kind: "insights_overview", format: "csv", filters: { from: "2000-01-01", to: "2000-01-02", feedback: "up" }, cadence: { kind: "weekly", weekday: 1 }, hour: 8, recipientMemberIds: [ctx.userId], createdBy: ctx.userId });
        await Promise.all([db.queueDueExportSchedules("2030-02-04T10:17:00Z", 100), db.queueDueExportSchedules("2030-02-04T10:18:00Z", 100)]);
        const jobs = (await db.listExportJobs(ctx.organizationId)).filter(row => row.params.scheduleId === schedule.id);
        expect(jobs).toHaveLength(1);
        expect(jobs[0].params).toMatchObject({ from: "2030-01-28", to: "2030-02-03", feedback: "up", name: "Weekly contract" });
        await db.table("exportSchedules").update(schedule.id, { enabled: false });
        await db.queueDueExportSchedules("2031-02-04T10:17:00Z", 100);
        expect((await db.listExportJobs(ctx.organizationId)).filter(row => row.params.scheduleId === schedule.id)).toHaveLength(1);
        await db.table("exportSchedules").update(schedule.id, { enabled: true });
        await db.queueDueExportSchedules("2031-02-04T10:17:00Z", 100);
        expect((await db.listExportJobs(ctx.organizationId)).filter(row => row.params.scheduleId === schedule.id)).toHaveLength(2);
        await db.updateExportJob(jobs[0].id, { status: "done", storagePath: "private/export.csv" });
        const ready = await db.claimBackgroundJobs({ kind: "notify_export_ready", workerId: "export-contract", now: "2031-02-04T11:00:00Z", staleBefore: "2031-02-04T10:55:00Z", limit: 100 });
        expect(ready.some(job => job.payload.jobId === jobs[0].id && job.organizationId === ctx.organizationId)).toBe(true);
        await db.table("exportSchedules").delete(schedule.id);
      });
    });

    describe("post-commit answer moderation", () => {
      it("merges scores idempotently and raises only the first daily flag even after resolution", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "moderation-contract" });
        const message = await db.appendMessage({ conversationId: conversation.id, role: "assistant", content: [{ type: "text", text: "Answer" }], trace: { steps: [], searchCount: 0, guardrails: [{ id: "moderation", type: "moderation", name: "Input", outcome: "pass" }] } });
        const check = { id: "moderation", type: "moderation" as const, name: "Answer", target: "answer" as const, outcome: "pass" as const, flagged: false, scores: [{ category: "hate", score: 0.1 }] };
        await db.recordMessageModeration(ctx.organizationId, message.id, check);
        await db.recordMessageModeration(ctx.organizationId, message.id, check);
        expect((await db.getMessage(message.id))?.trace?.guardrails).toHaveLength(2);
        expect((await db.getMessage(message.id))?.trace?.guardrails?.at(-1)?.scores).toEqual(check.scores);
        await expect(db.recordMessageModeration(ctx.foreignOrganizationId, message.id, check)).rejects.toThrow();
        await db.recordMessageModeration(ctx.organizationId, message.id, { ...check, outcome: "logged", flagged: true });
        expect((await db.getConversation(conversation.id))?.metadata.flaggedAnswer).toBe(true);
        const key = `answer-moderation:${assistant.id}:${message.createdAt.slice(0, 10)}`;
        const alert = (await db.listAlerts(ctx.organizationId)).find(row => row.sourceKey === key);
        expect(alert).toBeTruthy();
        await db.resolveAlert(alert!.id);
        const second = await db.appendMessage({ conversationId: conversation.id, role: "assistant", content: [{ type: "text", text: "Another answer" }] });
        await db.recordMessageModeration(ctx.organizationId, second.id, { ...check, outcome: "logged", flagged: true });
        const alerts = (await db.listAlerts(ctx.organizationId)).filter(row => row.sourceKey === key);
        expect(alerts).toHaveLength(1);
        expect(alerts[0].status).toBe("resolved");
        const listed = await db.getInboxPage(ctx.organizationId, { assistantId: assistant.id, flaggedAnswer: true });
        expect(listed.conversations.map(row => row.id)).toEqual([conversation.id]);
        const inputFlag = await db.appendMessage({ conversationId: conversation.id, role: "assistant", content: [{ type: "text", text: "Guardrail reply" }], trace: { steps: [], searchCount: 0, guardrails: [{ ...check, target: "visitor", outcome: "logged", flagged: true }] } });
        expect(inputFlag.id).toBeTruthy();
        const counts = await db.getModerationCounts(ctx.organizationId, "2000-01-01T00:00:00Z", "2099-01-01T00:00:00Z", assistant.id);
        expect(counts).toEqual({ visitors: 1, answers: 2 });
      });
    });

    describe("social message reactions", () => {
      it("replaces each actor's emoji without changing answer feedback", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "reaction-test" });
        const message = await db.appendMessage({ conversationId: conversation.id, role: "assistant", content: [{ type: "text", text: "Hello" }] });
        const reaction = { organizationId: ctx.organizationId, messageId: message.id, channelMessageId: null, actorId: "member:reaction-1", actorName: "Ada", emoji: "❤️" };
        await systemDb.setMessageReaction(reaction, true);
        await systemDb.setMessageReaction(reaction, true);
        await systemDb.setMessageReaction({ ...reaction, emoji: "👍" }, true);
        await systemDb.setMessageReaction({ ...reaction, actorId: "member:reaction-2", actorName: "Grace" }, true);
        expect(await systemDb.listMessageReactions(ctx.organizationId, message.id)).toHaveLength(2);
        expect(await systemDb.listMessageReactions(ctx.foreignOrganizationId, message.id)).toEqual([]);
        await systemDb.setMessageReaction(reaction, false);
        await systemDb.setMessageReaction(reaction, false);
        const remaining = await systemDb.listMessageReactions(ctx.organizationId, message.id);
        expect(remaining).toHaveLength(2);
        expect(remaining).toContainEqual({ ...reaction, emoji: "👍" });
        await systemDb.setMessageReaction({ ...reaction, emoji: "👍" }, false);
        expect(await systemDb.listMessageReactions(ctx.organizationId, message.id)).toEqual([{ ...reaction, actorId: "member:reaction-2", actorName: "Grace" }]);
        expect(remaining).toContainEqual({ ...reaction, actorId: "member:reaction-2", actorName: "Grace" });
        expect((await db.getMessage(message.id))?.feedback).toBe(0);
      });
      it("stores reactions on group replies", async () => {
        const channel = await db.table("teammateChannels").insert({ organizationId: ctx.organizationId, name: "Reaction group", createdBy: ctx.userId });
        const message = await systemDb.appendChannelMessage({ organizationId: ctx.organizationId, channelId: channel.id, authorType: "system", content: [] });
        expect(await systemDb.getChannelMessage(message.id)).toMatchObject({ id: message.id, channelId: channel.id });
        const reaction = { organizationId: ctx.organizationId, messageId: message.id, channelMessageId: message.id, actorId: "member:reaction-1", actorName: "Ada", emoji: "😂" };
        await systemDb.setMessageReaction(reaction, true);
        expect(await systemDb.listMessageReactions(ctx.organizationId, message.id)).toEqual([reaction]);
      });
    });
    describe("profile & organization branding", () => {
      it("patches the caller's own profile partially", async () => {
        const before = await db.getProfile();
        const updated = await db.updateProfile({ firstName: "Ada", lastName: "Lovelace" });
        expect(updated.firstName).toBe("Ada");
        expect(updated.lastName).toBe("Lovelace");
        // Untouched fields survive the partial patch.
        expect(updated.username).toBe(before?.username ?? "");
        expect(updated.email).toBe(before?.email ?? "");

        const again = await db.updateProfile({ username: "ada" });
        expect(again.username).toBe("ada");
        expect(again.firstName).toBe("Ada"); // still set from the previous patch

        expect(await db.getProfile()).toMatchObject({ username: "ada", firstName: "Ada" });
      });

      it("keeps the caller's sidebar until it is cleared", async () => {
        const sidebarPreferences = { groups: { work: { label: "Team", order: ["tasks", "my-tasks"] } }, hidden: ["inbox"], shortcutHints: true };
        expect((await db.updateProfile({ sidebarPreferences })).sidebarPreferences).toEqual(sidebarPreferences);
        await db.updateProfile({ username: "ada" });
        expect((await db.getProfile())?.sidebarPreferences).toEqual(sidebarPreferences);
        expect((await db.updateProfile({ sidebarPreferences: null })).sidebarPreferences ?? null).toBeNull();
      });

      it("keeps the caller's Dashboard, an empty one included, until it is cleared", async () => {
        const dashboardPreferences = { cards: [{ id: "alerts", size: "small" as const }, { id: "later", size: "large" as const }] };
        expect((await db.updateProfile({ dashboardPreferences })).dashboardPreferences).toEqual(dashboardPreferences);
        await db.updateProfile({ username: "ada" });
        expect((await db.getProfile())?.dashboardPreferences).toEqual(dashboardPreferences);
        expect((await db.updateProfile({ dashboardPreferences: { cards: [] } })).dashboardPreferences).toEqual({ cards: [] });
        expect((await db.updateProfile({ dashboardPreferences: null })).dashboardPreferences ?? null).toBeNull();
      });

      it("patches org name and logo partially, admin+ only in RLS", async () => {
        const updated = await db.updateOrganization(ctx.organizationId, { logoUrl: "data:image/png;base64,x" });
        expect(updated.logoUrl).toBe("data:image/png;base64,x");
        expect(updated.name).toBe(ctx.organizationName); // untouched by the logo-only patch

        const renamed = await db.updateOrganization(ctx.organizationId, { name: "Renamed Org" });
        expect(renamed.name).toBe("Renamed Org");
        expect(renamed.logoUrl).toBe("data:image/png;base64,x"); // survives the name-only patch

        const current = await db.getCurrentOrg();
        expect(current?.organization.name).toBe("Renamed Org");
      });

      it("keeps branding across other patches and reads it for an open invite", async () => {
        const branding = { enabled: true, wideLogoPath: null, socialImagePath: null, color: "#1D4ED8", fallback: "avatar" as const };
        expect((await db.updateOrganization(ctx.organizationId, { branding })).branding).toEqual(branding);
        await db.updateOrganization(ctx.organizationId, { name: "Branded Org" });
        expect(await db.getOrganizationBrand(ctx.organizationId)).toMatchObject({ name: "Branded Org", branding });

        const role = (await db.listOrgRoles(ctx.organizationId)).find((item) => item.key === "viewer")!;
        const invite = await db.createInvite(ctx.organizationId, role.id, "guest@example.test");
        expect(await db.getInviteBrand(invite.token)).toMatchObject({ id: ctx.organizationId, branding });
        await db.revokeInvite(invite.id);
        expect(await db.getInviteBrand(invite.token)).toBeNull();
        expect(await db.getInviteBrand("unknown-token")).toBeNull();
      });

      it("creates an Assistant with the look it is given", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Branded", style: { brandColor: "#1D4ED8" } });
        expect((await db.getAssistant(assistant.id))?.style.brandColor).toBe("#1D4ED8");
      });
    });

    describe("roles (#1164)", () => {
      it("lists the six built-ins first, Owner holding every Capability", async () => {
        const roles = await db.listOrgRoles(ctx.organizationId);
        expect(roles.slice(0, 6).map((role) => role.key)).toEqual([...BUILTIN_ROLE_KEYS]);
        const owner = roles[0]!;
        expect(owner).toMatchObject({ name: "Owner", tier: "owner" });
        expect(owner.capabilities).toEqual([...CAPABILITIES]);
        expect(roles.find((role) => role.key === "editor")!.capabilities).toEqual(builtinRoleDefaults("editor"));
        expect(roles.find((role) => role.key === "data_viewer")!.tier).toBe("viewer");
        expect(owner.memberCount).toBeGreaterThanOrEqual(1);
        expect(await db.listOrgRoles(ctx.foreignOrganizationId)).not.toContainEqual(expect.objectContaining({ id: owner.id }));
      });

      it("resolves the caller's grant to their Role's Capabilities", async () => {
        const grant = await db.getMemberGrant(ctx.organizationId, ctx.userId);
        expect(grant).toMatchObject({ role: "owner", roleName: "Owner" });
        expect(grant?.capabilities).toEqual([...CAPABILITIES]);
        expect(await db.getMemberGrant(ctx.organizationId, "00000000-0000-4000-8000-000000000000")).toBeNull();
      });

      it("creates a custom Role, derives its tier, moves holders when it changes, and deletes it once unheld", async () => {
        const created = await db.createOrgRole(ctx.organizationId, {
          name: "Contract triage",
          description: "Pins and rates conversations.",
          capabilities: ["inbox:triage", "inbox:view"],
          organizationLevel: true,
          assistantLevel: false,
        });
        expect(created).toMatchObject({ key: null, name: "Contract triage", tier: "viewer" });
        // Catalogue order, whatever order it was written in.
        expect(created.capabilities).toEqual(["inbox:view", "inbox:triage"]);
        await expect(
          db.createOrgRole(ctx.organizationId, { name: "contract TRIAGE", description: "", capabilities: [], organizationLevel: true, assistantLevel: false })
        ).rejects.toThrow();
        await expect(
          db.createOrgRole(ctx.organizationId, { name: "Bad", description: "", capabilities: ["inbox:teleport"], organizationLevel: true, assistantLevel: false })
        ).rejects.toThrow(/Unknown capability/);

        const invite = await db.createInvite(ctx.organizationId, created.id, "triage@contract.example");
        expect(invite).toMatchObject({ roleId: created.id, roleName: "Contract triage", role: "viewer" });
        expect((await db.listOrgRoles(ctx.organizationId)).find((role) => role.id === created.id)?.inviteCount).toBe(1);

        const raised = await db.updateOrgRole(ctx.organizationId, created.id, { capabilities: ["inbox:view", "flows:edit", "flows:view", "assistants:view"] });
        expect(raised.tier).toBe("editor");
        expect((await db.listInvites(ctx.organizationId)).find((item) => item.id === invite.id)?.role).toBe("editor");

        await expect(db.deleteOrgRole(ctx.organizationId, created.id)).rejects.toThrow();
        await db.revokeInvite(invite.id);
        expect(await db.deleteOrgRole(ctx.organizationId, created.id)).toBe(true);
        expect(await db.deleteOrgRole(ctx.organizationId, created.id)).toBe(false);
      });

      it("gives an invitation a 7-day window, shows it to the link's holder and renews it", async () => {
        const viewer = (await db.listOrgRoles(ctx.organizationId)).find((role) => role.key === "viewer")!;
        const before = Date.now();
        const invite = await db.createInvite(ctx.organizationId, viewer.id, "expiry@contract.example");
        const week = 7 * 24 * 60 * 60 * 1000;
        const expires = Date.parse(invite.expiresAt ?? "");
        expect(expires).toBeGreaterThanOrEqual(before + week - 5_000);
        expect(expires).toBeLessThanOrEqual(Date.now() + week + 5_000);

        const preview = await db.previewInvite(invite.token);
        expect(preview).toMatchObject({ email: "expiry@contract.example", roleName: "Viewer", expired: false });
        expect(preview?.organizationName).toBeTruthy();
        expect(Date.parse(preview?.expiresAt ?? "")).toBe(expires);
        // Only what the link says: no id of the Organization, the Role or the row.
        expect(Object.keys(preview ?? {}).sort()).toEqual(["email", "expired", "expiresAt", "organizationName", "roleName"]);
        expect(await db.previewInvite("no-such-token")).toBeNull();

        const renewed = await db.renewInvite(invite.id);
        expect(renewed).toMatchObject({ id: invite.id, token: invite.token, email: "expiry@contract.example" });
        expect(Date.parse(renewed?.expiresAt ?? "")).toBeGreaterThanOrEqual(expires);
        expect(await db.renewInvite("00000000-0000-4000-8000-000000000000")).toBeNull();

        // The signed-in account is not expiry@contract.example.
        await expect(db.acceptInvite(invite.token)).rejects.toThrow(/another email address/);
        await expect(db.acceptInvite("no-such-token")).rejects.toThrow(/not valid or was already used/);
        await db.revokeInvite(invite.id);

        // A link that names no address is for whoever holds it, once.
        const link = await db.createInvite(ctx.organizationId, viewer.id);
        expect(await db.acceptInvite(link.token)).toBe(ctx.organizationId);
        expect(await db.previewInvite(link.token)).toBeNull();
        await expect(db.acceptInvite(link.token)).rejects.toThrow(/not valid or was already used/);
      });

      it("never deletes a built-in and keeps Owner as seeded", async () => {
        const roles = await db.listOrgRoles(ctx.organizationId);
        const viewer = roles.find((role) => role.key === "viewer")!;
        expect(await db.deleteOrgRole(ctx.organizationId, viewer.id)).toBe(false);
        const owner = roles.find((role) => role.key === "owner")!;
        const after = await db.updateOrgRole(ctx.organizationId, owner.id, { name: "Boss", capabilities: [] });
        expect(after).toMatchObject({ name: "Owner", tier: "owner" });
        expect(after.capabilities).toEqual([...CAPABILITIES]);
      });

      it("starts with Editor as the invitation default and Viewer as the Assistant default, and moves them", async () => {
        const roles = await db.listOrgRoles(ctx.organizationId);
        expect(roles.filter((role) => role.memberDefault).map((role) => role.key)).toEqual(["editor"]);
        expect(roles.filter((role) => role.assistantDefault).map((role) => role.key)).toEqual(["viewer"]);
        const admin = roles.find((role) => role.key === "admin")!;
        const owner = roles.find((role) => role.key === "owner")!;
        await db.setRoleDefaults(ctx.organizationId, { memberRoleId: admin.id, assistantRoleId: admin.id });
        const moved = await db.listOrgRoles(ctx.organizationId);
        expect(moved.filter((role) => role.memberDefault).map((role) => role.key)).toEqual(["admin"]);
        expect(moved.filter((role) => role.assistantDefault).map((role) => role.key)).toEqual(["admin"]);
        await expect(db.setRoleDefaults(ctx.organizationId, { memberRoleId: owner.id })).rejects.toThrow();
        await db.setRoleDefaults(ctx.organizationId, {
          memberRoleId: roles.find((role) => role.key === "editor")!.id,
          assistantRoleId: roles.find((role) => role.key === "viewer")!.id,
        });
      });

      it("gives a Member a custom Role on one Assistant, and reads it back as their grant there", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Role scoped" });
        const flowsOnly = await db.createOrgRole(ctx.organizationId, {
          name: "Contract flow editor",
          description: "",
          capabilities: ["assistants:view", "flows:view", "flows:edit"],
          organizationLevel: false,
          assistantLevel: true,
        });
        await db.setAssistantAccess(assistant.id, ctx.userId, "viewer", flowsOnly.id);
        const entry = (await db.listAssistantAccess(assistant.id)).find((row) => row.userId === ctx.userId);
        expect(entry).toMatchObject({ role: "editor", roleId: flowsOnly.id, roleName: "Contract flow editor" });
        const grant = await db.getMemberAssistantGrant(ctx.organizationId, ctx.userId, assistant.id);
        expect(grant?.override).toMatchObject({ role: "editor", capabilities: ["assistants:view", "flows:view", "flows:edit"] });
        expect((await db.listOrgRoles(ctx.organizationId)).find((role) => role.id === flowsOnly.id)?.assistantGrantCount).toBe(1);
        await expect(db.deleteOrgRole(ctx.organizationId, flowsOnly.id)).rejects.toThrow();
        // A ladder name still lands on its built-in.
        await db.setAssistantAccess(assistant.id, ctx.userId, "editor");
        expect((await db.listMemberAssistantAccess(ctx.organizationId, ctx.userId)).find((row) => row.assistantId === assistant.id)?.roleId)
          .toBe((await db.listOrgRoles(ctx.organizationId)).find((role) => role.key === "editor")!.id);
        await db.clearAssistantAccess(assistant.id, ctx.userId);
        expect((await db.getMemberAssistantGrant(ctx.organizationId, ctx.userId, assistant.id))?.override).toBeNull();
        expect(await db.deleteOrgRole(ctx.organizationId, flowsOnly.id)).toBe(true);
      });

      it("gives an API key a custom Role", async () => {
        const role = await db.createOrgRole(ctx.organizationId, {
          name: "Contract reporting",
          description: "",
          capabilities: ["insights:view"],
          organizationLevel: true,
          assistantLevel: false,
        });
        const secret = generateApiKeySecret();
        const key = await db.createApiKey(ctx.organizationId, {
          name: "Reporting",
          roleId: role.id,
          role: role.tier,
          secretHash: hashApiKeySecret(secret),
          secretHint: apiKeySecretHint(secret),
          createdBy: ctx.userId,
        });
        expect(key).toMatchObject({ roleId: role.id, roleName: "Contract reporting", role: "viewer" });
        expect((await db.getApiKeyByHash(hashApiKeySecret(secret)))?.roleId).toBe(role.id);
        await db.revokeApiKey(key.id);
        // A revoked key no longer holds its Role.
        expect(await db.deleteOrgRole(ctx.organizationId, role.id)).toBe(true);
      });
    });

    describe("organization API keys", () => {
      const newKeyInput = (name: string, role: "viewer" | "editor" | "admin") => {
        const secret = generateApiKeySecret();
        return {
          name,
          role,
          // A built-in by name: the path an old writer takes (ADR-0028).
          roleId: `builtin:${role}`,
          secretHash: hashApiKeySecret(secret),
          secretHint: apiKeySecretHint(secret),
          createdBy: ctx.userId,
        };
      };

      it("create → list → revoke round-trips, org-scoped, hash never exposed", async () => {
        const created = await db.createApiKey(
          ctx.organizationId,
          newKeyInput("CI deploy key", "editor")
        );
        expect(created).toMatchObject({
          organizationId: ctx.organizationId,
          name: "CI deploy key",
          role: "editor",
          createdBy: ctx.userId,
          lastUsedAt: null,
          revokedAt: null,
        });
        expect(created.secretHint.startsWith("ciele_sk_")).toBe(true);
        // The stored hash never crosses the seam back out.
        expect("secretHash" in created).toBe(false);

        const second = await db.createApiKey(
          ctx.organizationId,
          newKeyInput("Reporting key", "viewer")
        );

        const listed = await db.listApiKeys(ctx.organizationId);
        const ids = listed.map((k) => k.id);
        expect(ids).toContain(created.id);
        expect(ids).toContain(second.id);
        for (const key of listed) expect("secretHash" in key).toBe(false);

        // Foreign-org reads never surface these keys.
        const foreign = await db.listApiKeys(ctx.foreignOrganizationId);
        expect(foreign.map((k) => k.id)).not.toContain(created.id);

        // Revocation keeps the row (audit) and stamps revokedAt; idempotent.
        await db.revokeApiKey(created.id);
        await db.revokeApiKey(created.id);
        const after = await db.listApiKeys(ctx.organizationId);
        const revoked = after.find((k) => k.id === created.id);
        expect(revoked?.revokedAt).toBeTruthy();
        expect(after.find((k) => k.id === second.id)?.revokedAt).toBeNull();

        // Delete removes a revoked key and refuses an active one, and says
        // which happened: a refusal must not read as success.
        expect(await db.deleteRevokedApiKey(second.id)).toBe(false);
        expect(await db.deleteRevokedApiKey(created.id)).toBe(true);
        expect(await db.deleteRevokedApiKey(created.id)).toBe(false);
        const remaining = (await db.listApiKeys(ctx.organizationId)).map((k) => k.id);
        expect(remaining).toContain(second.id);
        expect(remaining).not.toContain(created.id);
      });
      it("looks a key up by hash for auth and stamps last-used (#619)", async () => {
        const input = newKeyInput("Lookup key", "viewer");
        const created = await db.createApiKey(ctx.organizationId, input);

        const found = await db.getApiKeyByHash(input.secretHash);
        expect(found?.id).toBe(created.id);
        expect(found?.role).toBe("viewer");
        // A wrong hash finds nothing: there is no fuzzy path to a key.
        expect(await db.getApiKeyByHash(hashApiKeySecret("nope"))).toBeNull();

        expect(found?.lastUsedAt).toBeNull();
        await db.touchApiKeyLastUsed(created.id);
        const touched = await db.getApiKeyByHash(input.secretHash);
        expect(touched?.lastUsedAt).toBeTruthy();

        // Revoked keys still resolve: the auth seam owns the 401 decision.
        await db.revokeApiKey(created.id);
        const revoked = await db.getApiKeyByHash(input.secretHash);
        expect(revoked?.revokedAt).toBeTruthy();
      });

      it("refuses self-offboarding an absent Member without appending a success", async () => {
        await expect(db.leaveOrganization(ctx.organizationId, ctx.missingOrganizationId, { organizationId: ctx.organizationId, operation: "members.leave", effect: "consequential", entities: [], memberId: ctx.missingOrganizationId, memberName: null, memberEmail: null, apiKeyId: null, teammateId: null, agentAuthor: null, surface: "console", outcome: "ok" })).rejects.toThrow();
        expect(await db.listAuditEntries(ctx.organizationId, { memberId: ctx.missingOrganizationId })).toEqual([]);
      });

      it("records append-only audit facts and pins filtered reads and queued exports", async () => {
        const pinned = createOrgPinnedDb(db, ctx.organizationId);
        const domain = `contract-${shortId()}`;
        await pinned.recordAuditEntry({ organizationId: ctx.foreignOrganizationId, operation: `${domain}.update`, effect: "write", entities: [], memberId: ctx.userId, memberName: "Actor snapshot", memberEmail: "audit@example.test", apiKeyId: null, teammateId: null, agentAuthor: null, surface: "api", outcome: "ok" });
        const rows = await pinned.listAuditEntries(ctx.foreignOrganizationId, { domain, memberId: ctx.userId });
        expect(rows).toHaveLength(1);
        expect(rows[0]).toMatchObject({ organizationId: ctx.organizationId, operation: `${domain}.update`, surface: "api", outcome: "ok" });
        expect(await db.listAuditEntries(ctx.foreignOrganizationId, { domain })).toEqual([]);
        const job = await pinned.createExportJob(ctx.foreignOrganizationId, { kind: "audit_log", format: "csv", params: { domain } });
        expect(job.organizationId).toBe(ctx.organizationId);
        expect(job.kind).toBe("audit_log");
      });

      it("replaces a Member's access rows in one call, and never limits an Owner", async () => {
        const assistant = await newAssistant();
        const me = (await db.listMembers(ctx.organizationId)).find((member) => member.userId === ctx.userId);
        expect(me?.assistantScope).toBe("all");
        await db.setMemberAssistantScope(ctx.organizationId, ctx.userId, "all", [
          { assistantId: assistant.id, role: "viewer" },
          { assistantId: ctx.foreignAssistantId, role: "admin" },
        ]);
        // The foreign Assistant is not this Organization's: it is skipped, not granted.
        expect((await db.listMemberAssistantAccess(ctx.organizationId, ctx.userId)).map(({ assistantId, role }) => ({ assistantId, role }))).toEqual([
          { assistantId: assistant.id, role: "viewer" },
        ]);
        await expect(
          db.setMemberAssistantScope(ctx.organizationId, ctx.userId, "selected", [])
        ).rejects.toThrow(/owner/);
        await db.setMemberAssistantScope(ctx.organizationId, ctx.userId, "all", []);
        expect(await db.listMemberAssistantAccess(ctx.organizationId, ctx.userId)).toEqual([]);
      });

      it("keeps an entry's described target and changes, and filters by operation and order", async () => {
        const domain = `described-${shortId()}`;
        const base = { organizationId: ctx.organizationId, effect: "write" as const, entities: [], memberId: ctx.userId, memberName: "Actor", memberEmail: "audit@example.test", apiKeyId: null, teammateId: null, agentAuthor: null, surface: "console" as const, outcome: "ok" };
        await db.recordAuditEntry({ ...base, operation: `${domain}.update`, targetLabel: "viewer@example.test", targetDetail: "Viewer role", changes: { Role: { before: "Viewer", after: "Editor" } } });
        await new Promise((resolve) => setTimeout(resolve, 5));
        await db.recordAuditEntry({ ...base, operation: `${domain}.delete` });
        const [newest, older] = await db.listAuditEntries(ctx.organizationId, { domain });
        expect(newest?.operation).toBe(`${domain}.delete`);
        expect(newest?.changes).toEqual({});
        expect(older).toMatchObject({
          targetLabel: "viewer@example.test",
          targetDetail: "Viewer role",
          changes: { Role: { before: "Viewer", after: "Editor" } },
        });
        const oldestFirst = await db.listAuditEntries(ctx.organizationId, { domain, order: "oldest" });
        expect(oldestFirst.map((row) => row.operation)).toEqual([`${domain}.update`, `${domain}.delete`]);
        const after = await db.listAuditEntries(ctx.organizationId, { domain, order: "oldest", after: oldestFirst[0]!.createdAt, afterId: oldestFirst[0]!.id });
        expect(after.map((row) => row.operation)).toEqual([`${domain}.delete`]);
        const only = await db.listAuditEntries(ctx.organizationId, { domain, operations: [`${domain}.update`] });
        expect(only.map((row) => row.operation)).toEqual([`${domain}.update`]);
      });

      it("org-pinned wrapper pins allow-listed reads and fails closed (#619)", async () => {
        const assistant = await newAssistant();
        const pinned = createOrgPinnedDb(db, ctx.organizationId);

        // The caller's organizationId argument is replaced, not trusted: even
        // asking for the foreign org yields the pinned org's rows.
        const hijacked = await pinned.listAssistants(ctx.foreignOrganizationId);
        expect(hijacked.map((a) => a.id)).toContain(assistant.id);
        for (const a of hijacked) {
          expect(a.organizationId).toBe(ctx.organizationId);
        }

        // Anything outside the allow-lists throws, new routes must extend them.
        expect(() => pinned.createOrganization("outside pinned scope")).toThrowError(
          OrgPinnedDbError
        );
      });

      it("org-pinned wrapper resolves id-addressed rows before trusting them (#620)", async () => {
        const assistant = await newAssistant();
        const pinned = createOrgPinnedDb(db, ctx.organizationId);
        // A wrapper pinned to a DIFFERENT org must treat this org's rows as
        // foreign: reads come back absent, mutations refuse before executing.
        const foreignPinned = createOrgPinnedDb(db, ctx.foreignOrganizationId);

        // getAssistant: post-checked, a foreign row reads as null, not an error.
        expect((await pinned.getAssistant(assistant.id))?.id).toBe(assistant.id);
        expect(await foreignPinned.getAssistant(assistant.id)).toBeNull();

        // Assistant-id mutations and assistant-scoped children: guarded up front.
        const renamed = await pinned.updateAssistant(assistant.id, {
          title: "Pinned rename",
        });
        expect(renamed.title).toBe("Pinned rename");
        await expect(
          foreignPinned.updateAssistant(assistant.id, { title: "hijack" })
        ).rejects.toThrowError(OrgPinnedDbError);
        await expect(
          foreignPinned.listFlows(assistant.id)
        ).rejects.toThrowError(OrgPinnedDbError);

        // Flow-id methods resolve flow → assistant → org before delegating.
        const flows = await pinned.listFlows(assistant.id);
        expect(flows.length).toBeGreaterThan(0);
        const flow = flows.find((f) => !f.isDefault) ?? flows[0];
        expect((await db.getFlow(flow.id))?.id).toBe(flow.id);
        const toggled = await pinned.updateFlow(flow.id, { enabled: false });
        expect(toggled.enabled).toBe(false);
        await expect(
          foreignPinned.updateFlow(flow.id, { enabled: true })
        ).rejects.toThrowError(OrgPinnedDbError);

        // The mutation the guard blocked really did not run.
        expect((await db.getFlow(flow.id))?.enabled).toBe(false);
      });

      it("pins external member conversations, messages and session state to the owning Teammate", async () => {
        const teammate = await db.table("teammates").insert({ organizationId: ctx.organizationId, ownerId: ctx.userId, name: "Transport coworker" });
        const pinned = createOrgPinnedDb(db, ctx.organizationId);
        const foreign = createOrgPinnedDb(db, ctx.foreignOrganizationId);
        const input = { teammateId: teammate.id, subjectType: "member" as const, subjectId: ctx.userId };
        const conversation = await pinned.createConversation(input);
        await expect(foreign.createConversation(input)).rejects.toThrowError(OrgPinnedDbError);
        const assistant = await newAssistant();
        await expect(pinned.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: ctx.userId })).rejects.toThrowError(OrgPinnedDbError);
        const messageInput = { conversationId: conversation.id, role: "user" as const, content: [{ type: "text", text: "Hello" }] };
        const message = await pinned.appendMessage(messageInput);
        expect((await pinned.listRecentMessages(conversation.id, 10)).map(row => row.id)).toContain(message.id);
        expect((await pinned.getMessage(message.id))?.id).toBe(message.id);
        expect(await foreign.getMessage(message.id)).toBeNull();
        await expect(foreign.appendMessage(messageInput)).rejects.toThrowError(OrgPinnedDbError);
        const patch = { id: conversation.id, expectedVersion: conversation.sessionVersion, patch: { harness: { phase: "ready" } } };
        await pinned.mergeConversationSessionState(patch);
        await expect(foreign.mergeConversationSessionState(patch)).rejects.toThrowError(OrgPinnedDbError);
        expect((await db.getConversation(conversation.id))?.sessionState).toMatchObject({ harness: { phase: "ready" } });
      });

      it("pins external-turn knowledge search and document reads to the Organization", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name: "Transport evidence" });
        const source = await db.createSource({ collectionId: collection.id, name: "Transport evidence", kind: "text" });
        const concept = await db.createConcept({ collectionId: collection.id, sourceId: source.id, path: "transport.md", frontmatter: { type: "Concept", title: "Transport evidence" }, body: "Transport evidence for scoped retrieval." });
        await db.saveChunks([{ conceptId: concept.id, collectionId: collection.id, sourceId: source.id, content: concept.body, embedding: new Array<number>(1536).fill(0) }]);
        const pinned = createOrgPinnedDb(db, ctx.organizationId);
        const foreign = createOrgPinnedDb(db, ctx.foreignOrganizationId);
        const query = { embedding: null, text: "transport evidence", limit: 10 };
        expect((await pinned.searchCollectionChunks(ctx.foreignOrganizationId, [collection.id], query)).map(hit => hit.conceptId)).toContain(concept.id);
        expect((await pinned.searchSourceChunks(ctx.foreignOrganizationId, [source.id], query)).map(hit => hit.conceptId)).toContain(concept.id);
        expect(await foreign.searchCollectionChunks(ctx.organizationId, [collection.id], query)).toEqual([]);
        expect(await foreign.searchSourceChunks(ctx.organizationId, [source.id], query)).toEqual([]);
        expect((await pinned.getConcept(concept.id))?.id).toBe(concept.id);
        expect(await foreign.getConcept(concept.id)).toBeNull();
      });

      it("org-pins assistant-source link mutations (PRD #726)", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Pinned Link Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Pinned link source",
          kind: "text",
        });
        const pinned = createOrgPinnedDb(db, ctx.organizationId);
        const foreignPinned = createOrgPinnedDb(db, ctx.foreignOrganizationId);

        await pinned.setSourceAssistantLinks(source.id, [assistant.id]);
        expect(
          (await pinned.listSourceAssistantLinks(source.id)).map(
            (l) => l.assistantId
          )
        ).toEqual([assistant.id]);

        // Both sides are resolved: a foreign key can neither read the links nor
        // hand this Source to an Assistant it does not own.
        await expect(
          foreignPinned.listSourceAssistantLinks(source.id)
        ).rejects.toThrowError(OrgPinnedDbError);
        await expect(
          foreignPinned.setSourceAssistantLinks(source.id, [assistant.id])
        ).rejects.toThrowError(OrgPinnedDbError);
        await expect(
          foreignPinned.setSourceDirectAccess(source.id, assistant.id, true)
        ).rejects.toThrowError(OrgPinnedDbError);

        // The refusals really did not run.
        expect(await db.listSourceAssistantLinks(source.id)).toHaveLength(1);
      });

      it("org-pins Memory erasure for API-key callers (#664)", async () => {
        const pinned = createOrgPinnedDb(db, ctx.organizationId);
        const foreignPinned = createOrgPinnedDb(db, ctx.foreignOrganizationId);
        await pinned.setMemoryEnabled(ctx.foreignOrganizationId, true);
        expect(await pinned.getMemoryEnabled(ctx.foreignOrganizationId)).toBe(true);
        await db.upsertMemories(
          { organizationId: ctx.organizationId, subjectId: "subject-pinned" },
          [{ text: "Prefers concise answers", embedding: null }]
        );
        const [memory] = await pinned.listMemories({
          organizationId: ctx.foreignOrganizationId,
          subjectId: "subject-pinned",
        });
        await expect(foreignPinned.deleteMemory(memory.id)).rejects.toThrowError(
          OrgPinnedDbError
        );
        await pinned.deleteMemory(memory.id);
        expect(
          await db.listMemories({
            organizationId: ctx.organizationId,
            subjectId: "subject-pinned",
          })
        ).toEqual([]);
        await pinned.setMemoryEnabled(ctx.organizationId, false);
      });
    });

    describe("assistants", () => {
      it("applies creation defaults and seeds the default flows", async () => {
        const assistant = await newAssistant();
        expect(assistant).toMatchObject({
          organizationId: ctx.organizationId,
          nickname: "Contract Fixture", // falls back to title
          chatLauncherEnabled: true,
        });
        expect(assistant.modelProvider).toBeTruthy();
        expect(assistant.modelId).toBeTruthy();
        expect(assistant.welcomeMessage.length).toBeGreaterThan(0);
        // SSO is off by default: a fresh assistant never gates chat.
        expect(assistant.requireSignIn).toBe(false);

        const flows = await db.listFlows(assistant.id);
        expect(flows.length).toBeGreaterThan(0);
        // Exactly one Default behavior, sorted last (context.md invariant).
        expect(flows.filter((f) => f.isDefault)).toHaveLength(1);
        expect(flows.at(-1)?.isDefault).toBe(true);
        // Basic Interaction (#565) is the courtesy Flow: its behaviour is its
        // action, not retrieval.
        const courtesy = flows.filter((f) => f.actions.includes("basic_reply"));
        expect(courtesy).toHaveLength(1);
        expect(courtesy[0]).toMatchObject({ builtIn: true, enabled: true });
        expect(courtesy[0].actions).toEqual(["basic_reply"]);
        // It sorts first: recognising courtesy late means paying retrieval to
        // answer "hello".
        expect(flows[0]?.id).toBe(courtesy[0].id);
        // The Socratic flow ships configured but disabled. Other built-ins
        // start with no actions.
        expect(
          flows
            .filter((f) => f.id !== courtesy[0].id && f.name !== "Socratic flow")
            .every((flow) => flow.actions.length === 0)
        ).toBe(true);
        expect(flows.every((flow) => flow.customMessage === "")).toBe(true);
      });

      it("patches partially, preserving untouched fields", async () => {
        const assistant = await newAssistant();
        const updated = await db.updateAssistant(assistant.id, {
          nickname: "Patched",
        });
        expect(updated.nickname).toBe("Patched");
        expect(updated.title).toBe(assistant.title);
        expect(updated.welcomeMessage).toBe(assistant.welcomeMessage);
      });

      it("round-trips assistant avatar storage references", async () => {
        const assistant = await newAssistant();
        const avatarUrl =
          "https://example.supabase.co/storage/v1/object/public/public-assets/org/org_123/avatars/assistant/as_123.png";
        const updated = await db.updateAssistant(assistant.id, { avatarUrl });

        expect(updated.avatarUrl).toBe(avatarUrl);
        expect((await db.getAssistant(assistant.id))?.avatarUrl).toBe(avatarUrl);
      });

      it("defaults the model source to automatic and round-trips a pinned one", async () => {
        const assistant = await newAssistant();
        expect(assistant.modelSource ?? null).toBeNull();
        const pinned = await db.updateAssistant(assistant.id, {
          modelSource: "ai_gateway",
          allowedModels: [
            { provider: "anthropic", modelId: "claude-sonnet-5", source: "api_key" },
            { provider: "anthropic", modelId: "claude-sonnet-5", source: "ai_gateway" },
          ],
        });
        expect(pinned.modelSource).toBe("ai_gateway");
        const read = await db.getAssistant(assistant.id);
        expect(read?.modelSource).toBe("ai_gateway");
        expect(read?.allowedModels?.map((ref) => ref.source)).toEqual([
          "api_key",
          "ai_gateway",
        ]);
        const auto = await db.updateAssistant(assistant.id, { modelSource: null });
        expect(auto.modelSource ?? null).toBeNull();
      });

      it("toggles the per-assistant require-sign-in flag", async () => {
        const assistant = await newAssistant();
        const on = await db.updateAssistant(assistant.id, { requireSignIn: true });
        expect(on.requireSignIn).toBe(true);
        expect((await db.getAssistant(assistant.id))?.requireSignIn).toBe(true);
        const off = await db.updateAssistant(assistant.id, {
          requireSignIn: false,
        });
        expect(off.requireSignIn).toBe(false);
      });

      it("defaults Simplified thinking off and round-trips the toggle", async () => {
        // Off is load-bearing: turning it on changes what a Visitor sees, so an
        // assistant created before the toggle existed must read as off (#560).
        const assistant = await newAssistant();
        expect(assistant.simplifiedThinking).toBe(false);
        const on = await db.updateAssistant(assistant.id, {
          simplifiedThinking: true,
        });
        expect(on.simplifiedThinking).toBe(true);
        expect((await db.getAssistant(assistant.id))?.simplifiedThinking).toBe(true);
        const off = await db.updateAssistant(assistant.id, {
          simplifiedThinking: false,
        });
        expect(off.simplifiedThinking).toBe(false);
      });

      it("defaults the satisfaction rating off and round-trips the toggle", async () => {
        const assistant = await newAssistant();
        expect(assistant.satisfactionSurvey ?? false).toBe(false);
        await db.updateAssistant(assistant.id, { satisfactionSurvey: true });
        expect((await db.getAssistant(assistant.id))?.satisfactionSurvey).toBe(true);
      });

      it("scopes listAssistants to the organization", async () => {
        const assistant = await newAssistant();
        const listed = await db.listAssistants(ctx.organizationId);
        expect(listed.some((a) => a.id === assistant.id)).toBe(true);
        expect(await db.listAssistants(ctx.missingOrganizationId)).toEqual([]);
      });

      it("pages Assistants without materializing the whole organization", async () => {
        await newAssistant();
        await newAssistant();
        const first = await db.listAssistantsPage(ctx.organizationId, { limit: 1 });
        expect(first.items).toHaveLength(1);
        expect(first.nextCursor).toBe(first.items[0]?.id);
        const second = await db.listAssistantsPage(ctx.organizationId, {
          limit: 1,
          cursor: first.nextCursor,
        });
        expect(second.items).toHaveLength(1);
        expect(second.items[0]?.id).not.toBe(first.items[0]?.id);
        await db.deleteAssistant(first.items[0]!.id);
        const afterDeletion = await db.listAssistantsPage(ctx.organizationId, {
          limit: 1,
          cursor: first.nextCursor,
        });
        expect(afterDeletion.items[0]?.id).toBe(second.items[0]?.id);
      });

      it("projects only the fields global navigation needs", async () => {
        const assistant = await newAssistant();
        await db.updateAssistant(assistant.id, {
          style: { brandColor: "#123456" },
        });
        const summary = (await db.listAssistantShellSummaries(ctx.organizationId))
          .find((row) => row.id === assistant.id);
        expect(summary).toEqual({
          id: assistant.id,
          title: assistant.title,
          nickname: assistant.nickname,
          brandColor: "#123456",
          avatarUrl: null,
        });
      });

      it("deleting an assistant removes its flows", async () => {
        const assistant = await newAssistant();
        await db.deleteAssistant(assistant.id);
        expect(await db.getAssistant(assistant.id)).toBeNull();
        expect(await db.listFlows(assistant.id)).toEqual([]);
      });
    });

    describe("flows", () => {
      it("reorders non-default flows and keeps the Default behavior last", async () => {
        const assistant = await newAssistant();
        const a = await db.createFlow(assistant.id, {
          name: "A",
          description: "flow a",
          actions: ["custom_message"],
        });
        const b = await db.createFlow(assistant.id, {
          name: "B",
          description: "flow b",
          actions: ["custom_message"],
        });
        const remainingIds = (await db.listFlows(assistant.id))
          .filter((flow) => !flow.isDefault && flow.id !== a.id && flow.id !== b.id)
          .map((flow) => flow.id);
        await db.reorderFlows(assistant.id, [b.id, a.id, ...remainingIds]);
        const names = (await db.listFlows(assistant.id)).map((f) => f.name);
        expect(names.indexOf("B")).toBeLessThan(names.indexOf("A"));
        expect((await db.listFlows(assistant.id)).at(-1)?.isDefault).toBe(true);
      });

      it("round-trips a proactive trigger with its trigger-scoped settings", async () => {
        const assistant = await newAssistant();
        const created = await db.createFlow(assistant.id, {
          name: "Dwell nudge",
          trigger: "time_on_page",
          triggerSettings: { timeOnPage: { minutes: 1, seconds: 30 } },
          actions: ["notification"],
          actionSettings: { notification: { content: "Still browsing?" } },
        });
        expect(created).toMatchObject({
          trigger: "time_on_page",
          triggerSettings: { timeOnPage: { minutes: 1, seconds: 30 } },
        });

        const patched = await db.updateFlow(created.id, {
          triggerSettings: { timeOnPage: { seconds: 45 } },
        });
        expect(patched.triggerSettings).toEqual({ timeOnPage: { seconds: 45 } });
        const reread = (await db.listFlows(assistant.id)).find(
          (flow) => flow.id === created.id
        );
        expect(reread?.triggerSettings).toEqual({ timeOnPage: { seconds: 45 } });
      });

      it("defaults trigger settings to an empty object for a flow that has none", async () => {
        const assistant = await newAssistant();
        const flow = await db.createFlow(assistant.id, {
          name: "Plain",
          actions: ["custom_message"],
        });
        expect(flow.triggerSettings).toEqual({});
      });

      // Conditions are one unconstrained JSONB column, which is why the
      // objective kinds (spec #550) needed no migration. This is the proof, for
      // both implementations at once.
      it("round-trips every Flow Condition kind through create, read and patch", async () => {
        const assistant = await newAssistant();
        const conditions: FlowCondition[] = [
          {
            id: "c1",
            kind: "conversation_context",
            description: "asks about a course",
            examples: [
              { message: "which courses run in autumn?", note: "", shouldTrigger: true },
            ],
          },
          { id: "c2", kind: "url", operator: "contains", value: "/courses" },
          {
            id: "c3",
            kind: "schedule",
            startAt: "2026-08-01T09:00",
            endAt: "2026-08-31T18:00",
            timezone: "Europe/Rome",
          },
        ];

        const created = await db.createFlow(assistant.id, {
          name: "Course help",
          description: "asks about a course",
          actions: ["custom_message"],
          conditionLogic: "all",
          conditions,
        });
        expect(created.conditions).toEqual(conditions);
        expect(created.conditionLogic).toBe("all");

        const read = (await db.listFlows(assistant.id)).find(
          (flow) => flow.id === created.id
        );
        expect(read?.conditions).toEqual(conditions);
        expect(read?.conditionLogic).toBe("all");

        const patched = await db.updateFlow(created.id, {
          conditionLogic: "any",
          conditions: [
            { id: "c4", kind: "url", operator: "regex", value: ".*/courses/.*" },
          ],
        });
        expect(patched.conditionLogic).toBe("any");
        expect(patched.conditions).toEqual([
          { id: "c4", kind: "url", operator: "regex", value: ".*/courses/.*" },
        ]);
      });
    });

    describe("processing crawl claims", () => {
      it("round-trips configured and resolved Website Source crawler providers", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Crawler provider state",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Explicit local crawl",
          kind: "website",
          config: {
            url: "https://x.edu",
            crawlerProvider: "local",
            resolvedCrawlerProvider: "local",
            crawlRunId: "local",
            crawlDatasetId: "local",
          },
        });

        expect((await db.getSource(source.id))?.config).toMatchObject({
          crawlerProvider: "local",
          resolvedCrawlerProvider: "local",
          crawlRunId: "local",
        });
        await db.updateSource(source.id, { status: "ready" });
      });

      it("links and clears a stored original-file reference on a Source", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Uploaded files",
        });

        // Default: no original retained (pasted text, legacy files).
        const legacy = await db.createSource({
          collectionId: collection.id,
          name: "legacy.pdf",
          kind: "file",
        });
        expect((await db.getSource(legacy.id))?.originalObjectPath).toBeNull();

        // A newly uploaded file keeps its storage key so it can re-process.
        const path = "org/org_x/knowledge/abc.pdf";
        const stored = await db.createSource({
          collectionId: collection.id,
          name: "syllabus.pdf",
          kind: "file",
          originalObjectPath: path,
        });
        expect((await db.getSource(stored.id))?.originalObjectPath).toBe(path);

        await db.updateSource(stored.id, { originalObjectPath: null });
        expect((await db.getSource(stored.id))?.originalObjectPath).toBeNull();
      });

      it("round-trips the Crawl4AI provider and its remote task id", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Crawl4AI provider state",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Crawl4AI crawl",
          kind: "website",
          config: {
            url: "https://x.edu",
            crawlerProvider: "crawl4ai",
            resolvedCrawlerProvider: "crawl4ai",
            crawlRunId: "task-abc",
            crawlDatasetId: "task-abc",
          },
        });

        expect((await db.getSource(source.id))?.config).toMatchObject({
          crawlerProvider: "crawl4ai",
          resolvedCrawlerProvider: "crawl4ai",
          crawlRunId: "task-abc",
          crawlDatasetId: "task-abc",
        });
        // Move out of `processing` so it doesn't join the crawl-claim batch below.
        await db.updateSource(source.id, { status: "ready" });
      });

      it("claims an oldest-first bounded batch and skips already leased Sources", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name: "Crawl queue" });
        const first = await db.createSource({
          collectionId: collection.id,
          name: "First crawl",
          kind: "website",
          config: { crawlRunId: "run-1", crawlDatasetId: "dataset-1" },
        });
        const later = await db.createSource({
          collectionId: collection.id,
          name: "Later crawl",
          kind: "website",
          config: { crawlRunId: "run-2", crawlDatasetId: "dataset-2" },
        });

        const claim = {
          workerId: "worker-1",
          now: "2026-07-09T10:00:00.000Z",
          staleBefore: "2026-07-09T08:00:00.000Z",
          limit: 1,
        };
        const [firstClaim] = await db.claimProcessingCrawlSources(claim);
        const [secondClaim] = await db.claimProcessingCrawlSources({
          ...claim,
          workerId: "worker-2",
        });
        expect(new Set([firstClaim.sourceId, secondClaim.sourceId])).toEqual(
          new Set([first.id, later.id])
        );
      });

      // A leased Source without a crawlRunId never joins the batch claim above,
      // so these single-lease fixtures cannot interfere with it.
      const leasedSource = async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Lease Collection",
        });
        // createSource defaults to `processing`, the leasable state.
        return db.createSource({
          collectionId: collection.id,
          name: "Leased crawl",
          kind: "website",
          config: { url: "https://lease.edu" },
        });
      };

      it("renews a lease for the owning worker only, and renewal extends it", async () => {
        const source = await leasedSource();
        // Renewing a lease that was never claimed proves nothing, refuse.
        expect(
          await db.renewProcessingCrawlSourceClaim({
            sourceId: source.id,
            workerId: "worker-1",
            now: "2026-07-12T10:00:00.000Z",
          })
        ).toBe(false);

        expect(
          await db.claimProcessingCrawlSource({
            sourceId: source.id,
            workerId: "worker-1",
            now: "2026-07-12T10:00:00.000Z",
            staleBefore: "2026-07-12T08:00:00.000Z",
          })
        ).toBe(true);

        // Only the claiming worker renews; a foreign worker's renew fails.
        expect(
          await db.renewProcessingCrawlSourceClaim({
            sourceId: source.id,
            workerId: "worker-2",
            now: "2026-07-12T11:00:00.000Z",
          })
        ).toBe(false);
        expect(
          await db.renewProcessingCrawlSourceClaim({
            sourceId: source.id,
            workerId: "worker-1",
            now: "2026-07-12T12:00:00.000Z",
          })
        ).toBe(true);

        // The renewal moved the lease timestamp: a takeover that would have
        // succeeded against the original claim time now sees a fresh lease.
        expect(
          await db.claimProcessingCrawlSource({
            sourceId: source.id,
            workerId: "worker-2",
            now: "2026-07-12T12:30:00.000Z",
            staleBefore: "2026-07-12T11:00:00.000Z",
          })
        ).toBe(false);

        // Once the lease IS stale, another worker takes over and the previous
        // owner's renew stops succeeding.
        expect(
          await db.claimProcessingCrawlSource({
            sourceId: source.id,
            workerId: "worker-2",
            now: "2026-07-12T14:00:00.000Z",
            staleBefore: "2026-07-12T13:00:00.000Z",
          })
        ).toBe(true);
        expect(
          await db.renewProcessingCrawlSourceClaim({
            sourceId: source.id,
            workerId: "worker-1",
            now: "2026-07-12T14:01:00.000Z",
          })
        ).toBe(false);
      });

      it("stops renewing once the Source leaves processing", async () => {
        const source = await leasedSource();
        await db.claimProcessingCrawlSource({
          sourceId: source.id,
          workerId: "worker-1",
          now: "2026-07-12T10:00:00.000Z",
          staleBefore: "2026-07-12T08:00:00.000Z",
        });
        await db.updateSource(source.id, { status: "ready" });
        expect(
          await db.renewProcessingCrawlSourceClaim({
            sourceId: source.id,
            workerId: "worker-1",
            now: "2026-07-12T10:30:00.000Z",
          })
        ).toBe(false);
      });

      it("releases a lease only for the owning worker, freeing it for the next claim", async () => {
        const source = await leasedSource();
        await db.claimProcessingCrawlSource({
          sourceId: source.id,
          workerId: "worker-1",
          now: "2026-07-12T10:00:00.000Z",
          staleBefore: "2026-07-12T08:00:00.000Z",
        });

        // A foreign worker's release is a no-op: the owner still holds it.
        await db.releaseProcessingCrawlSourceClaim({
          sourceId: source.id,
          workerId: "worker-2",
        });
        expect(
          await db.renewProcessingCrawlSourceClaim({
            sourceId: source.id,
            workerId: "worker-1",
            now: "2026-07-12T10:10:00.000Z",
          })
        ).toBe(true);

        // The owner's release clears the lease…
        await db.releaseProcessingCrawlSourceClaim({
          sourceId: source.id,
          workerId: "worker-1",
        });
        expect(
          await db.renewProcessingCrawlSourceClaim({
            sourceId: source.id,
            workerId: "worker-1",
            now: "2026-07-12T10:20:00.000Z",
          })
        ).toBe(false);

        // …so another worker claims it immediately, no staleness required.
        expect(
          await db.claimProcessingCrawlSource({
            sourceId: source.id,
            workerId: "worker-2",
            now: "2026-07-12T10:30:00.000Z",
            staleBefore: "2026-07-12T08:00:00.000Z",
          })
        ).toBe(true);
      });
    });

    describe("assistant availability", () => {
      it("monitors only published targets and deduplicates five-minute samples", async () => {
        const assistant=await newAssistant();
        expect((await db.listPublishedAvailabilityTargets(ctx.organizationId)).some(a=>a.id===assistant.id)).toBe(false);
        await db.createPublication(assistant.id,buildPublicationConfig(assistant,await db.listFlows(assistant.id),[]));
        expect(await db.listPublishedAvailabilityTargets(ctx.organizationId)).toContainEqual({id:assistant.id,organizationId:ctx.organizationId,title:assistant.title});
        const now=new Date(), base=Math.floor(now.getTime()/300000)*300000;
        const check={assistantId:assistant.id,organizationId:ctx.organizationId,checkedAt:new Date(base).toISOString(),status:"up" as const,latencyMs:120,issue:null};
        await systemDb.recordAssistantAvailability([check]);
        await systemDb.recordAssistantAvailability([{...check,checkedAt:new Date(base+1000).toISOString(),status:"down",issue:"timeout"}]);
        await systemDb.recordAssistantAvailability([{...check,checkedAt:new Date(base-300000).toISOString(),status:"degraded",issue:"slow_response"}]);
        const from=new Date(base-600000).toISOString(), to=new Date(base+300000).toISOString();
        const facts=(await db.getAssistantAvailability(ctx.organizationId,from,to)).filter(f=>f.assistantId===assistant.id);
        expect(facts.map(f=>[f.status,f.checks]).sort()).toEqual([["degraded",1],["up",1]]);
        expect((await db.getAssistantAvailability(ctx.foreignOrganizationId,from,to)).some(f=>f.assistantId===assistant.id)).toBe(false);
        await expect(systemDb.recordAssistantAvailability([{...check,checkedAt:new Date(base-900000).toISOString(),organizationId:ctx.foreignOrganizationId}])).rejects.toBeDefined();
        await db.deletePublications(assistant.id);
        expect((await db.listPublishedAvailabilityTargets(ctx.organizationId)).some(a=>a.id===assistant.id)).toBe(false);
      });
    });

    describe("publications", () => {
      it("versions monotonically and serves the latest snapshot", async () => {
        const assistant = await newAssistant();
        const flows = await db.listFlows(assistant.id);
        const config = buildPublicationConfig(assistant, flows, []);
        const v1 = await db.createPublication(assistant.id, config);
        const v2 = await db.createPublication(assistant.id, {
          ...config,
          assistant: { ...config.assistant, nickname: "Second" },
        });
        expect(v1.version).toBe(1);
        expect(v2.version).toBe(2);
        const latest = await db.getLatestPublication(assistant.id);
        expect(latest?.version).toBe(2);
        expect(latest?.config.assistant.nickname).toBe("Second");
      });

      it("lands two publishes started together, each with its own version", async () => {
        const assistant = await newAssistant();
        const config = buildPublicationConfig(assistant, await db.listFlows(assistant.id), []);
        const [a, b] = await Promise.all([
          db.createPublication(assistant.id, config),
          db.createPublication(assistant.id, config),
        ]);
        expect([a.version, b.version].sort()).toEqual([1, 2]);
      });
    });

    describe("provider connections", () => {
      it("keeps personal AI subscriptions disabled until the Organization opts in", async () => {
        expect(
          await db.getPersonalAiSubscriptionsAllowed(ctx.organizationId)
        ).toBe(false);
        await db.setPersonalAiSubscriptionsAllowed(ctx.organizationId, true);
        expect(
          await db.getPersonalAiSubscriptionsAllowed(ctx.organizationId)
        ).toBe(true);
        await db.setPersonalAiSubscriptionsAllowed(ctx.organizationId, false);
        expect(
          await db.getPersonalAiSubscriptionsAllowed(ctx.organizationId)
        ).toBe(false);
      });

      it("carries the Organization's embedding choice on every connection (#437)", async () => {
        const openai = await db.createProviderConnection(ctx.organizationId, {
          type: "api_key",
          provider: "openai",
          displayName: "OpenAI",
          encryptedKey: "sealed-openai",
          keyHint: "...ai",
        });
        const local = await db.createProviderConnection(ctx.organizationId, {
          type: "api_key",
          provider: "openai_compatible",
          displayName: "Local Ollama",
          encryptedKey: null,
          keyHint: "",
          config: {
            kind: "openai_compatible",
            baseUrl: "http://localhost:11434/v1",
            chatModel: "llama3.1:8b",
            embeddingModel: "nomic-embed-text",
          },
        });

        // Default: no choice, so the runtime keeps its automatic order.
        const before = await db.listProviderConnections(ctx.organizationId);
        expect(before.every((c) => !c.preferredForEmbedding)).toBe(true);

        // Choosing one marks exactly that connection, for every reader.
        await db.setEmbeddingConnectionId(ctx.organizationId, local.id);
        const chosen = await db.listProviderConnections(ctx.organizationId);
        expect(
          chosen.filter((c) => c.preferredForEmbedding).map((c) => c.id)
        ).toEqual([local.id]);

        // Re-choosing moves the flag rather than adding a second one.
        await db.setEmbeddingConnectionId(ctx.organizationId, openai.id);
        const moved = await db.listProviderConnections(ctx.organizationId);
        expect(
          moved.filter((c) => c.preferredForEmbedding).map((c) => c.id)
        ).toEqual([openai.id]);

        // Deleting the chosen connection returns the org to the automatic
        // order instead of leaving a dangling reference.
        await db.deleteProviderConnection(openai.id);
        const orphaned = await db.listProviderConnections(ctx.organizationId);
        expect(orphaned.every((c) => !c.preferredForEmbedding)).toBe(true);

        // Clearing the choice explicitly is the other way back.
        await db.setEmbeddingConnectionId(ctx.organizationId, local.id);
        await db.setEmbeddingConnectionId(ctx.organizationId, null);
        const cleared = await db.listProviderConnections(ctx.organizationId);
        expect(cleared.every((c) => !c.preferredForEmbedding)).toBe(true);

        await db.deleteProviderConnection(local.id);
      });

      it("stores API-key connections with encrypted secrets and empty config", async () => {
        const connection = await db.createProviderConnection(ctx.organizationId, {
          type: "api_key",
          provider: "anthropic",
          displayName: "Production key",
          encryptedKey: "sealed-secret",
          keyHint: "...cret",
          createdBy: ctx.userId,
        });

        expect(connection).toMatchObject({
          organizationId: ctx.organizationId,
          type: "api_key",
          provider: "anthropic",
          displayName: "Production key",
          encryptedKey: "sealed-secret",
          keyHint: "...cret",
          createdBy: ctx.userId,
          config: {},
        });
        expect(
          (await db.listProviderConnections(ctx.organizationId)).some(
            (c) => c.id === connection.id && c.encryptedKey === "sealed-secret"
          )
        ).toBe(true);
      });

      it("stores federated connections with non-secret config and no encrypted key", async () => {
        const connection = await db.createProviderConnection(ctx.organizationId, {
          type: "federated",
          provider: "google",
          displayName: "Demo Vertex",
          encryptedKey: null,
          keyHint: "",
          createdBy: ctx.userId,
          config: {
            kind: "google_vertex",
            projectId: "demo-project",
            location: "europe-west4",
            workloadIdentityAudience:
              "//iam.googleapis.com/projects/123/locations/global/workloadIdentityPools/ciele/providers/vercel",
            serviceAccountEmail: "ciele-runtime@demo-project.iam.gserviceaccount.com",
          },
        });

        expect(connection).toMatchObject({
          organizationId: ctx.organizationId,
          type: "federated",
          provider: "google",
          displayName: "Demo Vertex",
          encryptedKey: null,
          keyHint: "",
          createdBy: ctx.userId,
          config: {
            kind: "google_vertex",
            projectId: "demo-project",
            location: "europe-west4",
            serviceAccountEmail: "ciele-runtime@demo-project.iam.gserviceaccount.com",
          },
        });
      });

      it("round-trips Anthropic WIF federated config without a secret", async () => {
        const connection = await db.createProviderConnection(ctx.organizationId, {
          type: "federated",
          provider: "anthropic",
          displayName: "Anthropic WIF",
          encryptedKey: null,
          keyHint: "",
          createdBy: ctx.userId,
          config: {
            kind: "anthropic_wif",
            workloadIdentityAudience: "anthropic-audience",
            organizationId: "org_123",
            workspaceId: "wrkspc_123",
          },
        });

        expect(connection).toMatchObject({
          organizationId: ctx.organizationId,
          type: "federated",
          provider: "anthropic",
          encryptedKey: null,
          keyHint: "",
          config: {
            kind: "anthropic_wif",
            workloadIdentityAudience: "anthropic-audience",
            organizationId: "org_123",
            workspaceId: "wrkspc_123",
          },
        });
      });

      it("round-trips Azure OpenAI as a distinct federated provider without a secret", async () => {
        const connection = await db.createProviderConnection(ctx.organizationId, {
          type: "federated",
          provider: "azure_openai",
          displayName: "Azure OpenAI",
          encryptedKey: null,
          keyHint: "",
          createdBy: ctx.userId,
          config: {
            kind: "azure_openai",
            tenantId: "tenant-1",
            endpoint: "https://example.openai.azure.com",
            deployment: "gpt-4.1",
            clientId: "client-1",
            audience: "https://cognitiveservices.azure.com/.default",
          },
        });

        expect(connection).toMatchObject({
          organizationId: ctx.organizationId,
          type: "federated",
          provider: "azure_openai",
          encryptedKey: null,
          keyHint: "",
          config: {
            kind: "azure_openai",
            tenantId: "tenant-1",
            endpoint: "https://example.openai.azure.com",
            deployment: "gpt-4.1",
            clientId: "client-1",
            audience: "https://cognitiveservices.azure.com/.default",
          },
        });
      });
    });

    describe("improvement proposals (Suggested Fix)", () => {
      it("drafts, replaces, accepts, and dismisses a proposal", async () => {
        const improvement = await db.createImprovement(ctx.organizationId, {
          title: "Bad answer about resets",
        });
        expect(await db.getImprovementProposal(improvement.id)).toBeNull();

        const drafted = await db.createImprovementProposal({
          improvementId: improvement.id,
          organizationId: ctx.organizationId,
          payload: {
            draftQuestion: "How do I reset my password?",
            draftAnswer: "Use the Identity Portal.",
            rationale: "The answer missed the portal step.",
            sources: [{ conceptId: "c1", conceptTitle: "Reset", sourceName: "kb.pdf" }],
            model: "test-model",
            targetAssistantId: "a1",
            targetCollectionId: null,
          },
        });
        expect(drafted.status).toBe("draft");
        expect(drafted.payload.draftQuestion).toBe("How do I reset my password?");

        // Re-drafting replaces (at most one live proposal per improvement).
        const redrafted = await db.createImprovementProposal({
          improvementId: improvement.id,
          organizationId: ctx.organizationId,
          payload: { ...drafted.payload, draftAnswer: "Updated." },
        });
        const fetched = await db.getImprovementProposal(improvement.id);
        expect(fetched?.id).toBe(redrafted.id);
        expect(fetched?.payload.draftAnswer).toBe("Updated.");

        // Addressed by its own id too (#770): the org-pinned view has to
        // answer "whose is this proposal?" before it lets an update through,
        // and it holds the proposal id, not the Improvement's.
        const byId = await db.getImprovementProposalById(redrafted.id);
        expect(byId?.id).toBe(redrafted.id);
        expect(byId?.organizationId).toBe(ctx.organizationId);
        expect(await db.getImprovementProposalById("no-such-proposal")).toBeNull();

        const accepted = await db.updateImprovementProposal(redrafted.id, {
          status: "accepted",
          acceptedConceptId: "concept-99",
        });
        expect(accepted.status).toBe("accepted");
        expect(accepted.acceptedConceptId).toBe("concept-99");

        const dismissed = await db.updateImprovementProposal(redrafted.id, {
          status: "dismissed",
          dismissReason: "Not a real gap",
        });
        expect(dismissed.status).toBe("dismissed");
        expect(dismissed.dismissReason).toBe("Not a real gap");
      });
    });

    describe("memory documents & Projects (#771)", () => {
      const projects = () => db.table("projects");
      const newProject = (over: Record<string, unknown> = {}) =>
        projects().insert({
          organizationId: ctx.organizationId,
          name: "Atlas",
          key: projectKey(),
          ...over,
        });

      it("creates a Project from a name alone, live and unarchived", async () => {
        const project = await newProject();
        expect(project.organizationId).toBe(ctx.organizationId);
        expect(project.description).toBe("");
        expect(project.archived).toBe(false);
      });

      it("archives without deleting: the row and its decisions stay", async () => {
        const project = await newProject();
        await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner: { scope: "project", projectId: project.id },
          body: "We ship on Thursdays.",
        });
        const archived = await projects().update(project.id, { archived: true });
        expect(archived.archived).toBe(true);
        // Whether an archived Project reaches a prompt is the runtime's rule
        // (`projectInjects`); the document itself is still readable here.
        const doc = await db.getMemoryDocument(ctx.organizationId, {
          scope: "project",
          projectId: project.id,
        });
        expect(doc?.body).toBe("We ship on Thursdays.");
      });

      it("has no document until something writes one", async () => {
        // The state every Member and every Teammate starts in, and it injects
        // nothing. Absent is a real answer, not an error.
        expect(
          await db.getMemoryDocument(ctx.organizationId, {
            scope: "user",
            memberId: ctx.userId,
          })
        ).toBeNull();
      });

      it("writes each layer against its own owner, and keeps them apart", async () => {
        const teammate = await db.table("teammates").insert({
          organizationId: ctx.organizationId,
          ownerId: ctx.userId,
          name: "Nora",
        });
        const project = await newProject({ name: "Beacon" });

        await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner: { scope: "user", memberId: ctx.userId },
          body: "Prefers short answers.",
        });
        await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner: { scope: "agent", teammateId: teammate.id },
          body: "- 2026-08-01: the docs call it a Collection, not a folder",
        });
        await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner: { scope: "project", projectId: project.id },
          body: "We ship on Thursdays.",
        });

        const user = await db.getMemoryDocument(ctx.organizationId, {
          scope: "user",
          memberId: ctx.userId,
        });
        const agent = await db.getMemoryDocument(ctx.organizationId, {
          scope: "agent",
          teammateId: teammate.id,
        });
        const projectDoc = await db.getMemoryDocument(ctx.organizationId, {
          scope: "project",
          projectId: project.id,
        });
        expect(user?.scope).toBe("user");
        expect(user?.body).toBe("Prefers short answers.");
        expect(agent?.scope).toBe("agent");
        expect(projectDoc?.scope).toBe("project");
        // Exactly one owner column set on each, the exclusive-or check's whole
        // point: the scope cannot disagree with the ids.
        expect([user!.memberId, user!.teammateId, user!.projectId].filter(Boolean))
          .toHaveLength(1);
      });

      it("rewrites in place rather than accumulating documents", async () => {
        const owner = { scope: "user" as const, memberId: ctx.userId };
        const first = await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner,
          body: "First.",
        });
        const second = await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner,
          body: "Second.",
        });
        expect(second.id).toBe(first.id);
        expect(second.body).toBe("Second.");
      });

      it("refuses a write based on a version that has since changed", async () => {
        const project = await db.table("projects").insert({
          organizationId: ctx.organizationId,
          name: "Lost update",
          key: projectKey(),
        });
        const owner = { scope: "project" as const, projectId: project.id };
        // Nobody had written it yet, and a writer that saw that goes first.
        const base = await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner,
          body: "B0",
          expectedUpdatedAt: null,
        });
        // Two writers read B0; the first lands.
        const first = await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner,
          body: "B1",
          expectedUpdatedAt: base.updatedAt,
        });
        // The second was written from B0 too, and must not erase B1.
        await expect(
          db.writeMemoryDocument({
            organizationId: ctx.organizationId,
            owner,
            body: "B2",
            expectedUpdatedAt: base.updatedAt,
          })
        ).rejects.toThrow(/changed since it was read/);
        expect((await db.getMemoryDocument(ctx.organizationId, owner))?.body).toBe("B1");
        // And a writer that saw no document refuses to create over one.
        await expect(
          db.writeMemoryDocument({
            organizationId: ctx.organizationId,
            owner,
            body: "B3",
            expectedUpdatedAt: null,
          })
        ).rejects.toThrow(/changed since it was read/);
        expect(first.body).toBe("B1");
      });

      it("records who wrote what, and keeps the body it replaced", async () => {
        // An Agent-layer document, so the case owns its own history: the User
        // layer is keyed on the one member this suite runs as, and every test
        // that writes it appends to the same list.
        const nora = await db.table("teammates").insert({
          organizationId: ctx.organizationId,
          ownerId: ctx.userId,
          name: "Nora",
        });
        const owner = { scope: "agent" as const, teammateId: nora.id };
        await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner,
          body: "Prefers short answers.",
          authorId: ctx.userId,
        });
        const doc = await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner,
          body: "Prefers short answers. Works in CET.",
          note: "Added their timezone",
          teammateId: nora.id,
          authorId: ctx.userId,
        });

        const entries = await db.listMemoryDocumentEntries(ctx.organizationId, doc.id);
        expect(entries).toHaveLength(2);
        // Newest first, and the newest carries who/when/what plus the body it
        // replaced, which is what makes the next test a restore.
        expect(entries[0].note).toBe("Added their timezone");
        expect(entries[0].teammateId).toBe(nora.id);
        expect(entries[0].authorId).toBe(ctx.userId);
        expect(entries[0].bodyBefore).toBe("Prefers short answers.");
        // The first write replaced nothing.
        expect(entries[1].bodyBefore).toBe("");
      });

      it("reverts to the body an entry replaced, and records the revert too", async () => {
        const reverter = await db.table("teammates").insert({
          organizationId: ctx.organizationId,
          ownerId: ctx.userId,
          name: "Reverter",
        });
        const owner = { scope: "agent" as const, teammateId: reverter.id };
        await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner,
          body: "Trustworthy.",
        });
        const doc = await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner,
          body: "Something the teammate got wrong.",
          note: "A bad write",
        });

        const [latest] = await db.listMemoryDocumentEntries(ctx.organizationId, doc.id);
        const reverted = await db.revertMemoryDocument({
          entryId: latest.id,
          authorId: ctx.userId,
        });
        expect(reverted.body).toBe("Trustworthy.");

        // Append-only: undoing a write is another write, so the history shows
        // both rather than a hole where the bad one used to be.
        const entries = await db.listMemoryDocumentEntries(ctx.organizationId, doc.id);
        expect(entries).toHaveLength(3);
        expect(entries[0].note).toContain("Revert");
        expect(entries[0].bodyBefore).toBe("Something the teammate got wrong.");
      });

      it("caps a write at the injection limit, so stored is what is injected", async () => {
        const doc = await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner: { scope: "user", memberId: ctx.userId },
          body: "x".repeat(20_000),
        });
        expect(doc.body.length).toBeLessThanOrEqual(4_000);
      });

      it("deleting a Project takes its decisions with it", async () => {
        const project = await newProject({ name: "Doomed" });
        await db.writeMemoryDocument({
          organizationId: ctx.organizationId,
          owner: { scope: "project", projectId: project.id },
          body: "Decisions nobody will need.",
        });
        await projects().delete(project.id);
        expect(
          await db.getMemoryDocument(ctx.organizationId, {
            scope: "project",
            projectId: project.id,
          })
        ).toBeNull();
      });

      it("attaches a Teammate to at most one Project, and detaches on delete", async () => {
        const project = await newProject({ name: "Attached" });
        const teammate = await db.table("teammates").insert({
          organizationId: ctx.organizationId,
          ownerId: ctx.userId,
          name: "Nora",
        });
        expect(teammate.projectId).toBeNull();

        const attached = await db
          .table("teammates")
          .update(teammate.id, { projectId: project.id });
        expect(attached.projectId).toBe(project.id);

        // Deleting the Project detaches rather than cascading: losing a project
        // must not take the Teammate that read it.
        await projects().delete(project.id);
        expect((await db.table("teammates").get(teammate.id))?.projectId).toBeNull();
      });

      it("keeps a Teammate's Starters, and none until some are written", async () => {
        const table = db.table("teammates");
        const owned = { organizationId: ctx.organizationId, ownerId: ctx.userId };
        const plain = await table.insert({ ...owned, name: "No starters" });
        expect(plain.starters ?? null).toBeNull();
        const starters = ["What is late?", "Draft a reply: "];
        const teammate = await table.insert({ ...owned, name: "Starters", starters });
        expect((await table.get(teammate.id))?.starters).toEqual(starters);
        expect((await table.update(teammate.id, { starters: null })).starters).toBeNull();
      });

      it("reads a Teammate's model source as automatic until one is pinned", async () => {
        const teammate = await db.table("teammates").insert({
          organizationId: ctx.organizationId,
          ownerId: ctx.userId,
          name: "Pinned",
        });
        expect(teammate.modelSource ?? null).toBeNull();
        const pinned = await db
          .table("teammates")
          .update(teammate.id, {
            modelSource: "platform_gateway",
            allowedModels: [
              { provider: "google", modelId: "gemini-3.5-flash", source: "ai_gateway" },
            ],
          });
        expect(pinned.modelSource).toBe("platform_gateway");
        const read = await db.table("teammates").get(teammate.id);
        expect(read?.modelSource).toBe("platform_gateway");
        expect(read?.allowedModels?.[0]?.source).toBe("ai_gateway");
      });
    });

    describe("Routines (#772)", () => {
      const routines = () => db.table("teammateRoutines");
      const newRoutine = async (over: Record<string, unknown> = {}) => {
        const teammate = await db.table("teammates").insert({
          organizationId: ctx.organizationId,
          ownerId: ctx.userId,
          name: "Nora",
        });
        return routines().insert({
          organizationId: ctx.organizationId,
          teammateId: teammate.id,
          instruction: "Triage yesterday's visitor feedback.",
          cadence: "daily",
          createdBy: ctx.userId,
          ...over,
        });
      };

      it("creates one enabled, at the default hour, never run", async () => {
        const routine = await newRoutine();
        expect(routine.cadence).toBe("daily");
        expect(routine.hour).toBe(8);
        expect(routine.enabled).toBe(true);
        expect(routine.lastRunAt).toBeNull();
        expect(routine.lastStatus).toBeNull();
      });

      it("over-fetches only enabled routines whose last run is old enough", async () => {
        const fresh = await newRoutine();
        const ran = await newRoutine({ instruction: "Recently run." });
        const off = await newRoutine({ instruction: "Disabled.", enabled: false });
        await routines().update(off.id, { enabled: false });
        await db.claimTeammateRoutine(ran.id, null, "2026-08-20T08:00:00.000Z");

        const due = await db.listDueRoutineCandidates({
          before: "2026-08-20T00:00:00.000Z",
          limit: 50,
        });
        const ids = due.map((routine) => routine.id);
        // Never run: a candidate, because the exact rule is the caller's.
        expect(ids).toContain(fresh.id);
        // Ran after the cutoff, and disabled: neither is a candidate.
        expect(ids).not.toContain(ran.id);
        expect(ids).not.toContain(off.id);
      });

      it("claims once: a second tick on the same lease gets nothing", async () => {
        const routine = await newRoutine();
        const first = await db.claimTeammateRoutine(
          routine.id,
          null,
          "2026-08-20T08:00:00.000Z"
        );
        expect(first?.lastRunAt).toBe("2026-08-20T08:00:00.000Z");

        // The losing tick read the same `null` and gets refused, which is what
        // keeps two overlapping cron runs from running one routine twice.
        const second = await db.claimTeammateRoutine(
          routine.id,
          null,
          "2026-08-20T08:00:01.000Z"
        );
        expect(second).toBeNull();
        expect((await routines().get(routine.id))?.lastRunAt).toBe(
          "2026-08-20T08:00:00.000Z"
        );
      });

      it("claims again on the next window, from the value it now holds", async () => {
        const routine = await newRoutine();
        await db.claimTeammateRoutine(routine.id, null, "2026-08-20T08:00:00.000Z");
        const next = await db.claimTeammateRoutine(
          routine.id,
          "2026-08-20T08:00:00.000Z",
          "2026-08-21T08:00:00.000Z"
        );
        expect(next?.lastRunAt).toBe("2026-08-21T08:00:00.000Z");
      });

      it("records an outcome without touching what somebody edited mid-run", async () => {
        const routine = await newRoutine();
        await db.claimTeammateRoutine(routine.id, null, "2026-08-20T08:00:00.000Z");
        // The author rewrote the instruction while the run was in flight.
        await routines().update(routine.id, { instruction: "Rewritten." });
        await db.recordTeammateRoutineRun(routine.id, {
          status: "failed",
          detail: "No provider credential",
        });

        const after = await routines().get(routine.id);
        expect(after?.lastStatus).toBe("failed");
        expect(after?.lastDetail).toBe("No provider credential");
        // The run record wrote outcome columns only; it did not put the old
        // instruction back.
        expect(after?.instruction).toBe("Rewritten.");
        expect(after?.lastRunAt).toBe("2026-08-20T08:00:00.000Z");
      });

      it("goes with the Teammate it belongs to", async () => {
        const routine = await newRoutine();
        await db.table("teammates").delete(routine.teammateId);
        expect(await routines().get(routine.id)).toBeNull();
      });
    });

    describe("evaluation tables", () => {
      it("stores dataset and run snapshots and pages runs by offset", async () => {
        const assistant = await newAssistant();
        const examples = [{
          id: "eval-contract-1",
          inputs: { question: "Where is my order?" },
          reference_outputs: { answer_contains: ["order"] },
        }];
        const dataset = await db.table("evaluationDatasets").insert({
          organizationId: ctx.organizationId,
          name: "Eval contract",
          examples,
        });
        const runs = db.table("evaluationRuns");
        const run = await runs.insert({
          organizationId: ctx.organizationId,
          assistantId: assistant.id,
          assistantName: assistant.title,
          assistantModel: { provider: assistant.modelProvider, modelId: assistant.modelId },
          datasetId: dataset.id,
          datasetName: dataset.name,
          examples,
          stage: "answer",
          candidates: [
            { provider: "openai", modelId: "gpt-5.4-mini" },
            { provider: "google", modelId: "gemini-3.5-flash" },
          ],
        });
        expect(run.status).toBe("running");
        const finished = await runs.update(run.id, { status: "completed", results: [] });
        expect(finished.datasetName).toBe(dataset.name);
        expect(finished.examples).toEqual(examples);
        const filter = { organizationId: ctx.organizationId, assistantId: assistant.id, datasetId: dataset.id, stage: "answer" as const };
        expect(await runs.count(filter)).toBe(1);
        expect(await runs.count({ ...filter, stage: "classifier" })).toBe(0);
        expect(await runs.count({ ...filter, error: null })).toBe(1);
        const all = await runs.list({ organizationId: ctx.organizationId }, { orderBy: "createdAt", ascending: true });
        const offset = all.findIndex((item) => item.id === run.id);
        expect(await runs.list({ organizationId: ctx.organizationId }, { orderBy: "createdAt", ascending: true, limit: 1, offset })).toEqual([finished]);
        expect(await runs.list({ organizationId: ctx.foreignOrganizationId })).not.toContainEqual(finished);
      });
    });

    describe("Contacts", () => {
      const sso = async (subjectId: string, metadata: Record<string, string> = {}) => {
        const assistant = await newAssistant();
        return db.createConversation({ assistantId: assistant.id, subjectType: "sso", subjectId, metadata });
      };
      const visitor = async (subjectId = `visitor-${shortId()}`) => {
        const assistant = await newAssistant();
        return db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId });
      };
      const linkOf = async (conversationId: string) =>
        (await db.table("contactConversations").list({ conversationId }, { orderBy: "firstSeenAt", limit: 1 }))[0] ?? null;
      const contactOf = async (conversationId: string) => (await linkOf(conversationId))!.contactId;
      const mail = (name: string) => `${name}-${shortId().toLowerCase()}@contacts.example`;
      const say = (conversationId: string) =>
        db.appendMessage({ conversationId, role: "user", content: [{ type: "text", text: "hi" }] });

      it("makes one Contact for one sign-in, whatever the Assistant", async () => {
        const subject = `sub-${shortId()}`;
        const email = mail("Ada");
        const first = await sso(subject, { ssoClaimName: "name", ssoClaimValue: "Ada Rossi" });
        const second = await sso(subject);
        const id = await contactOf(first.id);
        expect(await linkOf(second.id)).toMatchObject({ contactId: id, matchedBy: "sso", organizationId: ctx.organizationId });

        // The identity claim can arrive after the row.
        await db.updateConversationMetadata(second.id, { userEmail: email });
        const message = await say(first.id);
        const summary = (await db.getContactSummary(id))!;
        expect(summary).toMatchObject({
          contact: { id, name: "Ada Rossi", email: email.toLowerCase(), fields: [] },
          subjects: [subject],
          seesEveryAssistant: true,
          sameEmailContactId: null,
          conversationCount: 2,
          ratingAverage: null,
          ratingCount: 0,
          tickets: [],
        });
        expect(Date.parse(summary.lastSeenAt!)).toBe(Date.parse(message.createdAt));
      });

      it("counts ratings, escalations, thumbs and the latest language", async () => {
        const subject = `sub-${shortId()}`;
        const first = await sso(subject);
        const second = await sso(subject);
        await db.updateConversationMetadata(first.id, { csatScore: 5, escalated: true, language: "en-US" });
        await db.updateConversationMetadata(second.id, { csatScore: 4, language: "it-IT" });
        const answer = await db.appendMessage({ conversationId: first.id, role: "assistant", content: [{ type: "text", text: "a" }] });
        await db.setMessageFeedback(answer.id, 1);
        await new Promise((resolve) => setTimeout(resolve, 5));
        await say(second.id);
        expect(await db.getContactSummary(await contactOf(first.id))).toMatchObject({
          ratingAverage: 4.5, ratingCount: 2, escalatedCount: 1, thumbsUp: 1, thumbsDown: 0, language: "it-IT",
        });
      });

      it("joins a verified email to a Contact that only typed it", async () => {
        const email = mail("Bo");
        const typed = await visitor();
        await say(typed.id);
        await systemDb.identifyConversationContact(typed.id, ` ${email.toUpperCase()} `, "Bo Typed");
        const id = await contactOf(typed.id);
        expect((await linkOf(typed.id))?.matchedBy).toBe("typed_email");
        const row = async () =>
          (await db.getContactsPage(ctx.organizationId, { search: email })).contacts;
        expect(await row()).toMatchObject([{ id, name: "Bo Typed", email: email.toLowerCase(), signedIn: false, conversationCount: 1 }]);

        const signedIn = await sso(`sub-${shortId()}`, { userEmail: email });
        expect(await contactOf(signedIn.id)).toBe(id);
        expect(await row()).toMatchObject([{ id, name: "Bo Typed", signedIn: true, conversationCount: 2 }]);
      });

      it("links nobody else, and never lets a typed value speak for a sign-in", async () => {
        const email = mail("Cy");
        const signedIn = await sso(`sub-${shortId()}`, { userEmail: email });
        const id = await contactOf(signedIn.id);
        await systemDb.identifyConversationContact(signedIn.id, mail("Other"), "Other");
        expect((await db.getContactSummary(id))?.contact).toMatchObject({ email: email.toLowerCase(), name: null });

        // Somebody types that address: their Conversation joins, their name does not.
        const typed = await visitor();
        await systemDb.identifyConversationContact(typed.id, email, "Not Cy");
        expect(await contactOf(typed.id)).toBe(id);
        expect((await db.getContactSummary(id))?.contact.name).toBeNull();
        // A second form changes nothing, and neither does a value that is no email.
        await systemDb.identifyConversationContact(typed.id, mail("Second"));
        expect(await contactOf(typed.id)).toBe(id);
        const plain = await visitor();
        await systemDb.identifyConversationContact(plain.id, "not an email", "Dee");
        expect(await linkOf(plain.id)).toBeNull();

        const assistant = await newAssistant();
        const preview = await db.createConversation({
          assistantId: assistant.id, subjectType: "member", subjectId: ctx.userId, metadata: { userEmail: mail("Member") },
        });
        const teammate = await db.table("teammates").insert({ organizationId: ctx.organizationId, name: "Contact mate", ownerId: ctx.userId });
        const chat = await db.createConversation({ teammateId: teammate.id, subjectType: "member", subjectId: ctx.userId });
        for (const conversation of [preview, chat]) {
          await systemDb.identifyConversationContact(conversation.id, mail("Member"));
          expect(await linkOf(conversation.id)).toBeNull();
        }
      });

      it("pages newest last seen first, inside one Organization", async () => {
        const tag = shortId().toLowerCase();
        const ids: string[] = [];
        for (const name of ["one", "two", "three"]) {
          const conversation = await visitor();
          await systemDb.identifyConversationContact(conversation.id, `${name}@${tag}.example`, name);
          await say(conversation.id);
          ids.unshift(await contactOf(conversation.id));
          await new Promise((resolve) => setTimeout(resolve, 5));
        }
        const first = await db.getContactsPage(ctx.organizationId, { search: tag, limit: 2 });
        const second = await db.getContactsPage(ctx.organizationId, { search: tag, limit: 2, cursor: first.nextCursor });
        expect([...first.contacts, ...second.contacts].map((contact) => contact.id)).toEqual(ids);
        expect([first.available, second.nextCursor]).toEqual([true, null]);
        expect((await db.getContactsPage(ctx.foreignOrganizationId, { search: tag })).contacts).toEqual([]);
      });

      it("merges two Contacts, and the kept one wins", async () => {
        const keepConversation = await visitor();
        const dropConversation = await sso(`sub-${shortId()}`, { ssoClaimName: "name", ssoClaimValue: "Dropped" });
        const email = mail("Keep");
        await systemDb.identifyConversationContact(keepConversation.id, email);
        const [keep, dropped] = [await contactOf(keepConversation.id), await contactOf(dropConversation.id)];
        await db.table("contacts").update(keep, { fields: [{ label: "Plan", value: "kept" }] });
        await db.table("contacts").update(dropped, { fields: [{ label: " plan ", value: "lost" }, { label: "City", value: "Rome" }] });
        await db.table("contactNotes").insert({ organizationId: ctx.organizationId, contactId: dropped, authorMemberId: ctx.userId, body: "note" });

        await expect(db.mergeContacts(keep, keep)).rejects.toThrow(/itself/);
        await db.mergeContacts(keep, dropped);
        expect(await db.getContactSummary(dropped)).toBeNull();
        expect(await db.getContactSummary(keep)).toMatchObject({
          contact: {
            name: "Dropped", email: email.toLowerCase(),
            fields: [{ label: "Plan", value: "kept" }, { label: "City", value: "Rome" }],
          },
          subjects: [dropConversation.subjectId],
          conversationCount: 2,
        });
        expect(await db.table("contactNotes").list({ contactId: keep })).toMatchObject([{ body: "note", editedAt: null }]);

        const other = await visitor();
        await systemDb.identifyConversationContact(other.id, mail("Full"));
        const full = await contactOf(other.id);
        await db.table("contacts").update(full, {
          fields: Array.from({ length: 19 }, (_, index) => ({ label: `L${index}`, value: "v" })),
        });
        await expect(db.mergeContacts(keep, full)).rejects.toThrow(/more than 20 fields/);
        expect(await db.getContactSummary(full)).not.toBeNull();
      });

      it("erases a person whole, or nothing at all under legal hold", async () => {
        const subject = `sub-${shortId()}`;
        const email = mail("Eve");
        const first = await sso(subject, { userEmail: email });
        const second = await sso(subject);
        const id = await contactOf(first.id);
        const answer = await db.appendMessage({ conversationId: first.id, role: "assistant", content: [{ type: "text", text: "a" }] });
        const improvement = await db.createImprovement(ctx.organizationId, { title: "Quotes Eve" });
        await db.linkImprovementMessage(improvement.id, answer.id);
        const memorySubject = { organizationId: ctx.organizationId, subjectId: subject };
        const fact = { text: "Likes tea", embedding: null, conversationId: first.id };
        await db.upsertMemories(memorySubject, [fact]);
        await db.table("contactNotes").insert({ organizationId: ctx.organizationId, contactId: id, authorMemberId: ctx.userId, body: "note" });

        await db.setConversationLegalHold(second.id, true);
        expect(await db.previewContactErasure(id)).toMatchObject({
          conversations: 2, held: 1, memories: 1, notes: 1, webhookConversationIds: [], tickets: [],
          improvements: [{ id: improvement.id, seq: improvement.seq }],
        });
        await expect(db.eraseContact(id)).rejects.toThrow(/legal hold/);
        expect(await db.getContactSummary(id)).toMatchObject({ conversationCount: 2 });
        expect(await db.listMemories(memorySubject)).toHaveLength(1);

        await db.setConversationLegalHold(second.id, false);
        await db.eraseContact(id);
        expect(await db.getContactSummary(id)).toBeNull();
        expect([await db.getConversation(first.id), await db.getConversation(second.id)]).toEqual([null, null]);
        expect(await db.listMemories(memorySubject)).toEqual([]);
        expect(await db.table("contactNotes").list({ contactId: id })).toEqual([]);
        expect(await db.getImprovement(improvement.id)).not.toBeNull();

        // Writing again starts from nothing.
        await new Promise((resolve) => setTimeout(resolve, 5));
        const back = await sso(subject, { userEmail: email });
        const fresh = await contactOf(back.id);
        expect(fresh).not.toBe(id);
        expect(await db.getContactSummary(fresh)).toMatchObject({ conversationCount: 1, contact: { fields: [] } });
      });

      it("sweeps a Contact only once it has no Conversation left", async () => {
        const conversation = await visitor();
        await systemDb.identifyConversationContact(conversation.id, mail("Fay"));
        const id = await contactOf(conversation.id);
        const past = new Date(Date.now() - 86_400_000).toISOString();
        const future = new Date(Date.now() + 86_400_000).toISOString();
        await systemDb.deleteExpiredContacts(ctx.organizationId, future);
        expect(await db.getContactSummary(id)).not.toBeNull();
        await db.deleteConversation(conversation.id);
        expect(await db.getContactSummary(id)).toMatchObject({ conversationCount: 0, lastSeenAt: null });
        await systemDb.deleteExpiredContacts(ctx.organizationId, past);
        await systemDb.deleteExpiredContacts(ctx.foreignOrganizationId, future);
        expect(await db.getContactSummary(id)).not.toBeNull();
        expect(await systemDb.deleteExpiredContacts(ctx.organizationId, future)).toBeGreaterThanOrEqual(1);
        expect(await db.getContactSummary(id)).toBeNull();
      });
    });

    describe("long-term memories (#664)", () => {
      const subject = () => `entra-sub-${shortId()}`;
      const memorySubject = (
        subjectId: string,
        organizationId = ctx.organizationId
      ) => ({ organizationId, subjectId });

      it("defaults the org toggle off and round-trips it", async () => {
        expect(await db.getMemoryEnabled(ctx.organizationId)).toBe(false);
        await db.setMemoryEnabled(ctx.organizationId, true);
        expect(await db.getMemoryEnabled(ctx.organizationId)).toBe(true);
        await db.setMemoryEnabled(ctx.organizationId, false);
        expect(await db.getMemoryEnabled(ctx.organizationId)).toBe(false);
      });

      it("upserts memories with provenance, deduplicates on write, lists newest first", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "sso",
          subjectId: "entra-sub-mem",
        });
        const subjectId = subject();
        const first = await db.upsertMemories(memorySubject(subjectId), [
          { text: "Prefers email over phone", embedding: null, conversationId: conversation.id },
          { text: "Runs the Milan branch", embedding: null, conversationId: conversation.id },
        ]);
        expect(first).toBe(2);

        // Exact-text dedupe: re-promoting the same fact writes nothing new,
        // whether the duplicate is pre-existing or inside the same batch.
        const second = await db.upsertMemories(memorySubject(subjectId), [
          { text: "Prefers email over phone", embedding: null },
          { text: "Speaks Italian", embedding: null },
          { text: "Speaks Italian", embedding: null },
        ]);
        expect(second).toBe(1);

        const listed = await db.listMemories(memorySubject(subjectId));
        expect(listed).toHaveLength(3);
        expect(listed[0].text).toBe("Speaks Italian"); // newest first
        const withProvenance = listed.find((m) => m.text === "Runs the Milan branch");
        expect(withProvenance?.conversationId).toBe(conversation.id);
        expect(withProvenance?.subjectId).toBe(subjectId);
        expect(withProvenance?.createdAt).toBeTruthy();
        expect((await db.getMemory(listed[0].id))?.id).toBe(listed[0].id);
        expect(await db.getMemory(`missing-${shortId()}`)).toBeNull();
      });

      it("caps memories per subject by dropping the oldest", async () => {
        const subjectId = subject();
        const batch = (from: number, count: number) =>
          Array.from({ length: count }, (_, i) => ({
            text: `fact number ${from + i}`,
            embedding: null,
          }));
        await db.upsertMemories(memorySubject(subjectId), batch(0, MEMORIES_PER_SUBJECT_CAP));
        await db.upsertMemories(memorySubject(subjectId), batch(MEMORIES_PER_SUBJECT_CAP, 2));
        const listed = await db.listMemories(memorySubject(subjectId));
        expect(listed).toHaveLength(MEMORIES_PER_SUBJECT_CAP);
        const texts = listed.map((m) => m.text);
        expect(texts).toContain(`fact number ${MEMORIES_PER_SUBJECT_CAP + 1}`);
        expect(texts).not.toContain("fact number 0");
        expect(texts).not.toContain("fact number 1");
      });

      it("recalls semantically when embeddings are present (match path on both impls)", async () => {
        // Orthogonal unit vectors in the platform's 1536-dim convention: the
        // query leans toward axis 0, so the color memory must rank first,
        // on the vector path (Supabase match_memories) and the lexical
        // fallback (mock) alike, since the query keywords agree.
        const axis = (i: number) => {
          const v = new Array(1536).fill(0);
          v[i] = 1;
          return v;
        };
        const query = new Array(1536).fill(0);
        query[0] = 0.9;
        query[1] = 0.1;

        const subjectId = subject();
        await db.upsertMemories(memorySubject(subjectId), [
          { text: "Favorite color is blue", embedding: axis(0) },
          { text: "Allergic to peanuts", embedding: axis(1) },
        ]);
        const results = await db.searchMemories(memorySubject(subjectId), {
          embedding: query,
          text: "favorite color",
          limit: 1,
        });
        expect(results).toHaveLength(1);
        expect(results[0].text).toBe("Favorite color is blue");
        expect(results[0].similarity).toBeGreaterThan(0);
      });

      it("scopes memories to organization and subject, searches lexically, deletes and wipes", async () => {
        const mine = subject();
        const other = subject();
        const assistant = await newAssistant();
        const sourceConversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "sso",
          subjectId: mine,
        });
        await db.upsertMemories(memorySubject(mine), [
          {
            text: "Always ships orders to the Berlin warehouse",
            embedding: null,
            conversationId: sourceConversation.id,
          },
          { text: "Has a premium plan subscription", embedding: null },
        ]);
        await db.upsertMemories(memorySubject(other), [
          { text: "Berlin warehouse is their favorite topic too", embedding: null },
        ]);

        // Another subject's memories never surface in list or search.
        const results = await db.searchMemories(memorySubject(mine), {
          embedding: null,
          text: "berlin warehouse shipping",
        });
        expect(results.length).toBeGreaterThan(0);
        expect(results[0].text).toBe("Always ships orders to the Berlin warehouse");
        expect(
          (await db.listMemories(memorySubject(other))).some((m) =>
            m.text.startsWith("Always ships")
          )
        ).toBe(false);
        // A foreign organization's scope sees nothing for the same subject key.
        expect(
          await db.listMemories(memorySubject(mine, ctx.foreignOrganizationId))
        ).toHaveLength(0);

        // Per-memory delete (erasure, one item).
        const listed = await db.listMemories(memorySubject(mine));
        await db.deleteMemory(listed[0].id);
        expect(await db.listMemories(memorySubject(mine))).toHaveLength(1);

        // Full wipe (erasure, whole subject) touches only that subject.
        await db.deleteSubjectMemories(memorySubject(mine));
        expect(await db.listMemories(memorySubject(mine))).toHaveLength(0);
        expect(await db.listMemories(memorySubject(other))).toHaveLength(1);

        // A queued extraction from a pre-erasure Conversation cannot
        // recreate the deleted subject data after the wipe returns.
        expect(
          await db.upsertMemories(memorySubject(mine), [
            {
              text: "Always ships orders to the Berlin warehouse",
              embedding: null,
              conversationId: sourceConversation.id,
            },
          ])
        ).toBe(0);
        expect(await db.listMemories(memorySubject(mine))).toHaveLength(0);
      });

      it("lists memory subjects with counts and the latest SSO claim value (#666)", async () => {
        const first = subject();
        const second = subject();
        await db.upsertMemories(memorySubject(first), [
          { text: "Prefers pickup over delivery", embedding: null },
          { text: "Contact hours are afternoons", embedding: null },
        ]);
        await db.upsertMemories(memorySubject(second), [
          { text: "Renewed the annual plan", embedding: null },
        ]);

        // The claim value rides the subject's latest SSO conversation.
        const assistant = await newAssistant();
        await db.createConversation({
          assistantId: assistant.id,
          subjectType: "sso",
          subjectId: first,
          metadata: { ssoClaimName: "email", ssoClaimValue: "person@example.com" },
        });

        const subjects = await db.listMemorySubjects(ctx.organizationId);
        const mine = subjects.find((s) => s.subjectId === first);
        const theirs = subjects.find((s) => s.subjectId === second);
        expect(mine).toMatchObject({
          memoryCount: 2,
          claimValue: "person@example.com",
        });
        expect(mine?.lastMemoryAt).toBeTruthy();
        expect(theirs).toMatchObject({ memoryCount: 1, claimValue: null });

        const firstPage = await systemDb.listMemorySubjectsPage(
          ctx.organizationId,
          { limit: 1 }
        );
        expect(firstPage.items).toHaveLength(1);
        expect(firstPage.nextCursor).toBeTruthy();
        const deletedAnchor = firstPage.items[0]!.subjectId;
        await db.deleteSubjectMemories(memorySubject(deletedAnchor));
        const secondPage = await systemDb.listMemorySubjectsPage(
          ctx.organizationId,
          { limit: 1, cursor: firstPage.nextCursor }
        );
        expect(secondPage.items).toHaveLength(1);
        expect(secondPage.items[0]?.subjectId).not.toBe(
          deletedAnchor
        );
        await expect(
          systemDb.listMemorySubjectsPage(ctx.organizationId, {
            limit: 1,
            cursor: "[]",
          })
        ).rejects.toThrow("Invalid memory subject cursor");

        // Foreign organizations never see these subjects.
        const foreign = await db.listMemorySubjects(ctx.foreignOrganizationId);
        expect(foreign.some((s) => s.subjectId === first)).toBe(false);

        // Wiping the subject removes its row entirely.
        await db.deleteSubjectMemories(memorySubject(first));
        const after = await db.listMemorySubjects(ctx.organizationId);
        expect(after.some((s) => s.subjectId === first)).toBe(false);
      });

      it("serializes a whole-subject wipe against concurrent promotion writes", async () => {
        const subjectId = subject();
        const assistant = await newAssistant();
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "sso",
          subjectId,
        });
        const ref = memorySubject(subjectId);

        await Promise.all([
          db.upsertMemories(ref, [
            {
              text: "A promotion racing with erasure",
              embedding: null,
              conversationId: conversation.id,
            },
          ]),
          db.deleteSubjectMemories(ref),
        ]);

        expect(await db.listMemories(ref)).toHaveLength(0);
      });
    });

    describe("verbatim re-ingest input (ADR-0025)", () => {
      it("lists Sources that still hold a rewritten Concept, and only those", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name: "Rewritten KB" });
        const concept = async (name: string, by: string) => {
          const source = await db.createSource({
            collectionId: collection.id,
            name,
            kind: "text",
          });
          await db.createConcept({
            collectionId: collection.id,
            sourceId: source.id,
            path: `${name}.md`,
            frontmatter: {
              type: "Document",
              title: name,
              generated: { by, at: "2026-09-01T00:00:00.000Z" },
            },
            body: `${name} body`,
          });
          return source;
        };
        const rewritten = await concept("rewritten", "okf-enricher/claude-sonnet-5");
        const verbatim = await concept("verbatim", "process:okf-ingest-passthrough");

        const listed = await systemDb.listEnrichedSources(1_000);

        expect(listed).toContainEqual({
          sourceId: rewritten.id,
          collectionId: collection.id,
        });
        expect(listed.map((row) => row.sourceId)).not.toContain(verbatim.id);
        expect(await systemDb.listEnrichedSources(0)).toEqual([]);
      });
    });

    describe("message ownership", () => {
      it("resolves the conversation a message belongs to", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-owner",
        });
        const message = await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: [{ type: "text", text: "an answer" }],
        });
        const resolved = await db.getConversationForMessage(message.id);
        expect(resolved?.id).toBe(conversation.id);
        expect(await db.getConversationForMessage("missing")).toBeNull();
      });

    });

    describe("conversations & messages", () => {
      describe("human operators (#1082, #1083)", () => {
        it("lets exactly one Member take a Conversation over", async () => {
          const assistant = await newAssistant();
          const conversation = await newConversation(assistant.id);
          expect(conversation.operator?.state ?? "ai").toBe("ai");
          const now = "2026-10-21T10:00:00.000Z";
          const first = await db.takeOverConversation({
            conversationId: conversation.id,
            memberId: ctx.userId,
            memberName: "Dana",
            now,
          });
          expect(first?.operator).toMatchObject({
            state: "held",
            memberId: ctx.userId,
            memberName: "Dana",
          });
          // The compare-and-set: a second take-over finds it held and loses.
          const second = await db.takeOverConversation({
            conversationId: conversation.id,
            memberId: ctx.userId,
            memberName: "Someone else",
            now,
          });
          expect(second).toBeNull();
          expect((await db.getConversation(conversation.id))?.operator?.memberName).toBe("Dana");
        });

        it("releases only for the holder, and the AI answers again", async () => {
          const assistant = await newAssistant();
          const conversation = await newConversation(assistant.id);
          await db.takeOverConversation({
            conversationId: conversation.id,
            memberId: ctx.userId,
            memberName: "Dana",
            now: "2026-10-21T10:00:00.000Z",
          });
          expect(
            await db.releaseConversation({
              conversationId: conversation.id,
              memberId: "00000000-0000-4000-8000-00000000dead",
            })
          ).toBeNull();
          const released = await db.releaseConversation({
            conversationId: conversation.id,
            memberId: ctx.userId,
          });
          expect(released?.operator).toMatchObject({ state: "ai", memberId: null });
          expect(
            await db.releaseConversation({ conversationId: conversation.id, memberId: null })
          ).toBeNull();
        });

        it("stores operator and system messages apart from AI answers", async () => {
          const assistant = await newAssistant();
          const conversation = await newConversation(assistant.id);
          const line = await db.appendOperatorMessage({
            conversationId: conversation.id,
            role: "system",
            text: "Dana joined the conversation",
            authorMemberId: ctx.userId,
            authorName: "Dana",
          });
          const reply = await db.appendOperatorMessage({
            conversationId: conversation.id,
            role: "operator",
            text: "Hi, I can help with that.",
            authorMemberId: ctx.userId,
            authorName: "Dana",
          });
          expect(reply).toMatchObject({
            role: "operator",
            authorName: "Dana",
            authorMemberId: ctx.userId,
            content: [{ type: "text", text: "Hi, I can help with that." }],
          });
          const transcript = await db.listMessages(conversation.id);
          expect(transcript.map((message) => message.role)).toEqual(["system", "operator"]);
          expect((await db.listMessagesSince(conversation.id, line.createdAt)).map((m) => m.id)).toContain(reply.id);

          // Feedback rates AI answers only.
          await db.setMessageFeedback(reply.id, -1, "negative");
          expect((await db.getMessage(reply.id))?.feedback).toBe(0);
        });

        it("starts a wait, refuses one on a held Conversation, and lists both states", async () => {
          const assistant = await newAssistant();
          const desk = await db.createHelpDesk(ctx.organizationId, { name: "Assignment contract" });
          await db.table("helpDeskOperators").insert({ organizationId: ctx.organizationId, helpDeskId: desk.id, memberId: ctx.userId, capacity: 50 });
          const presence = await db.table("operatorPresence").insert({ organizationId: ctx.organizationId, memberId: ctx.userId, status: "available" });
          const waiting = await newConversation(assistant.id);
          const held = await newConversation(assistant.id);
          // Live, not fixed: the list skips waits older than the longest timeout.
          const now = new Date().toISOString();
          const started = await db.startConversationWait({
            conversationId: waiting.id,
            helpDeskId: desk.id,
            channelId: "channel-1",
            timeoutMinutes: 5,
            now,
          });
          expect(started?.operator).toMatchObject({
            state: "waiting",
            waitingHelpDeskId: desk.id,
            waitingChannelId: "channel-1",
            waitTimeoutMinutes: 5,
            assignedMemberId: null,
          });
          expect(Date.parse(started!.operator!.waitingSince!)).toBe(Date.parse(now));

          await db.takeOverConversation({
            conversationId: held.id,
            memberId: ctx.userId,
            memberName: "Dana",
            now,
          });
          expect(
            await db.startConversationWait({
              conversationId: held.id,
              helpDeskId: desk.id,
              channelId: "channel-1",
              timeoutMinutes: 5,
              now,
            })
          ).toBeNull();

          const assigned = await db.assignWaitingConversation({
            conversationId: waiting.id,
            memberId: ctx.userId,
            now,
          });
          expect(assigned?.operator?.assignedMemberId).toBe(ctx.userId);
          const notices = await db.table("memberNotifications").list({ conversationId: waiting.id });
          expect(notices).toHaveLength(1);
          expect(notices[0].id.length).toBeLessThanOrEqual(64);
          expect(notices[0]).toMatchObject({ kind: "conversation_assigned", recipientId: ctx.userId, taskId: null, projectId: null });
          await db.assignWaitingConversation({ conversationId: waiting.id, memberId: ctx.userId, now });
          expect(await db.table("memberNotifications").list({ conversationId: waiting.id })).toHaveLength(1);
          // First assignment wins (#1084): a racing second one does not land.
          expect(
            await db.assignWaitingConversation({ conversationId: waiting.id, memberId: "00000000-0000-4000-8000-00000000beef", now })
          ).toBeNull();
          expect(
            await db.assignWaitingConversation({ conversationId: held.id, memberId: ctx.userId, now })
          ).toBeNull();

          const listed = (await db.listOperatorConversations(ctx.organizationId)).map((c) => c.id);
          expect(listed).toEqual(expect.arrayContaining([waiting.id, held.id]));
          expect(await db.listOperatorConversations(ctx.missingOrganizationId)).toEqual([]);

          // The assignment is history the tie-break reads (#1084).
          const assignments = await db.listOperatorAssignments(ctx.organizationId, "2026-01-01T00:00:00.000Z");
          expect(assignments).toContainEqual({ memberId: ctx.userId, assignedAt: expect.any(String) });
          expect(await db.listOperatorAssignments(ctx.missingOrganizationId, "2026-10-01T00:00:00.000Z")).toEqual([]);

          // Taking a waiting Conversation over ends the wait.
          const taken = await db.takeOverConversation({
            conversationId: waiting.id,
            memberId: ctx.userId,
            memberName: "Dana",
            now,
          });
          expect(taken?.operator).toMatchObject({ state: "held", waitingSince: null });
          await db.table("operatorPresence").delete(presence.id);
        });

        it("opens a Conversation when a person has something to do, and only then", async () => {
          const assistant = await newAssistant();
          const wait = (conversationId: string, now: string) =>
            db.startConversationWait({ conversationId, helpDeskId: "desk", channelId: "channel", timeoutMinutes: 5, now });
          const triage = async (id: string) => (await db.getConversation(id))?.triage;
          const say = (conversationId: string, role: "user" | "assistant", requestId?: string) =>
            db.appendMessage({ conversationId, role, requestId, content: [{ type: "text", text: "hi" }] });
          const change = (id: string, patch: ConversationTriagePatch) =>
            db.triageConversations({ ids: [id], patch, actorId: ctx.userId });

          const plain = await newConversation(assistant.id);
          expect(plain.triage).toEqual({
            status: null, openedAt: null, closedAt: null, priority: "none", labelIds: [],
            assigneeMemberId: null, assignedAt: null, assignedBy: null,
          });
          await say(plain.id, "user");
          expect((await triage(plain.id))?.status).toBeNull();

          // An escalation opens; a second one reopens; other metadata does nothing.
          await db.updateConversationMetadata(plain.id, { browser: "Safari" });
          expect((await triage(plain.id))?.status).toBeNull();
          await db.updateConversationMetadata(plain.id, { escalated: true, escalatedAt: "2026-12-01T10:00:00.000Z" });
          expect(await triage(plain.id)).toMatchObject({ status: "open", openedAt: expect.any(String), closedAt: null });
          const [closed] = await change(plain.id, { status: "closed" });
          expect(closed?.triage).toMatchObject({ status: "closed", openedAt: null, closedAt: expect.any(String) });
          await db.updateConversationMetadata(plain.id, { browser: "Firefox" });
          expect((await triage(plain.id))?.status).toBe("closed");
          await db.updateConversationMetadata(plain.id, { escalated: true, escalatedAt: "2026-12-01T11:00:00.000Z" });
          expect((await triage(plain.id))?.status).toBe("open");

          // Only a new Visitor message reopens a closed one, and a retried turn writes none.
          await say(plain.id, "user", "turn-1");
          await change(plain.id, { status: "closed", priority: "high" });
          await say(plain.id, "assistant");
          await say(plain.id, "user", "turn-1");
          await db.appendOperatorMessage({ conversationId: plain.id, role: "system", text: "Dana left", authorMemberId: ctx.userId, authorName: "Dana" });
          expect((await triage(plain.id))?.status).toBe("closed");
          await say(plain.id, "user", "turn-2");
          expect(await triage(plain.id)).toMatchObject({ status: "open", priority: "high" });

          // Assigning opens one without a status, and leaves a closed one closed.
          const assigned = await newConversation(assistant.id);
          expect((await change(assigned.id, { assigneeId: ctx.userId }))[0]?.triage).toMatchObject({
            status: "open", assigneeMemberId: ctx.userId, assignedAt: expect.any(String), assignedBy: ctx.userId,
          });
          await change(assigned.id, { status: "closed", assigneeId: null });
          expect(await triage(assigned.id)).toMatchObject({ assigneeMemberId: null, assignedAt: null, assignedBy: null });
          expect((await change(assigned.id, { assigneeId: ctx.userId }))[0]?.triage?.status).toBe("closed");

          // A wait opens, and opens again when it restarts. A takeover assigns the holder.
          const waited = await newConversation(assistant.id);
          expect((await wait(waited.id, new Date().toISOString()))?.triage?.status).toBe("open");
          expect(await change(waited.id, { status: "closed" })).toEqual([]);
          // A wait that ran out can be closed.
          await wait(waited.id, "2026-01-01T10:00:00.000Z");
          expect((await change(waited.id, { status: "closed" }))[0]?.triage?.status).toBe("closed");
          expect((await wait(waited.id, "2026-01-01T11:00:00.000Z"))?.triage?.status).toBe("open");
          const held = await db.takeOverConversation({
            conversationId: waited.id, memberId: ctx.userId, memberName: "Dana", now: new Date().toISOString(),
          });
          expect(held?.triage).toMatchObject({ status: "open", assigneeMemberId: ctx.userId, assignedBy: ctx.userId });
          expect(await change(waited.id, { status: "closed", priority: "low" })).toEqual([]);
          expect(await triage(waited.id)).toMatchObject({ status: "open", priority: "none" });
          const released = await db.releaseConversation({ conversationId: waited.id, memberId: ctx.userId });
          expect(released?.triage).toMatchObject({ status: "open", assigneeMemberId: ctx.userId });
        });

        it("starts response clocks once, and ends them with the first reply and the close", async () => {
          const assistant = await newAssistant();
          const desk = await db.createHelpDesk(ctx.organizationId, { name: "Clock desk" });
          const system = ctx.systemDb ?? db;
          const { id: conversationId } = await newConversation(assistant.id);
          const start = (kind: "first_reply" | "solve", startedAt: string, dueAt: string, on = conversationId) =>
            system.startResponseTargets([
              { organizationId: ctx.organizationId, conversationId: on, helpDeskId: desk.id, kind, startedAt, warnAt: startedAt, dueAt },
            ]);
          const clocks = async (on = conversationId) =>
            (await db.listResponseTargets(ctx.organizationId, { conversationIds: [on] })).map((row) => ({
              ...row,
              startedAt: new Date(row.startedAt).toISOString(),
            }));
          const say = (role: "system" | "operator", on = conversationId) =>
            db.appendOperatorMessage({ conversationId: on, role, text: "Hi", authorMemberId: ctx.userId, authorName: "Dana" });
          const setStatus = (status: "open" | "closed", on = conversationId) =>
            db.triageConversations({ ids: [on], patch: { status }, actorId: ctx.userId });
          const [old, past, future] = ["2020-01-01T10:00:00.000Z", "2020-01-01T11:00:00.000Z", "2100-01-01T00:00:00.000Z"];

          await start("first_reply", old, future);
          await start("solve", old, future);
          // A second request before any reply keeps the first start.
          await start("first_reply", past, future);
          expect((await clocks()).map((row) => [row.kind, row.startedAt, row.doneAt]).sort()).toEqual([
            ["first_reply", old, null],
            ["solve", old, null],
          ]);

          // Taking over writes a system line, which is not a reply.
          await say("system");
          expect((await clocks()).every((row) => row.doneAt === null)).toBe(true);
          await say("operator");
          const replied = (await clocks()).find((row) => row.kind === "first_reply");
          expect(replied).toMatchObject({ doneAt: expect.any(String), helpDeskId: desk.id, conversationId });
          await say("operator");
          expect((await clocks()).find((row) => row.kind === "first_reply")).toEqual(replied);

          // A new request after a reply: a new reply clock, the same solve clock.
          await start("first_reply", past, future);
          await start("solve", past, future);
          expect((await clocks()).map((row) => row.kind).sort()).toEqual(["first_reply", "first_reply", "solve"]);

          // Closed in time without a reply, that clock goes; the solve clock ends.
          await setStatus("closed");
          expect((await clocks()).map((row) => row.kind).sort()).toEqual(["first_reply", "solve"]);
          const solved = (await clocks()).find((row) => row.kind === "solve");
          expect(solved?.doneAt).toEqual(expect.any(String));
          await setStatus("open");
          await setStatus("closed");
          expect((await clocks()).find((row) => row.kind === "solve")).toEqual(solved);

          // Closed late without a reply, it stays as missed.
          const late = await newConversation(assistant.id);
          const later = await newConversation(assistant.id);
          await start("first_reply", old, past, late.id);
          await start("first_reply", old, "2020-01-02T00:00:00.000Z", later.id);
          await start("solve", old, future, later.id);
          const dueBy = async (limit: number) =>
            (await db.listResponseTargets(ctx.organizationId, { lateAt: "2021-01-01T00:00:00.000Z", limit })).map((row) => row.conversationId);
          expect(await dueBy(10)).toEqual([late.id, later.id]);
          expect(await dueBy(1)).toEqual([late.id]);
          expect(await db.listResponseTargets(ctx.missingOrganizationId, { conversationIds: [late.id] })).toEqual([]);
          await setStatus("open", late.id);
          await setStatus("closed", late.id);
          expect(await clocks(late.id)).toMatchObject([{ kind: "first_reply", doneAt: expect.any(String) }]);
          expect(await dueBy(10)).toEqual([later.id]);

          await db.deleteHelpDesk(desk.id);
          expect((await clocks(later.id)).map((row) => row.helpDeskId)).toEqual([null, null]);
          await db.deleteConversation(later.id);
          expect(await clocks(later.id)).toEqual([]);
        });

        it("sorts many Conversations, filters by each value, and never moves the row", async () => {
          const assistant = await newAssistant();
          const label = (name: string) =>
            db.table("taskLabels").insert({ organizationId: ctx.organizationId, name: `${name} ${assistant.id}`, color: "blue" });
          const [refund, urgent] = [await label("Refund"), await label("Urgent")];
          const [a, b, c] = [await newConversation(assistant.id), await newConversation(assistant.id), await newConversation(assistant.id)];
          const updatedAt = (await db.getConversation(a.id))?.updatedAt;
          const written = await db.triageConversations({
            ids: [a.id, b.id, "missing"],
            patch: { status: "open", priority: "urgent", addLabelIds: [refund.id, urgent.id, refund.id] },
            actorId: ctx.userId,
          });
          expect(written.map((row) => row.id).sort()).toEqual([a.id, b.id].sort());
          expect(written[0]?.triage?.labelIds).toEqual([refund.id, urgent.id]);
          await db.triageConversations({
            ids: [b.id],
            patch: { status: "closed", assigneeId: ctx.userId, removeLabelIds: [urgent.id] },
            actorId: ctx.userId,
          });
          expect((await db.getConversation(b.id))?.triage).toMatchObject({ priority: "urgent", labelIds: [refund.id] });
          expect((await db.getConversation(a.id))?.updatedAt).toBe(updatedAt);

          const found = async (query: Partial<InboxQuery>) =>
            (await db.getInboxPage(ctx.organizationId, { assistantId: assistant.id, staff: "include", ...query })).conversations
              .map((row) => row.id)
              .sort();
          expect(await found({ status: "open" })).toEqual([a.id]);
          expect(await found({ status: "closed" })).toEqual([b.id]);
          expect(await found({ status: "none" })).toEqual([c.id]);
          expect(await found({ priority: "urgent" })).toEqual([a.id, b.id].sort());
          expect(await found({ priority: "none" })).toEqual([c.id]);
          expect(await found({ assigneeId: ctx.userId })).toEqual([b.id]);
          expect(await found({ assigneeId: "none" })).toEqual([a.id, c.id].sort());
          expect(await found({ labelId: refund.id })).toEqual([a.id, b.id].sort());
          expect(await found({ labelId: refund.id, status: "closed", assigneeId: ctx.userId, priority: "urgent" })).toEqual([b.id]);
          expect(await found({ labelId: urgent.id, status: "closed" })).toEqual([]);

          const first = await db.getInboxPage(ctx.organizationId, { assistantId: assistant.id, priority: "urgent", limit: 1 });
          const second = await db.getInboxPage(ctx.organizationId, {
            assistantId: assistant.id, priority: "urgent", limit: 1, cursor: first.nextCursor,
          });
          expect([...first.conversations, ...second.conversations].map((row) => row.id).sort()).toEqual([a.id, b.id].sort());
          expect(second.nextCursor).toBeNull();
          expect(first.conversations[0]?.triage).toMatchObject({ priority: "urgent" });

          await systemDb.updateConversationMetadata(a.id, { flaggedAnswer: true });
          await systemDb.updateConversationMetadata(b.id, { flaggedAnswer: true });
          expect(await found({ flaggedAnswer: true, status: "open" })).toEqual([a.id]);

          // Deleting a Label takes it off every Conversation, and touches nothing else.
          await db.table("taskLabels").delete(refund.id);
          expect((await db.getConversation(a.id))?.triage).toMatchObject({ status: "open", labelIds: [urgent.id] });
          expect((await db.getConversation(b.id))?.triage?.labelIds).toEqual([]);
          await db.table("taskLabels").delete(urgent.id);
        });

        it("stores Organization Quick Texts with an optional folder (#1085)", async () => {
          const quickText = await db.table("quickTexts").insert({
            organizationId: ctx.organizationId,
            title: "Greeting",
            body: "Hi {{user.name}}, I can help with that.",
          });
          expect(quickText).toMatchObject({ folder: null, createdBy: null, title: "Greeting" });
          const moved = await db.table("quickTexts").update(quickText.id, { folder: "Openers" });
          expect(moved.folder).toBe("Openers");
          expect(
            (await db.table("quickTexts").list({ organizationId: ctx.organizationId })).map((row) => row.id)
          ).toContain(quickText.id);
          await db.table("quickTexts").delete(quickText.id);
          expect(await db.table("quickTexts").get(quickText.id)).toBeNull();
        });

        it("keeps an email thread beside its Conversation, open for a person from the first message", async () => {
          const assistant = await db.createAssistant(ctx.organizationId, { title: "Mail", description: "" });
          const addresses = systemDb.table("emailAddresses");
          const localPart = `mail-${shortId().toLowerCase()}`;
          const address = await addresses.insert({ organizationId: ctx.organizationId, assistantId: assistant.id, localPart });
          expect(address).toMatchObject({ enabled: true, createdBy: null });
          await expect(
            addresses.insert({ organizationId: ctx.organizationId, assistantId: assistant.id, localPart: `${localPart}-2` })
          ).rejects.toThrow();
          expect((await addresses.update(address.id, { enabled: false })).enabled).toBe(false);

          const conversation = await systemDb.createConversation({
            assistantId: assistant.id, subjectType: "visitor", subjectId: `s-${shortId()}`, title: "Invoice", metadata: { origin: "email" },
          });
          const chat = await systemDb.createConversation({
            assistantId: assistant.id, subjectType: "visitor", subjectId: `s-${shortId()}`, title: "Chat",
          });
          const correspondent = "ada@example.com";
          const thread = await systemDb.table("emailThreads").insert({
            id: conversation.id, organizationId: ctx.organizationId, addressId: address.id,
            replyToken: shortId(), correspondent, subject: "Invoice",
          });
          expect(await systemDb.table("emailThreads").get(conversation.id)).toEqual(thread);
          const append = (id: string) =>
            systemDb.appendMessage({ conversationId: id, role: "user", content: [{ type: "text", text: "hi" }], requestId: `email-${id}` });
          const message = await append(conversation.id);
          await append(chat.id);
          expect((await db.getConversation(conversation.id))?.triage?.status).toBe("open");
          expect((await db.getConversation(chat.id))?.triage?.status).toBeNull();

          const row = {
            id: message.id, organizationId: ctx.organizationId, conversationId: conversation.id, addressId: address.id,
            correspondent, direction: "in" as const, status: "received" as const, providerEmailId: `re-${message.id}`,
            attachments: [{ id: "f1", name: "a.pdf", size: 7 }], authentication: { dmarc: "pass" },
          };
          await systemDb.table("emailMessages").insert(row);
          await expect(systemDb.table("emailMessages").insert(row)).rejects.toThrow();
          expect(await db.table("emailMessages").list({ conversationId: conversation.id })).toMatchObject([
            { ...row, automatic: false, quotedText: null, sender: null },
          ]);
          await db.deleteConversation(conversation.id);
          expect(await db.table("emailMessages").get(message.id)).toBeNull();
          expect(await systemDb.table("emailThreads").get(conversation.id)).toBeNull();
        });

        it("stores desk operators with a default capacity and a Member's presence (#1084)", async () => {
          const desk = await db.createHelpDesk(ctx.organizationId, { name: "Operators desk" });
          const operator = await db.table("helpDeskOperators").insert({
            organizationId: ctx.organizationId,
            helpDeskId: desk.id,
            memberId: ctx.userId,
          });
          expect(operator.capacity).toBe(3);
          const updated = await db.table("helpDeskOperators").update(operator.id, { capacity: 5 });
          expect(updated.capacity).toBe(5);
          expect(
            (await db.table("helpDeskOperators").list({ helpDeskId: desk.id })).map((row) => row.memberId)
          ).toEqual([ctx.userId]);

          const presence = await db.table("operatorPresence").insert({
            organizationId: ctx.organizationId,
            memberId: ctx.userId,
            status: "available",
          });
          const renewedAt = new Date(Date.parse(presence.updatedAt) + 30_000).toISOString();
          expect(await db.renewOperatorPresence({ organizationId: ctx.organizationId, memberId: ctx.userId, now: renewedAt })).toBe(true);
          expect(await db.renewOperatorPresence({ organizationId: ctx.organizationId, memberId: ctx.userId, now: new Date(Date.parse(renewedAt) + 120_000).toISOString() })).toBe(false);
          expect((await db.table("operatorPresence").update(presence.id, { status: "away" })).status).toBe("away");
          expect(await db.renewOperatorPresence({ organizationId: ctx.organizationId, memberId: ctx.userId, now: new Date().toISOString() })).toBe(false);
          await db.table("operatorPresence").delete(presence.id);
          await db.table("helpDeskOperators").delete(operator.id);
        });
      });

      it("leases one idempotent conversation turn to one worker", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        const input = {
          conversationId: conversation.id,
          requestId: "00000000-0000-4000-8000-000000000201",
          workerId: "turn-worker-a",
          now: "2026-08-27T00:00:00.000Z",
          staleBefore: "2026-08-26T23:50:00.000Z",
        };
        const [a, b] = await Promise.all([
          systemDb.claimConversationTurn(input),
          systemDb.claimConversationTurn({ ...input, workerId: "turn-worker-b" }),
        ]);
        const winner = [a, b].find((claim) => claim.status === "claimed");
        const duplicate = [a, b].find((claim) => claim.status === "running");
        expect(winner?.leaseToken).toBeTruthy();
        expect(duplicate).toBeTruthy();

        const answer = await systemDb.commitConversationTurn({
          conversationId: conversation.id,
          requestId: input.requestId,
          leaseToken: winner!.leaseToken!,
          content: [{ type: "text", text: "answer" }],
          now: "2026-08-27T00:00:10.000Z",
        });
        expect(answer).not.toBeNull();
        await expect(
          systemDb.claimConversationTurn({
            ...input,
            workerId: "replay-worker",
            now: "2026-08-27T00:00:20.000Z",
          })
        ).resolves.toMatchObject({
          status: "completed",
          assistantMessageId: answer!.id,
        });
      });

      it("atomically rejects a stale turn before message and effects persist", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        const requestId = `stale-${crypto.randomUUID()}`;
        const first = await systemDb.claimConversationTurn({
          conversationId: conversation.id,
          requestId,
          workerId: "turn-worker-a",
          now: "2026-08-27T00:00:00.000Z",
          staleBefore: "2026-08-26T23:50:00.000Z",
        });
        const replacement = await systemDb.claimConversationTurn({
          conversationId: conversation.id,
          requestId,
          workerId: "turn-worker-b",
          now: "2026-08-27T00:20:00.000Z",
          staleBefore: "2026-08-27T00:10:00.000Z",
        });
        expect(first.status).toBe("claimed");
        expect(replacement.status).toBe("claimed");
        await expect(
          systemDb.commitConversationTurn({
            conversationId: conversation.id,
            requestId,
            leaseToken: first.leaseToken!,
            content: [{ type: "text", text: "stale" }],
            deferredEffects: [{ kind: "send_email", to: "x@example.com" }],
            now: "2026-08-27T00:20:01.000Z",
          })
        ).resolves.toBeNull();
        expect(
          (await db.listMessages(conversation.id)).filter(
            (message) => message.role === "assistant"
          )
        ).toEqual([]);
      });

      it("reuses a caller-stable conversation and each turn role message", async () => {
        const assistant = await newAssistant();
        const stableId = "turn-conversation-stable";
        const input = {
          id: stableId,
          assistantId: assistant.id,
          subjectType: "visitor" as const,
          subjectId: "stable-visitor",
          title: "first",
        };
        const [first, retry] = await Promise.all([
          db.createConversation(input),
          db.createConversation(input),
        ]);
        expect(first.id).toBe(stableId);
        expect(retry.id).toBe(stableId);

        const requestId = "00000000-0000-4000-8000-000000000202";
        const original = await db.appendMessage({
          conversationId: stableId,
          requestId,
          role: "user",
          content: [{ type: "text", text: "original" }],
        });
        const replay = await db.appendMessage({
          conversationId: stableId,
          requestId,
          role: "user",
          content: [{ type: "text", text: "changed retry" }],
        });
        expect(replay.id).toBe(original.id);
        expect(replay.content).toEqual([{ type: "text", text: "original" }]);
      });

      it("atomically enqueues, leases, and fences deferred turn effects", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        const message = await systemDb.appendMessage({
          conversationId: conversation.id,
          requestId: "00000000-0000-4000-8000-000000000203",
          role: "assistant",
          content: [{ type: "text", text: "queued" }],
          deferredEffects: [
            { kind: "create_improvement", title: "Durable effect" },
          ],
        });
        const claimNow = new Date(Date.now() + 60_000);
        const claimInput = {
          messageId: message.id,
          workerId: "effect-a",
          now: claimNow.toISOString(),
          staleBefore: new Date(claimNow.getTime() - 10 * 60_000).toISOString(),
          limit: 10,
        };
        const [a, b] = await Promise.all([
          systemDb.claimTurnEffects(claimInput),
          systemDb.claimTurnEffects({ ...claimInput, workerId: "effect-b" }),
        ]);
        expect(a.length + b.length).toBe(1);
        const effect = (a[0] ?? b[0])!;
        expect(effect.payload).toMatchObject({ title: "Durable effect" });
        expect(
          await systemDb.settleTurnEffect({
            id: effect.id,
            leaseToken: "00000000-0000-4000-8000-000000000204",
            now: "2026-08-27T00:01:01.000Z",
            succeeded: true,
          })
        ).toBe(false);
        expect(
          await systemDb.settleTurnEffect({
            id: effect.id,
            leaseToken: effect.leaseToken,
            now: "2026-08-27T00:01:02.000Z",
            succeeded: true,
          })
        ).toBe(true);
        expect(await systemDb.claimTurnEffects(claimInput)).toEqual([]);
      });

      const newConversation = async (assistantId: string) =>
        db.createConversation({
          assistantId,
          subjectType: "visitor",
          subjectId: "visitor-contract",
          title: "contract",
          metadata: { browser: "Firefox", os: "macOS" },
        });

      it("accepts SSO-signed subjects and keeps them apart from visitors (#662)", async () => {
        const assistant = await newAssistant();
        const ssoConversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "sso",
          subjectId: "entra-sub-1",
          title: "signed in",
          metadata: { ssoClaimName: "email", ssoClaimValue: "person@example.com" },
        });
        expect(ssoConversation.subjectType).toBe("sso");

        const stored = await db.getConversation(ssoConversation.id);
        expect(stored?.subjectType).toBe("sso");
        expect(stored?.metadata.ssoClaimName).toBe("email");
        expect(stored?.metadata.ssoClaimValue).toBe("person@example.com");

        // The same id under a different subject type is a different subject:
        // history queries never mix the two.
        await newConversation(assistant.id);
        const ssoList = await db.listConversations(
          assistant.id,
          "sso",
          "entra-sub-1"
        );
        expect(ssoList.map((c) => c.id)).toEqual([ssoConversation.id]);
        expect(
          await db.listConversations(assistant.id, "visitor", "entra-sub-1")
        ).toEqual([]);
      });

      it("shallow-merges metadata patches", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        await db.updateConversationMetadata(conversation.id, {
          escalated: true,
        });
        const after = await db.getConversation(conversation.id);
        expect(after?.metadata).toMatchObject({
          browser: "Firefox",
          os: "macOS",
          escalated: true,
        });
      });

      it("preserves concurrent conversation metadata patches", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: `metadata-race-${shortId()}`,
          metadata: { browser: "Safari" },
        });

        await Promise.all([
          db.updateConversationMetadata(conversation.id, { escalated: true }),
          db.updateConversationMetadata(conversation.id, { feedbackText: "Helpful" }),
        ]);

        expect((await db.getConversation(conversation.id))?.metadata).toMatchObject({
          browser: "Safari",
          escalated: true,
          feedbackText: "Helpful",
        });
      });

      it("appends concurrent referral links without dropping either", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "member",
          subjectId: `referral-race-${shortId()}`,
        });
        const first = {
          conversationId: "referral-1",
          teammateId: "teammate-1",
          teammateName: "Ada",
        };
        const second = {
          conversationId: "referral-2",
          teammateId: "teammate-2",
          teammateName: "Grace",
        };

        await Promise.all([
          db.appendConversationReferral(conversation.id, first),
          db.appendConversationReferral(conversation.id, second),
        ]);

        expect((await db.getConversation(conversation.id))?.metadata.referredTo).toEqual(
          expect.arrayContaining([first, second])
        );
      });

      it("fences concurrent session-state writers and preserves retried patches", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        expect(conversation.sessionVersion).toBe(0);

        const firstWave = await Promise.all([
          db.mergeConversationSessionState({
            id: conversation.id,
            expectedVersion: 0,
            patch: { proactive: { welcome: 1 } },
          }),
          db.mergeConversationSessionState({
            id: conversation.id,
            expectedVersion: 0,
            patch: { lastRoute: { answerA: "qa-a" } },
          }),
        ]);
        expect(firstWave.filter(Boolean)).toHaveLength(1);

        const afterFirst = (await db.getConversation(conversation.id))!;
        const missingPatch = firstWave[0]
          ? { lastRoute: { answerA: "qa-a" } }
          : { proactive: { welcome: 1 } };
        await expect(
          db.mergeConversationSessionState({
            id: conversation.id,
            expectedVersion: afterFirst.sessionVersion,
            patch: missingPatch,
          })
        ).resolves.toBe(true);

        const settled = (await db.getConversation(conversation.id))!;
        expect(settled.sessionVersion).toBe(2);
        expect(settled.sessionState).toMatchObject({
          proactive: { welcome: 1 },
          lastRoute: { answerA: "qa-a" },
        });
      });

      it("keeps only the newest 20 distinct session-memory facts", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        const facts = Array.from({ length: 25 }, (_, index) => `fact-${index}`);
        await expect(
          db.mergeConversationSessionState({
            id: conversation.id,
            expectedVersion: 0,
            patch: { memory: [...facts, "fact-24"] },
          })
        ).resolves.toBe(true);
        expect((await db.getConversation(conversation.id))?.sessionState.memory).toEqual(
          facts.slice(-20)
        );
      });

      it("lists messages in append order and cascades on delete", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        await db.appendMessage({
          conversationId: conversation.id,
          role: "user",
          content: [{ type: "text", text: "first" }],
        });
        const saved = await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: [{ type: "text", text: "second" }],
          flowName: "Default behavior",
        });
        const messages = await db.listMessages(conversation.id);
        expect(messages.map((m) => m.role)).toEqual(["user", "assistant"]);
        expect(messages[1].id).toBe(saved.id);
        expect(messages[1].flowName).toBe("Default behavior");

        await db.deleteConversation(conversation.id);
        expect(await db.listMessages(conversation.id)).toEqual([]);
      });

      it("lists recent messages oldest-first without loading the full transcript", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        for (let i = 0; i < 5; i++) {
          await db.appendMessage({
            conversationId: conversation.id,
            role: i % 2 === 0 ? "user" : "assistant",
            content: [{ type: "text", text: `message ${i}` }],
          });
        }

        const recent = await db.listRecentMessages(conversation.id, 3);
        expect(
          recent.map((m) => {
            const part = m.content[0] as { text?: string };
            return part.text;
          })
        ).toEqual(["message 2", "message 3", "message 4"]);
      });

      it("pages the Inbox at the data seam and continues from an opaque cursor", async () => {
        const assistant = await newAssistant();
        const created = [];
        for (let i = 0; i < 3; i++) {
          created.push(
            await db.createConversation({
              assistantId: assistant.id,
              subjectType: "visitor",
              subjectId: `paged-visitor-${i}`,
              title: `Paged conversation ${i}`,
            })
          );
        }

        const first = await db.getInboxPage(ctx.organizationId, {
          assistantId: assistant.id,
          limit: 2,
        });
        expect(first.conversations).toHaveLength(2);
        expect(first.nextCursor).toEqual(expect.any(String));

        const second = await db.getInboxPage(ctx.organizationId, {
          assistantId: assistant.id,
          limit: 2,
          cursor: first.nextCursor,
        });
        expect(second.conversations).toHaveLength(1);
        expect(second.nextCursor).toBeNull();
        expect(
          new Set([...first.conversations, ...second.conversations].map((c) => c.id))
        ).toEqual(new Set(created.map((c) => c.id)));
        for (const conversation of first.conversations) {
          expect("sessionState" in conversation).toBe(false);
        }
      });

      it("keeps Inbox facets independent from the current page", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "facet-visitor",
          title: "Facet conversation",
          metadata: {
            location: "Italy",
            city: "Rome",
            userRole: "Student",
            language: "it",
          },
        });
        await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          flowName: "Admissions",
          content: [{ type: "text", text: "Welcome" }],
        });

        await expect(db.getInboxFacets(ctx.organizationId)).resolves.toMatchObject({
          locations: expect.arrayContaining(["Italy"]),
          cities: expect.arrayContaining(["Rome"]),
          roles: expect.arrayContaining(["Student"]),
          languages: expect.arrayContaining(["it"]),
          workflows: expect.arrayContaining(["Admissions"]),
        });
      });

      it("preserves derived subject search and treats SQL wildcard characters literally", async () => {
        const assistant = await newAssistant();
        const visitor = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "anonymous-search-subject",
          title: "Ordinary title",
        });
        const literal = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "literal-search-subject",
          title: "100% ready",
        });

        const bySubject = await db.getInboxPage(ctx.organizationId, {
          search: "Visitor",
          limit: 100,
        });
        expect(bySubject.conversations.map((row) => row.id)).toContain(visitor.id);

        const byLiteral = await db.getInboxPage(ctx.organizationId, {
          search: "%",
          limit: 100,
        });
        expect(byLiteral.conversations.map((row) => row.id)).toContain(literal.id);
        expect(byLiteral.conversations.map((row) => row.id)).not.toContain(visitor.id);
      });

      it("applies Inbox filters in both database adapters", async () => {
        const assistant = await newAssistant();
        const match = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "unique-filter-subject",
          title: "Filter target",
          metadata: {
            location: "Filterland",
            city: "Filter City",
            userRole: "filter-role",
            language: "filter-language",
            escalated: true,
          },
        });
        const answer = await db.appendMessage({
          conversationId: match.id,
          role: "assistant",
          flowName: "Filter workflow",
          content: [{ type: "text", text: "Matched" }],
        });
        await db.setMessageFeedback(answer.id, 1);
        const staff = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "member",
          subjectId: "staff-filter-subject",
          title: "Staff target",
        });

        const filtered = await db.getInboxPage(ctx.organizationId, {
          assistantId: assistant.id,
          userInfo: "unique-filter",
          location: "Filterland",
          city: "Filter City",
          role: "filter-role",
          language: "filter-language",
          workflow: "Filter workflow",
          conversationIds: [match.id],
          feedback: "up",
          escalation: "escalated",
          staff: "include",
          limit: 100,
        });
        expect(filtered.conversations.map((row) => row.id)).toEqual([match.id]);

        const defaultPopulation = await db.getInboxPage(ctx.organizationId, {
          conversationIds: [staff.id],
          limit: 100,
        });
        expect(defaultPopulation.conversations).toEqual([]);
        const staffOnly = await db.getInboxPage(ctx.organizationId, {
          conversationIds: [staff.id],
          staff: "only",
          limit: 100,
        });
        expect(staffOnly.conversations.map((row) => row.id)).toEqual([staff.id]);
      });

      it("loads one Inbox review through one behavioural interface", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        const answer = await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: [{ type: "text", text: "answer under review" }],
        });
        const improvement = await db.createImprovement(ctx.organizationId, {
          title: "Review the answer",
          messageId: answer.id,
        });
        await db.recordAnswerVerdict({
          messageId: answer.id,
          organizationId: ctx.organizationId,
          assistantId: assistant.id,
          flowId: null,
          verdict: "fail",
          reason: "Unsupported",
          modelId: "contract-test",
        });

        const review = await db.getInboxConversationReview(conversation.id);
        expect(review.messages.map((m) => m.id)).toContain(answer.id);
        expect(review.improvementLinks).toContainEqual(
          expect.objectContaining({
            messageId: answer.id,
            improvementId: improvement.id,
          })
        );
        expect(review.answerVerdicts).toContainEqual(
          expect.objectContaining({ messageId: answer.id, verdict: "fail" })
        );
      });

      it("round-trips a turn trace and defaults it to null", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        const withTrace = await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: [{ type: "text", text: "traced answer" }],
          flowName: "Default behavior",
          trace: {
            searchCount: 2,
            truncated: true,
            steps: [
              {
                id: "step-1",
                kind: "step",
                label: "Classifying intent",
                stage: "classify",
                status: "done",
                detail: "Matched flow “Default behavior”",
              },
              {
                id: "call-1",
                kind: "tool",
                tool: "searchKnowledge",
                label: "Searching knowledge",
                input: { query: "opening hours" },
                status: "done",
                detail: "3 concepts found",
                durationMs: 120,
              },
            ],
          },
        });
        // A turn that did no agentic work stores nothing rather than an empty
        // trace, so the Inbox renders no panel for it.
        const withoutTrace = await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: [{ type: "text", text: "verbatim answer" }],
        });

        expect(withTrace.trace?.searchCount).toBe(2);
        expect(withTrace.trace?.truncated).toBe(true);
        expect(withoutTrace.trace).toBeNull();

        // The transcript read is what the Inbox actually renders from.
        const messages = await db.listMessages(conversation.id);
        const reread = messages.find((m) => m.id === withTrace.id);
        expect(reread?.trace?.steps).toHaveLength(2);
        expect(reread?.trace?.steps[1]).toMatchObject({
          id: "call-1",
          kind: "tool",
          tool: "searchKnowledge",
          input: { query: "opening hours" },
          durationMs: 120,
        });
        expect(
          messages.find((m) => m.id === withoutTrace.id)?.trace
        ).toBeNull();
      });

      it("retains gate turn identity through transcript and recent-history reads", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        const requestId = `webhook-${crypto.randomUUID()}`;
        const saved = await systemDb.appendMessage({ conversationId: conversation.id, requestId, role: "assistant", content: [{ type: "text", text: "Callback received" }] });
        expect(saved.requestId).toBe(requestId);
        expect((await db.getMessage(saved.id))?.requestId).toBe(requestId);
        expect((await db.listMessages(conversation.id)).find((message) => message.id === saved.id)?.requestId).toBe(requestId);
        expect((await db.listRecentMessages(conversation.id, 10)).find((message) => message.id === saved.id)?.requestId).toBe(requestId);
      });

      it("toggles pinned", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        expect(conversation.pinned).toBe(false);
        await db.setConversationPinned(conversation.id, true);
        expect((await db.getConversation(conversation.id))?.pinned).toBe(true);
      });

      it("sweeps expired traces per organization, keeping the message (#573)", async () => {
        const assistant = await newAssistant();
        const conversation = await newConversation(assistant.id);
        const traced = await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: [{ type: "text", text: "traced answer" }],
          trace: {
            searchCount: 1,
            steps: [
              {
                id: "call-1",
                kind: "tool",
                tool: "searchKnowledge",
                label: "Searching knowledge",
                status: "done",
              },
            ],
          },
        });
        const futureCutoff = new Date(Date.now() + 86_400_000).toISOString();
        try {
          // Opting in surfaces the org to the cron sweep; keep-forever orgs
          // are never returned.
          await db.updateOrganization(ctx.organizationId, {
            traceRetentionDays: 30,
          });
          expect(await db.listTraceRetentionPolicies()).toContainEqual({
            organizationId: ctx.organizationId,
            retentionDays: 30,
          });

          // One org's sweep never touches another's traces.
          expect(
            await db.clearExpiredTraces(ctx.foreignOrganizationId, futureCutoff)
          ).toBe(0);
          expect(
            (await db.listMessages(conversation.id)).find(
              (m) => m.id === traced.id
            )?.trace
          ).not.toBeNull();

          const cleared = await db.clearExpiredTraces(
            ctx.organizationId,
            futureCutoff
          );
          expect(cleared).toBeGreaterThanOrEqual(1);
          const reread = (await db.listMessages(conversation.id)).find(
            (m) => m.id === traced.id
          );
          // Only the trace payload goes; the bubble survives the sweep.
          expect(reread?.trace).toBeNull();
          expect(reread?.content).toEqual([
            { type: "text", text: "traced answer" },
          ]);
          expect(reread?.createdAt).toBe(traced.createdAt);

          // Idempotent: a cleared trace never matches again.
          expect(
            await db.clearExpiredTraces(ctx.organizationId, futureCutoff)
          ).toBe(0);
        } finally {
          await db.updateOrganization(ctx.organizationId, {
            traceRetentionDays: null,
          });
        }
        expect(await db.listTraceRetentionPolicies()).toEqual([]);
      });

      it("deletes expired transcripts, and never one under legal hold (#801, CYB-12)", async () => {
        const assistant = await newAssistant();
        const doomed = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-retention",
          title: "expired",
        });
        await db.appendMessage({
          conversationId: doomed.id,
          role: "user",
          content: [{ type: "text", text: "something sensitive" }],
        });
        // Opened before the cutoff, active after it: the clock is last
        // activity, so a thread still in use is not expired however long ago
        // it was opened (#801 review, CYB-12).
        const active = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-active",
          title: "old but active",
        });
        const held = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-hold",
          title: "under hold",
        });
        await db.setConversationLegalHold(held.id, true);

        const futureCutoff = new Date(Date.now() + 86_400_000).toISOString();
        try {
          await db.updateOrganization(ctx.organizationId, {
            transcriptRetentionDays: 30,
          });
          expect(await db.listTranscriptRetentionPolicies()).toContainEqual({
            organizationId: ctx.organizationId,
            retentionDays: 30,
          });

          // One org's sweep never reaches another's conversations.
          expect(
            await db.deleteExpiredConversations(
              ctx.foreignOrganizationId,
              futureCutoff
            )
          ).toBe(0);
          expect(await db.getConversation(doomed.id)).not.toBeNull();

          // A cutoff between the active thread's creation and its next
          // message: created_at is older than it, updated_at is newer.
          const midCutoff = new Date(Date.now() + 1_000).toISOString();
          await new Promise((resolve) => setTimeout(resolve, 1_100));
          await db.appendMessage({
            conversationId: active.id,
            role: "user",
            content: [{ type: "text", text: "still here" }],
          });
          await db.deleteExpiredConversations(ctx.organizationId, midCutoff);
          expect(await db.getConversation(active.id)).not.toBeNull();

          const deleted = await db.deleteExpiredConversations(
            ctx.organizationId,
            futureCutoff
          );
          expect(deleted).toBeGreaterThanOrEqual(1);
          // The transcript goes with it: this is a deletion, not a
          // half-erasure that leaves the messages reachable by id.
          expect(await db.getConversation(doomed.id)).toBeNull();
          expect(await db.listMessages(doomed.id)).toEqual([]);
          // A preservation obligation outlives the policy.
          expect(await db.getConversation(held.id)).not.toBeNull();

          // Idempotent: a deleted conversation never matches again, and the
          // held one still does not.
          expect(
            await db.deleteExpiredConversations(ctx.organizationId, futureCutoff)
          ).toBe(0);
        } finally {
          await db.setConversationLegalHold(held.id, false);
          await db.updateOrganization(ctx.organizationId, {
            transcriptRetentionDays: null,
          });
        }
        expect(await db.listTranscriptRetentionPolicies()).toEqual([]);
      });

      it("deletes a bounded batch, oldest first", async () => {
        const assistant = await newAssistant();
        const older = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-batch-old",
        });
        await new Promise((resolve) => setTimeout(resolve, 5));
        const newer = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-batch-new",
        });
        const cutoff = new Date(Date.now() + 86_400_000).toISOString();
        // Everything expired in the org is a candidate; a limit of one takes
        // only the single oldest, so the newer of these two survives it.
        expect(await db.deleteExpiredConversations(ctx.organizationId, cutoff, 1)).toBe(1);
        expect(await db.getConversation(newer.id)).not.toBeNull();
        let guard = 0;
        while ((await db.getConversation(older.id)) && guard++ < 1000) {
          await db.deleteExpiredConversations(ctx.organizationId, cutoff, 1);
        }
        expect(await db.getConversation(older.id)).toBeNull();
        expect(await db.getConversation(newer.id)).not.toBeNull();
      });

      it("deletes expired messages from conversations that stay, and keeps linked improvements", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-message-retention",
        });
        const message = await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: [{ type: "text", text: "an old answer" }],
        });
        const improvement = await db.createImprovement(ctx.organizationId, {
          title: "Old answer was wrong",
          messageId: message.id,
        });
        const held = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-message-hold",
        });
        await db.appendMessage({
          conversationId: held.id,
          role: "user",
          content: [{ type: "text", text: "kept under hold" }],
        });
        await db.setConversationLegalHold(held.id, true);
        const summary = {
          wants: "A refund",
          answered: "",
          open: "",
          throughMessageId: message.id,
          generatedAt: "2026-12-01T10:00:00.000Z",
          modelId: "test",
        };
        const summaries = { browser: "Safari", summary, escalationSummary: "Sent", escalationSummaryKey: "k" };
        await db.updateConversationMetadata(conversation.id, summaries);
        await db.updateConversationMetadata(held.id, summaries);
        const futureCutoff = new Date(Date.now() + 86_400_000).toISOString();
        try {
          await db.updateOrganization(ctx.organizationId, { messageRetentionDays: 30 });
          expect(await db.listRetentionPolicies("messages")).toContainEqual({
            organizationId: ctx.organizationId,
            retentionDays: 30,
          });
          expect(await db.deleteExpiredMessages(ctx.foreignOrganizationId, futureCutoff)).toBe(0);
          expect(await db.listMessages(conversation.id)).toHaveLength(1);

          expect(await db.deleteExpiredMessages(ctx.organizationId, futureCutoff)).toBeGreaterThanOrEqual(1);
          const kept = await db.getConversation(conversation.id);
          expect(kept).not.toBeNull();
          expect(kept?.messagesDeletedThrough).toBeTruthy();
          expect(await db.listMessages(conversation.id)).toEqual([]);
          expect(await db.listMessages(held.id)).toHaveLength(1);
          // Summaries go with the messages they describe; the rest stays.
          expect(kept?.metadata).toEqual({ browser: "Safari" });
          expect((await db.getConversation(held.id))?.metadata).toMatchObject(summaries);
          // The Improvement stays, without the deleted message.
          const items = await db.listImprovements(ctx.organizationId);
          const survivor = items.find((item) => item.id === improvement.id);
          expect(survivor).toBeDefined();
          expect(survivor?.messageCount).toBe(0);
          expect(await db.deleteExpiredMessages(ctx.organizationId, futureCutoff)).toBe(0);
        } finally {
          await db.setConversationLegalHold(held.id, false);
          await db.updateOrganization(ctx.organizationId, { messageRetentionDays: null });
        }
        expect(await db.listRetentionPolicies("messages")).toEqual([]);
      });

      it("keeps Internal Notes beside a Conversation, and sweeps them with its messages", async () => {
        const writer = systemDb ?? db;
        const assistant = await newAssistant();
        const start = async (subjectId: string) => {
          const row = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId });
          await db.appendMessage({ conversationId: row.id, role: "user", content: [{ type: "text", text: "hi" }] });
          return row.id;
        };
        const open = await start("visitor-notes-open");
        const held = await start("visitor-notes-held");
        const note = (conversationId: string, body: string) =>
          db.table("conversationNotes").insert({
            organizationId: ctx.organizationId,
            conversationId,
            authorMemberId: ctx.userId,
            body,
            // A caller's list never wins over the body's tokens.
            mentions: ["11111111-1111-4111-8111-111111111111"],
          });
        const before = await db.getConversation(open);
        const kept = await note(open, `ask @[Me](member:${ctx.userId})`);
        const deleted = await note(open, "oops");
        const heldDeleted = await note(held, "deleted before the hold");
        await writer.table("memberNotifications").insert({
          organizationId: ctx.organizationId,
          recipientId: ctx.userId,
          kind: "conversation_mentioned",
          conversationId: open,
          noteId: kept.id,
          projectId: null,
          taskId: null,
        });
        const notices = () => db.table("memberNotifications").list({ conversationId: open });

        expect(await db.table("conversationNotes").list({ conversationId: open })).toMatchObject([
          { id: kept.id, mentions: [ctx.userId], editedAt: null, deletedAt: null },
          { id: deleted.id, mentions: [] },
        ]);
        expect((await db.getConversation(open))?.updatedAt).toBe(before?.updatedAt);
        const page = await db.getInboxPage(ctx.organizationId, { conversationIds: [open], staff: "include" });
        expect(page.conversations[0]?.messageCount).toBe(1);

        const at = new Date(Date.now() - 1000).toISOString();
        for (const row of [deleted, heldDeleted]) await db.table("conversationNotes").update(row.id, { deletedAt: at });
        await db.setConversationLegalHold(held, true);
        const heldNote = await note(held, "added under hold");
        const future = new Date(Date.now() + 86_400_000).toISOString();
        try {
          await expect(db.table("conversationNotes").update(heldNote.id, { body: "changed" })).rejects.toThrow(/legal hold/);
          await expect(db.table("conversationNotes").update(heldNote.id, { deletedAt: at })).rejects.toThrow(/legal hold/);
          await db.table("conversationNotes").update(heldDeleted.id, { deletedAt: null });

          expect(await writer.purgeDeletedConversationNotes("2000-01-01T00:00:00.000Z")).toBe(0);
          expect(await writer.purgeDeletedConversationNotes(future)).toBe(1);
          expect(await db.table("conversationNotes").get(deleted.id)).toBeNull();
          expect(await notices()).toMatchObject([{ kind: "conversation_mentioned", noteId: kept.id }]);

          await writer.deleteExpiredMessages(ctx.foreignOrganizationId, future);
          expect(await db.table("conversationNotes").get(kept.id)).not.toBeNull();
          await writer.deleteExpiredMessages(ctx.organizationId, future);
          expect(await db.table("conversationNotes").list({ conversationId: open })).toEqual([]);
          expect(await notices()).toEqual([]);
          expect(await db.table("conversationNotes").list({ conversationId: held })).toHaveLength(2);

          const late = await note(open, "after the sweep");
          const stamp = (await db.getConversation(open))?.messagesDeletedThrough;
          expect(await writer.deleteExpiredMessages(ctx.organizationId, future)).toBe(0);
          expect(await db.table("conversationNotes").get(late.id)).toBeNull();
          expect((await db.getConversation(open))?.messagesDeletedThrough).toBe(stamp);
        } finally {
          await db.setConversationLegalHold(held, false);
        }
        await db.deleteConversation(held);
        expect(await db.table("conversationNotes").list({ conversationId: held })).toEqual([]);
      });

      it("deletes improvements not updated within their window, whatever their status", async () => {
        const improvement = await db.createImprovement(ctx.organizationId, {
          title: "Stale improvement",
        });
        await db.updateImprovement(improvement.id, { status: "done" });
        const futureCutoff = new Date(Date.now() + 86_400_000).toISOString();
        const pastCutoff = new Date(Date.now() - 86_400_000).toISOString();
        expect(await db.deleteExpiredImprovements(ctx.foreignOrganizationId, futureCutoff)).toBe(0);
        await db.deleteExpiredImprovements(ctx.organizationId, pastCutoff);
        expect(
          (await db.listImprovements(ctx.organizationId)).some((item) => item.id === improvement.id)
        ).toBe(true);
        expect(await db.deleteExpiredImprovements(ctx.organizationId, futureCutoff)).toBeGreaterThanOrEqual(1);
        expect(
          (await db.listImprovements(ctx.organizationId)).some((item) => item.id === improvement.id)
        ).toBe(false);
      });
    });

    describe("improvements", () => {
      it("assigns a monotonic per-org seq and links the flagged message", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-contract",
        });
        const message = await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: [{ type: "text", text: "flagged answer" }],
        });

        const first = await db.createImprovement(ctx.organizationId, {
          title: "First item",
          messageId: message.id,
        });
        const second = await db.createImprovement(ctx.organizationId, {
          title: "Second item",
        });
        expect(second.seq).toBe(first.seq + 1);
        expect(first.status).toBe("to_do");

        const links = await db.listImprovementMessages(first.id);
        expect(links.some((l) => l.messageId === message.id)).toBe(true);

        await db.unlinkImprovementMessage(first.id, message.id);
        expect(await db.listImprovementMessages(first.id)).toEqual([]);
      });

      it("lists a Member's assigned Improvements, archived ones left out", async () => {
        const mine = await db.createImprovement(ctx.organizationId, { title: "Mine" });
        const archived = await db.createImprovement(ctx.organizationId, { title: "Mine, archived" });
        await db.createImprovement(ctx.organizationId, { title: "Nobody's" });
        await db.updateImprovement(mine.id, { assigneeId: ctx.userId });
        await db.updateImprovement(archived.id, { assigneeId: ctx.userId, status: "archived" });
        const assigned = await db.listImprovementsAssignedTo(ctx.organizationId, ctx.userId);
        expect(assigned.map((item) => item.id)).toEqual([mine.id]);
      });

      it("keeps validation evidence versioned and refuses foreign targets", async () => {
        const assistant = await newAssistant();
        const improvement = await db.createImprovement(ctx.organizationId, { title: "Validation contract" });
        const snapshot = await db.getAssistantValidationSnapshot(assistant.id);
        const publication = await db.createPublication(assistant.id, buildPublicationConfig(assistant, [], []));
        expect(await db.getAssistantValidationSnapshot(assistant.id)).not.toBe(snapshot);
        const input = { improvementId: improvement.id, assistantId: assistant.id, validatorId: ctx.userId, kind: "manual" as const, status: "pass" as const, expectedBehavior: "Correct answer", changedResources: "FAQ", detail: "Checked the widget", publicationId: publication.id, snapshot: await db.getAssistantValidationSnapshot(assistant.id), cases: [], results: [], completedAt: new Date().toISOString() };
        const row = await db.createImprovementValidation(ctx.organizationId, input);
        expect((await db.table("improvementValidations").get(row.id))?.detail).toBe("Checked the widget");
        await expect(db.createImprovementValidation(ctx.foreignOrganizationId, input)).rejects.toThrow();
      });

      it("filters older Improvements and counts the same full scope", async () => {
        const project = await db.table("projects").insert({ organizationId: ctx.organizationId, name: "Answer corrections", description: "", key: "ANSW" });
        const older = await db.createImprovement(ctx.organizationId, { title: "Old shipping gap" });
        await db.updateImprovement(older.id, { projectId: project.id, assigneeId: ctx.userId, priority: "high" });
        const recent = await db.createImprovement(ctx.organizationId, { title: "Recent unrelated gap" });
        const filters = { projectId: project.id, assigneeId: ctx.userId, priority: "high" as const, search: "shipping" };
        const page = await db.listImprovementsPage(ctx.organizationId, { limit: 1, ...filters });
        expect(page.items.map((item) => item.id)).toEqual([older.id]);
        const counts = await db.countImprovementsByStatus(ctx.organizationId, filters);
        expect(counts).toEqual({ to_do: 1, in_progress: 0, in_review: 0, done: 0, archived: 0 });
        // The key is searchable, and `assigneeId: null` is unassigned work.
        const byKey = await db.listImprovementsPage(ctx.organizationId, { limit: 100, search: `imp-${older.seq}` });
        expect(byKey.items.map((item) => item.id)).toContain(older.id);
        const unassigned = await db.listImprovementsPage(ctx.organizationId, { limit: 100, assigneeId: null });
        expect(unassigned.items.map((item) => item.id)).toContain(recent.id);
        expect(unassigned.items.map((item) => item.id)).not.toContain(older.id);
        expect(await db.listImprovementsPage(ctx.foreignOrganizationId, { limit: 1, ...filters })).toEqual({ items: [], nextCursor: null });
      });

      it("filters Improvements by the Assistant their evidence came from", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "improvement-assistant-filter" });
        const message = await db.appendMessage({ conversationId: conversation.id, role: "assistant", content: [{ type: "text", text: "A weak answer" }] });
        const linked = await db.createImprovement(ctx.organizationId, { title: "Evidence gap", messageId: message.id });
        const unlinked = await db.createImprovement(ctx.organizationId, { title: "No evidence gap" });
        const page = await db.listImprovementsPage(ctx.organizationId, { limit: 100, assistantId: assistant.id });
        expect(page.items.map((item) => item.id)).toEqual([linked.id]);
        expect(page.items[0]?.messageCount).toBe(1);
        expect(page.items.map((item) => item.id)).not.toContain(unlinked.id);
        expect((await db.countImprovementsByStatus(ctx.organizationId, { assistantId: assistant.id })).to_do).toBe(1);
      });

      it("pages Improvements by their monotonic sequence", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "pagination-contract",
        });
        const message = await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: [{ type: "text", text: "page-linked answer" }],
        });
        await db.createImprovement(ctx.organizationId, { title: "Page one" });
        await db.createImprovement(ctx.organizationId, {
          title: "Page two",
          messageId: message.id,
        });
        const first = await db.listImprovementsPage(ctx.organizationId, {
          limit: 1,
        });
        const second = await db.listImprovementsPage(ctx.organizationId, {
          limit: 1,
          cursor: first.nextCursor,
        });
        expect(first.items).toHaveLength(1);
        expect(first.items[0]?.messageCount).toBe(1);
        expect(second.items).toHaveLength(1);
        expect(second.items[0]?.seq).toBeLessThan(first.items[0]!.seq);

        const exhausted = await db.listImprovementsPage(ctx.organizationId, {
          limit: 1,
          cursor: "0",
        });
        expect(exhausted).toEqual({ items: [], nextCursor: null });
      });

      it("pages one lane at a time and counts every lane authoritatively", async () => {
        const toDo = await db.createImprovement(ctx.organizationId, {
          title: "Lane to do",
        });
        const older = await db.createImprovement(ctx.organizationId, {
          title: "Lane in progress, older",
        });
        const newer = await db.createImprovement(ctx.organizationId, {
          title: "Lane in progress, newer",
        });
        await db.updateImprovement(older.id, { status: "in_progress" });
        await db.updateImprovement(newer.id, { status: "in_progress" });

        const first = await db.listImprovementsPage(ctx.organizationId, {
          limit: 1,
          status: "in_progress",
        });
        expect(first.items.map((item) => item.id)).toEqual([newer.id]);
        expect(first.nextCursor).toBe(String(newer.seq));
        const second = await db.listImprovementsPage(ctx.organizationId, {
          limit: 1,
          status: "in_progress",
          cursor: first.nextCursor,
        });
        expect(second.items.map((item) => item.id)).toEqual([older.id]);
        expect(second.nextCursor).toBeNull();
        // The lane filter never lets another lane's row through, even when it
        // sits between the two in-progress rows by seq.
        expect(
          [...first.items, ...second.items].some((item) => item.id === toDo.id)
        ).toBe(false);

        const counts = await db.countImprovementsByStatus(ctx.organizationId);
        expect(counts.in_progress).toBe(2);
        expect(counts.to_do).toBeGreaterThanOrEqual(1);
        for (const status of IMPROVEMENT_STATUS_VALUES) {
          expect(typeof counts[status]).toBe("number");
        }
        expect(
          await db.countImprovementsByStatus(ctx.missingOrganizationId)
        ).toEqual({ to_do: 0, in_progress: 0, in_review: 0, done: 0, archived: 0 });
      });

      it("patches status/priority and bumps updatedAt semantics", async () => {
        const improvement = await db.createImprovement(ctx.organizationId, {
          title: "Patch me",
        });
        const updated = await db.updateImprovement(improvement.id, {
          status: "done",
          priority: "high",
        });
        expect(updated).toMatchObject({
          status: "done",
          priority: "high",
          title: "Patch me",
        });

        // Clearing a priority writes "none", the column's own default. The
        // column is `not null`, so a null here was a constraint error on
        // Postgres that the mock never raised (#1043).
        const cleared = await db.updateImprovement(improvement.id, {
          priority: "none",
        });
        expect(cleared.priority).toBe("none");
        expect((await db.getImprovement(improvement.id))?.priority).toBe("none");
      });

      it("files an improvement under a project, and detaches on delete", async () => {
        const project = await db.table("projects").insert({
          organizationId: ctx.organizationId,
          name: "Atlas",
          key: projectKey(),
          description: "",
          createdBy: null,
        });
        const improvement = await db.createImprovement(ctx.organizationId, {
          title: "Belongs to Atlas",
        });
        // Most Improvements are org-wide work, so the column starts empty.
        expect(improvement.projectId).toBeNull();

        const filed = await db.updateImprovement(improvement.id, {
          projectId: project.id,
        });
        expect(filed.projectId).toBe(project.id);

        // `on delete set null`: what was wrong with an answer outlives the
        // project it was filed under.
        await db.table("projects").delete(project.id);
        expect((await db.getImprovement(improvement.id))?.projectId).toBeNull();
      });

      it("loads Improvement associations progressively", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "paged-associations",
        });
        const messages = await Promise.all(
          ["first", "second"].map((text) =>
            db.appendMessage({
              conversationId: conversation.id,
              role: "assistant",
              content: [{ type: "text", text }],
            })
          )
        );
        const improvement = await db.createImprovement(ctx.organizationId, {
          title: "Paged associations",
          messageId: messages[0].id,
        });
        await db.linkImprovementMessage(improvement.id, messages[1].id);

        const first = await db.getImprovementAssociationPage(improvement.id, {
          limit: 1,
        });
        const second = await db.getImprovementAssociationPage(improvement.id, {
          offset: first.nextOffset ?? 0,
          limit: 1,
        });
        expect(first.total).toBe(2);
        expect(first.associations).toHaveLength(1);
        expect(first.nextOffset).toBe(1);
        expect(second.associations).toHaveLength(1);
        expect(second.nextOffset).toBeNull();
        expect(second.associations[0]?.messageId).not.toBe(
          first.associations[0]?.messageId
        );
      });
    });

    describe("website source re-crawl schedule", () => {
      it("defaults schedule to never / lastCrawledAt to null, patches each independently", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Schedule Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Uni site",
          kind: "website",
          config: { url: "https://uni.edu" },
        });
        // Creation defaults.
        expect(source.recrawlSchedule).toBe("never");
        expect(source.lastCrawledAt).toBeNull();

        // Schedule patch does not invent a last-crawl timestamp.
        await db.updateSource(source.id, { recrawlSchedule: "weekly" });
        let read = await db.getSource(source.id);
        expect(read?.recrawlSchedule).toBe("weekly");
        expect(read?.lastCrawledAt).toBeNull();

        // last-crawl patch is independent and survives an unrelated patch.
        const at = "2026-07-01T09:00:00.000Z";
        await db.updateSource(source.id, { lastCrawledAt: at });
        await db.updateSource(source.id, { name: "Renamed site" });
        read = await db.getSource(source.id);
        expect(read?.name).toBe("Renamed site");
        expect(read?.recrawlSchedule).toBe("weekly"); // untouched
        expect(read?.lastCrawledAt).toBe(at); // untouched by rename
      });
    });

    describe("due re-crawl claims", () => {
      const NOW = "2026-07-11T12:00:00.000Z";

      const readySource = async (
        recrawlSchedule: "daily" | "weekly" | "monthly" | "never",
        lastCrawledAt: string | null,
        status: "ready" | "processing" = "ready"
      ) => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Due sweep",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Scheduled site",
          kind: "website",
          config: {
            url: "https://sweep.edu",
            crawlRunId: "prev-run",
            crawlDatasetId: "prev-dataset",
            resolvedCrawlerProvider: "local",
          },
          recrawlSchedule,
        });
        // The claim's routing assistant derives from the earliest link (#733).
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        await db.updateSource(source.id, { status, lastCrawledAt });
        return { assistant, collection, source };
      };

      it("selects exactly the due Sources, honoring cadence and excluding never/uncrawled", async () => {
        const daily = await readySource("daily", "2026-07-09T12:00:00.000Z"); // 2d ago â†’ due
        const weekly = await readySource("weekly", "2026-07-08T12:00:00.000Z"); // 3d ago â†’ not due
        const monthly = await readySource("monthly", "2026-06-01T12:00:00.000Z"); // 40d ago â†’ due
        const never = await readySource("never", "2026-01-01T12:00:00.000Z"); // opted out
        const uncrawled = await readySource("daily", null); // never crawled â†’ excluded
        const processing = await readySource(
          "daily",
          "2026-07-01T12:00:00.000Z",
          "processing"
        ); // already crawling â†’ skipped

        const claimed = await db.claimDueRecrawlSources({ now: NOW, limit: 100 });
        const ids = new Set(claimed.map((row) => row.sourceId));

        expect(ids.has(daily.source.id)).toBe(true);
        expect(ids.has(monthly.source.id)).toBe(true);
        expect(ids.has(weekly.source.id)).toBe(false);
        expect(ids.has(never.source.id)).toBe(false);
        expect(ids.has(uncrawled.source.id)).toBe(false);
        expect(ids.has(processing.source.id)).toBe(false);

        // The claim carries the routing keys the sweep hands to the pipeline.
        const dailyClaim = claimed.find((row) => row.sourceId === daily.source.id);
        expect(dailyClaim).toMatchObject({
          collectionId: daily.collection.id,
          assistantId: daily.assistant.id,
        });
      });

      it("flips a claimed Source to processing and clears the prior run, so a re-run does not double-crawl", async () => {
        const { source } = await readySource("daily", "2026-07-09T12:00:00.000Z");

        const first = await db.claimDueRecrawlSources({ now: NOW, limit: 100 });
        expect(first.some((row) => row.sourceId === source.id)).toBe(true);

        const afterClaim = await db.getSource(source.id);
        expect(afterClaim?.status).toBe("processing");
        expect(afterClaim?.config.crawlRunId).toBeUndefined();
        expect(afterClaim?.config.crawlDatasetId).toBeUndefined();
        // last_crawled_at stays put until the fresh crawl finalizes.
        expect(afterClaim?.lastCrawledAt).toBe("2026-07-09T12:00:00.000Z");

        const second = await db.claimDueRecrawlSources({ now: NOW, limit: 100 });
        expect(second.some((row) => row.sourceId === source.id)).toBe(false);
      });
    });

    describe("per-Source search diversity", () => {
      it("backfills past the per-Source cap from the over-fetch (#801, CYB-14)", async () => {
        // A long Source whose every chunk matches must not turn the cap into
        // a short result: the window it loses goes to the next Source. This
        // is the wiring-level property, the pure-function tests in
        // hybrid-search.security.test.ts cannot see a truncation that happens
        // before hydration.
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Diversity Collection",
        });
        const makeSource = async (name: string, chunkCount: number) => {
          const source = await db.createSource({
            collectionId: collection.id,
            name,
            kind: "website",
            config: { url: `https://${name}.edu` },
          });
          const concept = await db.createConcept({
            collectionId: collection.id,
            sourceId: source.id,
            path: `web/${name}.md`,
            frontmatter: { type: "Web Page", title: name },
            body: "content",
          });
          await db.saveChunks(
            Array.from({ length: chunkCount }, (_, i) => ({
              conceptId: concept.id,
              collectionId: collection.id,
              sourceId: source.id,
              content: `zebra paragraph ${i} of ${name}`,
              embedding: null,
            }))
          );
          await db.setSourceAssistantLinks(source.id, [assistant.id]);
          return source;
        };
        const long = await makeSource("monopolist", 6);
        const other = await makeSource("answer", 1);

        const results = await db.searchChunks(assistant.id, collection.id, {
          embedding: null,
          text: "zebra",
          limit: 4,
        });

        expect(results).toHaveLength(4);
        const bySource = new Map<string, number>();
        for (const row of results) {
          const key = row.sourceId ?? "none";
          bySource.set(key, (bySource.get(key) ?? 0) + 1);
        }
        expect(bySource.get(long.id)).toBe(3);
        expect(bySource.get(other.id)).toBe(1);
      });
    });

    describe("org-level knowledge hub (PRD #726)", () => {
      /** Org-owned fixture: assistant + collection + one source of a kind. */
      const newKnowledgeFixture = async (
        kind: "website" | "file" | "faq",
        name: string
      ) => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: `${name} Collection`,
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name,
          kind,
          config: kind === "website" ? { url: "https://hub.example" } : {},
        });
        // Post-contract there is no implicit link (createSource stopped
        // auto-linking): the fixture links explicitly, like the ops layer.
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        return { assistant, collection, source };
      };

      it("lists every Collection the Organization owns, linked or not (#768)", async () => {
        // `listCollections` answers "what does this Assistant search"; the
        // Library as a whole is a different question, and the Teammate scope
        // picker asks that one.
        const { collection } = await newKnowledgeFixture("file", "Hub Listing");
        const assistant = await newAssistant();
        const unlinked = await db.createCollection(assistant.id, {
          name: "Nothing links here",
        });

        const all = await db.listOrgCollections(ctx.organizationId);
        expect(all.map((c) => c.id)).toEqual(
          expect.arrayContaining([collection.id, unlinked.id])
        );
        expect(await db.listCollections(assistant.id)).toEqual([]);
        expect(
          await db.listOrgCollections(ctx.missingOrganizationId)
        ).toEqual([]);
      });

      it("gets-or-creates the per-org Knowledge Library exactly once", async () => {
        const first = await db.getOrCreateOrgLibraryCollection(
          ctx.organizationId
        );
        expect(first.organizationId).toBe(ctx.organizationId);
        expect(first.name).toBe("Knowledge Library");
        const second = await db.getOrCreateOrgLibraryCollection(
          ctx.organizationId
        );
        expect(second.id).toBe(first.id);
      });

      it("stamps the Organization onto new Collections", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Org Stamp Collection",
        });
        expect(collection.organizationId).toBe(ctx.organizationId);
        expect((await db.getCollection(collection.id))?.organizationId).toBe(
          ctx.organizationId
        );
      });

      it("lists per-kind tabs with search, status filter, and pagination", async () => {
        const site = await newKnowledgeFixture("website", "Hub Site Alpha");
        const file = await newKnowledgeFixture("file", "Hub File Beta");
        await db.updateSource(file.source.id, { status: "ready" });

        const websites = await db.listOrgKnowledgeSources(ctx.organizationId, {
          kinds: ["website", "url"],
          query: "hub site",
        });
        expect(websites.items.map((i) => i.id)).toContain(site.source.id);
        expect(websites.items.map((i) => i.id)).not.toContain(file.source.id);

        const readyFiles = await db.listOrgKnowledgeSources(
          ctx.organizationId,
          { kinds: ["file", "text"], status: "ready", query: "hub file" }
        );
        expect(readyFiles.items.map((i) => i.id)).toEqual([file.source.id]);
        // Status tallies cover every matching row (the tab health dot).
        expect(readyFiles.statusCounts).toEqual({
          processing: 0,
          ready: 1,
          error: 0,
        });
        const processingFiles = await db.listOrgKnowledgeSources(
          ctx.organizationId,
          { kinds: ["file", "text"], status: "processing", query: "hub file" }
        );
        expect(processingFiles.items).toEqual([]);

        const pageOne = await db.listOrgKnowledgeSources(ctx.organizationId, {
          kinds: ["website", "url", "file", "text", "faq"],
          query: "hub",
          page: 1,
          pageSize: 1,
        });
        expect(pageOne.items).toHaveLength(1);
        expect(pageOne.total).toBeGreaterThanOrEqual(2);
      });

      it("orders by the column the header asked for, across the page cut", async () => {
        // The point of the test: the sort has to happen before the page is
        // cut, or page one of "by name" is the newest N re-shuffled.
        const zulu = await newKnowledgeFixture("file", "Sort Zulu");
        const alpha = await newKnowledgeFixture("file", "Sort alpha");
        const mid = await newKnowledgeFixture("file", "Sort Mike");
        await db.updateSource(zulu.source.id, { status: "error" });

        const byName = await db.listOrgKnowledgeSources(ctx.organizationId, {
          kinds: ["file", "text"],
          query: "sort ",
          sort: "name",
          ascending: true,
        });
        expect(byName.items.map((i) => i.name)).toEqual([
          "Sort alpha",
          "Sort Mike",
          "Sort Zulu",
        ]);

        const firstByName = await db.listOrgKnowledgeSources(
          ctx.organizationId,
          {
            kinds: ["file", "text"],
            query: "sort ",
            sort: "name",
            ascending: true,
            page: 1,
            pageSize: 1,
          }
        );
        expect(firstByName.items.map((i) => i.name)).toEqual(["Sort alpha"]);
        expect(firstByName.total).toBe(3);

        const worstFirst = await db.listOrgKnowledgeSources(
          ctx.organizationId,
          {
            kinds: ["file", "text"],
            query: "sort ",
            sort: "status",
            ascending: true,
            pageSize: 1,
          }
        );
        expect(worstFirst.items.map((i) => i.id)).toEqual([zulu.source.id]);

        // No sort is the order every caller had before the headers moved:
        // newest first, id descending where three fixtures share a
        // millisecond, which is the tie-break that keeps paging total.
        const unsorted = await db.listOrgKnowledgeSources(ctx.organizationId, {
          kinds: ["file", "text"],
          query: "sort ",
        });
        expect(unsorted.items.map((i) => i.id).sort()).toEqual(
          [alpha.source.id, mid.source.id, zulu.source.id].sort()
        );
        expect(unsorted.items.map((i) => i.id)).toEqual(
          [...unsorted.items]
            .sort(
              (a, b) =>
                b.createdAt.localeCompare(a.createdAt) ||
                b.id.localeCompare(a.id)
            )
            .map((i) => i.id)
        );

        // The tie-break follows the direction, in both implementations. All
        // three fixtures are `ready` except zulu, so sorting on Status leaves
        // the other two tied on the primary key and the order underneath is
        // the whole assertion: an adapter that pinned ties to "newest first"
        // would answer this query one way through the RPC and the other way
        // through the mock and the schema-lag fallback.
        const tiedAscending = await db.listOrgKnowledgeSources(
          ctx.organizationId,
          {
            kinds: ["file", "text"],
            query: "sort ",
            sort: "status",
            ascending: true,
          }
        );
        const tiedDescending = await db.listOrgKnowledgeSources(
          ctx.organizationId,
          { kinds: ["file", "text"], query: "sort ", sort: "status" }
        );
        const ready = (page: { items: Array<{ id: string; status: string }> }) =>
          page.items.filter((i) => i.status === "ready").map((i) => i.id);
        expect(ready(tiedAscending)).toEqual([...ready(tiedDescending)].reverse());
      });

      it("filters by linked assistant and counts Concepts", async () => {
        const { assistant, collection, source } = await newKnowledgeFixture(
          "website",
          "Hub Linked Site"
        );
        const other = await newAssistant();
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "hub/page.md",
          frontmatter: { type: "Web Page", title: "Page" },
          body: "content",
        });

        const linked = await db.listOrgKnowledgeSources(ctx.organizationId, {
          kinds: ["website", "url"],
          assistantId: assistant.id,
          query: "hub linked site",
        });
        expect(linked.items.map((i) => i.id)).toEqual([source.id]);
        expect(linked.items[0].conceptCount).toBe(1);
        expect(linked.items[0].linkedAssistants.map((l) => l.assistantId)).toEqual(
          [assistant.id]
        );
        expect(linked.items[0].linkedAssistants[0].assistantName).toBe(
          assistant.title
        );

        const unlinked = await db.listOrgKnowledgeSources(ctx.organizationId, {
          kinds: ["website", "url"],
          assistantId: other.id,
          query: "hub linked site",
        });
        expect(unlinked.items).toEqual([]);
      });

      it("returns count-only pages and narrow Knowledge Scope options", async () => {
        const { source, collection } = await newKnowledgeFixture("file", "Hub Scope Option");
        const counted = await db.listOrgKnowledgeSources(ctx.organizationId, {
          kinds: ["file"], query: "Hub Scope Option", pageSize: 0,
        });
        expect(counted.items).toEqual([]);
        expect(counted.total).toBe(1);
        expect(Object.values(counted.statusCounts).reduce((a, b) => a + b, 0)).toBe(1);
        const options = await db.listOrgKnowledgeSourceOptions(ctx.organizationId, {
          kinds: ["file"], limit: 500,
        });
        expect(options.items).toContainEqual({
          id: source.id, name: source.name, kind: "file", collectionId: collection.id,
        });
        const capped = await db.listOrgKnowledgeSourceOptions(ctx.organizationId, {
          kinds: ["file"], limit: 1,
        });
        expect(capped.items).toHaveLength(1);
        expect(capped.total).toBe(options.total);
        expect(await db.listOrgKnowledgeSourceOptions(ctx.missingOrganizationId, {
          kinds: ["file"], limit: 500,
        })).toEqual({ items: [], total: 0 });
      });

      it("never surfaces another organization's rows", async () => {
        await newKnowledgeFixture("website", "Hub Tenancy Site");
        const foreign = await db.listOrgKnowledgeSources(
          ctx.foreignOrganizationId,
          { kinds: ["website", "url", "file", "text", "faq"] }
        );
        expect(
          foreign.items.filter((i) => i.name === "Hub Tenancy Site")
        ).toEqual([]);
      });

      it("creates Sources without implicit links (the ops layer links explicitly)", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Hub No-Autolink Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Hub No-Autolink Site",
          kind: "website",
          config: { url: "https://hub.example" },
        });
        expect(await db.listSourceAssistantLinks(source.id)).toEqual([]);
      });

      it("lists an assistant's linked Source ids, never its Collection's", async () => {
        const { assistant, collection, source } = await newKnowledgeFixture(
          "file",
          "Reach File"
        );
        // A second Source in the SAME org-owned Collection, linked to nobody:
        // collection membership must not put it in this assistant's corpus.
        const unlinked = await db.createSource({
          collectionId: collection.id,
          name: "Someone else's file",
          kind: "file",
        });
        expect(await db.listAssistantSourceIds(assistant.id)).toEqual([
          source.id,
        ]);

        await db.setSourceAssistantLinks(unlinked.id, [assistant.id]);
        expect(
          (await db.listAssistantSourceIds(assistant.id)).sort()
        ).toEqual([source.id, unlinked.id].sort());

        await db.setSourceAssistantLinks(source.id, []);
        expect(await db.listAssistantSourceIds(assistant.id)).toEqual([
          unlinked.id,
        ]);
      });

      it("replaces the linked-assistant set, preserving Direct access on kept links", async () => {
        const { assistant, source } = await newKnowledgeFixture(
          "file",
          "Hub Direct File"
        );
        const second = await newAssistant();
        await db.setSourceAssistantLinks(source.id, [assistant.id, second.id]);

        let links = await db.listSourceAssistantLinks(source.id);
        expect(links.map((l) => l.assistantId).sort()).toEqual(
          [assistant.id, second.id].sort()
        );
        // Direct access defaults off on every new link.
        expect(links.every((l) => l.directAccess === false)).toBe(true);

        await db.setSourceDirectAccess(source.id, assistant.id, true);
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        links = await db.listSourceAssistantLinks(source.id);
        expect(links).toHaveLength(1);
        // The kept link survived the replace with its flag intact.
        expect(links[0].assistantId).toBe(assistant.id);
        expect(links[0].directAccess).toBe(true);

        // Re-adding a dropped link starts it clean again.
        await db.setSourceAssistantLinks(source.id, [assistant.id, second.id]);
        links = await db.listSourceAssistantLinks(source.id);
        expect(
          links.find((l) => l.assistantId === second.id)?.directAccess
        ).toBe(false);
      });

      it("serializes concurrent linked-assistant set replacements", async () => {
        const { assistant, source } = await newKnowledgeFixture(
          "file",
          "Concurrent Link File"
        );
        const second = await newAssistant();
        await db.setSourceAssistantLinks(source.id, []);

        await Promise.all([
          db.setSourceAssistantLinks(source.id, [assistant.id]),
          db.setSourceAssistantLinks(source.id, [second.id]),
        ]);
        const ids = (await db.listSourceAssistantLinks(source.id)).map(
          (link) => link.assistantId
        );
        expect([[assistant.id], [second.id]]).toContainEqual(ids);
      });

      it("answers for every linked assistant and stops on unlink", async () => {
        const { assistant, collection, source } = await newKnowledgeFixture(
          "file",
          "Hub Shared File"
        );
        const second = await newAssistant();
        const concept = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "hub/shared.md",
          frontmatter: { type: "Note", title: "Shared" },
          body: "zebra migration corridors",
        });
        await db.saveChunks([
          {
            conceptId: concept.id,
            collectionId: collection.id,
            sourceId: source.id,
            content: "zebra migration corridors cross the plain",
            embedding: null,
          },
        ]);
        await db.setSourceAssistantLinks(source.id, [assistant.id, second.id]);

        const query = { embedding: null, text: "zebra corridors" };
        const forOwner = await db.searchChunks(assistant.id, null, query);
        expect(forOwner.map((r) => r.conceptId)).toContain(concept.id);
        const forSecond = await db.searchChunks(second.id, null, query);
        expect(forSecond.map((r) => r.conceptId)).toContain(concept.id);

        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        const afterUnlink = await db.searchChunks(second.id, null, query);
        expect(afterUnlink.map((r) => r.conceptId)).not.toContain(concept.id);
      });

      it("keeps source-less chunks out of retrieval (link-only contract)", async () => {
        const { assistant, collection, source } = await newKnowledgeFixture(
          "file",
          "Hub Legacy File"
        );
        const concept = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "hub/legacy.md",
          frontmatter: { type: "Note", title: "Legacy" },
          body: "quokka habitat notes",
        });
        // A source-less chunk cannot ride a link, so post-contract it is
        // unreachable by design (the contract migration re-keys real rows).
        await db.saveChunks([
          {
            conceptId: concept.id,
            collectionId: collection.id,
            content: "quokka habitat notes for rangers",
            embedding: null,
          },
        ]);
        const query = { embedding: null, text: "quokka habitat" };
        const orphaned = await db.searchChunks(assistant.id, null, query);
        expect(orphaned.map((r) => r.conceptId)).not.toContain(concept.id);

        // Re-keyed onto its Source (what the migration does), it answers.
        await db.saveChunks([
          {
            conceptId: concept.id,
            collectionId: collection.id,
            sourceId: source.id,
            content: "quokka habitat notes for rangers",
            embedding: null,
          },
        ]);
        const rekeyed = await db.searchChunks(assistant.id, null, query);
        expect(rekeyed.map((r) => r.conceptId)).toContain(concept.id);
      });

      it("marks search results direct-access only for flagged file links", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Hub Access Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Hub Access File",
          kind: "file",
          originalObjectPath: "org/x/access.pdf",
        });
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        const concept = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "files/access.md",
          frontmatter: { type: "Document", title: "Access" },
          body: "wombat burrow depths",
        });
        await db.saveChunks([
          {
            conceptId: concept.id,
            collectionId: collection.id,
            sourceId: source.id,
            content: "wombat burrow depths measured",
            embedding: null,
          },
        ]);

        const query = { embedding: null, text: "wombat burrow" };
        const before = await db.searchChunks(assistant.id, null, query);
        const hitBefore = before.find((r) => r.conceptId === concept.id);
        expect(hitBefore?.sourceId).toBe(source.id);
        expect(hitBefore?.directAccess).toBe(false);

        await db.setSourceDirectAccess(source.id, assistant.id, true);
        const after = await db.searchChunks(assistant.id, null, query);
        const hitAfter = after.find((r) => r.conceptId === concept.id);
        expect(hitAfter?.directAccess).toBe(true);
      });

      it("round-trips the faq kind: Source + Concept, findFaqConcept unchanged", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Hub FAQ Collection",
        });
        const question = "How do I reset my hub password?";
        const source = await db.createSource({
          collectionId: collection.id,
          name: question,
          kind: "faq",
        });
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "faq/reset-password.md",
          frontmatter: { type: "FAQ", title: question },
          body: "Use the reset link on the sign-in page.",
        });

        const found = await db.findFaqConcept(assistant.id, question);
        expect(found?.concept.frontmatter.title).toBe(question);
        expect(found?.collectionName).toBe("Hub FAQ Collection");

        const faqs = await db.listOrgKnowledgeSources(ctx.organizationId, {
          kinds: ["faq"],
          query: "hub password",
        });
        expect(faqs.items.map((i) => i.id)).toEqual([source.id]);
        expect(faqs.items[0].answerPreview).toContain("reset link");

        // The org-wide export sees the FULL answer, not the table preview.
        const entries = await db.listOrgFaqs(ctx.organizationId);
        const entry = entries.find((e) => e.sourceId === source.id);
        expect(entry?.question).toBe(question);
        expect(entry?.answer).toBe("Use the reset link on the sign-in page.");
      });

      it("lists a Source's Concepts path-ordered and bounded", async () => {
        const { collection, source } = await newKnowledgeFixture(
          "website",
          "Hub Pages Site"
        );
        for (const path of ["web/b.md", "web/a.md", "web/c.md"]) {
          await db.createConcept({
            collectionId: collection.id,
            sourceId: source.id,
            path,
            frontmatter: { type: "Web Page", title: path },
            body: "content",
          });
        }
        const all = await db.listConceptsBySource(source.id);
        expect(all.map((c) => c.path)).toEqual([
          "web/a.md",
          "web/b.md",
          "web/c.md",
        ]);
        const bounded = await db.listConceptsBySource(source.id, 2);
        expect(bounded.map((c) => c.path)).toEqual(["web/a.md", "web/b.md"]);
      });
    });

    describe("knowledge search (lexical fallback)", () => {
      it("ranks by term hits, scopes by assistant + collection, respects limit", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Contract Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Contract Topic",
          kind: "text",
        });
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        const concept = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "contract/topic.md",
          frontmatter: { type: "Note", title: "Enrollment deadlines" },
          body: "Enrollment closes in September.",
        });
        await db.saveChunks([
          {
            conceptId: concept.id,
            collectionId: collection.id,
            sourceId: source.id,
            content: "Enrollment closes in September for all programs.",
            embedding: null,
          },
          {
            conceptId: concept.id,
            collectionId: collection.id,
            sourceId: source.id,
            content: "Cafeteria menu changes weekly.",
            embedding: null,
          },
        ]);

        const results = await db.searchChunks(assistant.id, collection.id, {
          embedding: null,
          text: "when does enrollment close",
          limit: 5,
        });
        expect(results.length).toBeGreaterThan(0);
        expect(results[0].content).toContain("Enrollment");
        expect(results[0].conceptTitle).toBe("Enrollment deadlines");

        const otherAssistant = await newAssistant();
        expect(
          await db.searchChunks(otherAssistant.id, null, {
            embedding: null,
            text: "enrollment",
          })
        ).toEqual([]);
      });

      it("lists concepts with null-embedding chunks for the re-embed backfill (#312)", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Backfill Collection",
        });
        const make = async (path: string, embedding: number[] | null) => {
          const source = await db.createSource({
            collectionId: collection.id,
            name: path,
            kind: "text",
          });
          await db.setSourceAssistantLinks(source.id, [assistant.id]);
          const concept = await db.createConcept({
            collectionId: collection.id,
            sourceId: source.id,
            path,
            frontmatter: { type: "Note", title: path },
            body: "content",
          });
          await db.saveChunks([
            {
              conceptId: concept.id,
              collectionId: collection.id,
              sourceId: source.id,
              content: `chunk for ${path}`,
              embedding,
            },
          ]);
          return concept;
        };
        const missing = await make("backfill/missing.md", null);
        await make(
          "backfill/indexed.md",
          new Array(1536).fill(0).map((_, i) => (i === 0 ? 1 : 0))
        );
        expect(await db.listNullEmbeddingConceptIds(assistant.id)).toEqual([
          missing.id,
        ]);
      });

      it("lists only reachable active FAQ titles without loading knowledge bodies", async () => {
        const assistant = await newAssistant();
        const other = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name: "FAQ options" });
        const source = await db.createSource({ collectionId: collection.id, name: "FAQs", kind: "faq" });
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        const make = (path: string, title: string, type = "FAQ", generationId?: string) => db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path,
          frontmatter: { type, title },
          body: "A full answer must never be part of the option.",
          ...(generationId ? { generationId } : {}),
        });
        const faq = await make("faq.md", "Opening hours?");
        const excluded = await make("excluded.md", "Excluded?");
        await db.setConceptExcluded(excluded.id, true);
        await make("blank.md", "  ");
        await make("note.md", "A Note", "Note");
        const generationId = crypto.randomUUID();
        const staged = await make("faq.md", "New hours?", "FAQ", generationId);
        expect(await db.listAssistantFaqOptions(assistant.id)).toEqual([
          { id: faq.id, question: "Opening hours?" },
        ]);
        expect(await db.listAssistantFaqOptions(other.id)).toEqual([]);
        expect(await db.listAssistantFaqOptions(ctx.foreignAssistantId)).not.toContainEqual(
          { id: faq.id, question: "Opening hours?" }
        );
        await db.commitSourceKnowledgeGeneration({
          sourceId: source.id, expectedActiveGenerationId: source.activeGenerationId,
          generationId,
        });
        expect(await db.listAssistantFaqOptions(assistant.id)).toEqual([
          { id: staged.id, question: "New hours?" },
        ]);
        await db.setSourceAssistantLinks(source.id, []);
        expect(await db.listAssistantFaqOptions(assistant.id)).toEqual([]);
        await db.deleteAssistant(assistant.id);
        await db.deleteSource(source.id);
      });

      it("walks FAQ option pages instead of truncating a large catalogue", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name: "Large FAQ catalogue" });
        const source = await db.createSource({ collectionId: collection.id, name: "FAQs", kind: "faq" });
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        const concepts = await Promise.all(Array.from({ length: 201 }, (_, i) => db.createConcept({
          collectionId: collection.id, sourceId: source.id, path: `faq-${i}.md`,
          frontmatter: { type: "FAQ", title: `Question ${i}?` }, body: "Answer",
        })));
        const options = await db.listAssistantFaqOptions(assistant.id);
        expect(options).toHaveLength(concepts.length);
        expect(new Set(options.map((option) => option.id))).toEqual(new Set(concepts.map((concept) => concept.id)));
      });

      it("finds an FAQ Concept by question, case-insensitively (#313)", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "FAQ Collection",
        });
        const faqSource = await db.createSource({
          collectionId: collection.id,
          name: "What are the opening hours?",
          kind: "faq",
        });
        await db.setSourceAssistantLinks(faqSource.id, [assistant.id]);
        const faq = await db.createConcept({
          collectionId: collection.id,
          sourceId: faqSource.id,
          path: "faq/opening-hours.md",
          frontmatter: { type: "FAQ", title: "What are the opening hours?" },
          body: "We are open 9–17, Monday to Friday.",
        });
        const match = await db.findFaqConcept(
          assistant.id,
          "  what are the OPENING hours?  "
        );
        expect(match?.concept.id).toBe(faq.id);
        expect(match?.collectionName).toBe("FAQ Collection");
        // Another assistant never sees it; non-FAQ titles don't match.
        const other = await newAssistant();
        expect(await db.findFaqConcept(other.id, "What are the opening hours?")).toBeNull();
        expect(await db.findFaqConcept(assistant.id, "unrelated question")).toBeNull();
        // Excluded FAQs stop matching.
        await db.setConceptExcluded(faq.id, true);
        expect(
          await db.findFaqConcept(assistant.id, "What are the opening hours?")
        ).toBeNull();
      });

      it("never surfaces chunks of an excluded Concept (#311)", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Exclusion Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Old tuition page",
          kind: "text",
        });
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        const concept = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "contract/excluded.md",
          frontmatter: { type: "Web Page", title: "Old tuition page" },
          body: "Tuition fees for 2019.",
        });
        await db.saveChunks([
          {
            conceptId: concept.id,
            collectionId: collection.id,
            sourceId: source.id,
            content: "Tuition fees for 2019 were outdated.",
            embedding: null,
          },
        ]);
        await db.setConceptExcluded(concept.id, true);
        expect(
          await db.searchChunks(assistant.id, collection.id, {
            embedding: null,
            text: "tuition fees",
          })
        ).toEqual([]);
        // Restoring the page brings it back.
        await db.setConceptExcluded(concept.id, false);
        expect(
          (
            await db.searchChunks(assistant.id, collection.id, {
              embedding: null,
              text: "tuition fees",
            })
          ).length
        ).toBeGreaterThan(0);
      });
    });

    describe("knowledge search (embedding retrieval)", () => {
      // 1536-dim unit vector along one axis: axis 0 vs axis 1 are orthogonal,
      // so cosine similarity is exactly 1 (same axis) or 0 (different axis).
      const axisEmbedding = (axis: number) => {
        const v = new Array<number>(1536).fill(0);
        v[axis] = 1;
        return v;
      };

      // Post-contract, retrieval is purely link-based: every Concept rides a
      // Source, linked explicitly to its assistant (reach is link-only).
      const seedChunk = async (
        assistantId: string,
        collectionId: string,
        path: string,
        content: string,
        embedding: number[] | null
      ) => {
        const source = await db.createSource({
          collectionId,
          name: path,
          kind: "text",
        });
        await db.setSourceAssistantLinks(source.id, [assistantId]);
        const concept = await db.createConcept({
          collectionId,
          sourceId: source.id,
          path,
          frontmatter: { type: "Web Page", title: path },
          body: content,
        });
        await db.saveChunks([
          {
            conceptId: concept.id,
            collectionId,
            sourceId: source.id,
            content,
            embedding,
          },
        ]);
        return concept;
      };

      it("ranks the closest embedded chunk first and respects the limit", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Vector Collection",
        });
        const near = await seedChunk(
          assistant.id,
          collection.id,
          "vector/near.md",
          "Alpha tuition rates for autumn.",
          axisEmbedding(0)
        );
        const far = await seedChunk(
          assistant.id,
          collection.id,
          "vector/far.md",
          "Beta tuition brochure.",
          axisEmbedding(1)
        );

        const results = await db.searchChunks(assistant.id, collection.id, {
          embedding: axisEmbedding(0),
          text: "alpha tuition rates",
        });
        expect(results.map((r) => r.conceptId)).toEqual([near.id, far.id]);

        const top = await db.searchChunks(assistant.id, collection.id, {
          embedding: axisEmbedding(0),
          text: "alpha tuition rates",
          limit: 1,
        });
        expect(top.map((r) => r.conceptId)).toEqual([near.id]);
      });

      it("scopes embedding retrieval by assistant and collection", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Vector Scope A",
        });
        const sibling = await db.createCollection(assistant.id, {
          name: "Vector Scope B",
        });
        const otherAssistant = await newAssistant();
        const otherCollection = await db.createCollection(otherAssistant.id, {
          name: "Vector Scope Foreign",
        });

        const mine = await seedChunk(
          assistant.id,
          collection.id,
          "scope/mine.md",
          "Alpha campus parking permits.",
          axisEmbedding(0)
        );
        const siblingConcept = await seedChunk(
          assistant.id,
          sibling.id,
          "scope/sibling.md",
          "Alpha campus parking rules.",
          axisEmbedding(0)
        );
        const foreign = await seedChunk(
          otherAssistant.id,
          otherCollection.id,
          "scope/foreign.md",
          "Alpha campus parking permits.",
          axisEmbedding(0)
        );

        // Collection-scoped: only that collection's chunks, however close
        // another collection's embedding is.
        const scoped = await db.searchChunks(assistant.id, collection.id, {
          embedding: axisEmbedding(0),
          text: "alpha campus parking",
        });
        expect(scoped.map((r) => r.conceptId)).toEqual([mine.id]);

        // Unscoped (null collection): the assistant's collections, never
        // another assistant's, even with an identical embedding and content.
        const unscoped = await db.searchChunks(assistant.id, null, {
          embedding: axisEmbedding(0),
          text: "alpha campus parking",
        });
        const ids = new Set(unscoped.map((r) => r.conceptId));
        expect(ids).toEqual(new Set([mine.id, siblingConcept.id]));
        expect(ids.has(foreign.id)).toBe(false);
      });

      it("keeps null-embedding chunks reachable when querying by embedding", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Vector Fallback Collection",
        });
        const unembedded = await seedChunk(
          assistant.id,
          collection.id,
          "fallback/unembedded.md",
          "Scholarship deadlines in March.",
          null
        );

        // Ingested while no embedding provider was available: invisible to
        // vector match, but the lexical safety net still surfaces it.
        const results = await db.searchChunks(assistant.id, collection.id, {
          embedding: axisEmbedding(0),
          text: "scholarship deadlines",
        });
        expect(results.map((r) => r.conceptId)).toEqual([unembedded.id]);
      });

      it("never surfaces an excluded Concept via embedding retrieval", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Vector Exclusion Collection",
        });
        const concept = await seedChunk(
          assistant.id,
          collection.id,
          "excluded/page.md",
          "Alumni donation records.",
          axisEmbedding(0)
        );
        await db.setConceptExcluded(concept.id, true);
        expect(
          await db.searchChunks(assistant.id, collection.id, {
            embedding: axisEmbedding(0),
            text: "alumni donation records",
          })
        ).toEqual([]);
      });
    });

    describe("a Source's Documents page (#927)", () => {
      it("pages newest first, counts the whole Source, and says what is indexed", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Documents Page",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Handbook",
          kind: "text",
        });
        const made: string[] = [];
        for (const n of [1, 2, 3]) {
          const concept = await db.createConcept({
            collectionId: collection.id,
            sourceId: source.id,
            path: `handbook/${n}.md`,
            frontmatter: {
              type: "Document",
              title: `Chapter ${n}`,
              resource: `https://acme.example/handbook/${n}`,
            },
            body: `chapter ${n}`,
          });
          made.push(concept.id);
        }
        await db.setConceptExcluded(made[1]!, true);
        await db.saveChunks([
          {
            conceptId: made[0]!,
            collectionId: collection.id,
            sourceId: source.id,
            content: "chapter 1",
            embedding: null,
          },
        ]);

        const first = await db.listSourceDocuments(source.id, { pageSize: 2 });
        expect(first.total).toBe(3);
        expect(first.items).toHaveLength(2);
        // The heading's count is the whole Source, not the page.
        expect(first.total).toBeGreaterThan(first.items.length);

        const second = await db.listSourceDocuments(source.id, {
          pageSize: 2,
          page: 2,
        });
        expect(second.items).toHaveLength(1);
        const paged = [...first.items, ...second.items].map((row) => row.id);
        expect([...paged].sort()).toEqual([...made].sort());

        const all = await db.listSourceDocuments(source.id, { pageSize: 50 });
        const byId = new Map(all.items.map((row) => [row.id, row]));
        expect(byId.get(made[0]!)?.title).toBe("Chapter 1");
        expect(byId.get(made[0]!)?.resourceUrl).toBe(
          "https://acme.example/handbook/1"
        );
        expect(byId.get(made[0]!)?.indexed).toBe(true);
        expect(byId.get(made[1]!)?.excluded).toBe(true);
        // Stored but not chunked: it exists and cannot be found yet.
        expect(byId.get(made[2]!)?.indexed).toBe(false);

        const ascending = await db.listSourceDocuments(source.id, {
          pageSize: 50,
          ascending: true,
        });
        expect(ascending.items.map((row) => row.id)).toEqual(
          [...all.items].reverse().map((row) => row.id)
        );
      });

      it("sorts by title and filters on the Status header's one column", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Documents Sort",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Sorted Handbook",
          kind: "text",
        });
        const titles = ["Zebra policy", "apple policy", "Mango policy"];
        const made: string[] = [];
        for (const [index, title] of titles.entries()) {
          const concept = await db.createConcept({
            collectionId: collection.id,
            sourceId: source.id,
            path: `sorted/${index}.md`,
            frontmatter: { type: "Document", title },
            body: title,
          });
          made.push(concept.id);
        }
        await db.setConceptExcluded(made[0]!, true);

        const byTitle = await db.listSourceDocuments(source.id, {
          pageSize: 50,
          sort: "title",
          ascending: true,
        });
        // Case-insensitive, or every capitalised title sorts before "apple".
        expect(byTitle.items.map((row) => row.title)).toEqual([
          "apple policy",
          "Mango policy",
          "Zebra policy",
        ]);

        // The sort happens before the page is cut.
        const firstByTitle = await db.listSourceDocuments(source.id, {
          pageSize: 1,
          sort: "title",
          ascending: true,
        });
        expect(firstByTitle.items.map((row) => row.title)).toEqual([
          "apple policy",
        ]);
        expect(firstByTitle.total).toBe(3);

        const excluded = await db.listSourceDocuments(source.id, {
          pageSize: 50,
          status: "excluded",
        });
        expect(excluded.items.map((row) => row.id)).toEqual([made[0]!]);
        // The count follows the filter, or the footer says three and shows one.
        expect(excluded.total).toBe(1);

        // Ready and Pending are the halves of "not excluded", and they split
        // on chunks: nothing here is chunked, so Ready is empty and Pending
        // holds both.
        await db.saveChunks([
          {
            conceptId: made[1]!,
            collectionId: collection.id,
            sourceId: source.id,
            content: "apple policy",
            embedding: null,
          },
        ]);
        const ready = await db.listSourceDocuments(source.id, {
          pageSize: 50,
          status: "ready",
        });
        expect(ready.items.map((row) => row.id)).toEqual([made[1]!]);
        // The count follows the filter here too, not just the rows.
        expect(ready.total).toBe(1);

        const pending = await db.listSourceDocuments(source.id, {
          pageSize: 50,
          status: "pending",
        });
        expect(pending.items.map((row) => row.id)).toEqual([made[2]!]);
      });

      it("reads an empty title as no title, and falls back to the path", async () => {
        // A crawled page with an empty `<title>` stores `title: ""`. SQL says
        // `nullif(frontmatter->>'title', '')`, so the row shows its path and
        // sorts under it; an adapter that only checked for absence would show
        // a blank cell and sort it first under "A to Z".
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Untitled Documents",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Untitled Handbook",
          kind: "website",
        });
        await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "blank/page.md",
          frontmatter: { type: "Document", title: "" },
          body: "no title",
        });
        const page = await db.listSourceDocuments(source.id, { pageSize: 50 });
        expect(page.items.map((row) => row.title)).toEqual(["blank/page.md"]);
      });

      it("resolves a page identity to its active Document only", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Documents By Path",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Site",
          kind: "website",
        });
        const live = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "about.md",
          frontmatter: { type: "Document", title: "About" },
          body: "about us",
        });
        // Staged under another generation at the same path: not the answer.
        await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          generationId: "00000000-0000-4000-8000-000000000930",
          path: "about.md",
          frontmatter: { type: "Document", title: "About (staged)" },
          body: "about us, rewritten",
        });

        const found = await db.getSourceDocumentByPath(source.id, "about.md");
        expect(found?.id).toBe(live.id);
        expect(found?.body).toBe("about us");
        expect(await db.getSourceDocumentByPath(source.id, "missing.md")).toBeNull();
        // Another Source's path is not this Source's Document.
        const other = await db.createSource({
          collectionId: collection.id,
          name: "Other",
          kind: "website",
        });
        expect(await db.getSourceDocumentByPath(other.id, "about.md")).toBeNull();

        await db.deleteSourceKnowledgeGeneration(
          source.id,
          "00000000-0000-4000-8000-000000000930"
        );
      });

      it("falls back to the path when a Document has no title", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Untitled Documents",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Raw",
          kind: "text",
        });
        await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "raw/note.md",
          frontmatter: { type: "Document" },
          body: "note",
        });
        const page = await db.listSourceDocuments(source.id);
        expect(page.items[0]!.title).toBe("raw/note.md");
        expect(page.items[0]!.resourceUrl).toBeNull();
      });

      it("shows the new generation's Documents after a re-crawl, not both", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Documents Generations",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Site",
          kind: "website",
        });
        await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "index.md",
          frontmatter: { type: "Document", title: "Old" },
          body: "old",
        });
        const generationId = "00000000-0000-4000-8000-000000000927";
        await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          generationId,
          path: "index.md",
          frontmatter: { type: "Document", title: "New" },
          body: "new",
        });
        // Staged, not committed: the table still shows the live set.
        expect(
          (await db.listSourceDocuments(source.id)).items.map((row) => row.title)
        ).toEqual(["Old"]);

        await db.commitSourceKnowledgeGeneration({
          sourceId: source.id,
          expectedActiveGenerationId: source.activeGenerationId,
          generationId,
        });
        const after = await db.listSourceDocuments(source.id);
        expect(after.total).toBe(1);
        expect(after.items.map((row) => row.title)).toEqual(["New"]);

        // Leave no retired generation behind: the ledger sweep's own case
        // counts them database-wide, and a fixture is not a finding.
        await db.deleteSourceKnowledgeGeneration(
          source.id,
          source.activeGenerationId
        );
      });
    });

    describe("a Document's Summary (#931)", () => {
      const newSummarisableDocument = async (name: string, body: string) => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name });
        const source = await db.createSource({
          collectionId: collection.id,
          name: `${name} source`,
          kind: "website",
        });
        const document = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "index.md",
          frontmatter: { type: "Document", title: "Home" },
          body,
        });
        return { collection, source, document };
      };

      it("starts with none, then caches the first one written", async () => {
        const { document } = await newSummarisableDocument(
          "Summary first write",
          "The office closes at six."
        );
        expect((await db.getConcept(document.id))?.summary).toBeNull();
        expect((await db.getConcept(document.id))?.summaryGenerated).toBeNull();

        const written = await db.setConceptSummary(document.id, {
          text: "The office closes at six.",
          by: "summariser/1",
          at: "2026-09-20T12:00:00.000Z",
        });
        expect(written?.summary).toBe("The office closes at six.");
        expect(written?.summaryGenerated).toEqual({
          by: "summariser/1",
          at: "2026-09-20T12:00:00.000Z",
        });
        expect((await db.getConcept(document.id))?.summary).toBe(
          "The office closes at six."
        );
      });

      it("keeps the first write when two openers race", async () => {
        const { document } = await newSummarisableDocument(
          "Summary race",
          "body"
        );
        await db.setConceptSummary(document.id, {
          text: "First",
          by: "summariser/1",
          at: "2026-09-20T12:00:00.000Z",
        });
        // The loser reads the winner's summary rather than replacing it, which
        // is what makes "one call per Document generation" true under load.
        const second = await db.setConceptSummary(document.id, {
          text: "Second",
          by: "summariser/1",
          at: "2026-09-20T12:00:01.000Z",
        });
        expect(second?.summary).toBe("First");
        expect((await db.getConcept(document.id))?.summary).toBe("First");
      });

      it("answers null for a Document that is gone", async () => {
        expect(
          await db.setConceptSummary("no-such-document", {
            text: "x",
            by: "summariser/1",
            at: "2026-09-20T12:00:00.000Z",
          })
        ).toBeNull();
      });

      it("keeps the summary through a re-crawl that changed nothing", async () => {
        const { source, document } = await newSummarisableDocument(
          "Summary unchanged crawl",
          "The office closes at six."
        );
        await db.setConceptSummary(document.id, {
          text: "Opening hours.",
          by: "summariser/1",
          at: "2026-09-20T12:00:00.000Z",
        });

        const generationId = "00000000-0000-4000-8000-000000000931";
        const restaged = await db.createConcept({
          collectionId: document.collectionId,
          sourceId: source.id,
          generationId,
          path: document.path,
          frontmatter: { type: "Document", title: "Home" },
          body: "The office closes at six.",
        });
        await db.commitSourceKnowledgeGeneration({
          sourceId: source.id,
          expectedActiveGenerationId: source.activeGenerationId,
          generationId,
        });

        const after = await db.getConcept(restaged.id);
        expect(after?.summary).toBe("Opening hours.");
        expect(after?.summaryGenerated?.by).toBe("summariser/1");
        await db.deleteSourceKnowledgeGeneration(
          source.id,
          source.activeGenerationId
        );
      });

      it("drops the summary through a re-crawl that rewrote the page", async () => {
        const { source, document } = await newSummarisableDocument(
          "Summary changed crawl",
          "The office closes at six."
        );
        await db.setConceptSummary(document.id, {
          text: "Opening hours.",
          by: "summariser/1",
          at: "2026-09-20T12:00:00.000Z",
        });

        const generationId = "00000000-0000-4000-8000-000000000932";
        const restaged = await db.createConcept({
          collectionId: document.collectionId,
          sourceId: source.id,
          generationId,
          path: document.path,
          frontmatter: { type: "Document", title: "Home" },
          body: "The office is open around the clock from October.",
        });
        await db.commitSourceKnowledgeGeneration({
          sourceId: source.id,
          expectedActiveGenerationId: source.activeGenerationId,
          generationId,
        });

        // A summary describing last month's page must not survive the crawl
        // that replaced it; the next opener pays once for the new generation.
        const after = await db.getConcept(restaged.id);
        expect(after?.summary).toBeNull();
        expect(after?.summaryGenerated).toBeNull();
        await db.deleteSourceKnowledgeGeneration(
          source.id,
          source.activeGenerationId
        );
      });
    });

    describe("the memory extraction record (#930)", () => {
      const newExtractablePage = async (name: string) => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name });
        const source = await db.createSource({
          collectionId: collection.id,
          name: `${name} source`,
          kind: "website",
        });
        return { collection, source };
      };

      it("creates the row on the first attempt and updates it in place after", async () => {
        const { collection, source } = await newExtractablePage("Extraction record");
        expect(
          await db.getMemoryExtraction(source.id, "handbook/leave.md")
        ).toBeNull();

        const first = await db.recordMemoryExtraction({
          organizationId: ctx.organizationId,
          collectionId: collection.id,
          sourceId: source.id,
          documentPath: "handbook/leave.md",
          bodyHash: null,
          status: "skipped_no_provider",
          memoryCount: 0,
          capped: false,
          attempts: 1,
          lastError: null,
          extractedAt: null,
        });
        expect(first.status).toBe("skipped_no_provider");

        const second = await db.recordMemoryExtraction({
          organizationId: ctx.organizationId,
          collectionId: collection.id,
          sourceId: source.id,
          documentPath: "handbook/leave.md",
          bodyHash: "abc123",
          status: "done",
          memoryCount: 3,
          capped: true,
          attempts: 2,
          lastError: null,
          extractedAt: "2026-09-20T12:00:00.000Z",
        });
        // Upserted on the page pair, not inserted again: two crawls of one
        // site racing is ordinary, and neither knows about the other's row.
        expect(second.id).toBe(first.id);
        expect(second).toMatchObject({
          status: "done",
          memoryCount: 3,
          capped: true,
          attempts: 2,
          bodyHash: "abc123",
        });
        expect(
          await db.listMemoryExtractions(source.id)
        ).toHaveLength(1);
      });

      it("keeps one row per page and lists them by path", async () => {
        const { collection, source } = await newExtractablePage("Extraction pages");
        for (const path of ["b.md", "a.md"]) {
          await db.recordMemoryExtraction({
            organizationId: ctx.organizationId,
            collectionId: collection.id,
            sourceId: source.id,
            documentPath: path,
            bodyHash: "hash",
            status: "done",
            memoryCount: 1,
            capped: false,
            attempts: 1,
            lastError: null,
            extractedAt: "2026-09-20T12:00:00.000Z",
          });
        }
        expect(
          (await db.listMemoryExtractions(source.id)).map((row) => row.documentPath)
        ).toEqual(["a.md", "b.md"]);
      });

      it("keeps a failure's error, which is all a failure leaves", async () => {
        const { collection, source } = await newExtractablePage("Extraction failure");
        const failed = await db.recordMemoryExtraction({
          organizationId: ctx.organizationId,
          collectionId: collection.id,
          sourceId: source.id,
          documentPath: "handbook/leave.md",
          bodyHash: null,
          status: "failed",
          memoryCount: 0,
          capped: false,
          attempts: 3,
          lastError: "upstream is down",
          extractedAt: null,
        });
        expect(failed.lastError).toBe("upstream is down");
        expect(failed.attempts).toBe(3);
      });

      it("goes with the Source it describes", async () => {
        const { collection, source } = await newExtractablePage("Extraction cascade");
        await db.recordMemoryExtraction({
          organizationId: ctx.organizationId,
          collectionId: collection.id,
          sourceId: source.id,
          documentPath: "handbook/leave.md",
          bodyHash: "hash",
          status: "done",
          memoryCount: 1,
          capped: false,
          attempts: 1,
          lastError: null,
          extractedAt: "2026-09-20T12:00:00.000Z",
        });
        await db.deleteSource(source.id);
        expect(await db.listMemoryExtractions(source.id)).toEqual([]);
      });

      it("queues the extraction job kind like any other", async () => {
        const { source } = await newExtractablePage("Extraction job kind");
        const job = await db.createBackgroundJob({
          organizationId: ctx.organizationId,
          kind: "extract_document_memories",
          sourceId: source.id,
          payload: {
            kind: "extract_document_memories",
            sourceId: source.id,
            documentPath: "handbook/leave.md",
          },
        });
        expect(job.kind).toBe("extract_document_memories");
        expect(job.status).toBe("queued");
      });
    });

    describe("a Document's chunks (#929)", () => {
      const newChunkedDocument = async (name: string, count: number) => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name });
        const source = await db.createSource({
          collectionId: collection.id,
          name: `${name} source`,
          kind: "text",
        });
        const document = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "handbook/leave.md",
          frontmatter: { type: "Document", title: "Leave" },
          body: "body",
        });
        await db.saveChunks(
          Array.from({ length: count }, (_, i) => ({
            conceptId: document.id,
            collectionId: collection.id,
            sourceId: source.id,
            content: `slice ${i}`,
            embedding: null,
          }))
        );
        return { assistant, collection, source, document };
      };

      it("returns them in body order, whatever order the ids fell in", async () => {
        const { document } = await newChunkedDocument("Chunk order", 5);
        const page = await db.listDocumentChunks(document.id);
        expect(page.total).toBe(5);
        // The point of the position column: ids are random and every row of
        // one insert shares `created_at` to the microsecond.
        expect(page.items.map((chunk) => chunk.text)).toEqual([
          "slice 0",
          "slice 1",
          "slice 2",
          "slice 3",
          "slice 4",
        ]);
        expect(page.items.map((chunk) => chunk.index)).toEqual([0, 1, 2, 3, 4]);
      });

      it("honours the write path's position over call order", async () => {
        // Two calls for one Document, each carrying its own body index: the
        // second must not restart at zero.
        const { collection, source, document } = await newChunkedDocument(
          "Chunk stated position",
          0
        );
        const write = (from: number, to: number) =>
          db.saveChunks(
            Array.from({ length: to - from }, (_, i) => ({
              conceptId: document.id,
              collectionId: collection.id,
              sourceId: source.id,
              content: `slice ${from + i}`,
              position: from + i,
              embedding: null,
            }))
          );
        await write(3, 5);
        await write(0, 3);
        const page = await db.listDocumentChunks(document.id);
        expect(page.items.map((chunk) => chunk.text)).toEqual([
          "slice 0",
          "slice 1",
          "slice 2",
          "slice 3",
          "slice 4",
        ]);
      });

      it("pages without dropping or repeating a chunk", async () => {
        const { document } = await newChunkedDocument("Chunk paging", 7);
        const first = await db.listDocumentChunks(document.id, { pageSize: 3 });
        const second = await db.listDocumentChunks(document.id, {
          pageSize: 3,
          page: 2,
        });
        const third = await db.listDocumentChunks(document.id, {
          pageSize: 3,
          page: 3,
        });
        expect(first.items).toHaveLength(3);
        expect(second.items).toHaveLength(3);
        expect(third.items).toHaveLength(1);
        for (const page of [first, second, third]) expect(page.total).toBe(7);

        const texts = [...first.items, ...second.items, ...third.items].map(
          (chunk) => chunk.text
        );
        expect(new Set(texts).size).toBe(7);
        expect(texts).toEqual(
          Array.from({ length: 7 }, (_, i) => `slice ${i}`)
        );
        // The second page's indexes continue the first's, so the cards keep
        // numbering 04, 05, 06 rather than restarting at 01.
        expect(second.items.map((chunk) => chunk.index)).toEqual([3, 4, 5]);
      });

      it("is empty for a Document nothing has chunked", async () => {
        const { document } = await newChunkedDocument("Chunk empty", 0);
        const page = await db.listDocumentChunks(document.id);
        expect(page).toEqual({ items: [], total: 0 });
        expect(await db.countConceptChunks(document.id)).toBe(0);
      });

      it("carries the text and nothing that would leak an embedding", async () => {
        const { document } = await newChunkedDocument("Chunk shape", 1);
        const [chunk] = (await db.listDocumentChunks(document.id)).items;
        expect(Object.keys(chunk!).sort()).toEqual(["id", "index", "text"]);
      });

      it("counts the same chunks the tab pages", async () => {
        const { document } = await newChunkedDocument("Chunk count", 4);
        expect(await db.countConceptChunks(document.id)).toBe(4);
        expect((await db.listDocumentChunks(document.id)).total).toBe(4);
      });
    });

    describe("knowledge memories (#926)", () => {
      /** A Collection, a Source and one Document, the shape a memory hangs off. */
      const newPage = async (name: string) => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name });
        const source = await db.createSource({
          collectionId: collection.id,
          name: `${name} source`,
          kind: "text",
        });
        const concept = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "handbook/leave.md",
          frontmatter: { type: "Document", title: "Leave" },
          body: "Unused leave expires on 31 March.",
        });
        return { collection, source, concept };
      };

      const remember = async (
        page: Awaited<ReturnType<typeof newPage>>,
        text: string
      ) =>
        db.table("knowledgeMemories").insert({
          organizationId: ctx.organizationId,
          collectionId: page.collection.id,
          sourceId: page.source.id,
          documentPath: page.concept.path,
          conceptId: page.concept.id,
          text,
          quote: "Unused leave expires on 31 March.",
          generatedBy: "process:knowledge-memory-extraction",
          generatedAt: new Date().toISOString(),
        });

      it("defaults the forget state to live and the restatement count to one", async () => {
        const page = await newPage("Memory defaults");
        const memory = await remember(page, "Unused leave expires on 31 March.");
        expect(memory.forgottenAt).toBeNull();
        expect(memory.forgetReason).toBeNull();
        expect(memory.forgottenBy).toBeNull();
        expect(memory.sourceCount).toBe(1);
        expect(memory.chunkId).toBeNull();
      });

      it("lists a page's live memories, and the forgotten ones only on request", async () => {
        const page = await newPage("Memory listing");
        const kept = await remember(page, "Leave expires on 31 March.");
        const dropped = await remember(page, "Leave rolls over indefinitely.");

        const forgotten = await db.table("knowledgeMemories").update(dropped.id, {
          forgottenAt: new Date().toISOString(),
          forgetReason: "Contradicted by the 2026 policy",
          forgottenBy: ctx.userId,
        });
        expect(forgotten.forgetReason).toBe("Contradicted by the 2026 policy");

        const live = await db.table("knowledgeMemories").list({
          sourceId: page.source.id,
          documentPath: page.concept.path,
          forgottenAt: null,
        });
        expect(live.map((row) => row.id)).toEqual([kept.id]);

        const all = await db.table("knowledgeMemories").list({
          sourceId: page.source.id,
          documentPath: page.concept.path,
        });
        expect(all.map((row) => row.id).sort()).toEqual(
          [kept.id, dropped.id].sort()
        );
      });

      it("restores a forgotten memory by clearing the whole state", async () => {
        const page = await newPage("Memory restore");
        const memory = await remember(page, "Leave expires on 31 March.");
        await db.table("knowledgeMemories").update(memory.id, {
          forgottenAt: new Date().toISOString(),
          forgetReason: "Wrong",
          forgottenBy: ctx.userId,
        });
        const restored = await db.table("knowledgeMemories").update(memory.id, {
          forgottenAt: null,
          forgetReason: null,
          forgottenBy: null,
        });
        expect(restored.forgottenAt).toBeNull();
        expect(restored.forgetReason).toBeNull();
        expect(restored.forgottenBy).toBeNull();
        expect(restored.text).toBe("Leave expires on 31 March.");
      });

      // The whole reason identity is (source, path): a re-crawl deletes the
      // row the memory was read from and mints a new one for the same page.
      it("survives the generation swap that deletes the Document it came from", async () => {
        const page = await newPage("Memory across generations");
        const memory = await remember(page, "Leave expires on 31 March.");

        const generationId = "00000000-0000-4000-8000-00000000091a";
        const restaged = await db.createConcept({
          collectionId: page.collection.id,
          sourceId: page.source.id,
          generationId,
          path: page.concept.path,
          frontmatter: { type: "Document", title: "Leave" },
          body: "Unused leave expires on 31 March.",
        });
        await expect(
          db.commitSourceKnowledgeGeneration({
            sourceId: page.source.id,
            expectedActiveGenerationId: page.source.activeGenerationId,
            generationId,
          })
        ).resolves.toBe(true);
        await db.deleteSourceKnowledgeGeneration(
          page.source.id,
          page.source.activeGenerationId
        );

        const after = await db.table("knowledgeMemories").get(memory.id);
        expect(after?.conceptId).toBeNull();
        expect(after?.text).toBe("Leave expires on 31 March.");
        // And the pair still resolves to the page's current Document.
        const current = (await db.listConcepts(page.collection.id)).find(
          (concept) =>
            concept.sourceId === after?.sourceId &&
            concept.path === after?.documentPath
        );
        expect(current?.id).toBe(restaged.id);
      });

      it("goes with the Source, which has no pages left to remember", async () => {
        const page = await newPage("Memory cascade");
        const memory = await remember(page, "Leave expires on 31 March.");
        await db.deleteSource(page.source.id);
        expect(await db.table("knowledgeMemories").get(memory.id)).toBeNull();
      });

      it("is invisible to another Organization's pinned view", async () => {
        const page = await newPage("Memory tenancy");
        const memory = await remember(page, "Leave expires on 31 March.");
        const foreign = createOrgPinnedDb(db, ctx.foreignOrganizationId);
        expect(await foreign.table("knowledgeMemories").get(memory.id)).toBeNull();
        expect(
          (await foreign.table("knowledgeMemories").list()).map((row) => row.id)
        ).not.toContain(memory.id);
      });
    });

    describe("source knowledge generations", () => {
      it("hides a staged generation until one compare-and-swap commits it", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Generation Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Versioned source",
          kind: "text",
        });
        const prior = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          path: "active.md",
          frontmatter: { type: "Document", title: "Active" },
          body: "active",
        });
        const generationId = "00000000-0000-4000-8000-000000000099";
        const staged = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          generationId,
          path: "staged.md",
          frontmatter: { type: "Document", title: "Staged" },
          body: "staged",
        });
        const retriedStage = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          generationId,
          path: "staged.md",
          frontmatter: { type: "Document", title: "Staged retry" },
          body: "staged retry",
        });
        expect(retriedStage.id).toBe(staged.id);

        expect((await db.listConcepts(collection.id)).map((c) => c.id)).toEqual([
          prior.id,
        ]);
        await expect(
          db.commitSourceKnowledgeGeneration({
            sourceId: source.id,
            expectedActiveGenerationId: source.activeGenerationId,
            generationId,
          })
        ).resolves.toBe(true);
        expect((await db.listConcepts(collection.id)).map((c) => c.id)).toEqual([
          staged.id,
        ]);
        expect((await db.getConcept(staged.id))?.body).toBe("staged retry");
        const competingGenerationId = "00000000-0000-4000-8000-000000000100";
        const competing = await db.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          generationId: competingGenerationId,
          path: "competing.md",
          frontmatter: { type: "Document", title: "Competing" },
          body: "competing",
        });
        await expect(
          db.commitSourceKnowledgeGeneration({
            sourceId: source.id,
            expectedActiveGenerationId: source.activeGenerationId,
            generationId: competingGenerationId,
          })
        ).resolves.toBe(false);
        await expect(
          db.deleteSourceKnowledgeGeneration(source.id, competingGenerationId)
        ).resolves.toEqual([competing.id]);
        await expect(
          db.deleteSourceKnowledgeGeneration(source.id, source.activeGenerationId)
        ).resolves.toEqual([prior.id]);
      });

      // A re-crawl stages a fresh row per page with a fresh id, so anything
      // keyed by Concept id alone is lost at cutover. `excluded` and
      // `recrawl_schedule` are admin decisions about the page, not crawled
      // material, and the page's identity across generations is (source, path).
      it("carries per-page admin state across a re-crawl's generation swap", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Re-crawl Carry-over Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Re-crawled site",
          kind: "website",
        });
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        const embedding = new Array<number>(1536).fill(0);
        embedding[7] = 1;
        const body = "Alumni donation records.";
        const crawl = async (paths: string[], generationId?: string) => {
          const pages = [];
          for (const path of paths) {
            pages.push(
              await db.createConcept({
                collectionId: collection.id,
                sourceId: source.id,
                path,
                frontmatter: { type: "Web Page", title: path },
                body,
                ...(generationId ? { generationId } : {}),
              })
            );
          }
          await db.saveChunks(
            pages.map((page) => ({
              conceptId: page.id,
              collectionId: collection.id,
              sourceId: source.id,
              content: body,
              embedding,
            }))
          );
          return pages;
        };
        const retrieved = async () =>
          (
            await db.searchChunks(assistant.id, collection.id, {
              embedding,
              text: "alumni donation records",
            })
          ).length;

        const [secret] = await crawl([
          "secret.md",
          "cadence.md",
          "plain.md",
        ]);
        await db.setConceptExcluded(secret!.id, true);
        expect(await retrieved()).toBe(2); // the excluded page is already out

        // The next crawl finds the same three pages, plus one that is new.
        const generationId = "00000000-0000-4000-8000-000000000103";
        const restaged = await crawl(
          ["secret.md", "cadence.md", "plain.md", "fresh.md"],
          generationId
        );
        expect(restaged.map((page) => page.id)).not.toContain(secret!.id);
        await expect(
          db.commitSourceKnowledgeGeneration({
            sourceId: source.id,
            expectedActiveGenerationId: source.activeGenerationId,
            generationId,
          })
        ).resolves.toBe(true);

        const byPath = new Map(
          (await db.listConcepts(collection.id)).map((c) => [c.path, c])
        );
        expect(byPath.get("secret.md")?.id).toBe(restaged[0]!.id);
        expect(byPath.get("secret.md")?.excluded).toBe(true);
        // Carried state is per page: the untouched ones keep the defaults.
        expect(byPath.get("plain.md")?.excluded).toBe(false);
        expect(byPath.get("plain.md")?.recrawlSchedule).toBeNull();
        expect(byPath.get("fresh.md")?.excluded).toBe(false);
        expect(byPath.get("fresh.md")?.recrawlSchedule).toBeNull();
        // Still out of retrieval, under the new id.
        expect(await retrieved()).toBe(3); // cadence + plain + fresh

        // A page that disappears from a crawl and later returns comes back
        // included, inheriting the Source cadence. Deliberate, not incidental:
        // the state lives on the page row and dies with its generation.
        await db.deleteSourceKnowledgeGeneration(
          source.id,
          source.activeGenerationId
        );
        const secondGenerationId = "00000000-0000-4000-8000-000000000104";
        await crawl(["cadence.md"], secondGenerationId);
        await expect(
          db.commitSourceKnowledgeGeneration({
            sourceId: source.id,
            expectedActiveGenerationId: generationId,
            generationId: secondGenerationId,
          })
        ).resolves.toBe(true);
        const thirdGenerationId = "00000000-0000-4000-8000-000000000105";
        await crawl(["cadence.md", "secret.md"], thirdGenerationId);
        await expect(
          db.commitSourceKnowledgeGeneration({
            sourceId: source.id,
            expectedActiveGenerationId: secondGenerationId,
            generationId: thirdGenerationId,
          })
        ).resolves.toBe(true);
        const afterGap = new Map(
          (await db.listConcepts(collection.id)).map((c) => [c.path, c])
        );
        expect(afterGap.get("secret.md")?.excluded).toBe(false); // absent for a crawl

        await db.deleteSource(source.id);
        await db.deleteAssistant(assistant.id);
      });

      it("reaps stale inactive generations but preserves resumable work", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Generation Reaper Collection",
        });
        const orphanSource = await db.createSource({
          collectionId: collection.id,
          name: "Orphan generation source",
          kind: "text",
        });
        const orphanGeneration = "00000000-0000-4000-8000-000000000101";
        await db.createConcept({
          collectionId: collection.id,
          sourceId: orphanSource.id,
          generationId: orphanGeneration,
          path: "orphan.md",
          frontmatter: { type: "Document", title: "Orphan" },
          body: "orphan",
        });

        const resumableSource = await db.createSource({
          collectionId: collection.id,
          name: "Resumable generation source",
          kind: "text",
        });
        const resumableGeneration = "00000000-0000-4000-8000-000000000102";
        await db.updateSource(resumableSource.id, {
          config: {
            ...resumableSource.config,
            crawlIngestGenerationId: resumableGeneration,
          },
        });
        await systemDb.createConcept({
          collectionId: collection.id,
          sourceId: resumableSource.id,
          generationId: resumableGeneration,
          path: "resumable.md",
          frontmatter: { type: "Document", title: "Resumable" },
          body: "resumable",
        });

        const report = await systemDb.sweepRuntimeLedgers(
          "2030-01-01T00:00:00.000Z",
          10,
        );
        expect(report.sourceGenerations).toBe(1);
        await expect(
          systemDb.deleteSourceKnowledgeGeneration(
            orphanSource.id,
            orphanGeneration,
          ),
        ).resolves.toEqual([]);
        await expect(
          systemDb.deleteSourceKnowledgeGeneration(
            resumableSource.id,
            resumableGeneration,
          ),
        ).resolves.toHaveLength(1);
      });
    });

    describe("background jobs", () => {
      it("fences Slack reply checkpoints and keeps the first event payload on redelivery", async () => {
        const input = { id: `slack-${shortId()}`, organizationId: ctx.organizationId,
          kind: "answer_slack_mention" as const, payload: { eventId: "EvTEST" },
          nextRunAt: "2026-07-09T10:00:00.000Z" };
        const job = await systemDb.createBackgroundJob(input);
        expect((await systemDb.createBackgroundJob({ ...input, payload: {} })).payload).toEqual(input.payload);
        const [claim] = await systemDb.claimBackgroundJobs({ kind: input.kind, workerId: "slack-test",
          now: "2026-07-09T10:01:00.000Z", staleBefore: "2026-07-09T09:45:00.000Z", limit: 1 });
        expect(claim?.id).toBe(job.id);
        const payload = { ...input.payload, reply: "Ready", deliveryAttempted: true };
        expect(await systemDb.checkpointBackgroundJob({ id: job.id, leaseToken: "00000000-0000-0000-0000-000000000000", payload })).toBe(false);
        expect(await systemDb.checkpointBackgroundJob({ id: job.id, leaseToken: claim!.leaseToken!, payload })).toBe(true);
        expect((await systemDb.createBackgroundJob(input)).payload).toEqual(payload);
        await systemDb.settleBackgroundJob({ id: job.id, leaseToken: claim!.leaseToken!,
          now: "2026-07-09T10:02:00.000Z", outcome: { status: "succeeded" } });
        expect(await systemDb.checkpointBackgroundJob({ id: job.id, leaseToken: claim!.leaseToken!, payload: {} })).toBe(false);
      });
      it("returns the existing ledger row for a repeated stable job id", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Idempotent Job Collection",
        });
        const input = {
          id: `reconcile-${shortId()}`,
          kind: "promote_memories" as const,
          payload: {
            kind: "promote_memories",
            collectionId: collection.id,
          },
        };

        const first = await db.createBackgroundJob(input);
        const retry = await db.createBackgroundJob(input);

        expect(retry).toEqual(first);
      });

      it("assigns source-less jobs directly to their organization", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Source-less Job Collection",
        });
        const job = await db.createBackgroundJob({
          kind: "promote_memories",
          payload: {
            kind: "promote_memories",
            collectionId: collection.id,
          },
        });

        expect(job.organizationId).toBe(ctx.organizationId);
      });

      it("rejects an explicit tenant that conflicts with a job's domain reference", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Tenant-checked Job Collection",
        });

        await expect(
          db.createBackgroundJob({
            organizationId: ctx.foreignOrganizationId,
            kind: "promote_memories",
            payload: {
              kind: "promote_memories",
              collectionId: collection.id,
            },
          })
        ).rejects.toThrow();
      });

      it("rejects a secondary payload reference from another tenant", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Secondary-reference Job Collection",
        });

        await expect(
          db.createBackgroundJob({
            organizationId: ctx.organizationId,
            kind: "ingest_source",
            payload: {
              kind: "ingest_source",
              assistantId: ctx.foreignAssistantId,
              collectionId: collection.id,
            },
          })
        ).rejects.toThrow();
      });

      it("rejects a Concept paired with a different Collection", async () => {
        const assistant = await newAssistant();
        const first = await db.createCollection(assistant.id, {
          name: "Concept Parent A",
        });
        const second = await db.createCollection(assistant.id, {
          name: "Concept Parent B",
        });
        const concept = await db.createConcept({
          collectionId: first.id,
          sourceId: null,
          path: "parent.md",
          frontmatter: { type: "Document", title: "Parent" },
          body: "Parent",
        });

        await expect(db.createBackgroundJob({
          organizationId: ctx.organizationId,
          kind: "promote_memories",
          payload: {
            kind: "promote_memories",
            collectionId: second.id,
            conceptId: concept.id,
          },
        })).rejects.toThrow();
      });

      it("never leases one due job to two concurrent workers", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Concurrent Job Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Concurrent job source",
          kind: "text",
        });
        const job = await db.createBackgroundJob({
          kind: "promote_memories",
          sourceId: source.id,
          payload: {
            kind: "promote_memories",
            assistantId: assistant.id,
            collectionId: collection.id,
            sourceId: source.id,
            rawText: "hello",
          },
          nextRunAt: "2026-07-09T10:00:00.000Z",
        });

        const claim = (workerId: string) =>
          systemDb.claimBackgroundJobs({
            kind: "promote_memories",
            workerId,
            now: "2026-07-09T10:01:00.000Z",
            staleBefore: "2026-07-09T09:45:00.000Z",
            limit: 1,
          });
        const [first, second] = await Promise.all([
          claim("concurrent-worker-1"),
          claim("concurrent-worker-2"),
        ]);

        expect([...first, ...second].map((claimed) => claimed.id)).toEqual([
          job.id,
        ]);
        const [lease] = [...first, ...second];
        await systemDb.settleBackgroundJob({
          id: job.id,
          leaseToken: lease!.leaseToken!,
          now: "2026-07-09T10:01:30.000Z",
          outcome: { status: "succeeded" },
        });
      });

      it("postpones a claimed job without using up one of its attempts", async () => {
        const job = await db.createBackgroundJob({
          organizationId: (await newAssistant()).organizationId,
          kind: "promote_memories",
          payload: { kind: "promote_memories" },
          maxAttempts: 1,
          nextRunAt: "2026-07-09T10:00:00.000Z",
        });
        const claim = (now: string) =>
          systemDb.claimBackgroundJobs({
            kind: "promote_memories", workerId: "postpone", now,
            staleBefore: "2026-07-09T09:45:00.000Z", limit: 50,
          }).then((jobs) => jobs.find((claimed) => claimed.id === job.id));
        const first = await claim("2026-07-09T10:01:00.000Z");
        expect(await systemDb.settleBackgroundJob({
          id: job.id, leaseToken: first!.leaseToken!, now: "2026-07-09T10:02:00.000Z",
          outcome: { status: "postponed", error: "Daily AI budget reached", nextRunAt: "2026-07-10T00:00:00.000Z" },
        })).toBe(true);
        expect(await claim("2026-07-09T23:59:00.000Z")).toBeUndefined();
        const second = await claim("2026-07-10T00:00:00.000Z");
        expect(second).toMatchObject({ status: "running", attempts: 1 });
        await systemDb.settleBackgroundJob({
          id: job.id, leaseToken: second!.leaseToken!, now: "2026-07-10T00:01:00.000Z",
          outcome: { status: "succeeded" },
        });
      });

      it("rejects settlement from a worker whose lease was reclaimed", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Fenced Job Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Fenced job source",
          kind: "text",
        });
        const job = await db.createBackgroundJob({
          kind: "promote_memories",
          sourceId: source.id,
          payload: { kind: "promote_memories" },
          nextRunAt: "2026-07-09T10:00:00.000Z",
        });
        const [expiredLease] = await systemDb.claimBackgroundJobs({
          kind: "promote_memories",
          workerId: "expired-worker",
          now: "2026-07-09T10:01:00.000Z",
          staleBefore: "2026-07-09T09:45:00.000Z",
          limit: 1,
        });
        expect(expiredLease?.leaseToken).toBeTruthy();
        const reclaimed = await systemDb.claimBackgroundJobs({
          kind: "promote_memories",
          workerId: "current-worker",
          now: "2026-07-09T10:20:00.000Z",
          staleBefore: "2026-07-09T10:05:00.000Z",
          limit: 1,
        });
        expect(reclaimed.map((claimed) => claimed.id)).toEqual([job.id]);

        expect(
          await systemDb.settleBackgroundJob({
            id: job.id,
            leaseToken: expiredLease!.leaseToken!,
            now: "2026-07-09T10:21:00.000Z",
            outcome: { status: "succeeded" },
          })
        ).toBe(false);
        expect(
          await systemDb.settleBackgroundJob({
            id: job.id,
            leaseToken: reclaimed[0]!.leaseToken!,
            now: "2026-07-09T10:22:00.000Z",
            outcome: { status: "succeeded" },
          })
        ).toBe(true);
        expect(await db.listBackgroundJobsForSource(source.id)).toEqual([
          expect.objectContaining({
            id: job.id,
            status: "succeeded",
            lockedAt: null,
            lockedBy: null,
          }),
        ]);
      });

      it("leases terminal cleanup and settles it only after cleanup succeeds", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Terminal Lease Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Terminal lease source",
          kind: "text",
        });
        const job = await db.createBackgroundJob({
          kind: "promote_memories",
          sourceId: source.id,
          payload: { kind: "promote_memories" },
          maxAttempts: 3,
          nextRunAt: "2026-07-09T10:00:00.000Z",
        });
        for (const [workerId, now, staleBefore] of [
          ["worker-1", "2026-07-09T10:01:00.000Z", "2026-07-09T09:45:00.000Z"],
          ["worker-2", "2026-07-09T10:20:00.000Z", "2026-07-09T10:05:00.000Z"],
          ["worker-3", "2026-07-09T10:40:00.000Z", "2026-07-09T10:25:00.000Z"],
        ]) {
          await expect(systemDb.claimBackgroundJobs({
            kind: "promote_memories",
            workerId: workerId!,
            now: now!,
            staleBefore: staleBefore!,
            limit: 1,
          })).resolves.toHaveLength(1);
        }

        const terminal = await systemDb.claimTerminalBackgroundJobs({
          kind: "promote_memories",
          workerId: "worker-4",
          now: "2026-07-09T11:00:00.000Z",
          staleBefore: "2026-07-09T10:45:00.000Z",
          limit: 1,
        });
        expect(terminal).toEqual([
          expect.objectContaining({
            id: job.id,
            status: "running",
            attempts: 3,
            error: "Worker lease expired after final attempt",
            lockedAt: "2026-07-09T11:00:00.000Z",
            lockedBy: "worker-4",
          }),
        ]);
        await expect(systemDb.settleBackgroundJob({
          id: job.id,
          leaseToken: terminal[0]!.leaseToken!,
          now: "2026-07-09T11:00:01.000Z",
          outcome: {
            status: "failed",
            error: "Worker lease expired after final attempt",
          },
        })).resolves.toBe(true);
        await expect(db.listBackgroundJobsForSource(source.id)).resolves.toEqual([
          expect.objectContaining({
            id: job.id,
            status: "failed",
            attempts: 3,
            error: "Worker lease expired after final attempt",
            lockedAt: null,
            lockedBy: null,
          }),
        ]);
      });

      it("claims due ingestion jobs once and records lock metadata", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Job Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Job source",
          kind: "text",
        });
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        const rawText = "large payload ".repeat(100_000);
        const payloadVersion = await db.stageSourceIngestJob({
          assistantId: assistant.id,
          collectionId: collection.id,
          sourceId: source.id,
          rawText,
        });
        const [job] = await db.listBackgroundJobsForSource(source.id, "ingest_source");
        expect(job?.payload).toMatchObject({ payloadVersion });
        expect(job?.payload).not.toHaveProperty("rawText");
        expect(await db.getSourceIngestPayload(source.id, payloadVersion)).toEqual({
          version: payloadVersion,
          rawText,
          drafts: null,
        });
        const drafts = [
          {
            path: "frozen.md",
            frontmatter: { type: "Document", title: "Frozen" },
            body: "The retry must reuse this exact draft.",
          },
        ];
        const jobClaimNow = new Date(Date.now() + 60_000);

        const claimed = await systemDb.claimBackgroundJobs({
          kind: "ingest_source",
          workerId: "worker-1",
          now: jobClaimNow.toISOString(),
          staleBefore: new Date(jobClaimNow.getTime() - 15 * 60_000).toISOString(),
          limit: 5,
        });
        expect(claimed).toHaveLength(1);
        expect(claimed[0]).toMatchObject({
          id: job!.id,
          status: "running",
          attempts: 1,
          lockedBy: "worker-1",
        });
        const reclaimedAt = new Date(jobClaimNow.getTime() + 20 * 60_000);
        const reclaimed = await systemDb.claimBackgroundJobs({
          kind: "ingest_source",
          workerId: "worker-2",
          now: reclaimedAt.toISOString(),
          staleBefore: new Date(jobClaimNow.getTime() + 15 * 60_000).toISOString(),
          limit: 1,
        });
        expect(reclaimed).toHaveLength(1);
        expect(reclaimed[0]!.leaseToken).not.toBe(claimed[0]!.leaseToken);
        const frozen = await systemDb.initializeSourceIngestAttempt({
          jobId: job!.id,
          leaseToken: reclaimed[0]!.leaseToken!,
          sourceId: source.id,
          version: payloadVersion,
          drafts,
        });
        expect(frozen).toMatchObject({ drafts, cursor: 0 });
        const losingDrafts = [
          {
            path: "late.md",
            frontmatter: { type: "Document", title: "Late" },
            body: "A late enrichment result must never replace the winner.",
          },
        ];
        await expect(
          systemDb.initializeSourceIngestAttempt({
            jobId: job!.id,
            leaseToken: claimed[0]!.leaseToken!,
            sourceId: source.id,
            version: payloadVersion,
            drafts: losingDrafts,
          })
        ).resolves.toBeNull();
        await expect(
          systemDb.initializeSourceIngestAttempt({
            jobId: job!.id,
            leaseToken: reclaimed[0]!.leaseToken!,
            sourceId: source.id,
            version: payloadVersion,
            drafts: losingDrafts,
          })
        ).resolves.toEqual(frozen);
        await expect(
          systemDb.checkpointSourceIngestCursor({
            jobId: job!.id,
            leaseToken: reclaimed[0]!.leaseToken!,
            sourceId: source.id,
            version: payloadVersion,
            generationId: frozen!.generationId,
            cursor: 1,
          })
        ).resolves.toBe(true);
        await expect(
          systemDb.getSourceIngestPayload(source.id, payloadVersion)
        ).resolves.toEqual({ version: payloadVersion, rawText, drafts });
        await expect(
          systemDb.renewBackgroundJobLease({
            id: job.id,
            leaseToken: reclaimed[0]!.leaseToken!,
            now: new Date(reclaimedAt.getTime() + 30_000).toISOString(),
          })
        ).resolves.toBe(true);
        await expect(
          systemDb.renewBackgroundJobLease({
            id: job.id,
            leaseToken: "00000000-0000-4000-8000-000000000999",
            now: "2026-07-09T10:01:45.000Z",
          })
        ).resolves.toBe(false);

        await systemDb.settleBackgroundJob({
          id: job!.id,
          leaseToken: reclaimed[0]!.leaseToken!,
          now: new Date(reclaimedAt.getTime() + 60_000).toISOString(),
          outcome: { status: "succeeded" },
        });
        const secondClaim = await systemDb.claimBackgroundJobs({
          kind: "ingest_source",
          workerId: "worker-2",
          now: new Date(reclaimedAt.getTime() + 2 * 60_000).toISOString(),
          staleBefore: new Date(reclaimedAt.getTime() - 15 * 60_000).toISOString(),
          limit: 5,
        });
        expect(secondClaim).toEqual([]);
        expect(await db.listBackgroundJobsForSource(source.id, "ingest_source")).toHaveLength(1);
      });

      it("supersedes an older Source revision before its generation can commit", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Ordered Source revisions",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Application article",
          kind: "application",
        });
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        const firstVersion = await db.stageSourceIngestJob({
          assistantId: assistant.id,
          collectionId: collection.id,
          sourceId: source.id,
          rawText: "revision one",
        });
        const firstClaimAt = new Date(Date.now() + 60_000);
        const firstClaim = await systemDb.claimBackgroundJobs({
          kind: "ingest_source",
          workerId: "old-revision",
          now: firstClaimAt.toISOString(),
          staleBefore: new Date(
            firstClaimAt.getTime() - 15 * 60_000
          ).toISOString(),
          limit: 1,
        });
        const firstAttempt = await systemDb.initializeSourceIngestAttempt({
          jobId: firstClaim[0]!.id,
          leaseToken: firstClaim[0]!.leaseToken!,
          sourceId: source.id,
          version: firstVersion,
          drafts: [{
            path: "article.md",
            frontmatter: { type: "Document", title: "Revision one" },
            body: "revision one",
          }],
        });
        const firstConcept = await systemDb.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          generationId: firstAttempt!.generationId,
          path: "article.md",
          frontmatter: { type: "Document", title: "Revision one" },
          body: "revision one",
        });

        const secondVersion = await db.stageSourceIngestJob({
          assistantId: assistant.id,
          collectionId: collection.id,
          sourceId: source.id,
          rawText: "revision two",
        });
        await expect(
          systemDb.commitSourceIngestGeneration({
            jobId: firstClaim[0]!.id,
            leaseToken: firstClaim[0]!.leaseToken!,
            sourceId: source.id,
            version: firstVersion,
            expectedActiveGenerationId: firstAttempt!.expectedActiveGenerationId,
            generationId: firstAttempt!.generationId,
          })
        ).resolves.toBe(false);

        const secondClaim = await systemDb.claimBackgroundJobs({
          kind: "ingest_source",
          workerId: "new-revision",
          now: new Date(firstClaimAt.getTime() + 60_000).toISOString(),
          staleBefore: new Date(
            firstClaimAt.getTime() - 14 * 60_000
          ).toISOString(),
          limit: 1,
        });
        const secondAttempt = await systemDb.initializeSourceIngestAttempt({
          jobId: secondClaim[0]!.id,
          leaseToken: secondClaim[0]!.leaseToken!,
          sourceId: source.id,
          version: secondVersion,
          drafts: [{
            path: "article.md",
            frontmatter: { type: "Document", title: "Revision two" },
            body: "revision two",
          }],
        });
        await systemDb.createConcept({
          collectionId: collection.id,
          sourceId: source.id,
          generationId: secondAttempt!.generationId,
          path: "article.md",
          frontmatter: { type: "Document", title: "Revision two" },
          body: "revision two",
        });
        await expect(
          systemDb.commitSourceIngestGeneration({
            jobId: secondClaim[0]!.id,
            leaseToken: secondClaim[0]!.leaseToken!,
            sourceId: source.id,
            version: secondVersion,
            expectedActiveGenerationId: secondAttempt!.expectedActiveGenerationId,
            generationId: secondAttempt!.generationId,
          })
        ).resolves.toBe(true);
        expect((await db.listConcepts(collection.id)).map((item) => item.body)).toEqual([
          "revision two",
        ]);
        await expect(
          systemDb.deleteSourceKnowledgeGeneration(
            source.id,
            firstAttempt!.generationId,
          ),
        ).resolves.toEqual([firstConcept.id]);
      });
    });

    describe("API idempotency", () => {
      it("claims once, fences completion, replays, and rejects payload conflicts", async () => {
        const input = {
          scope: `${ctx.organizationId}:POST /things`,
          key: `contract-${crypto.randomUUID()}`,
          requestHash: "hash-a",
          now: "2026-08-27T01:00:00.000Z",
          staleBefore: "2026-08-27T00:50:00.000Z",
          expiresAt: "2026-08-28T01:00:00.000Z",
        };
        const [first, concurrent] = await Promise.all([
          db.claimApiIdempotency(input),
          db.claimApiIdempotency(input),
        ]);
        const claimed = [first, concurrent].find((claim) => claim.status === "claimed");
        expect(claimed?.status).toBe("claimed");
        expect([first.status, concurrent.status].sort()).toEqual(["claimed", "running"]);
        if (!claimed || claimed.status !== "claimed") throw new Error("claim missing");
        expect(
          await db.completeApiIdempotency({
            scope: input.scope,
            key: input.key,
            leaseToken: claimed.leaseToken,
            responseStatus: 201,
            responseBody: '{"id":"one"}',
            contentType: "application/json",
            now: "2026-08-27T01:00:01.000Z",
          })
        ).toBe(true);
        await expect(db.claimApiIdempotency(input)).resolves.toMatchObject({
          status: "completed",
          responseStatus: 201,
          responseBody: '{"id":"one"}',
        });
        await expect(
          db.claimApiIdempotency({ ...input, requestHash: "hash-b" })
        ).resolves.toEqual({ status: "conflict" });
      });

    });

    describe("runtime ledger retention", () => {
      it("deletes only old terminal rows and caps every ledger independently", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, {
          name: "Retention Collection",
        });
        const source = await db.createSource({
          collectionId: collection.id,
          name: "Retention Source",
          kind: "text",
        });
        const oldJob = await db.createBackgroundJob({
          kind: "promote_memories",
          sourceId: source.id,
          payload: {
            kind: "promote_memories",
            collectionId: collection.id,
          },
          nextRunAt: "1990-01-01T00:00:00.000Z",
        });
        const activeJob = await db.createBackgroundJob({
          kind: "promote_memories",
          sourceId: source.id,
          payload: {
            kind: "promote_memories",
            collectionId: collection.id,
          },
          nextRunAt: "1991-01-01T00:00:00.000Z",
        });
        const [claimedJob] = await systemDb.claimBackgroundJobs({
          kind: "promote_memories",
          workerId: "retention-job",
          now: "2000-01-01T00:00:00.000Z",
          staleBefore: "1999-01-01T00:00:00.000Z",
          limit: 1,
        });
        expect(claimedJob?.id).toBe(oldJob.id);
        await systemDb.settleBackgroundJob({
          id: oldJob.id,
          leaseToken: claimedJob!.leaseToken!,
          now: "2000-01-01T00:00:01.000Z",
          outcome: { status: "succeeded" },
        });

        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: `retention-${crypto.randomUUID()}`,
          title: "Retention",
        });
        const oldTurnRequest = crypto.randomUUID();
        const turn = await systemDb.claimConversationTurn({
          conversationId: conversation.id,
          requestId: oldTurnRequest,
          workerId: "retention-turn",
          now: "2000-01-01T00:00:00.000Z",
          staleBefore: "1999-01-01T00:00:00.000Z",
        });
        await systemDb.failConversationTurn({
          conversationId: conversation.id,
          requestId: oldTurnRequest,
          leaseToken: turn.leaseToken!,
          error: "terminal fixture",
          now: "2000-01-01T00:00:01.000Z",
        });

        const oldEffectMessage = await systemDb.appendMessage({
          conversationId: conversation.id,
          requestId: crypto.randomUUID(),
          role: "assistant",
          content: [{ type: "text", text: "old effect" }],
          deferredEffects: [{ kind: "create_improvement", title: "old" }],
        });
        const pendingEffectMessage = await systemDb.appendMessage({
          conversationId: conversation.id,
          requestId: crypto.randomUUID(),
          role: "assistant",
          content: [{ type: "text", text: "pending effect" }],
          deferredEffects: [{ kind: "create_improvement", title: "pending" }],
        });
        const [oldEffect] = await systemDb.claimTurnEffects({
          messageId: oldEffectMessage.id,
          workerId: "retention-effect",
          now: "2030-01-01T00:00:00.000Z",
          staleBefore: "2029-01-01T00:00:00.000Z",
          limit: 1,
        });
        await systemDb.settleTurnEffect({
          id: oldEffect!.id,
          leaseToken: oldEffect!.leaseToken,
          now: "2000-01-01T00:00:01.000Z",
          succeeded: true,
        });

        const scope = `${ctx.organizationId}:retention`;
        const oldKey = `old-${crypto.randomUUID()}`;
        await systemDb.claimApiIdempotency({
          scope,
          key: oldKey,
          requestHash: "old",
          now: "1999-01-01T00:00:00.000Z",
          staleBefore: "1998-01-01T00:00:00.000Z",
          expiresAt: "2000-01-01T00:00:00.000Z",
        });

        // An inbound Flow's run ledger sweeps here too: it is a record of a
        // machine call, never a Conversation, so it is coordination history
        // rather than product history and nothing else ever removes a row.
        const flow = await db.createFlow(assistant.id, {
          name: "Inbound",
          description: "called by another system",
          actions: ["custom_message"],
        });
        const run = (createdAt?: string) =>
          ({
            organizationId: ctx.organizationId,
            assistantId: assistant.id,
            flowId: flow.id,
            method: "POST",
            status: 200,
            ran: ["custom_message"],
            durationMs: 5,
            // `createdAt` is the column's own default, so it is not part of the
            // insert type; writing it is how a test ages a row, and both
            // adapters pass a top-level key straight through.
            ...(createdAt ? { createdAt } : {}),
          }) as Parameters<
            ReturnType<typeof systemDb.table<"httpFlowRuns">>["insert"]
          >[0];
        const oldRun = await systemDb
          .table("httpFlowRuns")
          .insert(run("1999-01-01T00:00:00.000Z"));
        const freshRun = await systemDb.table("httpFlowRuns").insert(run());

        const report = await systemDb.sweepRuntimeLedgers(
          "2030-01-01T00:00:00.000Z",
          1
        );
        expect(report).toEqual({
          backgroundJobs: 1,
          conversationTurns: 1,
          turnEffects: 1,
          apiIdempotencyKeys: 1,
          sourceGenerations: 0,
          httpFlowRuns: 1,
        });
        const runs = await systemDb.table("httpFlowRuns").list({ flowId: flow.id });
        expect(runs.map((run) => run.id)).toEqual([freshRun.id]);
        expect(runs.some((run) => run.id === oldRun.id)).toBe(false);
        const jobs = await db.listBackgroundJobsForSource(source.id);
        expect(jobs.some((job) => job.id === oldJob.id)).toBe(false);
        expect(jobs.some((job) => job.id === activeJob.id)).toBe(true);
        await expect(
          systemDb.claimConversationTurn({
            conversationId: conversation.id,
            requestId: oldTurnRequest,
            workerId: "retention-replay",
            now: "2030-01-01T00:00:01.000Z",
            staleBefore: "2029-01-01T00:00:00.000Z",
          })
        ).resolves.toMatchObject({ status: "claimed" });
        await expect(systemDb.claimTurnEffects({
          messageId: pendingEffectMessage.id,
          workerId: "retention-pending",
          now: "2030-01-01T00:00:01.000Z",
          staleBefore: "2029-01-01T00:00:00.000Z",
          limit: 1,
        })).resolves.toHaveLength(1);
        await expect(systemDb.claimApiIdempotency({
          scope,
          key: oldKey,
          requestHash: "old",
          now: "2030-01-01T00:00:01.000Z",
          staleBefore: "2029-01-01T00:00:00.000Z",
          expiresAt: "2031-01-01T00:00:00.000Z",
        })).resolves.toMatchObject({ status: "claimed" });
      });
    });

    describe("turn concurrency leases", () => {
      // Every test uses its own scope keys: leases are cross-org by design,
      // so a key shared between tests would count another test's slots.
      const scope = (name: string) => `contract:${name}:${crypto.randomUUID()}`;
      const window = () => {
        const now = new Date();
        return {
          now: now.toISOString(),
          expiresAt: new Date(now.getTime() + 60_000).toISOString(),
        };
      };

      it("admits up to the limit and refuses the next turn", async () => {
        const key = scope("limit");
        const first = await systemDb.acquireTurnConcurrency({
          scopes: [{ key, limit: 2 }],
          ...window(),
        });
        const second = await systemDb.acquireTurnConcurrency({
          scopes: [{ key, limit: 2 }],
          ...window(),
        });
        expect(first).toBeTruthy();
        expect(second).toBeTruthy();
        expect(first).not.toBe(second);
        await expect(
          systemDb.acquireTurnConcurrency({ scopes: [{ key, limit: 2 }], ...window() })
        ).resolves.toBeNull();

        await expect(systemDb.releaseTurnConcurrency(first!)).resolves.toBe(true);
        await expect(systemDb.releaseTurnConcurrency(first!)).resolves.toBe(false);
        const third = await systemDb.acquireTurnConcurrency({
          scopes: [{ key, limit: 2 }],
          ...window(),
        });
        expect(third).toBeTruthy();
        await systemDb.releaseTurnConcurrency(second!);
        await systemDb.releaseTurnConcurrency(third!);
      });

      it("takes every scope or none", async () => {
        const org = scope("org");
        const platform = scope("platform");
        const holder = await systemDb.acquireTurnConcurrency({
          scopes: [{ key: platform, limit: 1 }],
          ...window(),
        });
        expect(holder).toBeTruthy();

        // The platform scope is full, so the org slot must not be taken either.
        await expect(
          systemDb.acquireTurnConcurrency({
            scopes: [
              { key: org, limit: 1 },
              { key: platform, limit: 1 },
            ],
            ...window(),
          })
        ).resolves.toBeNull();
        const orgOnly = await systemDb.acquireTurnConcurrency({
          scopes: [{ key: org, limit: 1 }],
          ...window(),
        });
        expect(orgOnly).toBeTruthy();
        await systemDb.releaseTurnConcurrency(holder!);
        await systemDb.releaseTurnConcurrency(orgOnly!);
      });

      it("stops counting a lease once it expires, released or not", async () => {
        const key = scope("expiry");
        const start = Date.now();
        const stale = await systemDb.acquireTurnConcurrency({
          scopes: [{ key, limit: 1 }],
          now: new Date(start).toISOString(),
          expiresAt: new Date(start + 1_000).toISOString(),
        });
        expect(stale).toBeTruthy();
        const later = await systemDb.acquireTurnConcurrency({
          scopes: [{ key, limit: 1 }],
          now: new Date(start + 2_000).toISOString(),
          expiresAt: new Date(start + 60_000).toISOString(),
        });
        expect(later).toBeTruthy();
        await systemDb.releaseTurnConcurrency(later!);
      });

      it("admits exactly the limit when turns race for the last slots", async () => {
        const key = scope("race");
        const leases = await Promise.all(
          Array.from({ length: 6 }, () =>
            systemDb.acquireTurnConcurrency({ scopes: [{ key, limit: 3 }], ...window() })
          )
        );
        const admitted = leases.filter((lease): lease is string => lease !== null);
        expect(admitted).toHaveLength(3);
        await Promise.all(admitted.map((lease) => systemDb.releaseTurnConcurrency(lease)));
      });
    });

    describe("budget reservations", () => {
      it("settles usage and releases its reservation exactly once", async () => {
        const usedBefore = await db.getOrgTokensUsedToday(ctx.organizationId);
        await db.setOrgBudget(ctx.organizationId, {
          dailyTokenLimit: usedBefore + 100,
          dailyEuroLimit: null,
          enforcement: "block",
        });
        const now = new Date();
        const reservationId = await db.reserveOrgBudget({
          organizationId: ctx.organizationId,
          maxTokens: 10,
          maxEur: 0.25,
          observedCostEur: 0,
          now: now.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        });
        expect(reservationId).toBeTruthy();

        const usage = [{
          organizationId: ctx.organizationId,
          assistantId: null,
          stage: "generate" as const,
          provider: "openai" as const,
          modelId: "contract-model",
          credentialKind: "platform" as const,
          inputTokens: 4,
          outputTokens: 6,
        }];
        await expect(
          db.settleOrgBudgetReservation(reservationId!, usage)
        ).resolves.toBe(true);
        await expect(
          db.settleOrgBudgetReservation(reservationId!, usage)
        ).resolves.toBe(false);
        await expect(db.getOrgTokensUsedToday(ctx.organizationId)).resolves.toBe(
          usedBefore + 10
        );
        const finalReservation = await db.reserveOrgBudget({
          organizationId: ctx.organizationId,
          maxTokens: 90,
          maxEur: 0.25,
          observedCostEur: 0,
          now: now.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        });
        expect(finalReservation).toBeTruthy();
        await db.releaseOrgBudgetReservation(finalReservation!);
      });

      it("rejects a turn when the full worst-case reservation does not fit", async () => {
        const usedBefore = await db.getOrgTokensUsedToday(ctx.organizationId);
        await db.setOrgBudget(ctx.organizationId, {
          dailyTokenLimit: usedBefore + 9,
          dailyEuroLimit: null,
          enforcement: "block",
        });

        const now = new Date();
        await expect(
          db.reserveOrgBudget({
            organizationId: ctx.organizationId,
            maxTokens: 10,
            maxEur: 0.25,
            observedCostEur: 0,
            now: now.toISOString(),
            expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
          })
        ).resolves.toBeNull();
      });

      it("admits only one concurrent turn into the remaining hard budget", async () => {
        const usedBefore = await db.getOrgTokensUsedToday(ctx.organizationId);
        await db.setOrgBudget(ctx.organizationId, {
          dailyTokenLimit: usedBefore + 10,
          dailyEuroLimit: null,
          enforcement: "block",
        });
        const now = new Date();
        const input = {
          organizationId: ctx.organizationId,
          maxTokens: 10,
          maxEur: 0.25,
          observedCostEur: 0,
          now: now.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        };
        const reservations = await Promise.all([
          systemDb.reserveOrgBudget(input),
          systemDb.reserveOrgBudget(input),
        ]);
        const admitted = reservations.filter(
          (reservation): reservation is string => reservation !== null
        );
        expect(admitted).toHaveLength(1);
        await db.releaseOrgBudgetReservation(admitted[0]!);
        const retried = await db.reserveOrgBudget(input);
        expect(retried).toBeTruthy();
        await db.releaseOrgBudgetReservation(retried!);
      });

      it("does not re-admit euro spend from a stale pre-settlement observation", async () => {
        const observedBefore = await db.getOrgCostUsedToday(ctx.organizationId);
        await db.setOrgBudget(ctx.organizationId, {
          dailyTokenLimit: null,
          dailyEuroLimit: observedBefore + 1,
          enforcement: "block",
        });
        const now = new Date();
        const staleInput = {
          organizationId: ctx.organizationId,
          maxTokens: 1,
          maxEur: 0.6,
          observedCostEur: observedBefore,
          now: now.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        };
        const first = await db.reserveOrgBudget(staleInput);
        expect(first).toBeTruthy();
        await db.settleOrgBudgetReservation(first!, [{
          organizationId: ctx.organizationId,
          assistantId: null,
          stage: "generate",
          provider: "openai",
          modelId: "contract-model",
          credentialKind: "platform",
          inputTokens: 0,
          outputTokens: 0,
        }]);

        // This is the observation a waiter could have read before the first
        // settlement. The serialized budget state must still reject it.
        await expect(db.reserveOrgBudget(staleInput)).resolves.toBeNull();
      });

      it("does not let an old-day settlement release a new-day reservation", async () => {
        const now = new Date();
        const today = now.toISOString().slice(0, 10);
        // Not "yesterday": the demo data carries a full day of usage for each of
        // the last 35 days, and the limit below is sized from today's usage
        // alone, so the test passed only once today had caught up with yesterday.
        const yesterday = new Date(`${today}T00:00:00.000Z`);
        yesterday.setUTCDate(yesterday.getUTCDate() - 60);
        const usedBefore = await db.getOrgTokensUsedToday(ctx.organizationId);
        await db.setOrgBudget(ctx.organizationId, {
          dailyTokenLimit: usedBefore + 20,
          dailyEuroLimit: null,
          enforcement: "block",
        });
        const oldReservation = await db.reserveOrgBudget({
          organizationId: ctx.organizationId,
          maxTokens: 10,
          maxEur: 0,
          observedCostEur: 0,
          now: yesterday.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        });
        const newReservation = await db.reserveOrgBudget({
          organizationId: ctx.organizationId,
          maxTokens: 10,
          maxEur: 0,
          observedCostEur: 0,
          now: now.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        });
        expect(oldReservation).toBeTruthy();
        expect(newReservation).toBeTruthy();
        await db.settleOrgBudgetReservation(oldReservation!, [{
          organizationId: ctx.organizationId,
          assistantId: null,
          stage: "generate",
          provider: "openai",
          modelId: "contract-model",
          credentialKind: "platform",
          inputTokens: 5,
          outputTokens: 5,
        }]);
        await expect(db.reserveOrgBudget({
          organizationId: ctx.organizationId,
          maxTokens: 1,
          maxEur: 0,
          observedCostEur: 0,
          now: now.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        })).resolves.toBeNull();
        await db.releaseOrgBudgetReservation(newReservation!);
      });

      it("charges an old-day euro reservation to the settlement day", async () => {
        const now = new Date();
        const today = now.toISOString().slice(0, 10);
        const yesterday = new Date(`${today}T00:00:00.000Z`);
        yesterday.setUTCDate(yesterday.getUTCDate() - 1);
        const observedBefore = await db.getOrgCostUsedToday(ctx.organizationId);
        await db.setOrgBudget(ctx.organizationId, {
          dailyTokenLimit: null,
          dailyEuroLimit: observedBefore + 1,
          enforcement: "block",
        });
        const oldReservation = await db.reserveOrgBudget({
          organizationId: ctx.organizationId,
          maxTokens: 1,
          maxEur: 0.6,
          observedCostEur: observedBefore,
          now: yesterday.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        });
        const newReservation = await db.reserveOrgBudget({
          organizationId: ctx.organizationId,
          maxTokens: 1,
          maxEur: 0.4,
          observedCostEur: observedBefore,
          now: now.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        });
        expect(oldReservation).toBeTruthy();
        expect(newReservation).toBeTruthy();

        await db.settleOrgBudgetReservation(oldReservation!, [{
          organizationId: ctx.organizationId,
          assistantId: null,
          stage: "generate",
          provider: "openai",
          modelId: "contract-model",
          credentialKind: "platform",
          inputTokens: 0,
          outputTokens: 0,
        }]);

        await expect(db.reserveOrgBudget({
          organizationId: ctx.organizationId,
          maxTokens: 1,
          maxEur: 0.01,
          observedCostEur: observedBefore,
          now: now.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        })).resolves.toBeNull();
        await db.releaseOrgBudgetReservation(newReservation!);
      });

      it("keeps a settle-first old-day euro charge after midnight rollover", async () => {
        const now = new Date();
        const today = now.toISOString().slice(0, 10);
        const yesterday = new Date(`${today}T00:00:00.000Z`);
        yesterday.setUTCDate(yesterday.getUTCDate() - 1);
        await db.setOrgBudget(ctx.organizationId, {
          dailyTokenLimit: null,
          dailyEuroLimit: 0.5,
          enforcement: "block",
        });
        const oldReservation = await db.reserveOrgBudget({
          organizationId: ctx.organizationId,
          maxTokens: 1,
          maxEur: 0.5,
          observedCostEur: 0,
          now: yesterday.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        });
        expect(oldReservation).toBeTruthy();
        await db.settleOrgBudgetReservation(oldReservation!, []);

        await expect(db.reserveOrgBudget({
          organizationId: ctx.organizationId,
          maxTokens: 1,
          maxEur: 0.01,
          observedCostEur: 0,
          now: now.toISOString(),
          expiresAt: new Date(now.getTime() + 15 * 60_000).toISOString(),
        })).resolves.toBeNull();
      });
    });

    describe("export jobs", () => {
      it("accepts every export kind and file type (type ↔ constraint drift guard)", async () => {
        const kinds: Record<ExportJobKind, true> = {
          audit_log: true,
          insights_overview: true,
          insights_datapoints: true,
          insights_languages: true,
        };
        const formats: Record<ExportJobFormat, true> = { csv: true, json: true, xlsx: true };
        for (const kind of Object.keys(kinds) as ExportJobKind[]) {
          for (const format of Object.keys(formats) as ExportJobFormat[]) {
            const job = await db.createExportJob(ctx.organizationId, {
              kind,
              format,
              params: { name: `guard ${kind} ${format}` },
            });
            expect(job).toMatchObject({ kind, format, params: { name: `guard ${kind} ${format}` } });
            // Done at once, so no later claim in this suite picks it up.
            await db.updateExportJob(job.id, { status: "done", storagePath: null });
          }
        }
      });

      it("creates queued, claims due jobs once, and completes them", async () => {
        const created = await db.createExportJob(ctx.organizationId, {
          kind: "insights_overview",
          format: "csv",
          params: { from: "2026-06-01", to: "2026-07-01" },
        });
        expect(created).toMatchObject({
          organizationId: ctx.organizationId,
          kind: "insights_overview",
          status: "queued",
          attempts: 0,
          storagePath: null,
        });

        const claimed = await db.claimDueExportJobs({
          workerId: "worker-1",
          now: "2026-07-11T10:00:00.000Z",
          staleBefore: "2026-07-11T09:45:00.000Z",
          limit: 5,
        });
        const mine = claimed.find((job) => job.id === created.id);
        expect(mine).toMatchObject({
          status: "running",
          attempts: 1,
          lockedBy: "worker-1",
        });

        // A second immediate claim must not re-lease the running job.
        const second = await db.claimDueExportJobs({
          workerId: "worker-2",
          now: "2026-07-11T10:01:00.000Z",
          staleBefore: "2026-07-11T09:45:00.000Z",
          limit: 5,
        });
        expect(second.some((job) => job.id === created.id)).toBe(false);

        await db.updateExportJob(created.id, {
          status: "done",
          storagePath: `org/${ctx.organizationId}/exports/${created.id}.csv`,
          lockedAt: null,
          lockedBy: null,
        });
        const listed = await db.listExportJobs(ctx.organizationId);
        const done = listed.find((job) => job.id === created.id);
        expect(done).toMatchObject({ status: "done" });
        expect(done?.storagePath).toContain(created.id);
      });

      it("re-queues a failed job for another run, clearing lock and attempts", async () => {
        const created = await db.createExportJob(ctx.organizationId, {
          kind: "insights_overview",
          format: "csv",
          params: {},
        });
        await db.updateExportJob(created.id, {
          status: "error",
          error: "boom",
        });

        await db.requeueExportJob(created.id);
        const reloaded = await db.getExportJob(created.id);
        expect(reloaded).toMatchObject({
          status: "queued",
          attempts: 0,
          error: "",
          storagePath: null,
          lockedAt: null,
          lockedBy: null,
        });
      });
    });

    describe("standing goals", () => {
      it("creates with defaults, patches partially, and enforces the cap", async () => {
        expect("listAssistantGoals" in db).toBe(false);
        expect("updateAssistantGoal" in db).toBe(false);
        expect("deleteAssistantGoal" in db).toBe(false);
        const assistant = await newAssistant();
        const goal = await db.createAssistantGoal(assistant.id, {
          question: "What does shipping cost?",
          expectations: { mustContain: ["free"], mustCiteSources: true },
        });
        expect(goal).toMatchObject({
          assistantId: assistant.id,
          organizationId: ctx.organizationId,
          status: "active",
          lastResult: null,
          expectations: { mustContain: ["free"], mustCiteSources: true },
        });

        const quarantined = await db.table("assistantGoals").update(goal.id, {
          status: "quarantined",
        });
        // Partial patch: question and expectations survive.
        expect(quarantined.question).toBe("What does shipping cost?");
        expect(quarantined.expectations.mustCiteSources).toBe(true);
        expect(quarantined.status).toBe("quarantined");

        for (let i = 1; i < ASSISTANT_GOAL_CAP; i++) {
          await db.createAssistantGoal(assistant.id, {
            question: `filler ${i}`,
            expectations: {},
          });
        }
        await expect(
          db.createAssistantGoal(assistant.id, {
            question: "one too many",
            expectations: {},
          })
        ).rejects.toThrow(String(ASSISTANT_GOAL_CAP));

        await db.table("assistantGoals").delete(goal.id);
        const remaining = await db
          .table("assistantGoals")
          .list({ assistantId: assistant.id });
        expect(remaining.some((g) => g.id === goal.id)).toBe(false);
      });
    });

    describe("AI usage ledger", () => {
      it("records usage rows and sums today's org tokens", async () => {
        const assistant = await newAssistant();
        const before = await db.getOrgTokensUsedToday(ctx.organizationId);

        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: assistant.id,
            conversationId: "conv-usage-1",
            messageId: "msg-usage-1",
            stage: "classify",
            provider: "anthropic",
            modelId: "claude-sonnet-5",
            inputTokens: 100,
            outputTokens: 10,
          },
          {
            organizationId: ctx.organizationId,
            assistantId: assistant.id,
            conversationId: "conv-usage-1",
            messageId: "msg-usage-1",
            stage: "generate",
            provider: "anthropic",
            modelId: "claude-opus-4-8",
            inputTokens: 900,
            outputTokens: 200,
          },
        ]);

        const after = await db.getOrgTokensUsedToday(ctx.organizationId);
        expect(after - before).toBe(100 + 10 + 900 + 200);
      });

      it("accepts every AiUsageStage value (type ↔ constraint drift guard)", async () => {
        // Each stage in the type must be insertable, a stage added to the
        // union but not to the ai_usage check constraint is silently dropped
        // in production (meterUsage isolates the failure), which is exactly
        // how improvement_proposal rows went missing before 20260720100000.
        // Record<AiUsageStage, true> forces a compile error the moment the
        // union grows, so a new stage cannot ship without landing here (and
        // therefore without a migration that lets this insert pass).
        const allStages: Record<AiUsageStage, true> = {
          classify: true,
          generate: true,
          embed: true,
          enrich: true,
          verify: true,
          goal_eval: true,
          evaluation: true,
          compost: true,
          improvement_proposal: true,
          graph_search: true,
          graph_cognify: true,
          rerank: true,
          memory_extract: true,
          agent_memory: true,
          decide: true,
          escalation_summary: true,
          operator_draft: true,
          conversation_summary: true,
          task_suggestion: true,
          meeting_notes: true,
        };
        const stages = Object.keys(allStages) as AiUsageStage[];
        await db.recordAiUsage(
          stages.map((stage) => ({
            organizationId: ctx.organizationId,
            assistantId: null,
            stage,
            provider: "google" as const,
            modelId: "stage-drift-guard",
            inputTokens: 1,
            outputTokens: 0,
          }))
        );
      });

      it("accepts every UsageSurface value (type ↔ constraint drift guard)", async () => {
        // The stage guard above, for the attribution surface (#848). A surface
        // added to the union but not to the ai_usage check constraint is
        // dropped in production, where meterUsage isolates the failure.
        const allSurfaces: Record<UsageSurface, true> = {
          widget: true,
          preview: true,
          teammate: true,
          channel: true,
          routine: true,
          http_flow: true,
          api: true,
          ingestion: true,
          scheduled: true,
        };
        const surfaces = Object.keys(allSurfaces) as UsageSurface[];
        // The exported list is what the app iterates; the record above is what
        // the compiler checks. They have to name the same nine.
        expect(new Set(surfaces)).toEqual(new Set(USAGE_SURFACES));
        await db.recordAiUsage(
          surfaces.map((surface) => ({
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate" as const,
            provider: "google" as const,
            modelId: "surface-drift-guard",
            inputTokens: 1,
            outputTokens: 0,
            surface,
          }))
        );
      });

      it("writes and reads back a decision row under the typesafe provider", async () => {
        // A decision (#950) is metered like a model call: stage `decide`, the
        // provider that answered (`typesafe` for Jev, a text provider for the
        // adapter fallback), the requested model id, and the turn's spenders.
        // `typesafe` is a UsageProvider and not a Provider, and the ledger's
        // provider column is free text, so nothing in the schema may refuse it.
        const now = Date.now();
        const from = new Date(now - 60 * 60 * 1000).toISOString();
        const to = new Date(now + 60 * 60 * 1000).toISOString();
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "decide",
            provider: "typesafe",
            modelId: "typesafe-ai/jev",
            credentialKind: "platform",
            inputTokens: 552,
            outputTokens: 82,
            spenders: { memberId: ctx.userId, flowId: "flow-decide-guard" },
            surface: "widget",
          },
        ]);
        const rows = await db.getOrgUsageSpenders(ctx.organizationId, from, to);
        const decision = rows.find((r) => r.spenders.flowId === "flow-decide-guard");
        expect(decision).toMatchObject({
          provider: "typesafe",
          modelId: "typesafe-ai/jev",
          credentialKind: "platform",
          surface: "widget",
          calls: 1,
          inputTokens: 552,
          outputTokens: 82,
        });
      });

      it("accepts prompt-cache counts without adding them to the input total", async () => {
        // Cache reads and writes are already inside inputTokens; the columns
        // measure the cache and must never inflate what the spend reads see.
        const now = Date.now();
        const from = new Date(now - 60 * 60 * 1000).toISOString();
        const to = new Date(now + 60 * 60 * 1000).toISOString();
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "anthropic",
            modelId: "claude-sonnet-5",
            credentialKind: "platform",
            inputTokens: 5000,
            outputTokens: 300,
            cacheReadTokens: 4000,
            cacheWriteTokens: 200,
            spenders: { flowId: "flow-cache-measure" },
            surface: "widget",
          },
        ]);
        const rows = await db.getOrgUsageSpenders(ctx.organizationId, from, to);
        expect(rows.find((r) => r.spenders.flowId === "flow-cache-measure")).toMatchObject({
          calls: 1,
          inputTokens: 5000,
          outputTokens: 300,
        });
      });

      it("round-trips a row's spenders and surface, grouped at the tuple grain", async () => {
        // The ledger stamps created_at itself, so the window has to be one
        // that contains now rather than a fixed date.
        const now = Date.now();
        const from = new Date(now - 60 * 60 * 1000).toISOString();
        const to = new Date(now + 60 * 60 * 1000).toISOString();
        const row = {
          organizationId: ctx.organizationId,
          assistantId: null,
          stage: "generate" as const,
          provider: "google" as const,
          modelId: "spender-guard",
          credentialKind: "platform" as const,
          inputTokens: 100,
          outputTokens: 10,
          // The member id is a real auth key on Supabase and an opaque string
          // on the mock, so it comes from the context like every other id here.
          spenders: { teammateId: "t-spender", memberId: ctx.userId },
          surface: "teammate" as const,
        };
        await db.recordAiUsage([row, row]);

        const rows = await db.getOrgUsageSpenders(ctx.organizationId, from, to);
        const mine = rows.filter((r) => r.spenders.teammateId === "t-spender");
        // Two identical rows collapse into one group: that is the grain.
        expect(mine).toHaveLength(1);
        expect(mine[0]).toMatchObject({
          spenders: { teammateId: "t-spender", memberId: ctx.userId },
          surface: "teammate",
          credentialKind: "platform",
          calls: 2,
          inputTokens: 200,
          outputTokens: 20,
        });
        // Absent identities are null on both adapters, never undefined: a suite
        // that lets the two disagree about that proves nothing about either.
        expect(mine[0].spenders.routineId).toBeNull();
      });

      it("accepts every UsageOperation value (type ↔ constraint drift guard)", async () => {
        // The stage and surface guards, for the non-model operations (#854).
        const allOperations: Record<UsageOperation, true> = {
          api_request: true,
          send_email: true,
          http_flow_run: true,
          webhook_call: true,
        };
        const operations = Object.keys(allOperations) as UsageOperation[];
        expect(new Set(operations)).toEqual(new Set(USAGE_OPERATIONS));
        await db.recordUsageEvents(
          operations.map((operation) => ({
            organizationId: ctx.organizationId,
            operation,
            unit: "invocation" as const,
            status: "succeeded" as const,
            quantity: 1,
          }))
        );
      });

      it("counts non-model operations without pricing them (#854)", async () => {
        const now = Date.now();
        const from = new Date(now - 60 * 60 * 1000).toISOString();
        const to = new Date(now + 60 * 60 * 1000).toISOString();
        // Summed, not found: the grouping key includes the unit, so the same
        // operation and status can legitimately be two rows, and picking the
        // first would compare one of them against the total.
        const apiCalls = (
          rows: { operation: string; status: string; calls: number }[],
          status: string
        ) =>
          rows
            .filter((r) => r.operation === "api_request" && r.status === status)
            .reduce((sum, r) => sum + r.calls, 0);
        const before = await db.getOrgUsageEvents(ctx.organizationId, from, to);
        const baseline = apiCalls(before, "succeeded");
        await db.recordUsageEvents([
          {
            organizationId: ctx.organizationId,
            operation: "api_request",
            unit: "request",
            status: "succeeded",
            quantity: 1,
            spenders: { flowId: "f-outbound" },
            surface: "widget",
          },
          {
            organizationId: ctx.organizationId,
            operation: "api_request",
            unit: "request",
            status: "succeeded",
            quantity: 1,
          },
          {
            organizationId: ctx.organizationId,
            operation: "api_request",
            unit: "request",
            // Ours saying no is its own outcome: a Flow firing a thousand
            // refusals is a different problem from one firing a thousand calls.
            status: "refused",
            quantity: 1,
          },
        ]);

        const rows = await db.getOrgUsageEvents(ctx.organizationId, from, to);
        // Deltas, not totals: the drift guard above records into the same
        // organization and the same window, and a suite whose cases depend on
        // each other's counts is a suite that breaks when one is reordered.
        expect(apiCalls(rows, "succeeded") - baseline).toBe(2);
        expect(apiCalls(rows, "refused")).toBe(1);

        // Another organization, and a closed window, see none of it.
        expect(
          await db.getOrgUsageEvents(ctx.missingOrganizationId, from, to)
        ).toEqual([]);
        expect(
          await db.getOrgUsageEvents(
            ctx.organizationId,
            new Date(now - 48 * 60 * 60 * 1000).toISOString(),
            new Date(now - 24 * 60 * 60 * 1000).toISOString()
          )
        ).toEqual([]);
        // The refusal is the case worth pinning: it exists only in this test,
        // so it is the one row whose absence proves the window is half-open.
        expect(
          (
            await db.getOrgUsageEvents(
              ctx.organizationId,
              new Date(now - 48 * 60 * 60 * 1000).toISOString(),
              new Date(now - 24 * 60 * 60 * 1000).toISOString()
            )
          ).some((r) => r.status === "refused")
        ).toBe(false);
      });

      it("counts a rolled-up day once, not twice (#850)", async () => {
        // The read takes whole closed days from the rollup and the partial ends
        // live from the ledger. Running the rollup over a window that also has
        // a live head is exactly where a wrong boundary double-counts, so the
        // assertion is that the total does not move.
        const now = Date.now();
        const from = new Date(now - 60 * 60 * 1000).toISOString();
        const to = new Date(now + 60 * 60 * 1000).toISOString();
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "google",
            modelId: "rollup-boundary",
            inputTokens: 40,
            outputTokens: 4,
            spenders: { teammateId: "t-rollup" },
            surface: "teammate",
          },
        ]);
        const before = await db.getOrgUsageSpenders(ctx.organizationId, from, to);
        const mineBefore = before.filter((r) => r.modelId === "rollup-boundary");
        expect(mineBefore).toHaveLength(1);
        expect(mineBefore[0].calls).toBe(1);

        await (ctx.systemDb ?? db).rollupUsageDaily(2);
        // Idempotent, like the rollup it extends: running it twice changes
        // nothing either.
        await (ctx.systemDb ?? db).rollupUsageDaily(2);

        const after = await db.getOrgUsageSpenders(ctx.organizationId, from, to);
        const mineAfter = after.filter((r) => r.modelId === "rollup-boundary");
        expect(mineAfter).toHaveLength(1);
        expect(mineAfter[0].calls).toBe(1);
        expect(mineAfter[0].inputTokens).toBe(40);
        expect(mineAfter[0].spenders.teammateId).toBe("t-rollup");
      });

      it("catches up without moving a total, run after run", async () => {
        const now = Date.now();
        const from = new Date(now - 60 * 60 * 1000).toISOString();
        const to = new Date(now + 60 * 60 * 1000).toISOString();
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "google",
            modelId: "rollup-catch-up",
            inputTokens: 7,
            outputTokens: 1,
          },
        ]);
        const system = ctx.systemDb ?? db;
        // The first run has no closed day on record and reaches back the cap;
        // the second covers only the two-day window. Neither may double count.
        expect(await system.rollupUsageCatchUp(35)).toBeGreaterThanOrEqual(0);
        await system.rollupUsageCatchUp(35);
        const rows = (await db.getOrgUsageSpenders(ctx.organizationId, from, to)).filter(
          (r) => r.modelId === "rollup-catch-up"
        );
        expect(rows).toHaveLength(1);
        expect(rows[0].calls).toBe(1);
      });

      it("scopes the spender read to the organization and the half-open window", async () => {
        const now = Date.now();
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "google",
            modelId: "spender-scope",
            inputTokens: 5,
            outputTokens: 5,
            spenders: { memberId: ctx.userId },
          },
        ]);
        // Matched on the model id rather than the member: the context's user
        // may well have spent elsewhere in the suite, and this case is about
        // which window and which organization a known row appears in.
        const hasScopeRow = (rows: { modelId: string }[]) =>
          rows.some((r) => r.modelId === "spender-scope");

        expect(
          hasScopeRow(
            await db.getOrgUsageSpenders(
              ctx.organizationId,
              new Date(now - 60 * 60 * 1000).toISOString(),
              new Date(now + 60 * 60 * 1000).toISOString()
            )
          )
        ).toBe(true);

        // A window that closed before the row was written must not see it.
        expect(
          hasScopeRow(
            await db.getOrgUsageSpenders(
              ctx.organizationId,
              new Date(now - 48 * 60 * 60 * 1000).toISOString(),
              new Date(now - 24 * 60 * 60 * 1000).toISOString()
            )
          )
        ).toBe(false);

        // Another organization never sees this organization's rows.
        expect(
          hasScopeRow(
            await db.getOrgUsageSpenders(
              ctx.missingOrganizationId,
              new Date(now - 60 * 60 * 1000).toISOString(),
              new Date(now + 60 * 60 * 1000).toISOString()
            )
          )
        ).toBe(false);
      });

      it("upserts and reads the org budget", async () => {
        expect(await db.getOrgBudget(ctx.missingOrganizationId)).toBeNull();

        const created = await db.setOrgBudget(ctx.organizationId, {
          dailyTokenLimit: 5000,
          dailyEuroLimit: 12.5,
          enforcement: "notify",
        });
        expect(created).toMatchObject({
          organizationId: ctx.organizationId,
          dailyTokenLimit: 5000,
          dailyEuroLimit: 12.5,
          enforcement: "notify",
        });

        const updated = await db.setOrgBudget(ctx.organizationId, {
          dailyTokenLimit: null,
          dailyEuroLimit: null,
          enforcement: "block",
        });
        expect(updated).toMatchObject({
          dailyTokenLimit: null,
          dailyEuroLimit: null,
          enforcement: "block",
        });
        expect(await db.getOrgBudget(ctx.organizationId)).toMatchObject({
          dailyTokenLimit: null,
          dailyEuroLimit: null,
          enforcement: "block",
        });
      });

      it("estimates today's euro cost from usage tokens", async () => {
        const before = await db.getOrgCostUsedToday(ctx.organizationId);
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "anthropic",
            modelId: "claude-sonnet-5",
            inputTokens: 1_000_000,
            outputTokens: 0,
          },
        ]);
        const after = await db.getOrgCostUsedToday(ctx.organizationId);
        expect(after - before).toBeCloseTo(2.8, 5);
      });

      it("prices an embedding batch from its own rate, not the chat fallback", async () => {
        const before = await db.getOrgCostUsedToday(ctx.organizationId);
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "embed",
            provider: "openai",
            modelId: "text-embedding-3-small",
            inputTokens: 40_000_000,
            outputTokens: 0,
          },
        ]);
        const after = await db.getOrgCostUsedToday(ctx.organizationId);
        // 40M embedding tokens at €0.019/1M is €0.76. Until embedding models
        // were priced, the same batch fell through to the €3/1M chat fallback
        // and was reported as €120, enough to trip a euro budget on
        // indexing that cost cents.
        expect(after - before).toBeCloseTo(0.76, 5);
      });

      it("ignores other organizations and empty batches", async () => {
        const before = await db.getOrgTokensUsedToday(ctx.organizationId);
        await db.recordAiUsage([]);
        await db.recordAiUsage([
          {
            organizationId: ctx.foreignOrganizationId,
            assistantId: null,
            stage: "generate",
            provider: "openai",
            modelId: "gpt-5.4-mini",
            inputTokens: 50,
            outputTokens: 5,
          },
        ]);
        expect(await db.getOrgTokensUsedToday(ctx.organizationId)).toBe(before);
      });
    });

    describe("usage rollup & reporting (usage_daily)", () => {
      // The shared context accumulates ledger rows across the suite, so every
      // assertion here is a before/after delta keyed by (day, kind,
      // credentialKind), never an absolute read.
      type UsageKey = string;
      const keyOf = (r: {
        day: string;
        kind: string;
        credentialKind: string;
      }): UsageKey => `${r.day}|${r.kind}|${r.credentialKind}`;
      // The rollup's grain includes the provider and model that ran, so more
      // than one row can share a (day, kind, credential) key, fold them.
      const indexRows = async (): Promise<
        Map<UsageKey, { calls: number; inputTokens: number; outputTokens: number }>
      > => {
        const rows = await db.getOrgUsageDaily(ctx.organizationId, 30);
        const index = new Map<
          UsageKey,
          { calls: number; inputTokens: number; outputTokens: number }
        >();
        for (const r of rows) {
          const at = index.get(keyOf(r)) ?? {
            calls: 0,
            inputTokens: 0,
            outputTokens: 0,
          };
          at.calls += r.calls;
          at.inputTokens += r.inputTokens;
          at.outputTokens += r.outputTokens;
          index.set(keyOf(r), at);
        }
        return index;
      };
      const today = () => new Date().toISOString().slice(0, 10);

      it("reports today's usage live, split by kind and credential kind", async () => {
        const before = await indexRows();
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "classify",
            provider: "anthropic",
            modelId: "claude-sonnet-5",
            credentialKind: "platform",
            inputTokens: 100,
            outputTokens: 10,
          },
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "anthropic",
            modelId: "claude-opus-4-8",
            credentialKind: "platform",
            inputTokens: 900,
            outputTokens: 200,
          },
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "embed",
            provider: "openai",
            modelId: "text-embedding-3-small",
            credentialKind: "api_key",
            inputTokens: 42,
            outputTokens: 0,
          },
        ]);
        const after = await indexRows();

        const chatKey = `${today()}|chat|platform`;
        const embedKey = `${today()}|embedding|api_key`;
        const beforeChat = before.get(chatKey) ?? {
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
        };
        const beforeEmbed = before.get(embedKey) ?? {
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
        };
        expect(after.get(chatKey)).toEqual({
          calls: beforeChat.calls + 2,
          inputTokens: beforeChat.inputTokens + 1000,
          outputTokens: beforeChat.outputTokens + 210,
        });
        expect(after.get(embedKey)).toEqual({
          calls: beforeEmbed.calls + 1,
          inputTokens: beforeEmbed.inputTokens + 42,
          outputTokens: beforeEmbed.outputTokens + 0,
        });
      });

      it("buckets rows without a credential kind as 'unknown'", async () => {
        const before = await indexRows();
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "enrich",
            provider: "google",
            modelId: "gemini-3.5-flash-lite",
            inputTokens: 7,
            outputTokens: 3,
          },
        ]);
        const after = await indexRows();
        const key = `${today()}|chat|unknown`;
        const prior = before.get(key) ?? {
          calls: 0,
          inputTokens: 0,
          outputTokens: 0,
        };
        expect(after.get(key)).toEqual({
          calls: prior.calls + 1,
          inputTokens: prior.inputTokens + 7,
          outputTokens: prior.outputTokens + 3,
        });
      });

      it("rollup is idempotent and never double-counts today", async () => {
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "anthropic",
            modelId: "claude-sonnet-5",
            credentialKind: "api_key",
            inputTokens: 11,
            outputTokens: 5,
          },
        ]);
        const beforeRollup = await indexRows();
        expect(await db.rollupUsageDaily(2)).toBeGreaterThanOrEqual(1);
        expect(await db.rollupUsageDaily(2)).toBeGreaterThanOrEqual(1);
        // Today is served live from the raw ledger, so a rollup that already
        // covered part of today must not surface a second time.
        expect(await indexRows()).toEqual(beforeRollup);
      });

      it("scopes the report to the requested organization", async () => {
        const before = await indexRows();
        await db.recordAiUsage([
          {
            organizationId: ctx.foreignOrganizationId,
            assistantId: null,
            stage: "generate",
            provider: "openai",
            modelId: "gpt-5.4-mini",
            credentialKind: "platform",
            inputTokens: 999,
            outputTokens: 999,
          },
        ]);
        expect(await indexRows()).toEqual(before);
      });

      it("keeps the provider and model that ran, so a day can be priced", async () => {
        // Two models, same day/kind/credential: without the finer grain the two
        // collapse and the cost of the day becomes unknowable.
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "google",
            modelId: "gemini-3.5-flash",
            credentialKind: "platform",
            inputTokens: 5_000,
            outputTokens: 100,
          },
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "anthropic",
            modelId: "claude-opus-4-8",
            credentialKind: "platform",
            inputTokens: 5_000,
            outputTokens: 100,
          },
        ]);
        const rows = await db.getOrgUsageDaily(ctx.organizationId, 1);
        const flash = rows.find((r) => r.modelId === "gemini-3.5-flash");
        const opus = rows.find((r) => r.modelId === "claude-opus-4-8");
        expect(flash).toMatchObject({ provider: "google", units: 0 });
        expect(opus).toMatchObject({ provider: "anthropic", units: 0 });
      });

      it("accepts a Teammate turn as its own surface (#768)", async () => {
        // The column carries a check constraint, so a surface the migration
        // did not widen is rejected by the database, not by a type.
        await expect(
          db.recordRuntimeEvent({
            organizationId: ctx.organizationId,
            assistantId: null,
            kind: "chat_turn",
            status: "succeeded",
            surface: "teammate",
          })
        ).resolves.toBeUndefined();
      });

      it("keeps an append-only ledger of sensitive-object access (#801, CYB-05)", async () => {
        // Issuing a signed URL is not evidence a download happened, so what is
        // recorded is the transfer: who, from where, and how many bytes moved.
        await db.recordObjectAccess({
          organizationId: ctx.organizationId,
          actorKind: "member",
          actorId: "user-1",
          objectKind: "knowledge_original",
          objectPath: `${ctx.organizationId}/handbook.pdf`,
          result: "served",
          bytes: 4096,
          ip: "203.0.113.7",
          userAgent: "Mozilla/5.0",
          requestId: "req-1",
        });
        await db.recordObjectAccess({
          organizationId: ctx.organizationId,
          actorKind: "visitor",
          actorId: "visitor-9",
          objectKind: "knowledge_original",
          objectPath: `${ctx.organizationId}/private.pdf`,
          result: "refused",
        });

        const all = await db.listObjectAccessEvents(ctx.organizationId);
        expect(all.length).toBeGreaterThanOrEqual(2);
        // Both attempts are on the ledger, the refusal included: a refused
        // read is the event a detection counts. Not asserted by position,
        // because `now()` is transaction time and two inserts a microsecond
        // apart can share it.
        expect(all.find((event) => event.result === "refused")).toMatchObject({
          actorKind: "visitor",
          bytes: null,
        });
        expect(all.find((event) => event.result === "served")).toMatchObject({
          actorKind: "member",
          actorId: "user-1",
          bytes: 4096,
          ip: "203.0.113.7",
          requestId: "req-1",
        });

        const scoped = await db.listObjectAccessEvents(ctx.organizationId, {
          objectPath: `${ctx.organizationId}/private.pdf`,
        });
        expect(scoped).toHaveLength(1);
        expect(scoped[0]!.result).toBe("refused");

        // A cancelled transfer is its own outcome, with the bytes that moved
        // (#801 review, CYB-05): the column's check constraint has to accept
        // it, which is what makes this a contract case and not a type test.
        await db.recordObjectAccess({
          organizationId: ctx.organizationId,
          actorKind: "member",
          actorId: "user-1",
          objectKind: "knowledge_original",
          objectPath: `${ctx.organizationId}/handbook.pdf`,
          result: "aborted",
          bytes: 1024,
        });
        const aborted = (await db.listObjectAccessEvents(ctx.organizationId)).find(
          (event) => event.result === "aborted"
        );
        expect(aborted).toMatchObject({ bytes: 1024 });

        // Paged reads: every row exactly once across pages, newest first.
        const firstPage = await db.listObjectAccessEvents(ctx.organizationId, {
          limit: 2,
        });
        const secondPage = await db.listObjectAccessEvents(ctx.organizationId, {
          limit: 2,
          offset: 2,
        });
        expect(firstPage).toHaveLength(2);
        const everything = await db.listObjectAccessEvents(ctx.organizationId);
        expect([...firstPage, ...secondPage].map((e) => e.id)).toEqual(
          everything.slice(0, 4).map((e) => e.id)
        );
      });

      it("answers one member's current role, and null for a stranger", async () => {
        // The /api/v1 auth seam runs this per request (#801, CYB-04), so it
        // must be a point read in both implementations, not a roster scan.
        expect(await db.getMemberRole(ctx.organizationId, ctx.userId)).toBe("owner");
        // A valid-but-unknown id, not a slug: the column is a uuid.
        expect(
          await db.getMemberRole(ctx.organizationId, "00000000-0000-4000-8000-000000000000")
        ).toBeNull();
      });

      it("purges ledger rows past the retention cutoff, all organizations at once (#801, CYB-19)", async () => {
        await db.recordObjectAccess({
          organizationId: ctx.organizationId,
          actorKind: "member",
          actorId: "user-old",
          objectKind: "knowledge_original",
          objectPath: `${ctx.organizationId}/old.pdf`,
          result: "served",
        });
        const before = await db.listObjectAccessEvents(ctx.organizationId);
        expect(before.length).toBeGreaterThan(0);

        // A future cutoff purges everything written so far; a past cutoff is
        // a no-op. Both directions, so the comparison cannot be backwards.
        expect(
          await db.purgeExpiredObjectAccessEvents("2000-01-01T00:00:00.000Z")
        ).toBe(0);
        const purged = await db.purgeExpiredObjectAccessEvents(
          new Date(Date.now() + 60_000).toISOString()
        );
        expect(purged).toBeGreaterThanOrEqual(before.length);
        expect(await db.listObjectAccessEvents(ctx.organizationId)).toEqual([]);
      });

      it("reports a completed crawl as pages, attributed to the crawler", async () => {
        const apifyPages = async () =>
          (await db.getOrgUsageDaily(ctx.organizationId, 1))
            .filter((r) => r.kind === "crawl" && r.provider === "apify")
            .reduce((sum, r) => sum + r.units, 0);
        const before = await apifyPages();
        await db.recordRuntimeEvent({
          organizationId: ctx.organizationId,
          assistantId: null,
          kind: "crawl",
          status: "succeeded",
          crawlerProvider: "apify",
          pageCount: 12,
        });
        expect(await apifyPages()).toBe(before + 12);
        const apify = (await db.getOrgUsageDaily(ctx.organizationId, 1)).find(
          (r) => r.kind === "crawl" && r.provider === "apify"
        );
        expect(apify).toMatchObject({
          credentialKind: "platform",
          inputTokens: 0,
          outputTokens: 0,
          modelId: "",
        });
      });

      it("stores a runtime event's timings exactly as given (#1112)", async () => {
        const turn = {
          firstTokenMs: 812,
          queueMs: 0,
          modelMs: 2400,
          modelMsByStage: { classify: 300, generate: 2100 },
          modelCallTimings: [{ stage: "classify", ms: 300 }, { stage: "generate", ms: 2100 }],
          embedMs: 90,
          rerankMs: 120,
          decideMs: 0,
          dbMs: 210,
          retrievalMs: 64,
          toolMs: 700,
          tools: { searchKnowledge: { calls: 2, ms: 700 } },
          toolCallTimings: [{ tool: "searchKnowledge", ms: 400 }, { tool: "searchKnowledge", ms: 300 }],
          waitMs: 2950,
          modelCalls: 3,
          cpuMs: 41,
          overlap: 2,
          jobsInFlight: 1,
          trigger: "live",
        } satisfies TurnTimings;
        const ingest = {
          parseMs: 12,
          chunkMs: 3,
          embedMs: 450,
          dbMs: 80,
          waitMs: 545,
          concepts: 4,
          cpuMs: 30,
          overlap: 1,
          jobsInFlight: 1,
        };
        const before = await ctx.listRuntimeEventTimings(ctx.organizationId);
        await db.recordRuntimeEvent({
          organizationId: ctx.organizationId,
          assistantId: null,
          kind: "chat_turn",
          status: "succeeded",
          timings: turn,
        });
        await db.recordRuntimeEvent({
          organizationId: ctx.organizationId,
          assistantId: null,
          kind: "ingest_job",
          status: "succeeded",
          timings: ingest,
        });
        await db.recordRuntimeEvent({
          organizationId: ctx.organizationId,
          assistantId: null,
          kind: "crawl",
          status: "succeeded",
        });
        expect(
          (await ctx.listRuntimeEventTimings(ctx.organizationId)).slice(before.length)
        ).toEqual([turn, ingest]);
      });

      it("reports nothing for a crawl that failed or returned no pages", async () => {
        const pagesOf = async () =>
          (await db.getOrgUsageDaily(ctx.organizationId, 1))
            .filter((r) => r.kind === "crawl")
            .reduce((sum, r) => sum + r.units, 0);
        const before = await pagesOf();
        await db.recordRuntimeEvent({
          organizationId: ctx.organizationId,
          assistantId: null,
          kind: "crawl",
          status: "failed",
          crawlerProvider: "apify",
          pageCount: 9,
        });
        await db.recordRuntimeEvent({
          organizationId: ctx.organizationId,
          assistantId: null,
          kind: "crawl",
          status: "succeeded",
          crawlerProvider: "local",
          pageCount: 0,
        });
        expect(await pagesOf()).toBe(before);
      });
    });

    describe("dashboard facts", () => {
      // Rows are stamped at now() by both adapters, so the window brackets it.
      const window = (): [string, string] => [
        new Date(Date.now() - 3_600_000).toISOString(),
        new Date(Date.now() + 3_600_000).toISOString(),
      ];
      const today = () => new Date().toISOString().slice(0, 10);

      it("groups model calls by day, surface, stage, model and Assistant", async () => {
        const row = {
          organizationId: ctx.organizationId,
          assistantId: null,
          stage: "generate" as const,
          provider: "google" as const,
          modelId: "dashboard-usage-guard",
          credentialKind: "platform" as const,
          inputTokens: 300,
          outputTokens: 40,
          surface: "routine" as const,
        };
        await db.recordAiUsage([row, row]);
        const [from, to] = window();
        const facts = await db.getOrgDashboardFacts(ctx.organizationId, from, to);
        const mine = facts.usage.filter((r) => r.modelId === "dashboard-usage-guard");
        expect(mine).toEqual([
          {
            day: today(),
            surface: "routine",
            stage: "generate",
            provider: "google",
            modelId: "dashboard-usage-guard",
            assistantId: null,
            calls: 2,
            inputTokens: 600,
            outputTokens: 80,
          },
        ]);
      });

      it("buckets turn latency exactly as latencyBucketOf does, on the bucket edges", async () => {
        // The SQL passes its own threshold array to width_bucket; recording on
        // the edges is what proves it is the same array as the TypeScript one.
        const flowName = `dashboard-flow-${shortId()}`;
        const durations = [0, 249, 250, 59_999, 60_000];
        for (const durationMs of durations) {
          await db.recordRuntimeEvent({
            organizationId: ctx.organizationId,
            assistantId: null,
            kind: "chat_turn",
            status: "succeeded",
            surface: "widget",
            flowName,
            durationMs,
            toolCalls: 1,
          });
        }
        await db.recordRuntimeEvent({
          organizationId: ctx.organizationId,
          assistantId: null,
          kind: "chat_turn",
          status: "failed",
          surface: "teammate",
          flowName,
          durationMs: 900,
          errorClass: "provider_timeout",
        });
        // A turn still open carries no outcome and must not be counted.
        await db.recordRuntimeEvent({
          organizationId: ctx.organizationId,
          assistantId: null,
          kind: "chat_turn",
          status: "started",
          surface: "widget",
          flowName,
        });
        const [from, to] = window();
        const facts = await db.getOrgDashboardFacts(ctx.organizationId, from, to);
        const mine = facts.turns.filter((r) => r.flowName === flowName);
        const succeeded = mine.filter((r) => r.status === "succeeded");
        const buckets = succeeded.map((r) => r.latencyBucket).sort((a, b) => a - b);
        expect(buckets).toEqual([...new Set(durations.map(latencyBucketOf))]);
        // 0 and 249 share the first bucket, so they collapse into one row of two.
        expect(succeeded.find((r) => r.latencyBucket === 0)).toMatchObject({ turns: 2, durationMs: 249 });
        expect(succeeded.reduce((sum, r) => sum + r.toolCalls, 0)).toBe(durations.length);
        expect(mine.filter((r) => r.status === "failed")).toEqual([
          {
            day: today(),
            surface: "teammate",
            assistantId: null,
            status: "failed",
            flowName,
            errorClass: "provider_timeout",
            latencyBucket: latencyBucketOf(900),
            turns: 1,
            durationMs: 900,
            toolCalls: 0,
          },
        ]);
      });

      it("counts Visitor Conversations by escalation and leaves Member Preview out", async () => {
        const assistant = await newAssistant();
        const visitor = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: `dash-${shortId()}`,
        });
        await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: `dash-${shortId()}`,
        });
        await db.createConversation({
          assistantId: assistant.id,
          subjectType: "member",
          subjectId: ctx.userId,
        });
        await db.updateConversationMetadata(visitor.id, { escalated: true });
        const [from, to] = window();
        const facts = await db.getOrgDashboardFacts(ctx.organizationId, from, to);
        const mine = facts.conversations
          .filter((r) => r.assistantId === assistant.id)
          .sort((a, b) => Number(a.escalated) - Number(b.escalated));
        expect(mine).toEqual([
          { day: today(), assistantId: assistant.id, escalated: false, conversations: 1 },
          { day: today(), assistantId: assistant.id, escalated: true, conversations: 1 },
        ]);
      });

      it("never reads another Organization's facts", async () => {
        const [from, to] = window();
        const facts = await db.getOrgDashboardFacts(ctx.foreignOrganizationId, from, to);
        expect(facts.usage.some((r) => r.modelId === "dashboard-usage-guard")).toBe(false);
      });
    });

    describe("usage meters over an arbitrary window", () => {
      // The seam can only ever record rows at `now()`, so every window here
      // lands inside today and exercises the LIVE branch. The closed-day and
      // partial-day arithmetic, including UTC pinning, is driven against real
      // SQL with backdated rows in src/testing/usage-rollup.test.ts; the case
      // below is the most this seam can say about the boundary itself.
      const wideWindow = (): [string, string] => [
        new Date(Date.now() - 3_600_000).toISOString(),
        new Date(Date.now() + 3_600_000).toISOString(),
      ];
      const sumOf = (
        rows: Awaited<ReturnType<Db["getOrgUsageMeters"]>>,
        resource: string
      ) =>
        rows
          .filter((r) => r.resource === resource)
          .reduce(
            (acc, r) => ({
              tokens: acc.tokens + r.inputTokens + r.outputTokens,
              units: acc.units + r.units,
            }),
            { tokens: 0, units: 0 }
          );

      it("groups model calls by resource, provider and model", async () => {
        const [from, to] = wideWindow();
        const before = await db.getOrgUsageMeters(ctx.organizationId, from, to);
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "google",
            modelId: "gemini-3.5-flash",
            credentialKind: "platform",
            inputTokens: 1_000,
            outputTokens: 100,
          },
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "embed",
            provider: "openai",
            modelId: "text-embedding-3-small",
            credentialKind: "platform",
            inputTokens: 2_000,
            outputTokens: 0,
          },
        ]);
        const after = await db.getOrgUsageMeters(ctx.organizationId, from, to);
        expect(sumOf(after, "ai").tokens - sumOf(before, "ai").tokens).toBe(1_100);
        expect(
          sumOf(after, "embedding").tokens - sumOf(before, "embedding").tokens
        ).toBe(2_000);
        const flash = after.find(
          (r) => r.resource === "ai" && r.modelId === "gemini-3.5-flash"
        );
        expect(flash).toMatchObject({ provider: "google", credentialKind: "platform" });
      });

      it("counts crawled pages as the scraping resource", async () => {
        const [from, to] = wideWindow();
        const before = await db.getOrgUsageMeters(ctx.organizationId, from, to);
        await db.recordRuntimeEvent({
          organizationId: ctx.organizationId,
          assistantId: null,
          kind: "crawl",
          status: "succeeded",
          crawlerProvider: "crawl4ai",
          pageCount: 30,
        });
        const after = await db.getOrgUsageMeters(ctx.organizationId, from, to);
        expect(
          sumOf(after, "scraping").units - sumOf(before, "scraping").units
        ).toBe(30);
        expect(
          after.some((r) => r.resource === "scraping" && r.provider === "crawl4ai")
        ).toBe(true);
      });

      it("excludes usage outside the window at both ends", async () => {
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "google",
            modelId: "gemini-3.5-flash",
            credentialKind: "platform",
            inputTokens: 500,
            outputTokens: 50,
          },
        ]);
        const past = await db.getOrgUsageMeters(
          ctx.organizationId,
          new Date(Date.now() - 7_200_000).toISOString(),
          new Date(Date.now() - 3_600_000).toISOString()
        );
        const future = await db.getOrgUsageMeters(
          ctx.organizationId,
          new Date(Date.now() + 3_600_000).toISOString(),
          new Date(Date.now() + 7_200_000).toISOString()
        );
        expect(sumOf(past, "ai").tokens).toBe(0);
        expect(sumOf(future, "ai").tokens).toBe(0);
      });

      it("does not double-count once the rollup has run", async () => {
        const [from, to] = wideWindow();
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "google",
            modelId: "gemini-3.5-flash-lite",
            credentialKind: "platform",
            inputTokens: 300,
            outputTokens: 30,
          },
        ]);
        const beforeRollup = sumOf(
          await db.getOrgUsageMeters(ctx.organizationId, from, to),
          "ai"
        );
        await db.rollupUsageDaily(2);
        await db.rollupUsageDaily(2);
        expect(
          sumOf(await db.getOrgUsageMeters(ctx.organizationId, from, to), "ai")
        ).toEqual(beforeRollup);
      });

      it("reads nothing from a window that closes before today began", async () => {
        // Rows recorded now belong to today, which is served live; a window that
        // ends at today's start must therefore see none of them, whether or not
        // the rollup has run. This is the boundary where the read switches from
        // the rollup to the raw sources.
        //
        // Measured as a delta, not as zero: the mock's demo org carries weeks of
        // seeded history (the Insights Dashboard's), and the claim is about the
        // rows recorded now, not about the org having no past.
        const startOfToday = `${new Date().toISOString().slice(0, 10)}T00:00:00.000Z`;
        const closedWindow = (): Promise<Awaited<ReturnType<Db["getOrgUsageMeters"]>>> =>
          db.getOrgUsageMeters(
            ctx.organizationId,
            new Date(Date.parse(startOfToday) - 7 * 86_400_000).toISOString(),
            startOfToday
          );
        await db.rollupUsageDaily(2);
        const closedBefore = sumOf(await closedWindow(), "ai").tokens;
        await db.recordAiUsage([
          {
            organizationId: ctx.organizationId,
            assistantId: null,
            stage: "generate",
            provider: "google",
            modelId: "gemini-3.5-flash",
            credentialKind: "platform",
            inputTokens: 900,
            outputTokens: 90,
          },
        ]);
        await db.rollupUsageDaily(2);
        const closed = await closedWindow();
        const today = await db.getOrgUsageMeters(
          ctx.organizationId,
          startOfToday,
          new Date(Date.now() + 3_600_000).toISOString()
        );
        expect(sumOf(closed, "ai").tokens).toBe(closedBefore);
        expect(sumOf(today, "ai").tokens).toBeGreaterThanOrEqual(990);
      });

      it("reads the same window whether the instant is spelled with Z or an offset", async () => {
        // Two legal spellings of one instant must not compare differently, a
        // string comparison would put them in different windows.
        const [from, to] = wideWindow();
        const withOffset = (iso: string) => iso.replace("Z", "+00:00");
        expect(
          await db.getOrgUsageMeters(ctx.organizationId, withOffset(from), withOffset(to))
        ).toEqual(await db.getOrgUsageMeters(ctx.organizationId, from, to));
      });

      it("scopes the window read to the requested organization", async () => {
        const [from, to] = wideWindow();
        const before = await db.getOrgUsageMeters(ctx.organizationId, from, to);
        await db.recordAiUsage([
          {
            organizationId: ctx.foreignOrganizationId,
            assistantId: null,
            stage: "generate",
            provider: "openai",
            modelId: "gpt-5.1",
            credentialKind: "platform",
            inputTokens: 4_000,
            outputTokens: 400,
          },
        ]);
        await db.recordRuntimeEvent({
          organizationId: ctx.foreignOrganizationId,
          assistantId: null,
          kind: "crawl",
          status: "succeeded",
          crawlerProvider: "apify",
          pageCount: 77,
        });
        const after = await db.getOrgUsageMeters(ctx.organizationId, from, to);
        expect(sumOf(after, "ai")).toEqual(sumOf(before, "ai"));
        expect(sumOf(after, "scraping")).toEqual(sumOf(before, "scraping"));
      });
    });

    describe("alerts (dedup by sourceKey)", () => {
      it("accepts the knowledge type a dangling Teammate scope raises (#769)", async () => {
        // The column carries a check constraint, so an Alert type the migration
        // did not widen is refused by the database, not by the type system.
        const raised = await db.raiseAlert(ctx.organizationId, {
          type: "knowledge",
          title: "Deleted collection still in a teammate's knowledge",
          detail: "Nora searches a collection that no longer exists.",
          sourceKey: `teammate-scope:${shortId()}`,
        });
        expect(raised.type).toBe("knowledge");
      });

      it("edits alert labels and maintains system dates through resolve/reopen", async () => {
        const original = await db.raiseAlert(ctx.organizationId, { type: "crawl", title: "Original", detail: "Detail", sourceKey: `edit:${shortId()}` });
        const edited = await db.updateAlert(original.id, { type: "integration", title: "Edited", detail: "Updated detail", status: "resolved" }, ctx.userId);
        expect(edited).toMatchObject({ type: "integration", title: "Edited", detail: "Updated detail", status: "resolved", detectedAt: original.detectedAt, sourceKey: original.sourceKey, resolvedBy: ctx.userId });
        expect(edited.resolvedAt).not.toBeNull();
        const reopened = await db.updateAlert(original.id, { status: "active" }, ctx.userId);
        expect(reopened).toMatchObject({ status: "active", resolvedAt: null, resolvedBy: null });
        const pinned = createOrgPinnedDb(db, ctx.foreignOrganizationId);
        await expect(pinned.updateAlert(original.id, { title: "Foreign" })).rejects.toMatchObject({ reason: "cross_org" });
      });

      it("refreshes the active alert with the same sourceKey instead of duplicating", async () => {
        const sourceKey = `contract-alert:${shortId()}`;
        const activeBefore = await db.countActiveAlerts(ctx.organizationId);

        const first = await db.raiseAlert(ctx.organizationId, {
          type: "crawl",
          title: "Crawl failing",
          detail: "boom",
          sourceKey,
        });
        expect(first).toMatchObject({
          organizationId: ctx.organizationId,
          type: "crawl",
          status: "active",
          sourceKey,
          resolvedAt: null,
          resolvedBy: null,
        });
        expect(first.detectedAt).toBeTruthy();

        // Same sourceKey while active: the SAME alert is refreshed in place.
        const again = await db.raiseAlert(ctx.organizationId, {
          type: "crawl",
          title: "Crawl still failing",
          detail: "boom again",
          sourceKey,
        });
        expect(again.id).toBe(first.id);
        expect(again).toMatchObject({
          title: "Crawl still failing",
          detail: "boom again",
          status: "active",
        });
        expect(again.detectedAt >= first.detectedAt).toBe(true);

        const listed = (await db.listAlerts(ctx.organizationId)).filter(
          (a) => a.sourceKey === sourceKey
        );
        expect(listed).toHaveLength(1);
        expect(await db.countActiveAlerts(ctx.organizationId)).toBe(activeBefore + 1);

        // Auto-resolve by key clears it (resolvedBy stays null = auto)…
        await db.resolveAlertsByKey(ctx.organizationId, sourceKey);
        const resolved = (await db.listAlerts(ctx.organizationId)).find(
          (a) => a.id === first.id
        );
        expect(resolved).toMatchObject({ status: "resolved", resolvedBy: null });
        expect(resolved?.resolvedAt).toBeTruthy();
        expect(await db.countActiveAlerts(ctx.organizationId)).toBe(activeBefore);

        // …and only ACTIVE alerts dedup: re-raising after resolve starts a
        // fresh alert instead of reviving the resolved one.
        const reRaised = await db.raiseAlert(ctx.organizationId, {
          type: "crawl",
          title: "Crawl failing anew",
          detail: "boom 3",
          sourceKey,
        });
        expect(reRaised.id).not.toBe(first.id);
        expect(reRaised.status).toBe("active");
        await db.resolveAlertsByKey(ctx.organizationId, sourceKey);
      });

      it("never dedups alerts without a sourceKey, and resolve-by-key is org-scoped", async () => {
        const a = await db.raiseAlert(ctx.organizationId, {
          type: "system",
          title: "Keyless one",
          detail: "d1",
        });
        const b = await db.raiseAlert(ctx.organizationId, {
          type: "system",
          title: "Keyless two",
          detail: "d2",
        });
        expect(a.sourceKey).toBeNull();
        expect(b.id).not.toBe(a.id);

        // Another organization resolving the same key never touches ours.
        const sourceKey = `contract-alert:${shortId()}`;
        const mine = await db.raiseAlert(ctx.organizationId, {
          type: "integration",
          title: "Foreign-resolve probe",
          detail: "d",
          sourceKey,
        });
        await db.resolveAlertsByKey(ctx.foreignOrganizationId, sourceKey);
        expect(
          (await db.listAlerts(ctx.organizationId)).find((x) => x.id === mine.id)
            ?.status
        ).toBe("active");
        // Clean up the active fixtures for later count-based assertions.
        await db.resolveAlert(a.id, ctx.userId);
        await db.resolveAlert(b.id, ctx.userId);
        await db.resolveAlertsByKey(ctx.organizationId, sourceKey);
      });

      it("lists only active alerts, newest first, capped at the limit", async () => {
        const raised = [];
        for (const title of ["Stack one", "Stack two", "Stack three"]) {
          raised.push(
            await db.raiseAlert(ctx.organizationId, {
              type: "system",
              title,
              detail: "d",
              sourceKey: `contract-alert:${shortId()}`,
            })
          );
        }
        const [oldest, , newest] = raised;

        const capped = await db.listActiveAlerts(ctx.organizationId, 2);
        expect(capped).toHaveLength(2);
        expect(capped.every((alert) => alert.status === "active")).toBe(true);
        // Newest first (raises inside one millisecond can tie, so compare
        // timestamps rather than pinning an id).
        expect(capped[0].detectedAt >= capped[1].detectedAt).toBe(true);

        // Resolved alerts drop out of the list.
        await db.resolveAlert(newest.id, ctx.userId);
        const afterResolve = await db.listActiveAlerts(ctx.organizationId, 100);
        expect(afterResolve.map((alert) => alert.id)).not.toContain(newest.id);
        expect(afterResolve.map((alert) => alert.id)).toContain(oldest.id);

        for (const alert of raised) {
          if (alert.id !== newest.id) await db.resolveAlert(alert.id, ctx.userId);
        }
      });
    });

    describe("help desk ticketing integration (sealed credentials)", () => {
      it("writes the sealed config verbatim and reads it back, replaces, and clears", async () => {
        const desk = await db.createHelpDesk(ctx.organizationId, {
          name: "Contract Desk",
        });
        expect(desk.ticketingIntegration).toBeNull();

        const config = {
          baseUrl: "https://contract.service-now.com",
          clientId: "client-1",
          clientSecret: "sealed:client-secret", // pre-sealed by the caller
          username: "svc-user",
          password: "sealed:password",
        };
        const connected = await db.setTicketingIntegration(desk.id, {
          platform: "servicenow",
          name: "Production ServiceNow",
          config,
        });
        // The write returns the full HelpDesk with the integration attached;
        // sealed values round-trip verbatim (the Db never unseals).
        expect(connected.id).toBe(desk.id);
        expect(connected.ticketingIntegration).toMatchObject({
          platform: "servicenow",
          name: "Production ServiceNow",
          config,
        });
        expect(connected.ticketingIntegration?.id).toBeTruthy();
        expect(connected.ticketingIntegration?.connectedAt).toBeTruthy();
        expect((await db.getHelpDesk(desk.id))?.ticketingIntegration).toMatchObject({
          platform: "servicenow",
          config,
        });

        // Setting again replaces the whole integration, not merges it.
        const replaced = await db.setTicketingIntegration(desk.id, {
          platform: "servicenow",
          name: "Secondary ServiceNow",
          config: { ...config, clientSecret: "sealed:rotated" },
        });
        expect(replaced.ticketingIntegration).toMatchObject({
          platform: "servicenow",
          name: "Secondary ServiceNow",
          config: { ...config, clientSecret: "sealed:rotated" },
        });

        const cleared = await db.clearTicketingIntegration(desk.id);
        expect(cleared.ticketingIntegration).toBeNull();
        expect((await db.getHelpDesk(desk.id))?.ticketingIntegration).toBeNull();
      });
    });

    describe("the Trash", () => {
      const trash = (kind: TrashKind, id: string) => systemDb.moveToTrash(ctx.organizationId, kind, id, ctx.userId);
      const restore = (id: string) => systemDb.restoreFromTrash(ctx.organizationId, id);
      const listed = async (id: string) => (await systemDb.listTrash(ctx.organizationId)).find((item) => item.id === id);

      it("takes an Assistant with everything it owns and puts it back under the same ids", async () => {
        const assistant = await newAssistant();
        const flow = await db.createFlow(assistant.id, { name: "Kept", actions: ["custom_message"] });
        const flows = await db.listFlows(assistant.id);
        const publication = await db.createPublication(assistant.id, buildPublicationConfig(assistant, flows, []));
        const collection = await db.createCollection(assistant.id, { name: "Trash fixture" });
        const source = await db.createSource({ collectionId: collection.id, name: "Shared", kind: "text", config: {} });
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        const localPart = `trash-${shortId().toLowerCase()}`;
        await systemDb.table("emailAddresses").insert({ organizationId: ctx.organizationId, assistantId: assistant.id, localPart });

        const id = await trash("assistant", assistant.id);
        expect(await db.getAssistant(assistant.id)).toBeNull();
        expect(await systemDb.getLatestPublication(assistant.id)).toBeNull();
        expect(await db.listFlows(assistant.id)).toEqual([]);
        expect(await systemDb.table("emailAddresses").list({ assistantId: assistant.id })).toEqual([]);
        const item = await listed(id);
        expect(item).toMatchObject({ kind: "assistant", entityId: assistant.id, name: assistant.title, deletedBy: ctx.userId });
        expect(Object.keys(item!)).not.toContain("rows");
        expect(trashDaysLeft(item!.expiresAt)).toBe(TRASH_DAYS);

        expect(await systemDb.restoreFromTrash(ctx.foreignOrganizationId, id)).toBe("gone");
        expect(await restore(id)).toBe("restored");
        expect((await db.getAssistant(assistant.id))?.title).toBe(assistant.title);
        expect((await db.listFlows(assistant.id)).map((row) => row.id)).toEqual(flows.map((row) => row.id));
        expect((await systemDb.getLatestPublication(assistant.id))?.id).toBe(publication.id);
        expect(await db.listAssistantSourceIds(assistant.id)).toContain(source.id);
        expect(await systemDb.table("emailAddresses").list({ assistantId: assistant.id })).toMatchObject([{ localPart }]);
        expect((await db.updateFlow(flow.id, { name: "Still editable" })).name).toBe("Still editable");
        expect(await listed(id)).toBeUndefined();
        expect(await restore(id)).toBe("gone");
      });

      it("keeps an Assistant that has a conversation under legal hold", async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "held" });
        await systemDb.setConversationLegalHold(conversation.id, true);
        await expect(trash("assistant", assistant.id)).rejects.toThrow(TRASH_HELD);
        expect(await db.getAssistant(assistant.id)).not.toBeNull();
        expect((await systemDb.listTrash(ctx.organizationId)).some((item) => item.entityId === assistant.id)).toBe(false);
        await systemDb.setConversationLegalHold(conversation.id, false);
      });

      it("refuses what another Organization owns, or what is not there", async () => {
        await expect(trash("assistant", ctx.foreignAssistantId)).rejects.toThrow(TRASH_GONE);
        await expect(trash("help_desk", "missing")).rejects.toThrow(TRASH_GONE);
      });

      it("restores a Flow, but not without its Assistant, and drops it with it", async () => {
        const assistant = await newAssistant();
        const flow = await db.createFlow(assistant.id, { name: "Lost", actions: ["custom_message"] });
        const first = await trash("flow", flow.id);
        expect((await db.listFlows(assistant.id)).some((row) => row.id === flow.id)).toBe(false);
        expect(await listed(first)).toMatchObject({ name: "Lost", parentId: assistant.id });
        expect(await restore(first)).toBe("restored");
        expect((await db.listFlows(assistant.id)).some((row) => row.id === flow.id)).toBe(true);

        const flowItem = await trash("flow", flow.id);
        const assistantItem = await trash("assistant", assistant.id);
        expect(await restore(flowItem)).toBe("orphaned");
        expect(await listed(flowItem)).toBeDefined();
        await systemDb.purgeTrash({ organizationId: ctx.foreignOrganizationId, id: assistantItem });
        expect(await listed(assistantItem)).toBeDefined();
        expect((await systemDb.purgeTrash({ organizationId: ctx.organizationId, id: assistantItem })).removed).toBe(1);
        expect(await listed(assistantItem)).toBeUndefined();
        expect(await listed(flowItem)).toBeUndefined();
      });

      it("restores a Help Desk with its channels, and keeps its Business hours from being deleted", async () => {
        const schedule = await db.saveBusinessHours(ctx.organizationId, null, {
          name: "Trash hours", timezone: "UTC", hours: defaultChannelAvailability().hours, holidays: [], isDefault: false,
        });
        const desk = await db.createHelpDesk(ctx.organizationId, { name: "Front desk" });
        await db.updateHelpDesk(desk.id, { targetBusinessHoursId: schedule.id, firstReplyTargetMinutes: 15 });
        const channel = await db.createSupportChannel(desk.id, {
          name: "Mail", kind: "email", availability: { ...defaultChannelAvailability(), mode: "business_hours", businessHoursId: schedule.id },
        });
        const id = await trash("help_desk", desk.id);
        expect(await db.getHelpDesk(desk.id)).toBeNull();
        await expect(db.deleteBusinessHours(ctx.organizationId, schedule.id)).rejects.toThrow("Front desk in the Trash");
        expect(await restore(id)).toBe("restored");
        const back = await db.getHelpDesk(desk.id);
        expect(back).toMatchObject({ name: "Front desk", firstReplyTargetMinutes: 15, targetBusinessHoursId: schedule.id });
        expect((await db.listSupportChannels(desk.id)).map((row) => row.id)).toEqual([channel.id]);
        await db.deleteHelpDesk(desk.id);
        await db.deleteBusinessHours(ctx.organizationId, schedule.id);
      });

      it("restores a FAQ with its answer and its history", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name: "Trash FAQs" });
        const source = await db.createSource({ collectionId: collection.id, name: "Opening?", kind: "faq", config: {} });
        const frontmatter = { type: "FAQ" as const, title: "Opening?" };
        const concept = await db.createConcept({ collectionId: collection.id, sourceId: source.id, path: "faq/open.md", frontmatter, body: "At eight." });
        await db.updateConcept(concept.id, { frontmatter, body: "At nine." });
        await db.setSourceAssistantLinks(source.id, [assistant.id]);
        await expect(trash("source", source.id)).rejects.toThrow();
        const id = await trash("faq", source.id);
        expect(await db.getConcept(concept.id)).toBeNull();
        expect(await listed(id)).toMatchObject({ name: "Opening?", assistantIds: [assistant.id] });
        expect(await restore(id)).toBe("restored");
        expect((await db.getConcept(concept.id))?.body).toBe("At nine.");
        expect(await db.table("faqHistory").list({ sourceId: source.id })).toMatchObject([{ answer: "At eight." }]);
        expect(await db.listAssistantSourceIds(assistant.id)).toEqual([source.id]);
      });

      it("keeps a Source's upload until it is purged, and indexes it again on restore", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name: "Trash files" });
        const source = await db.createSource({ collectionId: collection.id, name: "Guide.pdf", kind: "file", config: {} });
        const path = `org/${ctx.organizationId}/knowledge/${source.id}/guide.pdf`;
        await db.updateSource(source.id, { originalObjectPath: path, status: "ready" });
        const concept = await db.createConcept({ collectionId: collection.id, sourceId: source.id, path: "guide.md", frontmatter: { type: "Document", title: "Guide" }, body: "Words." });
        const id = await trash("source", source.id);
        expect(await db.getSource(source.id)).toBeNull();
        expect(await restore(id)).toBe("restored");
        expect((await db.getConcept(concept.id))?.body).toBe("Words.");
        expect((await systemDb.listBackgroundJobsForSource(source.id)).map((job) => job.kind)).toContain("reindex_source");
        const again = await trash("source", source.id);
        expect(await systemDb.purgeTrash({ organizationId: ctx.organizationId, id: again })).toEqual({ removed: 1, objectPaths: [path] });
      });

      it("restores a project file without a Task that is gone, and a Teammate as it was", async () => {
        const project = await db.table("projects").insert({
          organizationId: ctx.organizationId, createdBy: ctx.userId, key: projectKey(), name: "Trash project",
        });
        const storagePath = `org/${ctx.organizationId}/projects/${project.id}/plan.pdf`;
        const file = await db.table("projectFiles").insert({
          organizationId: ctx.organizationId, projectId: project.id, taskId: null, name: "plan.pdf",
          storagePath, contentType: "application/pdf", sizeBytes: 3, uploadedBy: ctx.userId,
        });
        const fileItem = await trash("project_file", file.id);
        expect(await db.table("projectFiles").get(file.id)).toBeNull();
        expect(await restore(fileItem)).toBe("restored");
        expect(await db.table("projectFiles").get(file.id)).toMatchObject({ name: "plan.pdf", storagePath });
        const gone = await trash("project_file", file.id);
        await db.table("projects").delete(project.id);
        expect(await restore(gone)).toBe("orphaned");

        const teammate = await db.table("teammates").insert({ organizationId: ctx.organizationId, name: "Ada", ownerId: ctx.userId });
        const teammateItem = await trash("teammate", teammate.id);
        expect((await db.table("teammates").get(teammate.id))?.deletedAt).not.toBeNull();
        expect(await listed(teammateItem)).toMatchObject({ name: "Ada", kind: "teammate" });
        expect(await restore(teammateItem)).toBe("restored");
        expect((await db.table("teammates").get(teammate.id))?.deletedAt).toBeNull();
      });
    });

    describe("Source usage", () => {
      it("matches the pure oracle and excludes Member and notification answers", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name: "Usage fixture" });
        const source = await db.createSource({ collectionId: collection.id, name: "Cited", kind: "faq", config: {} });
        const unused = await db.createSource({ collectionId: collection.id, name: "Cited unused", kind: "faq", config: {} });
        const visitor = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "source-usage" });
        const member = await db.createConversation({ assistantId: assistant.id, subjectType: "member", subjectId: ctx.userId });
        const content = [{ type: "sources", sources: [{ sourceId: source.id }, { sourceId: source.id }] }];
        const answer = await db.appendMessage({ conversationId: visitor.id, role: "assistant", content });
        await db.setMessageFeedback(answer.id, -1);
        await db.appendMessage({ conversationId: member.id, role: "assistant", content });
        await db.appendMessage({ conversationId: visitor.id, role: "assistant", content: [...content, { type: "notification" }] });
        const now = new Date(Date.now() + 1000);
        const messages = [...await db.listMessages(visitor.id), ...await db.listMessages(member.id)];
        const expected = sourceUsage({ sourceIds: [source.id], conversations: [visitor, member], messages, assistants: [assistant], now });
        const actual = await createOrgPinnedDb(systemDb, ctx.organizationId).getSourceUsage(ctx.foreignOrganizationId, now.toISOString());
        expect(actual.filter(row => row.sourceId === source.id)).toEqual(expected);
        expect(expected[0]).toMatchObject({ cited30: 1, negative30: 1, unused90: false });
        const listed = await db.listOrgKnowledgeSources(ctx.organizationId, { kinds: ["faq"], query: "Cited", sort: "cited30", pageSize: 1 });
        expect(listed).toMatchObject({ qualityAvailable: true, total: 2, items: [{ id: source.id, usage: { cited30: 1 } }] });
        const unusedPage = await db.listOrgKnowledgeSources(ctx.organizationId, { kinds: ["faq"], query: "Cited", unused: true });
        expect(unusedPage.items.map(row => row.id)).toEqual([unused.id]);
      });
    });

    describe("Document review and FAQ history", () => {
      it("carries reviews through identical crawl and sync text, then drops them on a changed body", async () => {
        for (const kind of ["website", "application"] as const) {
          const assistant = await newAssistant();
          const collection = await db.createCollection(assistant.id, { name: "Review cutover" });
          const source = await db.createSource({ collectionId: collection.id, name: "Page", kind, config: {} });
          const document = await db.createConcept({ collectionId: collection.id, sourceId: source.id, path: "page.md", frontmatter: { type: "Document", title: "Page" }, body: "Current text" });
          const reviewed = await db.setDocumentReview(ctx.organizationId, { documentId: document.id, memberId: ctx.userId, reviewed: true });
          const sameGeneration = crypto.randomUUID();
          const same = await db.createConcept({ collectionId: collection.id, sourceId: source.id, generationId: sameGeneration, path: document.path, frontmatter: { type: "Document", title: "Page" }, body: document.body });
          await db.commitSourceKnowledgeGeneration({ sourceId: source.id, expectedActiveGenerationId: source.activeGenerationId, generationId: sameGeneration });
          expect((await db.getConcept(same.id))?.frontmatter.verified).toEqual(reviewed.frontmatter.verified);
          const changedGeneration = crypto.randomUUID();
          const changed = await db.createConcept({ collectionId: collection.id, sourceId: source.id, generationId: changedGeneration, path: document.path, frontmatter: { type: "Document", title: "Page" }, body: "Changed text" });
          await db.commitSourceKnowledgeGeneration({ sourceId: source.id, expectedActiveGenerationId: sameGeneration, generationId: changedGeneration });
          expect((await db.getConcept(changed.id))?.frontmatter.verified).toBeUndefined();
        }
      });

      it("records explicit editing actors independently of identical carried stamps", async () => {
        const assistant=await newAssistant();
        const collection=await db.createCollection(assistant.id,{ name:"Explicit FAQ actors" });
        const source=await db.createSource({ collectionId:collection.id,name:"Question",kind:"faq",config:{} });
        const frontmatter={ type:"FAQ" as const,title:"Question",generated:{ by:"agent/content-writer",at:"2026-10-22T12:00:00.000Z" } };
        const document=await db.createConcept({ collectionId:collection.id,sourceId:source.id,path:"faq/actor.md",frontmatter,body:"Original" });
        await db.updateConcept(document.id,{ frontmatter,body:"One" },{ actor:"agent/content-writer" });
        await db.updateConcept(document.id,{ frontmatter,body:"Two" },{ actor:"agent/content-writer" });
        const history=await db.table("faqHistory").list({ sourceId:source.id });
        expect(history).toHaveLength(2);
        expect(history.every(row => row.actor==="agent/content-writer")).toBe(true);
      });

      it("records a forced identical restore and removes its reviews", async () => {
        const assistant=await newAssistant();
        const collection=await db.createCollection(assistant.id,{ name:"Identical restore fixture" });
        const source=await db.createSource({ collectionId:collection.id,name:"Question",kind:"faq",config:{} });
        const document=await db.createConcept({ collectionId:collection.id,sourceId:source.id,path:"faq/restore-same.md",frontmatter:{ type:"FAQ",title:"Question" },body:"Same answer" });
        const reviewed=await db.setDocumentReview(ctx.organizationId,{ documentId:document.id,memberId:ctx.userId,reviewed:true });
        await db.updateConcept(document.id,{ frontmatter:reviewed.frontmatter,body:reviewed.body },{ actor:"human:"+ctx.userId });
        expect(await db.table("faqHistory").list({ sourceId:source.id })).toHaveLength(0);
        const restored=await db.updateConcept(document.id,{ frontmatter:reviewed.frontmatter,body:reviewed.body },{ actor:"human:"+ctx.userId,forceVersion:true });
        expect(restored.frontmatter.verified).toBeUndefined();
        expect(await db.table("faqHistory").list({ sourceId:source.id })).toMatchObject([{ question:"Question",answer:"Same answer",actor:"human:"+ctx.userId }]);
      });

      it("keeps other reviews, invalidates changed FAQ text and retains previous versions", async () => {
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name: "Review fixture" });
        const source = await db.createSource({ collectionId: collection.id, name: "Old question", kind: "faq", config: {} });
        const concept = await db.createConcept({ collectionId: collection.id, sourceId: source.id, path: "faq/review.md", frontmatter: { type: "FAQ", title: "Old question", verified: [{ by: "human:other" }, { by: "checker/1" }] }, body: "Old answer" });
        const pinned = createOrgPinnedDb(systemDb, ctx.organizationId);
        await pinned.setDocumentReview(ctx.foreignOrganizationId, { documentId: concept.id, memberId: ctx.userId, reviewed: true });
        expect((await db.getConcept(concept.id))?.frontmatter.verified).toHaveLength(3);
        expect((await db.listSourceDocuments(source.id, { trustTier: "human-reviewed" })).items).toMatchObject([{ id: concept.id, trustTier: "human-reviewed" }]);
        await pinned.setDocumentReview(ctx.foreignOrganizationId, { documentId: concept.id, memberId: ctx.userId, reviewed: false });
        expect((await db.getConcept(concept.id))?.frontmatter.verified).toHaveLength(2);
        const previous = await db.getConcept(concept.id);
        if (!previous) throw new Error("Missing Document");
        await db.updateConcept(concept.id, { frontmatter: { ...previous.frontmatter, title: "New question", generated: { by: "human:" + ctx.userId } }, body: "New answer" });
        expect((await db.getConcept(concept.id))?.frontmatter.verified).toBeUndefined();
        expect((await db.listSourceDocuments(source.id, { trustTier: "human-reviewed" })).total).toBe(0);
        expect((await db.listSourceDocuments(source.id, { trustTier: "unverified" })).total).toBe(1);
        const history = await db.table("faqHistory").list({ organizationId: ctx.organizationId, sourceId: source.id });
        expect(history).toMatchObject([{ question: "Old question", answer: "Old answer", actor: "human:" + ctx.userId }]);
        expect(await createOrgPinnedDb(systemDb, ctx.foreignOrganizationId).table("faqHistory").get(history[0].id)).toBeNull();
        await db.deleteSource(source.id);
        expect(await db.table("faqHistory").list({ sourceId: source.id })).toEqual([]);
      });
    });

    describe("shared Business hours", () => {
      it("keeps one default, preserves JSON windows and holidays, and pins Organization writes", async () => {
        const input = { name: "Office", timezone: "Europe/Rome", hours: defaultChannelAvailability().hours, holidays: [{ id: "holiday", name: "Winter", startDate: "2026-12-24", endDate: "2026-12-26", yearly: true }], isDefault: false };
        const pinned = createOrgPinnedDb(ctx.systemDb ?? db, ctx.organizationId);
        const first = await pinned.saveBusinessHours(ctx.foreignOrganizationId, null, input);
        expect(first).toMatchObject({ ...input, organizationId: ctx.organizationId, isDefault: true });
        const second = await db.saveBusinessHours(ctx.organizationId, null, { ...input, name: "Evening", isDefault: true });
        expect((await db.table("businessHours").list({ organizationId: ctx.organizationId })).filter(row => row.isDefault).map(row => row.id)).toEqual([second.id]);
        expect(await createOrgPinnedDb(ctx.systemDb ?? db, ctx.foreignOrganizationId).table("businessHours").get(first.id)).toBeNull();
        await pinned.setDefaultTimezone(ctx.foreignOrganizationId, "Pacific/Auckland");
        expect((await db.listOrganizations()).find(row => row.id === ctx.organizationId)?.defaultTimezone).toBe("Pacific/Auckland");
        await db.deleteBusinessHours(ctx.organizationId, second.id);
        expect((await db.table("businessHours").get(first.id))?.isDefault).toBe(true);
        await db.deleteBusinessHours(ctx.organizationId, first.id);
        await db.setDefaultTimezone(ctx.organizationId, "UTC");
      });
      it("names referencing channels and both editor/latest published Flows when refusing deletion", async () => {
        const schedule = await db.saveBusinessHours(ctx.organizationId, null, { name: "Reference fixture", timezone: "UTC", hours: defaultChannelAvailability().hours, holidays: [], isDefault: false });
        const desk = await db.createHelpDesk(ctx.organizationId, { name: "Reference Desk" });
        const channel = await db.createSupportChannel(desk.id, { name: "Office Email", kind: "email", availability: { ...defaultChannelAvailability(), mode: "business_hours", businessHoursId: schedule.id } });
        await expect(db.deleteBusinessHours(ctx.organizationId, schedule.id)).rejects.toThrow("Office Email");
        await db.deleteSupportChannel(channel.id);
        expect(desk).toMatchObject({ firstReplyTargetMinutes: null, solveTargetMinutes: null, targetBusinessHoursId: null });
        const targets = { firstReplyTargetMinutes: 15, solveTargetMinutes: 480, targetBusinessHoursId: schedule.id };
        expect(await db.updateHelpDesk(desk.id, targets)).toMatchObject(targets);
        expect(await db.updateHelpDesk(desk.id, { description: "New" })).toMatchObject(targets);
        await expect(db.deleteBusinessHours(ctx.organizationId, schedule.id)).rejects.toThrow("Help desk Reference Desk");
        await db.updateHelpDesk(desk.id, { targetBusinessHoursId: null });
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Hours fixture" });
        const flow = await db.createFlow(assistant.id, { name: "After hours", conditions: [{ id: "hours", kind: "schedule", mode: "business_hours", businessHoursId: schedule.id, direction: "outside" }] });
        await expect(db.deleteBusinessHours(ctx.organizationId, schedule.id)).rejects.toThrow("After hours");
        await db.createPublication(assistant.id, buildPublicationConfig(assistant, [flow], []));
        await db.deleteFlow(flow.id);
        await expect(db.deleteBusinessHours(ctx.organizationId, schedule.id)).rejects.toThrow("Published Flow After hours");
        await db.createPublication(assistant.id, buildPublicationConfig(assistant, [], []));
        const branching = await db.createFlow(assistant.id, { name: "Night desk", actions: ["branch"], actionSettings: { steps: [{ id: "b", action: "branch", settings: { branch: {
          paths: [{ id: "p", label: "Open", rules: [{ id: "r", kind: "business_hours", businessHoursId: schedule.id, match: "open" }] }],
        } } }] } });
        await expect(db.deleteBusinessHours(ctx.organizationId, schedule.id)).rejects.toThrow("Flow Night desk");
        await db.createPublication(assistant.id, buildPublicationConfig(assistant, [branching], []));
        await db.deleteFlow(branching.id);
        await expect(db.deleteBusinessHours(ctx.organizationId, schedule.id)).rejects.toThrow("Published Flow Night desk");
        await db.createPublication(assistant.id, buildPublicationConfig(assistant, [], []));
        await db.deleteBusinessHours(ctx.organizationId, schedule.id);
      });
    });

    describe("remote MCP connections", () => {
      it("separates credentials, fences policy refreshes and pins the Organization", async () => {
        const connection = await db.createMcpServerConnection(ctx.organizationId, { name: "Contract MCP", url: "https://example.com/mcp", tools: [], encryptedToken: "sealed-mcp-contract-token" });
        expect(connection.revision).toBe(1);
        expect(JSON.stringify(await db.table("mcpServerConnections").get(connection.id))).not.toContain("sealed-mcp-contract-token");
        expect(await (ctx.systemDb ?? db).getMcpServerToken(connection.id)).toBe("sealed-mcp-contract-token");
        const pinned = createOrgPinnedDb(ctx.systemDb ?? db, ctx.organizationId);
        expect(() => pinned.getMcpServerToken(connection.id)).toThrow(OrgPinnedDbError);
        const foreign = createOrgPinnedDb(ctx.systemDb ?? db, ctx.foreignOrganizationId);
        expect(await foreign.table("mcpServerConnections").get(connection.id)).toBeNull();
        const winner = await db.compareAndSetMcpTools(ctx.organizationId, connection.id, 1, []);
        expect(winner?.revision).toBe(2);
        expect(await db.compareAndSetMcpTools(ctx.organizationId, connection.id, 1, [])).toBeNull();
        await db.table("mcpServerConnections").delete(connection.id);
        expect(await (ctx.systemDb ?? db).getMcpServerToken(connection.id)).toBeNull();
      });
    });

    describe("Flows an internal event starts", () => {
      const listener = async (assistantId: string, type: FlowEventType, enabled = true) => {
        const flow = await db.createFlow(assistantId, {
          name: `On ${type}`, trigger: "internal_event", triggerSettings: { internalEvent: { type } }, actions: ["improvement"],
        });
        return enabled ? flow : db.updateFlow(flow.id, { enabled: false });
      };
      /** Payloads of the jobs queued since the last call, whatever moment they are due. */
      const claimed = async () => {
        const jobs = await systemDb.claimBackgroundJobs({
          kind: "run_event_flow", workerId: "event-flows", now: new Date(Date.now() + 180_000).toISOString(),
          staleBefore: "2000-01-01T00:00:00Z", limit: 100,
        });
        return jobs.map((job) => job.payload);
      };
      const queued = async () => (await claimed()).map((payload) => payload.flowId);
      const events = async () => (await claimed()).map((payload) => (payload.event as FlowEvent).type);
      const visit = (assistantId: string, subjectType: "visitor" | "member" = "visitor") =>
        db.createConversation({ assistantId, subjectType, subjectId: crypto.randomUUID(), title: "" });

      it("queues one job per listening Flow of the Assistant, and none for a Preview, a switched off Flow or another Assistant", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Listens" });
        const other = await db.createAssistant(ctx.organizationId, { title: "Elsewhere" });
        const [first, second] = [await listener(assistant.id, "conversation.rated"), await listener(assistant.id, "conversation.rated")];
        await listener(assistant.id, "conversation.rated", false);
        await listener(other.id, "conversation.rated");
        await db.createFlow(assistant.id, { name: "Chat", trigger: "message", actions: ["improvement"] });
        await queued();

        const conversation = await visit(assistant.id);
        // Three ratings in one Conversation are one run, which reads the last.
        for (const csatScore of [1, 5, 2]) await db.updateConversationMetadata(conversation.id, { csatScore });
        expect((await queued()).sort()).toEqual([first.id, second.id].sort());

        await db.updateConversationMetadata((await visit(assistant.id, "member")).id, { csatScore: 1 });
        expect(await queued()).toEqual([]);
      });

      it("starts nothing for an Improvement without an Assistant or for a test webhook event", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Improves" });
        const flow = await listener(assistant.id, "improvement.created");
        await queued();
        await db.createImprovement(ctx.organizationId, { title: "No assistant" });
        await systemDb.queueOutboundWebhookEvent(ctx.organizationId, {
          id: shortId(), type: "improvement.created", createdAt: new Date().toISOString(), organizationId: ctx.organizationId,
          data: { ...OUTBOUND_WEBHOOK_EXAMPLES["improvement.created"], assistantId: assistant.id },
        });
        expect(await queued()).toEqual([]);
        await db.createImprovement(ctx.organizationId, { title: "With assistant", assistantId: assistant.id });
        expect(await queued()).toEqual([flow.id]);
      });

      it("tells the Assistants that use the knowledge, once per outage", async () => {
        const [linked, stranger] = [await db.createAssistant(ctx.organizationId, { title: "Linked" }), await db.createAssistant(ctx.organizationId, { title: "Stranger" })];
        const flow = await listener(linked.id, "knowledge.sync_failed");
        await listener(stranger.id, "knowledge.sync_failed");
        const collection = await db.createCollection(linked.id, { name: "Event knowledge" });
        const source = await db.createSource({ collectionId: collection.id, name: "Handbook", kind: "file" });
        await db.setSourceAssistantLinks(source.id, [linked.id]);
        await queued();
        const fail = () => db.raiseAlert(ctx.organizationId, { type: "ingestion", title: "Failed", detail: "", sourceKey: `ingest-source:${source.id}` });
        await fail();
        await fail();
        expect(await queued()).toEqual([flow.id]);
        await db.resolveAlertsByKey(ctx.organizationId, `ingest-source:${source.id}`);
        expect(await queued()).toEqual([]);
        await fail();
        expect(await queued()).toEqual([flow.id]);
      });

      it("runs on every close and on a takeover, and not when an assignee is removed", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Sorted" });
        await listener(assistant.id, "conversation.closed");
        const conversation = await visit(assistant.id);
        const status = (next: "open" | "closed") => db.triageConversations({ ids: [conversation.id], patch: { status: next }, actorId: ctx.userId });
        await events();
        await status("closed");
        expect(await events()).toEqual(["conversation.closed"]);
        await status("open");
        expect(await events()).toEqual([]);
        await status("closed");
        expect(await events()).toEqual(["conversation.closed"]);

        await db.takeOverConversation({ conversationId: conversation.id, memberId: ctx.userId, memberName: "Dana", now: new Date().toISOString() });
        expect(await events()).toEqual(["conversation.assigned"]);
        await db.triageConversations({ ids: [conversation.id], patch: { assigneeId: null }, actorId: ctx.userId });
        expect(await events()).toEqual([]);

        const preview = await visit(assistant.id, "member");
        await db.triageConversations({ ids: [preview.id], patch: { assigneeId: ctx.userId, status: "closed" }, actorId: ctx.userId });
        expect(await events()).toEqual([]);
      });

      it("runs once for each missed response target, also when nobody is told, and not for a warning", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Late" });
        await listener(assistant.id, "response_target.missed");
        const conversation = await visit(assistant.id);
        await systemDb.startResponseTargets(
          (["first_reply", "solve"] as const).map((kind) => ({
            organizationId: ctx.organizationId, conversationId: conversation.id, helpDeskId: null, kind,
            startedAt: "2099-03-01T10:00:00.000Z", warnAt: "2099-03-01T10:45:00.000Z",
            dueAt: kind === "solve" ? "2099-03-01T13:00:00.000Z" : "2099-03-01T11:00:00.000Z",
          }))
        );
        await events();
        const raise = (time: string) => systemDb.raiseResponseTargetNotices(ctx.organizationId, `2099-03-01T${time}:00.000Z`);
        expect(await raise("10:50")).toBe(0);
        expect(await events()).toEqual([]);
        await raise("11:30");
        await raise("12:00");
        expect(await events()).toEqual(["response_target.missed"]);
        await raise("13:30");
        expect(await events()).toEqual(["response_target.missed"]);
      });

      it("keeps the event of a run on its row", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Runs" });
        const flow = await listener(assistant.id, "feedback.negative");
        const run = await systemDb.table("httpFlowRuns").insert({
          id: `event-flow:${shortId()}`, organizationId: ctx.organizationId, assistantId: assistant.id, flowId: flow.id, publicationId: null,
          trigger: "internal_event", eventType: "feedback.negative", state: "stopped", steps: [], ran: [],
          failedAction: null, failedMessage: null, durationMs: 0, finishedAt: null,
        });
        const finishedAt = new Date().toISOString();
        await systemDb.table("httpFlowRuns").update(run.id, { state: "succeeded", finishedAt });
        expect(await db.table("httpFlowRuns").get(run.id)).toMatchObject({ eventType: "feedback.negative", trigger: "internal_event", state: "succeeded" });
      });
    });

    describe("outbound webhook delivery ledger", () => {
      it("emits every declared event with metadata only and deduplicates repeated state writes", async () => {
        const subscription = await db.createOutboundWebhookSubscription(ctx.organizationId, {
          name: "All events", url: "https://example.com/all-events",
          eventTypes: Object.keys(OUTBOUND_WEBHOOK_EVENTS).filter(isOutboundWebhookEventType), encryptedSecret: "sealed-test-secret",
        });
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Webhook Assistant" });
        const conversation = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "private@example.com", title: "Private visitor message 731942" });
        await db.appendMessage({ conversationId: conversation.id, role: "user", content: [{ type: "text", text: "Private visitor message 731942" }] });
        const answer = await db.appendMessage({ conversationId: conversation.id, role: "assistant", content: [{ type: "text", text: "Private answer 731942" }] });
        const desk = await db.createHelpDesk(ctx.organizationId, { name: "Webhook Desk" });
        const channel = await db.createSupportChannel(desk.id, { kind: "email", name: "Email" });
        await db.updateConversationMetadata(conversation.id, {
          escalated: true, escalationHelpDeskId: desk.id, escalationChannelId: channel.id,
          escalationInboxUrl: `https://ciele.app/inbox?conversation=${conversation.id}`,
        });
        await db.updateConversationMetadata(conversation.id, { escalated: true });
        await db.updateConversationMetadata(conversation.id, { csatScore: 2, csatComment: "Private comment 731942" });
        await db.updateConversationMetadata(conversation.id, { csatScore: 2 });
        await systemDb.startResponseTargets([
          { organizationId: ctx.organizationId, conversationId: conversation.id, helpDeskId: desk.id, kind: "solve",
            startedAt: "2099-02-01T10:00:00.000Z", warnAt: "2099-02-01T10:45:00.000Z", dueAt: "2099-02-01T11:00:00.000Z" },
        ]);
        // A warning first, then late, then late again: one event.
        for (const minute of ["10:50", "11:30", "12:00"]) await systemDb.raiseResponseTargetNotices(ctx.organizationId, `2099-02-01T${minute}:00.000Z`);
        for (const patch of [{ assigneeId: ctx.userId }, { priority: "high" as const }, { status: "closed" as const }, { status: "closed" as const }]) {
          await db.triageConversations({ ids: [conversation.id], patch, actorId: ctx.userId });
        }
        const collection = await db.createCollection(assistant.id, { name: "Webhook knowledge" });
        const source = await db.createSource({ collectionId: collection.id, name: "Webhook website", kind: "url" });
        const outage = await db.raiseAlert(ctx.organizationId, { type: "crawl", title: "Crawl failed", detail: "Private visitor detail 731942", sourceKey: `website-source:${source.id}` });
        await db.setMessageFeedback(answer.id, -1);
        await db.setMessageFeedback(answer.id, -1);
        const improvement = await db.createImprovement(ctx.organizationId, { title: "Private visitor message 731942", messageId: answer.id, source: "escalation" });
        const alert = await db.raiseAlert(ctx.organizationId, { type: "integration", title: "Receiver error", detail: "Private visitor detail 731942", sourceKey: `outbound-contract:${subscription.id}` });
        await db.raiseAlert(ctx.organizationId, { type: "integration", title: "Receiver error", detail: "Private visitor detail 731942", sourceKey: `outbound-contract:${subscription.id}` });
        await db.resolveAlert(alert.id, ctx.userId);
        await db.resolveAlert(alert.id, ctx.userId);
        await db.createPublication(assistant.id, buildPublicationConfig(assistant, [], [], []), ctx.userId);
        const deliveries = await db.table("webhookDeliveries").list({ subscriptionId: subscription.id });
        // The knowledge outage is an Alert too, so that event is there twice.
        const once = deliveries.filter((row) => row.event.type !== "alert.raised" || row.event.data.id !== outage.id);
        expect(once.map((row) => row.event.type).sort()).toEqual(Object.keys(OUTBOUND_WEBHOOK_EVENTS).sort());
        expect(once.find((row) => row.event.type === "conversation.rated")?.event.data).toMatchObject({ score: 2, assistantName: "Webhook Assistant" });
        const assignee = (await db.listMembers(ctx.organizationId)).find((member) => member.userId === ctx.userId)!;
        expect(once.find((row) => row.event.type === "conversation.assigned")?.event.data).toEqual({
          conversationId: conversation.id, assistantId: assistant.id, assistantName: "Webhook Assistant",
          assigneeId: ctx.userId, assigneeName: memberDisplayName(assignee), inboxUrl: `/inbox?conversation=${conversation.id}`,
        });
        const missed = once.find((row) => row.event.type === "response_target.missed")!.event;
        expect(missed.data).toMatchObject({ helpDeskId: desk.id, helpDeskName: "Webhook Desk", target: "solve", assistantName: "Webhook Assistant" });
        expect(Date.parse((missed.data as { dueAt: string }).dueAt)).toBe(Date.parse("2099-02-01T11:00:00.000Z"));
        expect(once.find((row) => row.event.type === "knowledge.sync_failed")?.event.data).toEqual({ sourceId: source.id, importId: null, name: "Webhook website" });
        for (const delivery of deliveries) {
          expect(isOutboundWebhookEvent(delivery.event)).toBe(true);
          expect(delivery.event.organizationId).toBe(ctx.organizationId);
        }
        expect(JSON.stringify(deliveries)).not.toMatch(/731942|private@example.com/);
        expect(deliveries.find((row) => row.event.type === "improvement.created")?.event.data).toMatchObject({ id: improvement.id, title: `Improvement IMP-${improvement.seq}`, source: "escalation", assistantId: assistant.id });
        expect(deliveries.find((row) => row.event.type === "publication.created")?.event.data).toMatchObject({ publishedBy: ctx.userId });
        await db.table("outboundWebhookSubscriptions").delete(subscription.id);
      });

      it("stores secrets separately and queues one fenced job per selected subscription and event", async () => {
        const subscription = await db.createOutboundWebhookSubscription(ctx.organizationId, {
          name: "Contract receiver", url: "https://example.com/events", eventTypes: ["conversation.escalated"], encryptedSecret: "sealed-test-secret",
        });
        expect(subscription).not.toHaveProperty("encryptedSecret");
        expect(await db.table("outboundWebhookSubscriptions").get(subscription.id)).not.toHaveProperty("encryptedSecret");
        expect(await systemDb.getOutboundWebhookSecret(subscription.id)).toBe("sealed-test-secret");
        const paused = await db.createOutboundWebhookSubscription(ctx.organizationId, {
          name: "Paused", url: "https://example.com/paused", eventTypes: ["conversation.escalated"], encryptedSecret: "sealed-paused-secret",
        });
        await db.table("outboundWebhookSubscriptions").update(paused.id, { paused: true });
        const otherEvent = await db.createOutboundWebhookSubscription(ctx.organizationId, {
          name: "Other event", url: "https://example.com/alerts", eventTypes: ["alert.raised"], encryptedSecret: "sealed-other-secret",
        });
        const event = {
          id: shortId(), type: "conversation.escalated" as const, createdAt: new Date().toISOString(),
          organizationId: ctx.organizationId, data: OUTBOUND_WEBHOOK_EXAMPLES["conversation.escalated"],
        };
        await systemDb.queueOutboundWebhookEvent(ctx.organizationId, event);
        await systemDb.queueOutboundWebhookEvent(ctx.organizationId, event);
        const deliveries = await db.table("webhookDeliveries").list({ subscriptionId: subscription.id });
        expect(deliveries).toHaveLength(1);
        expect(deliveries[0]).toMatchObject({ event, attempts: 0, status: "queued", lastStatusCode: null });
        expect(await db.table("webhookDeliveries").list({ subscriptionId: paused.id })).toEqual([]);
        expect(await db.table("webhookDeliveries").list({ subscriptionId: otherEvent.id })).toEqual([]);
        const jobs = await systemDb.claimBackgroundJobs({ kind: "deliver_outbound_webhook", workerId: "webhook-contract", now: new Date(Date.now() + 1000).toISOString(), staleBefore: "2000-01-01T00:00:00Z", limit: 100 });
        const matching = jobs.filter((job) => job.payload.deliveryId === deliveries[0].id);
        expect(matching).toHaveLength(1);
        const job = matching[0];
        if (!job.leaseToken) throw new Error("Missing webhook lease");
        const attempt = { deliveryId: deliveries[0].id, jobId: job.id, leaseToken: job.leaseToken, now: new Date().toISOString(), status: "delivered" as const, statusCode: 202 };
        expect(await systemDb.recordWebhookDeliveryAttempt({ ...attempt, leaseToken: "00000000-0000-0000-0000-000000000000" })).toBe(false);
        expect(await systemDb.recordWebhookDeliveryAttempt(attempt)).toBe(true);
        expect(await db.table("webhookDeliveries").get(deliveries[0].id)).toMatchObject({ attempts: 1, status: "delivered", lastStatusCode: 202 });
        const pinned = createOrgPinnedDb(systemDb, ctx.foreignOrganizationId);
        expect(await pinned.table("outboundWebhookSubscriptions").get(subscription.id)).toBeNull();
        expect(await pinned.table("webhookDeliveries").get(deliveries[0].id)).toBeNull();
      });
    });

    describe("help desk ticketing target and ticket claims (#1088)", () => {
      it("sets a target, replaces it, and clears it with the retired registration", async () => {
        const desk = await db.createHelpDesk(ctx.organizationId, { name: "Target Desk" });
        expect(desk.ticketingTarget).toBeNull();

        const salesforce = await db.setTicketingTarget(desk.id, {
          provider: "salesforce",
          connectionId: "conn-sf",
        });
        expect(salesforce.ticketingTarget).toEqual({ provider: "salesforce", connectionId: "conn-sf" });

        const target = {
          provider: "servicenow" as const,
          connectionId: "conn-sn",
          table: "incident",
          requesterEmailField: "u_email",
        };
        await db.setTicketingTarget(desk.id, target);
        expect((await db.getHelpDesk(desk.id))?.ticketingTarget).toEqual(target);

        const cleared = await db.clearTicketingIntegration(desk.id);
        expect(cleared.ticketingTarget).toBeNull();
        expect(cleared.ticketingIntegration).toBeNull();
      });

      it("claims a key once and never repeats an uncertain or failed provider write", async () => {
        const desk = await db.createHelpDesk(ctx.organizationId, { name: "Claim Desk" });
        const channel = await db.createSupportChannel(desk.id, {
          kind: "ticket",
          name: "Open a ticket",
        });
        const input = {
          organizationId: ctx.organizationId,
          idempotencyKey: "escalation/a1/op-1",
          helpDeskId: desk.id,
          channelId: channel.id,
          conversationId: null,
          provider: "salesforce" as const,
        };

        expect(await db.getEscalationTicket(ctx.organizationId, input.idempotencyKey)).toBeNull();
        const first = await db.claimEscalationTicket(input);
        expect(await db.getEscalationTicket(ctx.organizationId, input.idempotencyKey)).toEqual(first.ticket);
        const pinned = createOrgPinnedDb(db, ctx.organizationId);
        expect(await pinned.getEscalationTicket(ctx.foreignOrganizationId, input.idempotencyKey)).toEqual(first.ticket);
        const foreignPinned = createOrgPinnedDb(db, ctx.foreignOrganizationId);
        expect(await foreignPinned.getEscalationTicket(ctx.organizationId, input.idempotencyKey)).toBeNull();
        expect(await db.getEscalationTicket(ctx.foreignOrganizationId, input.idempotencyKey)).toBeNull();
        expect(first.claimed).toBe(true);
        expect(first.ticket).toMatchObject({ status: "pending", ticket: null, conversationId: null });

        // A retry while the first attempt is in flight does not file again.
        const concurrent = await db.claimEscalationTicket(input);
        expect(concurrent).toMatchObject({ claimed: false, ticket: { id: first.ticket.id } });

        const filed = {
          provider: "salesforce" as const,
          id: "500x",
          number: "00001026",
          url: "https://acme.my.salesforce.com/lightning/r/Case/500x/view",
        };
        await db.settleEscalationTicket(first.ticket.id, { status: "filed", ticket: filed });
        const retry = await db.claimEscalationTicket(input);
        expect(retry.claimed).toBe(false);
        expect(retry.ticket).toMatchObject({ status: "filed", ticket: filed });
        expect(await db.getEscalationTicket(ctx.organizationId, input.idempotencyKey)).toMatchObject({ status: "filed", ticket: filed });

        // A provider may have written before the response was lost: never repeat it.
        const other = { ...input, idempotencyKey: "escalation/a1/op-2" };
        const failing = await db.claimEscalationTicket(other);
        await db.settleEscalationTicket(failing.ticket.id, { status: "failed", error: "Salesforce said no" });
        const retaken = await db.claimEscalationTicket(other);
        expect(retaken.claimed).toBe(false);
        expect(retaken.ticket).toMatchObject({ id: failing.ticket.id, status: "failed", error: "Salesforce said no" });

        // A process crash leaves an uncertain claim, not permission to repeat the POST.
        const uncertainInput = { ...input, idempotencyKey: "escalation/a1/op-uncertain" };
        await db.claimEscalationTicket(uncertainInput);
        expect((await db.claimEscalationTicket(uncertainInput)).claimed).toBe(false);

        // Settling only closes a pending claim: a filed row is never rewritten.
        await db.settleEscalationTicket(first.ticket.id, { status: "failed", error: "late" });
        expect((await db.claimEscalationTicket(input)).ticket.status).toBe("filed");
      });
    });

    describe("widget SSO connection (sealed secret, one per org)", () => {
      it("upserts, reads back, validates, redacts to public, and clears", async () => {
        expect(await db.getSsoConnection(ctx.organizationId)).toBeNull();
        expect(await db.getSsoConnectionPublic(ctx.organizationId)).toBeNull();

        const connected = await db.setSsoConnection(ctx.organizationId, {
          provider: "entra",
          config: { clientId: "client-abc", tenantId: "tenant-123" },
          encryptedSecret: "sealed:entra-secret", // pre-sealed by the caller
        });
        expect(connected).toMatchObject({
          organizationId: ctx.organizationId,
          provider: "entra",
          config: { clientId: "client-abc", tenantId: "tenant-123" },
          hasClientSecret: true,
          validationStatus: "unvalidated",
          validatedAt: null,
        });
        expect(connected.id).toBeTruthy();

        const read = await db.getSsoConnection(ctx.organizationId);
        expect(read?.config.clientId).toBe("client-abc");
        expect(read?.hasClientSecret).toBe(true);
        expect(await db.getSsoClientSecret(ctx.organizationId)).toBe(
          "sealed:entra-secret" // stored verbatim; Db never seals
        );

        // Omitting the secret (an identity-claim edit) keeps the stored one.
        await db.setSsoConnection(ctx.organizationId, {
          provider: "entra",
          config: { clientId: "client-abc", tenantId: "tenant-123" },
        });
        expect(await db.getSsoClientSecret(ctx.organizationId)).toBe(
          "sealed:entra-secret"
        );

        // The public projection never carries config or secrets.
        const pub = await db.getSsoConnectionPublic(ctx.organizationId);
        expect(pub).toEqual({ provider: "entra" });

        // Scoped per org: another org sees nothing.
        expect(await db.getSsoConnection(ctx.missingOrganizationId)).toBeNull();
        expect(
          await db.getSsoConnectionPublic(ctx.missingOrganizationId)
        ).toBeNull();

        // Validation status transitions and stamps validatedAt.
        const valid = await db.setSsoConnectionValidation(
          ctx.organizationId,
          "valid"
        );
        expect(valid.validationStatus).toBe("valid");
        expect(valid.validatedAt).toBeTruthy();

        // Re-setting replaces wholesale and resets validation.
        const rotated = await db.setSsoConnection(ctx.organizationId, {
          provider: "entra",
          config: { clientId: "client-xyz", tenantId: "tenant-123" },
          encryptedSecret: "sealed:rotated",
        });
        expect(rotated.config.clientId).toBe("client-xyz");
        expect(await db.getSsoClientSecret(ctx.organizationId)).toBe(
          "sealed:rotated"
        );
        expect(rotated.validationStatus).toBe("unvalidated");
        expect(rotated.validatedAt).toBeNull();
        // Rotation preserves the original first-connected timestamp.
        expect(rotated.connectedAt).toBe(connected.connectedAt);

        await db.clearSsoConnection(ctx.organizationId);
        expect(await db.getSsoConnection(ctx.organizationId)).toBeNull();
      });
    });

    describe("crawler connection (sealed token, one per org and provider)", () => {
      it("upserts, rotates in place, stays in its org, and deletes", async () => {
        expect(
          await db.getCrawlerConnection(ctx.organizationId, "apify")
        ).toBeNull();

        const connected = await db.setCrawlerConnection(ctx.organizationId, {
          provider: "apify",
          encryptedToken: "sealed:apify-token", // pre-sealed by the caller
          tokenHint: "…oken",
          accountId: "acct-1",
        });
        expect(connected).toMatchObject({
          organizationId: ctx.organizationId,
          provider: "apify",
          encryptedToken: "sealed:apify-token",
          tokenHint: "…oken",
          accountId: "acct-1",
        });

        const rotated = await db.setCrawlerConnection(ctx.organizationId, {
          provider: "apify",
          encryptedToken: "sealed:rotated",
          tokenHint: "…ated",
        });
        expect(rotated.id).toBe(connected.id);
        expect(rotated.encryptedToken).toBe("sealed:rotated");
        expect(rotated.accountId).toBe("");
        expect(rotated.createdAt).toBe(connected.createdAt);

        expect(
          await db.getCrawlerConnection(ctx.missingOrganizationId, "apify")
        ).toBeNull();

        await db.deleteCrawlerConnection(ctx.organizationId, "apify");
        expect(
          await db.getCrawlerConnection(ctx.organizationId, "apify")
        ).toBeNull();
      });
    });

    describe("API integration (sealed credential, one per assistant)", () => {
      it("upserts, reads back, keeps the credential across a catalogue edit, and deletes", async () => {
        const assistant = await newAssistant();
        expect(await db.getApiIntegration(assistant.id)).toBeNull();

        const endpoints = [
          {
            id: "e1",
            name: "Ticket comments",
            path: "/tickets/{ticketId}/comments",
            method: "GET" as const,
            purpose: "The comments on one ticket.",
            params: [{ name: "ticketId", in: "path" as const, type: "string" as const }],
            responseKeys: ["items"],
          },
        ];
        const saved = await db.setApiIntegration({
          assistantId: assistant.id,
          organizationId: ctx.organizationId,
          name: "Service desk API",
          baseUrl: "https://api.example.com/v1",
          authType: "bearer",
          encryptedCredential: "sealed:desk-token", // pre-sealed by the caller
          endpoints,
        });
        expect(saved).toMatchObject({
          assistantId: assistant.id,
          organizationId: ctx.organizationId,
          name: "Service desk API",
          baseUrl: "https://api.example.com/v1",
          authType: "bearer",
          // Stored verbatim: this seam never seals and never unseals.
          encryptedCredential: "sealed:desk-token",
          authHeaderName: "",
          authUsername: "",
        });
        expect(saved.endpoints).toEqual(endpoints);

        const read = await db.getApiIntegration(assistant.id);
        expect(read?.encryptedCredential).toBe("sealed:desk-token");
        expect(read?.endpoints[0].path).toBe("/tickets/{ticketId}/comments");

        // Editing the catalogue with no credential field keeps the stored one,
        // so an admin never has to re-enter a secret to add an endpoint.
        const edited = await db.setApiIntegration({
          assistantId: assistant.id,
          organizationId: ctx.organizationId,
          name: "Service desk API",
          baseUrl: "https://api.example.com/v1",
          authType: "bearer",
          endpoints: [
            ...endpoints,
            {
              id: "e2",
              name: "Ticket attachments",
              path: "/tickets/{ticketId}/attachments",
              method: "GET" as const,
              purpose: "The files attached to one ticket.",
            },
          ],
        });
        expect(edited.encryptedCredential).toBe("sealed:desk-token");
        expect(edited.endpoints).toHaveLength(2);
        // One integration per assistant: the upsert replaced, never duplicated.
        expect((await db.getApiIntegration(assistant.id))?.endpoints).toHaveLength(2);

        // An explicit null clears the credential.
        const cleared = await db.setApiIntegration({
          assistantId: assistant.id,
          organizationId: ctx.organizationId,
          name: "Service desk API",
          baseUrl: "https://api.example.com/v1",
          authType: "none",
          encryptedCredential: null,
          endpoints,
        });
        expect(cleared.encryptedCredential).toBeNull();

        await db.deleteApiIntegration(assistant.id);
        expect(await db.getApiIntegration(assistant.id)).toBeNull();
      });
    });

    describe("due goal claims", () => {
      it("claims due active goals once, stamping the lease, and respects the due time", async () => {
        const assistant = await newAssistant();
        const goal = await db.createAssistantGoal(assistant.id, {
          question: "Is the library open on Sundays?",
          expectations: { mustContain: ["Sunday"] },
        });
        const quarantined = await db.createAssistantGoal(assistant.id, {
          question: "Quarantined question",
          expectations: {},
        });
        await db
          .table("assistantGoals")
          .update(quarantined.id, { status: "quarantined" });

        // The claim is cross-org; other fixtures may be due too, filter by id.
        const dueBefore = new Date().toISOString();
        const first = await db.claimDueAssistantGoals({ dueBefore, limit: 1000 });
        const mine = first.find((g) => g.id === goal.id);
        expect(mine).toBeTruthy();
        // Claiming stamps last_run_at (the lease) but keeps the prior result.
        expect(mine?.lastRunAt).toBeTruthy();
        expect(mine?.lastResult).toBeNull();
        expect(mine?.question).toBe("Is the library open on Sundays?");
        // Quarantined goals are never claimed.
        expect(first.some((g) => g.id === quarantined.id)).toBe(false);

        // The stamped lease makes it not-due for the same window: a second
        // tick with the same dueBefore never double-claims.
        const second = await db.claimDueAssistantGoals({ dueBefore, limit: 1000 });
        expect(second.some((g) => g.id === goal.id)).toBe(false);

        // Once the cadence window moves past the lease, it is due again.
        const futureDue = new Date(Date.now() + 60 * 60 * 1000).toISOString();
        const third = await db.claimDueAssistantGoals({
          dueBefore: futureDue,
          limit: 1000,
        });
        expect(third.some((g) => g.id === goal.id)).toBe(true);
        expect(third.some((g) => g.id === quarantined.id)).toBe(false);
      });
    });

    describe("answer verifier claims", () => {
      const pastStale = () => new Date(Date.now() - 15 * 60 * 1000).toISOString();
      const futureStale = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();
      // Guarantees distinct message timestamps for the question lookup.
      const tick = () => new Promise((resolve) => setTimeout(resolve, 10));

      const seedGenerativeAnswer = async () => {
        const assistant = await newAssistant();
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-verifier",
        });
        await db.appendMessage({
          conversationId: conversation.id,
          role: "user",
          content: [{ type: "text", text: "What does parking cost?" }],
        });
        await tick();
        const answer = await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: [
            { type: "text", text: "Parking costs 3â‚¬/day.", action: "search_knowledge" },
          ],
        });
        return { assistant, conversation, answer };
      };

      it("claims a generative answer once, releases, and re-claims stale claims", async () => {
        const { assistant, conversation, answer } = await seedGenerativeAnswer();
        // A verbatim (non-generative) answer is never a candidate.
        const verbatim = await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: [{ type: "text", text: "Fixed greeting." }],
        });
        // Nor is a Basic Interaction courtesy reply (#565): it is generated, but
        // it cites nothing, so there is nothing to grade it against. This
        // exclusion is load-bearing for that feature, not incidental.
        const courtesy = await db.appendMessage({
          conversationId: conversation.id,
          role: "assistant",
          content: [
            { type: "text", text: "Hi! What would you like to know?", action: "basic_reply" },
          ],
        });

        const first = await db.claimUnverifiedAnswers({
          limit: 1000,
          staleBefore: pastStale(),
        });
        const mine = first.find((c) => c.messageId === answer.id);
        expect(mine).toMatchObject({
          conversationId: conversation.id,
          assistantId: assistant.id,
          organizationId: ctx.organizationId,
          question: "What does parking cost?",
        });
        expect(first.some((c) => c.messageId === verbatim.id)).toBe(false);
        expect(first.some((c) => c.messageId === courtesy.id)).toBe(false);

        // The fresh claim blocks a second tick from double-grading.
        const second = await db.claimUnverifiedAnswers({
          limit: 1000,
          staleBefore: pastStale(),
        });
        expect(second.some((c) => c.messageId === answer.id)).toBe(false);

        // Releasing (graded nothing) makes it immediately claimable again.
        await db.releaseAnswerVerifierClaim(answer.id);
        const third = await db.claimUnverifiedAnswers({
          limit: 1000,
          staleBefore: pastStale(),
        });
        expect(third.some((c) => c.messageId === answer.id)).toBe(true);

        // A stale claim (older than staleBefore) is re-claimable, a crashed
        // run retries on the next tick without manual cleanup.
        const fourth = await db.claimUnverifiedAnswers({
          limit: 1000,
          staleBefore: futureStale(),
        });
        expect(fourth.some((c) => c.messageId === answer.id)).toBe(true);
      });

      it("stops returning an answer once its verdict is recorded, even to stale re-claims", async () => {
        const { assistant, answer } = await seedGenerativeAnswer();
        expect(
          await db.recordAnswerVerdict({
            messageId: answer.id,
            organizationId: ctx.organizationId,
            assistantId: assistant.id,
            flowId: null,
            verdict: "pass",
            reason: "grounded",
            modelId: "claude-sonnet-5",
          })
        ).toBe(true);
        const claimed = await db.claimUnverifiedAnswers({
          limit: 1000,
          staleBefore: futureStale(),
        });
        expect(claimed.some((c) => c.messageId === answer.id)).toBe(false);
      });
    });

    describe("compost claims", () => {
      const pastStale = () => new Date(Date.now() - 15 * 60 * 1000).toISOString();
      const future = () => new Date(Date.now() + 60 * 60 * 1000).toISOString();

      const publishedAssistant = async () => {
        const assistant = await newAssistant();
        const flows = await db.listFlows(assistant.id);
        await db.createPublication(
          assistant.id,
          buildPublicationConfig(assistant, flows, [])
        );
        return assistant;
      };

      it("claims a due published assistant once per window; a stale claim is re-claimable", async () => {
        const assistant = await publishedAssistant();
        const unpublished = await newAssistant();

        const dueBefore = new Date().toISOString();
        const first = await db.claimDueCompostAssistants({
          dueBefore,
          staleBefore: pastStale(),
          limit: 1000,
        });
        const mine = first.find((d) => d.assistantId === assistant.id);
        expect(mine).toMatchObject({
          assistantId: assistant.id,
          organizationId: ctx.organizationId,
          lastRunAt: null, // never composted before
        });

        // Second tick in the same window: the fresh claim hides it before any
        // digest or model call.
        const second = await db.claimDueCompostAssistants({
          dueBefore,
          staleBefore: pastStale(),
          limit: 1000,
        });
        expect(second.some((d) => d.assistantId === assistant.id)).toBe(false);

        // A stale claim (crashed run) is re-claimable next window; assistants
        // without a Publication are never claimed at all.
        const third = await db.claimDueCompostAssistants({
          dueBefore: future(),
          staleBefore: future(),
          limit: 1000,
        });
        expect(third.some((d) => d.assistantId === assistant.id)).toBe(true);
        expect(third.some((d) => d.assistantId === unpublished.id)).toBe(false);
      });

      it("treats a recorded run as the window marker and honors the org opt-out", async () => {
        const assistant = await publishedAssistant();
        const beforeRun = new Date().toISOString();
        await db.recordCompostRun({
          assistantId: assistant.id,
          organizationId: ctx.organizationId,
          windowStart: "2026-07-04T00:00:00.000Z",
          windowEnd: "2026-07-11T00:00:00.000Z",
          proposals: 0,
          clean: true,
        });

        // The run postdates dueBefore â†’ not due this window (stale claims
        // ruled out via a future staleBefore, so the run is what gates it).
        const gated = await db.claimDueCompostAssistants({
          dueBefore: beforeRun,
          staleBefore: future(),
          limit: 1000,
        });
        expect(gated.some((d) => d.assistantId === assistant.id)).toBe(false);

        // Once dueBefore passes the run, it is due again and the claim
        // carries the last run timestamp.
        const nextWindow = await db.claimDueCompostAssistants({
          dueBefore: future(),
          staleBefore: future(),
          limit: 1000,
        });
        const due = nextWindow.find((d) => d.assistantId === assistant.id);
        expect(due?.lastRunAt).toBeTruthy();

        // Opted-out organizations are excluded entirely.
        await db.setCompostOptOut(ctx.organizationId, true);
        const optedOut = await db.claimDueCompostAssistants({
          dueBefore: future(),
          staleBefore: future(),
          limit: 1000,
        });
        expect(optedOut.some((d) => d.assistantId === assistant.id)).toBe(false);
        await db.setCompostOptOut(ctx.organizationId, false);
        const optedBackIn = await db.claimDueCompostAssistants({
          dueBefore: future(),
          staleBefore: future(),
          limit: 1000,
        });
        expect(optedBackIn.some((d) => d.assistantId === assistant.id)).toBe(true);
      });
    });

    describe("AI Teammates (#768)", () => {
      const teammates = () => db.table("teammates");
      const newTeammate = (over: Record<string, unknown> = {}) =>
        teammates().insert({
          organizationId: ctx.organizationId,
          ownerId: ctx.userId,
          name: "Nora",
          ...over,
        });

      it("creates one from a name alone, with the shipped defaults", async () => {
        const teammate = await newTeammate();
        expect(teammate.organizationId).toBe(ctx.organizationId);
        expect(teammate.ownerId).toBe(ctx.userId);
        expect(teammate.title).toBe("");
        expect(teammate.roleDescription).toBe("");
        // Visible to the team and searching nothing: the two defaults a Member
        // is most likely to leave alone.
        expect(teammate.visibility).toBe("org");
        expect(teammate.collectionIds).toEqual([]);
        expect(teammate.editorIds).toEqual([]);
        expect(teammate.modelProvider).toBe("anthropic");
        expect(teammate.deletedAt).toBeNull();
      });

      it("keeps the persona, the scope and the editors through a patch", async () => {
        const teammate = await newTeammate({ name: "Draft" });
        const updated = await teammates().update(teammate.id, {
          name: "Nora",
          title: "Support Copywriter",
          roleDescription: "You draft replies from our docs.",
          visibility: "private",
          collectionIds: ["col-a", "col-b"],
          editorIds: ["member-2"],
        });
        expect(updated.name).toBe("Nora");
        expect(updated.collectionIds).toEqual(["col-a", "col-b"]);
        expect(updated.editorIds).toEqual(["member-2"]);
        expect(updated.visibility).toBe("private");
        // A patch that names no scope leaves the stored one alone.
        const again = await teammates().update(teammate.id, { title: "Editor" });
        expect(again.collectionIds).toEqual(["col-a", "col-b"]);
      });

      it("soft-deletes: the row stays, and so do its Conversations", async () => {
        const teammate = await newTeammate();
        const conversation = await db.createConversation({
          teammateId: teammate.id,
          subjectType: "member",
          subjectId: ctx.userId,
          title: "before the tombstone",
        });
        await db.appendMessage({
          conversationId: conversation.id,
          role: "user",
          content: [{ type: "text", text: "hello" }],
        });

        const tombstoned = await teammates().update(teammate.id, {
          deletedAt: new Date().toISOString(),
        });
        expect(tombstoned.deletedAt).toBeTruthy();
        expect(await teammates().get(teammate.id)).not.toBeNull();
        const stored = await db.getConversation(conversation.id);
        expect(stored?.title).toBe("before the tombstone");
        expect(
          (await db.listMessages(conversation.id)).map((m) => m.role)
        ).toEqual(["user"]);
      });

      it("ships with the shipped governance: edit ceiling, no bypass", async () => {
        const teammate = await newTeammate();
        // The two defaults that decide what a brand-new Teammate may do. Both
        // are deliberately the conservative half: it may write inside a domain
        // somebody granted it, and it may not approve its own knowledge edits.
        expect(teammate.actionCeiling).toBe("edit");
        expect(teammate.approvalBypass).toBe(false);
      });

      it("carries the ceiling and the bypass through a governance patch", async () => {
        const teammate = await newTeammate();
        const lowered = await teammates().update(teammate.id, {
          actionCeiling: "member",
        });
        expect(lowered.actionCeiling).toBe("member");
        // Untouched by a patch that does not name it: the bypass is a separate
        // decision from the ceiling, and lowering one must not clear the other.
        expect(lowered.approvalBypass).toBe(false);

        const trusted = await teammates().update(teammate.id, {
          approvalBypass: true,
        });
        expect(trusted.approvalBypass).toBe(true);
        expect(trusted.actionCeiling).toBe("member");
      });

      it("grants: the row is the grant, and revoking deletes it", async () => {
        const grants = () => db.table("teammateGrants");
        const teammate = await newTeammate();
        const granted = await grants().insert({
          organizationId: ctx.organizationId,
          teammateId: teammate.id,
          domain: "improvements",
          grantedBy: ctx.userId,
        });
        expect(granted.domain).toBe("improvements");
        expect(granted.grantedBy).toBe(ctx.userId);

        const held = await grants().list({ teammateId: teammate.id });
        expect(held.map((g) => g.domain)).toEqual(["improvements"]);

        await grants().delete(granted.id);
        expect(await grants().list({ teammateId: teammate.id })).toEqual([]);
      });

      it("grants: a second Teammate's rows are not this one's", async () => {
        const grants = () => db.table("teammateGrants");
        const [mine, theirs] = await Promise.all([
          newTeammate({ name: "Mine" }),
          newTeammate({ name: "Theirs" }),
        ]);
        await grants().insert({
          organizationId: ctx.organizationId,
          teammateId: mine.id,
          domain: "knowledge",
        });
        await grants().insert({
          organizationId: ctx.organizationId,
          teammateId: theirs.id,
          domain: "inbox",
        });
        expect(
          (await grants().list({ teammateId: mine.id })).map((g) => g.domain)
        ).toEqual(["knowledge"]);
        expect(
          (await grants().list({ teammateId: theirs.id })).map((g) => g.domain)
        ).toEqual(["inbox"]);
      });

      it("thread preferences persist triage and cascade with the target", async () => {
        const teammate = await newTeammate();
        const conversation = await db.createConversation({ teammateId: teammate.id, subjectType: "member", subjectId: ctx.userId });
        const table = db.table("threadPreferences");
        const row = await table.insert({ organizationId: ctx.organizationId, userId: ctx.userId, conversationId: conversation.id, channelId: null, action: "archive" });
        expect(await table.get(row.id)).toMatchObject({ conversationId: conversation.id, action: "archive" });
        expect((await table.list({ userId: ctx.userId, conversationId: conversation.id })).map(item => item.id)).toEqual([row.id]);
        await db.deleteConversation(conversation.id);
        expect(await table.get(row.id)).toBeNull();
      });

      it("a chat share reaches the newest message, moves on a refresh and goes with the chat", async () => {
        const teammate = await newTeammate();
        const assistant = await newAssistant();
        const collection = await db.createCollection(assistant.id, { name: "Shared" });
        const source = await db.createSource({ collectionId: collection.id, name: "Handbook", kind: "text" });
        const conversation = await db.createConversation({ teammateId: teammate.id, subjectType: "member", subjectId: ctx.userId });
        const shares = db.table("conversationShares");
        const mine = { organizationId: ctx.organizationId, conversationId: conversation.id, memberId: ctx.userId };
        await expect(shares.insert(mine)).rejects.toThrow(/no messages to share/);

        const say = (role: "user" | "assistant", content: unknown[]) =>
          db.appendMessage({ conversationId: conversation.id, role, content });
        const table = (name: string) => ({ type: "component", action: "search_knowledge", name, props: { rows: [] }, callId: name });
        const cited = (sourceId: string | null) => ({ conceptTitle: "C", collectionName: "K", sourceName: "S", sourceId });
        await say("user", [{ type: "text", text: "Which plan?" }]);
        // One of every `ChatReplyPart`, and one this version does not know.
        const reply = [
          { type: "text", action: "search_knowledge", text: "This one." },
          { type: "clarify", action: "search_knowledge", question: "Which year?" },
          table("table"), table("records_table"), table("filter_table"), table("study_exercise"),
          { type: "sources", action: "search_knowledge", sources: [cited(source.id), cited("gone"), cited(null)] },
          { type: "sources", action: "search_knowledge", sources: [cited("gone")] },
          { type: "action_approval", action: "approval_gate", approvalId: "a", label: "Delete", title: "?", arguments: { secret: 1 }, reason: "x", reversibility: null },
          { type: "teammate_referral", action: "refer_teammate", teammateId: "t", teammateName: "T", reason: "r", summary: "private" },
          { type: "tool_calls", calls: [{ tool: "x", label: "x", ok: true, summary: "private" }] },
          { type: "progress", action: "search_knowledge", text: "Looking" },
          { type: "help_desk", action: "show_button", label: "Help" },
          { type: "follow_ups", action: "follow_up_questions", questions: ["?"] },
          { type: "wait", action: "wait", waitId: null, resumeAt: null, amount: 1, unit: "minutes" },
          { type: "button", action: "show_button", label: "b", buttonType: "external_link", url: "https://example.com" },
          { type: "iframe", action: "iframe", url: "https://example.com" },
          { type: "notification", action: "notification", content: "n" },
          { type: "human_review", action: "human_review", reviewId: "r", title: "t", status: "pending", simulated: true },
          { type: "webhook", action: "http_webhook", subscriptionId: "s", subscribeUrl: "https://example.com", expiresAt: "2030-01-01T00:00:00Z", simulated: true },
          { type: "http_response", action: "respond", status: 200, headers: {}, body: "b" },
          { type: "something_new", text: "private" },
        ];
        await say("assistant", reply);

        const share = await shares.insert(mine);
        await expect(shares.insert(mine)).rejects.toThrow(/duplicate|unique/);
        expect(await db.readSharedChat("not-a-uuid")).toBeNull();
        expect(await db.readSharedChat("7a1f8c80-0000-4000-8000-000000000000")).toBeNull();
        const read = await db.readSharedChat(share.id);
        expect(read).toMatchObject({
          organizationId: ctx.organizationId, memberId: ctx.userId, teammateId: teammate.id, messagesDeletedThrough: null,
          messages: [{ role: "user", omitted: false }, { role: "assistant", omitted: true }],
        });
        expect(Object.keys(read!.messages[1]!).sort()).toEqual(["content", "createdAt", "id", "omitted", "role"]);
        expect(read!.messages[1]!.content).toEqual([
          ...reply.slice(0, 5),
          { type: "sources", action: "search_knowledge", sources: [cited(source.id), cited(null)] },
        ]);

        // Later words stay private until the Member adds them.
        await new Promise((resolve) => setTimeout(resolve, 5));
        await say("user", [{ type: "text", text: "Between us" }]);
        expect((await db.readSharedChat(share.id))?.messages).toHaveLength(2);
        const moved = await shares.update(share.id, {});
        expect(Date.parse(moved.sharedThrough)).toBeGreaterThan(Date.parse(share.sharedThrough));
        expect(moved.id).toBe(share.id);
        expect((await db.readSharedChat(share.id))?.messages).toHaveLength(3);

        await teammates().update(teammate.id, { visibility: "private" });
        expect(await db.readSharedChat(share.id)).toBeNull();
        await teammates().update(teammate.id, { visibility: "org" });
        await db.deleteConversation(conversation.id);
        expect(await shares.get(share.id)).toBeNull();
        expect(await db.readSharedChat(share.id)).toBeNull();
      });

      it("hiding: one Member's roster, and nobody else's", async () => {
        const hidden = () => db.table("teammateRosterHidden");
        const teammate = await newTeammate();
        const row = await hidden().insert({
          organizationId: ctx.organizationId,
          teammateId: teammate.id,
          userId: ctx.userId,
        });
        expect(row.teammateId).toBe(teammate.id);
        expect(row.userId).toBe(ctx.userId);

        expect(
          (await hidden().list({ userId: ctx.userId })).map((r) => r.teammateId)
        ).toEqual([teammate.id]);
        // The Teammate itself is untouched: hiding is a fact about a list.
        expect((await teammates().get(teammate.id))?.deletedAt).toBeNull();

        // Unhiding is a delete, because the row is the whole fact.
        await hidden().delete(row.id);
        expect(await hidden().list({ userId: ctx.userId })).toEqual([]);
      });

      it("hiding: deleting the Teammate takes the hidden rows with it", async () => {
        const hidden = () => db.table("teammateRosterHidden");
        const teammate = await newTeammate();
        await hidden().insert({
          organizationId: ctx.organizationId,
          teammateId: teammate.id,
          userId: ctx.userId,
        });
        await teammates().delete(teammate.id);
        expect(await hidden().list({ teammateId: teammate.id })).toEqual([]);
      });

      it("grants: deleting the Teammate takes its grants with it", async () => {
        const grants = () => db.table("teammateGrants");
        const teammate = await newTeammate();
        await grants().insert({
          organizationId: ctx.organizationId,
          teammateId: teammate.id,
          domain: "improvements",
        });
        // A hard delete, not the soft-delete tombstone: a Teammate row that is
        // gone must not leave capabilities pointing at nothing.
        await teammates().delete(teammate.id);
        expect(await grants().list({ teammateId: teammate.id })).toEqual([]);
      });

      it("owns its Conversations, and they stay out of the Inbox", async () => {
        const assistant = await newAssistant();
        const teammate = await newTeammate();
        const internal = await db.createConversation({
          teammateId: teammate.id,
          subjectType: "member",
          subjectId: ctx.userId,
          title: "internal",
        });
        const customerFacing = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-teammate-case",
          title: "customer",
        });

        expect(internal.assistantId).toBeNull();
        expect(internal.teammateId).toBe(teammate.id);
        expect(customerFacing.teammateId).toBeNull();

        const thread = await db.listTeammateConversations(
          teammate.id,
          ctx.userId
        );
        expect(thread.map((c) => c.id)).toEqual([internal.id]);
        // Another Member's thread with the same Teammate is not this one.
        expect(
          await db.listTeammateConversations(teammate.id, "someone-else")
        ).toEqual([]);

        // Across Teammates: only the named ones, and never the Assistant's.
        const other = await newTeammate();
        const elsewhere = await db.createConversation({
          teammateId: other.id,
          subjectType: "member",
          subjectId: ctx.userId,
          title: "elsewhere",
        });
        const across = await db.listMemberTeammateConversations(
          [teammate.id, other.id],
          ctx.userId
        );
        expect(across.map((c) => c.id).sort()).toEqual(
          [internal.id, elsewhere.id].sort()
        );
        expect(
          (await db.listMemberTeammateConversations([other.id], ctx.userId)).map(
            (c) => c.id
          )
        ).toEqual([elsewhere.id]);
        expect(await db.listMemberTeammateConversations([], ctx.userId)).toEqual([]);

        // The Inbox is the customer queue: internal chat never joins it.
        const inbox = (
          await db.getInboxPage(ctx.organizationId, { limit: 100 })
        ).conversations;
        expect(inbox.map((c) => c.id)).toContain(customerFacing.id);
        expect(inbox.map((c) => c.id)).not.toContain(internal.id);
        expect("listInboxConversations" in db).toBe(false);
      });

      it("searches exactly the Collections in the Knowledge Scope", async () => {
        const assistant = await newAssistant();
        const seedCollection = async (name: string, content: string) => {
          const collection = await db.createCollection(assistant.id, { name });
          const source = await db.createSource({
            collectionId: collection.id,
            name: `${name} source`,
            kind: "text",
          });
          const concept = await db.createConcept({
            collectionId: collection.id,
            sourceId: source.id,
            path: `${name}/topic.md`,
            frontmatter: { type: "Note", title: name },
            body: content,
          });
          await db.saveChunks([
            {
              conceptId: concept.id,
              collectionId: collection.id,
              sourceId: source.id,
              content,
              embedding: null,
            },
          ]);
          return collection;
        };
        const inScope = await seedCollection(
          "Scoped",
          "Refunds are processed within five working days."
        );
        const outOfScope = await seedCollection(
          "Unscoped",
          "Refunds require a manager signature."
        );

        const hits = await db.searchCollectionChunks(
          ctx.organizationId,
          [inScope.id],
          { embedding: null, text: "how long do refunds take" }
        );
        expect(hits.length).toBeGreaterThan(0);
        expect(hits.every((h) => h.collectionId === inScope.id)).toBe(true);
        expect(hits[0].conceptTitle).toBe("Scoped");
        // The citation resolves to a Concept and its Source, exactly like an
        // Assistant search (ADR-0002).
        expect(hits[0].sourceName).toBe("Scoped source");

        // An empty scope is "nothing", never "everything".
        expect(
          await db.searchCollectionChunks(ctx.organizationId, [], {
            embedding: null,
            text: "refunds",
          })
        ).toEqual([]);
        // Another Organization asking for this Collection gets nothing.
        expect(
          await db.searchCollectionChunks(
            ctx.missingOrganizationId,
            [inScope.id, outOfScope.id],
            { embedding: null, text: "refunds" }
          )
        ).toEqual([]);
      });

      it("searches exactly the Library items in the Knowledge Scope", async () => {
        const assistant = await newAssistant();
        // Both items in ONE Collection, which is the case the Collection-scoped
        // search cannot express: picking a file must not drag its neighbours in.
        const collection = await db.createCollection(assistant.id, {
          name: "Handbook",
        });
        const seedSource = async (name: string, content: string) => {
          const source = await db.createSource({
            collectionId: collection.id,
            name,
            kind: "text",
          });
          const concept = await db.createConcept({
            collectionId: collection.id,
            sourceId: source.id,
            path: `${name}/topic.md`,
            frontmatter: { type: "Note", title: name },
            body: content,
          });
          await db.saveChunks([
            {
              conceptId: concept.id,
              collectionId: collection.id,
              sourceId: source.id,
              content,
              embedding: null,
            },
          ]);
          return source;
        };
        const picked = await seedSource(
          "Refund policy",
          "Refunds are processed within five working days."
        );
        const neighbour = await seedSource(
          "Escalation policy",
          "Refunds above ten thousand need a manager signature."
        );

        const hits = await db.searchSourceChunks(
          ctx.organizationId,
          [picked.id],
          { embedding: null, text: "how long do refunds take" }
        );
        expect(hits.length).toBeGreaterThan(0);
        expect(hits.every((h) => h.sourceId === picked.id)).toBe(true);
        expect(hits.some((h) => h.sourceId === neighbour.id)).toBe(false);
        // The citation resolves to a Concept and its Source, exactly like the
        // other two searches (ADR-0002).
        expect(hits[0].conceptTitle).toBe("Refund policy");
        expect(hits[0].sourceName).toBe("Refund policy");
        expect(hits[0].collectionId).toBe(collection.id);
        // A Teammate cites the file, it never hands out a signed original.
        expect(hits[0].directAccess).toBe(false);

        // An empty scope is "nothing", never "everything".
        expect(
          await db.searchSourceChunks(ctx.organizationId, [], {
            embedding: null,
            text: "refunds",
          })
        ).toEqual([]);
        // Another Organization asking for these Sources gets nothing: tenancy
        // reaches a Source through its Collection, not through the caller.
        expect(
          await db.searchSourceChunks(
            ctx.missingOrganizationId,
            [picked.id, neighbour.id],
            { embedding: null, text: "refunds" }
          )
        ).toEqual([]);
      });
    });

    describe("Teammate channels (#778)", () => {
      const channels = () => db.table("teammateChannels");
      const seats = () => db.table("teammateChannelParticipants");
      const newChannel = (over: Record<string, unknown> = {}) =>
        channels().insert({
          organizationId: ctx.organizationId,
          name: "Launch week",
          createdBy: ctx.userId,
          ...over,
        });
      const newTeammateFor = (name = "Sam") =>
        db.table("teammates").insert({
          organizationId: ctx.organizationId,
          ownerId: ctx.userId,
          name,
        });
      /** The creator's own seat: the first thing every real channel gets. */
      const seatMember = (channelId: string, userId = ctx.userId) =>
        seats().insert({
          organizationId: ctx.organizationId,
          channelId,
          userId,
          addedBy: ctx.userId,
        });

      it("creates one from a name, bound to no Project", async () => {
        const channel = await newChannel();
        expect(channel.organizationId).toBe(ctx.organizationId);
        expect(channel.name).toBe("Launch week");
        expect(channel.createdBy).toBe(ctx.userId);
        expect(channel.projectId).toBeNull();
      });

      it("seats Members and Teammates in one roster, in the order added", async () => {
        const channel = await newChannel();
        const teammate = await newTeammateFor();
        const member = await seatMember(channel.id);
        // Distinct created_at timestamps in every adapter: pglite's clock
        // ticks in milliseconds, so back-to-back seats can tie.
        await new Promise((resolve) => setTimeout(resolve, 5));
        const agent = await seats().insert({
          organizationId: ctx.organizationId,
          channelId: channel.id,
          teammateId: teammate.id,
          addedBy: ctx.userId,
        });
        expect(member.teammateId).toBeNull();
        expect(member.lastReadAt).toBeNull();
        expect(agent.userId).toBeNull();

        const roster = await seats().list({ channelId: channel.id });
        expect(roster.map((row) => row.id)).toEqual([member.id, agent.id]);
      });

      it("moves a Member's own read marker and nothing else", async () => {
        const channel = await newChannel();
        const seat = await seatMember(channel.id);
        const marked = await seats().update(seat.id, {
          lastReadAt: "2026-08-24T10:00:00.000Z",
        });
        expect(marked.lastReadAt).toBe("2026-08-24T10:00:00.000Z");
        expect(marked.userId).toBe(ctx.userId);
      });

      it("reads the transcript back in the order it was written", async () => {
        const channel = await newChannel();
        await seatMember(channel.id);
        const teammate = await newTeammateFor();
        const opening = await db.appendChannelMessage({
          organizationId: ctx.organizationId,
          channelId: channel.id,
          authorType: "member",
          authorUserId: ctx.userId,
          content: [{ type: "text", text: "@Sam what broke?" }],
          mentions: [teammate.id],
        });
        // Written in the same millisecond as the reply on a fast machine: the
        // per-channel order is what the contract promises, not the clock.
        const reply = await db.appendChannelMessage({
          organizationId: ctx.organizationId,
          channelId: channel.id,
          authorType: "teammate",
          authorTeammateId: teammate.id,
          content: [{ type: "text", text: "The crawl did." }],
          chainId: opening.id,
        });
        const marker = await db.appendChannelMessage({
          organizationId: ctx.organizationId,
          channelId: channel.id,
          authorType: "system",
          content: [{ type: "text", text: "Chain cap reached" }],
          chainId: opening.id,
        });

        expect(opening.chainId).toBeNull();
        expect(opening.mentions).toEqual([teammate.id]);
        expect(reply.authorUserId).toBeNull();
        expect(marker.authorTeammateId).toBeNull();

        const transcript = await db.listChannelMessages(channel.id);
        expect(transcript.map((m) => m.id)).toEqual([
          opening.id,
          reply.id,
          marker.id,
        ]);
        // The roster sorts by activity, so the channel row moved with it.
        const moved = await channels().get(channel.id);
        expect(moved!.updatedAt >= channel.updatedAt).toBe(true);
      });

      it("merges independent harness states without losing another Teammate's snapshot", async () => {
        const channel = await newChannel({ name: "Harness state" });
        expect(await systemDb.mergeChannelRuntimeState({ organizationId: ctx.organizationId, channelId: channel.id, patch: { "agui:one": { count: 1 } } })).toBe(true);
        expect(await systemDb.mergeChannelRuntimeState({ organizationId: ctx.organizationId, channelId: channel.id, patch: { "agui:two": { count: 2 } } })).toBe(true);
        expect(await systemDb.mergeChannelRuntimeState({ organizationId: ctx.foreignOrganizationId, channelId: channel.id, patch: { "agui:one": "stolen" } })).toBe(false);
        expect((await channels().get(channel.id))?.runtimeState).toEqual({ "agui:one": { count: 1 }, "agui:two": { count: 2 } });
      });

      it("reads one bounded transcript tail for each requested Channel", async () => {
        const first = await newChannel({ name: "First" });
        const second = await newChannel({ name: "Second" });
        for (const [channel, prefix] of [
          [first, "a"],
          [second, "b"],
        ] as const) {
          for (let index = 0; index < 3; index += 1) {
            await db.appendChannelMessage({
              organizationId: ctx.organizationId,
              channelId: channel.id,
              authorType: "member",
              authorUserId: ctx.userId,
              content: [{ type: "text", text: `${prefix}${index}` }],
            });
          }
        }

        const windows = await db.listChannelMessageWindows(
          [first.id, second.id],
          2,
        );
        expect(
          windows.map((message) => [message.channelId, message.content]),
        ).toEqual([
          [
            first.id,
            [{ type: "text", text: "a1" }],
          ],
          [
            first.id,
            [{ type: "text", text: "a2" }],
          ],
          [
            second.id,
            [{ type: "text", text: "b1" }],
          ],
          [
            second.id,
            [{ type: "text", text: "b2" }],
          ],
        ]);
      });

      it("reads the last N messages, not the first N", async () => {
        const channel = await newChannel({ name: "Long" });
        await seatMember(channel.id);
        const written = [];
        for (const text of ["one", "two", "three"]) {
          written.push(
            await db.appendChannelMessage({
              organizationId: ctx.organizationId,
              channelId: channel.id,
              authorType: "member",
              authorUserId: ctx.userId,
              content: [{ type: "text", text }],
            })
          );
        }
        const tail = await db.listChannelMessages(channel.id, 2);
        expect(tail.map((m) => m.id)).toEqual([written[1].id, written[2].id]);
      });

      it("reads exactly one chain, which is how the caps are counted", async () => {
        const channel = await newChannel({ name: "Two chains" });
        await seatMember(channel.id);
        const teammate = await newTeammateFor();
        const first = await db.appendChannelMessage({
          organizationId: ctx.organizationId,
          channelId: channel.id,
          authorType: "member",
          authorUserId: ctx.userId,
          content: [{ type: "text", text: "first" }],
        });
        const firstReply = await db.appendChannelMessage({
          organizationId: ctx.organizationId,
          channelId: channel.id,
          authorType: "teammate",
          authorTeammateId: teammate.id,
          content: [{ type: "text", text: "answering the first" }],
          chainId: first.id,
        });
        const second = await db.appendChannelMessage({
          organizationId: ctx.organizationId,
          channelId: channel.id,
          authorType: "member",
          authorUserId: ctx.userId,
          content: [{ type: "text", text: "second" }],
        });
        await db.appendChannelMessage({
          organizationId: ctx.organizationId,
          channelId: channel.id,
          authorType: "teammate",
          authorTeammateId: teammate.id,
          content: [{ type: "text", text: "answering the second" }],
          chainId: second.id,
        });

        const chain = await db.listChannelChainMessages(channel.id, first.id);
        expect(chain.map((m) => m.id)).toEqual([firstReply.id]);
      });

      it("deleting the channel takes its roster and its transcript", async () => {
        const channel = await newChannel({ name: "Doomed" });
        const seat = await seatMember(channel.id);
        await db.appendChannelMessage({
          organizationId: ctx.organizationId,
          channelId: channel.id,
          authorType: "member",
          authorUserId: ctx.userId,
          content: [{ type: "text", text: "hello" }],
        });

        await channels().delete(channel.id);
        expect(await seats().get(seat.id)).toBeNull();
        expect(await db.listChannelMessages(channel.id)).toEqual([]);
      });

      it("deleting a Teammate takes its seat and leaves the thread's history", async () => {
        const channel = await newChannel({ name: "Survivors" });
        await seatMember(channel.id);
        const teammate = await newTeammateFor("Gone");
        const seat = await seats().insert({
          organizationId: ctx.organizationId,
          channelId: channel.id,
          teammateId: teammate.id,
        });
        const said = await db.appendChannelMessage({
          organizationId: ctx.organizationId,
          channelId: channel.id,
          authorType: "teammate",
          authorTeammateId: teammate.id,
          content: [{ type: "text", text: "I was here" }],
        });

        await db.table("teammates").delete(teammate.id);
        expect(await seats().get(seat.id)).toBeNull();
        const transcript = await db.listChannelMessages(channel.id);
        const kept = transcript.find((m) => m.id === said.id);
        // The message stays, the author reference does not: a hard delete must
        // not rewrite what the channel said.
        expect(kept).toBeDefined();
        expect(kept!.authorTeammateId).toBeNull();
      });

      it("deleting the bound Project unbinds the channel instead of deleting it", async () => {
        const project = await db.table("projects").insert({
          organizationId: ctx.organizationId,
          name: "Migration",
          key: projectKey(),
        });
        const channel = await newChannel({
          name: "Bound",
          projectId: project.id,
        });
        expect(channel.projectId).toBe(project.id);

        await db.table("projects").delete(project.id);
        const after = await channels().get(channel.id);
        expect(after).not.toBeNull();
        expect(after!.projectId).toBeNull();
      });
    });

    describe("work management (#1061)", () => {
      const newProject = (name = "Website") =>
        db.table("projects").insert({
          organizationId: ctx.organizationId,
          name,
          key: projectKey(),
          createdBy: ctx.userId,
        });
      const newTask = async (projectId: string, over: Record<string, unknown> = {}) =>
        db.table("tasks").insert({
          organizationId: ctx.organizationId,
          projectId,
          seq: await db.nextTaskSeq(projectId),
          title: "Write the brief",
          rank: "V",
          createdBy: ctx.userId,
          ...over,
        });

      it("gives a new Project the work defaults", async () => {
        const project = await newProject();
        expect(project).toMatchObject({
          status: "active",
          visibility: "organization",
          color: "gray",
          icon: "folder",
          leadId: null,
          startDate: null,
          dueDate: null,
        });
        expect(project.key).toMatch(/^[A-Z][A-Z0-9]{1,4}$/);
      });

      it("numbers Tasks per Project", async () => {
        const a = await newProject("Alpha");
        const b = await newProject("Beta");
        expect(await db.nextTaskSeq(a.id)).toBe(1);
        expect(await db.nextTaskSeq(a.id)).toBe(2);
        expect(await db.nextTaskSeq(b.id)).toBe(1);
      });

      it("creates a Task with its defaults and orders by rank", async () => {
        const project = await newProject();
        const late = await newTask(project.id, { rank: "x" });
        const early = await newTask(project.id, { rank: "M", priority: "urgent" });
        expect(late).toMatchObject({
          status: "to_do",
          priority: "none",
          parentId: null,
          assigneeMemberId: null,
          completedAt: null,
          archivedAt: null,
          description: "",
        });
        const listed = await db
          .table("tasks")
          .list({ projectId: project.id }, { orderBy: "rank", ascending: true });
        expect(listed.map((t) => t.id)).toEqual([early.id, late.id]);
      });

      it("keeps the Conversation a Task came from, until that Conversation is deleted", async () => {
        const project = await newProject();
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Task source" });
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "v-task",
          title: "Refund",
        });
        const task = await newTask(project.id, { conversationId: conversation.id });
        expect(task.conversationId).toBe(conversation.id);
        expect((await newTask(project.id, { rank: "W" })).conversationId).toBeNull();
        expect((await db.table("tasks").list({ conversationId: conversation.id })).map((t) => t.id)).toEqual([task.id]);
        await expect(newTask(project.id, { rank: "X", conversationId: "missing" })).rejects.toThrow();
        await db.deleteConversation(conversation.id);
        expect(await db.table("tasks").get(task.id)).toMatchObject({ title: task.title, conversationId: null });
      });

      it("deleting a Task takes its subtasks, comments, reactions and links, and detaches activity", async () => {
        const project = await newProject();
        const parent = await newTask(project.id);
        const child = await newTask(project.id, { parentId: parent.id, rank: "W" });
        const label = await db.table("taskLabels").insert({
          organizationId: ctx.organizationId,
          name: `Bug ${projectKey()}`,
          color: "red",
        });
        await db.table("taskLabelLinks").insert({
          organizationId: ctx.organizationId,
          projectId: project.id,
          taskId: parent.id,
          labelId: label.id,
        });
        const comment = await db.table("taskComments").insert({
          organizationId: ctx.organizationId,
          projectId: project.id,
          taskId: parent.id,
          authorMemberId: ctx.userId,
          body: `Looks good, ${mentionToken("Me", ctx.userId)}`,
          // A list the body does not back is replaced by the body's own.
          mentions: ["00000000-0000-4000-8000-000000000000"],
        });
        expect(comment.mentions).toEqual([ctx.userId]);
        await db.table("taskCommentReactions").insert({
          organizationId: ctx.organizationId,
          projectId: project.id,
          commentId: comment.id,
          userId: ctx.userId,
          emoji: "👍",
        });
        const entry = await (systemDb ?? db).table("workActivity").insert({
          organizationId: ctx.organizationId,
          projectId: project.id,
          taskId: parent.id,
          actorMemberId: ctx.userId,
          verb: "task.created",
          data: { taskKey: `${project.key}-1`, taskTitle: parent.title },
        });

        await db.table("tasks").delete(parent.id);

        expect(await db.table("tasks").get(child.id)).toBeNull();
        expect(await db.table("taskComments").list({ taskId: parent.id })).toEqual([]);
        expect(await db.table("taskCommentReactions").list({ commentId: comment.id })).toEqual([]);
        expect(await db.table("taskLabelLinks").list({ taskId: parent.id })).toEqual([]);
        const activity = await db.table("workActivity").get(entry.id);
        expect(activity).toMatchObject({ taskId: null, data: { taskTitle: parent.title } });
        // The label itself is the Organization's and stays.
        expect(await db.table("taskLabels").get(label.id)).not.toBeNull();
      });

      it("a subtask is refused in another Project than its parent's, and moves after it", async () => {
        const from = await newProject("From");
        const to = await newProject("To");
        const parent = await newTask(from.id);
        const child = await newTask(from.id, { parentId: parent.id });
        // Written first, the subtask would sit in a Project its parent is not in.
        await expect(
          db.table("tasks").update(child.id, { projectId: to.id, seq: await db.nextTaskSeq(to.id) })
        ).rejects.toThrow();
        await db.table("tasks").update(parent.id, { projectId: to.id, seq: await db.nextTaskSeq(to.id) });
        const moved = await db.table("tasks").update(child.id, { projectId: to.id, seq: await db.nextTaskSeq(to.id) });
        expect(moved.projectId).toBe(to.id);
      });

      it("a list with no limit returns every row, past PostgREST's row cap", async () => {
        const project = await newProject("Busy");
        const writer = systemDb ?? db;
        for (let i = 0; i < 1001; i += 1) {
          await writer.table("workActivity").insert({
            organizationId: ctx.organizationId,
            projectId: project.id,
            verb: "task.created",
            data: { taskKey: `${project.key}-${i}`, taskTitle: `Task ${i}` },
          });
        }
        const rows = await writer.table("workActivity").list({ projectId: project.id });
        expect(rows).toHaveLength(1001);
        expect(new Set(rows.map((row) => row.id)).size).toBe(1001);
      });

      it("moving a Task carries its children to the new Project", async () => {
        const from = await newProject("From");
        const to = await newProject("To");
        const task = await newTask(from.id);
        const label = await db.table("taskLabels").insert({
          organizationId: ctx.organizationId,
          name: `Move ${projectKey()}`,
        });
        await db.table("taskLabelLinks").insert({
          organizationId: ctx.organizationId,
          projectId: from.id,
          taskId: task.id,
          labelId: label.id,
        });
        await db.table("taskComments").insert({
          organizationId: ctx.organizationId,
          projectId: from.id,
          taskId: task.id,
          authorMemberId: ctx.userId,
          body: "Moving",
          mentions: [],
        });
        await db.table("tasks").update(task.id, {
          projectId: to.id,
          seq: await db.nextTaskSeq(to.id),
        });
        const links = await db.table("taskLabelLinks").list({ taskId: task.id });
        const comments = await db.table("taskComments").list({ taskId: task.id });
        expect(links.map((l) => l.projectId)).toEqual([to.id]);
        expect(comments.map((c) => c.projectId)).toEqual([to.id]);
      });

      it("deleting a Project deletes its work and detaches its Improvements", async () => {
        const project = await newProject();
        const task = await newTask(project.id);
        await db.table("projectMilestones").insert({
          organizationId: ctx.organizationId,
          projectId: project.id,
          name: "Beta",
          date: "2026-11-01",
        });
        await db.table("savedViews").insert({
          organizationId: ctx.organizationId,
          projectId: project.id,
          name: "Urgent",
          layout: "list",
          query: { filters: [], sort: { field: "manual", direction: "asc" }, group: "status", text: "" },
          createdBy: ctx.userId,
        });
        await db.table("workFavorites").insert({
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          taskId: task.id,
        });
        await db.table("projects").delete(project.id);
        expect(await db.table("tasks").get(task.id)).toBeNull();
        expect(await db.table("projectMilestones").list({ projectId: project.id })).toEqual([]);
        expect(await db.table("savedViews").list({ projectId: project.id })).toEqual([]);
        expect(await db.table("workFavorites").list({ taskId: task.id })).toEqual([]);
      });

      it("deleting a label removes it from every Task", async () => {
        const project = await newProject();
        const task = await newTask(project.id);
        const label = await db.table("taskLabels").insert({
          organizationId: ctx.organizationId,
          name: `Gone ${projectKey()}`,
        });
        await db.table("taskLabelLinks").insert({
          organizationId: ctx.organizationId,
          projectId: project.id,
          taskId: task.id,
          labelId: label.id,
        });
        await db.table("taskLabels").delete(label.id);
        expect(await db.table("taskLabelLinks").list({ taskId: task.id })).toEqual([]);
      });

      it("keeps a file on its Project and drops it with its Task or its Project", async () => {
        const project = await newProject();
        const task = await newTask(project.id);
        const file = (name: string, taskId: string | null) =>
          db.table("projectFiles").insert({
            organizationId: ctx.organizationId,
            projectId: project.id,
            taskId,
            name,
            storagePath: `org/${ctx.organizationId}/projects/${project.id}/${name}-${projectKey()}`,
            contentType: "application/pdf",
            sizeBytes: 1024,
            uploadedBy: ctx.userId,
          });
        const attached = await file("brief.pdf", task.id);
        const loose = await file("plan.pdf", null);
        expect(attached).toMatchObject({ taskId: task.id, name: "brief.pdf", sizeBytes: 1024 });
        expect((await db.table("projectFiles").list({ projectId: project.id })).map((f) => f.id).sort()).toEqual(
          [attached.id, loose.id].sort()
        );
        const renamed = await db.table("projectFiles").update(loose.id, { name: "Plan v2.pdf" });
        expect(renamed.name).toBe("Plan v2.pdf");
        await db.table("tasks").delete(task.id);
        expect(await db.table("projectFiles").get(attached.id)).toBeNull();
        await db.table("projects").delete(project.id);
        expect(await db.table("projectFiles").get(loose.id)).toBeNull();
      });

      it("keeps a Meeting's transcript apart, and its Tasks when the Meeting goes", async () => {
        const project = await newProject();
        const task = await newTask(project.id);
        expect(task.meetingId).toBeNull();
        const meeting = await db.table("projectMeetings").insert({
          organizationId: ctx.organizationId,
          projectId: project.id,
          title: "Kickoff",
          metOn: "2026-12-01",
          attendeeIds: [ctx.userId],
          createdBy: ctx.userId,
        });
        expect(meeting).toMatchObject({
          metOn: expect.stringMatching(/^2026-12-01/), attendeeIds: [ctx.userId], guests: "", summary: "", decisions: [], notesModel: null,
        });
        const changed = await db
          .table("projectMeetings")
          .update(meeting.id, { summary: "We agreed.", decisions: ["One, with a comma", 'Two "quoted"'], notesModel: "m-1" });
        expect(changed).toMatchObject({ decisions: ["One, with a comma", 'Two "quoted"'], notesModel: "m-1" });
        const transcript = await db.table("meetingTranscripts").insert({
          organizationId: ctx.organizationId, projectId: project.id, meetingId: meeting.id, body: "Ana: hello",
        });
        const { id: _id, createdAt: _createdAt, updatedAt: _updatedAt, ...copy } = task;
        const linked = await db.table("tasks").insert({
          ...copy, seq: await db.nextTaskSeq(project.id), meetingId: meeting.id,
        });
        expect((await db.table("tasks").list({ meetingId: meeting.id })).map((row) => row.id)).toEqual([linked.id]);

        await db.table("projectMeetings").delete(meeting.id);
        expect(await db.table("meetingTranscripts").get(transcript.id)).toBeNull();
        expect((await db.table("tasks").get(linked.id))?.meetingId).toBeNull();
      });

      it("deletes a transcript with the retention window and keeps its Meeting", async () => {
        const project = await newProject();
        const writer = systemDb ?? db;
        const meeting = await db.table("projectMeetings").insert({
          organizationId: ctx.organizationId, projectId: project.id, title: "Old one", metOn: "2020-01-01", createdBy: ctx.userId,
        });
        const transcript = await db.table("meetingTranscripts").insert({
          organizationId: ctx.organizationId, projectId: project.id, meetingId: meeting.id, body: "first",
        });
        // The window counts from the day the text was added, not from the meeting.
        await writer.deleteExpiredWorkActivity(ctx.organizationId, new Date(Date.now() - 60_000).toISOString());
        expect(await db.table("meetingTranscripts").get(transcript.id)).not.toBeNull();
        await db.table("meetingTranscripts").update(transcript.id, { body: "second", createdAt: "2020-01-02T00:00:00.000Z" });
        await writer.deleteExpiredWorkActivity(ctx.organizationId, "2021-01-01T00:00:00.000Z");
        expect(await db.table("meetingTranscripts").get(transcript.id)).toBeNull();
        expect(await db.table("projectMeetings").get(meeting.id)).not.toBeNull();
      });

      it("marks a notification read", async () => {
        const project = await newProject();
        const task = await newTask(project.id);
        const writer = systemDb ?? db;
        const notification = await writer.table("memberNotifications").insert({
          organizationId: ctx.organizationId,
          recipientId: ctx.userId,
          kind: "assigned",
          projectId: project.id,
          taskId: task.id,
        });
        expect(notification.readAt).toBeNull();
        const readAt = new Date().toISOString();
        const read = await db.table("memberNotifications").update(notification.id, { readAt });
        expect(read.readAt).not.toBeNull();
      });

      it("purges notifications older than the cutoff, a bounded batch at a time", async () => {
        const project = await newProject();
        const task = await newTask(project.id);
        const writer = systemDb ?? db;
        const notify = () =>
          writer.table("memberNotifications").insert({
            organizationId: ctx.organizationId,
            recipientId: ctx.userId,
            kind: "assigned",
            projectId: project.id,
            taskId: task.id,
          });
        await notify();
        await notify();
        // A past cutoff leaves everything; a future one takes at most the limit.
        expect(await writer.purgeExpiredMemberNotifications("2000-01-01T00:00:00.000Z")).toBe(0);
        const future = new Date(Date.now() + 60_000).toISOString();
        expect(await writer.purgeExpiredMemberNotifications(future, 1)).toBe(1);
        expect(await writer.purgeExpiredMemberNotifications(future)).toBeGreaterThanOrEqual(1);
        expect(await db.table("memberNotifications").list({ taskId: task.id })).toEqual([]);
      });

      it("hard-deletes comments deleted before the cutoff and leaves live ones", async () => {
        const project = await newProject();
        const task = await newTask(project.id);
        const writer = systemDb ?? db;
        const comment = (body: string) =>
          db.table("taskComments").insert({
            organizationId: ctx.organizationId,
            projectId: project.id,
            taskId: task.id,
            authorMemberId: ctx.userId,
            body,
            mentions: [],
          });
        const gone = await comment("deleted");
        const kept = await comment("live");
        await db.table("taskComments").update(gone.id, { deletedAt: new Date(Date.now() - 1000).toISOString() });
        expect(await writer.purgeDeletedTaskComments("2000-01-01T00:00:00.000Z")).toBe(0);
        const future = new Date(Date.now() + 60_000).toISOString();
        expect(await writer.purgeDeletedTaskComments(future)).toBe(1);
        expect(await db.table("taskComments").get(gone.id)).toBeNull();
        expect(await db.table("taskComments").get(kept.id)).not.toBeNull();
      });

      it("deletes one organization's Work Activity before the cutoff", async () => {
        const project = await newProject();
        const writer = systemDb ?? db;
        await writer.table("workActivity").insert({
          organizationId: ctx.organizationId,
          projectId: project.id,
          verb: "project.updated",
        });
        expect(await writer.deleteExpiredWorkActivity(ctx.organizationId, "2000-01-01T00:00:00.000Z")).toBe(0);
        const future = new Date(Date.now() + 60_000).toISOString();
        expect(await writer.deleteExpiredWorkActivity(ctx.organizationId, future)).toBeGreaterThanOrEqual(1);
        expect(await writer.table("workActivity").list({ projectId: project.id })).toEqual([]);
      });

      it("raises one notice per Alert, stamps its channels, and reads it when the Alert is resolved", async () => {
        const writer = systemDb ?? db;
        const sourceKey = `test:${shortId()}`;
        const alert = await writer.raiseAlert(ctx.organizationId, { type: "system", title: "Broken", detail: "", sourceKey });
        const notices = async (alertId: string) =>
          (await db.table("memberNotifications").list({ recipientId: ctx.userId, kind: "alert_raised" })).filter(
            (row) => row.kind === "alert_raised" && row.alertId === alertId
          );
        const [row] = await notices(alert.id);
        expect(row).toMatchObject({ event: "alerts", inApp: true, emailDueAt: null, emailedAt: null, readAt: null });
        await writer.raiseAlert(ctx.organizationId, { type: "system", title: "Still broken", detail: "", sourceKey });
        expect(await notices(alert.id)).toHaveLength(1);
        await writer.resolveAlertsByKey(ctx.organizationId, sourceKey);
        expect((await notices(alert.id))[0]?.readAt).not.toBeNull();
        // It flaps: the same key raises no second notice within a day.
        const again = await writer.raiseAlert(ctx.organizationId, { type: "system", title: "Broken", detail: "", sourceKey });
        expect(again.id).not.toBe(alert.id);
        expect(await notices(again.id)).toEqual([]);
      });

      it("queues the first email at once and the rest of the window in one more", async () => {
        const project = await newProject();
        const task = await newTask(project.id);
        const writer = systemDb ?? db;
        const notify = (kind: "assigned" | "commented") =>
          writer.table("memberNotifications").insert({
            organizationId: ctx.organizationId, recipientId: ctx.userId, kind, projectId: project.id, taskId: task.id,
          });
        expect((await notify("commented")).emailDueAt).toBeNull();
        const rows = [await notify("assigned"), await notify("assigned"), await notify("assigned")];
        expect(rows.every((row) => row.event === "task_assigned" && row.emailDueAt)).toBe(true);
        const slot = Math.floor(Date.parse(rows[0]!.emailDueAt!) / 900_000);
        const id = `member-mail:${ctx.organizationId}:${ctx.userId}:${slot}`;
        // A create under a known id answers with the row already there.
        const queued = (jobId: string) =>
          writer.createBackgroundJob({ id: jobId, organizationId: ctx.organizationId, kind: "deliver_member_mail", payload: {} });
        expect(await queued(`${id}:first`)).toMatchObject({
          kind: "deliver_member_mail", payload: { memberId: ctx.userId }, maxAttempts: 5,
        });
        expect(Date.parse((await queued(`${id}:rest`)).nextRunAt)).toBe((slot + 1) * 900_000 + 60_000);
        const at = new Date().toISOString();
        await writer.markMemberNotificationsEmailed(rows.map((row) => row.id), at);
        expect((await db.table("memberNotifications").get(rows[0]!.id))?.emailedAt).not.toBeNull();
      });

      it("warns about a response clock once, then that it is late, and reads both when it ends", async () => {
        const writer = systemDb ?? db;
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Clock notices" });
        const conversation = await writer.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: "v-clock" });
        await db.triageConversations({ ids: [conversation.id], patch: { assigneeId: ctx.userId }, actorId: ctx.userId });
        await writer.startResponseTargets([
          { organizationId: ctx.organizationId, conversationId: conversation.id, helpDeskId: null, kind: "solve",
            startedAt: "2099-01-01T10:00:00.000Z", warnAt: "2099-01-01T10:45:00.000Z", dueAt: "2099-01-01T11:00:00.000Z" },
        ]);
        const raise = (now: string) => writer.raiseResponseTargetNotices(ctx.organizationId, now);
        expect(await raise("2099-01-01T10:30:00.000Z")).toBe(0);
        expect(await raise("2099-01-01T10:50:00.000Z")).toBe(1);
        expect(await raise("2099-01-01T10:55:00.000Z")).toBe(0);
        expect(await raise("2099-01-01T11:30:00.000Z")).toBe(1);
        expect(await raise("2099-01-01T12:00:00.000Z")).toBe(0);
        const rows = async () =>
          (await db.table("memberNotifications").list({ recipientId: ctx.userId, conversationId: conversation.id })).map(
            (row) => [row.kind, row.event, row.readAt !== null]
          );
        expect((await rows()).sort()).toEqual([
          ["response_target_due_soon", "target_warning", false],
          ["response_target_missed", "target_warning", false],
        ]);
        await db.triageConversations({ ids: [conversation.id], patch: { status: "closed" }, actorId: ctx.userId });
        expect((await rows()).every((row) => row[2])).toBe(true);
      });

      it("keeps one preferences row per Member, with the switches they changed", async () => {
        const prefs = await db.table("notificationPreferences").insert({
          organizationId: ctx.organizationId,
          userId: ctx.userId,
        });
        expect(notificationWants(prefs, "mentioned", "email")).toBe(true);
        const channels = { mentioned: { email: false }, alerts: { in_app: false, email: true } };
        const off = await db.table("notificationPreferences").update(prefs.id, { channels, emailCadence: "daily" });
        expect(off).toMatchObject({ channels, emailCadence: "daily" });
      });
    });

    describe("generic table access (ADR-0016)", () => {
      const skills = () => db.table("skills");
      const newSkill = (over: Partial<{ name: string; prompt: string; description: string }> = {}) =>
        skills().insert({
          organizationId: ctx.organizationId,
          name: "Generic Fixture",
          prompt: "Say hi",
          ...over,
        });

      it("inserts with spec defaults, generated id and timestamps", async () => {
        const skill = await newSkill();
        expect(skill.id).toBeTruthy();
        expect(skill.organizationId).toBe(ctx.organizationId);
        expect(skill.name).toBe("Generic Fixture");
        expect(skill.prompt).toBe("Say hi");
        expect(skill.description).toBe(""); // spec default fills the omitted field
        expect(skill.createdAt).toBeTruthy();
        expect(skill.updatedAt).toBeTruthy();
      });

      it("shares the table with the named cascade delete (deleteSkill)", async () => {
        // deleteSkill kept its named method for its assistant_skills cascade
        // (ADR-0016 stage 3): rows written through the accessor must be the
        // rows it deletes.
        const viaAccessor = await newSkill({ name: "Accessor Written" });
        await db.deleteSkill(viaAccessor.id);
        expect(await skills().get(viaAccessor.id)).toBeNull();
      });

      it("filters lists by domain field names; foreign org stays invisible", async () => {
        const skill = await newSkill({ name: "Filter Target" });
        const filtered = await skills().list({
          organizationId: ctx.organizationId,
          name: "Filter Target",
        });
        expect(filtered.map((s) => s.id)).toContain(skill.id);
        expect(filtered.every((s) => s.name === "Filter Target")).toBe(true);
        expect(
          await skills().list({ organizationId: ctx.missingOrganizationId })
        ).toEqual([]);
      });

      it("orders and limits lists", async () => {
        await newSkill({ name: "Order A", description: "order-fixture" });
        await newSkill({ name: "Order B", description: "order-fixture" });
        const desc = await skills().list(
          { organizationId: ctx.organizationId, description: "order-fixture" },
          { orderBy: "name", ascending: false }
        );
        expect(desc.map((s) => s.name)).toEqual(["Order B", "Order A"]);
        const limited = await skills().list(
          { organizationId: ctx.organizationId, description: "order-fixture" },
          { orderBy: "name", ascending: true, limit: 1 }
        );
        expect(limited.map((s) => s.name)).toEqual(["Order A"]);
      });

      it("counts the complete filtered set and pins counts to the caller's organization", async () => {
        await newSkill({ name: "Count A", description: "count-fixture" });
        await newSkill({ name: "Count B", description: "count-fixture" });
        const filter = { organizationId: ctx.organizationId, description: "count-fixture" };
        expect(await skills().list(filter, { limit: 1 })).toHaveLength(1);
        expect(await skills().count(filter)).toBe(2);
        expect(await skills().count({ organizationId: ctx.missingOrganizationId })).toBe(0);
        const pinned = createOrgPinnedDb(db, ctx.organizationId).table("skills");
        expect(await pinned.count({ ...filter, organizationId: ctx.foreignOrganizationId })).toBe(2);
      });

      it("gets by id, returning null for a missing id", async () => {
        const skill = await newSkill();
        expect(await skills().get(skill.id)).toMatchObject({
          id: skill.id,
          name: skill.name,
        });
        expect(await skills().get(shortId())).toBeNull();
      });

      it("updates partially, preserving untouched fields and bumping updatedAt", async () => {
        const skill = await newSkill({ name: "Before Patch" });
        const updated = await skills().update(skill.id, { description: "patched" });
        expect(updated.description).toBe("patched");
        expect(updated.name).toBe("Before Patch"); // untouched by the patch
        expect(updated.prompt).toBe(skill.prompt);
        expect(updated.updatedAt >= skill.updatedAt).toBe(true);
        // Undefined patch fields are dropped, not written.
        const again = await skills().update(skill.id, { name: undefined, prompt: "still hi" });
        expect(again.name).toBe("Before Patch");
        expect(again.prompt).toBe("still hi");
      });

      it("rejects updates to a missing id", async () => {
        await expect(
          skills().update(shortId(), { name: "nope" })
        ).rejects.toThrow();
      });

      it("deletes by id; deleting a missing id is a no-op", async () => {
        const skill = await newSkill();
        await skills().delete(skill.id);
        expect(await skills().get(skill.id)).toBeNull();
        await expect(skills().delete(shortId())).resolves.toBeUndefined();
      });

      it("serializes concurrent assistant Skill-set replacements", async () => {
        const assistant = await newAssistant();
        const first = await newSkill({ name: "Concurrent Skill A" });
        const second = await newSkill({ name: "Concurrent Skill B" });
        await db.setAssistantSkills(assistant.id, []);

        await Promise.all([
          db.setAssistantSkills(assistant.id, [first.id]),
          db.setAssistantSkills(assistant.id, [second.id]),
        ]);
        const ids = (await db.listAssistantSkills(assistant.id)).map(
          (skill) => skill.id
        );
        expect([[first.id], [second.id]]).toContainEqual(ids);
      });
    });

    /* Our own evidence that a visitor consented (GDPR Art. 7(1)), the cookie
       on their device is evidence they hold and can erase, so it cannot
       discharge our accountability obligation on its own. Unlike everything
       else here these rows are not org-scoped: anonymous visitors have no
       organization. */
    describe("cookie consent records", () => {
      const records = () => db.table("cookieConsentRecords");
      const newRecord = (
        over: Partial<{
          consentId: string;
          revision: number;
          acceptedCategories: string[];
          rejectedCategories: string[];
          acceptType: string;
          action: string;
          consentedAt: string | null;
          pageUrl: string;
          userAgent: string;
        }> = {}
      ) =>
        records().insert({
          consentId: `consent-${shortId()}`,
          revision: 1,
          acceptedCategories: ["necessary", "analytics"],
          rejectedCategories: ["functional"],
          acceptType: "custom",
          action: "granted",
          ...over,
        });

      it("stores the decision with spec defaults and a server timestamp", async () => {
        const record = await newRecord();
        expect(record.id).toBeTruthy();
        expect(record.revision).toBe(1);
        expect(record.acceptedCategories).toEqual(["necessary", "analytics"]);
        expect(record.rejectedCategories).toEqual(["functional"]);
        expect(record.acceptType).toBe("custom");
        expect(record.action).toBe("granted");
        // Omitted context falls back to the spec defaults rather than null,
        // so a record never reads as "we failed to store something".
        expect(record.consentedAt).toBeNull();
        expect(record.pageUrl).toBe("");
        expect(record.userAgent).toBe("");
        // Ours is the trusted clock: it must be set even though the visitor's
        // `consentedAt` was not supplied.
        expect(record.createdAt).toBeTruthy();
      });

      it("keeps a withdrawal as a new row instead of editing the grant", async () => {
        const consentId = `consent-${shortId()}`;
        const granted = await newRecord({ consentId, acceptType: "all", action: "granted" });
        const withdrawn = await newRecord({
          consentId,
          acceptedCategories: ["necessary"],
          rejectedCategories: ["functional", "analytics"],
          acceptType: "necessary",
          action: "changed",
        });

        // Both survive: the history is what proves what was agreed and when.
        const history = await records().list({ consentId });
        expect(history.map((r) => r.id).sort()).toEqual(
          [granted.id, withdrawn.id].sort()
        );
        expect(history.map((r) => r.action).sort()).toEqual(["changed", "granted"]);
      });

      it("finds a visitor's records by consent id and hides other visitors'", async () => {
        const mine = await newRecord();
        const theirs = await newRecord();
        const found = await records().list({ consentId: mine.consentId });
        expect(found.map((r) => r.id)).toEqual([mine.id]);
        expect(found.map((r) => r.id)).not.toContain(theirs.id);
      });

      it("records the visitor's own timestamp alongside ours when supplied", async () => {
        const consentedAt = new Date(Date.now() - 5_000).toISOString();
        const record = await newRecord({
          consentedAt,
          pageUrl: "https://ciele.app/home",
          userAgent: "contract-suite",
        });
        expect(record.consentedAt).toBe(consentedAt);
        expect(record.pageUrl).toBe("https://ciele.app/home");
        expect(record.userAgent).toBe("contract-suite");
      });
    });

    describe("local connector relay", () => {
      const RELAY_ORIGIN = "https://relay.contract.test";
      const future = () => new Date(Date.now() + 60_000).toISOString();
      const nowIso = () => new Date().toISOString();

      const newPairing = (
        over: Partial<{ codeHash: string; origin: string; expiresAt: string }> = {}
      ) =>
        db.table("localConnectorPairings").insert({
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          codeHash: `code-${shortId()}`,
          origin: RELAY_ORIGIN,
          expiresAt: future(),
          ...over,
        });

      const newDevice = (
        over: Partial<{ origin: string; providers: string[] }> = {}
      ) =>
        db.table("localConnectorDevices").insert({
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          tokenHash: `token-${shortId()}`,
          origin: RELAY_ORIGIN,
          ...over,
        });

      const newJob = (
        deviceId: string,
        over: Partial<{ expiresAt: string; modelId: string }> = {}
      ) =>
        db.table("localInferenceJobs").insert({
          deviceId,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          provider: "openai",
          modelId: "model-test",
          invocation: { prompt: "hello" },
          expiresAt: future(),
          ...over,
        });

      it("inserts pairings, devices and jobs with spec defaults", async () => {
        const pairing = await newPairing();
        expect(pairing.usedAt).toBeNull();
        expect(pairing.createdAt).toBeTruthy();

        const device = await newDevice();
        expect(device.providers).toEqual([]);
        expect(device.lastSeenAt).toBeNull();
        expect(device.revokedAt).toBeNull();

        const job = await newJob(device.id);
        expect(job.status).toBe("pending");
        expect(job.result).toBeNull();
        expect(job.error).toBeNull();
        expect(job.claimedAt).toBeNull();
        expect(job.completedAt).toBeNull();
        expect(job.invocation).toEqual({ prompt: "hello" });
      });

      it("consumes a pairing exactly once, matching code hash and origin", async () => {
        const pairing = await newPairing();
        const miss = await db.consumeLocalConnectorPairing({
          codeHash: pairing.codeHash,
          origin: "https://other.contract.test",
          now: nowIso(),
        });
        expect(miss).toBeNull(); // right code, wrong origin

        const consumed = await db.consumeLocalConnectorPairing({
          codeHash: pairing.codeHash,
          origin: RELAY_ORIGIN,
          now: nowIso(),
        });
        expect(consumed).toMatchObject({
          id: pairing.id,
          organizationId: ctx.organizationId,
          userId: ctx.userId,
        });
        expect(consumed!.usedAt).toBeTruthy();

        // One-time: a second consumption of the same code loses.
        expect(
          await db.consumeLocalConnectorPairing({
            codeHash: pairing.codeHash,
            origin: RELAY_ORIGIN,
            now: nowIso(),
          })
        ).toBeNull();
      });

      it("never consumes an expired pairing", async () => {
        const expired = await newPairing({
          expiresAt: new Date(Date.now() - 1_000).toISOString(),
        });
        expect(
          await db.consumeLocalConnectorPairing({
            codeHash: expired.codeHash,
            origin: RELAY_ORIGIN,
            now: nowIso(),
          })
        ).toBeNull();
      });

      it("lists only fresh, non-revoked devices of this member+origin, newest-seen first", async () => {
        const origin = `https://fresh-${shortId()}.contract.test`;
        const seenAfter = new Date(Date.now() - 30_000).toISOString();
        const devices = db.table("localConnectorDevices");

        const fresh = await newDevice({ origin, providers: ["openai"] });
        await devices.update(fresh.id, { lastSeenAt: nowIso() });
        const fresher = await newDevice({ origin, providers: ["anthropic"] });
        await devices.update(fresher.id, {
          lastSeenAt: new Date(Date.now() + 1_000).toISOString(),
        });
        const stale = await newDevice({ origin });
        await devices.update(stale.id, {
          lastSeenAt: new Date(Date.now() - 60_000).toISOString(),
        });
        const revoked = await newDevice({ origin });
        await devices.update(revoked.id, {
          lastSeenAt: nowIso(),
          revokedAt: nowIso(),
        });
        await newDevice({ origin }); // never seen (no heartbeat)

        const listed = await db.listFreshLocalConnectorDevices({
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          origin,
          seenAfter,
        });
        expect(listed.map((d) => d.id)).toEqual([fresher.id, fresh.id]);
        expect(listed[0].providers).toEqual(["anthropic"]);

        const limited = await db.listFreshLocalConnectorDevices({
          organizationId: ctx.organizationId,
          userId: ctx.userId,
          origin,
          seenAfter,
          limit: 1,
        });
        expect(limited.map((d) => d.id)).toEqual([fresher.id]);

        // A different origin sees nothing: pairing is per-origin.
        expect(
          await db.listFreshLocalConnectorDevices({
            organizationId: ctx.organizationId,
            userId: ctx.userId,
            origin: "https://elsewhere.contract.test",
            seenAfter,
          })
        ).toEqual([]);
      });

      it("claims pending jobs oldest-first, exactly once each", async () => {
        const device = await newDevice();
        const first = await newJob(device.id, { modelId: "first" });
        // Distinct created_at timestamps in every adapter.
        await new Promise((resolve) => setTimeout(resolve, 5));
        const second = await newJob(device.id, { modelId: "second" });

        const claimed = await db.claimNextLocalInferenceJob({
          deviceId: device.id,
          now: nowIso(),
        });
        expect(claimed).toMatchObject({ id: first.id, status: "claimed" });
        expect(claimed!.claimedAt).toBeTruthy();

        const next = await db.claimNextLocalInferenceJob({
          deviceId: device.id,
          now: nowIso(),
        });
        expect(next).toMatchObject({ id: second.id, status: "claimed" });

        expect(
          await db.claimNextLocalInferenceJob({
            deviceId: device.id,
            now: nowIso(),
          })
        ).toBeNull();
      });

      it("sweeps the device's expired jobs on claim instead of handing them out", async () => {
        const device = await newDevice();
        const expired = await newJob(device.id, {
          expiresAt: new Date(Date.now() - 1_000).toISOString(),
        });
        expect(
          await db.claimNextLocalInferenceJob({
            deviceId: device.id,
            now: nowIso(),
          })
        ).toBeNull();
        expect(await db.table("localInferenceJobs").get(expired.id)).toBeNull();
      });

      it("completes only a claimed job of the owning device, once", async () => {
        const device = await newDevice();
        const job = await newJob(device.id);

        // Pending (not yet claimed) cannot be completed.
        expect(
          await db.completeLocalInferenceJob({
            jobId: job.id,
            deviceId: device.id,
            result: { text: "early" },
            now: nowIso(),
          })
        ).toBe(false);

        await db.claimNextLocalInferenceJob({ deviceId: device.id, now: nowIso() });

        // A different device cannot complete someone else's job.
        const intruder = await newDevice();
        expect(
          await db.completeLocalInferenceJob({
            jobId: job.id,
            deviceId: intruder.id,
            result: { text: "stolen" },
            now: nowIso(),
          })
        ).toBe(false);

        expect(
          await db.completeLocalInferenceJob({
            jobId: job.id,
            deviceId: device.id,
            result: { text: "answer" },
            now: nowIso(),
          })
        ).toBe(true);
        const done = await db.table("localInferenceJobs").get(job.id);
        expect(done).toMatchObject({
          status: "completed",
          result: { text: "answer" },
          error: null,
        });
        expect(done!.completedAt).toBeTruthy();

        // Idempotence: the job already left "claimed".
        expect(
          await db.completeLocalInferenceJob({
            jobId: job.id,
            deviceId: device.id,
            result: { text: "again" },
            now: nowIso(),
          })
        ).toBe(false);
      });

      it("records a connector error as a failed job", async () => {
        const device = await newDevice();
        const job = await newJob(device.id);
        await db.claimNextLocalInferenceJob({ deviceId: device.id, now: nowIso() });
        expect(
          await db.completeLocalInferenceJob({
            jobId: job.id,
            deviceId: device.id,
            error: "provider exploded",
            now: nowIso(),
          })
        ).toBe(true);
        expect(await db.table("localInferenceJobs").get(job.id)).toMatchObject({
          status: "failed",
          error: "provider exploded",
          result: null,
        });
      });
    });

    describe("Application knowledge connectors", () => {
      it("round-trips connections, Imports, stable Source mappings, and run reports", async () => {
        const assistant = await newAssistant();
        const collection = await db.getOrCreateOrgLibraryCollection(
          ctx.organizationId
        );
        const connection = await db.createApplicationConnection({
          organizationId: ctx.organizationId,
          provider: "slack",
          name: "Support Slack",
          sealedCredentials: "sealed-contract-secret",
          scopes: ["channels:history"],
          providerAccountId: "workspace-contract",
          metadata: { team: "Support" },
        });
        expect(connection).toMatchObject({
          ownerType: "organization",
          ownerMemberId: null,
        });
        expect(
          await db.listApplicationConnections(ctx.organizationId)
        ).toContainEqual({ ...connection, sealedCredentials: "" });
        expect(await systemDb.listSlackWorkspaceConnections("workspace-contract"))
          .toContainEqual({ ...connection, sealedCredentials: "" });
        expect(await systemDb.listSlackWorkspaceConnections("workspace-not-connected")).toEqual([]);
        expect(await db.getApplicationConnection(connection.id)).toEqual(
          connection
        );

        const personal = await db.createApplicationConnection({
          organizationId: ctx.organizationId,
          ownerMemberId: ctx.userId,
          provider: "google_drive",
          name: "My Drive",
          sealedCredentials: "sealed-personal-secret",
        });
        expect(personal).toMatchObject({
          ownerType: "member",
          ownerMemberId: ctx.userId,
        });

        await expect(
          db.createApplicationConnection({
            organizationId: ctx.organizationId,
            provider: "onedrive",
            name: "Ownerless Drive",
            sealedCredentials: "sealed-invalid-secret",
          })
        ).rejects.toThrow("authorizing Member");

        await expect(
          db.createApplicationConnection({
            organizationId: ctx.organizationId,
            ownerMemberId: ctx.userId,
            provider: "salesforce",
            name: "Member Salesforce",
            sealedCredentials: "sealed-invalid-secret",
          })
        ).rejects.toThrow("Organization-owned");

        const applicationImport = await db.createApplicationImport({
          organizationId: ctx.organizationId,
          connectionId: connection.id,
          collectionId: collection.id,
          name: "Help channel",
          config: { channelIds: ["C01"] },
          cadence: "daily",
          assistantIds: [assistant.id],
        });
        expect(await db.getApplicationImport(applicationImport.id)).toMatchObject({
          assistantIds: [assistant.id],
          status: "idle",
          checkpoint: {},
        });

        const source = await db.createSource({
          collectionId: collection.id,
          name: "Pinned answer",
          kind: "application",
          config: {
            applicationProvider: "slack",
            applicationImportId: applicationImport.id,
            remoteId: "thread-1",
          },
        });
        const first = await db.upsertApplicationSource({
          importId: applicationImport.id,
          sourceId: source.id,
          remoteId: "thread-1",
          canonicalUrl: "https://example.slack.com/thread-1",
          revision: "1",
          contentHash: "hash-1",
          lastSeenAt: "2026-08-27T10:00:00.000Z",
        });
        await db.upsertApplicationSource({
          importId: applicationImport.id,
          sourceId: source.id,
          remoteId: "thread-1",
          revision: "2",
          contentHash: "hash-2",
          lastSeenAt: "2026-08-27T11:00:00.000Z",
        });
        const mappings = await db.listApplicationSources(applicationImport.id);
        expect(mappings).toHaveLength(1);
        expect(mappings[0]).toMatchObject({
          id: first.id,
          sourceId: first.sourceId,
          remoteId: "thread-1",
          revision: "2",
          contentHash: "hash-2",
        });

        await db.markApplicationSourceRemoved(
          applicationImport.id,
          "thread-1",
          "2026-08-27T11:30:00.000Z"
        );
        await db.deleteSource(source.id);
        expect(await db.listApplicationSources(applicationImport.id)).toEqual([
          expect.objectContaining({
            id: first.id,
            sourceId: null,
            removedAt: "2026-08-27T11:30:00.000Z",
          }),
        ]);
        const restoredSource = await db.createSource({
          collectionId: collection.id,
          name: "Pinned answer restored",
          kind: "application",
          config: {
            applicationProvider: "slack",
            applicationImportId: applicationImport.id,
            remoteId: "thread-1",
          },
        });
        expect(
          await db.upsertApplicationSource({
            importId: applicationImport.id,
            sourceId: restoredSource.id,
            remoteId: "thread-1",
            revision: "3",
            contentHash: "hash-3",
            lastSeenAt: "2026-08-27T11:45:00.000Z",
          })
        ).toMatchObject({ id: first.id, removedAt: null });

        await db.updateApplicationImport(applicationImport.id, {
          status: "ready",
          lastSyncedAt: "2026-08-26T10:00:00.000Z",
          nextSyncAt: "2026-08-27T10:00:00.000Z",
          checkpoint: { cursor: "next" },
        });
        expect(
          (await db.listDueApplicationImports("2026-08-27T12:00:00.000Z", 10)).map(
            (item) => item.id
          )
        ).toContain(applicationImport.id);

        const run = await db.recordApplicationSyncRun(applicationImport.id, {
          status: "succeeded",
          discovered: 1,
          upserted: 1,
          unchanged: 0,
          deleted: 0,
          skipped: 0,
          failed: 0,
          enqueued: 1,
          providerCalls: 2,
          bytes: 120,
          durationMs: 1000,
          skippedReasons: [],
          error: "",
          startedAt: "2026-08-27T12:00:00.000Z",
          completedAt: "2026-08-27T12:00:01.000Z",
        });
        const state = await db.listApplicationOperationalState(ctx.organizationId);
        // Compared by id and counts: the RPC's jsonb path renders timestamps
        // as +00:00 where the table read renders .000Z.
        expect(
          state.find((item) => item.importId === applicationImport.id)?.lastRun
        ).toMatchObject({ id: run.id, status: "succeeded", upserted: 1 });

        const jobInput = {
          importId: applicationImport.id,
          organizationId: ctx.organizationId,
          nextRunAt: "2026-08-27T13:00:00.000Z",
        };
        await expect(
          db.createApplicationSyncJobIfAbsent(jobInput)
        ).resolves.toBe(true);
        await expect(
          db.createApplicationSyncJobIfAbsent(jobInput)
        ).resolves.toBe(false);

        const secondImport = await db.createApplicationImport({
          organizationId: ctx.organizationId,
          connectionId: connection.id,
          collectionId: collection.id,
          name: "Second help channel",
          config: { channelIds: ["C02"] },
          cadence: "daily",
          assistantIds: [assistant.id],
        });
        await expect(
          db.reserveApplicationKnowledgeBytes({
            importId: applicationImport.id,
            organizationId: ctx.organizationId,
            projectedBytes: 6,
            limitBytes: 10,
          })
        ).resolves.toBe(true);
        await expect(
          db.reserveApplicationKnowledgeBytes({
            importId: secondImport.id,
            organizationId: ctx.organizationId,
            projectedBytes: 6,
            limitBytes: 10,
          })
        ).resolves.toBe(false);
        await expect(
          db.reserveApplicationKnowledgeBytes({
            importId: secondImport.id,
            organizationId: ctx.organizationId,
            projectedBytes: 4,
            limitBytes: 10,
          })
        ).resolves.toBe(true);
        await expect(
          db.createApplicationSyncJobIfAbsent({
            importId: secondImport.id,
            organizationId: ctx.organizationId,
            nextRunAt: "2026-08-27T13:00:00.000Z",
            maxConcurrent: 1,
          })
        ).resolves.toBe(false);
        await db.deleteApplicationImport(secondImport.id);

        await db.cancelApplicationSyncJobs(
          applicationImport.id,
          "contract cancellation"
        );
        const acquired = await db.acquireApplicationImportSync(
          applicationImport.id,
          ctx.organizationId
        );
        expect(acquired).toMatchObject({
          status: "syncing",
          config: { channelIds: ["C01"] },
        });
        await expect(
          db.updateApplicationImport(applicationImport.id, {
            config: { channelIds: ["C98"] },
          })
        ).rejects.toThrow(
          "Wait for the current synchronization before editing this Import"
        );
        await db.updateApplicationImport(applicationImport.id, {
          status: "idle",
        });
        await db.updateApplicationImport(applicationImport.id, {
          config: { channelIds: ["C99"] },
          checkpoint: {},
          resetSources: true,
        });
        expect(await db.getSource(restoredSource.id)).toBeNull();
        expect(await db.listApplicationSources(applicationImport.id)).toEqual([
          expect.objectContaining({
            id: first.id,
            sourceId: null,
            removedAt: expect.any(String),
          }),
        ]);
        expect(await db.getApplicationImport(applicationImport.id)).toMatchObject({
          reservedBytes: 0,
        });

        await db.deleteApplicationImport(applicationImport.id);
        expect(await db.getApplicationImport(applicationImport.id)).toBeNull();
        expect(await db.getSource(restoredSource.id)).toBeNull();
      });
    });

    describe("webhook subscriptions (#842)", () => {
      it("settles a pending subscription exactly once, whichever side gets there first", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Gate" });
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-webhook-cas",
          title: "Order",
        });
        const subscription = await db.table("webhookSubscriptions").insert({
          organizationId: ctx.organizationId,
          assistantId: assistant.id,
          conversationId: conversation.id,
          flowId: "flow-1",
          actionIndex: 0,
          subscribeMethod: "POST",
          subscribeUrl: "https://api.example.com/subscribe",
          unsubscribeMethod: null,
          unsubscribeUrl: null,
          unsubscribeBody: null,
          expiresAt: new Date(Date.now() + 900_000).toISOString(),
          haltMessage: "",
          simulated: false,
        });
        const received = await db.settleWebhookSubscription(subscription.id, {
          status: "received",
          payload: '{"state":"done"}',
          receivedAt: new Date().toISOString(),
        });
        expect(received).toMatchObject({ status: "received", payload: '{"state":"done"}' });
        // The sweep arriving second finds nothing pending and writes nothing:
        // the payload the caller sent is kept, and the row is not flipped to
        // expired under the continuation's feet.
        expect(
          await db.settleWebhookSubscription(subscription.id, { status: "expired" })
        ).toBeNull();
        expect((await db.table("webhookSubscriptions").get(subscription.id))?.status).toBe(
          "received"
        );
      });
    });

    describe("inbound HTTP flow runs (#843)", () => {
      it("records a run and lists the latest ones for a Flow, newest first", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Endpoint" });
        const first = await db.table("httpFlowRuns").insert({
          organizationId: ctx.organizationId,
          assistantId: assistant.id,
          flowId: "flow-http",
          publicationId: null,
          method: "POST",
          status: 200,
          ran: ["api_request", "respond"],
          failedAction: null,
          failedMessage: null,
          durationMs: 120,
        });
        await new Promise((resolve) => setTimeout(resolve, 5));
        const second = await db.table("httpFlowRuns").insert({
          organizationId: ctx.organizationId,
          assistantId: assistant.id,
          flowId: "flow-http",
          publicationId: null,
          method: "POST",
          status: 500,
          ran: ["api_request"],
          failedAction: "api_request",
          failedMessage: "boom",
          durationMs: 40,
        });
        const runs = await db.table("httpFlowRuns").list({ flowId: "flow-http" }, { limit: 10 });
        expect(runs.map((run) => run.id)).toEqual([second.id, first.id]);
        expect(runs[0]).toMatchObject({ status: 500, failedAction: "api_request", ran: ["api_request"] });
      });

      it("keeps a paused run as one row, dropped with its Conversation", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Paused" });
        const conversation = await db.createConversation({
          assistantId: assistant.id, subjectType: "visitor", subjectId: `visitor-${crypto.randomUUID()}`, title: "Refund",
        });
        const table = db.table("httpFlowRuns");
        const id = `run-${crypto.randomUUID()}`;
        const values = {
          id, organizationId: ctx.organizationId, assistantId: assistant.id, flowId: "flow-paused", publicationId: null,
          trigger: "message" as const, state: "waiting" as const, conversationId: conversation.id,
          steps: [{ path: "0", type: "human_review", state: "waiting" as const, durationMs: 3 }],
          ran: ["human_review" as const], failedAction: null, failedMessage: null, durationMs: 3,
        };
        expect(await table.insert(values)).toMatchObject({
          id, trigger: "message", state: "waiting", method: null, status: null, finishedAt: null, steps: values.steps,
        });
        await expect(table.insert(values)).rejects.toThrow();
        const finishedAt = "2026-12-28T10:00:00.000Z";
        const done = await table.update(id, { state: "succeeded", steps: [{ ...values.steps[0]!, state: "succeeded" }], finishedAt });
        expect(done.state).toBe("succeeded");
        expect(new Date(done.finishedAt!).toISOString()).toBe(finishedAt);
        expect(await table.list({ flowId: "flow-paused", state: "waiting" })).toEqual([]);
        await db.deleteConversation(conversation.id);
        expect(await table.get(id)).toBeNull();
      });

      it("purges the oldest runs first, a batch at a time", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Old runs" });
        const run = (createdAt: string) => db.table("httpFlowRuns").insert({
          createdAt, organizationId: ctx.organizationId, assistantId: assistant.id, flowId: "flow-old", publicationId: null,
          ran: [], failedAction: null, failedMessage: null, durationMs: 1,
        });
        await run("1998-01-02T00:00:00.000Z");
        const second = await run("1998-01-03T00:00:00.000Z");
        const cutoff = "1998-02-01T00:00:00.000Z";
        expect(await systemDb.purgeExpiredFlowRuns(cutoff, 1)).toBe(1);
        expect((await db.table("httpFlowRuns").list({ flowId: "flow-old" })).map((row) => row.id)).toEqual([second.id]);
        expect(await systemDb.purgeExpiredFlowRuns(cutoff, 10)).toBe(1);
        expect(await systemDb.purgeExpiredFlowRuns(cutoff, 10)).toBe(0);
      });
    });

    describe("action approval runs (#958)", () => {
      async function approvedApproval() {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Gate" });
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: `visitor-${crypto.randomUUID()}`,
          title: "Delete it",
        });
        const approval = await db.table("actionApprovals").insert({
          organizationId: ctx.organizationId,
          conversationId: conversation.id,
          teammateId: null,
          requestedBy: null,
          operation: "assistants.delete",
          input: { id: assistant.id },
          label: "Delete assistant",
          reversibility: "irreversible",
          reason: "irreversible",
          backend: null,
          calibrated: null,
          confidence: {},
          mapVersion: 1,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
        await db.decideActionApproval(approval.id, {
          status: "approved",
          decidedBy: null,
          decidedByName: "Ann",
          decidedAt: new Date().toISOString(),
        });
        return approval;
      }

      it("lets one caller claim an approved run, and a failed run be claimed again", async () => {
        const approval = await approvedApproval();
        const claim = {
          now: "2026-09-30T10:00:00.000Z",
          staleBefore: "2026-09-30T09:45:00.000Z",
        };
        expect(await db.claimActionApprovalRun(approval.id, claim)).toMatchObject({
          id: approval.id,
          status: "approved",
          executedAt: null,
        });
        // A second click while the first run is still going is refused.
        expect(await db.claimActionApprovalRun(approval.id, claim)).toBeNull();

        // The run threw: the claim is released, so the Member can try again.
        await db.settleActionApprovalRun(approval.id, "failed", claim.now);
        expect(await db.claimActionApprovalRun(approval.id, claim)).not.toBeNull();

        // It ran: stamped, and never claimable again.
        await db.settleActionApprovalRun(approval.id, "ran", claim.now);
        expect((await db.table("actionApprovals").get(approval.id))?.executedAt).toEqual(
          expect.any(String)
        );
        expect(
          await db.claimActionApprovalRun(approval.id, {
            now: "2026-09-30T12:00:00.000Z",
            staleBefore: "2026-09-30T11:45:00.000Z",
          })
        ).toBeNull();
      });

      it("takes over a claim whose run died without settling, once it is stale", async () => {
        const approval = await approvedApproval();
        await db.claimActionApprovalRun(approval.id, {
          now: "2026-09-30T10:00:00.000Z",
          staleBefore: "2026-09-30T09:45:00.000Z",
        });
        // Still inside the lease: whoever holds it may be running it now.
        expect(
          await db.claimActionApprovalRun(approval.id, {
            now: "2026-09-30T10:05:00.000Z",
            staleBefore: "2026-09-30T09:50:00.000Z",
          })
        ).toBeNull();
        expect(
          await db.claimActionApprovalRun(approval.id, {
            now: "2026-09-30T10:20:00.000Z",
            staleBefore: "2026-09-30T10:05:00.000Z",
          })
        ).not.toBeNull();

        // The run that outlived its lease finally throws. Its release must not
        // free the claim the takeover holds, or a third click would run it again.
        await db.settleActionApprovalRun(approval.id, "failed", "2026-09-30T10:00:00.000Z");
        expect(
          await db.claimActionApprovalRun(approval.id, {
            now: "2026-09-30T10:21:00.000Z",
            staleBefore: "2026-09-30T10:06:00.000Z",
          })
        ).toBeNull();
      });

      it("never claims a run that nobody approved", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Gate" });
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-pending",
          title: "Pending",
        });
        const pending = await db.table("actionApprovals").insert({
          organizationId: ctx.organizationId,
          conversationId: conversation.id,
          teammateId: null,
          requestedBy: null,
          operation: "assistants.delete",
          input: {},
          label: "Delete assistant",
          reversibility: "irreversible",
          reason: "irreversible",
          backend: null,
          calibrated: null,
          confidence: {},
          mapVersion: 1,
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
        });
        expect(
          await db.claimActionApprovalRun(pending.id, {
            now: "2026-09-30T10:00:00.000Z",
            staleBefore: "2026-09-30T09:45:00.000Z",
          })
        ).toBeNull();
      });
    });

    describe("protected Flow continuations", () => {
      const queued = async (id: string) => (await systemDb.claimBackgroundJobs({ kind: "resume_reviewed_conversation", workerId: "contract", now: new Date(Date.now() + 1000).toISOString(), staleBefore: new Date(0).toISOString(), limit: 100 })).find(job => job.id === id) ?? null;
      async function admit() {
        const assistant = await newAssistant();
        const flow = await db.createFlow(assistant.id, { name: "Admitted", actions: ["human_review", "custom_message"], customMessage: "Original {{value}}" });
        const conversation = await db.createConversation({ assistantId: assistant.id, subjectType: "visitor", subjectId: shortId() });
        const requestId = crypto.randomUUID();
        const now = new Date().toISOString();
        const claim = await systemDb.claimConversationTurn({ conversationId: conversation.id, requestId, workerId: "continuation-contract", now, staleBefore: new Date(0).toISOString() });
        if (claim.status !== "claimed" || !claim.leaseToken) throw new Error("Missing origin lease");
        const gateId = shortId();
        const continuation: import("@agent-hub/core").FlowContinuation = {
          id: `review:${gateId}`, organizationId: ctx.organizationId, assistantId: assistant.id, conversationId: conversation.id, flowId: flow.id,
          gateKind: "review", gateId, originRequestId: requestId,
          snapshot: { assistant, flow, skills: [], variables: { value: "extracted" }, message: "Original request", publicationId: null, assistantEpoch: assistant.continuationEpoch ?? 0, flowEpoch: flow.continuationEpoch ?? 0 },
          stoppedAt: null, stopReason: null, createdAt: now, updatedAt: now,
        };
        const opened = await systemDb.openFlowGate({ kind: "review", continuation, gate: {
          organizationId: ctx.organizationId, assistantId: assistant.id, conversationId: conversation.id, flowId: flow.id, actionIndex: 0,
          title: "Approve", message: "", summary: "", channel: "email", assignees: ["owner@test"], inputs: [], expiresAt: new Date(Date.now() + 14 * 86400000).toISOString(), haltMessage: "", simulated: true,
        } });
        if (opened.kind !== "review") throw new Error("Wrong gate");
        return { assistant, flow, conversation, continuation, opened, requestId, claim, now };
      }
      it("freezes admitted configuration and queues settlement only after the origin commits", async () => {
        const f = await admit();
        await db.updateFlow(f.flow.id, { customMessage: "Edited" });
        await systemDb.decideReviewRequest(f.continuation.gateId, { status: "approved", decision: {}, decidedBy: null, decidedByName: null, decidedAt: f.now });
        const jobId = `resume_reviewed_conversation:${f.continuation.gateId}`;
        expect(await queued(jobId)).toBeNull();
        expect((await systemDb.readFlowContinuation(f.continuation.id)).continuation?.snapshot.flow.customMessage).toBe("Original {{value}}");
        await systemDb.commitConversationTurn({ conversationId: f.conversation.id, requestId: f.requestId, leaseToken: f.claim.leaseToken!, content: [], now: f.now });
        const saved = await systemDb.readFlowContinuation(f.continuation.id);
        expect(saved.originStatus).toBe("completed");
        expect(saved.continuation?.originStatus).toBe("completed");
        expect(await queued(jobId)).toMatchObject({ status: "running" });
        expect(() => createOrgPinnedDb(systemDb, ctx.organizationId).readFlowContinuation(f.continuation.id)).toThrow();
      });
      it("opens a wait without a gate row and settles it exactly once", async () => {
        const f = await admit();
        const gateId = shortId();
        const id = `wait:${gateId}`;
        const { organizationId, id: assistantId } = f.assistant;
        const opened = await systemDb.openFlowGate({
          kind: "wait", gate: { organizationId, assistantId, conversationId: f.conversation.id, flowId: f.flow.id },
          continuation: { ...f.continuation, id, gateId, gateKind: "wait", snapshot: { ...f.continuation.snapshot, actionIndex: 0 } },
        });
        expect(opened).toEqual({ kind: "wait" });
        expect((await systemDb.readFlowContinuation(id)).continuation).toMatchObject({ gateKind: "wait", settledAt: null, snapshot: { actionIndex: 0 } });
        expect(await systemDb.settleFlowWait(id, { outcome: "path:a", settledBy: "one" })).toBe(true);
        expect(await systemDb.settleFlowWait(id, { outcome: "path:b", settledBy: "two" })).toBe(false);
        expect((await systemDb.readFlowContinuation(id)).continuation).toMatchObject({ outcome: "path:a", settledBy: "one" });
        expect(await systemDb.settleFlowWait(f.continuation.id, { outcome: "x", settledBy: "x" })).toBe(false);
        expect(() => createOrgPinnedDb(systemDb, ctx.organizationId).settleFlowWait(id, { outcome: "x", settledBy: "x" })).toThrow();
      });
      it("queues a timed wait for its own time once the origin commits, and at once when it is stopped", async () => {
        const f = await admit();
        const open = async (resumeAt: string | null) => {
          const gateId = shortId();
          const { organizationId, id: assistantId } = f.assistant;
          await systemDb.openFlowGate({
            kind: "wait", gate: { organizationId, assistantId, conversationId: f.conversation.id, flowId: f.flow.id },
            continuation: { ...f.continuation, id: `wait:${gateId}`, gateId, gateKind: "wait", resumeAt },
          });
          return gateId;
        };
        const due = async (now: number) => {
          const at = new Date(now).toISOString();
          return (await systemDb.claimBackgroundJobs({ kind: "resume_flow_wait", workerId: "wait-contract", now: at, staleBefore: new Date(0).toISOString(), limit: 100 })).map((job) => job.id);
        };
        const later = Date.now() + 3_600_000;
        const soon = await open(new Date(later).toISOString());
        const far = await open(new Date(later + 86_400_000).toISOString());
        const settled = await open(new Date(later).toISOString());
        const choice = await open(null);
        await systemDb.settleFlowWait(`wait:${settled}`, { outcome: "stopped", settledBy: "message" });
        expect(await due(later + 1000)).not.toContain(`resume_flow_wait:${soon}`);
        await systemDb.commitConversationTurn({ conversationId: f.conversation.id, requestId: f.requestId, leaseToken: f.claim.leaseToken!, content: [], now: f.now });
        expect(await due(later - 1000)).not.toContain(`resume_flow_wait:${soon}`);
        const ready = await due(later + 1000);
        expect(ready).toContain(`resume_flow_wait:${soon}`);
        for (const id of [far, settled, choice]) expect(ready).not.toContain(`resume_flow_wait:${id}`);
        expect((await systemDb.readFlowContinuation(`wait:${far}`)).continuation?.resumeAt).toBeTruthy();
        await db.updateFlow(f.flow.id, { enabled: false });
        expect(await due(Date.now() + 1000)).toContain(`resume_flow_wait:${far}`);
        await systemDb.recoverFlowContinuations();
      });
      it("keeps a disable permanent after re-enable and queues pending cleanup", async () => {
        const f = await admit();
        await systemDb.commitConversationTurn({ conversationId: f.conversation.id, requestId: f.requestId, leaseToken: f.claim.leaseToken!, content: [], now: f.now });
        await db.updateFlow(f.flow.id, { enabled: false });
        await db.updateFlow(f.flow.id, { enabled: true });
        expect((await systemDb.readFlowContinuation(f.continuation.id)).continuation?.stopReason).toBe("Flow disabled");
        expect((await db.getFlow(f.flow.id))?.continuationEpoch).toBeGreaterThan(f.continuation.snapshot.flowEpoch);
        expect(await queued(`resume_reviewed_conversation:${f.continuation.gateId}`)).toMatchObject({ status: "running" });
      });
      it("keeps unpublish permanent after publishing again", async () => {
        const f = await admit();
        await db.createPublication(f.assistant.id, { assistant: f.assistant, flows: [f.flow], skills: [], collections: [] });
        await db.deletePublications(f.assistant.id);
        await db.createPublication(f.assistant.id, { assistant: f.assistant, flows: [f.flow], skills: [], collections: [] });
        expect((await systemDb.readFlowContinuation(f.continuation.id)).continuation?.stopReason).toBe("Assistant unpublished");
        expect((await db.getAssistant(f.assistant.id))?.continuationEpoch).toBeGreaterThan(f.continuation.snapshot.assistantEpoch);
      });
      it("preserves the failed-origin receipt and permanently stops the pending gate", async () => {
        const f = await admit();
        await systemDb.failConversationTurn({ conversationId: f.conversation.id, requestId: f.requestId, leaseToken: f.claim.leaseToken!, error: "AbortError", now: f.now });
        const saved = await systemDb.readFlowContinuation(f.continuation.id);
        expect(saved.originStatus).toBe("failed");
        expect(saved.continuation?.stoppedAt).toBeTruthy();
        expect(await queued(`resume_reviewed_conversation:${f.continuation.gateId}`)).toMatchObject({ status: "running" });
      });
      it("recovers settled legacy gates without exposing checkpoint access", async () => {
        const f = await admit();
        const legacy = await systemDb.table("reviewRequests").insert({ ...f.opened.gate, id: shortId() });
        await systemDb.decideReviewRequest(legacy.id, { status: "approved", decision: {}, decidedBy: null, decidedByName: null, decidedAt: f.now });
        await systemDb.recoverFlowContinuations();
        expect(await queued(`resume_reviewed_conversation:${legacy.id}`)).toMatchObject({ status: "running" });
        expect(() => createOrgPinnedDb(systemDb, ctx.organizationId).recoverFlowContinuations()).toThrow();
      });
      for (const target of ["assistant", "conversation"] as const) {
        it(`fences new gate opening before ${target} deletion cleanup`, async () => {
          const f = await admit();
          await systemDb.closeFlowGateAdmission(target === "assistant" ? { assistantId: f.assistant.id } : { conversationId: f.conversation.id });
          const gateId = shortId();
          await expect(systemDb.openFlowGate({ kind: "review", gate: f.opened.gate, continuation: { ...f.continuation, id: `review:${gateId}`, gateId } })).rejects.toThrow(/admission is closed/);
          expect(() => createOrgPinnedDb(systemDb, ctx.organizationId).closeFlowGateAdmission({ assistantId: f.assistant.id })).toThrow();
        });
      }
      it("detects stop-before-pause even after re-enable", async () => {
        const f = await admit();
        await db.updateFlow(f.flow.id, { enabled: false });
        await db.updateFlow(f.flow.id, { enabled: true });
        const gateId = shortId();
        await systemDb.openFlowGate({ kind: "review", gate: { ...f.opened.gate }, continuation: { ...f.continuation, id: `review:${gateId}`, gateId } });
        expect((await systemDb.readFlowContinuation(`review:${gateId}`)).continuation?.stoppedAt).toBeTruthy();
      });
      it("refuses a gate on another Assistant's Conversation before creating its checkpoint", async () => {
        const f = await admit();
        const other = await newAssistant();
        const conversation = await db.createConversation({ assistantId: other.id, subjectType: "visitor", subjectId: shortId() });
        const gateId = shortId();
        const id = `review:${gateId}`;
        await expect(systemDb.openFlowGate({ kind: "review", gate: { ...f.opened.gate, conversationId: conversation.id }, continuation: { ...f.continuation, id, gateId, conversationId: conversation.id } })).rejects.toThrow(/does not belong to Assistant/);
        expect((await systemDb.readFlowContinuation(id)).continuation).toBeNull();
      });
    });

    describe("human review requests (#841)", () => {
      it("closes a pending request exactly once", async () => {
        const assistant = await db.createAssistant(ctx.organizationId, { title: "Gate" });
        const conversation = await db.createConversation({
          assistantId: assistant.id,
          subjectType: "visitor",
          subjectId: "visitor-cas",
          title: "Refund",
        });
        const review = await db.table("reviewRequests").insert({
          organizationId: ctx.organizationId,
          assistantId: assistant.id,
          conversationId: conversation.id,
          flowId: "flow-1",
          actionIndex: 0,
          title: "Approve",
          message: "",
          summary: "",
          channel: "email",
          assignees: ["ann@test"],
          inputs: [],
          expiresAt: new Date(Date.now() + 3_600_000).toISOString(),
          haltMessage: "",
          simulated: false,
        });
        const decided = await db.decideReviewRequest(review.id, {
          status: "approved",
          decision: { amount: "5" },
          decidedBy: null,
          decidedByName: "Ann",
          decidedAt: new Date().toISOString(),
        });
        expect(decided).toMatchObject({ status: "approved", decidedByName: "Ann" });
        // A second decision finds nothing pending and writes nothing.
        expect(
          await db.decideReviewRequest(review.id, {
            status: "rejected",
            decision: {},
            decidedBy: null,
            decidedByName: "Bob",
            decidedAt: new Date().toISOString(),
          })
        ).toBeNull();
        expect((await db.table("reviewRequests").get(review.id))?.decidedByName).toBe("Ann");
      });
    });

    describe("platform settings", () => {
      it("stores the platform system-prompt override, defaulting to empty", async () => {
        expect(await db.getPlatformSystemPromptOverride()).toBe("");
        await db.setPlatformSystemPrompt("Rule the platform.", "owner@test");
        expect(await db.getPlatformSystemPromptOverride()).toBe(
          "Rule the platform."
        );
        // Overwrite (single-row upsert), including clearing back to default.
        await db.setPlatformSystemPrompt("", "owner@test");
        expect(await db.getPlatformSystemPromptOverride()).toBe("");
      });
      it("adds platform Eval models to the catalog", async () => {
        const model = {
          provider: "google" as const,
          modelId: `eval-test-${crypto.randomUUID()}`,
          label: "Eval test model",
          contextWindow: 200000,
          inputEurPerMillion: 0.12,
          outputEurPerMillion: 0.48,
          addedBy: "owner@test",
          createdAt: new Date().toISOString(),
        };
        await db.addPlatformEvalModel(model);
        expect(await db.listPlatformEvalModels()).toContainEqual(model);
        await db.removePlatformEvalModel(model.provider, model.modelId);
        expect(await db.listPlatformEvalModels()).not.toContainEqual(model);
        // Removing what is already gone is a no-op, not an error.
        await db.removePlatformEvalModel(model.provider, model.modelId);
      });
    });
  });
}
