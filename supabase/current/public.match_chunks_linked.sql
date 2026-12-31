CREATE OR REPLACE FUNCTION public.match_chunks_linked(p_assistant_id text, p_collection_id text, p_query_embedding vector, p_match_count integer DEFAULT 6, p_embedding_space text DEFAULT NULL::text)
 RETURNS TABLE(concept_id text, content text, similarity double precision)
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
    cc.concept_id,
    cc.content,
    1 - (cc.embedding <=> p_query_embedding) as similarity
  from public.concept_chunks cc
  join public.concepts c on c.id = cc.concept_id
  where cc.embedding is not null
    and (
      p_embedding_space is null
      or cc.embedding_space is null
      or cc.embedding_space = p_embedding_space
    )
    and c.excluded = false
    and c.is_active = true
    and (p_collection_id is null or cc.collection_id = p_collection_id)
    and exists (
      select 1 from public.assistant_sources ln
      where ln.assistant_id = p_assistant_id
        and ln.source_id = cc.source_id
    )
  order by cc.embedding <=> p_query_embedding
  limit p_match_count;
end
$function$;
