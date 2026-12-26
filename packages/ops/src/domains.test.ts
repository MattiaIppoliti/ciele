import { RETENTION_BOUNDS_MESSAGE } from "@agent-hub/core";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import type { Concept, Role } from "@agent-hub/core";
import {
  IMPROVEMENT_PRIORITY_VALUES,
  IMPROVEMENT_STATUS_VALUES,
  MAX_CHANNEL_FORM_FIELDS,
  ticketingLegacyAlertKey,
} from "@agent-hub/core";
import { DEMO_MEMBER, DEMO_ORG, getMockDb } from "@agent-hub/db";
import { createAssistantOp } from "./assistants";
import {
  createFlowOp,
  deleteFlowOp,
  listFlowsOp,
  reorderFlowsOp,
  updateFlowOp,
} from "./flows";
import {
  addSourceOp,
  createFaqOp,
  deleteSourceOp,
  getSourceOp,
  importFaqsOp,
  listCollectionsOp,
  listSourcesOp,
  recrawlSourceOp,
} from "./knowledge";
import {
  publicationStatusOp,
  publishAssistantOp,
  unpublishAssistantOp,
} from "./publish";
import {
  getConversationOp,
  listInboxConversationsOp,
  readConversationsForExportOp,
} from "./inbox";
import {
  getImprovementOp,
  listImprovementsOp,
  updateImprovementOp,
} from "./improvements";
import { OperationError, type OperationContext } from "./operation";
import { setSsoIdentityOp, validateSsoIdentityOp } from "./data";
import {
  createHelpDeskOp,
  createSupportChannelOp,
  setTicketingTargetOp,
  updateSupportChannelOp,
  disconnectTicketingIntegrationOp,
  deleteSupportChannelOp,
  getHelpDeskOp,
  listHelpDesksOp,
  reorderSupportChannelsOp,
  updateHelpDeskOp,
} from "./help-desks";
import {
  createAssistantGoalOp,
  createSkillOp,
  deleteAssistantGoalOp,
  listAlertsOp,
  listAssistantGoalsOp,
  listSkillsOp,
  resolveAlertOp,
  updateAlertOp,
  setAssistantSkillsOp,
  updateAssistantGoalOp,
} from "./configuration";
import {
  createInviteOp,
  createOrgApiKeyOp,
  listInvitesOp,
  listMembersOp,
  listOrgApiKeysOp,
  removeMemberOp,
  resendInviteOp,
  revokeInviteOp,
  revokeOrgApiKeyOp,
  deleteOrgApiKeyOp,
  organizationPatchSchema,
  updateMemberRoleOp,
} from "./organization";
import {
  createOpenAiCompatibleConnectionOp,
  getApiIntegrationOp,
  getSsoConnectionOp,
  listProviderConnectionsOp,
  setApiIntegrationOp,
  setEmbeddingConnectionOp,
  setSsoConnectionOp,
} from "./integrations";

// Sealing is fail-closed since #801 (CYB-02): an operation that stores a
// credential needs a real key here, exactly as it does in production.
const priorEncryptionKey = process.env.APP_ENCRYPTION_KEY;
beforeAll(() => {
  process.env.APP_ENCRYPTION_KEY = "test-encryption-key";
});
afterAll(() => {
  if (priorEncryptionKey === undefined) delete process.env.APP_ENCRYPTION_KEY;
  else process.env.APP_ENCRYPTION_KEY = priorEncryptionKey;
});

const ctx = (over: Partial<OperationContext> = {}): OperationContext => ({
  organizationId: DEMO_ORG.id,
  userId: DEMO_MEMBER.userId,
  role: "editor" as Role,
  db: getMockDb(),
  ...over,
});

const foreignCtx = () => ctx({ organizationId: "some-other-org" });

async function newAssistant(title: string) {
  return createAssistantOp.run(ctx(), { title });
}

describe("SSO identity operations (#662)", () => {
  it("resets then restores validation through the shared port", async () => {
    await getMockDb().setSsoConnection(DEMO_ORG.id, {
      provider: "entra",
      config: { clientId: "client", tenantId: "tenant" },
      encryptedSecret: "plain:test",
    });
    await setSsoIdentityOp.run(ctx({ role: "admin" }), {
      identityClaim: "email",
    });
    expect((await getMockDb().getSsoConnection(DEMO_ORG.id))?.validationStatus).toBe(
      "unvalidated"
    );
    await expect(
      validateSsoIdentityOp.run(
        ctx({
          role: "admin",
          ports: { validateSsoConnection: async () => ({ ok: true }) },
        }),
        {}
      )
    ).resolves.toEqual({ ok: true });
    expect((await getMockDb().getSsoConnection(DEMO_ORG.id))?.validationStatus).toBe(
      "valid"
    );
  });
});

describe("help desk operations", () => {
  it("manages a desk and its ordered escalation channels with org isolation", async () => {
    const desk = await createHelpDeskOp.run(ctx(), {
      name: "Admissions",
      description: "Application support",
    });
    expect((await listHelpDesksOp.run(ctx(), {})).map((item) => item.id)).toContain(
      desk.id
    );
    expect((await getHelpDeskOp.run(ctx(), { id: desk.id })).desk.id).toBe(desk.id);

    const email = await createSupportChannelOp.run(ctx(), {
      helpDeskId: desk.id,
      input: { kind: "email", name: "Email us" },
    });
    const phone = await createSupportChannelOp.run(ctx(), {
      helpDeskId: desk.id,
      input: { kind: "phone", name: "Call us" },
    });
    const reordered = await reorderSupportChannelsOp.run(ctx(), {
      helpDeskId: desk.id,
      orderedIds: [phone.id, email.id],
    });
    expect(reordered.map((channel) => channel.id)).toEqual([phone.id, email.id]);

    await updateHelpDeskOp.run(ctx(), {
      id: desk.id,
      patch: { autoGenerateImprovements: true },
    });
    expect((await getHelpDeskOp.run(ctx(), { id: desk.id })).desk)
      .toMatchObject({ autoGenerateImprovements: true });

    await deleteSupportChannelOp.run(ctx(), {
      helpDeskId: desk.id,
      channelId: email.id,
    });
    expect((await getHelpDeskOp.run(ctx(), { id: desk.id })).channels)
      .toHaveLength(1);

    await expect(getHelpDeskOp.run(foreignCtx(), { id: desk.id }))
      .rejects.toMatchObject({ code: "not_found" });
  });

  it("refuses a channel form with more fields than the Widget can submit, and lets a stored one come down", async () => {
    const fields = (count: number) =>
      Array.from({ length: count }, (_, i) => ({ id: `f-${i}`, type: "short_text" as const, label: `Field ${i}` }));
    const refusal = { code: "invalid_input", message: expect.stringContaining(`at most ${MAX_CHANNEL_FORM_FIELDS} fields`) };
    const desk = await createHelpDeskOp.run(ctx(), { name: "Long form" });
    const input = { kind: "email" as const, name: "Email us" };

    await expect(
      createSupportChannelOp.run(ctx(), { helpDeskId: desk.id, input: { ...input, form: fields(MAX_CHANNEL_FORM_FIELDS + 1) } })
    ).rejects.toMatchObject(refusal);
    const channel = await createSupportChannelOp.run(ctx(), {
      helpDeskId: desk.id,
      input: { ...input, form: fields(MAX_CHANNEL_FORM_FIELDS) },
    });
    const save = (count: number) =>
      updateSupportChannelOp.run(ctx(), { helpDeskId: desk.id, channelId: channel.id, patch: { name: "Write to us", form: fields(count) } });
    await expect(save(MAX_CHANNEL_FORM_FIELDS + 1)).rejects.toMatchObject(refusal);

    // A form stored before the limit: saved at its size or smaller, never larger.
    await getMockDb().updateSupportChannel(channel.id, { form: fields(MAX_CHANNEL_FORM_FIELDS + 10) });
    await expect(save(MAX_CHANNEL_FORM_FIELDS + 11)).rejects.toMatchObject(refusal);
    expect((await save(MAX_CHANNEL_FORM_FIELDS + 10)).form).toHaveLength(MAX_CHANNEL_FORM_FIELDS + 10);
    expect((await save(MAX_CHANNEL_FORM_FIELDS + 5)).form).toHaveLength(MAX_CHANNEL_FORM_FIELDS + 5);
    await expect(save(MAX_CHANNEL_FORM_FIELDS + 6)).rejects.toMatchObject(refusal);
  });

  it("never returns ticketing or channel credentials", async () => {
    const desk = await createHelpDeskOp.run(ctx(), { name: "Secure desk" });
    const channel = await createSupportChannelOp.run(ctx(), {
      helpDeskId: desk.id,
      input: {
        kind: "api_endpoint",
        name: "Ticket API",
        config: {
          url: "https://tickets.example.edu",
          authType: "bearer",
          bearerToken: "channel-secret",
        },
      },
    });
    expect(JSON.stringify(channel)).not.toContain("channel-secret");
    expect(channel.config.hasBearerToken).toBe(true);

    const serialized = JSON.stringify({
      list: await listHelpDesksOp.run(ctx(), {}),
      detail: await getHelpDeskOp.run(ctx(), { id: desk.id }),
    });
    expect(serialized).not.toContain("channel-secret");
  });

  it("does not activate ticketing when the deployment has no ticketing target support", async () => {
    const db = getMockDb();
    const desk = await db.createHelpDesk(DEMO_ORG.id, { name: "Waiting for ticketing" });
    const connection = await db.createApplicationConnection({ organizationId: DEMO_ORG.id, provider: "salesforce", name: "Service org", sealedCredentials: "sealed" });
    const unavailable = { ...db, getHelpDesk: async () => ({ ...desk, ticketingTarget: undefined }) };
    await expect(setTicketingTargetOp.run(ctx({ db: unavailable }), { helpDeskId: desk.id, connectionId: connection.id })).rejects.toThrow(/temporarily unavailable/i);
    expect((await db.getHelpDesk(desk.id))?.ticketingTarget).toBeNull();
  });

  it("names an Organization-owned Salesforce or ServiceNow connection as the ticketing target (#1088)", async () => {
    const db = getMockDb();
    const desk = await createHelpDeskOp.run(ctx(), { name: "Ticket desk" });
    const salesforce = await db.createApplicationConnection({
      organizationId: DEMO_ORG.id,
      provider: "salesforce",
      name: "Service org",
      sealedCredentials: "sealed",
    });
    const servicenow = await db.createApplicationConnection({
      organizationId: DEMO_ORG.id,
      provider: "servicenow",
      name: "Instance",
      sealedCredentials: "sealed",
    });

    const sf = await setTicketingTargetOp.run(ctx(), {
      helpDeskId: desk.id,
      connectionId: salesforce.id,
      table: "ignored",
    });
    expect(sf.ticketingTarget).toEqual({ provider: "salesforce", connectionId: salesforce.id });

    const sn = await setTicketingTargetOp.run(ctx(), {
      helpDeskId: desk.id,
      connectionId: servicenow.id,
      requesterEmailField: "u_email",
    });
    expect(sn.ticketingTarget).toEqual({
      provider: "servicenow",
      connectionId: servicenow.id,
      table: "incident",
      requesterEmailField: "u_email",
    });
    expect(JSON.stringify(sn)).not.toContain("sealed");

    await expect(
      setTicketingTargetOp.run(ctx(), {
        helpDeskId: desk.id,
        connectionId: servicenow.id,
        table: "incident; drop",
      })
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      setTicketingTargetOp.run(ctx(), { helpDeskId: desk.id, connectionId: "missing" })
    ).rejects.toMatchObject({ code: "invalid_input" });
    // Another Organization's desk is not found, whatever connection it names.
    await expect(
      setTicketingTargetOp.run(foreignCtx(), { helpDeskId: desk.id, connectionId: salesforce.id })
    ).rejects.toMatchObject({ code: "not_found" });

    const cleared = await disconnectTicketingIntegrationOp.run(ctx(), { helpDeskId: desk.id });
    expect(cleared.ticketingTarget).toBeNull();
  });

  it("clears the retired-registration Alert once the desk has a target (#1089)", async () => {
    const db = getMockDb();
    const desk = await createHelpDeskOp.run(ctx(), { name: "Legacy desk" });
    await db.raiseAlert(DEMO_ORG.id, {
      type: "integration",
      title: "Reconnect ServiceNow ticketing",
      detail: "",
      sourceKey: ticketingLegacyAlertKey(desk.id),
    });
    const connection = await db.createApplicationConnection({
      organizationId: DEMO_ORG.id,
      provider: "servicenow",
      name: "Instance",
      sealedCredentials: "sealed",
    });
    await setTicketingTargetOp.run(ctx(), { helpDeskId: desk.id, connectionId: connection.id });
    const active = await db.listActiveAlerts(DEMO_ORG.id, 100);
    expect(active.map((alert) => alert.sourceKey)).not.toContain(ticketingLegacyAlertKey(desk.id));
  });

  it("refuses a Member-owned connection as a ticketing target", async () => {
    const db = getMockDb();
    const desk = await createHelpDeskOp.run(ctx(), { name: "Personal desk" });
    const personal = await db.createApplicationConnection({
      organizationId: DEMO_ORG.id,
      provider: "salesforce",
      name: "Mine",
      sealedCredentials: "sealed",
    });
    await db.updateApplicationConnection(personal.id, {
      ownerType: "member",
      ownerMemberId: DEMO_MEMBER.userId,
    });
    await expect(
      setTicketingTargetOp.run(ctx(), { helpDeskId: desk.id, connectionId: personal.id })
    ).rejects.toThrow(/Organization-owned/);
  });
});

describe("skills, goals, and alerts operations", () => {
  it("configures reusable skills and standing goals for an Assistant", async () => {
    const assistant = await newAssistant("Configuration fixture");
    const skill = await createSkillOp.run(ctx(), {
      name: "Tone",
      description: "Use a calm tone",
      prompt: "Be calm and concise.",
    });
    expect((await listSkillsOp.run(ctx(), {})).map((item) => item.id)).toContain(
      skill.id
    );
    await setAssistantSkillsOp.run(ctx(), {
      assistantId: assistant.id,
      skillIds: [skill.id],
    });
    expect((await getMockDb().listAssistantSkills(assistant.id)).map((item) => item.id))
      .toEqual([skill.id]);

    const goal = await createAssistantGoalOp.run(ctx(), {
      assistantId: assistant.id,
      question: "When is tuition due?",
      expectations: { mustCiteSources: true, mustContain: ["October"] },
    });
    await updateAssistantGoalOp.run(ctx(), {
      assistantId: assistant.id,
      goalId: goal.id,
      patch: { status: "quarantined" },
    });
    expect(await listAssistantGoalsOp.run(ctx(), { assistantId: assistant.id }))
      .toEqual([expect.objectContaining({ id: goal.id, status: "quarantined" })]);
    await deleteAssistantGoalOp.run(ctx(), {
      assistantId: assistant.id,
      goalId: goal.id,
    });
  });

  it("lists and resolves operational alerts without crossing organizations", async () => {
    const alert = await getMockDb().raiseAlert(DEMO_ORG.id, {
      type: "system",
      sourceKey: "cli-parity",
      title: "Check configuration",
      detail: "A test alert",
    });
    expect((await listAlertsOp.run(ctx(), {})).map((item) => item.id)).toContain(alert.id);
    expect(await resolveAlertOp.run(ctx(), { id: alert.id }))
      .toMatchObject({ id: alert.id, status: "resolved" });
    await expect(resolveAlertOp.run(foreignCtx(), { id: alert.id }))
      .rejects.toMatchObject({ code: "not_found" });
  });
  it("edits alert fields, controls resolution dates, and rejects foreign or immutable writes", async () => {
    const alert = await ctx().db.raiseAlert(DEMO_ORG.id, { type: "system", title: "Original", detail: "Detail", sourceKey: "edit-test" });
    const next = await updateAlertOp.run(ctx(), { id: alert.id, patch: { type: "crawl", title: "Edited", status: "resolved" } });
    expect(next).toMatchObject({ type: "crawl", title: "Edited", detail: alert.detail, detectedAt: alert.detectedAt, sourceKey: "edit-test", resolvedBy: ctx().userId });
    expect(next.resolvedAt).not.toBeNull();
    expect(await updateAlertOp.run(ctx(), { id: alert.id, patch: { status: "active" } })).toMatchObject({ resolvedAt: null, resolvedBy: null });
    await expect(updateAlertOp.run(foreignCtx(), { id: alert.id, patch: { title: "Foreign" } })).rejects.toMatchObject({ code: "not_found" });
    expect(updateAlertOp.input.safeParse({ id: alert.id, patch: { detectedAt: "invented" } }).success).toBe(false);
    expect(updateAlertOp.input.safeParse({ id: alert.id, patch: { title: "  " } }).success).toBe(false);
  });

});

describe("organization administration operations", () => {
  it("manages invites and role-capped API keys", async () => {
    const adminCtx = ctx({ role: "admin" });
    expect((await listMembersOp.run(adminCtx, {})).length).toBeGreaterThan(0);

    const invite = await createInviteOp.run(adminCtx, {
      role: "viewer",
      email: "viewer@example.edu",
    });
    expect((await listInvitesOp.run(adminCtx, {})).map((item) => item.id)).toContain(
      invite.id
    );
    await revokeInviteOp.run(adminCtx, { id: invite.id });

    const minted = await createOrgApiKeyOp.run(adminCtx, {
      name: "Automation",
      role: "editor",
    });
    expect(minted.secret).toMatch(/^ciele_sk_/);
    expect(minted.apiKey.createdBy).toBe(DEMO_MEMBER.userId);
    expect((await listOrgApiKeysOp.run(adminCtx, {})).map((item) => item.id))
      .toContain(minted.apiKey.id);
    // An active key cannot be deleted; a revoked one can.
    await expect(
      deleteOrgApiKeyOp.run(adminCtx, { id: minted.apiKey.id })
    ).rejects.toMatchObject({ code: "conflict" });
    await revokeOrgApiKeyOp.run(adminCtx, { id: minted.apiKey.id });
    // The database refusing the delete (a row-level rule, a missing policy)
    // is reported, never announced as done.
    const refusing = {
      ...adminCtx,
      db: new Proxy(adminCtx.db, {
        get: (target, prop, receiver) =>
          prop === "deleteRevokedApiKey"
            ? async () => false
            : Reflect.get(target, prop, receiver),
      }),
    };
    await expect(
      deleteOrgApiKeyOp.run(refusing, { id: minted.apiKey.id })
    ).rejects.toMatchObject({ code: "conflict", message: "The API key was not deleted" });
    await deleteOrgApiKeyOp.run(adminCtx, { id: minted.apiKey.id });
    expect((await listOrgApiKeysOp.run(adminCtx, {})).map((item) => item.id))
      .not.toContain(minted.apiKey.id);

    await expect(
      createOrgApiKeyOp.run(adminCtx, { name: "Too powerful", role: "owner" })
    ).rejects.toMatchObject({ code: "invalid_input" });
  });

  it("keeps both retention windows through input validation (#801, CYB-12)", () => {
    // Zod strips undeclared keys, so a field missing from the patch schema is
    // one the console appears to save and does not. traceRetentionDays was
    // exactly that until this test existed.
    expect(
      organizationPatchSchema.parse({
        name: "Acme",
        traceRetentionDays: 30,
        transcriptRetentionDays: 90,
      })
    ).toEqual({ name: "Acme", traceRetentionDays: 30, transcriptRetentionDays: 90 });
    // Null is how an admin says "keep forever" and must survive too.
    expect(
      organizationPatchSchema.parse({ traceRetentionDays: null, transcriptRetentionDays: null })
    ).toEqual({ traceRetentionDays: null, transcriptRetentionDays: null });
    expect(
      organizationPatchSchema.safeParse({ transcriptRetentionDays: 0 }).success
    ).toBe(false);
  });

  it("keeps every Data retention window between one month and five years", () => {
    expect(
      organizationPatchSchema.parse({
        messageRetentionDays: 30,
        improvementRetentionDays: null,
        auditRetentionDays: 1825,
      })
    ).toEqual({ messageRetentionDays: 30, improvementRetentionDays: null, auditRetentionDays: 1825 });
    for (const field of [
      "transcriptRetentionDays",
      "messageRetentionDays",
      "improvementRetentionDays",
      "auditRetentionDays",
    ]) {
      const tooShort = organizationPatchSchema.safeParse({ [field]: 29 });
      expect(tooShort.success, field).toBe(false);
      expect(tooShort.error?.issues[0]?.message).toBe(RETENTION_BOUNDS_MESSAGE);
      expect(organizationPatchSchema.safeParse({ [field]: 1826 }).success, field).toBe(false);
    }
    // Audit records are always swept: there is no keep-forever value.
    expect(organizationPatchSchema.safeParse({ auditRetentionDays: null }).success).toBe(false);
  });

  it("sends an expired invitation again: a new 7-day window on the same link", async () => {
    const adminCtx = ctx({ role: "admin" });
    const invite = await createInviteOp.run(adminCtx, { role: "viewer", email: "late@example.edu" });
    // The mock hands out its own rows, so this is the invitation going stale.
    const stored = (await listInvitesOp.run(adminCtx, {})).find((item) => item.id === invite.id)!;
    stored.expiresAt = new Date(Date.now() - 60_000).toISOString();

    const renewed = await resendInviteOp.run(adminCtx, { id: invite.id });
    expect(renewed).toMatchObject({ id: invite.id, token: invite.token, email: "late@example.edu", role: "viewer" });
    const week = 7 * 24 * 60 * 60 * 1000;
    expect(Date.parse(renewed.expiresAt ?? "")).toBeGreaterThan(Date.now() + week - 5_000);

    expect(resendInviteOp.capability).toBe("members:manage");
    expect(resendInviteOp.effect).toBe("consequential");
    await expect(resendInviteOp.run(adminCtx, { id: "missing-invite" })).rejects.toThrow(/Invite not found/);
    await revokeInviteOp.run(adminCtx, { id: invite.id });
    await expect(resendInviteOp.run(adminCtx, { id: invite.id })).rejects.toThrow(/Invite not found/);
  });

  it("refuses to renew an Owner invitation for anyone but an Owner", async () => {
    const ownerCtx = ctx({ role: "owner" });
    const invite = await createInviteOp.run(ownerCtx, { role: "owner", email: "boss@example.edu" });
    await expect(resendInviteOp.run(ctx({ role: "admin" }), { id: invite.id })).rejects.toThrow(/Only owners/);
    expect((await resendInviteOp.run(ownerCtx, { id: invite.id })).id).toBe(invite.id);
    await revokeInviteOp.run(ownerCtx, { id: invite.id });
  });

  it("requires member-management capability to enumerate invite tokens", () => {
    expect(listInvitesOp.capability).toBe("members:manage");
  });

  it("prevents an admin key from changing or removing an owner", async () => {
    const owner = (await listMembersOp.run(ctx({ role: "admin" }), {})).find(
      (member) => member.role === "owner"
    );
    expect(owner).toBeTruthy();
    await expect(
      updateMemberRoleOp.run(ctx({ role: "admin" }), {
        userId: owner!.userId,
        role: "viewer",
      })
    ).rejects.toMatchObject({ code: "invalid_input" });
    await expect(
      removeMemberOp.run(ctx({ role: "admin" }), { userId: owner!.userId })
    ).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("integration and provider operations", () => {
  it("refuses an idempotency declaration that would fight the credential", async () => {
    // #901. The declaration is admin-supplied and lands in the same header map
    // as the integration's sealed credential, so it is refused on the editor's
    // own round trip rather than filtered at send time where nobody sees it.
    const assistant = await newAssistant("Idempotency fixture");
    const save = (idempotency: { in: "header" | "body"; name: string }) =>
      setApiIntegrationOp.run(ctx(), {
        assistantId: assistant.id,
        input: {
          name: "Ticketing",
          baseUrl: "https://api.example.edu",
          authType: "bearer",
          credential: "secret-token",
          endpoints: [
            {
              id: "create",
              name: "Create ticket",
              purpose: "Open a ticket",
              method: "POST",
              path: "/tickets",
              idempotency,
            },
          ],
        },
      });
    await expect(save({ in: "header", name: "Authorization" })).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(save({ in: "header", name: "X Key" })).rejects.toMatchObject({
      code: "invalid_input",
    });
    await expect(save({ in: "body", name: "meta.id" })).rejects.toMatchObject({
      code: "invalid_input",
    });
    // And the shape an organization actually has, saved and read back.
    await save({ in: "header", name: "Idempotency-Key" });
    const stored = await getApiIntegrationOp.run(ctx(), {
      assistantId: assistant.id,
    });
    expect(stored?.endpoints?.[0]?.idempotency).toEqual({
      in: "header",
      name: "Idempotency-Key",
    });
  });

  it("stores API and SSO credentials while returning only safe projections", async () => {
    const assistant = await newAssistant("Integration fixture");
    await setApiIntegrationOp.run(ctx(), {
      assistantId: assistant.id,
      input: {
        name: "Student API",
        baseUrl: "https://api.example.edu",
        authType: "bearer",
        credential: "secret-token",
        endpoints: [
          {
            id: "courses",
            name: "Courses",
            purpose: "List courses",
            method: "GET",
            path: "/courses",
          },
        ],
      },
    });
    const api = await getApiIntegrationOp.run(ctx(), {
      assistantId: assistant.id,
    });
    expect(api).toMatchObject({ name: "Student API", hasCredential: true });
    expect(api).not.toHaveProperty("encryptedCredential");

    await setSsoConnectionOp.run(ctx({ role: "admin" }), {
      provider: "entra",
      clientId: "client",
      tenantId: "tenant",
      clientSecret: "client-secret",
      identityClaim: "email",
    });
    const sso = await getSsoConnectionOp.run(ctx({ role: "admin" }), {});
    expect(sso).toMatchObject({
      connected: true,
      provider: "entra",
      config: { clientId: "client", tenantId: "tenant", identityClaim: "email" },
      hasClientSecret: true,
    });
    expect(sso).not.toHaveProperty("encryptedSecret");
  });

  it("saves nothing when the egress port refuses the base URL or is unwired", async () => {
    const input = { baseUrl: "http://169.254.169.254/v1", chatModel: "m", contextWindow: 32768 };
    const refused = await createOpenAiCompatibleConnectionOp.run(
      ctx({
        role: "admin",
        ports: { checkOpenAiCompatibleBaseUrl: async () => "This hostname is not allowed" },
      }),
      input
    );
    expect(refused).toEqual({ error: "This hostname is not allowed" });
    const unwired = await createOpenAiCompatibleConnectionOp.run(ctx({ role: "admin" }), input);
    expect(unwired.error).toBeTruthy();
    expect(await listProviderConnectionsOp.run(ctx({ role: "admin" }), {})).toEqual([]);
  });

  it("creates a safe provider projection and selects it for embeddings", async () => {
    const result = await createOpenAiCompatibleConnectionOp.run(
      ctx({ role: "admin", ports: { checkOpenAiCompatibleBaseUrl: async () => null } }),
      {
        displayName: "Local models",
        baseUrl: "http://127.0.0.1:11434/v1",
        chatModel: "llama3",
        contextWindow: 32768,
      }
    );
    expect(result.error).toBeUndefined();
    const connection = result.connection!;
    await setEmbeddingConnectionOp.run(ctx({ role: "admin" }), {
      connectionId: connection.id,
    });
    const listed = await listProviderConnectionsOp.run(ctx({ role: "admin" }), {});
    expect(listed).toEqual([
      expect.objectContaining({
        id: connection.id,
        hasCredential: false,
        preferredForEmbedding: true,
      }),
    ]);
    expect(listed[0]).not.toHaveProperty("encryptedKey");
  });
});

describe("flows operations (#621)", () => {
  it("create/update/reorder/delete round-trip with router invariants", async () => {
    const assistant = await newAssistant("Flows fixture");
    const seeded = await listFlowsOp.run(ctx(), { assistantId: assistant.id });
    expect(seeded.length).toBeGreaterThan(0);
    const defaultFlow = seeded.find((f) => f.isDefault)!;

    const created = await createFlowOp.run(ctx(), {
      assistantId: assistant.id,
      input: { name: "Fees intent", description: "questions about fees" },
    });
    const toggled = await updateFlowOp.run(ctx(), {
      id: created.id,
      patch: { enabled: false },
    });
    expect(toggled.enabled).toBe(false);

    // Trigger/action pairing rule (#541) holds on this surface too.
    await expect(
      updateFlowOp.run(ctx(), {
        id: created.id,
        patch: { trigger: "page_load", actions: ["search_knowledge"] },
      })
    ).rejects.toMatchObject({ code: "invalid_input" });

    // Default behavior is locked: deleting it is a conflict, not a UI gap.
    await expect(
      deleteFlowOp.run(ctx(), { id: defaultFlow.id })
    ).rejects.toMatchObject({ code: "conflict" });

    const reordered = await reorderFlowsOp.run(ctx(), {
      assistantId: assistant.id,
      orderedIds: [created.id, ...seeded.filter((f) => !f.isDefault).map((f) => f.id)],
    });
    expect(reordered[reordered.length - 1].isDefault).toBe(true);

    const deleted = await deleteFlowOp.run(ctx(), { id: created.id });
    expect(deleted.id).toBe(created.id);

    // Cross-org: reads and writes both land not_found.
    await expect(
      listFlowsOp.run(foreignCtx(), { assistantId: assistant.id })
    ).rejects.toBeInstanceOf(OperationError);
  });
});

describe("knowledge operations (#622)", () => {
  it("adds a text Source through the ingest port and deletes it", async () => {
    const assistant = await newAssistant("Knowledge fixture");
    const collection = await getMockDb().createCollection(assistant.id, {
      name: "docs",
    });
    const enqueued: string[] = [];
    const withPorts = ctx({
      ports: {
        enqueueIngest: async (job) => void enqueued.push(job.sourceId),
      },
    });

    const { source } = await addSourceOp.run(withPorts, {
      assistantId: assistant.id,
      collectionId: collection.id,
      name: "Handbook",
      kind: "text",
      rawText: "Tuition is due in October.",
    });
    expect(enqueued).toEqual([source.id]);
    expect((await getSourceOp.run(ctx(), { id: source.id })).id).toBe(source.id);
    expect(
      (await listSourcesOp.run(ctx(), { collectionId: collection.id })).map(
        (s) => s.id
      )
    ).toContain(source.id);
    expect(
      (await listCollectionsOp.run(ctx(), { assistantId: assistant.id })).map(
        (c) => c.id
      )
    ).toContain(collection.id);

    await deleteSourceOp.run(withPorts, { id: source.id });
    await expect(
      getSourceOp.run(ctx(), { id: source.id })
    ).rejects.toMatchObject({ code: "not_found" });
  });

  it("persists FAQs (single + bulk with indexed paths and CSV provenance)", async () => {
    const assistant = await newAssistant("FAQ fixture");
    const collection = await getMockDb().createCollection(assistant.id, {
      name: "faq",
    });
    const persisted: Array<{ path?: string; question: string; sources?: unknown }> = [];
    const withPort = ctx({
      ports: {
        persistFaq: async (args) => {
          persisted.push({
            path: args.pathSuffix,
            question: args.question,
            sources: args.provenance.sources,
          });
          return { id: `c-${persisted.length}` } as unknown as Concept;
        },
      },
    });

    await createFaqOp.run(withPort, {
      assistantId: assistant.id,
      collectionId: collection.id,
      question: "When is tuition due?",
      answer: "October.",
    });
    const { imported } = await importFaqsOp.run(withPort, {
      assistantId: assistant.id,
      collectionId: collection.id,
      fileName: "faqs.csv",
      rows: [
        { question: "Q1", answer: "A1" },
        { question: "Q1", answer: "A1 again" },
      ],
    });
    expect(imported).toBe(2);
    // Bulk rows carry indexed suffixes (no overwrite) and the CSV derivation.
    expect(persisted[1].path).toBe("-0");
    expect(persisted[2].path).toBe("-1");
    expect(persisted[2].sources).toBeTruthy();
    expect(persisted[0].sources).toBeUndefined();
  });

  it("persists the triage verdict on a file Source (#801, CYB-09)", async () => {
    const assistant = await newAssistant("Triage fixture");
    const collection = await getMockDb().createCollection(assistant.id, {
      name: "files",
    });
    const evidence = {
      scanner: "document-triage" as const,
      version: 2,
      sha256: "a".repeat(64),
      verdict: "clean" as const,
      at: "2026-08-30T12:00:00.000Z",
    };
    const { source } = await addSourceOp.run(
      ctx({ ports: { enqueueIngest: async () => {} } }),
      {
        assistantId: assistant.id,
        collectionId: collection.id,
        name: "handbook.pdf",
        kind: "file",
        rawText: "parsed",
        triage: evidence,
      }
    );
    // "This file was checked" is a row, not a claim: the verdict survives on
    // the Source an operator later audits.
    const persisted = await getSourceOp.run(ctx(), { id: source.id });
    expect(persisted.config?.triage).toEqual(evidence);
  });

  it("re-crawl refuses non-website Sources", async () => {
    const assistant = await newAssistant("Crawl fixture");
    const collection = await getMockDb().createCollection(assistant.id, {
      name: "web",
    });
    const { source } = await addSourceOp.run(
      ctx({ ports: { enqueueIngest: async () => {} } }),
      {
        assistantId: assistant.id,
        collectionId: collection.id,
        name: "note",
        kind: "text",
        rawText: "x",
      }
    );
    await expect(
      recrawlSourceOp.run(ctx({ ports: { restartCrawl: async () => {} } }), {
        id: source.id,
      })
    ).rejects.toMatchObject({ code: "invalid_input" });
  });
});

describe("publish operations (#623)", () => {
  it("publish → status → unpublish with cache invalidation via port", async () => {
    const assistant = await newAssistant("Publish fixture");
    const invalidated: string[] = [];
    const withPort = ctx({
      role: "admin",
      ports: { invalidatePublication: (id) => void invalidated.push(id) },
    });

    const before = await publicationStatusOp.run(ctx(), {
      assistantId: assistant.id,
    });
    expect(before.published).toBe(false);

    const { version } = await publishAssistantOp.run(withPort, {
      assistantId: assistant.id,
    });
    expect(version).toBeGreaterThan(0);
    const after = await publicationStatusOp.run(ctx(), {
      assistantId: assistant.id,
    });
    expect(after.published).toBe(true);

    await unpublishAssistantOp.run(withPort, { assistantId: assistant.id });
    const gone = await publicationStatusOp.run(ctx(), {
      assistantId: assistant.id,
    });
    expect(gone.published).toBe(false);
    expect(invalidated).toEqual([assistant.id, assistant.id]);
  });
});

describe("inbox operations (#624)", () => {
  it("lists org conversations and reads a guarded transcript", async () => {
    const conversations = await listInboxConversationsOp.run(ctx(), {});
    expect(conversations.length).toBeGreaterThan(0);
    const first = conversations[0];

    const detail = await getConversationOp.run(ctx(), { id: first.id });
    expect(detail.conversation.id).toBe(first.id);
    expect(Array.isArray(detail.messages)).toBe(true);

    await expect(
      getConversationOp.run(foreignCtx(), { id: first.id })
    ).rejects.toMatchObject({ code: "not_found" });

    const exportReads = await readConversationsForExportOp.run(ctx(), {
      query: { conversationIds: [first.id, "not-a-real-id"] },
      limit: 500,
    });
    // Forged ids silently drop; real ones come back with their messages.
    expect(exportReads.rows).toHaveLength(1);
    expect(exportReads.rows[0].conversation.id).toBe(first.id);
  });

  it("pins, records feedback, and deletes a conversation", async () => {
    const target = (await listInboxConversationsOp.run(ctx(), {}))[0];
    const { setConversationPinnedOp, sendConversationFeedbackOp, deleteConversationOp } =
      await import("./inbox");
    expect(await setConversationPinnedOp.run(ctx(), { id: target.id, pinned: true }))
      .toMatchObject({ id: target.id, pinned: true });
    expect(
      await sendConversationFeedbackOp.run(ctx(), {
        id: target.id,
        text: "Please follow up",
      })
    ).toMatchObject({ metadata: { feedbackText: "Please follow up" } });
    await deleteConversationOp.run(ctx(), { id: target.id });
    await expect(getConversationOp.run(ctx(), { id: target.id }))
      .rejects.toMatchObject({ code: "not_found" });
  });
});

describe("improvements operations (#625)", () => {
  it("lists, reads detail, updates with notification port", async () => {
    const items = await listImprovementsOp.run(ctx(), {});
    expect(items.length).toBeGreaterThan(0);
    const target = items[0];

    const detail = await getImprovementOp.run(ctx(), { id: target.id });
    expect(detail.improvement.id).toBe(target.id);

    const notified: string[] = [];
    const updated = await updateImprovementOp.run(
      ctx({
        ports: {
          notifyImprovementUpdate: async ({ updated: u }) =>
            void notified.push(u.id),
        },
      }),
      { id: target.id, patch: { priority: "high" } }
    );
    expect(updated.priority).toBe("high");
    expect(notified).toEqual([target.id]);

    await expect(
      updateImprovementOp.run(foreignCtx(), {
        id: target.id,
        patch: { priority: "low" },
      })
    ).rejects.toMatchObject({ code: "not_found" });
  });

  // The mock Db stores whatever it is handed, so this schema is the only
  // gate the demo and every mock-backed test have. Postgres also refuses an
  // unknown value and a null priority (`not null`, #1043), but only after the
  // request is already in flight, and as a 500.
  it("accepts only the lanes and priorities the board has", () => {
    const patch = (value: Record<string, unknown>) =>
      updateImprovementOp.input.safeParse({ id: "i1", patch: value }).success;

    for (const status of IMPROVEMENT_STATUS_VALUES) {
      expect(patch({ status })).toBe(true);
    }
    for (const priority of IMPROVEMENT_PRIORITY_VALUES) {
      expect(patch({ priority })).toBe(true);
    }
    // "none" is the cleared priority; null is not a value the column holds.
    expect(patch({ priority: null })).toBe(false);
    expect(patch({ priority: "urgent" })).toBe(false);
    expect(patch({ status: "blocked" })).toBe(false);
    expect(patch({ status: null })).toBe(false);
  });
});
