CREATE OR REPLACE FUNCTION private.queue_flow_continuation(c flow_continuations)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare settled boolean; kind text; payload jsonb;
begin
  if c.origin_status is null then return; end if;
  if c.gate_kind = 'wait' then
    -- A choice has no clock: the Visitor's next message settles it.
    if c.resume_at is null or c.settled_at is not null then return; end if;
    insert into public.background_jobs(id, organization_id, kind, payload, max_attempts, next_run_at)
    values('resume_flow_wait:' || c.gate_id, c.organization_id, 'resume_flow_wait',
      jsonb_build_object('waitId', c.gate_id, 'organizationId', c.organization_id), 3,
      case when c.stopped_at is null then c.resume_at else now() end)
    -- A stop closes the wait now, not on the day it was due.
    on conflict(id) do update set next_run_at = excluded.next_run_at
      where background_jobs.status = 'queued' and excluded.next_run_at < background_jobs.next_run_at;
    return;
  end if;
  if c.gate_kind = 'review' then
    select status <> 'pending' and resumed_at is null into settled from public.review_requests where id = c.gate_id;
    kind := 'resume_reviewed_conversation';
    payload := jsonb_build_object('reviewId', c.gate_id, 'organizationId', c.organization_id);
  else
    select status <> 'pending' and resumed_at is null into settled from public.webhook_subscriptions where id = c.gate_id;
    kind := 'resume_webhook_conversation';
    payload := jsonb_build_object('subscriptionId', c.gate_id, 'organizationId', c.organization_id);
  end if;
  if settled or c.stopped_at is not null then
    insert into public.background_jobs(id, organization_id, kind, payload, max_attempts)
    values(kind || ':' || c.gate_id, c.organization_id, kind, payload, 3) on conflict(id) do nothing;
  end if;
end $function$;
