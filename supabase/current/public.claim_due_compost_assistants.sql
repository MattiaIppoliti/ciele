CREATE OR REPLACE FUNCTION public.claim_due_compost_assistants(p_due_before timestamp with time zone, p_stale_before timestamp with time zone, p_limit integer)
 RETURNS TABLE(assistant_id text, organization_id uuid, last_run_at timestamp with time zone)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
begin
  return query
  with due as (
    select
      a.id as assistant_id,
      a.organization_id,
      r.created_at as last_run_at
    from public.assistants a
    join public.organizations o on o.id = a.organization_id
    left join lateral (
      select created_at from public.compost_runs
      where assistant_id = a.id
      order by created_at desc
      limit 1
    ) r on true
    left join public.compost_claims cl on cl.assistant_id = a.id
    where o.compost_opt_out = false
      and exists (select 1 from public.publications p where p.assistant_id = a.id)
      and (r.created_at is null or r.created_at < p_due_before)
      and (cl.assistant_id is null or cl.claimed_at < p_stale_before)
    order by r.created_at asc nulls first
    limit p_limit
  ),
  claimed as (
    insert into public.compost_claims (assistant_id, claimed_at)
    select assistant_id, now() from due
    on conflict (assistant_id) do update
      set claimed_at = now()
      where public.compost_claims.claimed_at < p_stale_before
    returning assistant_id
  )
  select d.assistant_id, d.organization_id, d.last_run_at
  from due d
  join claimed c using (assistant_id);
end;
$function$;
