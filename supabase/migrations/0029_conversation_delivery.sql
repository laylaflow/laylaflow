-- Conversation delivery binding and durable outbound message attempts.
alter table public.conversations add column if not exists project_id text references public.projects(id) on delete set null;
alter table public.conversations add column if not exists credential_id text references public.credentials(id) on delete set null;
alter table public.conversation_messages add column if not exists attempt_count integer not null default 0;
alter table public.conversation_messages add column if not exists sent_at timestamptz;
alter table public.conversation_messages add column if not exists error_code text;
create index if not exists idx_conversations_org_project on public.conversations(org_id, project_id, updated_at desc);

-- Backfill existing internal conversations without granting them external delivery credentials.
update public.conversations set project_id = null, credential_id = null where channel = 'internal';

-- Atomic message state transition helpers are service-role only.
create or replace function public.claim_outbound_message(p_message_id text)
returns boolean language plpgsql security definer set search_path=public as $$
begin
  if auth.role() <> 'service_role' then raise exception 'service_role required'; end if;
  update public.conversation_messages
  set status='queued', attempt_count=attempt_count+1
  where id=p_message_id and status='queued' and attempt_count < 5;
  return found;
end; $$;
revoke all on function public.claim_outbound_message(text) from public, anon, authenticated;
grant execute on function public.claim_outbound_message(text) to service_role;
