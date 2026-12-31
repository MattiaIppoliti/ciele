CREATE OR REPLACE FUNCTION public.get_insights_overview(p_organization_id uuid, p_from date, p_to date, p_aggregate text, p_assistant_id text DEFAULT NULL::text, p_channel text DEFAULT NULL::text, p_role text DEFAULT NULL::text, p_feedback text DEFAULT NULL::text, p_escalation text DEFAULT NULL::text)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
with
-- Role options remain org-wide but come from the incrementally maintained
-- facet read model. The request never probes historical Conversations or
-- Messages just to populate a dropdown.
role_options as (
  select value as role
  from public.admin_read_facets
  where organization_id = p_organization_id
    and facet = 'insights_role'
    and refs > 0
),
window_conversations as (
  select
    c.id,
    c.assistant_id,
    a.title as assistant_title,
    c.subject_id,
    c.created_at,
    coalesce(c.metadata, '{}'::jsonb) as metadata,
    nullif(
      regexp_replace(
        split_part(regexp_replace(coalesce(c.metadata ->> 'launchUrl', ''), '^https?://', '', 'i'), '/', 1),
        '^www\.',
        '',
        'i'
      ),
      ''
    ) as host,
    c.metadata ->> 'userRole' as user_role,
    -- The language the Visitor wrote in (#956), with the browser locale as the
    -- fallback so a Conversation the pre-flight never saw counts as it did
    -- before. The oracle in `packages/core/src/insights.ts` reads the same two
    -- in the same order; the parity test is what keeps them that way.
    coalesce(
      nullif(c.metadata -> 'preflight' ->> 'spokenLanguage', ''),
      c.metadata ->> 'language'
    ) as language,
    (c.metadata -> 'preflight' ->> 'escalationIntent')::boolean as escalation_intent,
    (c.metadata -> 'preflight' ->> 'endedAtFrustration')::integer as ended_at_frustration,
    (c.metadata -> 'preflight') is not null as has_preflight,
    coalesce((c.metadata ->> 'escalated')::boolean, false) as escalated,
    (c.metadata ->> 'csatScore')::integer as csat_score,
    coalesce(nullif(c.metadata ->> 'userEmail', ''), c.subject_id) as user_key
  from public.conversations c
  join public.assistants a on a.id = c.assistant_id
  where a.organization_id = p_organization_id
    -- Bound the expensive Message existence checks before they run. The old
    -- shape computed feedback/notification facts for the Organization's full
    -- history and discarded old rows in the next CTE.
    and c.created_at >= p_from::timestamptz
    and c.created_at < (p_to + 1)::timestamptz
    -- Preview and Data Assistant traffic is internal staff usage.
    and c.subject_type <> 'member'
    -- People answer email, so it says nothing about the AI.
    and c.metadata ->> 'origin' is distinct from 'email'
),
-- Feedback and notification classification share one grouped Message pass for
-- the requested Conversation window. The previous shape issued up to four
-- correlated probes per row before any product filter was applied.
window_message_facts as (
  select
    m.conversation_id,
    count(*)::integer as message_count,
    bool_or(m.feedback = 1) as has_positive,
    bool_or(m.feedback = -1) as has_negative,
    bool_or(not m.proactive) as has_non_proactive,
    max(m.created_at) as last_message_at
  from public.messages m
  join window_conversations c on c.id = m.conversation_id
  group by m.conversation_id
),
all_conversations as (
  select
    c.*,
    case
      when coalesce(f.has_positive, false) then 1
      when coalesce(f.has_negative, false) then -1
      else 0
    end as feedback,
    (
      coalesce(f.message_count, 0) > 0
      and not coalesce(f.has_non_proactive, false)
    ) as notification_only,
    -- Start to last message, over the whole history (this CTE's messages are
    -- not windowed). Null with no message; `greatest` alone would turn that
    -- null into 0, since it skips nulls.
    case
      when f.last_message_at is null then null
      else greatest(0, extract(epoch from (f.last_message_at - c.created_at)))
    end as duration_seconds
  from window_conversations c
  left join window_message_facts f on f.conversation_id = c.id
),
-- Every conversation the filters admit, nudge-only ones included. Only the
-- Notifications count reads this: a nudge nobody replied to still went out.
filtered_all_conversations as (
  select *
  from all_conversations
  where (p_assistant_id is null or assistant_id = p_assistant_id)
    and (p_channel is null or host = p_channel)
    and (p_role is null or user_role = p_role)
    and (p_feedback is null
      or (p_feedback = 'up' and feedback = 1)
      or (p_feedback = 'down' and feedback = -1))
    and (p_escalation is null
      or (p_escalation = 'escalated' and escalated)
      or (p_escalation = 'not_escalated' and not escalated))
),
-- Rule 2: everything else counts conversations the Visitor actually joined.
filtered_conversations as (
  select * from filtered_all_conversations where not notification_only
),
filtered_messages as (
  select
    m.conversation_id,
    m.role,
    m.feedback,
    m.created_at,
    m.proactive
  from public.messages m
  join filtered_conversations c on c.id = m.conversation_id
  where m.created_at >= p_from::timestamptz
    and m.created_at < (p_to + 1)::timestamptz
),
proactive_messages as (
  select m.created_at
  from public.messages m
  join filtered_all_conversations c on c.id = m.conversation_id
  where m.proactive
    and m.created_at >= p_from::timestamptz
    and m.created_at < (p_to + 1)::timestamptz
),
buckets as (
  select value::date as bucket
  from generate_series(
    case p_aggregate
      when 'weekly' then date_trunc('week', p_from)::date
      when 'monthly' then date_trunc('month', p_from)::date
      else p_from
    end,
    p_to,
    case p_aggregate
      when 'weekly' then interval '1 week'
      when 'monthly' then interval '1 month'
      else interval '1 day'
    end
  ) as value
),
conversation_bucket_counts as (
  select
    case p_aggregate
      when 'weekly' then date_trunc('week', created_at)::date
      when 'monthly' then date_trunc('month', created_at)::date
      else created_at::date
    end as bucket,
    count(*)::integer as conversations,
    count(*) filter (where escalated)::integer as escalated,
    count(distinct user_key)::integer as unique_users,
    avg(duration_seconds) as avg_duration,
    count(csat_score)::integer as csat_ratings,
    count(*) filter (where csat_score >= 4)::integer as csat_satisfied
  from filtered_conversations
  group by 1
),
message_bucket_counts as (
  select
    case p_aggregate
      when 'weekly' then date_trunc('week', created_at)::date
      when 'monthly' then date_trunc('month', created_at)::date
      else created_at::date
    end as bucket,
    -- Rule 1: an unprompted message is not an answer.
    count(*) filter (where role = 'assistant' and not proactive)::integer as ai_answers,
    count(*) filter (where role = 'user')::integer as user_messages,
    count(*) filter (where feedback = 1)::integer as positive,
    count(*) filter (where feedback = -1)::integer as negative
  from filtered_messages
  group by 1
),
notification_bucket_counts as (
  select
    case p_aggregate
      when 'weekly' then date_trunc('week', created_at)::date
      when 'monthly' then date_trunc('month', created_at)::date
      else created_at::date
    end as bucket,
    count(*)::integer as notifications
  from proactive_messages
  group by 1
),
bucket_rows as (
  select
    b.bucket,
    case when p_aggregate = 'monthly' then to_char(b.bucket, 'YYYY-MM') else to_char(b.bucket, 'YYYY-MM-DD') end as label,
    coalesce(c.conversations, 0) as conversations,
    coalesce(c.escalated, 0) as escalated,
    coalesce(c.unique_users, 0) as unique_users,
    coalesce(round(c.avg_duration), 0) as avg_duration_seconds,
    coalesce(c.csat_ratings, 0) as csat_ratings,
    coalesce(c.csat_satisfied, 0) as csat_satisfied,
    coalesce(m.ai_answers, 0) as ai_answers,
    coalesce(n.notifications, 0) as notifications,
    coalesce(m.user_messages, 0) as user_messages,
    coalesce(m.positive, 0) as positive,
    coalesce(m.negative, 0) as negative
  from buckets b
  left join conversation_bucket_counts c on c.bucket = b.bucket
  left join message_bucket_counts m on m.bucket = b.bucket
  left join notification_bucket_counts n on n.bucket = b.bucket
),
stats as (
  select
    (select count(*)::integer from filtered_conversations) as total,
    (select count(*) filter (where escalated)::integer from filtered_conversations) as escalated,
    (select count(*)::integer from filtered_messages where role = 'assistant' and not proactive) as ai_answers,
    (select count(*)::integer from proactive_messages) as notifications,
    (select count(*)::integer from filtered_messages where role = 'user') as user_messages,
    (select count(*) filter (where feedback = 1)::integer from filtered_messages) as positive,
    (select count(*) filter (where feedback = -1)::integer from filtered_messages) as negative,
    (select count(distinct user_key)::integer from filtered_conversations) as unique_users,
    (select round(avg(duration_seconds)) from filtered_conversations) as avg_duration,
    (select count(csat_score)::integer from filtered_conversations) as csat_ratings,
    (select count(*)::integer from filtered_conversations where csat_score >= 4) as csat_satisfied,
    -- Implicit satisfaction (#956): among conversations nobody rated, the
    -- share that ended calm. Rated ones are excluded rather than counted
    -- calm, because the Answer Rating card already reports them.
    (select count(*)::integer from filtered_conversations fc
      where fc.ended_at_frustration is not null
        and not exists (
          select 1 from filtered_messages fm
          where fm.conversation_id = fc.id and fm.feedback in (1, -1)
        )) as unrated_with_signal,
    (select count(*)::integer from filtered_conversations fc
      where fc.ended_at_frustration is not null
        and fc.ended_at_frustration <= 1
        and not exists (
          select 1 from filtered_messages fm
          where fm.conversation_id = fc.id and fm.feedback in (1, -1)
        )) as calm_endings,
    -- Escalation intent (#956): once per conversation, over the ones that
    -- carry a pre-flight. A conversation the shadow never ran on is no
    -- evidence either way, so it is out of the denominator rather than in it
    -- as a negative.
    (select count(*)::integer from filtered_conversations where has_preflight) as with_preflight,
    (select count(*)::integer from filtered_conversations where escalation_intent) as wanted_human
),
-- Finished clocks plus running ones already late. One still in time is no
-- evidence either way.
response_target_stats as (
  select
    count(*) filter (where t.kind = 'first_reply')::integer as first_reply_counted,
    count(*) filter (where t.kind = 'first_reply' and t.done_at <= t.due_at)::integer as first_reply_met,
    count(*) filter (where t.kind = 'solve')::integer as solve_counted,
    count(*) filter (where t.kind = 'solve' and t.done_at <= t.due_at)::integer as solve_met
  from public.response_targets t
  join filtered_conversations c on c.id = t.conversation_id
  where t.done_at is not null or t.due_at < now()
),
languages as (
  select coalesce(
    jsonb_agg(jsonb_build_array(language, count) order by count desc, language),
    '[]'::jsonb
  ) as value
  from (
    select language, count(*)::integer as count
    from filtered_conversations
    where language is not null and language <> ''
    group by language
  ) counts
),
chart as (
  select jsonb_build_object(
    'labels', jsonb_agg(label order by bucket),
    'series', jsonb_build_array(
      jsonb_build_object('key', 'Conversations', 'values', jsonb_agg(conversations order by bucket)),
      jsonb_build_object('key', 'Escalation', 'values', jsonb_agg(escalated order by bucket)),
      jsonb_build_object('key', 'AI answers', 'values', jsonb_agg(ai_answers order by bucket)),
      jsonb_build_object('key', 'Notifications', 'values', jsonb_agg(notifications order by bucket)),
      jsonb_build_object('key', 'User messages', 'values', jsonb_agg(user_messages order by bucket)),
      jsonb_build_object('key', 'Unique users', 'values', jsonb_agg(unique_users order by bucket)),
      jsonb_build_object('key', 'Conversations / User', 'values', jsonb_agg(case when unique_users > 0 then round(conversations::numeric / unique_users, 1) else 0 end order by bucket)),
      jsonb_build_object('key', 'Answers / Conversation', 'values', jsonb_agg(case when conversations > 0 then round(ai_answers::numeric / conversations, 1) else 0 end order by bucket)),
      jsonb_build_object('key', 'Messages / Conversation', 'values', jsonb_agg(case when conversations > 0 then round((ai_answers + user_messages)::numeric / conversations, 1) else 0 end order by bucket)),
      jsonb_build_object('key', 'Questions / Conversation', 'values', jsonb_agg(case when conversations > 0 then round(user_messages::numeric / conversations, 1) else 0 end order by bucket)),
      jsonb_build_object('key', 'Avg. conversation time', 'values', jsonb_agg(avg_duration_seconds order by bucket)),
      jsonb_build_object('key', 'Resolution rate', 'values', jsonb_agg(case when conversations > 0 then round(((conversations - escalated)::numeric / conversations) * 100) else 0 end order by bucket)),
      jsonb_build_object('key', 'Shortcut click', 'values', jsonb_agg(0 order by bucket)),
      jsonb_build_object('key', 'Answer rating', 'values', jsonb_agg(case when positive + negative > 0 then round((positive::numeric / (positive + negative)) * 100) else 0 end order by bucket)),
      jsonb_build_object('key', 'Positive vote', 'values', jsonb_agg(positive order by bucket)),
      jsonb_build_object('key', 'Negative vote', 'values', jsonb_agg(negative order by bucket)),
      jsonb_build_object('key', 'CSAT', 'values', jsonb_agg(case when csat_ratings > 0 then round((csat_satisfied::numeric / csat_ratings) * 100) else 0 end order by bucket))
    )
  ) as value
  from bucket_rows
),
assistant_ranked as (
  select assistant_id as raw_key, assistant_title as raw_label, count(*)::integer as total,
    row_number() over (order by count(*) desc, assistant_id) as rank
  from filtered_conversations
  group by assistant_id, assistant_title
),
assistant_groups as (
  select
    case when rank <= 5 then raw_key else '__other__' end as key,
    case when rank <= 5 then raw_label else 'Other' end as label,
    sum(total)::integer as total
  from assistant_ranked
  group by 1, 2
),
assistant_counts as (
  select
    case when r.rank <= 5 then c.assistant_id else '__other__' end as key,
    case p_aggregate when 'weekly' then date_trunc('week', c.created_at)::date when 'monthly' then date_trunc('month', c.created_at)::date else c.created_at::date end as bucket,
    count(*)::integer as count
  from filtered_conversations c
  join assistant_ranked r on r.raw_key = c.assistant_id
  group by 1, 2
),
assistant_series as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', g.key,
    'label', g.label,
    'values', (select jsonb_agg(coalesce(c.count, 0) order by b.bucket) from buckets b left join assistant_counts c on c.bucket = b.bucket and c.key = g.key),
    'total', g.total,
    'percent', case when (select total from stats) > 0 then round((g.total::numeric / (select total from stats)) * 100) else 0 end
  ) order by g.total desc, g.key), '[]'::jsonb) as value
  from assistant_groups g
),
channel_names as (
  select
    nullif(regexp_replace(split_part(regexp_replace(coalesce(s.config ->> 'url', ''), '^https?://', '', 'i'), '/', 1), '^www\.', '', 'i'), '') as host,
    min(s.name) as name
  from public.sources s
  join public.knowledge_collections kc on kc.id = s.collection_id
  where s.kind = 'website' and kc.organization_id = p_organization_id
  group by 1
),
channel_ranked as (
  select coalesce(host, 'direct') as raw_key,
    case when host is null then 'Direct' else coalesce((select name from channel_names n where n.host = filtered_conversations.host), host) end as raw_label,
    count(*)::integer as total,
    row_number() over (order by count(*) desc, coalesce(host, 'direct')) as rank
  from filtered_conversations
  group by host
),
channel_groups as (
  select case when rank <= 5 then raw_key else '__other__' end as key,
    case when rank <= 5 then raw_label else 'Other' end as label,
    sum(total)::integer as total
  from channel_ranked
  group by 1, 2
),
channel_counts as (
  select
    case when r.rank <= 5 then coalesce(c.host, 'direct') else '__other__' end as key,
    case p_aggregate when 'weekly' then date_trunc('week', c.created_at)::date when 'monthly' then date_trunc('month', c.created_at)::date else c.created_at::date end as bucket,
    count(*)::integer as count
  from filtered_conversations c
  join channel_ranked r on r.raw_key = coalesce(c.host, 'direct')
  group by 1, 2
),
channel_series as (
  select coalesce(jsonb_agg(jsonb_build_object(
    'key', g.key,
    'label', g.label,
    'values', (select jsonb_agg(coalesce(c.count, 0) order by b.bucket) from buckets b left join channel_counts c on c.bucket = b.bucket and c.key = g.key),
    'total', g.total,
    'percent', case when (select total from stats) > 0 then round((g.total::numeric / (select total from stats)) * 100) else 0 end
  ) order by g.total desc, g.key), '[]'::jsonb) as value
  from channel_groups g
),
options as (
  select jsonb_build_object(
    -- Roles you can actually filter to: a notification-only conversation is out of
    -- the population, so offering its role would return an empty result (#546).
    'roles', coalesce((select jsonb_agg(role order by role) from role_options), '[]'::jsonb),
    'channels', coalesce((select jsonb_agg(jsonb_build_object('value', host, 'label', name || ' (' || host || ')') order by name, host) from channel_names where host is not null and (p_assistant_id is null or exists (select 1 from public.sources s join public.assistant_sources ln on ln.source_id = s.id where s.kind = 'website' and ln.assistant_id = p_assistant_id and nullif(regexp_replace(split_part(regexp_replace(coalesce(s.config ->> 'url', ''), '^https?://', '', 'i'), '/', 1), '^www\.', '', 'i'), '') = channel_names.host))), '[]'::jsonb)
  ) as value
)
select jsonb_build_object(
  'stats', jsonb_build_object(
    'total', stats.total,
    'escalated', stats.escalated,
    'resolutionRate', case when stats.total > 0 then round(((stats.total - stats.escalated)::numeric / stats.total) * 100) else null end,
    'positive', stats.positive,
    'negative', stats.negative,
    'answerRating', case when stats.positive + stats.negative > 0 then round((stats.positive::numeric / (stats.positive + stats.negative)) * 100) else 0 end,
    'aiAnswers', stats.ai_answers,
    'notifications', stats.notifications,
    'userMessages', stats.user_messages,
    'uniqueUsers', stats.unique_users,
    'conversationsPerUser', case when stats.unique_users > 0 then round(stats.total::numeric / stats.unique_users, 1) else 0 end,
    'answersPerConversation', case when stats.total > 0 then round(stats.ai_answers::numeric / stats.total, 1) else 0 end,
    'languages', languages.value,
    'implicitSatisfaction', case when stats.unrated_with_signal > 0
      then round((stats.calm_endings::numeric / stats.unrated_with_signal) * 100)
      else null end,
    'escalationIntentRate', case when stats.with_preflight > 0
      then round((stats.wanted_human::numeric / stats.with_preflight) * 100)
      else null end,
    'questionsPerConversation', case when stats.total > 0 then round(stats.user_messages::numeric / stats.total, 1) else 0 end,
    'avgConversationSeconds', stats.avg_duration,
    'csatPercent', case when stats.csat_ratings > 0
      then round((stats.csat_satisfied::numeric / stats.csat_ratings) * 100)
      else null end,
    'csatRatings', stats.csat_ratings,
    'firstReplyTargets', targets.first_reply_counted,
    'firstReplyTargetsMet', targets.first_reply_met,
    'firstReplyOnTime', case when targets.first_reply_counted > 0
      then round((targets.first_reply_met::numeric / targets.first_reply_counted) * 100)
      else null end,
    'solveTargets', targets.solve_counted,
    'solveTargetsMet', targets.solve_met,
    'solvedOnTime', case when targets.solve_counted > 0
      then round((targets.solve_met::numeric / targets.solve_counted) * 100)
      else null end
  ),
  'chart', chart.value,
  'assistantBreakdown', jsonb_build_object('labels', chart.value -> 'labels', 'series', assistant_series.value),
  'channelBreakdown', jsonb_build_object('labels', chart.value -> 'labels', 'series', channel_series.value),
  'options', options.value
)
from stats, response_target_stats targets, languages, chart, assistant_series, channel_series, options;
$function$;
