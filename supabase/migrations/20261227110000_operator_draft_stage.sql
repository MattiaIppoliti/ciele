-- A reply drafted for the Member who holds a Conversation is metered in the AI
-- Usage Ledger under its own stage. The list is restated in full from
-- 20261021180000_escalation_summary_stage.sql, the newest migration that set
-- it. A stage missing from this check is silently dropped by `meterUsage`.

alter table public.ai_usage drop constraint if exists ai_usage_stage_check;
alter table public.ai_usage add constraint ai_usage_stage_check
  check (stage in (
    'classify', 'generate', 'embed', 'enrich', 'verify', 'goal_eval',
    'evaluation', 'compost', 'improvement_proposal', 'graph_search',
    'graph_cognify', 'rerank', 'memory_extract', 'agent_memory', 'decide',
    'escalation_summary', 'operator_draft'
  ));
