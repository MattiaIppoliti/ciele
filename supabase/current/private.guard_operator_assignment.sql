CREATE OR REPLACE FUNCTION private.guard_operator_assignment()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public', 'pg_temp'
AS $function$
declare org uuid; capacity_limit integer; held_count integer; at timestamptz;
begin
 if new.operator_state<>'waiting' or new.assigned_member_id is null then return new; end if;
 if old.assigned_member_id is not distinct from new.assigned_member_id and old.assigned_at is not distinct from new.assigned_at and old.operator_state='waiting' then return new; end if;
 select organization_id into org from public.assistants where id=new.assistant_id;
 perform pg_advisory_xact_lock(hashtextextended(org::text||':'||new.assigned_member_id::text,0));
 at:=clock_timestamp();
 select o.capacity into capacity_limit from public.help_desk_operators o
 join public.organization_members m on m.organization_id=o.organization_id and m.user_id=o.member_id
 join public.operator_presence p on p.organization_id=o.organization_id and p.member_id=o.member_id
 where o.organization_id=org and o.help_desk_id=new.waiting_help_desk_id and o.member_id=new.assigned_member_id
 and m.role in ('owner','admin','editor','support_agent') and p.status='available' and p.updated_at>at-interval '2 minutes';
 if capacity_limit is null or new.waiting_since is null or new.waiting_since+coalesce(new.wait_timeout_minutes,5)*interval '1 minute'<=at then return null; end if;
 select count(*) into held_count from public.conversations c join public.assistants a on a.id=c.assistant_id
 where a.organization_id=org and c.metadata->>'origin' is distinct from 'email' and ((c.operator_state='held' and c.operator_member_id=new.assigned_member_id)
 or (c.operator_state='waiting' and c.assigned_member_id=new.assigned_member_id and c.waiting_since+coalesce(c.wait_timeout_minutes,5)*interval '1 minute'>at));
 if held_count>=capacity_limit then return null; end if;
 return new;
end;
$function$;
