CREATE OR REPLACE FUNCTION public.org_usage_meters(p_organization_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(resource text, credential_kind text, provider text, model_id text, calls bigint, input_tokens bigint, output_tokens bigint, units bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with bounds as (
    select
      -- First instant of the first UTC day wholly inside the window. Every
      -- truncation here is explicitly UTC: `date_trunc('day', <timestamptz>)`
      -- would truncate in the session TimeZone, shifting this boundary by the
      -- zone's offset while usage_daily.day stays a UTC date, and a shifted
      -- boundary makes the rollup and live ranges overlap, double-counting the
      -- hours between the two frames.
      case
        when p_from = (date_trunc('day', p_from at time zone 'utc') at time zone 'utc')
          then (date_trunc('day', p_from at time zone 'utc') at time zone 'utc')
        else (date_trunc('day', p_from at time zone 'utc') at time zone 'utc')
          + interval '1 day'
      end as first_full_day,
      -- The rollup is only trustworthy for days it has closed: never today.
      least(
        (date_trunc('day', p_to at time zone 'utc') at time zone 'utc'),
        (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
      ) as rollup_end
  ),
  cuts as (
    -- When no whole day fits (a short window, or one entirely inside today),
    -- both cuts collapse to the window end and the raw branch covers it all.
    select
      case when rollup_end > first_full_day then first_full_day else p_to end as cut_lo,
      case when rollup_end > first_full_day then rollup_end else p_to end as cut_hi
    from bounds
  )
  -- Whole closed days, from the rollup.
  select
    case kind when 'chat' then 'ai' when 'embedding' then 'embedding' else 'scraping' end,
    credential_kind, provider, model_id,
    sum(calls)::bigint, sum(input_tokens)::bigint, sum(output_tokens)::bigint,
    sum(units)::bigint
  from public.usage_daily, cuts
  where organization_id = p_organization_id
    and day >= (cuts.cut_lo at time zone 'utc')::date
    and day < (cuts.cut_hi at time zone 'utc')::date
  group by 1, 2, 3, 4
  union all
  -- Partial head and tail, live from the model ledger.
  select
    case when stage = 'embed' then 'embedding' else 'ai' end,
    coalesce(credential_kind, 'unknown'), provider, model_id,
    count(*)::bigint, sum(input_tokens)::bigint, sum(output_tokens)::bigint, 0::bigint
  from public.ai_usage, cuts
  where organization_id = p_organization_id
    and (
      (created_at >= p_from and created_at < least(cuts.cut_lo, p_to))
      or (created_at >= greatest(cuts.cut_hi, p_from) and created_at < p_to)
    )
  group by 1, 2, 3, 4
  union all
  -- Partial head and tail, live from crawl telemetry.
  select
    'scraping',
    case when credential_kind = 'api_key' then 'api_key' else 'platform' end,
    coalesce(crawler_provider, 'unknown'),
    '',
    count(*)::bigint, 0::bigint, 0::bigint, sum(page_count)::bigint
  from public.runtime_events, cuts
  where organization_id = p_organization_id
    and kind = 'crawl'
    and status = 'succeeded'
    and coalesce(page_count, 0) > 0
    and (
      (created_at >= p_from and created_at < least(cuts.cut_lo, p_to))
      or (created_at >= greatest(cuts.cut_hi, p_from) and created_at < p_to)
    )
  group by 1, 2, 3, 4;
$function$;
