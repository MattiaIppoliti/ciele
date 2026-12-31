CREATE OR REPLACE FUNCTION public.claim_unverified_answers(p_limit integer, p_stale_before timestamp with time zone)
 RETURNS TABLE(message_id text, conversation_id text, assistant_id text, organization_id uuid, flow_id text, flow_name text, content jsonb, question text, created_at timestamp with time zone)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
#variable_conflict use_column
begin
  return query
  with candidates as (
    select
      m.id as message_id,
      m.conversation_id,
      c.assistant_id,
      a.organization_id,
      m.flow_id,
      m.flow_name,
      m.content,
      (
        select p.value ->> 'text'
        from public.messages mm,
          lateral jsonb_array_elements(mm.content) p
        where mm.conversation_id = m.conversation_id
          and mm.role = 'user'
          and mm.created_at < m.created_at
          and p.value ->> 'type' = 'text'
        order by mm.created_at desc
        limit 1
      ) as question,
      m.created_at
    from public.messages m
    join public.conversations c on c.id = m.conversation_id
    join public.assistants a on a.id = c.assistant_id
    left join public.answer_verdicts v on v.message_id = m.id
    left join public.answer_verifier_claims cl on cl.message_id = m.id
    where m.role = 'assistant'
      and v.message_id is null
      and (cl.message_id is null or cl.claimed_at < p_stale_before)
      and exists (
        select 1 from jsonb_array_elements(m.content) p
        where p ->> 'type' = 'text'
          and p ->> 'action' = 'search_knowledge'
      )
    order by
      (m.feedback = -1) desc,
      coalesce((c.metadata ->> 'escalated')::boolean, false) desc,
      m.created_at desc
    limit p_limit
  ),
  claimed as (
    insert into public.answer_verifier_claims (message_id, claimed_at)
    select message_id, now() from candidates
    on conflict (message_id) do update
      set claimed_at = now()
      where public.answer_verifier_claims.claimed_at < p_stale_before
    returning message_id
  )
  select
    cand.message_id,
    cand.conversation_id,
    cand.assistant_id,
    cand.organization_id,
    cand.flow_id,
    cand.flow_name,
    cand.content,
    cand.question,
    cand.created_at
  from candidates cand
  join claimed using (message_id);
end;
$function$;
