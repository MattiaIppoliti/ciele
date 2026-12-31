CREATE OR REPLACE FUNCTION public.set_document_review(p_organization_id uuid, p_document_id text, p_member_id uuid, p_reviewed boolean)
 RETURNS jsonb
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare document public.concepts; events jsonb; actor text := 'human:' || p_member_id::text;
begin
  if coalesce((select auth.jwt())->>'role',current_setting('request.jwt.claim.role',true),'') <> 'service_role' and p_member_id is distinct from auth.uid() then raise exception 'Forbidden' using errcode='42501'; end if;
  if not exists(select 1 from public.organization_members where organization_id=p_organization_id and user_id=p_member_id and role in ('owner','admin','editor')) then raise exception 'Forbidden' using errcode='42501'; end if;
  -- Serialize with source cutover so a review made during a crawl follows its text.
  perform 1 from public.sources s join public.concepts c on c.source_id=s.id where c.id=p_document_id for key share of s;
  select c.* into document from public.concepts c join public.knowledge_collections k on k.id=c.collection_id
    where c.id=p_document_id and k.organization_id=p_organization_id and c.is_active for update of c;
  if not found then raise exception 'Document not found' using errcode='P0002'; end if;
  if coalesce((select auth.jwt())->>'role',current_setting('request.jwt.claim.role',true),'') <> 'service_role' and not private.can_write_source(document.source_id) then raise exception 'Forbidden' using errcode='42501'; end if;
  select coalesce(jsonb_agg(event),'[]'::jsonb) into events from jsonb_array_elements(
    case jsonb_typeof(document.frontmatter->'verified') when 'array' then document.frontmatter->'verified' when 'object' then jsonb_build_array(document.frontmatter->'verified') else '[]'::jsonb end
  ) event where event->>'by' is distinct from actor;
  if p_reviewed then events=events || jsonb_build_array(jsonb_build_object('by',actor,'at',clock_timestamp())); end if;
  update public.concepts set frontmatter=(frontmatter-'verified') || case when jsonb_array_length(events)>0 then jsonb_build_object('verified',events) else '{}'::jsonb end
    where id=p_document_id returning * into document;
  return to_jsonb(document);
end $function$;
