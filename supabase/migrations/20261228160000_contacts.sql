-- Contacts: the people behind Visitor Conversations.
--
-- A Contact is made by the database when a person is identified: an SSO
-- sign-in, or an email typed in a Help Desk form. An anonymous Visitor never
-- gets one. A separate table links Conversations to Contacts, so every count
-- and date a Member reads comes from the Conversations they may open.
--
-- Nothing here reaches the Visitor or a model, and a typed email grants
-- nothing: it is marked unverified and is never an identity for tools or
-- memories.

-- 1. Tables -------------------------------------------------------------------------

create table public.contacts (
  id text primary key default gen_random_uuid()::text,
  organization_id uuid not null references public.organizations (id) on delete cascade,
  name text check (char_length(name) <= 200),
  -- Lowercase, see private.contact_email.
  email text check (char_length(email) <= 320),
  -- [{label, value}], at most 20: the operation and merge_contacts hold that.
  fields jsonb not null default '[]'
    check (jsonb_typeof(fields) = 'array' and pg_column_size(fields) <= 65536),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  unique (id, organization_id)
);
create index contacts_org_email_idx on public.contacts (organization_id, lower(email));

create table public.contact_identities (
  organization_id uuid not null,
  kind text not null check (kind in ('sso', 'email')),
  value text not null,
  contact_id text not null,
  verified boolean not null,
  primary key (organization_id, kind, value),
  foreign key (contact_id, organization_id)
    references public.contacts (id, organization_id) on delete cascade
);
create index contact_identities_contact_idx on public.contact_identities (contact_id, organization_id);

create table public.contact_conversations (
  conversation_id text primary key references public.conversations (id) on delete cascade,
  organization_id uuid not null,
  contact_id text not null,
  assistant_id text not null references public.assistants (id) on delete cascade,
  matched_by text not null check (matched_by in ('sso', 'typed_email')),
  first_seen_at timestamptz not null,
  -- The last message the person wrote.
  last_seen_at timestamptz not null,
  foreign key (contact_id, organization_id)
    references public.contacts (id, organization_id) on delete cascade
);
create index contact_conversations_contact_idx
  on public.contact_conversations (organization_id, contact_id, last_seen_at desc);
create index contact_conversations_fk_idx on public.contact_conversations (contact_id, organization_id);
create index contact_conversations_assistant_idx on public.contact_conversations (assistant_id);

create table public.contact_notes (
  id text primary key default gen_random_uuid()::text,
  organization_id uuid not null,
  contact_id text not null,
  author_member_id uuid references auth.users (id) on delete set null,
  body text not null check (char_length(body) between 1 and 10000),
  created_at timestamptz not null default now(),
  edited_at timestamptz,
  foreign key (contact_id, organization_id)
    references public.contacts (id, organization_id) on delete cascade
);
create index contact_notes_contact_idx on public.contact_notes (contact_id, organization_id, created_at);
create index contact_notes_author_idx on public.contact_notes (author_member_id);

-- 2. The Capability -------------------------------------------------------------------

insert into private.capability_catalog (id, tier, position, requires)
values ('contacts:erase', 'manageMembers', 68, '{inbox:view}');
-- The normalize trigger lets this through: a migration has no auth.uid().
update public.org_roles set capabilities = private.builtin_role_defaults(key)
where key in ('owner', 'admin') and not customized;

-- 3. Who may read and write ------------------------------------------------------------

-- The Assistants on which the caller holds a Capability. A policy asks it as
-- `assistant_id in (select ...)`, which runs once per statement.
create function private.assistants_with(p_capability text)
returns setof text language sql stable security definer set search_path = public as $$
  select a.id
  from public.assistants a
  where (
      private.is_platform_superuser()
      or a.organization_id in (
        select m.organization_id from public.organization_members m
        where m.user_id = (select auth.uid())
      )
    )
    and private.has_assistant_capability(a.id, p_capability)
$$;

-- The Organizations where the caller holds a Capability on every Assistant,
-- the ones created tomorrow included: a Member limited to selected Assistants
-- is never here, however many they were given.
create function private.orgs_with_every_assistant(p_capability text)
returns setof uuid language sql stable security definer set search_path = public as $$
  select o.org
  from (select private.orgs_with(p_capability) as org) o
  where (
      private.is_platform_superuser()
      or exists (
        select 1 from public.organization_members m
        where m.organization_id = o.org and m.user_id = (select auth.uid())
          and (m.role = 'owner' or m.assistant_scope = 'all')
      )
    )
    and not exists (
      select 1 from public.assistants a
      where a.organization_id = o.org and not private.has_assistant_capability(a.id, p_capability)
    )
$$;

revoke all on function private.assistants_with(text) from public, anon;
revoke all on function private.orgs_with_every_assistant(text) from public, anon;
grant execute on function private.assistants_with(text) to authenticated, service_role;
grant execute on function private.orgs_with_every_assistant(text) to authenticated, service_role;

alter table public.contacts enable row level security;
alter table public.contact_identities enable row level security;
alter table public.contact_conversations enable row level security;
alter table public.contact_notes enable row level security;

-- Column grants, because a policy cannot say which column a write may touch.
-- Email, identities and links are the database's alone.
revoke all on public.contacts, public.contact_identities, public.contact_conversations, public.contact_notes
  from public, anon, authenticated;
grant select on public.contacts, public.contact_identities, public.contact_conversations, public.contact_notes
  to authenticated;
grant update (name, fields, updated_at) on public.contacts to authenticated;
grant insert (id, organization_id, contact_id, author_member_id, body, edited_at) on public.contact_notes to authenticated;
grant update (body, edited_at) on public.contact_notes to authenticated;
grant delete on public.contact_notes to authenticated;
grant all on public.contacts, public.contact_identities, public.contact_conversations, public.contact_notes
  to service_role;

create policy "members read contact links" on public.contact_conversations
  for select using (assistant_id in (select private.assistants_with('inbox:view')));

-- The subquery on contact_conversations is under that table's own policy, so
-- a limited Member finds a Contact only through a Conversation they may open.
create policy "members read contacts" on public.contacts
  for select using (
    organization_id in (select private.orgs_with_every_assistant('inbox:view'))
    or id in (select l.contact_id from public.contact_conversations l)
  );
create policy "members edit contacts" on public.contacts
  for update using (
    organization_id in (select private.orgs_with('inbox:triage'))
    and (
      organization_id in (select private.orgs_with_every_assistant('inbox:view'))
      or id in (select l.contact_id from public.contact_conversations l)
    )
  );

create policy "members read contact identities" on public.contact_identities
  for select using (contact_id in (select c.id from public.contacts c));

create policy "members read contact notes" on public.contact_notes
  for select using (contact_id in (select c.id from public.contacts c));
create policy "members write their contact notes" on public.contact_notes
  for insert with check (
    author_member_id = (select auth.uid())
    and organization_id in (select private.orgs_with('inbox:triage'))
    and contact_id in (select c.id from public.contacts c)
  );
create policy "authors change their contact notes" on public.contact_notes
  for update using (
    author_member_id = (select auth.uid())
    and organization_id in (select private.orgs_with('inbox:triage'))
    and contact_id in (select c.id from public.contacts c)
  );
create policy "authors delete their contact notes" on public.contact_notes
  for delete using (
    author_member_id = (select auth.uid())
    and organization_id in (select private.orgs_with('inbox:triage'))
    and contact_id in (select c.id from public.contacts c)
  );

-- 4. Making and linking ------------------------------------------------------------------

/* The one spelling an email is stored and matched under; null when it is not one. */
create function private.contact_email(p_email text)
returns text language sql immutable set search_path = '' as $$
  select case
    when char_length(btrim(p_email)) <= 320 and btrim(p_email) ~ '^[^@\s]+@[^@\s]+\.[^@\s]+$'
      then lower(btrim(p_email))
  end
$$;

-- The rule itself, without the locks. Finds the Contact by `sub`, else by
-- email, else makes one, then links the Conversation. Fills a name or an email
-- only where there is none.
create function private.attach_contact(
  p_conversation text, p_subject text, p_email text, p_verified boolean, p_name text
)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_org uuid;
  v_assistant text;
  v_started timestamptz;
  v_contact text;
  v_email text := private.contact_email(p_email);
  v_name text := nullif(left(btrim(p_name), 200), '');
begin
  select a.organization_id, a.id, c.created_at into v_org, v_assistant, v_started
  from public.conversations c join public.assistants a on a.id = c.assistant_id
  where c.id = p_conversation;
  if v_org is null or (p_subject is null and v_email is null) then return null; end if;

  -- A merge or an erase can take the Contact away between the two reads: look
  -- again, and make a new one when it is gone.
  for attempt in 1..3 loop
    v_contact := null;
    if p_subject is not null then
      select contact_id into v_contact from public.contact_identities
      where organization_id = v_org and kind = 'sso' and value = p_subject;
    end if;
    if v_contact is null and v_email is not null then
      select contact_id into v_contact from public.contact_identities
      where organization_id = v_org and kind = 'email' and value = v_email;
    end if;
    exit when v_contact is null;
    perform 1 from public.contacts where id = v_contact for update;
    exit when found;
    v_contact := null;
  end loop;

  if v_contact is null then
    insert into public.contacts (organization_id) values (v_org) returning id into v_contact;
  end if;

  if p_subject is not null then
    insert into public.contact_identities (organization_id, kind, value, contact_id, verified)
    values (v_org, 'sso', p_subject, v_contact, true)
    on conflict do nothing;
  end if;
  if v_email is not null then
    insert into public.contact_identities as i (organization_id, kind, value, contact_id, verified)
    values (v_org, 'email', v_email, v_contact, p_verified)
    on conflict (organization_id, kind, value) do update set verified = true
      where excluded.verified and i.contact_id = excluded.contact_id;
  end if;

  update public.contacts c set
    -- A typed name never names somebody who signs in.
    name = coalesce(c.name, case
      when p_verified or not exists (
        select 1 from public.contact_identities i where i.contact_id = c.id and i.kind = 'sso'
      ) then v_name end),
    email = coalesce(c.email, v_email),
    updated_at = now()
  where c.id = v_contact;

  insert into public.contact_conversations
    (conversation_id, organization_id, contact_id, assistant_id, matched_by, first_seen_at, last_seen_at)
  values (
    p_conversation, v_org, v_contact, v_assistant,
    case when p_subject is null then 'typed_email' else 'sso' end,
    v_started,
    coalesce((
      select max(m.created_at) from public.messages m
      where m.conversation_id = p_conversation and m.role = 'user'
    ), v_started)
  )
  on conflict (conversation_id) do nothing;
  return v_contact;
end $$;

-- Two Conversations of one person starting together wait for each other here,
-- always `sub` first, then email.
create function private.link_contact(
  p_conversation text, p_subject text, p_email text, p_verified boolean, p_name text
)
returns text language plpgsql security definer set search_path = public as $$
declare
  v_org uuid;
  v_email text := private.contact_email(p_email);
begin
  select a.organization_id into v_org
  from public.conversations c join public.assistants a on a.id = c.assistant_id
  where c.id = p_conversation;
  if v_org is null then return null; end if;
  if p_subject is not null then
    perform pg_advisory_xact_lock(hashtextextended('contact:' || v_org || ':sso:' || p_subject, 0));
  end if;
  if v_email is not null then
    perform pg_advisory_xact_lock(hashtextextended('contact:' || v_org || ':email:' || v_email, 0));
  end if;
  return private.attach_contact(p_conversation, p_subject, p_email, p_verified, p_name);
end $$;

/* The name a sign-in carries: the identity claim when it is not the email. */
create function private.contact_sso_name(p_metadata jsonb)
returns text language sql immutable set search_path = '' as $$
  select coalesce(
    nullif(p_metadata ->> 'userName', ''),
    case when p_metadata ->> 'ssoClaimName' <> 'email' then p_metadata ->> 'ssoClaimValue' end
  )
$$;

-- On the chat write path, so an error is a warning: a Contact never stops a chat.
create function private.link_sso_conversation()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  begin
    perform private.link_contact(
      new.id, new.subject_id, new.metadata ->> 'userEmail', true, private.contact_sso_name(new.metadata)
    );
  exception when others then
    raise warning 'Contact not linked for conversation %: %', new.id, sqlerrm;
  end;
  return null;
end $$;
create trigger conversations_link_contact
  after insert on public.conversations
  for each row when (new.subject_type = 'sso' and new.assistant_id is not null)
  execute function private.link_sso_conversation();
create trigger conversations_link_contact_identity
  after update of metadata on public.conversations
  for each row when (
    new.subject_type = 'sso' and new.assistant_id is not null
    and (
      new.metadata ->> 'userEmail' is distinct from old.metadata ->> 'userEmail'
      or new.metadata ->> 'ssoClaimValue' is distinct from old.metadata ->> 'ssoClaimValue'
    )
  )
  execute function private.link_sso_conversation();

-- One update by primary key, and nothing else, for every message a person sends.
create function private.touch_contact_link()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.contact_conversations
  set last_seen_at = greatest(last_seen_at, new.created_at)
  where conversation_id = new.conversation_id;
  return null;
end $$;
create trigger messages_touch_contact_link
  after insert on public.messages
  for each row when (new.role = 'user')
  execute function private.touch_contact_link();

-- An email a Visitor typed in a Help Desk form. That Conversation alone is
-- linked, once: a second form in the same Conversation changes nothing. For
-- anybody but an anonymous Visitor it does nothing, because the sign-in says
-- who they are.
create function public.identify_conversation_contact(p_conversation text, p_email text, p_name text default null)
returns void language plpgsql security definer set search_path = public as $$
begin
  if private.contact_email(p_email) is null
     or not exists (
       select 1 from public.conversations
       where id = p_conversation and subject_type = 'visitor' and assistant_id is not null
     )
     or exists (select 1 from public.contact_conversations where conversation_id = p_conversation)
  then
    return;
  end if;
  perform private.link_contact(p_conversation, null, p_email, false, p_name);
end $$;

revoke all on function private.contact_email(text) from public, anon, authenticated;
revoke all on function private.contact_sso_name(jsonb) from public, anon, authenticated;
revoke all on function private.attach_contact(text, text, text, boolean, text) from public, anon, authenticated;
revoke all on function private.link_contact(text, text, text, boolean, text) from public, anon, authenticated;
revoke all on function private.link_sso_conversation() from public, anon, authenticated;
revoke all on function private.touch_contact_link() from public, anon, authenticated;
revoke all on function public.identify_conversation_contact(text, text, text) from public, anon, authenticated;
grant execute on function public.identify_conversation_contact(text, text, text) to service_role;

-- 5. Reading --------------------------------------------------------------------------------

-- Security invoker: every number is over the links the reader may see.
create function public.get_contacts_page(
  p_organization_id uuid,
  p_limit integer default 50,
  p_cursor_last_seen timestamptz default null,
  p_cursor_id text default null,
  p_search text default null
)
returns table (
  id text, name text, email text, signed_in boolean, conversation_count integer,
  first_seen_at timestamptz, last_seen_at timestamptz, sort_at timestamptz
)
language sql stable security invoker set search_path = public as $$
  with seen as (
    select l.contact_id, count(*)::integer as conversations,
      min(l.first_seen_at) as first_seen, max(l.last_seen_at) as last_seen
    from public.contact_conversations l
    where l.organization_id = p_organization_id
    group by l.contact_id
  ), listed as (
    -- A Contact with no Conversation left sorts by the day it was made.
    select c.id, c.name, c.email, coalesce(s.conversations, 0) as conversations,
      s.first_seen, s.last_seen, coalesce(s.last_seen, c.created_at) as sort_at
    from public.contacts c
    left join seen s on s.contact_id = c.id
    where c.organization_id = p_organization_id
      and (
        p_search is null
        or position(lower(p_search) in lower(coalesce(c.name, ''))) > 0
        or position(lower(p_search) in lower(coalesce(c.email, ''))) > 0
      )
  )
  select r.id, r.name, r.email,
    exists (select 1 from public.contact_identities i where i.contact_id = r.id and i.kind = 'sso'),
    r.conversations, r.first_seen, r.last_seen, r.sort_at
  from listed r
  where p_cursor_last_seen is null or (r.sort_at, r.id) < (p_cursor_last_seen, p_cursor_id)
  order by r.sort_at desc, r.id desc
  limit least(greatest(coalesce(p_limit, 50), 1), 100) + 1
$$;

create function public.get_contact_summary(p_contact_id text)
returns jsonb language sql stable security invoker set search_path = public as $$
  with linked as (
    select l.conversation_id, l.first_seen_at, l.last_seen_at, c.metadata
    from public.contact_conversations l
    join public.conversations c on c.id = l.conversation_id
    where l.contact_id = p_contact_id
  )
  select jsonb_build_object(
    'contact', to_jsonb(k),
    'subjects', coalesce((
      select jsonb_agg(i.value order by i.value) from public.contact_identities i
      where i.contact_id = k.id and i.kind = 'sso'
    ), '[]'::jsonb),
    'sees_every_assistant', k.organization_id in (select private.orgs_with_every_assistant('inbox:view')),
    'same_email_contact_id', (
      select o.id from public.contacts o
      where o.organization_id = k.organization_id and lower(o.email) = lower(k.email) and o.id <> k.id
      order by o.created_at limit 1
    ),
    'conversation_count', (select count(*) from linked),
    'first_seen_at', (select min(first_seen_at) from linked),
    'last_seen_at', (select max(last_seen_at) from linked),
    'rating_average', (
      select round(avg((metadata ->> 'csatScore')::numeric), 1) from linked
      where metadata ->> 'csatScore' ~ '^[1-5]$'
    ),
    'rating_count', (select count(*) from linked where metadata ->> 'csatScore' ~ '^[1-5]$'),
    'escalated_count', (select count(*) from linked where metadata @> '{"escalated": true}'::jsonb),
    'thumbs_up', (
      select count(*) from public.messages m join linked on linked.conversation_id = m.conversation_id
      where m.role = 'assistant' and m.feedback = 1
    ),
    'thumbs_down', (
      select count(*) from public.messages m join linked on linked.conversation_id = m.conversation_id
      where m.role = 'assistant' and m.feedback = -1
    ),
    -- The language Insights reads for the latest Conversation that has one.
    'language', (
      select coalesce(nullif(metadata #>> '{preflight,spokenLanguage}', ''), metadata ->> 'language')
      from linked
      where coalesce(nullif(metadata #>> '{preflight,spokenLanguage}', ''), nullif(metadata ->> 'language', '')) is not null
      order by last_seen_at desc limit 1
    ),
    'tickets', coalesce((
      select jsonb_agg(jsonb_build_object(
        'provider', t.provider, 'number', t.ticket ->> 'number', 'url', t.ticket ->> 'url',
        'conversationId', t.conversation_id, 'createdAt', t.created_at
      ) order by t.created_at desc)
      from public.escalation_tickets t join linked on linked.conversation_id = t.conversation_id
      where t.status = 'filed'
    ), '[]'::jsonb)
  )
  from public.contacts k
  where k.id = p_contact_id
$$;

revoke all on function public.get_contacts_page(uuid, integer, timestamptz, text, text) from public, anon;
revoke all on function public.get_contact_summary(text) from public, anon;
grant execute on function public.get_contacts_page(uuid, integer, timestamptz, text, text) to authenticated, service_role;
grant execute on function public.get_contact_summary(text) to authenticated, service_role;

-- 6. Merge and erase --------------------------------------------------------------------------

-- Both act on Conversations the caller may not see, so they ask for every one.
-- No auth.uid() is the service role: anon and public cannot call these.
create function private.assert_may_erase_contacts(p_org uuid)
returns void language plpgsql stable security definer set search_path = public as $$
begin
  if (select auth.uid()) is null then return; end if;
  if p_org is null
     or p_org not in (select private.orgs_with('contacts:erase'))
     or p_org not in (select private.orgs_with_every_assistant('inbox:view'))
  then
    raise exception 'Merging and erasing contacts needs its capability and access to every assistant'
      using errcode = '42501';
  end if;
end $$;

-- What an erase takes: the linked Conversations, and any other one these
-- sign-ins had in the Organization.
create function private.contact_erasure_conversations(p_contact_id text)
returns setof text language sql stable security definer set search_path = public as $$
  select l.conversation_id from public.contact_conversations l where l.contact_id = p_contact_id
  union
  select c.id
  from public.contact_identities i
  join public.assistants a on a.organization_id = i.organization_id
  join public.conversations c on c.assistant_id = a.id and c.subject_type = 'sso' and c.subject_id = i.value
  where i.contact_id = p_contact_id and i.kind = 'sso'
$$;

create function public.preview_contact_erasure(p_contact_id text)
returns jsonb language plpgsql stable security definer set search_path = public as $$
declare
  v_org uuid;
  v_conversations text[];
begin
  select organization_id into v_org from public.contacts where id = p_contact_id;
  perform private.assert_may_erase_contacts(v_org);
  if v_org is null then return null; end if;
  v_conversations := array(select private.contact_erasure_conversations(p_contact_id));
  return jsonb_build_object(
    'conversations', cardinality(v_conversations),
    'held', (select count(*) from public.conversations where id = any(v_conversations) and legal_hold),
    'memories', (
      select count(*) from public.memories m
      join public.contact_identities i
        on i.organization_id = m.organization_id and i.kind = 'sso' and i.value = m.subject_id
      where i.contact_id = p_contact_id
    ),
    'notes', (select count(*) from public.contact_notes where contact_id = p_contact_id),
    'webhookConversationIds', coalesce((
      select jsonb_agg(id) from public.conversations
      where id = any(v_conversations) and metadata ->> 'pendingWebhookId' is not null
    ), '[]'::jsonb),
    'tickets', coalesce((
      select jsonb_agg(jsonb_build_object(
        'provider', provider, 'number', ticket ->> 'number', 'url', ticket ->> 'url',
        'conversationId', conversation_id, 'createdAt', created_at
      ) order by created_at desc)
      from public.escalation_tickets where conversation_id = any(v_conversations) and status = 'filed'
    ), '[]'::jsonb),
    'improvements', coalesce((
      select jsonb_agg(jsonb_build_object('id', q.id, 'seq', q.seq) order by q.seq)
      from (
        select distinct p.id, p.seq
        from public.improvement_messages im
        join public.messages m on m.id = im.message_id
        join public.improvements p on p.id = im.improvement_id
        where m.conversation_id = any(v_conversations)
      ) q
    ), '[]'::jsonb)
  );
end $$;

create function public.erase_contact(p_contact_id text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_org uuid;
  v_conversations text[];
  v_held integer;
  v_subject text;
begin
  select organization_id into v_org from public.contacts where id = p_contact_id for update;
  perform private.assert_may_erase_contacts(v_org);
  if v_org is null then return; end if;
  v_conversations := array(select private.contact_erasure_conversations(p_contact_id));
  select count(*) into v_held from public.conversations where id = any(v_conversations) and legal_hold;
  if v_held > 0 then
    raise exception '% conversations are under legal hold. Release them first.', v_held
      using errcode = 'restrict_violation';
  end if;
  -- Leaves the watermark that stops a late job from writing a fact back.
  for v_subject in
    select value from public.contact_identities where contact_id = p_contact_id and kind = 'sso'
  loop
    perform public.erase_subject_memories(v_org, v_subject);
  end loop;
  delete from public.conversations where id = any(v_conversations);
  delete from public.contacts where id = p_contact_id;
end $$;

-- The kept Contact wins on the name, the email and an equal label.
create function public.merge_contacts(p_keep text, p_dropped text)
returns void language plpgsql security definer set search_path = public as $$
declare
  v_keep public.contacts;
  v_dropped public.contacts;
  v_fields jsonb;
begin
  if p_keep = p_dropped then
    raise exception 'A contact cannot be merged with itself' using errcode = '22023';
  end if;
  perform 1 from public.contacts where id in (p_keep, p_dropped) order by id for update;
  select * into v_keep from public.contacts where id = p_keep;
  select * into v_dropped from public.contacts where id = p_dropped;
  perform private.assert_may_erase_contacts(v_keep.organization_id);
  if v_keep.id is null or v_dropped.id is null or v_dropped.organization_id <> v_keep.organization_id then
    raise exception 'Contact not found' using errcode = 'P0002';
  end if;

  select v_keep.fields || coalesce(jsonb_agg(f.value order by f.ordinality), '[]'::jsonb) into v_fields
  from jsonb_array_elements(v_dropped.fields) with ordinality f
  where not exists (
    select 1 from jsonb_array_elements(v_keep.fields) k
    where lower(btrim(k ->> 'label')) = lower(btrim(f.value ->> 'label'))
  );
  if jsonb_array_length(v_fields) > 20 then
    raise exception 'These contacts have more than 20 fields together. Remove some first.' using errcode = '22023';
  end if;

  update public.contact_identities set contact_id = p_keep where contact_id = p_dropped;
  update public.contact_conversations set contact_id = p_keep where contact_id = p_dropped;
  update public.contact_notes set contact_id = p_keep where contact_id = p_dropped;
  delete from public.contacts where id = p_dropped;
  update public.contacts set
    name = coalesce(v_keep.name, v_dropped.name),
    email = coalesce(v_keep.email, v_dropped.email),
    fields = v_fields,
    created_at = least(v_keep.created_at, v_dropped.created_at),
    updated_at = now()
  where id = p_keep;
end $$;

revoke all on function private.assert_may_erase_contacts(uuid) from public, anon, authenticated;
revoke all on function private.contact_erasure_conversations(text) from public, anon, authenticated;
revoke all on function public.preview_contact_erasure(text) from public, anon;
revoke all on function public.erase_contact(text) from public, anon;
revoke all on function public.merge_contacts(text, text) from public, anon;
grant execute on function public.preview_contact_erasure(text) to authenticated, service_role;
grant execute on function public.erase_contact(text) to authenticated, service_role;
grant execute on function public.merge_contacts(text, text) to authenticated, service_role;

-- 7. Retention ----------------------------------------------------------------------------------

-- Follows the Conversations window: a Contact goes when none of its
-- Conversations is left and nobody changed it, or its notes, within the period.
create function public.delete_expired_contacts(
  p_organization_id uuid, p_cutoff timestamptz, p_limit integer default 5000
)
returns integer language plpgsql security invoker set search_path = public as $$
declare
  deleted integer;
begin
  delete from public.contacts
  where id in (
    select c.id from public.contacts c
    where c.organization_id = p_organization_id
      and c.updated_at < p_cutoff
      and not exists (select 1 from public.contact_conversations l where l.contact_id = c.id)
      and not exists (
        select 1 from public.contact_notes n
        where n.contact_id = c.id and coalesce(n.edited_at, n.created_at) >= p_cutoff
      )
    order by c.updated_at, c.id
    limit greatest(p_limit, 1)
  );
  get diagnostics deleted = row_count;
  return deleted;
end $$;
revoke all on function public.delete_expired_contacts(uuid, timestamptz, integer) from public, anon, authenticated;
grant execute on function public.delete_expired_contacts(uuid, timestamptz, integer) to service_role;

-- 8. The people already here ----------------------------------------------------------------------

-- Oldest first. attach_contact and not link_contact: one advisory lock per
-- person would not fit in one transaction.
do $$
declare
  c record;
begin
  for c in
    select id, subject_id, metadata from public.conversations
    where subject_type = 'sso' and assistant_id is not null
    order by created_at, id
  loop
    begin
      perform private.attach_contact(
        c.id, c.subject_id, c.metadata ->> 'userEmail', true, private.contact_sso_name(c.metadata)
      );
    exception when others then
      raise warning 'Contact not linked for conversation %: %', c.id, sqlerrm;
    end;
  end loop;
end $$;
update public.contacts c set created_at = s.first_seen, updated_at = s.last_seen
from (
  select contact_id, min(first_seen_at) as first_seen, max(last_seen_at) as last_seen
  from public.contact_conversations group by contact_id
) s
where s.contact_id = c.id;
