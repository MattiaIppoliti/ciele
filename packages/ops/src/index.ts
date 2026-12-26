/**
 * `@ciele/ops`, the operations layer (#620): every admin operation as
 * (context, validated input) → result, declaring its capability and the
 * entities it mutates. The web app's server actions and the /api/v1 routes
 * both execute these; neither surface re-implements behavior.
 *
 * Framework-free: depends on `@agent-hub/core`, `@agent-hub/db` and zod,
 * nothing else. Side effects that need more than the surface's Db go through
 * `OperationContext.ports`, wired per caller.
 */

export type { MutatedEntity } from "./entities";
export {
  outboundWebhookInputSchema, outboundWebhookPatchSchema, listOutboundWebhooksOp, createOutboundWebhookOp,
  updateOutboundWebhookOp, deleteOutboundWebhookOp, listWebhookDeliveriesOp, sendWebhookTestOp,
} from "./outbound-webhooks";
export { escapeCsvField, parseCsv, recordsToCsv, tableToCsv } from "./csv";
export {
  OperationError,
  defineOperation,
  type Operation,
  authorizeOperation,
  contextAllows,
  operationAssistantId,
  operationCapabilities,
  type OperationCapability,
  type OperationEffect,
  type OperationTier,
  type OperationContext,
  type TeammateActor,
} from "./operation";
// The Rust service seam (#1121): which operations run there, and the client that sends them.
export {
  createHttpRemoteExecutor,
  registerRemoteExecutor,
  RUST_OPERATIONS,
  signAssertion,
  type DbScope,
  type RemoteExecutor,
  type RemoteOperationCall,
} from "./remote";

// Assistants domain (#620): the extraction pattern later domains follow.
export {
  assistantPatchSchema,
  createAssistantOp,
  deleteAssistantOp,
  duplicateAssistantOp,
  askAssistantInput,
  askAssistantOp,
  getAssistantOp,
  listAssistantsOp,
  listAssistantsPageOp,
  updateAssistantOp,
} from "./assistants";

// Flows domain (#621): the authoritative router, invariants included.
export {
  createFlowOp,
  deleteFlowOp,
  draftFlowOp,
  flowCatalogOp,
  flowInputSchema,
  flowPatchSchema,
  flowTriggerSchema,
  getFlowOp,
  listFlowsOp,
  listHttpFlowRunsOp,
  testFlowOp,
  proposeFlowOp,
  reorderFlowsOp,
  updateFlowOp,
} from "./flows";

// The Flows Agent (#838): the per-Assistant system Teammate behind the canvas.
export {
  adoptFlowsAgentThreadOp,
  ensureFlowsAgentOp,
  listFlowsAgentThreadOp,
  readFlowsAgentConversationOp,
} from "./flows-agent";

// Knowledge domain (#622): sources, FAQs, re-crawl; pipeline via ports.
export {
  addOrgSourceOp,
  addSourceOp,
  createFaqOp,
  deleteSourceOp,
  deleteSourcesOp,
  soleSourceAssistant,
  unlinkSourceOp,
  unlinkSourcesOp,
  getSourceOp,
  importFaqsOp,
  createOrgFaqOp,
  getOrgFaqOp,
  importOrgFaqsOp,
  extractSourceMemoriesOp,
  getDocumentSummaryOp,
  getSourceDocumentOp,
  listDocumentChunksOp,
  setDocumentExcludedOp,
  setDocumentsExcludedOp,
  listCollectionsOp,
  listDocumentMemoriesOp,
  forgetKnowledgeMemoryOp,
  restoreKnowledgeMemoryOp,
  searchKnowledgeOp,
  listSourceDocumentsOp,
  updateOrgFaqOp,
  faqUpdateInput,
  faqRestoreInput,
  listOrgFaqsOp,
  listOrgKnowledgeSourcesOp,
  listSourcesOp,
  recrawlSourceOp,
  setDirectAccessOp,
  setSourceLinksOp,
  renameSourceOp,
} from "./knowledge";

// Publish domain (#623): immutable Publication snapshots.
export {
  publicationStatusOp,
  publishAssistantOp,
  republishOp,
  unpublishAssistantOp,
} from "./publish";

// Approvals domain (#958): actions the approval gate stopped, decided by a
// Member. Approving runs the action the row carries, never a re-derived one.
export { decideActionApprovalOp } from "./action-approvals";

// Reviews domain (#841): the Human review gate's requests, listed and decided.
export {
  decideReviewOp,
  getReviewOp,
  listReviewsOp,
} from "./reviews";

// Applications domain (#839): the Organization's Application Connections as
// the Connector action sees them, and re-consent for missing scopes.
export {
  listApplicationConnectionsOp,
  listConnectorActionsOp,
  requestApplicationReconsentOp,
} from "./applications";
export type { ApplicationConnectionView } from "./applications";
export {
  createApplicationImportOp,
  deleteApplicationImportOp,
  listApplicationImportDocumentsOp,
  setApplicationImportAssistantsOp,
  setApplicationImportEnabledOp,
  syncApplicationImportNowOp,
  updateApplicationImportConfigurationOp,
  type ApplicationImportDocumentRow,
} from "./application-imports";

// Teammates domain (#768): the org's internal AI colleagues. Ownership and
// visibility are enforced here, over the domain package's pure rules.
export {
  createTeammateOp,
  deleteTeammateOp,
  getTeammateOp,
  hideTeammateOp,
  listTeammateThreadOp,
  listTeammatesOp,
  readTeammateConversationOp,
  setTeammateMessageFeedbackOp,
  startReferralOp,
  unhideTeammateOp,
  teammateInputSchema,
  teammatePatchSchema,
  updateTeammateOp,
} from "./teammates";
export { readableTeammate } from "./teammate-access";

// Teammate channels (#778): the group thread as an org resource. Capability is
// `member` throughout, because opening a thread is not configuring an agent; the
// visibility rule is membership, and the two oversight reads are the only ones
// that ignore it (and declare `manageMembers` for saying so).
export {
  addChannelMembersOp,
  addChannelTeammatesOp,
  channelInputSchema,
  channelMembersSchema,
  channelPatchSchema,
  channelTeammatesSchema,
  createChannelOp,
  deleteChannelOp,
  getChannelOp,
  listChannelMentionsOp,
  listChannelsOp,
  listOrgChannelsOp,
  markChannelReadOp,
  postChannelMessageOp,
  readOrgChannelOp,
  removeChannelMemberOp,
  removeChannelTeammateOp,
  updateChannelOp,
} from "./channels";
export type { ChannelMention } from "./channels";

// Inbox domain (#624): read-only conversation review.
export type { InboxConversationDetail } from "./inbox";
export {
  deleteConversationOp,
  getConversationOp,
  getInboxConversationReviewOp,
  getInboxFacetsOp,
  INBOX_SUMMARY_WINDOW_LIMIT,
  listInboxPageOp,
  readConversationsForExportOp,
  readInboxSummaryWindowOp,
  sendConversationFeedbackOp,
  setConversationLegalHoldOp,
  setConversationPinnedOp,
  setMessageFeedbackOp,
  summariseConversationOp,
} from "./inbox";

// Status, priority, Labels and assignee on Conversations.
export { listTriageOptionsOp, triageConversationsOp } from "./conversation-triage";
export type {
  ConversationAssignment,
  TriageConversationsResult,
  TriagedConversation,
  TriageOptions,
} from "./conversation-triage";

// Response targets: the clocks of a wait for a person.
export { LATE_TARGETS_LIMIT, listResponseTargetsOp, startDeskResponseTargets } from "./response-targets";

// Quick Texts for the Inbox reply box (#1085).
export {
  createQuickTextOp,
  deleteQuickTextOp,
  listQuickTextsOp,
  quickTextInputSchema,
  quickTextPatchSchema,
  updateQuickTextOp,
} from "./quick-texts";

// Operators per Help Desk, presence and assignment (#1084).
export {
  assignWaitingConversations,
  desksWithAvailableOperator,
  getOperatorStatusOp,
  listHelpDeskOperatorsOp,
  setHelpDeskOperatorsOp,
  setOperatorStatusOp,
} from "./operator-staffing";

// Contacts, the people behind Visitor Conversations: console only.
export type { ContactDetail, ContactFact, ContactNoteView } from "./contacts";
export {
  CONTACT_CONVERSATION_LIMIT,
  createContactNoteOp,
  deleteContactNoteOp,
  eraseContactOp,
  getContactOp,
  getConversationContactOp,
  listContactConversationsOp,
  listContactNotesOp,
  listContactsOp,
  mergeContactsOp,
  previewContactErasureOp,
  updateContactNoteOp,
  updateContactOp,
} from "./contacts";

// Internal Notes on a Conversation: console only.
export { touchPresenceOp } from "./presence";
export type { ConversationNotePeople } from "./conversation-notes";
export {
  createConversationNoteOp,
  deleteConversationNoteOp,
  listConversationNotePeopleOp,
  listConversationNotesOp,
  restoreConversationNoteOp,
  updateConversationNoteOp,
} from "./conversation-notes";
export { listMembersWhoCan, membersWhoCan } from "./members-who-can";

// Human operators (#1082): take a live Conversation over, answer, hand back.
export type { ConversationEmails, ConversationLive, OperatorReply, TakeOverResult, WaitingConversation } from "./operators";
export {
  draftConversationReplyOp,
  listConversationEmailsOp,
  listWaitingConversationsOp,
  readConversationLiveOp,
  readEmailFileOp,
  releaseConversationOp,
  replyToConversationOp,
  resendEmailOp,
  takeOverConversationOp,
} from "./operators";

// Email Addresses: where an Assistant receives email.
export type { EmailAddressState } from "./email-addresses";
export { getEmailAddressOp, replaceEmailAddressOp, setEmailAddressOp } from "./email-addresses";

// Improvements domain (#625): list / detail / update, plus the Suggested Fix
// lifecycle (#770), whose accept path is the ADR-0017 amendment's one branch.
export {
  acceptSuggestedFixOp,
  dismissSuggestedFixOp,
  getImprovementOp,
  improvementPatchSchema,
  listImprovementsPageOp,
  updateImprovementOp,
} from "./improvements";

// Routines (#772): recurring unattended runs, governed by the Teammate's own
// ownership rule and capped at five per Teammate.
export {
  createRoutineOp,
  deleteRoutineOp,
  listRoutinesOp,
  routinePatchSchema,
  updateRoutineOp,
} from "./routines";

// Teammate action grants (#770): who grants what, and what a granted domain
// actually lets a Teammate do inside a turn.
export {
  listTeammateGrantsOp,
  setTeammateGrantsOp,
  type TeammateGovernance,
} from "./teammate-grants";
// Memory documents (#771): the three layers, their history, and the two
// writes a Teammate performs mid-turn (not grant-gated: acting on the
// console's domains is #770's rows, remembering is what makes it a colleague).
export {
  getTeammateMemoryOp,
  revertMyMemoryOp,
  writeMyMemoryOp,
  writeProjectDocumentOp,
  writeTeammateMemoryOp,
  type MemoryDocumentView,
} from "./memory";

export {
  grantedCapabilities,
  runTeammateAction,
  teammateActions,
  teammateMemoryActions,
} from "./teammate-actions";

export type { OperationPorts } from "./operation";

export {
  setTicketingTargetOp,
  ticketingTargetBodySchema,
  createHelpDeskOp,
  createSupportChannelOp,
  deleteHelpDeskOp,
  deleteSupportChannelOp,
  disconnectTicketingIntegrationOp,
  getHelpDeskOp,
  helpDeskInputSchema,
  helpDeskPatchSchema,
  listHelpDesksOp,
  reorderSupportChannelsOp,
  supportChannelInputSchema,
  supportChannelPatchSchema,
  updateHelpDeskOp,
  updateSupportChannelOp,
} from "./help-desks";

export {
  createAssistantGoalOp,
  createSkillOp,
  deleteAssistantGoalOp,
  deleteSkillOp,
  getAssistantSkillsOp,
  goalExpectationsSchema,
  listAlertsOp,
  listAssistantGoalsOp,
  listSkillsOp,
  resolveAlertOp,
  updateAlertOp,
  setAssistantSkillsOp,
  skillInputSchema,
  skillPatchSchema,
  updateAssistantGoalOp,
  updateSkillOp,
} from "./configuration";

export {
  createInviteOp,
  createOrgApiKeyOp,
  getOrganizationOp,
  listInvitesOp,
  listMembersOp,
  listOrgApiKeysOp,
  leaveOrganizationOp,
  organizationPatchSchema,
  removeMemberOp,
  resendInviteOp,
  revokeInviteOp,
  revokeOrgApiKeyOp,
  deleteOrgApiKeyOp,
  setOrgBudgetOp,
  updateMemberRoleOp,
  updateOrganizationOp,
  getTwoFactorRequirementOp,
  setTwoFactorRequirementOp,
  resetMemberTwoFactorOp,
} from "./organization";

// Roles (#1164, ADR-0028).
export {
  assertMayHandOn,
  createRoleOp,
  deleteRoleOp,
  getRoleOp,
  listRolesOp,
  resetRoleOp,
  roleView,
  setRoleDefaultsOp,
  updateRoleOp,
  type RoleView,
} from "./roles";

export {
  apiIntegrationInputSchema,
  createFederatedProviderConnectionOp,
  createOpenAiCompatibleConnectionOp,
  createProviderApiKeyOp,
  deleteApiIntegrationOp,
  deleteProviderConnectionOp,
  disconnectSsoConnectionOp,
  getApiIntegrationOp,
  getSsoConnectionOp,
  listProviderConnectionsOp,
  openAiCompatibleInputSchema,
  setApiIntegrationOp,
  setEmbeddingConnectionOp,
  setSsoConnectionOp,
  ssoConnectionInputSchema,
  type ApiIntegrationView,
  type ProviderConnectionView,
} from "./integrations";

export {
  deleteCrawlerConnectionOp,
  setCrawlerConnectionOp,
} from "./crawlers";

export {
  deleteMemoryOp,
  getMemorySettingsOp,
  getSsoIdentityOp,
  listMemorySubjectsPageOp,
  listSubjectMemoriesOp,
  setMemorySettingsOp,
  setSsoIdentityOp,
  validateSsoIdentityOp,
  wipeSubjectMemoriesOp,
} from "./data";

// The one workflow operation (#773 follow-up): persona + grants + routines.
export { knowledgeGapsOp, openConversationsDigestOp, overdueTasksOp } from "./routine-reports";
export type { KnowledgeGaps, OpenConversationsDigest, OverdueTasks } from "./routine-reports";
export { provisionTeammateOp } from "./teammate-provision";
export type { ProvisionedTeammate } from "./teammate-provision";

// Usage, read-only (#853): the plan's meters and who spent the window's
// credits. Nothing here mutates and nothing here is a purchase.
export {
  readUsageMetersOp,
  readUsageSpendersOp,
} from "./usage";

// Eval (#992): datasets and synthetic model-comparison runs. The runtime half
// of a run rides the `evaluation` port.
export {
  EVALUATION_RUN_CAP,
  createEvaluationDatasetOp,
  evaluationDatasetSchema,
  evaluationExampleSchema,
  evaluationRunSchema,
  startEvaluationRunOp,
} from "./evaluation";

// Ciele AI: the Organization's default AI layer, and the platform catalogue it
// acts through, as the chatting Member.
export { ensureCieleAiOp } from "./ciele-ai";
export {
  PLATFORM_RUN_OPERATION,
  teammateToolset,
  type TeammateTool,
  type TeammateToolRun,
  type TeammateToolsetMember,
} from "./teammate-toolset";
export {
  describePlatformOperation,
  listPlatformOperations,
  platformOperationDomains,
  platformOperationPolicy,
  runPlatformOperation,
} from "./platform-actions";
export { configureTeammateRuntimeOp, teammateRuntimeSchema } from "./teammate-runtime";

export {
  createChatShareOp,
  deleteChatShareOp,
  listChatSharesOp,
  openSharedChatOp,
  refreshChatShareOp,
  type SharedChat,
} from "./chat-shares";
export { listThreadPreferencesOp, setThreadPreferenceOp, deleteThreadOp } from "./thread-preferences";

// Work management (map #1039, spec #1059): Projects as the container of the
// work, Tasks, Labels, comments, Saved Views, Favorites, Member Notifications,
// and the reads the work views render from. `workLog` is the port for the two
// system writes (activity, notifications).
export {
  archiveTaskOp,
  bulkUpdateTasksOp,
  createTaskOp,
  deleteTaskOp,
  getTaskOp,
  listProjectTasks,
  listTasksOp,
  taskUpdateBodySchema,
  type TaskDetail,
  type TaskPage,
  taskFieldsSchema,
  type TaskUpdateInput,
  undoCompleteTaskOp,
  updateTaskOp,
} from "./tasks";
export { suggestTasksOp, type SuggestedTask } from "./task-suggestions";
export {
  createMeetingOp,
  deleteMeetingOp,
  deleteMeetingTranscriptOp,
  getMeetingOp,
  listMeetingsOp,
  recordMeetingDecisionsOp,
  setMeetingTranscriptOp,
  updateMeetingOp,
  writeMeetingNotesOp,
  type MeetingDetail,
  type MeetingListItem,
} from "./meetings";
export {
  createProjectOp,
  deleteProjectOp,
  duplicateProjectOp,
  getProjectOp,
  listMilestonesOp,
  listProjectsOp,
  milestonesBodySchema,
  listProjectMembersOp,
  projectDeletionSummaryOp,
  projectPatchSchema,
  setMilestonesOp,
  setProjectMembersOp,
  updateProjectOp,
} from "./projects-work";
export {
  createTaskLabelOp,
  deleteTaskLabelOp,
  listTaskLabelsOp,
  taskLabelPatchSchema,
  updateTaskLabelOp,
} from "./task-labels";
export {
  COMMENT_RESTORE_WINDOW_MS,
  createTaskCommentOp,
  deleteTaskCommentOp,
  listTaskCommentsOp,
  reactToTaskCommentOp,
  restoreTaskCommentOp,
  updateTaskCommentOp,
  type CommentView,
} from "./task-comments";
export {
  PROJECT_FILE_MAX_BYTES,
  createProjectFileOp,
  deleteProjectFileOp,
  discardProjectFileUploadOp,
  getProjectFileOp,
  listProjectFilesOp,
  prepareProjectFileOp,
  projectFileContentType,
  renameProjectFileOp,
} from "./project-files";
export {
  createSavedViewOp,
  deleteSavedViewOp,
  listFavoritesOp,
  setFavoriteOp,
  updateSavedViewOp,
} from "./work-views";
export {
  archiveNotificationsOp,
  countUnreadNotificationsOp,
  deleteNotificationsOp,
  getNotificationPreferencesOp,
  listMemberNotificationsOp,
  markNotificationsOp,
  notificationPulseOp,
  notificationTriageOp,
  setNotificationPreferencesOp,
  snoozeNotificationsOp,
  type NotificationItem,
  type ResolvedNotificationPreferences,
  type WorkNotificationItem,
} from "./member-notifications";
export {
  allTasksOp,
  myTasksOp,
  projectWorkspaceOp,
  workActivityOp,
  workArchiveOp,
  workDirectoryOp,
  type AssignedImprovement,
  type MyTasks,
  type ProjectWorkspace,
  type TaskSet,
  type WorkDirectory,
} from "./work-reads";
export { todayUtc, type WorkPerson } from "./work-access";
export type { WorkActivityEntry, WorkNotificationRow } from "./operation";

export { listMcpServersOp, createMcpServerOp, refreshMcpServerOp, setMcpToolPolicyOp, deleteMcpServerOp } from "./remote-mcp";

export { listBusinessHoursOp, createBusinessHoursOp, updateBusinessHoursOp, deleteBusinessHoursOp, setDefaultTimezoneOp, businessHoursInputSchema } from "./business-hours";

export { setDocumentReviewOp, listFaqHistoryOp, restoreFaqVersionOp } from "./knowledge";

export { checkFaqDuplicatesOp, getSourceUsageOp } from "./knowledge";

export { assistantAccessInput, getMemberAssistantAccessOp, listAssistantAccessOp, setAssistantAccessOp, setMemberAssistantScopeOp } from "./assistant-access";

export { auditLogFilterInput, listAuditLogOp, exportAuditLogOp } from "./audit-log";

export { recordAuditOutcome } from "./audit";

// The Trash: restore what somebody deleted, for 30 days.
export type { TrashEntry, TrashRestored } from "./trash";
export { deleteFromTrashOp, listTrashOp, restoreFromTrashOp } from "./trash";

export { assistantBundleSchema, exportAssistantBundleOp, importAssistantBundleOp, portableFlowValue, type ReferenceKind } from "./assistant-bundles";

export { exportScheduleDefinition, exportSchedulePatch, listExportSchedulesOp, createExportScheduleOp, updateExportScheduleOp, deleteExportScheduleOp } from "./export-schedules";

export { listImprovementValidationsOp, recordImprovementValidationOp, requestImprovementReplayOp } from "./improvement-validation";
