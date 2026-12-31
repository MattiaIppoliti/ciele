CREATE OR REPLACE FUNCTION public.claim_due_recrawl_sources(p_now timestamp with time zone, p_limit integer)
 RETURNS TABLE(source_id text, collection_id text, assistant_id text)
 LANGUAGE plpgsql
 SET search_path TO 'public'
AS $function$
begin
  return query
  with candidates as (
    select s.id
    from public.sources s
    where s.status = 'ready'
      and s.kind in ('website', 'url')
      and s.last_crawled_at is not null
      and (
        (s.recrawl_schedule = 'daily' and s.last_crawled_at <= p_now - interval '1 day')
        or (s.recrawl_schedule = 'weekly' and s.last_crawled_at <= p_now - interval '7 days')
        or (s.recrawl_schedule = 'monthly' and s.last_crawled_at <= p_now - interval '1 month')
      )
    order by s.last_crawled_at asc, s.created_at asc, s.id asc
    for update skip locked
    limit greatest(p_limit, 0)
  )
  update public.sources s
  set status = 'processing',
      error = '',
      config = coalesce(s.config, '{}'::jsonb)
        - 'crawlRunId' - 'crawlDatasetId' - 'resolvedCrawlerProvider',
      crawl_finalize_locked_at = null,
      crawl_finalize_locked_by = null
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
