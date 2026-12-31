CREATE OR REPLACE FUNCTION public.match_memories(p_organization_id uuid, p_subject_id text, p_query_embedding vector, p_match_count integer DEFAULT 5)
 RETURNS TABLE(id text, text text, similarity double precision)
 LANGUAGE plpgsql
 STABLE
 SET search_path TO 'public'
AS $function$
begin
  if exists (
    select 1 from pg_extension
    where extname = 'vector'
      and (string_to_array(extversion, '.'))[1:2]::int[] >= array[0, 8]
  ) then
    perform set_config('hnsw.iterative_scan', 'relaxed_order', true);
  end if;
  return query
  select
    m.id,
    m.text,
    1 - (m.embedding <=> p_query_embedding) as similarity
  from public.memories m
  where m.organization_id = p_organization_id
    and m.subject_id = p_subject_id
    and m.embedding is not null
  order by m.embedding <=> p_query_embedding
  limit p_match_count;
end
$function$;
