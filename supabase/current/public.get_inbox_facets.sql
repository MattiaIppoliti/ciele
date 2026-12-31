CREATE OR REPLACE FUNCTION public.get_inbox_facets(p_organization_id uuid)
 RETURNS jsonb
 LANGUAGE sql
 SET search_path TO 'public'
AS $function$
  select jsonb_build_object(
    'locations', coalesce((select jsonb_agg(value order by value) from (select value from public.admin_read_facets where organization_id = p_organization_id and facet = 'location' and refs > 0 order by value limit 200) values_page), '[]'::jsonb),
    'cities', coalesce((select jsonb_agg(value order by value) from (select value from public.admin_read_facets where organization_id = p_organization_id and facet = 'city' and refs > 0 order by value limit 200) values_page), '[]'::jsonb),
    'roles', coalesce((select jsonb_agg(value order by value) from (select value from public.admin_read_facets where organization_id = p_organization_id and facet = 'role' and refs > 0 order by value limit 200) values_page), '[]'::jsonb),
    'languages', coalesce((select jsonb_agg(value order by value) from (select value from public.admin_read_facets where organization_id = p_organization_id and facet = 'language' and refs > 0 order by value limit 200) values_page), '[]'::jsonb),
    'workflows', coalesce((select jsonb_agg(value order by value) from (select value from public.admin_read_facets where organization_id = p_organization_id and facet = 'workflow' and refs > 0 order by value limit 200) values_page), '[]'::jsonb)
  );
$function$;
