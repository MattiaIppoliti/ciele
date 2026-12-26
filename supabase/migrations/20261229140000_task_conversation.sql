-- The Conversation a Task came from. Set when the Task is created, and emptied
-- when the Conversation is deleted: the Task keeps its words.
alter table public.tasks
  add column if not exists conversation_id text references public.conversations (id) on delete set null;

create index if not exists tasks_conversation_idx on public.tasks (conversation_id)
  where conversation_id is not null;

-- A Conversation carries no organization_id, so this is a trigger and not a
-- composite key. The inner join also refuses a Teammate Conversation, which is
-- private to the Member who had it.
create or replace function private.guard_task_conversation()
returns trigger
language plpgsql
security definer
set search_path = public
as $$
begin
  if new.conversation_id is not null and not exists (
    select 1
    from public.conversations c
    join public.assistants a on a.id = c.assistant_id
    where c.id = new.conversation_id
      and a.organization_id = new.organization_id
  ) then
    raise exception 'A Task names a Conversation of its own Organization.' using errcode = '23514';
  end if;
  return new;
end;
$$;

revoke all on function private.guard_task_conversation() from public, anon, authenticated;

drop trigger if exists guard_task_conversation on public.tasks;
create trigger guard_task_conversation
  before insert or update of conversation_id, organization_id on public.tasks
  for each row execute function private.guard_task_conversation();
