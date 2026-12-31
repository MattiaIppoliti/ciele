CREATE OR REPLACE FUNCTION public.append_turn_message(p_id text, p_conversation_id text, p_request_id text, p_role text, p_content jsonb, p_flow_id text, p_flow_name text, p_trace jsonb, p_deferred_effects jsonb)
 RETURNS SETOF messages
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  if auth.role() <> 'service_role' and (
    p_role <> 'user'
    or jsonb_array_length(coalesce(p_deferred_effects, '[]'::jsonb)) > 0
  ) then
    raise insufficient_privilege using message = 'Only the runtime may append assistant effects';
  end if;
  return query
    insert into public.messages (
      id, conversation_id, request_id, role, content,
      flow_id, flow_name, trace, deferred_effects
    ) values (
      p_id, p_conversation_id, p_request_id, p_role, p_content,
      p_flow_id, p_flow_name, p_trace, coalesce(p_deferred_effects, '[]'::jsonb)
    )
    on conflict (conversation_id, request_id, role)
      where request_id is not null
    do nothing
    returning *;
  if found then return; end if;
  return query
    select m.* from public.messages m
    where m.conversation_id = p_conversation_id
      and m.request_id = p_request_id
      and m.role = p_role;
end;
$function$;
