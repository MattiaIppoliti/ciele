alter table ai_usage add constraint ai_usage_stage_check
  CHECK ((stage = ANY (ARRAY['classify'::text,
    'generate'::text,
    'embed'::text,
    'enrich'::text,
    'verify'::text,
    'goal_eval'::text,
    'evaluation'::text,
    'compost'::text,
    'improvement_proposal'::text,
    'graph_search'::text,
    'graph_cognify'::text,
    'rerank'::text,
    'memory_extract'::text,
    'agent_memory'::text,
    'decide'::text,
    'escalation_summary'::text,
    'operator_draft'::text,
    'conversation_summary'::text,
    'task_suggestion'::text,
    'meeting_notes'::text])));

alter table alerts add constraint alerts_type_check
  CHECK ((type = ANY (ARRAY['integration'::text,
    'crawl'::text,
    'provider'::text,
    'ingestion'::text,
    'knowledge'::text,
    'system'::text])));

alter table application_connections add constraint application_connections_provider_check
  CHECK ((provider = ANY (ARRAY['salesforce'::text,
    'servicenow'::text,
    'slack'::text,
    'onedrive'::text,
    'google_drive'::text,
    'microsoft_mail'::text,
    'sharepoint'::text,
    'confluence'::text,
    'notion'::text,
    'zendesk'::text,
    'microsoft_teams'::text,
    'box'::text,
    'dropbox'::text,
    'jira'::text,
    'dynamics365'::text,
    'freshservice'::text,
    'sap_successfactors'::text,
    'sap_s4hana'::text,
    'hubspot'::text,
    'freshdesk'::text,
    'intercom'::text,
    'topdesk'::text,
    'zoho_desk'::text,
    'github'::text,
    'gitlab'::text,
    'guru'::text])));

alter table background_jobs add constraint background_jobs_kind_check
  CHECK ((kind = ANY (ARRAY['ingest_source'::text,
    'graph_sync_concept'::text,
    'draft_improvement_proposal'::text,
    'draft_goal_proposal'::text,
    'promote_memories'::text,
    'distill_agent_memory'::text,
    'sync_entity_records'::text,
    'sync_application_import'::text,
    'deliver_review_request'::text,
    'resume_reviewed_conversation'::text,
    'resume_webhook_conversation'::text,
    'answer_slack_mention'::text,
    'extract_document_memories'::text,
    'deliver_outbound_webhook'::text,
    'score_assistant_answer'::text,
    'notify_export_ready'::text,
    'summarize_conversation'::text,
    'replay_improvement'::text,
    'deliver_member_mail'::text,
    'resume_flow_wait'::text,
    'run_event_flow'::text,
    'reindex_source'::text])));

alter table export_jobs add constraint export_jobs_kind_check
  CHECK ((kind = ANY (ARRAY['insights_overview'::text,
    'insights_datapoints'::text,
    'insights_languages'::text,
    'audit_log'::text])));

alter table member_notifications add constraint member_notifications_kind_check
  CHECK ((kind = ANY (ARRAY['assigned'::text,
    'mentioned'::text,
    'commented'::text,
    'status_changed'::text,
    'conversation_assigned'::text,
    'conversation_mentioned'::text,
    'conversation_given'::text,
    'response_target_due_soon'::text,
    'response_target_missed'::text,
    'improvement_assigned'::text,
    'improvement_closed'::text,
    'approval_requested'::text,
    'alert_raised'::text,
    'export_ready'::text])));

alter table member_notifications add constraint member_notifications_target_check
  CHECK (((num_nonnulls(task_id, conversation_id, improvement_id, alert_id, approval_id, export_job_id) = 1) AND ((project_id IS NOT NULL) = (task_id IS NOT NULL)) AND ((comment_id IS NULL) OR (task_id IS NOT NULL)) AND ((note_id IS NOT NULL) = (kind = 'conversation_mentioned'::text)) AND ((response_target_id IS NOT NULL) = (kind = ANY (ARRAY['response_target_due_soon'::text,
    'response_target_missed'::text]))) AND
CASE
    WHEN (kind = ANY (ARRAY['assigned'::text,
    'mentioned'::text,
    'commented'::text,
    'status_changed'::text])) THEN (task_id IS NOT NULL)
    WHEN (kind = ANY (ARRAY['improvement_assigned'::text,
    'improvement_closed'::text])) THEN (improvement_id IS NOT NULL)
    WHEN (kind = 'alert_raised'::text) THEN (alert_id IS NOT NULL)
    WHEN (kind = 'approval_requested'::text) THEN (approval_id IS NOT NULL)
    WHEN (kind = 'export_ready'::text) THEN (export_job_id IS NOT NULL)
    ELSE (conversation_id IS NOT NULL)
END));

alter table provider_connections add constraint provider_connections_provider_check
  CHECK ((provider = ANY (ARRAY['anthropic'::text,
    'openai'::text,
    'google'::text,
    'azure_openai'::text,
    'openai_compatible'::text,
    'elevenlabs'::text,
    'ai_gateway'::text])));

alter table sources add constraint sources_kind_check
  CHECK ((kind = ANY (ARRAY['file'::text,
    'url'::text,
    'text'::text,
    'website'::text,
    'application'::text,
    'faq'::text])));

alter table teammate_grants add constraint teammate_grants_domain_check
  CHECK ((domain = ANY (ARRAY['improvements'::text,
    'knowledge'::text,
    'inbox'::text,
    'flows'::text,
    'tasks'::text])));
