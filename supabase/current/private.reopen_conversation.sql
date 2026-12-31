CREATE OR REPLACE FUNCTION private.reopen_conversation()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin
  update public.conversations
     set triage_status = 'open'
   where id = new.conversation_id
     and (triage_status = 'closed' or (triage_status is null and metadata ->> 'origin' = 'email'));
  return null;
end $function$;
