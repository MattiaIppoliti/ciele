-- Email received as Conversations.
--
-- An Assistant can have one address on the deployment's mail domain. A mail sent
-- to it becomes a Conversation with `metadata.origin = 'email'`, and a Member's
-- reply leaves as an email in the same thread. No model answers one.
--
-- Members only read here. Every write is the service role's: a Member who could
-- insert might choose a `local_part` such as `billing`, or mark a reply as sent.

-- 1. Tables -----------------------------------------------------------------------

create table public.email_addresses (
  id text primary key,
  organization_id uuid not null,
  assistant_id text not null unique,
  local_part text not null unique check (local_part ~ '^[a-z0-9-]{8,40}$'),
  enabled boolean not null default true,
  created_by uuid references auth.users (id) on delete set null,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  foreign key (assistant_id, organization_id)
    references public.assistants (id, organization_id) on delete cascade
);
create index email_addresses_assistant_org_idx on public.email_addresses (assistant_id, organization_id);
create index email_addresses_created_by_idx on public.email_addresses (created_by);

-- `id` is the Conversation's own id. The reply token lets its holder write into
-- the thread, so no Member can read this table.
create table public.email_threads (
  id text primary key references public.conversations (id) on delete cascade,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  address_id text not null references public.email_addresses (id) on delete cascade,
  reply_token text not null unique,
  correspondent text not null check (char_length(correspondent) <= 320),
  subject text not null default '',
  created_at timestamptz not null default now(),
  unique (id, organization_id, address_id)
);
create index email_threads_organization_idx on public.email_threads (organization_id);
create index email_threads_address_idx on public.email_threads (address_id);

-- `id` is the message's own id, so deleting a message, or its Conversation, takes
-- the email with it. Address and correspondent repeat the thread's: the limits on
-- incoming mail read them from an index.
create table public.email_messages (
  id text primary key references public.messages (id) on delete cascade,
  organization_id uuid not null,
  conversation_id text not null,
  address_id text not null,
  correspondent text not null,
  -- The From address, when it is not the one a reply goes to.
  sender text,
  direction text not null check (direction in ('in', 'out')),
  provider_email_id text,
  rfc_message_id text,
  quoted_text text,
  automatic boolean not null default false,
  attachments jsonb not null default '[]' check (jsonb_typeof(attachments) = 'array'),
  authentication jsonb,
  status text not null check (status in ('received', 'sending', 'sent', 'failed', 'bounced')),
  created_at timestamptz not null default now(),
  unique (conversation_id, provider_email_id),
  foreign key (conversation_id, organization_id, address_id)
    references public.email_threads (id, organization_id, address_id) on delete cascade
);
create index email_messages_thread_idx
  on public.email_messages (conversation_id, organization_id, address_id);
create index email_messages_rfc_idx on public.email_messages (organization_id, rfc_message_id);
create index email_messages_provider_idx on public.email_messages (provider_email_id);
create index email_messages_address_idx on public.email_messages (address_id, direction, created_at desc);
create index email_messages_correspondent_idx
  on public.email_messages (address_id, correspondent, direction, created_at desc);

-- 2. One Organization, one Assistant, one Conversation ------------------------------

create function private.guard_email_thread()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (
    select 1 from public.conversations c
    join public.email_addresses a on a.assistant_id = c.assistant_id
    where c.id = new.id and a.id = new.address_id and a.organization_id = new.organization_id
  ) then
    raise exception 'The conversation and the email address belong to different assistants.' using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function private.guard_email_thread() from public, anon, authenticated;
create trigger guard_email_thread before insert or update of id, organization_id, address_id
  on public.email_threads for each row execute function private.guard_email_thread();

create function private.guard_email_message()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  if not exists (
    select 1 from public.messages m where m.id = new.id and m.conversation_id = new.conversation_id
  ) then
    raise exception 'The message belongs to another conversation.' using errcode = '23514';
  end if;
  return new;
end $$;
revoke all on function private.guard_email_message() from public, anon, authenticated;
create trigger guard_email_message before insert or update of id, conversation_id
  on public.email_messages for each row execute function private.guard_email_message();

-- 3. Who may read -------------------------------------------------------------------

alter table public.email_addresses enable row level security;
alter table public.email_threads enable row level security;
alter table public.email_messages enable row level security;
revoke all on public.email_addresses, public.email_threads, public.email_messages
  from public, anon, authenticated;
grant select on public.email_addresses, public.email_messages to authenticated;
grant all on public.email_addresses, public.email_threads, public.email_messages to service_role;

create policy "members read email addresses" on public.email_addresses
  for select using (assistant_id in (select private.assistants_with('assistants:view')));
create policy "members read emails" on public.email_messages
  for select using (
    exists (
      select 1 from public.conversations c
      where c.id = conversation_id
        and c.assistant_id in (select private.assistants_with('inbox:view'))
    )
  );

-- 4. An email with no status opens its Conversation ----------------------------------

-- Same body as 20261227140000_conversation_triage.sql, plus the email case: no
-- Assistant handles it, so a person has something to do from the first message.
create or replace function private.reopen_conversation()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.conversations
     set triage_status = 'open'
   where id = new.conversation_id
     and (triage_status = 'closed' or (triage_status is null and metadata ->> 'origin' = 'email'));
  return null;
end $$;
revoke all on function private.reopen_conversation() from public, anon, authenticated;

-- 5. A held email is not live chat load ----------------------------------------------

-- Same body as 20261023140000_operator_delivery_presence.sql, plus the origin.
create or replace function private.guard_operator_assignment() returns trigger language plpgsql security definer set search_path=public,pg_temp as $$
declare org uuid; capacity_limit integer; held_count integer; at timestamptz;
begin
 if new.operator_state<>'waiting' or new.assigned_member_id is null then return new; end if;
 if old.assigned_member_id is not distinct from new.assigned_member_id and old.assigned_at is not distinct from new.assigned_at and old.operator_state='waiting' then return new; end if;
 select organization_id into org from public.assistants where id=new.assistant_id;
 perform pg_advisory_xact_lock(hashtextextended(org::text||':'||new.assigned_member_id::text,0));
 at:=clock_timestamp();
 select o.capacity into capacity_limit from public.help_desk_operators o
 join public.organization_members m on m.organization_id=o.organization_id and m.user_id=o.member_id
 join public.operator_presence p on p.organization_id=o.organization_id and p.member_id=o.member_id
 where o.organization_id=org and o.help_desk_id=new.waiting_help_desk_id and o.member_id=new.assigned_member_id
 and m.role in ('owner','admin','editor','support_agent') and p.status='available' and p.updated_at>at-interval '2 minutes';
 if capacity_limit is null or new.waiting_since is null or new.waiting_since+coalesce(new.wait_timeout_minutes,5)*interval '1 minute'<=at then return null; end if;
 select count(*) into held_count from public.conversations c join public.assistants a on a.id=c.assistant_id
 where a.organization_id=org and c.metadata->>'origin' is distinct from 'email' and ((c.operator_state='held' and c.operator_member_id=new.assigned_member_id)
 or (c.operator_state='waiting' and c.assigned_member_id=new.assigned_member_id and c.waiting_since+coalesce(c.wait_timeout_minutes,5)*interval '1 minute'>at));
 if held_count>=capacity_limit then return null; end if;
 return new;
end;
$$;
revoke all on function private.guard_operator_assignment() from public,anon,authenticated;

-- 6. Insights leaves email out --------------------------------------------------------

-- Same body as 20261227150000_response_targets.sql, plus the origin.
create or replace function public.get_insights_overview(
  p_organization_id uuid,
  p_from date,
  p_to date,
  p_aggregate text,
  p_assistant_id text default null,
  p_channel text default null,
  p_role text default null,
  p_feedback text default null,
  p_escalation text default null
)
returns jsonb
language sql
security invoker
set search_path = public
as $$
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
$$;

-- Same body as 20260927120000_dashboard_facts.sql, plus the origin.
create or replace function public.org_dashboard_conversations(
  p_organization_id uuid,
  p_from timestamptz,
  p_to timestamptz
)
returns table (
  day text,
  assistant_id text,
  escalated boolean,
  conversations bigint
)
language sql
stable
security invoker
set search_path = public
as $$
  select
    to_char(c.created_at at time zone 'utc', 'YYYY-MM-DD'),
    c.assistant_id,
    coalesce((c.metadata ->> 'escalated')::boolean, false),
    count(*)::bigint
  from public.conversations c
  join public.assistants a on a.id = c.assistant_id
  where a.organization_id = p_organization_id
    and c.subject_type <> 'member'
    and c.metadata ->> 'origin' is distinct from 'email'
    and c.created_at >= p_from
    and c.created_at < p_to
  group by 1, 2, 3;
$$;
