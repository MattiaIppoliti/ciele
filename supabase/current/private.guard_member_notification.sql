CREATE OR REPLACE FUNCTION private.guard_member_notification()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  if pg_trigger_depth() <= 1 and (
    new.organization_id is distinct from old.organization_id
    or new.recipient_id is distinct from old.recipient_id
    or new.kind is distinct from old.kind
    or new.project_id is distinct from old.project_id
    or new.task_id is distinct from old.task_id
    or new.comment_id is distinct from old.comment_id
    or new.conversation_id is distinct from old.conversation_id
    or new.note_id is distinct from old.note_id
    or new.improvement_id is distinct from old.improvement_id
    or new.alert_id is distinct from old.alert_id
    or new.approval_id is distinct from old.approval_id
    or new.export_job_id is distinct from old.export_job_id
    or new.response_target_id is distinct from old.response_target_id
    or new.event is distinct from old.event
    or new.in_app is distinct from old.in_app
    or new.email_due_at is distinct from old.email_due_at
    or new.actor_member_id is distinct from old.actor_member_id
    or new.actor_teammate_id is distinct from old.actor_teammate_id
    or new.created_at is distinct from old.created_at
  ) then
    raise exception 'A notification only changes how its recipient filed it.' using errcode = '42501';
  end if;
  return new;
end $function$;
