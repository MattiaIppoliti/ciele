CREATE OR REPLACE FUNCTION public.recover_flow_continuations(p_limit integer DEFAULT 500)
 RETURNS void
 LANGUAGE sql
 SET search_path TO ''
AS $function$
  insert into public.background_jobs(id, organization_id, kind, payload, max_attempts)
  select kind || ':' || gate_id, organization_id, kind, payload, 3 from (
    select r.id as gate_id, r.organization_id, r.created_at, 'resume_reviewed_conversation'::text as kind,
      jsonb_build_object('reviewId', r.id, 'organizationId', r.organization_id) as payload
    from public.review_requests r left join public.flow_continuations c on c.gate_kind = 'review' and c.gate_id = r.id
    where r.resumed_at is null and (r.status <> 'pending' or c.stopped_at is not null)
      and (c.id is null or c.origin_status is not null)
    union all
    select w.id, w.organization_id, w.created_at, 'resume_webhook_conversation'::text,
      jsonb_build_object('subscriptionId', w.id, 'organizationId', w.organization_id)
    from public.webhook_subscriptions w left join public.flow_continuations c on c.gate_kind = 'webhook' and c.gate_id = w.id
    where w.resumed_at is null and (w.status <> 'pending' or c.stopped_at is not null)
      and (c.id is null or c.origin_status is not null)
    union all
    select c.gate_id, c.organization_id, c.created_at, 'resume_flow_wait'::text,
      jsonb_build_object('waitId', c.gate_id, 'organizationId', c.organization_id)
    from public.flow_continuations c
    where c.gate_kind = 'wait' and c.resume_at is not null and c.settled_at is null
      and c.origin_status is not null and (c.resume_at <= now() or c.stopped_at is not null)
  ) candidates where not exists (
    select 1 from public.background_jobs j where j.id = candidates.kind || ':' || candidates.gate_id
  ) order by created_at, gate_id limit greatest(1, least(p_limit, 500)) on conflict(id) do nothing
$function$;
