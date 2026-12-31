"use server";
import { readReactionRecords } from "@/lib/inbox/reaction-records";
import { MAX_INVITES_PER_SUBMIT, parseInviteEmails, planInvites, type InviteOutcome } from "@/lib/invite-emails";

import { z, ZodError } from "zod";
import { uploadBrandingImage } from "@/lib/storage/branding-images";
import type {
  ApiEndpointSpec,
  ApiIntegrationAuthType,
  Assistant,
  AssistantPatch,
  ApplicationConnection,
  SlackBotConfig,
  Conversation,
  ConnectorActionSettings,
  ConnectorLoader,
  FlowActionSettings,
  FlowInput,
  FlowPatch,
  FeedbackReactionId,
  GoalExpectations,
  GoalStatus,
  Improvement,
  ImprovementAssociationPage,
  Memory,
  MemoryDocument,
  ImprovementListItem,
  ImprovementMessageLink,
  ImprovementPatch,
  ImprovementProposal,
  ImprovementQuery,
  ImprovementStatus,
  InboxConversation,
  InboxFacets,
  InboxPage,
  InboxQuery,
  BrandingImageKind,
  ProfilePatch,
  Project,
  ProjectPatch,
  Provider,
  ProviderConnectionProvider,
  RecrawlSchedule,
  Role,
  Skill,
  SkillInput,
  SkillPatch,
  SourceStatus,
  SsoProviderKind,
  StoredMessage,
  SupportChannelInput,
  SupportChannelPatch,
  WebsiteCrawlerProvider,
} from "@agent-hub/core";
import { connectorAction } from "@agent-hub/core";
import { capabilitiesAllow, isInviteExpired, modelSelector, thrownMessage } from "@agent-hub/core";
import {
  isSupabaseConfigured,
  raiseImprovement,
  type Db,
} from "@agent-hub/db";

import { SSO_GATE_COOKIE, isGateValidForOrg } from "@/lib/sso";
import {
  listEscalationDesks,
  type EscalationHelpDesk,
} from "@/lib/escalation-desks";
import {
  IMPROVEMENT_LANE_PAGE_SIZE,
  type ImprovementLanePage,
} from "@/lib/improvements";
import {
  beginWebsiteCrawl,
  embedConcept,
  revokeApplicationConnectionCredentials,
  enqueueDraftProposalJob,
  enqueueIngestJob,
  extractSourceText,
  finalizeWebsiteCrawl,
  testApiRequest,
  connectorAlertKey,
  chatModelOptions,
  createVisionReader,
  type ChatModelOption,
  dbConnectorRuntime,
  loadConnectorOptions,
  testConnectorAction,
  testConnectorConnection,
  type ConnectorError,
  type ConnectorOption,
  type ConnectorOutcome,
  testOpenAiCompatibleConnection,
  updateWebsiteSourceConfiguration,
  type ApiRequestTestResult,
  type OpenAiCompatibleTestResult,
} from "@agent-hub/agent";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { ACTIVE_ORG_COOKIE } from "@/lib/auth";
import { actionRefusal } from "@/lib/action-error";
import { isPublicDemo } from "@/lib/demo/mode";
import { DEMO_API_REQUEST, DEMO_MODEL_TEST, demoConnectorOutcome } from "@/lib/demo/outcomes";
import { refuseInPublicDemo } from "@/lib/demo/refusal";
import { requireMember, requireSession } from "@/lib/authz";
import { checkUploadAllowance, uploadThrottledMessage } from "@/lib/upload-limit";
import {
  checkAttachment,
  checkAttachmentAllowance,
  isImageAttachment,
  sealAttachment,
} from "@/lib/attachments";
import { orgMutation, revalidateEntities } from "@/lib/org-mutation";
import { runOperation } from "@/lib/operations";
import { availableEvaluationModels, evaluationModelsForStage, allEvaluationModels } from "@/lib/evaluation-models";
import {
  discoverPlatformModel,
  listDiscoverableModels,
  type CatalogModelOption,
} from "@/lib/platform-model-discovery";
import {
  createEvaluationDatasetOp,
  evaluationDatasetSchema,
  evaluationRunSchema,
  startEvaluationRunOp,
  acceptSuggestedFixOp,
  dismissSuggestedFixOp,
  addSourceOp,
  createAssistantOp,
  createFaqOp,
  createOrgFaqOp,
  getOrgFaqOp,
  getDocumentSummaryOp,
  extractSourceMemoriesOp,
  forgetKnowledgeMemoryOp,
  listDocumentMemoriesOp,
  restoreKnowledgeMemoryOp,
  getSourceDocumentOp,
  listDocumentChunksOp,
  importOrgFaqsOp,
  updateOrgFaqOp,
  createApplicationImportOp,
  deleteApplicationImportOp,
  setApplicationImportAssistantsOp,
  setApplicationImportEnabledOp,
  syncApplicationImportNowOp,
  updateApplicationImportConfigurationOp,
  createFlowOp,
  createHelpDeskOp,
  createSupportChannelOp,
  setTicketingTargetOp,
  createSkillOp,
  createAssistantGoalOp,
  deleteAssistantOp,
  deleteFromTrashOp,
  restoreFromTrashOp,
  type TrashRestored,
  deleteFlowOp,
  deleteHelpDeskOp,
  deleteSupportChannelOp,
  deleteSkillOp,
  deleteAssistantGoalOp,
  deleteMemoryOp,
  deleteSourceOp,
  deleteSourcesOp,
  unlinkSourceOp,
  unlinkSourcesOp,
  duplicateAssistantOp,
  importFaqsOp,
  listSubjectMemoriesOp,
  publishAssistantOp,
  replaceEmailAddressOp,
  setEmailAddressOp,
  requestApplicationReconsentOp,
  OperationError,
  recrawlSourceOp,
  setDirectAccessOp,
  setDocumentExcludedOp,
  setDocumentsExcludedOp,
  setSourceLinksOp,
  reorderFlowsOp,
  reorderSupportChannelsOp,
  republishOp,
  unpublishAssistantOp,
  updateAssistantOp,
  updateHelpDeskOp,
  updateSupportChannelOp,
  updateSkillOp,
  updateAssistantGoalOp,
  updateFlowOp,
  updateImprovementOp,
  listImprovementValidationsOp,
  listImprovementsPageOp,
  recordImprovementValidationOp,
  requestImprovementReplayOp,
  setMemorySettingsOp,
  wipeSubjectMemoriesOp,
  disconnectTicketingIntegrationOp,
  setAssistantSkillsOp,
  resolveAlertOp,
  updateAlertOp,
  renameSourceOp,
  createInviteOp,
  listInvitesOp,
  listMembersOp,
  createOrgApiKeyOp,
  removeMemberOp,
  resendInviteOp,
  revokeInviteOp,
  revokeOrgApiKeyOp,
  deleteOrgApiKeyOp,
  updateMemberRoleOp,
  setOrgBudgetOp,
  updateOrganizationOp,
  leaveOrganizationOp,
  createFederatedProviderConnectionOp,
  createOpenAiCompatibleConnectionOp,
  createProviderApiKeyOp,
  deleteCrawlerConnectionOp,
  setCrawlerConnectionOp,
  deleteApiIntegrationOp,
  deleteProviderConnectionOp,
  disconnectSsoConnectionOp,
  setApiIntegrationOp,
  setEmbeddingConnectionOp,
  setSsoConnectionOp,
  deleteConversationOp,
  getInboxConversationReviewOp,
  getInboxFacetsOp,
  INBOX_SUMMARY_WINDOW_LIMIT,
  listInboxPageOp,
  readConversationsForExportOp,
  readInboxSummaryWindowOp,
  sendConversationFeedbackOp,
  setConversationLegalHoldOp,
  setConversationPinnedOp,
  desksWithAvailableOperator,
  setMessageFeedbackOp,
  validateSsoIdentityOp,
  createProjectOp,
  deleteProjectOp,
  getProjectOp,
  updateProjectOp,
  writeProjectDocumentOp,
  createTaskOp,
  listTasksOp,
  type MemoryDocumentView,
} from "@ciele/ops";
import type { EmailAddressState, InboxConversationDetail } from "@ciele/ops";
import { FAQ_CSV_MAX_BYTES, parseFaqCsv, serializeFaqCsv } from "@/lib/faq-csv";
import { websiteUrlProblem } from "@/lib/website-url";
import {
  addPlatformEvalModel,
  removePlatformEvalModel,
  isPlatformOwner,
  listPlatformEvalModels,
  setPlatformSystemPrompt,
} from "@/lib/platform";
import { getDb } from "@/lib/data";
import { getWidgetDb } from "@/lib/widget-db";
import { getRuntimeDb } from "@/lib/runtime-db";
import { starterSkills, type StarterSkill } from "@/lib/composer/skills";
import { discoverScopesKeepingCredentials } from "@/lib/application-discovery";
import { saveSlackBotSettings } from "@/lib/slack/settings";
import { can } from "@/lib/rbac";
import { onSource } from "@/lib/source-links";
import { canDeleteApplicationConnection } from "@/lib/application-connections";
import { improvementTaskRows, type ImprovementTaskRow } from "@/lib/work/improvement-tasks";
import { MAX_AGENT_ITERATIONS } from "@agent-hub/agent/client";
import {
  INBOX_EXPORT_MAX_CONVERSATIONS,
  conversationExportRows,
  type ConversationExportRow,
} from "@/lib/inbox/conversation-export";
import { resolveHome } from "@/lib/server-start-page";
import { createSupabaseServerClient } from "@/lib/supabase/server";
import {
  isSupabaseServiceConfigured,
  objectStorageClient,
} from "@/lib/supabase/service";
import {
  downloadKnowledgeOriginal,
  uploadKnowledgeOriginal,
  uploadPublicImageFromForm,
  validateKnowledgeFile,
} from "@/lib/storage/assets";

// --- Auth & organization ----------------------------------------------------

export async function signOutAction() {
  // An operator who signs out is Away (#1084): nobody should be assigned a
  // waiting Visitor they will never see. Best effort, a Member who never set
  // a status has nothing to clear.
  try {
    const { session, db } = await requireMember("member");
    const [presence] = await db
      .table("operatorPresence")
      .list({ organizationId: session.organization.id, memberId: session.userId });
    if (presence?.status === "available") {
      await db.table("operatorPresence").update(presence.id, { status: "away" });
    }
  } catch {
    /* signing out must never fail on a status */
  }
  if (isSupabaseConfigured()) {
    const supabase = await createSupabaseServerClient();
    // This device only. Auth's own default ends every session, and an ended
    // session now stops at its next click (20261229120000).
    await supabase.auth.signOut({ scope: "local" });
  }
  redirect("/login");
}

export async function createOrganizationAction(name: string) {
  refuseInPublicDemo();
  const session = await requireSession();
  const db = await getDb();
  const organizationId = await db.createOrganization(name.trim());
  const { recordAuditOutcome } = await import("@ciele/ops");
  await recordAuditOutcome({ organizationId, userId: session.userId, role: "owner", actorEmail: session.email, db }, { operation: "organization.create", effect: "write", entities: [{ kind: "organization", id: organizationId }], outcome: "ok" });
  revalidatePath("/", "layout");
  redirect(await resolveHome());
}

/**
 * Org switcher: persists which Organization the caller is browsing. Only
 * takes effect for multi-org members and platform superusers, a regular
 * single-org member has nothing else to switch to. Re-checks visibility via
 * getCurrentOrg before persisting so a user can't point the cookie at an
 * org RLS wouldn't otherwise let them see.
 */
export async function switchOrganizationAction(organizationId: string) {
  await requireSession();
  const db = await getDb();
  const target = await db.getCurrentOrg(organizationId);
  if (!target) throw actionRefusal("Organization not found");
  const cookieStore = await cookies();
  cookieStore.set(ACTIVE_ORG_COOKIE, organizationId, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
  });
  revalidatePath("/", "layout");
}

/** The Organization's name, logo, branding and retention. */
export async function updateOrganizationAction(patch: z.input<typeof updateOrganizationOp.input>) {
  return runOperation(updateOrganizationOp, patch);
}

export async function uploadOrganizationLogoAction(
  formData: FormData,
): Promise<{ logoUrl?: string; error?: string }> {
  const { db, session } = await requireMember("organization:edit");
  const uploaded = await uploadPublicImageFromForm(objectStorageClient(), formData, {
    organizationId: session.organization.id,
    kind: "organization",
  });
  if (uploaded.error !== undefined) return { error: uploaded.error };

  await runOperation(updateOrganizationOp, { logoUrl: uploaded.publicUrl });
  revalidatePath("/", "layout");
  return { logoUrl: uploaded.publicUrl };
}

export async function uploadBrandingImageAction(
  kind: BrandingImageKind,
  formData: FormData,
): Promise<{ url?: string; error?: string }> {
  const { session } = await requireMember("organization:edit");
  if (kind !== "wide" && kind !== "social") return { error: "Choose an image file" };
  const uploaded = await uploadBrandingImage(objectStorageClient(), formData, {
    organizationId: session.organization.id,
    kind,
  });
  if (uploaded.error !== undefined) return { error: uploaded.error };
  await runOperation(updateOrganizationOp, {
    branding: kind === "wide" ? { wideLogoPath: uploaded.path } : { socialImagePath: uploaded.path },
  });
  return { url: uploaded.publicUrl };
}

/** Daily AI budget for the org. Admin+ (same gate as provider keys). */
export async function updateOrgBudgetAction(input: {
  dailyTokenLimit: number | null;
  dailyEuroLimit: number | null;
  enforcement: "notify" | "block";
}): Promise<void> {
  await runOperation(setOrgBudgetOp, input);
}

/** Weekly self-improvement (compost) opt-out. Admin+ (same gate as the budget). */
export async function updateCompostOptOutAction(
  optOut: boolean,
): Promise<void> {
  await orgMutation(
    { operation: { name: "organization.compost.update", effect: "write" }, capability: "organization:edit", entities: [{ kind: "aiSettings" }] },
    ({ db, session }) => db.setCompostOptOut(session.organization.id, optOut),
  );
}

/**
 * Org-level long-term memory toggle (#664), off by default. While off,
 * nothing is extracted and nothing is recalled, flipping it on is the one
 * deliberate act that enables the capability for every assistant.
 */
export async function updateMemoryEnabledAction(enabled: boolean): Promise<void> {
  await runOperation(setMemorySettingsOp, { enabled });
}

/**
 * Admin memory lookup (#666): one subject's stored memories, newest first.
 * Read-only, so any Member may look, mirroring the memories-table RLS.
 */
export async function listSubjectMemoriesAction(
  subjectId: string
): Promise<Memory[]> {
  return runOperation(listSubjectMemoriesOp, { subjectId });
}

/**
 * Erasure, one item (#666). The memory must belong to the given subject in
 * the caller's Organization, a forged id from another org deletes nothing.
 */
export async function deleteSubjectMemoryAction(
  _subjectId: string,
  memoryId: string
): Promise<void> {
  await runOperation(deleteMemoryOp, { id: memoryId });
}

/** Erasure, whole subject (#666): complete and immediate, GDPR requests. */
export async function wipeSubjectMemoriesAction(subjectId: string): Promise<void> {
  await runOperation(wipeSubjectMemoriesOp, { subjectId });
}

/**
 * Which Provider Connection embeds this Organization's knowledge (#437).
 * `null` returns to the runtime's automatic provider order. Changing it does
 * not re-embed anything already stored, see the card's own warning.
 */
export async function updateEmbeddingConnectionAction(
  connectionId: string | null,
): Promise<void> {
  await runOperation(setEmbeddingConnectionOp, { connectionId });
}

/** Owner opt-in for Member-owned, Preview-only local AI subscriptions. */
export async function updatePersonalAiSubscriptionsAllowedAction(
  allowed: boolean,
): Promise<void> {
  await orgMutation(
    { operation: { name: "organization.personalSubscriptions.update", effect: "consequential" }, capability: "personalSubscriptions:manage", entities: [{ kind: "aiSettings" }] },
    ({ db, session }) =>
      db.setPersonalAiSubscriptionsAllowed(session.organization.id, allowed),
  );
}

// --- Members & invites --------------------------------------------------------

/**
 * Admins and owners edit roles; only owners may grant or revoke ownership.
 * The same asymmetry is enforced by RLS (20260728120000), this check is the
 * one that produces a readable error instead of a silent no-op update.
 */
export async function updateMemberRoleAction(userId: string, roleId: string) {
  return runOperation(updateMemberRoleOp, { userId, roleId });
}

export async function removeMemberAction(userId: string) {
  const { session } = await requireMember();
  if (userId === session.userId) {
    await runOperation(leaveOrganizationOp, {});
  } else {
    await runOperation(removeMemberOp, { userId });
  }
}

/**
 * One invite per address typed into the box, or a single link with no email
 * when it is empty (#1074). The text is parsed here as well as in the form,
 * with the operation's own email schema: a bad address refuses the whole
 * submit before any invite exists.
 *
 * Safe to retry. An address with a pending invite or a membership is skipped
 * and reported, and one that fails does not stop the rest: the outcome names
 * it, and the form keeps only those in the box for the next attempt.
 */
export async function createInvitesAction(roleId: string, emailsText: string) {
  const { emails, invalid, tooMany } = parseInviteEmails(emailsText);
  if (invalid.length) throw actionRefusal(`Not an email address: ${invalid.join(", ")}`);
  if (tooMany) throw actionRefusal(`Invite at most ${MAX_INVITES_PER_SUBMIT} people at a time`);
  const invite = (email?: string) =>
    runOperation(createInviteOp, email ? { roleId, email } : { roleId });
  const outcome: InviteOutcome<Awaited<ReturnType<typeof invite>>> & { renewed: Awaited<ReturnType<typeof invite>>[] } = {
    created: [],
    renewed: [],
    alreadyInvited: [],
    alreadyMembers: [],
    failed: [],
  };
  if (!emails.length) {
    outcome.created.push(await invite());
    return outcome;
  }
  const [invites, members] = await Promise.all([
    runOperation(listInvitesOp, {}),
    runOperation(listMembersOp, {}),
  ]);
  const now = new Date();
  const plan = planInvites(
    emails,
    {
      invited: invites.map((item) => item.email),
      members: members.map((member) => member.email),
      expired: invites.filter((item) => isInviteExpired(item, now)),
    },
    roleId
  );
  outcome.alreadyInvited = plan.alreadyInvited;
  outcome.alreadyMembers = plan.alreadyMembers;
  // An expired invitation is sent again, never duplicated: same link, same
  // Role, another 7 days.
  for (const stale of plan.renew) {
    try {
      outcome.renewed.push(await runOperation(resendInviteOp, { id: stale.id }));
    } catch (error) {
      outcome.failed.push({ email: stale.email, message: thrownMessage(error, "Could not send the invitation again") });
    }
  }
  // An expired invitation for another Role gives way to a new one with the Role
  // just picked. Revoked first, so a retry never finds the two side by side.
  const replaced = new Map(plan.replace.map((stale) => [stale.email.toLowerCase(), stale.id]));
  for (const email of [...replaced.keys(), ...plan.create]) {
    try {
      const staleId = replaced.get(email);
      if (staleId) await runOperation(revokeInviteOp, { id: staleId });
      outcome.created.push(await invite(email));
    } catch (error) {
      outcome.failed.push({ email, message: thrownMessage(error, "Could not create the invite") });
    }
  }
  return outcome;
}

export async function revokeInviteAction(inviteId: string) {
  await runOperation(revokeInviteOp, { id: inviteId });
}

/**
 * Sends an invitation again: another 7 days on the same link, which is the
 * one the admin then copies and passes on. Returns the renewed invitation.
 */
export async function resendInviteAction(inviteId: string) {
  return runOperation(resendInviteOp, { id: inviteId });
}

// --- Organization API keys (#618) --------------------------------------------

/**
 * Mints an org API key. The plaintext secret is returned ONCE from here and
 * never stored, the Db seam only ever sees its hash and displayable hint.
 * The key's Role is capped at the creator's: a key acts as a delegate of the
 * human who minted it and can never out-rank them.
 */
export async function createApiKeyAction(name: string, roleId: string) {
  return runOperation(createOrgApiKeyOp, {
    name: name.trim() || "Untitled key",
    roleId,
  });
}

export async function deleteApiKeyAction(keyId: string) {
  await runOperation(deleteOrgApiKeyOp, { id: keyId });
}

export async function revokeApiKeyAction(keyId: string) {
  await runOperation(revokeOrgApiKeyOp, { id: keyId });
}

// --- Profile ----------------------------------------------------------------

/** The signed-in caller's own profile, not org-scoped, no role gate. */
export async function updateProfileAction(patch: ProfilePatch) {
  refuseInPublicDemo();
  await requireSession();
  const db = await getDb();
  const profile = await db.updateProfile(patch);
  // Synchronous on purpose. The sidebar renders this Profile (name, avatar),
  // and only a revalidation that runs before the response is flushed carries
  // the refreshed tree back with it; inside `after()` the purge lands once the
  // client has already stopped listening, so the shell stays stale until the
  // next navigation. The form reconciles its fields from the returned Profile.
  revalidatePath("/", "layout");
  return profile;
}

export async function uploadProfileAvatarAction(
  formData: FormData,
): Promise<{ avatarUrl?: string; error?: string }> {
  refuseInPublicDemo();
  // Any Member may set their own photo; the object path is scoped to the
  // caller's active Organization prefix, matching the storage layout.
  const { db, session } = await requireMember();
  const uploaded = await uploadPublicImageFromForm(objectStorageClient(), formData, {
    organizationId: session.organization.id,
    kind: "profile",
  });
  if (uploaded.error !== undefined) return { error: uploaded.error };

  await db.updateProfile({ avatarUrl: uploaded.publicUrl });
  revalidatePath("/", "layout");
  return { avatarUrl: uploaded.publicUrl };
}

// --- Platform (Ciele) settings ------------------------------------------------

/**
 * Updates the platform-wide system prompt. This is a Ciele-owner surface, not
 * an org one: it is gated on PLATFORM_OWNER_EMAIL, not on org roles, and is
 * invisible to every other user (see lib/platform.ts).
 */
export async function updatePlatformPromptAction(prompt: string) {
  const session = await requireSession();
  if (!isPlatformOwner(session.email)) {
    // Says no more than that: the platform prompt is invisible to everyone else.
    throw actionRefusal("Not allowed");
  }
  await setPlatformSystemPrompt(prompt.trim(), session.email);
  revalidatePath("/settings/ai");
}

/**
 * The AI Gateway's text models, each marked when the shared catalog already
 * has it. Platform-owner only, like the prompt above.
 */
export async function listDiscoverablePlatformModelsAction(): Promise<
  | { ok: true; models: (CatalogModelOption & { added: boolean })[] }
  | { ok: false; error: string }
> {
  // Read when Settings opens; the public demo has no key to ask a provider with.
  if (isPublicDemo()) return { ok: true, models: [] };
  const session = await requireSession();
  if (!isPlatformOwner(session.email))
    return { ok: false, error: "Only a Ciele platform admin can view the model catalog." };
  try {
    const [models, addedModels] = await Promise.all([
      listDiscoverableModels(),
      listPlatformEvalModels(),
    ]);
    const added = new Set(allEvaluationModels([], addedModels).map(modelSelector));
    return {
      ok: true,
      models: models.map((model) => ({ ...model, added: added.has(modelSelector(model)) })),
    };
  } catch (error) {
    return { ok: false, error: thrownMessage(error, "Could not load the model catalog.") };
  }
}

const platformModelIdentity = z.object({
  provider: z.enum(["google", "anthropic", "openai"]),
  modelId: z.string().trim().min(1).max(160).regex(/^[\w./:-]+$/),
});

/**
 * Adds one AI Gateway text model to the shared catalog, with the name and EUR
 * prices the Gateway and the ECB rate give it. Platform-owner only.
 */
export async function addPlatformModelAction(
  input: z.input<typeof platformModelIdentity>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await requireSession();
  if (!isPlatformOwner(session.email))
    return { ok: false, error: "Only a Ciele platform admin can add models." };
  const parsed = platformModelIdentity.safeParse(input);
  if (!parsed.success)
    return { ok: false, error: "Choose a provider and enter a valid model ID." };
  const identity = parsed.data;
  try {
    const existing = allEvaluationModels([], await listPlatformEvalModels());
    if (existing.some((model) => modelSelector(model) === modelSelector(identity)))
      return { ok: false, error: "This model is already in the catalog." };
    const model = await discoverPlatformModel(identity.provider, identity.modelId);
    await addPlatformEvalModel({
      ...model,
      addedBy: session.email,
      createdAt: new Date().toISOString(),
    });
  } catch (error) {
    return { ok: false, error: thrownMessage(error, "Could not add the model.") };
  }
  // Every model picker reads the catalog: settings, Eval, the Assistant
  // editor and the Teammate pages.
  revalidatePath("/", "layout");
  return { ok: true };
}

/**
 * Takes one model out of the shared catalog, so no picker offers it again. An
 * Assistant or Teammate already set to it keeps its stored model ID.
 * Platform-owner only.
 */
export async function removePlatformModelAction(
  input: z.input<typeof platformModelIdentity>,
): Promise<{ ok: true } | { ok: false; error: string }> {
  const session = await requireSession();
  if (!isPlatformOwner(session.email))
    return { ok: false, error: "Only a Ciele platform admin can remove models." };
  const parsed = platformModelIdentity.safeParse(input);
  if (!parsed.success) return { ok: false, error: "Choose a valid model." };
  try {
    await removePlatformEvalModel(parsed.data.provider, parsed.data.modelId);
  } catch (error) {
    return { ok: false, error: thrownMessage(error, "Could not remove the model.") };
  }
  revalidatePath("/", "layout");
  return { ok: true };
}

// --- Eval -----------------------------------------------------------------------

/** Every failing field, so a rejected upload says which example to fix. */
function issuesMessage(error: ZodError): string {
  return error.issues
    .map((issue) => `${issue.path.join(".")}: ${issue.message}`)
    .join("; ");
}

/** Takes the uploaded file's parsed JSON as it is; the schema decides. */
export async function createEvaluationDatasetAction(
  input: unknown,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const parsed = evaluationDatasetSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: issuesMessage(parsed.error) };
  try {
    const { id } = await runOperation(createEvaluationDatasetOp, parsed.data);
    return { ok: true, id };
  } catch (error) {
    return { ok: false, error: thrownMessage(error, "Could not save the dataset.") };
  }
}

/**
 * Runs synchronously, so it inherits the Eval page's `maxDuration`. A run the
 * platform kills mid-way reads as failed later (`settleStaleEvaluationRun`).
 */
export async function startEvaluationRunAction(
  input: unknown,
): Promise<
  | { ok: true; id: string; status: "completed" | "failed"; error: string | null }
  | { ok: false; error: string }
> {
  const parsed = evaluationRunSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: issuesMessage(parsed.error) };
  try {
    return { ok: true, ...(await runOperation(startEvaluationRunOp, parsed.data)) };
  } catch (error) {
    return { ok: false, error: thrownMessage(error, "Could not start the run.") };
  }
}

// --- Assistants ----------------------------------------------------------------

export async function createAssistantAction(input: {
  title: string;
  nickname?: string;
  description?: string;
}) {
  const assistant = await runOperation(createAssistantOp, input);
  redirect(`/assistants/${assistant.id}`);
}

export async function updateAssistantAction(id: string, patch: AssistantPatch) {
  if (patch.voice?.enabled) {
    const { db, organizationId } = await requireMember("assistants:edit", { assistantId: id });
    const assistant = await db.getAssistant(id);
    if (!assistant || assistant.organizationId !== organizationId) throw actionRefusal("Assistant not found");
    const { validateVoiceSelection } = await import("@/lib/voice-http");
    await validateVoiceSelection(await db.listProviderConnections(organizationId), patch.voice);
  }
  await runOperation(updateAssistantOp, { id, patch });
}

/**
 * Runs an api_request flow-action config against its endpoint with sample
 * template values so an editor can preview the outcome. Editor-gated; secrets
 * in the config are used to make the call but never returned to the browser
 * (the result carries only status, a bounded excerpt, extracted values and a
 * generic error, see api-request.ts).
 */
export async function testApiRequestAction(
  settings: NonNullable<FlowActionSettings["api_request"]>,
): Promise<ApiRequestTestResult> {
  // The public demo sends nothing out: it answers what a good call answers.
  if (isPublicDemo()) return DEMO_API_REQUEST;
  await requireMember("apiIntegrations:edit");
  return testApiRequest(settings);
}

/**
 * The Connector runtime for the builder (#839): the service Db so a refreshed
 * token or a reauthorization mark can be written back, scoped to the Member's
 * Organization by the runtime itself; personal Connections allowed, the
 * builder is an operator surface.
 */
async function builderConnectorRuntime() {
  const { organizationId, session } = await requireMember("flows:edit");
  return dbConnectorRuntime(getWidgetDb(), organizationId, {
    allowPersonal: true,
    memberId: session.userId,
  });
}

/** Values from the connected system for one dynamic Connector field. */
export async function connectorOptionsAction(
  connectionId: string,
  loader: ConnectorLoader,
  arg: string,
): Promise<{ options: ConnectorOption[]; error: ConnectorError | null }> {
  if (isPublicDemo()) return { options: [], error: null };
  return loadConnectorOptions(loader, connectionId, arg, await builderConnectorRuntime());
}

/**
 * Run node for a Connector action: the real call, with sample template values.
 * A write action must be confirmed by the caller; the refusal here is what
 * makes the confirmation a rule rather than a courtesy.
 */
export async function runConnectorNodeAction(
  settings: ConnectorActionSettings,
  options: { confirmWrite?: boolean } = {},
): Promise<ConnectorOutcome> {
  if (isPublicDemo()) return demoConnectorOutcome(settings.action);
  const runtime = await builderConnectorRuntime();
  const action = connectorAction(settings.action);
  if (action?.effect === "write" && !options.confirmWrite) {
    return {
      ok: false,
      action: action.key,
      status: null,
      error: {
        provider: action.provider,
        code: "unconfirmed",
        message: "Confirm the write before running it.",
        status: null,
      },
      outputs: {},
      excerpt: null,
    };
  }
  return testConnectorAction(settings, runtime);
}

/** "Needs setup" also means "token dead": the catalogued test call. */
export async function testConnectorConnectionAction(
  connectionId: string,
): Promise<{ ok: boolean; error: ConnectorError | null }> {
  if (isPublicDemo()) return { ok: true, error: null };
  return testConnectorConnection(connectionId, await builderConnectorRuntime());
}

export async function uploadAssistantAvatarAction(
  id: string,
  formData: FormData,
): Promise<{ avatarUrl?: string; error?: string }> {
  return orgMutation(
    { operation: { name: "assistants.avatar.update", effect: "write" },
      capability: "assistants:edit",
      entities: [{ kind: "assistant", id }],
      revalidateIf: (result) => !result.error,
    },
    async ({ db, session }) => {
      const assistant = await db.getAssistant(id);
      if (!assistant || assistant.organizationId !== session.organization.id) {
        throw actionRefusal("Assistant not found");
      }

      const uploaded = await uploadPublicImageFromForm(objectStorageClient(), formData, {
        organizationId: session.organization.id,
        kind: "assistant",
      });
      if (uploaded.error !== undefined) return { error: uploaded.error };

      await db.updateAssistant(id, { avatarUrl: uploaded.publicUrl });
      return { avatarUrl: uploaded.publicUrl };
    },
  );
}

/** Moves it to the Trash and answers the item's id, for the toast's Undo. */
export async function deleteAssistantAction(id: string): Promise<string> {
  // Cascade lives in the operation (#620); knowledge is org-owned, so only
  // the assistant's links die with it (PRD #726).
  return (await runOperation(deleteAssistantOp, { id })).trashId;
}

/** Puts these back, in order: the Undo of a delete, or Settings → Trash. */
export async function restoreFromTrashAction(ids: string[]): Promise<TrashRestored[]> {
  const restored: TrashRestored[] = [];
  for (const id of ids) restored.push(await runOperation(restoreFromTrashOp, { id }));
  return restored;
}

export async function deleteFromTrashAction(id: string) {
  await runOperation(deleteFromTrashOp, { id });
}

/**
 * "Duplicate assistant": copies configuration (general settings, style,
 * help-desk settings) and all flows. Knowledge, publications, and
 * conversations stay with the original. Body lives in `duplicateAssistantOp`
 * (#620), shared with `POST /api/v1/assistants/{id}/duplicate`.
 */
export async function duplicateAssistantAction(id: string): Promise<Assistant> {
  return runOperation(duplicateAssistantOp, { id });
}

// --- Flows ------------------------------------------------------------------------
// Bodies (incl. the #541 trigger/action pairing rule and the Default-behavior
// lock) live in @ciele/ops (#621), shared with /api/v1.

export async function createFlowAction(assistantId: string, input: FlowInput) {
  return runOperation(createFlowOp, { assistantId, input });
}

export async function updateFlowAction(flowId: string, patch: FlowPatch) {
  await runOperation(updateFlowOp, { id: flowId, patch });
}

export async function deleteFlowAction(flowId: string): Promise<string> {
  return (await runOperation(deleteFlowOp, { id: flowId })).trashId;
}

export async function reorderFlowsAction(
  assistantId: string,
  orderedIds: string[],
) {
  await runOperation(reorderFlowsOp, { assistantId, orderedIds });
}

// --- Help desks ---------------------------------------------------------------------

export async function createHelpDeskAction(input: {
  name: string;
  description?: string;
}) {
  return runOperation(createHelpDeskOp, input);
}

export async function updateHelpDeskAction(
  id: string,
  patch: {
    name?: string;
    description?: string;
    autoGenerateImprovements?: boolean;
    firstReplyTargetMinutes?: number | null;
    solveTargetMinutes?: number | null;
    targetBusinessHoursId?: string | null;
  },
) {
  await runOperation(updateHelpDeskOp, { id, patch });
}

export async function deleteHelpDeskAction(id: string): Promise<string> {
  return (await runOperation(deleteHelpDeskOp, { id })).trashId;
}

export async function createSupportChannelAction(
  helpDeskId: string,
  input: SupportChannelInput,
) {
  return runOperation(createSupportChannelOp, { helpDeskId, input });
}

export async function updateSupportChannelAction(
  helpDeskId: string,
  channelId: string,
  patch: SupportChannelPatch,
) {
  return runOperation(updateSupportChannelOp, { helpDeskId, channelId, patch });
}

export async function deleteSupportChannelAction(
  helpDeskId: string,
  channelId: string,
) {
  await runOperation(deleteSupportChannelOp, { helpDeskId, channelId });
}

export async function reorderSupportChannelsAction(
  helpDeskId: string,
  orderedIds: string[],
) {
  await runOperation(reorderSupportChannelsOp, { helpDeskId, orderedIds });
}

export async function setTicketingTargetAction(
  helpDeskId: string,
  input: { connectionId: string; table?: string; requesterEmailField?: string },
) {
  await runOperation(setTicketingTargetOp, { helpDeskId, ...input });
}

export async function disconnectTicketingIntegrationAction(helpDeskId: string) {
  await runOperation(disconnectTicketingIntegrationOp, { helpDeskId });
}

// --- Widget SSO connection (org-level; Authentication section) --------------
//
// The connection is org-scoped and holds a secret, so managing it needs the
// admin-tier capability (matches provider connections + the sso_connections RLS
// rank). The require-sign-in toggle is a per-assistant edit.

export async function setSsoConnectionAction(
  input: {
    provider: SsoProviderKind;
    clientId: string;
    /** Entra only. */
    tenantId?: string;
    /** Domain or issuer URL, for every provider but Entra and Google. */
    issuer?: string;
    /** Google only: the Workspace domain. */
    hostedDomain?: string;
    clientSecret: string;
    /** Opt-in identity claim to verify at sign-in (#662); omit for subject-only. */
    identityClaim?: string;
  }
): Promise<{ error?: string }> {
  try {
    await runOperation(setSsoConnectionOp, input);
    return {};
  } catch (error) {
    return { error: thrownMessage(error, "Could not save the SSO connection") };
  }
}

export async function validateSsoConnectionAction(): Promise<{
  ok: boolean;
  error?: string;
}> {
  try {
    return await runOperation(validateSsoIdentityOp, {});
  } catch (error) {
    return { ok: false, error: thrownMessage(error, "Could not validate SSO") };
  }
}

export async function disconnectSsoConnectionAction() {
  await runOperation(disconnectSsoConnectionOp, {});
}

export async function setAssistantRequireSignInAction(
  assistantId: string,
  requireSignIn: boolean,
) {
  await runOperation(updateAssistantOp, {
    id: assistantId,
    patch: { requireSignIn },
  });
}

/**
 * Live SSO gate state for the editor Preview, reads the *current* assistant
 * (not a Publication), so the gate reflects the require-sign-in toggle
 * immediately. Read-only; the visitor's gate cookie is checked server-side.
 */
export async function getPreviewSsoGateAction(assistantId: string): Promise<{
  requireSignIn: boolean;
  authenticated: boolean;
  provider: SsoProviderKind | null;
}> {
  const { db, session } = await requireMember();
  const assistant = await db.getAssistant(assistantId);
  const requireSignIn = assistant?.requireSignIn ?? false;
  if (!requireSignIn) {
    return { requireSignIn: false, authenticated: true, provider: null };
  }
  const orgId = session.organization.id;
  const cookieStore = await cookies();
  const authenticated = isGateValidForOrg(
    cookieStore.get(SSO_GATE_COOKIE)?.value,
    orgId,
  );
  const connection = await db.getSsoConnectionPublic(orgId);
  return {
    requireSignIn: true,
    authenticated,
    provider: connection?.provider ?? null,
  };
}

/**
 * What the editor Preview's composer can offer: the models this Assistant lets
 * the asker switch between, and the Skills that carry an opening line.
 *
 * A server action rather than props, for the same reason the escalation menu
 * below is one: the Preview mounts from two places (the docked rail and the
 * Preview route) and is loaded dynamically with `ssr: false`, so threading
 * these through would mean four files agreeing about a list the panel can ask
 * for itself. Read live, not from a Publication, so the Preview shows what the
 * editor just changed rather than what was last published, which is the whole
 * point of a preview.
 */
export async function chatComposerOptionsAction(assistantId: string): Promise<{
  models: ChatModelOption[];
  skills: StarterSkill[];
}> {
  const { db, session } = await requireMember();
  const assistant = await db.getAssistant(assistantId);
  if (!assistant || assistant.organizationId !== session.organization.id) {
    return { models: [], skills: [] };
  }
  const [connections, attached, platformModels] = await Promise.all([
    db.listProviderConnections(session.organization.id),
    db.listAssistantSkills(assistantId),
    listPlatformEvalModels(),
  ]);
  return {
    models: chatModelOptions(
      { provider: assistant.modelProvider, modelId: assistant.modelId, source: assistant.modelSource ?? undefined },
      assistant.allowedModels,
      connections,
      platformModels,
      { includeUnavailable: true },
    ),
    skills: starterSkills(attached),
  };
}

/** A form field that should be an id, or undefined. */
function asId(value: FormDataEntryValue | null): string | undefined {
  const text = typeof value === "string" ? value.trim() : "";
  return text || undefined;
}

/**
 * The provider and model an image read should run on: whichever entity the
 * Member is chatting with, so an Organization that standardised on one provider
 * is not quietly billed on another.
 *
 * Null when the caller named no entity this Organization owns. Null rather than
 * a shipped default, because guessing a model id here is exactly the drift the
 * catalogue refresh (#893) exists to avoid; the image is refused instead, with
 * the sentence the extractor already writes.
 */
async function attachmentVisionModel(
  db: Db,
  organizationId: string,
  ids: { assistantId?: string; teammateId?: string }
): Promise<{ provider: Provider; modelId: string; assistantId: string | null } | null> {
  if (ids.assistantId) {
    const assistant = await db.getAssistant(ids.assistantId);
    if (assistant && assistant.organizationId === organizationId) {
      return {
        provider: assistant.modelProvider,
        modelId: assistant.modelId,
        assistantId: assistant.id,
      };
    }
  }
  if (ids.teammateId) {
    const teammate = await db.table("teammates").get(ids.teammateId);
    if (teammate && teammate.organizationId === organizationId) {
      return { provider: teammate.modelProvider, modelId: teammate.modelId, assistantId: null };
    }
  }
  return null;
}

/**
 * A Member's chat attachment, read into text and thrown away.
 *
 * Serves both console surfaces, the Preview and a Teammate chat, because the
 * question they ask is the same one. What comes back is a sealed token, not
 * text: the extracted words land in the system prompt when the message is
 * sent, so the round trip through the browser has to be tamper-evident
 * (`lib/attachments.ts`).
 *
 * Nothing is stored. This is deliberately *not* `uploadFileSourceAction`, which
 * would make the file a permanent Knowledge Source the whole Organization then
 * searches; an attachment belongs to its conversation.
 */
export async function readChatAttachmentAction(
  formData: FormData
): Promise<
  | { ok: true; name: string; chars: number; token: string }
  | { ok: false; message: string }
> {
  if (isPublicDemo()) return { ok: false, message: "Demo: files are not read" };
  const { db, session } = await requireMember();
  const file = formData.get("file");
  if (!(file instanceof File)) return { ok: false, message: "No file." };

  // After authorization, like the Knowledge upload's own budget and for the
  // same reason: the anonymous case is already refused, and a pre-auth check
  // keyed on anything the client picks is a budget the caller chooses.
  const allowance = checkAttachmentAllowance(
    `${session.organization.id}:${session.userId}`
  );
  if (!allowance.allowed) {
    return { ok: false, message: uploadThrottledMessage(allowance.retryAfterMs) };
  }

  const check = checkAttachment({ name: file.name, size: file.size });
  if (!check.ok) return { ok: false, message: check.reason };

  let vision;
  if (isImageAttachment(file.name)) {
    // Which model reads the picture is the chatting entity's own, so an
    // Organization that standardised on one provider is not quietly billed on
    // another. Named here rather than defaulted to a constant, which would go
    // stale the first time the catalogue moves (#893).
    const assistantId = asId(formData.get("assistantId"));
    const teammateId = asId(formData.get("teammateId"));
    const preferred = await attachmentVisionModel(db, session.organization.id, {
      assistantId,
      teammateId,
    });
    if (preferred) {
      const connections = await db.listProviderConnections(
        session.organization.id
      );
      // Organization connections only. A Member's own subscription may answer
      // their turns (ADR-0007), but resolving it costs a relay round trip on an
      // upload that is already paying for a model call, and an image read on
      // somebody else's behalf is the Organization's cost either way.
      vision =
        createVisionReader({
          db: getRuntimeDb(db),
          organizationId: session.organization.id,
          assistantId: preferred.assistantId,
          connections,
          preferred,
          usage: {
            surface: preferred.assistantId ? "preview" : "teammate",
            spenders: {
              memberId: session.userId,
              ...(preferred.assistantId ? {} : { teammateId }),
            },
          },
        }) ?? undefined;
    }
  }

  try {
    const extracted = await extractSourceText({
      kind: "file",
      name: file.name,
      bytes: await file.arrayBuffer(),
      vision,
    });
    return {
      ok: true,
      name: extracted.name,
      chars: extracted.text.length,
      token: sealAttachment({ name: extracted.name, text: extracted.text }),
    };
  } catch (error) {
    return {
      ok: false,
      message: thrownMessage(error, "That file could not be read."),
    };
  }
}

/**
 * The escalation menu for the editor Preview: the assistant's selected help
 * desks with their enabled channels, read live (not from a Publication) so
 * the Preview reflects unsaved-but-applied Help Desks settings immediately.
 */
export async function listEscalationDesksAction(
  assistantId: string,
): Promise<EscalationHelpDesk[]> {
  const { db, session } = await requireMember();
  const assistant = await db.getAssistant(assistantId);
  if (!assistant || assistant.organizationId !== session.organization.id) {
    return [];
  }
  return listEscalationDesks(
    db,
    session.organization.id,
    assistant.helpDeskSettings?.selectedIds ?? [],
    await desksWithAvailableOperator(db, session.organization.id),
  );
}

// --- Skills (reusable prompt templates, attachable per assistant) ---------------------

/** Creates an org Skill; when created from an assistant's page, attaches it too. */
export async function createSkillAction(
  input: SkillInput,
  attachToAssistantId?: string,
): Promise<Skill> {
  return runOperation(createSkillOp, { ...input, attachToAssistantId });
}

export async function updateSkillAction(skillId: string, patch: SkillPatch) {
  await runOperation(updateSkillOp, { id: skillId, patch });
}

export async function deleteSkillAction(skillId: string) {
  await runOperation(deleteSkillOp, { id: skillId });
}

/** Replaces which org Skills this assistant runs with (ordered). */
export async function setAssistantSkillsAction(
  assistantId: string,
  skillIds: string[],
) {
  await runOperation(setAssistantSkillsOp, { assistantId, skillIds });
}

// --- API catalogue integration (spec #559) ---------------------------------

/**
 * The integration as the browser may see it: everything except the credential,
 * which is replaced by "is one set". A secret that is never sent to the client
 * cannot leak from the client, and the editor does not need it, saving without
 * a new credential keeps the stored one.
 */
export interface ApiIntegrationView {
  name: string;
  baseUrl: string;
  authType: ApiIntegrationAuthType;
  authHeaderName: string;
  authUsername: string;
  hasCredential: boolean;
  endpoints: ApiEndpointSpec[];
}

/**
 * Saves the assistant's one API integration. The credential is sealed here and
 * only here, the browser posts it in the clear over TLS exactly once, the same
 * way every other credential in the console is set, and never reads it back.
 * `credential: undefined` leaves the stored one alone; `""` clears it.
 */
export async function setApiIntegrationAction(
  assistantId: string,
  input: {
    name: string;
    baseUrl: string;
    authType: ApiIntegrationAuthType;
    authHeaderName?: string;
    authUsername?: string;
    credential?: string;
    endpoints: ApiEndpointSpec[];
  },
): Promise<{ error?: string }> {
  try {
    await runOperation(setApiIntegrationOp, { assistantId, input });
    return {};
  } catch (error) {
    // A schema refusal's own message is its issue list as JSON.
    if (error instanceof ZodError) return { error: issuesMessage(error) };
    return { error: thrownMessage(error, "Could not save the API integration") };
  }
}

export async function deleteApiIntegrationAction(assistantId: string) {
  await runOperation(deleteApiIntegrationOp, { assistantId });
}

// --- Publish (snapshot semantics, CONTEXT.md: Publication) ------------------------------

// Bodies live in @ciele/ops (#623); the widget cache learns about the new
// latest version through the invalidatePublication port.

/**
 * Publish, or the reason it was refused. A refusal (a Connector naming a dead
 * or personal Connection, #839) is a result, not a thrown error: Next strips
 * a thrown server-action message in production, and the reason names the Flow
 * the Owner has to fix.
 */
export async function publishAssistantAction(
  assistantId: string,
): Promise<number | { error: string }> {
  try {
    const { version } = await runOperation(publishAssistantOp, { assistantId });
    return version;
  } catch (error) {
    if (error instanceof OperationError && error.code === "invalid_input") {
      return { error: error.message };
    }
    throw error;
  }
}

type EmailAddressResult = { ok: true; state: EmailAddressState } | { ok: false; error: string };

export async function setEmailAddressAction(assistantId: string, enabled: boolean): Promise<EmailAddressResult> {
  return emailAddressResult(() => runOperation(setEmailAddressOp, { assistantId, enabled }));
}

export async function replaceEmailAddressAction(assistantId: string): Promise<EmailAddressResult> {
  return emailAddressResult(() => runOperation(replaceEmailAddressOp, { assistantId }));
}

async function emailAddressResult(run: () => Promise<EmailAddressState>): Promise<EmailAddressResult> {
  try {
    return { ok: true, state: await run() };
  } catch (error) {
    if (error instanceof OperationError) return { ok: false, error: error.message };
    throw error;
  }
}

export async function unpublishAssistantAction(assistantId: string) {
  await runOperation(unpublishAssistantOp, { assistantId });
}

export async function republishAction(
  assistantId: string,
  publicationId: string,
) {
  const { version } = await runOperation(republishOp, {
    assistantId,
    publicationId,
  });
  return version;
}

// --- Crawler connections (Settings → Crawling) -----------------------------------------

/**
 * Seals and stores the Organization's own Apify token (admins). The token is
 * checked against Apify first; expected failures come back as a message for
 * the client to toast rather than a throw.
 */
export async function setCrawlerConnectionAction(input: {
  token: string;
  accountId?: string;
}): Promise<{ error?: string }> {
  const result = await runOperation(setCrawlerConnectionOp, {
    provider: "apify",
    ...input,
  });
  return result.error ? { error: result.error } : {};
}

export async function deleteCrawlerConnectionAction() {
  await runOperation(deleteCrawlerConnectionOp, { provider: "apify" });
}

// --- Provider connections ------------------------------------------------------------

/**
 * BYOK: seals and stores an org API key (admins). Returns an error message
 * instead of throwing for expected failures, so the client can toast it.
 */
export async function createProviderConnectionAction(
  provider: Exclude<ProviderConnectionProvider, "azure_openai" | "openai_compatible">,
  apiKey: string,
  displayName?: string,
): Promise<{ error?: string }> {
  const result = await runOperation(createProviderApiKeyOp, {
    provider,
    apiKey,
    displayName,
  });
  return result.error ? { error: result.error } : {};
}

export async function createGoogleVertexFederatedConnectionAction(input: {
  displayName?: string;
  projectId: string;
  location: string;
  workloadIdentityAudience: string;
  serviceAccountEmail?: string;
}): Promise<{ error?: string }> {
  await runOperation(createFederatedProviderConnectionOp, {
    kind: "google_vertex",
    ...input,
  });
  return {};
}

export async function createAnthropicWifFederatedConnectionAction(input: {
  displayName?: string;
  workloadIdentityAudience: string;
  organizationId?: string;
  workspaceId?: string;
}): Promise<{ error?: string }> {
  await runOperation(createFederatedProviderConnectionOp, {
    kind: "anthropic_wif",
    ...input,
  });
  return {};
}

export async function createAzureOpenAiFederatedConnectionAction(input: {
  displayName?: string;
  tenantId: string;
  endpoint: string;
  deployment: string;
  clientId?: string;
  audience?: string;
}): Promise<{ error?: string }> {
  await runOperation(createFederatedProviderConnectionOp, {
    kind: "azure_openai",
    ...input,
  });
  return {};
}

/**
 * OpenAI-compatible endpoint (#436): stores an `api_key` connection whose
 * config carries the base URL + model names. The key itself is optional,
 * local servers (Ollama, LM Studio) usually ignore authentication, and the
 * generic key probe doesn't apply here; the Test action below is the health
 * check.
 */
export async function createOpenAiCompatibleConnectionAction(input: {
  contextWindow: number;
  displayName?: string;
  baseUrl: string;
  apiKey?: string;
  chatModel: string;
  embeddingModel?: string;
}): Promise<{ error?: string }> {
  const result = await runOperation(createOpenAiCompatibleConnectionOp, input);
  return result.error ? { error: result.error } : {};
}

/**
 * "Test connection" for the OpenAI-compatible form: probes the chat leg and
 * (when configured) the embedding leg without persisting anything. Never
 * throws for endpoint failures, each leg reports its own ok/detail.
 */
export async function testOpenAiCompatibleConnectionAction(input: {
  baseUrl: string;
  apiKey?: string;
  chatModel: string;
  embeddingModel?: string;
}): Promise<OpenAiCompatibleTestResult> {
  if (isPublicDemo()) return DEMO_MODEL_TEST;
  // Same capability as saving the connection: this probe makes the server issue
  // a request to a caller-chosen host, which is not a read-only ability.
  await requireMember("providers:manage");
  return testOpenAiCompatibleConnection({
    baseUrl: input.baseUrl.trim(),
    apiKey: input.apiKey?.trim() || null,
    chatModel: input.chatModel.trim(),
    embeddingModel: input.embeddingModel?.trim() || null,
  });
}

export async function deleteProviderConnectionAction(id: string) {
  await runOperation(deleteProviderConnectionOp, { id });
}

// --- Knowledge (OKF collections) --------------------------------------------------------

/** Persists an uploaded original binary when object storage is configured, so
 *  its Source can be re-processed later. Original-binary storage stays at this
 *  surface (stateless, storage-bound); guards + Source row + ingestion enqueue
 *  live in addSourceOp (#622), which defers the OKF pipeline to an Ingestion
 *  Job while the Knowledge UI polls the status until it settles. */
async function storeKnowledgeOriginal(
  organizationId: string,
  file: File,
): Promise<string | undefined> {
  const storage = objectStorageClient();
  if (!storage) return undefined;
  const stored = await uploadKnowledgeOriginal(storage, {
    organizationId,
    file,
  });
  return stored.path;
}

/**
 * Errors here are caught and returned (not thrown): Next.js redacts thrown
 * Server Action errors to a generic digest message in production, which
 * would hide the actual extraction failure (bad PDF, encrypted file, no
 * extractable text, etc.) from the admin.
 */
export async function uploadFileSourceAction(
  formData: FormData,
): Promise<{ error: string } | void> {
  const assistantId = formData.get("assistantId") as string;
  const collectionId = formData.get("collectionId") as string;
  const file = formData.get("file") as File | null;
  if (!file) return { error: "No file" };

  const validation = validateKnowledgeFile({
    name: file.name,
    size: file.size,
  });
  if (!validation.ok) return { error: validation.error };

  try {
    // Authorize before the parser sees a byte (#801, CYB-01): a check that runs
    // *after* extraction is not a gate, a refused caller would still have spent
    // PDF-parser CPU and memory on a 25 MiB document first.
    const { organizationId, session } = await requireMember("knowledge:edit", { assistantId: assistantId || null });
    // An authorized member is still on a budget (#801, CYB-01): parsing is the
    // expensive step, so the window is checked after authorization (anonymous
    // callers are already refused) and before a byte reaches the parser.
    const budget = checkUploadAllowance(organizationId, session.userId);
    if (!budget.allowed) return { error: uploadThrottledMessage(budget.retryAfterMs) };
    const extracted = await extractSourceText({
      kind: "file",
      name: file.name,
      bytes: await file.arrayBuffer(),
    });
    const originalObjectPath = await storeKnowledgeOriginal(organizationId, file);
    await runOperation(addSourceOp, {
      assistantId,
      collectionId,
      name: extracted.name,
      kind: "file",
      rawText: extracted.text,
      originalObjectPath,
      triage: extracted.triage,
    });
  } catch (error) {
    return { error: thrownMessage(error, "Upload failed") };
  }
}

/**
 * Re-process a file Source from its stored original: re-runs the full
 * ingestion pipeline (extract → enrich → chunk → embed) from the retained
 * binary, replacing the Source's Concepts/chunks. Available only for file
 * Sources whose original was persisted (see `storeKnowledgeOriginal`); pre-existing
 * Sources without one surface a clear reason instead.
 */
export async function reprocessSourceAction(
  assistantId: string,
  collectionId: string,
  sourceId: string,
) {
  refuseInPublicDemo();
  const { db, organizationId } = await requireMember("knowledge:edit", { assistantId: onSource(sourceId) });
  const source = await db.getSource(sourceId);
  if (!source || source.collectionId !== collectionId)
    throw actionRefusal("Source not found");
  if (!source.originalObjectPath) {
    throw actionRefusal(
      "This file was uploaded before originals were stored, so it can't be re-processed. Re-upload the file to enable re-processing.",
    );
  }
  const storage = objectStorageClient();
  if (!storage) throw actionRefusal("File storage isn't set up. Contact your administrator.");

  const bytes = await downloadKnowledgeOriginal(storage, source.originalObjectPath);
  const extracted = await extractSourceText({
    kind: "file",
    name: source.name,
    bytes,
  });

  await requeueIngest(db, organizationId, assistantId, collectionId, sourceId, extracted.text);
}

export async function retrySourceIngestAction(
  assistantId: string,
  collectionId: string,
  sourceId: string,
) {
  refuseInPublicDemo();
  const { db, organizationId } = await requireMember("knowledge:edit", { assistantId: onSource(sourceId) });
  const source = await db.getSource(sourceId);
  if (!source || source.collectionId !== collectionId)
    throw actionRefusal("Source not found");
  if (source.kind === "website") {
    await recrawlSourceAction(sourceId);
    return;
  }

  const payload = await db.getSourceIngestPayload(sourceId);
  let rawText = payload?.rawText;
  if (!rawText) {
    // Compatibility for jobs created before source_ingest_payloads existed.
    // The next enqueue writes this text to the versioned payload table, so the
    // legacy hot-row copy is only read once and is never propagated.
    const legacyJobs = await db.listBackgroundJobsForSource(
      sourceId,
      "ingest_source",
    );
    rawText = legacyJobs.find(
      (job) => typeof job.payload.rawText === "string",
    )?.payload.rawText as string | undefined;
  }
  if (!rawText) {
    throw actionRefusal("This source can't be retried. Delete it and add it again.");
  }

  await requeueIngest(db, organizationId, assistantId, collectionId, sourceId, rawText);
}

/** The shared tail of re-process and retry. The existing Concepts stay live
 *  while the job runs; the ingestion pipeline replaces them atomically only
 *  once the full new set commits. */
async function requeueIngest(
  db: Db,
  organizationId: string,
  assistantId: string,
  collectionId: string,
  sourceId: string,
  rawText: string,
) {
  await db.updateSource(sourceId, { status: "processing", error: "" });
  await enqueueIngestJob(
    { kind: "ingest_source", assistantId, collectionId, sourceId, rawText },
    { db },
  );
  revalidateEntities([{ kind: "assistantEditor", assistantId }], organizationId);
}

// Websites mode: crawl through the selected adapter and store one Concept per
// page. The configuration is persisted on the Source for edit + re-crawl.
export interface WebsiteFormInput {
  name: string;
  url: string;
  crawlerProvider?: WebsiteCrawlerProvider;
  maxPages?: number;
  includeGlobs?: string;
  excludeGlobs?: string;
  fetchFiles?: boolean;
  throttle?: boolean;
  pageTimeoutSecs?: number;
  waitSecs?: number;
  loginProtected?: boolean;
}

/** A textarea's non-blank lines, trimmed. */
function lines(text: string | undefined): string[] {
  return (text ?? "")
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);
}

function toWebsiteConfig(input: WebsiteFormInput) {
  return {
    url: input.url.trim(),
    crawlerProvider: input.crawlerProvider ?? "auto",
    maxPages: input.maxPages,
    includeGlobs: lines(input.includeGlobs),
    excludeGlobs: lines(input.excludeGlobs),
    fetchFiles: input.fetchFiles ?? false,
    throttle: input.throttle ?? false,
    pageTimeoutSecs: input.pageTimeoutSecs || undefined,
    waitSecs: input.waitSecs || undefined,
    loginProtected: input.loginProtected ?? false,
  };
}

/**
 * What an "Add website" tells its form. The crawl can be refused (the scraping
 * allowance) or fail to start, and a form that says "crawling" regardless
 * leaves the Member waiting on a run that never began. `created` says whether
 * the Source is there: it stays for a refusal or a failure a retry can clear,
 * and it is taken back when the crawler refused the address itself. Returned,
 * not thrown, so the reason survives a production build.
 */
export type WebsiteAddResult =
  | { started: true }
  | { started: false; created: boolean; reason: string };

/**
 * A new Source taken back because the crawler refused its address. Thrown
 * inside the operation, so the audit log records a refusal and not a website
 * that was created; {@link websiteAddResult} turns it into the form's answer.
 */
class WebsiteAddressRefused extends OperationError {
  constructor(reason: string) {
    super("invalid_input", reason);
  }
}

async function websiteAddResult(add: Promise<WebsiteAddResult>): Promise<WebsiteAddResult> {
  try {
    return await add;
  } catch (error) {
    if (!(error instanceof WebsiteAddressRefused)) throw error;
    return { started: false, created: false, reason: error.message };
  }
}

/**
 * Starts the crawl of a Source this action has just written. An address the
 * crawler refuses (a private or loopback host, a host that does not resolve)
 * can never crawl, and a Source's address cannot be edited, so that Source is
 * taken back instead of staying in Error with delete as its only action.
 * `takeBack` is the caller's delete, so the write stays inside the audited
 * operation that created the Source.
 */
async function startNewWebsiteCrawl(
  db: Db,
  sourceId: string,
  takeBack: () => Promise<void>,
): Promise<WebsiteAddResult> {
  const start = await beginWebsiteCrawl({ db, sourceId });
  if (start.started) return { started: true };
  if (!start.addressRefused) return { started: false, created: true, reason: start.reason };
  await takeBack();
  // RLS refuses a delete by matching no row, so ask rather than assume.
  if (await db.getSource(sourceId)) return { started: false, created: true, reason: start.reason };
  throw new WebsiteAddressRefused(start.reason);
}

/** A Source's address is fixed once written, so an unusable one is refused first. */
function assertCrawlableWebsiteUrl(url: string) {
  const problem = websiteUrlProblem(url);
  if (problem) throw actionRefusal(problem);
}

export async function addWebsiteSourceAction(
  assistantId: string,
  collectionId: string,
  input: WebsiteFormInput,
): Promise<WebsiteAddResult> {
  assertCrawlableWebsiteUrl(input.url);
  return websiteAddResult(orgMutation(
    { operation: { name: "knowledge.websites.create", effect: "write" },
      capability: "knowledge:edit",
      assistantId,
      entities: [{ kind: "assistantEditor", assistantId }, { kind: "alerts" }],
    },
    async ({ db }) => {
      const source = await db.createSource({
        collectionId,
        name: input.name.trim() || input.url,
        kind: "website",
        config: toWebsiteConfig(input),
      });
      // Every create path links (#733): `createSource` stopped auto-linking
      // when Collections became org-owned, and retrieval reads the link set
      // alone, without this the crawled site is indexed and never retrieved.
      await db.setSourceAssistantLinks(source.id, [assistantId]);
      // Start the crawl in the background; the client polls until it's ready.
      return startNewWebsiteCrawl(db, source.id, () => db.deleteSource(source.id));
    },
  ));
}

/** Saves the edit dialog; does not re-crawl (that's the refresh action). */
export async function updateWebsiteSourceAction(
  assistantId: string,
  sourceId: string,
  input: WebsiteFormInput,
) {
  await orgMutation(
    { operation: { name: "knowledge.websites.update", effect: "write" },
      capability: "knowledge:edit",
      assistantId: onSource(sourceId),
      entities: [{ kind: "assistantEditor", assistantId }],
    },
    async ({ db }) => {
      const source = await db.getSource(sourceId);
      if (!source) throw actionRefusal("Source not found");
      if (source.config.url !== input.url) throw actionRefusal("The crawl URL cannot be changed. Add a new website source instead.");
      await updateWebsiteSourceConfiguration({
        db,
        sourceId,
        name: input.name.trim() || input.url,
        config: toWebsiteConfig(input),
      });
    },
  );
}

/** Sets a website source's re-crawl cadence; does not trigger a crawl. */
export async function setRecrawlScheduleAction(
  assistantId: string,
  sourceId: string,
  schedule: RecrawlSchedule,
) {
  await orgMutation(
    { operation: { name: "knowledge.sources.recrawlSchedule.set", effect: "write" },
      capability: "knowledge:edit",
      assistantId: onSource(sourceId),
      entities: [{ kind: "assistantEditor", assistantId }],
    },
    ({ db }) => db.updateSource(sourceId, { recrawlSchedule: schedule }),
  );
}

/** Re-crawl: wipes the source's pages and starts a fresh background crawl.
 *  One action for the Assistant's Knowledge list and the Documents route's
 *  header menu (#927); the operation needs no Assistant in scope. */
export async function recrawlSourceAction(sourceId: string) {
  await runOperation(recrawlSourceOp, { id: sourceId });
}

/**
 * Polls an in-flight website crawl: finalizes it if the provider run has
 * finished (ingesting its pages) and returns the Source's current status. The
 * Knowledge UI calls this on an interval while a source is `processing`.
 */
export async function pollWebsiteCrawlAction(
  assistantId: string,
  collectionId: string,
  sourceId: string,
): Promise<SourceStatus> {
  return orgMutation(
    { operation: { name: "knowledge.crawls.poll", effect: "read" },
      capability: "knowledge:edit",
      assistantId: onSource(sourceId),
      entities: [{ kind: "assistantEditor", assistantId }],
      revalidateIf: (status: SourceStatus) => status !== "processing",
    },
    ({ db }) =>
      finalizeWebsiteCrawl({ db, assistantId, collectionId, sourceId }),
  );
}

/**
 * "Extract memories" (#933): the by-hand backfill for a Source whose knowledge
 * predates this layer. Returns how many Documents it queued.
 */
export async function extractSourceMemoriesAction(sourceId: string) {
  return runOperation(extractSourceMemoriesOp, { sourceId });
}

/** Forget one memory (#932), with the Member's optional reason. */
export async function forgetMemoryAction(id: string, reason?: string) {
  return runOperation(forgetKnowledgeMemoryOp, { id, reason });
}

/** Restore one, clearing the whole forget state. */
export async function restoreMemoryAction(id: string) {
  return runOperation(restoreKnowledgeMemoryOp, { id });
}

/** The tab's own read, after a forget or a restore has changed it. */
export async function listDocumentMemoriesAction(input: {
  sourceId: string;
  documentPath: string;
  includeForgotten?: boolean;
}) {
  return runOperation(listDocumentMemoriesOp, input);
}

/**
 * A Document's Summary (#931), asked for after the route has painted.
 *
 * A read that may write once: the operation generates when nothing is cached
 * and stores the result on the Document row. It declares no entities, because
 * caching a summary changes nothing a reader would want re-rendered elsewhere.
 */
export async function documentSummaryAction(input: {
  sourceId: string;
  documentId: string;
  assistantId?: string;
}) {
  return runOperation(getDocumentSummaryOp, input);
}

/**
 * One page of a Document's chunks (#929), for the tab's pager.
 *
 * The route renders page one; this is how the dialog's arrows cross a page
 * boundary without a navigation. The operation carries the same guards the
 * Document route walked, so the ids in the client are not a way past them.
 */
export async function listDocumentChunksAction(input: {
  sourceId: string;
  documentId: string;
  assistantId?: string;
  page: number;
}) {
  return runOperation(listDocumentChunksOp, input);
}

/**
 * The whole body of one Document (#928), for the Content pane's "Show all".
 *
 * The route ships the head before the fold; the rest is read here, through
 * the same `member` operation with the same Source and Assistant guards, when
 * a reader asks for it. Also what the copy button copies.
 */
export async function getDocumentBodyAction(input: {
  sourceId: string;
  documentId: string;
  assistantId?: string;
}): Promise<string> {
  const view = await runOperation(getSourceDocumentOp, input);
  return view.document.body;
}

/**
 * Exclusion from retrieval, from a Document's Details column (#928).
 *
 * Replaced the assistant-scoped `setPageExcludedAction`, whose only caller was
 * the dialog #927 deleted. The operation owns the rule (drop the chunks, or
 * re-embed through the port) and declares what it touched, so the Library and
 * the Assistant editor both refresh from one place.
 */
export async function setDocumentExcludedAction(
  sourceId: string,
  documentId: string,
  excluded: boolean,
) {
  await runOperation(setDocumentExcludedOp, { sourceId, documentId, excluded });
}

/**
 * The same flip over a selection in the Documents table (#927). One call, one
 * revalidation; it answers how many rows it actually moved, since a tick on a
 * row the crawl has since replaced is dropped rather than refused.
 */
export async function setDocumentsExcludedAction(
  sourceId: string,
  documentIds: string[],
  excluded: boolean,
): Promise<{ changed: number }> {
  const { changed } = await runOperation(setDocumentsExcludedOp, {
    sourceId,
    documentIds,
    excluded,
  });
  return { changed };
}

// FAQs mode: each FAQ is an OKF concept of type "FAQ". The persist helper
// moved to lib/op-ports.ts (#622) so both surfaces share it as a port.

// --- Org-level knowledge hub (PRD #726) --------------------------------------

/** Replaces a Source's full linked-assistant set ("Manage linked assistants"). */
export async function setSourceLinksAction(
  sourceId: string,
  assistantIds: string[],
) {
  await runOperation(setSourceLinksOp, { sourceId, assistantIds });
}

/** Flips Direct access for one assistant on a file Source. */
export async function setSourceDirectAccessAction(
  sourceId: string,
  assistantId: string,
  directAccess: boolean,
) {
  await runOperation(setDirectAccessOp, { sourceId, assistantId, directAccess });
}

/** Hub delete: removes the item for every linked Assistant at once. Cascade
 *  capture lives in deleteSourceOp (#622). The Assistant editor offers it only
 *  as the explicit second choice, next to unlinkSourceAction. */
export async function deleteOrgSourceAction(sourceId: string): Promise<string | null> {
  return (await runOperation(deleteSourceOp, { id: sourceId })).trashId;
}

/** The same, over the rows ticked in the Library's table. */
export async function deleteOrgSourcesAction(sourceIds: string[]): Promise<string[]> {
  return (await runOperation(deleteSourcesOp, { ids: sourceIds })).trashIds;
}

/** Hub single-Q&A create: lands in the org Knowledge Library, linked as chosen. */
export async function createOrgFaqAction(
  question: string,
  answer: string,
  assistantIds: string[],
) {
  await runOperation(createOrgFaqOp, { question, answer, assistantIds });
}

/** Hub CSV import, same contract as the per-assistant one, org-wide. */
export async function importOrgFaqsAction(formData: FormData): Promise<{
  imported: number;
  skipped: string[];
  duplicates?: import("@agent-hub/core").FaqImportDuplicate[];
  duplicateCheckIncomplete?: boolean;
}> {
  const file = formData.get("file") as File | null;
  const assistantIds = JSON.parse(
    (formData.get("assistantIds") as string | null) ?? "[]",
  ) as string[];
  if (!file) return { imported: 0, skipped: ["No file provided"] };
  if (file.size > FAQ_CSV_MAX_BYTES)
    return { imported: 0, skipped: ["File exceeds the 10MB limit"] };
  const { rows, skipped } = parseFaqCsv(await file.text());
  if (rows.length === 0) return { imported: 0, skipped };
  const result = await runOperation(importOrgFaqsOp, {
    fileName: file.name,
    rows,
    assistantIds,
  });
  return { imported: result.imported, skipped, duplicates: result.duplicates, duplicateCheckIncomplete: result.duplicateCheckIncomplete };
}

/** One FAQ with its full answer, the hub's edit dialog. */
export async function getOrgFaqAction(
  sourceId: string,
): Promise<{ question: string; answer: string }> {
  return runOperation(getOrgFaqOp, { sourceId });
}

/** Hub FAQ edit, keyed by the FAQ's Source (question = Source name). */
export async function updateOrgFaqAction(
  sourceId: string,
  question: string,
  answer: string,
) {
  await runOperation(updateOrgFaqOp, { sourceId, question, answer });
}

/**
 * Hub website add. Crawler finalization derives its assistant stamp from the
 * owning Collection, so hub websites land in the FIRST linked assistant's
 * collection rather than the org library, retrieval reach for the rest
 * comes from the link table either way.
 */
export async function addOrgWebsiteSourceAction(
  input: WebsiteFormInput,
  assistantIds: string[],
): Promise<WebsiteAddResult> {
  const unique = [...new Set(assistantIds)];
  if (unique.length === 0) throw actionRefusal("Pick at least one assistant");
  assertCrawlableWebsiteUrl(input.url);
  return websiteAddResult(orgMutation(
    { operation: { name: "knowledge.org.websites.create", effect: "write" },
      capability: "knowledge:edit",
      entities: [
        { kind: "knowledgeHub" },
        { kind: "alerts" },
        { kind: "assistantEditor", assistantId: unique[0] },
      ],
    },
    async ({ db, organizationId }) => {
      // Hub-created knowledge lands in the per-org Knowledge Library,
      // Collections have no owning assistant, reach comes from the links.
      const library = await db.getOrCreateOrgLibraryCollection(organizationId);
      const collectionId = library.id;
      const source = await db.createSource({
        collectionId,
        name: input.name.trim() || input.url,
        kind: "website",
        config: toWebsiteConfig(input),
      });
      await db.setSourceAssistantLinks(source.id, unique);
      return startNewWebsiteCrawl(db, source.id, () => db.deleteSource(source.id));
    },
  ));
}

/** Hub file upload: extraction at the surface, ingest via addSourceOp. */
export async function uploadOrgFileSourceAction(
  formData: FormData,
): Promise<{ error: string } | void> {
  const file = formData.get("file") as File | null;
  const assistantIds = JSON.parse(
    (formData.get("assistantIds") as string | null) ?? "[]",
  ) as string[];
  if (!file) return { error: "No file" };
  const validation = validateKnowledgeFile({
    name: file.name,
    size: file.size,
  });
  if (!validation.ok) return { error: validation.error };
  try {
    const { db, organizationId, session } = await requireMember("knowledge:edit");
    // Same budget as the per-assistant upload (#801, CYB-01): one member, one
    // window, whichever door the file comes through.
    const budget = checkUploadAllowance(organizationId, session.userId);
    if (!budget.allowed) return { error: uploadThrottledMessage(budget.retryAfterMs) };
    const library = await db.getOrCreateOrgLibraryCollection(organizationId);
    const extracted = await extractSourceText({
      kind: "file",
      name: file.name,
      bytes: await file.arrayBuffer(),
    });
    const originalObjectPath = await storeKnowledgeOriginal(organizationId, file);
    await runOperation(addSourceOp, {
      collectionId: library.id,
      name: extracted.name,
      kind: "file",
      rawText: extracted.text,
      originalObjectPath,
      assistantIds,
      triage: extracted.triage,
    });
  } catch (error) {
    return { error: thrownMessage(error, "Upload failed") };
  }
}

/** Org-wide FAQ CSV export, same two-column shape as the per-assistant one. */
export async function exportOrgFaqsAction(): Promise<{ csv: string }> {
  const { db, organizationId } = await requireMember();
  const entries = await db.listOrgFaqs(organizationId);
  return { csv: serializeFaqCsv(entries) };
}

export async function createFaqAction(
  assistantId: string,
  collectionId: string,
  question: string,
  answer: string,
) {
  // Guarding + hand-authored provenance live in createFaqOp (#622).
  await runOperation(createFaqOp, { assistantId, collectionId, question, answer });
}

/**
 * Bulk FAQ import from a two-column CSV (question, answer), the "Import
 * FAQs" modal. Parsing/validation lives in lib/faq-csv.ts; every valid row
 * becomes an OKF FAQ concept through the same persistConcept path as a
 * single Q&A. Invalid rows are reported back, never fatal.
 */
export async function importFaqsAction(formData: FormData): Promise<{
  imported: number;
  skipped: string[];
  duplicates: import("@agent-hub/core").FaqImportDuplicate[];
  duplicateCheckIncomplete: boolean;
}> {
  const assistantId = String(formData.get("assistantId") ?? "");
  await requireMember("knowledge:edit", { assistantId: assistantId || null });
  const collectionId = String(formData.get("collectionId") ?? "");
  const file = formData.get("file");
  if (!assistantId || !collectionId || !(file instanceof File)) {
    throw actionRefusal("Missing assistant, collection, or file");
  }
  if (file.size > FAQ_CSV_MAX_BYTES) {
    throw actionRefusal("File is too large, the maximum supported size is 10 MB");
  }

  const { rows, skipped } = parseFaqCsv(await file.text());
  if (rows.length === 0) {
    return { imported: 0, skipped, duplicates: [], duplicateCheckIncomplete: false };
  }

  const { imported, duplicates, duplicateCheckIncomplete } = await runOperation(importFaqsOp, {
    assistantId,
    collectionId,
    fileName: file.name,
    rows,
  });
  return { imported, skipped, duplicates, duplicateCheckIncomplete };
}

/**
 * Re-embed backfill (#312): re-indexes every Concept that still has
 * null-embedding chunks (content ingested with no embedding provider, or
 * during a provider outage). Run after adding/fixing an embedding provider.
 */
export async function reembedKnowledgeAction(assistantId: string) {
  const { db, session, organizationId } = await requireMember("knowledge:edit", { assistantId });
  const connections = await db.listProviderConnections(session.organization.id);
  const conceptIds = await db.listNullEmbeddingConceptIds(assistantId);
  let reembedded = 0;
  for (const conceptId of conceptIds) {
    const concept = await db.getConcept(conceptId);
    if (!concept) continue;
    await db.deleteChunksByConcept(conceptId);
    await embedConcept({
      db,
      assistantId,
      collectionId: concept.collectionId,
      conceptId,
      title: concept.frontmatter.title ?? concept.path,
      body: concept.body,
      connections,
    });
    reembedded += 1;
  }
  revalidateEntities([{ kind: "assistantEditor", assistantId }], organizationId);
  return { pending: conceptIds.length, reembedded };
}

/**
 * Takes a Source off one Assistant and leaves it in the Library for the
 * others. The editor's default "remove" whenever a Source answers for more
 * than this Assistant.
 */
export async function unlinkSourceAction(
  assistantId: string,
  sourceId: string,
) {
  await runOperation(unlinkSourceOp, { assistantId, sourceId });
}

/** The same, over the rows ticked in the editor's Knowledge table. */
export async function unlinkSourcesAction(
  assistantId: string,
  sourceIds: string[],
) {
  await runOperation(unlinkSourcesOp, { assistantId, sourceIds });
}

export async function deleteConceptAction(
  assistantId: string,
  conceptId: string,
): Promise<string | null> {
  // A FAQ Concept owns a `faq` Source (PRD #726): deleting the FAQ retires
  // the whole Source so no orphaned hub row survives (the cascade lives in
  // deleteSourceOp).
  const onItsSource = async (db: Db) => {
    const sourceId = (await db.getConcept(conceptId))?.sourceId;
    return sourceId ? onSource(sourceId)(db) : null;
  };
  const { db } = await requireMember("knowledge:delete", { assistantId: onItsSource });
  const concept = await db.getConcept(conceptId);
  if (concept?.sourceId) {
    const source = await db.getSource(concept.sourceId);
    if (source?.kind === "faq") {
      return (await runOperation(deleteSourceOp, { id: source.id })).trashId;
    }
  }
  await orgMutation(
    { operation: { name: "knowledge.documents.delete", effect: "consequential" },
      capability: "knowledge:delete",
      assistantId: onItsSource,
      entities: [{ kind: "assistantEditor", assistantId }],
    },
    async ({ db }) => {
      await db.deleteConcept(conceptId);
    },
  );
  return null;
}

/**
 * Bulk delete from the editor's FAQ table. It loops the single-row action
 * rather than growing an operation of its own: the FAQ-owns-a-Source rule
 * below has to hold per row anyway, so one implementation is the only way the
 * two paths cannot drift.
 */
export async function deleteConceptsAction(
  assistantId: string,
  conceptIds: string[],
): Promise<(string | null)[]> {
  const trashIds: (string | null)[] = [];
  for (const conceptId of conceptIds) {
    trashIds.push(await deleteConceptAction(assistantId, conceptId));
  }
  return trashIds;
}

// --- Conversations (preview history) ----------------------------------------------------

export async function listConversationsAction(
  assistantId: string,
): Promise<Conversation[]> {
  const { db, session } = await requireMember();
  return db.listConversations(assistantId, "member", session.userId);
}

export async function getConversationMessagesAction(
  conversationId: string,
): Promise<StoredMessage[]> {
  const { db } = await requireMember();
  return db.listMessages(conversationId);
}

/** One bounded, server-filtered window for the Inbox list. */
export async function getInboxPageAction(query: InboxQuery): Promise<InboxPage> {
  return runOperation(listInboxPageOp, query);
}

/** Load org-wide filter choices only when the filter panel is opened. */
export async function getInboxFacetsAction(): Promise<InboxFacets> {
  return runOperation(getInboxFacetsOp, {});
}

/**
 * Transcript, Improvement links, verifier verdicts and the Conversation's own
 * Human review requests, in one server round trip. The reviews are part of the
 * same read on purpose: fetched separately they outlive the selection, which is
 * how the detail card came to show the previous Conversation's requests.
 */
export async function getInboxConversationReviewAction(
  conversationId: string,
): Promise<InboxConversationDetail & { reactions: import("@agent-hub/core").MessageReaction[] }> {
  const review = await runOperation(getInboxConversationReviewOp, { conversationId });
  const { session } = await requireMember("member");
  const reactions = await readReactionRecords(getWidgetDb(), session.organization.id, review.messages.filter((message) => message.role === "assistant").map((message) => message.id));
  // The model's own reasoning quotes Visitors and knowledge verbatim (#557),
  // so it leaves the server only for inbox:reasoning. The steps stay, emptied,
  // so the panel can still say how many it hides.
  const messages = can(session, "inbox:reasoning")
    ? review.messages
    : review.messages.map((message) =>
        message.trace
          ? {
              ...message,
              trace: {
                ...message.trace,
                steps: message.trace.steps.map((step) => (step.kind === "thought" ? { ...step, label: "", detail: undefined } : step)),
              },
            }
          : message
      );
  return { ...review, messages, reactions };
}

/** Every filtered summary for the lightweight CSV export. */
export async function exportInboxSummariesAction(
  query: InboxQuery,
): Promise<{
  conversations: InboxConversation[];
  truncated: boolean;
  limit: number;
}> {
  const result = await runOperation(readInboxSummaryWindowOp, {
    query,
    limit: INBOX_SUMMARY_WINDOW_LIMIT,
  });
  return { ...result, limit: INBOX_SUMMARY_WINDOW_LIMIT };
}

/**
 * The reference-parity Inbox export (#561): the 29-field Conversation records
 * with their full `Messages[]` transcripts and serialized `AgenticTrace`.
 *
 * Server-side because the transcripts are not on the client (the Inbox loads one
 * at a time) and because the reasoning gate has to be *enforced*, not asked for,
 * an export leaves the console, so a Member below the gate must not be able to
 * request the chain-of-thought by passing a flag.
 *
 * Both export modes traverse the same guarded read model with explicit bounds.
 * Transcript reads stop at the smaller ceiling and run in fixed-size batches
 * rather than one `Promise.all` over the whole selection. RLS scopes every page
 * to the signed-in Organization.
 */
export async function exportInboxConversationsAction(
  query: InboxQuery,
): Promise<{
  rows: ConversationExportRow[];
  truncated: boolean;
  limit: number;
}> {
  const { session } = await requireMember();
  const exportWindow = await runOperation(readConversationsForExportOp, {
    query,
    limit: INBOX_EXPORT_MAX_CONVERSATIONS,
  });

  return {
    rows: conversationExportRows(exportWindow.rows, {
      includeReasoning: can(session, "inbox:reasoning"),
      iterationLimit: MAX_AGENT_ITERATIONS,
    }),
    truncated: exportWindow.truncated,
    limit: INBOX_EXPORT_MAX_CONVERSATIONS,
  };
}

export async function deleteConversationAction(conversationId: string) {
  await runOperation(deleteConversationOp, { id: conversationId });
}

export async function setConversationPinnedAction(
  conversationId: string,
  pinned: boolean,
) {
  await runOperation(setConversationPinnedOp, { id: conversationId, pinned });
}

/** Legal hold (#801, CYB-12): exempts one conversation from the retention sweep. */
export async function setConversationLegalHoldAction(
  conversationId: string,
  legalHold: boolean,
) {
  await runOperation(setConversationLegalHoldOp, { id: conversationId, legalHold });
}

export async function sendConversationFeedbackAction(
  conversationId: string,
  text: string,
) {
  await runOperation(sendConversationFeedbackOp, { id: conversationId, text });
}

export async function setMessageFeedbackAction(
  messageId: string,
  feedback: -1 | 0 | 1,
  reaction?: FeedbackReactionId | null,
) {
  await runOperation(setMessageFeedbackOp, { messageId, feedback, reaction });
}

// --- Improvements -----------------------------------------------------------

/**
 * One bounded page of the tracker; the cursor is the last IMP sequence of the
 * previous page. With `status` the page is one lane, which is how the board
 * pages each lane independently instead of windowing the whole tracker.
 */
export async function listImprovementsPageAction(
  input: {
    cursor?: string | null;
    status?: ImprovementStatus;
    limit?: number;
  } & ImprovementQuery,
) {
  return runOperation(listImprovementsPageOp, {
    ...input,
    limit: input.limit ?? IMPROVEMENT_LANE_PAGE_SIZE,
    cursor: input.cursor,
    status: input.status,
  });
}

/**
 * Every row of the tracker, or of one lane, for an export. Pages through
 * `listImprovementsPage` until the cursor runs out, so the export is built
 * from the same bounded read the board uses and never from what happens to be
 * loaded in the browser.
 */
export async function listAllImprovementsAction(
  status?: ImprovementStatus,
  filters: ImprovementQuery = {},
): Promise<ImprovementListItem[]> {
  const rows: ImprovementListItem[] = [];
  let cursor: string | null = null;
  do {
    // The annotation is load-bearing: `cursor` is narrowed from `page`, and
    // `page` is inferred from `cursor`, which tsc reports as TS7022 (a type
    // that depends on its own initializer) without it.
    const page: ImprovementLanePage = await runOperation(
      listImprovementsPageOp,
      { ...filters, limit: 100, cursor, status },
    );
    rows.push(...page.items);
    cursor = page.nextCursor;
  } while (cursor);
  return rows;
}

/**
 * The three reads the Improvement detail page does, in one round trip, so the
 * Improvements drawer renders the same screen without a navigation.
 * Returns null when the id is unknown or belongs to another Organization.
 */
export async function getImprovementDetailAction(
  improvementId: string,
): Promise<{
  improvement: Improvement;
  associationPage: ImprovementAssociationPage;
  proposal: ImprovementProposal | null;
  /** Live Projects it can be filed under (#771). */
  projects: { id: string; name: string }[];
  /** The Tasks that resolve it, in Projects the caller can read (ADR-0027 rule 2). */
  tasks: ImprovementTaskRow[];
  /** Whether the caller may file one: `tasks.create`'s rank, not the Improvement's. */
  canCreateTasks: boolean;
} | null> {
  const { db, session } = await requireMember();
  const improvement = await db.getImprovement(improvementId);
  if (!improvement || improvement.organizationId !== session.organization.id) {
    return null;
  }
  const [associationPage, proposal, projects, tasks] = await Promise.all([
    db.getImprovementAssociationPage(improvement.id, { limit: 1 }),
    db.getImprovementProposal(improvement.id),
    db.table("projects").list({ organizationId: session.organization.id }),
    runOperation(listTasksOp, { improvementId: improvement.id, includeArchived: true }),
  ]);
  return {
    improvement,
    associationPage,
    proposal,
    projects: projects
      // Archived projects have stopped being run; filing new work under one
      // would file it under something nobody is looking at.
      .filter((project) => !project.archived)
      .map((project) => ({ id: project.id, name: project.name })),
    tasks: improvementTaskRows(tasks.items, projects),
    canCreateTasks: capabilitiesAllow(session.capabilities, createTaskOp.capability),
  };
}

/** Load the next linked transcript only when the reviewer asks for it. */
export async function getImprovementAssociationPageAction(
  improvementId: string,
  offset: number,
): Promise<ImprovementAssociationPage> {
  const { db, session } = await requireMember();
  const improvement = await db.getImprovement(improvementId);
  if (!improvement || improvement.organizationId !== session.organization.id) {
    return { associations: [], total: 0, offset: 0, nextOffset: null };
  }
  return db.getImprovementAssociationPage(improvementId, { offset, limit: 1 });
}

export async function listConversationImprovementLinksAction(
  conversationId: string,
): Promise<ImprovementMessageLink[]> {
  const { db } = await requireMember();
  return db.listConversationImprovementLinks(conversationId);
}

/** "Improve Answer" → Create New Improvement: makes an item + links the message. */
export async function createImprovementFromMessageAction(
  messageId: string,
  title: string,
  description = "",
): Promise<Improvement> {
  return orgMutation(
    { operation: { name: "improvements.fromMessage.create", effect: "write" },
      capability: "improvements:edit",
      entities: [{ kind: "improvementList" }, { kind: "inbox" }],
    },
    async ({ db, session }) => {
      const improvement = await raiseImprovement(db, session.organization.id, {
        title,
        description,
        createdBy: session.userId,
        messageId,
      });
      // Null only under swallowErrors, which this call does not pass.
      if (!improvement) throw actionRefusal("Failed to raise the Improvement");
      // Draft a Suggested Fix for the flagged answer (#390).
      await enqueueDraftProposalJob(
        { improvementId: improvement.id, messageId },
        { db },
      );
      return improvement;
    },
  );
}

/**
 * Accept a Suggested Fix (#390): write the drafted FAQ as a real OKF Concept,
 * record it on the proposal, and advance the Improvement to In Review.
 *
 * The behaviour lives in `acceptSuggestedFixOp` because a Teammate with
 * approval-bypass reaches the same accept from a chat turn (#770), and a second
 * copy of "what accepting means" is exactly the thing the ADR-0017 amendment
 * cannot afford. The operation stamps a human actor here (no Teammate on the
 * context) and an agent actor there, which is what keeps the OKF trust tier
 * honest about who signed off.
 */
export async function acceptImprovementProposalAction(
  improvementId: string,
): Promise<void> {
  await runOperation(acceptSuggestedFixOp, { improvementId });
}

/** Dismiss a Suggested Fix with a reason (#390). Knowledge is never touched. */
export async function dismissImprovementProposalAction(
  improvementId: string,
  reason: string,
): Promise<void> {
  await runOperation(dismissSuggestedFixOp, { improvementId, reason });
}

/** "Improve Answer" → Link Existing Improvement (also "Link to a different …"). */
export async function linkMessageToImprovementAction(
  messageId: string,
  improvementId: string,
): Promise<void> {
  await orgMutation(
    { operation: { name: "improvements.messages.link", effect: "write" },
      capability: "improvements:edit",
      entities: [
        { kind: "improvementList" },
        { kind: "improvement", id: improvementId },
        { kind: "inbox" },
      ],
    },
    ({ db }) => db.linkImprovementMessage(improvementId, messageId),
  );
}

export async function unlinkImprovementMessageAction(
  improvementId: string,
  messageId: string,
): Promise<void> {
  await orgMutation(
    { operation: { name: "improvements.messages.unlink", effect: "write" },
      capability: "improvements:edit",
      entities: [{ kind: "improvement", id: improvementId }, { kind: "inbox" }],
    },
    ({ db }) => db.unlinkImprovementMessage(improvementId, messageId),
  );
}

export async function updateImprovementAction(
  id: string,
  patch: ImprovementPatch,
): Promise<Improvement> {
  // Guard + update in updateImprovementOp (#625); the assignment/closure
  // notifications ride the notifyImprovementUpdate port.
  return runOperation(updateImprovementOp, { id, patch });
}

export async function deleteImprovementAction(id: string): Promise<void> {
  await orgMutation(
    { operation: { name: "improvements.delete", effect: "consequential" }, capability: "improvements:edit", entities: [{ kind: "improvementList" }] },
    ({ db }) => db.deleteImprovement(id),
  );
  redirect("/improvements");
}

// --- Standing goals ------------------------------------------------------------

export async function createGoalAction(
  assistantId: string,
  input: { question: string; expectations: GoalExpectations },
): Promise<void> {
  await runOperation(createAssistantGoalOp, { assistantId, ...input });
}

export async function updateGoalAction(
  assistantId: string,
  goalId: string,
  patch: {
    question?: string;
    expectations?: GoalExpectations;
    status?: GoalStatus;
  },
): Promise<void> {
  await runOperation(updateAssistantGoalOp, { assistantId, goalId, patch });
}

export async function deleteGoalAction(
  assistantId: string,
  goalId: string,
): Promise<void> {
  await runOperation(deleteAssistantGoalOp, { assistantId, goalId });
}

// --- Alerts ------------------------------------------------------------------

/** "Mark resolved": marks the alert resolved by the current member. */
export async function resolveAlertAction(alertId: string): Promise<void> {
  await runOperation(resolveAlertOp, { id: alertId });
}

/**
 * Projects (#771). Shared rather than route-local, because a Project is named
 * from two places now: the Teammate configuration panel that reads its
 * decisions every message, and an Improvement that says which project the work
 * belongs to. Thin adapters over the operations, like everything above.
 */

export async function createProjectAction(input: {
  name: string;
  description?: string;
}): Promise<Project> {
  return runOperation(createProjectOp, {
    name: input.name,
    description: input.description ?? "",
  });
}

export async function updateProjectAction(
  id: string,
  patch: ProjectPatch
): Promise<Project> {
  return runOperation(updateProjectOp, { id, patch });
}

export async function deleteProjectAction(id: string): Promise<void> {
  await runOperation(deleteProjectOp, { id });
}

/**
 * One Project with its decisions document and the history of writes to it
 * (#767, story 24): the configuration panel reads this when a Project is
 * selected, so the versioning is answerable from wherever the Project is
 * edited rather than from whichever transcript a decision happened in.
 */
export async function readProjectAction(id: string): Promise<
  { project: Project; improvementCounts: Record<ImprovementStatus, number> | null } & MemoryDocumentView
> {
  return runOperation(getProjectOp, { id });
}

/** The conventions-and-decisions document every attached Teammate reads. */
export async function writeProjectDocumentAction(
  id: string,
  body: string,
  note = "",
  /** The version the editor loaded; a newer one refuses the save. */
  expectedUpdatedAt?: string | null
): Promise<MemoryDocument> {
  return runOperation(writeProjectDocumentOp, { id, body, note, expectedUpdatedAt });
}

// ---------------------------------------------------------------------------
// Applications knowledge: direct provider authorization, configured Imports,
// and manual sync. OAuth providers finish through the callback route; these
// actions cover Salesforce / ServiceNow credential grants and shared lifecycle.
// ---------------------------------------------------------------------------

async function requireApplicationConnectionForImport(
  db: Db,
  organizationId: string,
  connectionId: string
) {
  const safe = await db.getSafeApplicationConnection(connectionId);
  if (!safe || safe.organizationId !== organizationId) {
    throw actionRefusal("Application Connection not found");
  }
  const connection = await getWidgetDb().getApplicationConnection(connectionId);
  if (!connection || connection.organizationId !== organizationId) {
    throw actionRefusal("Application Connection not found");
  }
  return connection;
}

export async function createApplicationImportAction(input: {
  connectionId: string;
  name: string;
  assistantIds: string[];
  cadence: "manual" | "daily";
  config: Record<string, unknown>;
}): Promise<{ id: string }> {
  const { id } = await runOperation(createApplicationImportOp, input);
  return { id };
}

export async function discoverApplicationScopesAction(connectionId: string) {
  refuseInPublicDemo();
  const { db, organizationId } = await requireMember("applications:edit");
  const connection = await requireApplicationConnectionForImport(
    db,
    organizationId,
    connectionId
  );
  return discoverScopesForConnection(connection);
}

async function discoverScopesForConnection(connection: ApplicationConnection) {
  if (connection.status !== "connected") {
    throw actionRefusal("Reconnect this Application before browsing its content");
  }
  return discoverScopesKeepingCredentials(connection);
}

/**
 * The Slack conversational opt-in (#857): which published Assistant answers
 * mentions in which channels. Publish-level, because it is a publication
 * audience. The save re-discovers the workspace's channels so a channel the
 * bot cannot answer in is refused here, with the reason, instead of every
 * mention there being skipped later.
 */
export async function configureSlackBotAction(
  connectionId: string,
  config: SlackBotConfig | null
) {
  return orgMutation({ operation: { name: "applications.slackBot.configure", effect: "consequential" }, capability: "applications:connect", entities: [{ kind: "applicationConnection", id: connectionId },{ kind: "knowledgeHub" },{ kind: "alerts" }] },async ({ db, organizationId }) => {
  const expectedAppId = process.env.SLACK_APPLICATION_APP_ID;
  if (config === null) {
    await saveSlackBotSettings(db, organizationId, connectionId, null);
  } else {
    if (
      !expectedAppId ||
      !process.env.SLACK_SIGNING_SECRET ||
      !isSupabaseServiceConfigured()
    ) {
      throw actionRefusal(
        "Configure Slack event delivery on this deployment first: SLACK_APPLICATION_APP_ID and SLACK_SIGNING_SECRET are required."
      );
    }
    const connection = await requireApplicationConnectionForImport(
      db,
      organizationId,
      connectionId
    );
    const channels = await discoverScopesForConnection(connection);
    await saveSlackBotSettings(db, organizationId, connectionId, config, {
      expectedAppId,
      channels,
    });
  }
  revalidateEntities([{ kind: "knowledgeHub" }], organizationId);
  });
}

export async function syncApplicationImportNowAction(importId: string): Promise<void> {
  await runOperation(syncApplicationImportNowOp, { importId });
}

export async function updateApplicationImportConfigurationAction(input: {
  importId: string;
  name: string;
  assistantIds: string[];
  cadence: "manual" | "daily";
  config: Record<string, unknown>;
}): Promise<void> {
  await runOperation(updateApplicationImportConfigurationOp, input);
}

/**
 * Replaces the Import's Assistant scope and immediately propagates it to every
 * materialized Source. The Import is the template; per-Source links never
 * become a second, drifting source of truth.
 */
export async function setApplicationImportAssistantsAction(
  importId: string,
  assistantIds: string[]
): Promise<void> {
  await runOperation(setApplicationImportAssistantsOp, { importId, assistantIds });
}

export async function setApplicationImportEnabledAction(
  importId: string,
  enabled: boolean
): Promise<void> {
  await runOperation(setApplicationImportEnabledOp, { importId, enabled });
}

/** The caller may delete this Connection; hands back the Imports it owns. */
async function requireDeletableConnection(connectionId: string) {
  const { db, organizationId, session } = await requireMember("applications:edit");
  const connection = await db.getSafeApplicationConnection(connectionId);
  if (
    !connection ||
    connection.organizationId !== organizationId ||
    !canDeleteApplicationConnection(connection, session.userId, session)
  ) {
    throw actionRefusal("Application Connection not found");
  }
  const imports = (await db.listApplicationImports(organizationId)).filter(
    (item) => item.connectionId === connectionId
  );
  return { db, organizationId, imports };
}

export async function getApplicationConnectionDeleteImpactAction(
  connectionId: string
): Promise<{ imports: number; sources: number; assistantLinks: number }> {
  const { db, imports } = await requireDeletableConnection(connectionId);
  const mappings = (
    await Promise.all(imports.map((item) => db.listApplicationSources(item.id)))
  ).flat();
  const links = await Promise.all(
    mappings.flatMap((mapping) =>
      mapping.sourceId ? [db.listSourceAssistantLinks(mapping.sourceId)] : []
    )
  );
  return {
    imports: imports.length,
    sources: mappings.filter((mapping) => mapping.sourceId).length,
    assistantLinks: links.reduce((sum, item) => sum + item.length, 0),
  };
}

export async function deleteApplicationImportAction(importId: string): Promise<void> {
  await runOperation(deleteApplicationImportOp, { importId });
}

export async function deleteApplicationConnectionAction(
  connectionId: string
): Promise<void> {
  return orgMutation({ operation: { name: "applications.connections.delete", effect: "consequential" }, capability: "applications:edit", entities: [{ kind: "applicationConnection", id: connectionId },{ kind: "knowledgeHub" },{ kind: "alerts" }] },async () => {
  const { organizationId, imports } = await requireDeletableConnection(connectionId);
  const mutationDb = getWidgetDb();
  const connection = await mutationDb.getApplicationConnection(connectionId);
  if (!connection || connection.organizationId !== organizationId) {
    throw actionRefusal("Application Connection not found");
  }
  for (const applicationImport of imports) {
    await mutationDb.cancelApplicationSyncJobs(
      applicationImport.id,
      "Application Connection deleted"
    );
  }
  await revokeApplicationConnectionCredentials(connection).catch(() => undefined);
  await mutationDb.deleteApplicationConnection(connectionId);
  // A deleted Connection can no longer be reconnected, so the Alert a failed
  // Connector call raised for it (#839) would otherwise stay open forever. The
  // Alerts page and the sidebar badge render that row: revalidate them too.
  await mutationDb.resolveAlertsByKey(organizationId, connectorAlertKey(connectionId));
  revalidateEntities(
    [
      { kind: "alerts" },
      { kind: "knowledgeHub" },
      ...[...new Set(imports.flatMap((item) => item.assistantIds))].map((assistantId) => ({
        kind: "assistantEditor" as const,
        assistantId,
      })),
    ],
    organizationId,
  );
  });
}

/**
 * Re-consent for a Connector action (#839): the same operation the API runs,
 * so the console and a script compute one scope union and open one start path.
 */
export async function requestConnectorReconsentAction(
  connectionId: string,
  actions: string[],
): Promise<{ startPath: string; scopes: string[] }> {
  const result = await runOperation(requestApplicationReconsentOp, {
    id: connectionId,
    actions,
  });
  return { startPath: result.startPath, scopes: result.scopes };
}


/** Eval defaults use the same editor permission and tenant boundary as Assistant configuration. */
export async function evaluationDefaultContextAction(assistantId: string, stage: import("@agent-hub/core").EvaluationStage) {
  const { db, organizationId } = await requireMember();
  const { EVALUATION_STAGES } = await import("@agent-hub/core");
  if (!EVALUATION_STAGES.includes(stage)) throw actionRefusal("Choose a valid stage.");
  const assistant = await db.getAssistant(assistantId);
  if (!assistant || assistant.organizationId !== organizationId) throw actionRefusal("Assistant not found.");
  const [runs, recentRuns] = await Promise.all([
    db.table("evaluationRuns").list({ organizationId, assistantId, stage, status: "completed" }, { limit: 1, orderBy: "updatedAt" }),
    db.table("evaluationRuns").list({ organizationId, assistantId, stage }, { limit: 5, orderBy: "createdAt" }),
  ]);
  return {
    current: stage === "answer" ? { provider: assistant.modelProvider, modelId: assistant.modelId } : (stage === "classifier" || stage === "orchestration"
      ? assistant.tools.evaluationModels?.orchestration ?? assistant.tools.evaluationModels?.classifier
      : assistant.tools.evaluationModels?.[stage]) ?? null,
    run: runs[0] ?? null,
    recentRuns,
  };
}

export async function saveEvaluationDefaultAction(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const { EVALUATION_STAGES } = await import("@agent-hub/core");
  const parsed = z.object({ assistantId: z.string().min(1), stage: z.enum(EVALUATION_STAGES), model: z.object({
    provider: z.enum(["google", "anthropic", "openai", "openai_compatible", "typesafe", "voyage"]), modelId: z.string().min(1).max(200),
  }) }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Choose an Assistant, stage and model." };
  try {
    const { assistantId, stage, model } = parsed.data;
    const { db, organizationId } = await requireMember("evaluations:run", { assistantId });
    const assistant = await db.getAssistant(assistantId);
    if (!assistant || assistant.organizationId !== organizationId) throw new Error("Assistant not found.");
    const [connections, extraModels] = await Promise.all([db.listProviderConnections(organizationId), listPlatformEvalModels()]);
    const options = evaluationModelsForStage(availableEvaluationModels(connections, Boolean(process.env.AI_GATEWAY_API_KEY), extraModels), stage, assistant.modelProvider);
    if (!options.some(option => option.provider === model.provider && option.modelId === model.modelId)) throw new Error("This model is not available for this stage. Check AI Provider settings.");
    const defaults = { ...assistant.tools.evaluationModels, [stage]: model };
    // Both experiments measure the router; changing either replaces its previous choice.
    if (stage === "classifier") delete defaults.orchestration;
    if (stage === "orchestration") delete defaults.classifier;
    const patch: AssistantPatch = { tools: { ...assistant.tools, evaluationModels: defaults } };
    if (stage === "answer" && model.provider !== "typesafe" && model.provider !== "voyage") {
      patch.modelProvider = model.provider;
      patch.modelId = model.modelId;
      patch.modelSource = null;
    }
    await runOperation(updateAssistantOp, { id: assistantId, patch });
    revalidatePath("/eval");
    revalidatePath("/settings/ai");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: thrownMessage(error, "Could not save the default model.") };
  }
}

/** Persist the default used by Auto, with the same ownership guard as Teammate settings. */
export async function saveTeammateDefaultModelAction(input: unknown): Promise<{ ok: true } | { ok: false; error: string }> {
  const parsed = z.object({ teammateId: z.string().min(1), model: z.object({
    provider: z.enum(["google", "anthropic", "openai", "openai_compatible"]),
    modelId: z.string().min(1).max(200).regex(/^\S+$/),
  }) }).safeParse(input);
  if (!parsed.success) return { ok: false, error: "Choose a Teammate and model." };
  try {
    const { db, organizationId, session } = await requireMember("teammates:edit");
    const { canEditTeammate } = await import("@agent-hub/core");
    const teammate = await db.table("teammates").get(parsed.data.teammateId);
    if (!session.role || !teammate || teammate.organizationId !== organizationId || !canEditTeammate(teammate, { userId: session.userId, role: session.role })) throw new Error("Teammate not found.");
    const [connections, extraModels] = await Promise.all([db.listProviderConnections(organizationId), listPlatformEvalModels()]);
    const options = evaluationModelsForStage(availableEvaluationModels(connections, Boolean(process.env.AI_GATEWAY_API_KEY), extraModels), "answer", teammate.modelProvider);
    if (!options.some(option => modelSelector(option) === modelSelector(parsed.data.model))) throw new Error("This model is not available. Check AI Provider settings.");
    const { updateTeammateOp } = await import("@ciele/ops");
    await runOperation(updateTeammateOp, { id: teammate.id, patch: { modelProvider: parsed.data.model.provider, modelId: parsed.data.model.modelId, modelSource: null } });
    revalidatePath("/settings/ai");
    return { ok: true };
  } catch (error) {
    return { ok: false, error: thrownMessage(error, "Could not save the default model.") };
  }
}

export async function updateAlertAction(id: string, patch: Partial<Pick<import("@agent-hub/core").Alert, "type" | "title" | "detail" | "status">>) {
  return runOperation(updateAlertOp, { id, patch });
}

export async function renameSourceAction(sourceId: string, name: string, assistantId?: string) {
  await runOperation(renameSourceOp, { sourceId, name, assistantId });
}

/** An Improvement's validation evidence, each record marked stale or current. */
export async function listImprovementValidationsAction(improvementId: string) {
  return runOperation(listImprovementValidationsOp, { improvementId });
}

/** A Member's own check of the customer widget. Never changes the status. */
export async function recordImprovementValidationAction(input: Parameters<typeof recordImprovementValidationOp.run>[1]) {
  return runOperation(recordImprovementValidationOp, input);
}

/** Queues one bounded synthetic replay against the latest Publication. */
export async function requestImprovementReplayAction(input: Parameters<typeof requestImprovementReplayOp.run>[1]) {
  return runOperation(requestImprovementReplayOp, input);
}
