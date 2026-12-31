CREATE OR REPLACE FUNCTION public.rollup_usage_daily(p_days integer DEFAULT 2)
 RETURNS integer
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  with window_start as (
    select (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
      - (greatest(p_days, 1) - 1) * interval '1 day' as from_ts
  ),
  model_rows as (
    insert into public.usage_daily
      (organization_id, day, kind, credential_kind, provider, model_id,
       calls, input_tokens, output_tokens, units, updated_at)
    select
      organization_id,
      (created_at at time zone 'utc')::date,
      case when stage = 'embed' then 'embedding' else 'chat' end,
      coalesce(credential_kind, 'unknown'),
      provider,
      model_id,
      count(*),
      sum(input_tokens),
      sum(output_tokens),
      0,
      now()
    from public.ai_usage
    where created_at >= (select from_ts from window_start)
    group by 1, 2, 3, 4, 5, 6
    on conflict (organization_id, day, kind, credential_kind, provider, model_id)
    do update set
      calls = excluded.calls,
      input_tokens = excluded.input_tokens,
      output_tokens = excluded.output_tokens,
      units = excluded.units,
      updated_at = excluded.updated_at
    returning 1
  ),
  crawl_rows as (
    insert into public.usage_daily
      (organization_id, day, kind, credential_kind, provider, model_id,
       calls, input_tokens, output_tokens, units, updated_at)
    select
      organization_id,
      (created_at at time zone 'utc')::date,
      'crawl',
      case when credential_kind = 'api_key' then 'api_key' else 'platform' end,
      coalesce(crawler_provider, 'unknown'),
      '',
      count(*),
      0,
      0,
      sum(page_count),
      now()
    from public.runtime_events
    where kind = 'crawl'
      and status = 'succeeded'
      and coalesce(page_count, 0) > 0
      and created_at >= (select from_ts from window_start)
    group by 1, 2, 4, 5
    on conflict (organization_id, day, kind, credential_kind, provider, model_id)
    do update set
      calls = excluded.calls,
      units = excluded.units,
      updated_at = excluded.updated_at
    returning 1
  ),
  spender_rows as (
    insert into public.usage_spender_daily
      (organization_id, day, member_id, teammate_id, api_key_id, routine_id,
       flow_id, assistant_id, surface, credential_kind, provider, model_id,
       calls, input_tokens, output_tokens, updated_at)
    select
      organization_id,
      (created_at at time zone 'utc')::date,
      -- Absent identities key as '' so the rollup has one "nobody" bucket
      -- rather than a row per null combination.
      coalesce(member_id::text, ''),
      coalesce(teammate_id, ''),
      coalesce(api_key_id::text, ''),
      coalesce(routine_id, ''),
      coalesce(flow_id, ''),
      coalesce(assistant_id, ''),
      coalesce(surface, ''),
      coalesce(credential_kind, 'unknown'),
      provider,
      model_id,
      count(*),
      sum(input_tokens),
      sum(output_tokens),
      now()
    from public.ai_usage
    where created_at >= (select from_ts from window_start)
    group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12
    on conflict (organization_id, day, member_id, teammate_id, api_key_id,
                 routine_id, flow_id, assistant_id, surface, credential_kind,
                 provider, model_id)
    do update set
      calls = excluded.calls,
      input_tokens = excluded.input_tokens,
      output_tokens = excluded.output_tokens,
      updated_at = excluded.updated_at
    returning 1
  )
  select (select count(*) from model_rows)::integer
       + (select count(*) from crawl_rows)::integer
       + (select count(*) from spender_rows)::integer;
$function$;
