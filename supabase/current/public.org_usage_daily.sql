CREATE OR REPLACE FUNCTION public.org_usage_daily(p_organization_id uuid, p_days integer DEFAULT 30)
 RETURNS TABLE(day date, kind text, credential_kind text, provider text, model_id text, calls bigint, input_tokens bigint, output_tokens bigint, units bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  select day, kind, credential_kind, provider, model_id,
         calls, input_tokens, output_tokens, units
  from public.usage_daily
  where organization_id = p_organization_id
    and day < (now() at time zone 'utc')::date
    and day > (now() at time zone 'utc')::date - greatest(p_days, 1)
  union all
  select
    (created_at at time zone 'utc')::date,
    case when stage = 'embed' then 'embedding' else 'chat' end,
    coalesce(credential_kind, 'unknown'),
    provider,
    model_id,
    count(*),
    sum(input_tokens)::bigint,
    sum(output_tokens)::bigint,
    0::bigint
  from public.ai_usage
  where organization_id = p_organization_id
    and created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
  group by 1, 2, 3, 4, 5
  union all
  select
    (created_at at time zone 'utc')::date,
    'crawl',
    case when credential_kind = 'api_key' then 'api_key' else 'platform' end,
    coalesce(crawler_provider, 'unknown'),
    '',
    count(*),
    0::bigint,
    0::bigint,
    sum(page_count)::bigint
  from public.runtime_events
  where organization_id = p_organization_id
    and kind = 'crawl'
    and status = 'succeeded'
    and coalesce(page_count, 0) > 0
    and created_at >= (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
  group by 1, 3, 4
  order by day desc, kind, credential_kind, provider, model_id;
$function$;
