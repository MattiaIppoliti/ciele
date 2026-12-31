CREATE OR REPLACE FUNCTION public.open_flow_gate(p_kind text, p_gate jsonb, p_continuation jsonb)
 RETURNS jsonb
 LANGUAGE plpgsql
 SET search_path TO ''
AS $function$
declare
  a public.assistants; f public.flows; r public.review_requests; w public.webhook_subscriptions;
  c public.flow_continuations; stopped text; convo public.conversations;
begin
  select * into a from public.assistants where id = p_gate->>'assistant_id' for update;
  select * into f from public.flows where id = p_gate->>'flow_id' for update;
  if a.id is null or f.id is null or f.assistant_id <> a.id or a.organization_id::text <> p_gate->>'organization_id' then
    raise exception 'Flow continuation target is unavailable';
  end if;
  select * into convo from public.conversations where id = p_gate->>'conversation_id' for update;
  if a.gate_admission_closed or convo.id is null or convo.gate_admission_closed then
    raise exception 'Flow gate admission is closed for deletion';
  end if;
  if convo.assistant_id is distinct from a.id then raise exception 'Flow continuation Conversation does not belong to Assistant'; end if;
  if not f.enabled or a.continuation_epoch <> (p_continuation->'snapshot'->>'assistantEpoch')::bigint
    or f.continuation_epoch <> (p_continuation->'snapshot'->>'flowEpoch')::bigint then stopped = 'Execution stopped before pause'; end if;
  if p_continuation->'snapshot'->>'publicationId' is not null and not exists (
    select 1 from public.publications where id = p_continuation->'snapshot'->>'publicationId' and assistant_id = a.id
  ) then stopped = 'Assistant unpublished'; end if;
  if p_kind = 'review' then
    r := jsonb_populate_record(null::public.review_requests, p_gate);
    insert into public.review_requests(id, organization_id, assistant_id, conversation_id, flow_id, action_index,
      title, message, summary, channel, assignees, inputs, expires_at, halt_message, simulated)
    values(r.id, r.organization_id, r.assistant_id, r.conversation_id, r.flow_id, r.action_index,
      r.title, coalesce(r.message, ''), coalesce(r.summary, ''), r.channel, r.assignees, r.inputs, r.expires_at, r.halt_message, coalesce(r.simulated, false))
    returning * into r;
  elsif p_kind = 'webhook' then
    w := jsonb_populate_record(null::public.webhook_subscriptions, p_gate);
    insert into public.webhook_subscriptions(id, organization_id, assistant_id, conversation_id, flow_id, action_index,
      subscribe_method, subscribe_url, expires_at, halt_message, simulated)
    values(w.id, w.organization_id, w.assistant_id, w.conversation_id, w.flow_id, w.action_index,
      w.subscribe_method, w.subscribe_url, w.expires_at, w.halt_message, w.simulated) returning * into w;
  elsif p_kind <> 'wait' then raise exception 'Invalid gate kind'; end if;
  c := jsonb_populate_record(null::public.flow_continuations, p_continuation);
  insert into public.flow_continuations(id, organization_id, assistant_id, conversation_id, flow_id,
    gate_kind, gate_id, origin_request_id, snapshot, stopped_at, stop_reason, resume_at)
  values(c.id, a.organization_id, a.id, p_gate->>'conversation_id', f.id, p_kind, p_gate->>'id',
    c.origin_request_id, c.snapshot, case when stopped is not null then now() end, stopped,
    case when p_kind = 'wait' then c.resume_at end);
  if p_kind = 'wait' then return jsonb_build_object('id', p_gate->>'id'); end if;
  if p_kind = 'review' then return to_jsonb(r); end if;
  return to_jsonb(w);
end $function$;
