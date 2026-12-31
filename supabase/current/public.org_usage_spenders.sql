CREATE OR REPLACE FUNCTION public.org_usage_spenders(p_organization_id uuid, p_from timestamp with time zone, p_to timestamp with time zone)
 RETURNS TABLE(member_id text, teammate_id text, api_key_id text, routine_id text, flow_id text, assistant_id text, surface text, credential_kind text, provider text, model_id text, calls bigint, input_tokens bigint, output_tokens bigint)
 LANGUAGE sql
 STABLE
 SET search_path TO 'public'
AS $function$
  with bounds as (
    select
      -- First instant of the first UTC day wholly inside the window. Every
      -- truncation is explicitly UTC: truncating in the session TimeZone would
      -- shift this boundary while the rollup's `day` stays a UTC date, and a
      -- shifted boundary makes the two ranges overlap.
      (date_trunc('day', p_from at time zone 'utc') at time zone 'utc')
        + case
            when p_from = (date_trunc('day', p_from at time zone 'utc') at time zone 'utc')
              then interval '0 day'
            else interval '1 day'
          end as first_full_day,
      -- The rollup is only trustworthy for days it has closed: never today.
      least(
        (date_trunc('day', p_to at time zone 'utc') at time zone 'utc'),
        (date_trunc('day', now() at time zone 'utc') at time zone 'utc')
      ) as rollup_end
  ),
  cuts as (
    -- When no whole day fits, both cuts collapse to the window end and the raw
    -- branch covers everything.
    select
      case when rollup_end > first_full_day then first_full_day else p_to end as cut_lo,
      case when rollup_end > first_full_day then rollup_end else p_to end as cut_hi
    from bounds
  )
  select
    member_id, teammate_id, api_key_id, routine_id, flow_id, assistant_id,
    surface, credential_kind, provider, model_id,
    sum(calls)::bigint, sum(input_tokens)::bigint, sum(output_tokens)::bigint
  from public.usage_spender_daily, cuts
  where organization_id = p_organization_id
    and day >= (cuts.cut_lo at time zone 'utc')::date
    and day < (cuts.cut_hi at time zone 'utc')::date
  group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10
  union all
  select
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
    count(*)::bigint, sum(input_tokens)::bigint, sum(output_tokens)::bigint
  from public.ai_usage, cuts
  where organization_id = p_organization_id
    and (
      (created_at >= p_from and created_at < least(cuts.cut_lo, p_to))
      or (created_at >= greatest(cuts.cut_hi, p_from) and created_at < p_to)
    )
  group by 1, 2, 3, 4, 5, 6, 7, 8, 9, 10;
$function$;
