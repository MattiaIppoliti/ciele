CREATE OR REPLACE FUNCTION public.consume_application_oauth_nonce(p_nonce text, p_organization_id uuid, p_member_id uuid, p_consumed_at timestamp with time zone)
 RETURNS boolean
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if auth.uid() is distinct from p_member_id
    or not (p_organization_id in (select private.orgs_with('applications:edit')))
  then
    return false;
  end if;
  update public.application_oauth_nonces
  set consumed_at = p_consumed_at
  where nonce = p_nonce
    and organization_id = p_organization_id
    and member_id = p_member_id
    and consumed_at is null
    and expires_at > p_consumed_at;
  return found;
end
$function$;
