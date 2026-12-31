CREATE OR REPLACE FUNCTION public.record_audit_entry(p_entry jsonb)
 RETURNS void
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare org uuid := (p_entry->>'organizationId')::uuid; actor uuid := nullif(p_entry->>'memberId','')::uuid; snapshot public.profiles;
  described jsonb := coalesce(p_entry->'changes','{}'::jsonb);
begin
  if coalesce(auth.jwt()->>'role',auth.role()) <> 'service_role' then
    actor := auth.uid();
    if not private.is_org_member(org) then raise exception 'Forbidden' using errcode='42501'; end if;
  elsif actor is not null and not exists(select 1 from public.organization_members where organization_id=org and user_id=actor) then
    raise exception 'Actor is not an Organization Member' using errcode='42501';
  end if;
  if jsonb_typeof(described) <> 'object' or octet_length(described::text) > 16384 then described := '{}'::jsonb; end if;
  select * into snapshot from public.profiles where id=actor;
  insert into public.audit_log(organization_id,operation,effect,entities,member_id,member_name,member_email,api_key_id,teammate_id,agent_author,surface,outcome,target_label,target_detail,changes)
  values(org,p_entry->>'operation',p_entry->>'effect',coalesce(p_entry->'entities','[]'),actor,
    coalesce(nullif(trim(concat_ws(' ',snapshot.first_name,snapshot.last_name)),''),snapshot.username),snapshot.email,
    p_entry->>'apiKeyId',p_entry->>'teammateId',p_entry->>'agentAuthor',p_entry->>'surface',p_entry->>'outcome',
    left(nullif(p_entry->>'targetLabel',''),300),left(nullif(p_entry->>'targetDetail',''),300),described);
end $function$;
