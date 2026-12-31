CREATE OR REPLACE FUNCTION public.claim_processing_crawl_sources(p_worker_id text, p_now timestamp with time zone, p_stale_before timestamp with time zone, p_limit integer)
 RETURNS TABLE(source_id text, collection_id text, assistant_id text)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  return query
  with candidates as (
    select s.id
    from public.sources s
    where s.status = 'processing'
      and s.kind in ('website', 'url')
      and (s.config ->> 'crawlRunId') is not null
      and (s.crawl_finalize_locked_at is null or s.crawl_finalize_locked_at <= p_stale_before)
    order by s.crawl_finalize_attempted_at asc nulls first, s.created_at asc, s.id asc
    for update skip locked
    limit greatest(p_limit, 0)
  )
  update public.sources s
  set crawl_finalize_locked_at = p_now,
      crawl_finalize_locked_by = p_worker_id,
      crawl_finalize_attempted_at = p_now
  from candidates c
  where s.id = c.id
  returning
    s.id,
    s.collection_id,
    coalesce(
      (select l.assistant_id from public.assistant_sources l
       where l.source_id = s.id
       order by l.created_at asc, l.assistant_id asc
       limit 1),
      ''
    );
end;
$function$;
