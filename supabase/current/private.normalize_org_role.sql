CREATE OR REPLACE FUNCTION private.normalize_org_role()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
declare
  unknown text;
  closed text[];
begin
  if tg_op = 'UPDATE' then
    new.key := old.key;
    new.organization_id := old.organization_id;
  end if;
  if new.key = 'owner' then
    -- Locked: every Capability, always, and the name it was seeded with.
    new.capabilities := private.builtin_role_defaults('owner');
    new.tier := 'owner';
    new.organization_level := true;
    new.assistant_level := false;
    new.customized := false;
    if tg_op = 'UPDATE' then
      new.name := old.name;
      new.description := old.description;
    end if;
    new.updated_at := now();
    return new;
  end if;

  select x into unknown from unnest(new.capabilities) x
  where not exists (select 1 from private.capability_catalog c where c.id = x) limit 1;
  if unknown is not null then
    raise exception 'Unknown capability %', unknown using errcode = '22023';
  end if;
  if exists (select 1 from private.capability_catalog c where c.id = any(new.capabilities) and c.tier = 'changeRoles') then
    raise exception 'That capability belongs to the Owner role alone' using errcode = '22023';
  end if;

  -- Closed over what each one requires, the way the editor and the
  -- operations close it, so a direct write saves a Role that works.
  loop
    select coalesce(array_agg(distinct x), '{}') into closed
    from (
      select unnest(new.capabilities) as x
      union
      select unnest(c.requires) from private.capability_catalog c where c.id = any(new.capabilities)
    ) s;
    exit when closed <@ new.capabilities;
    new.capabilities := closed;
  end loop;

  -- Catalogue order, no duplicates.
  new.capabilities := coalesce((
    select array_agg(c.id order by c.position) from private.capability_catalog c where c.id = any(new.capabilities)
  ), '{}');
  new.tier := private.capability_tier(new.capabilities);
  if new.key is not null then
    new.customized := new.capabilities is distinct from private.builtin_role_defaults(new.key);
  end if;

  -- A built-in is only ever inserted by seeding, for an Organization whose
  -- founder is not a member yet. Moving a default flag changes nothing a
  -- holder may do, so it is not an edit of the Role either.
  if not (tg_op = 'INSERT' and new.key is not null)
     and not (tg_op = 'UPDATE'
       and (new.name, new.description, new.capabilities, new.organization_level, new.assistant_level)
         is not distinct from (old.name, old.description, old.capabilities, old.organization_level, old.assistant_level))
     and not private.grants_unbounded(new.organization_id) then
    if not (new.capabilities <@ private.member_capabilities(new.organization_id)) then
      raise exception 'You cannot give a Role Capabilities you do not hold' using errcode = '42501';
    end if;
    if tg_op = 'UPDATE' and exists (
      select 1 from public.organization_members m
      where m.organization_id = new.organization_id and m.user_id = (select auth.uid()) and m.role_id = new.id
    ) then
      raise exception 'You cannot edit the Role you hold' using errcode = '42501';
    end if;
  end if;

  new.updated_at := now();
  new.updated_by := coalesce((select auth.uid()), new.updated_by);
  return new;
end $function$;
