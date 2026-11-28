-- Durable, metadata-only event ledger for approved agent action execution.
-- This migration is source-only in this workflow; do not apply it to live Supabase.
create table if not exists public.agent_action_execution_events (
  id uuid primary key default gen_random_uuid(),
  proposal_id uuid not null references public.agent_action_proposals(id),
  org_id text not null,
  event_type text not null check (event_type in ('claimed','succeeded','failed','unknown','interrupted')),
  actor_id uuid,
  payload_sha256 text check (payload_sha256 is null or payload_sha256 ~ '^[a-f0-9]{64}$'),
  result_code text check (result_code is null or char_length(result_code) <= 80),
  duration_ms integer check (duration_ms is null or duration_ms >= 0),
  created_at timestamptz not null default now()
);
create index if not exists idx_agent_action_execution_events_org_created
  on public.agent_action_execution_events(org_id, created_at desc);
create index if not exists idx_agent_action_execution_events_proposal_created
  on public.agent_action_execution_events(proposal_id, created_at asc);
alter table public.agent_action_execution_events enable row level security;
revoke all on public.agent_action_execution_events from public, anon, authenticated;
grant all on public.agent_action_execution_events to service_role;
comment on table public.agent_action_execution_events is 'Append-only metadata ledger for agent action execution; contains no action arguments, provider responses, prompts, or credentials.';

-- Recreate claim function to persist the claim event in the same transaction as
-- the one-time state transition. Provider invocation remains outside Postgres.
create or replace function public.claim_agent_action_proposal_execution(
  p_proposal_id uuid, p_org_id text, p_executor_id uuid, p_expected_payload_sha256 text
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  proposal_row public.agent_action_proposals%rowtype;
  project_org text;
  credential_row record;
  actual_hash text;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  select * into proposal_row from public.agent_action_proposals
    where id = p_proposal_id and org_id = p_org_id for update;
  if proposal_row.id is null then return jsonb_build_object('error','proposal_not_found'); end if;
  if proposal_row.status <> 'approved' then return jsonb_build_object('error','proposal_not_approved'); end if;
  if proposal_row.expires_at <= now() then return jsonb_build_object('error','proposal_expired'); end if;
  if proposal_row.payload_sha256 <> p_expected_payload_sha256 then return jsonb_build_object('error','payload_hash_mismatch'); end if;
  actual_hash := encode(extensions.digest(convert_to(proposal_row.action_payload::text, 'UTF8'), 'sha256'), 'hex');
  if actual_hash <> proposal_row.payload_sha256 then return jsonb_build_object('error','payload_integrity_failure'); end if;
  if proposal_row.execution_status <> 'not_started' then
    return jsonb_build_object('error','execution_already_claimed','execution_status',proposal_row.execution_status);
  end if;
  select org_id into project_org from public.projects where id = proposal_row.project_id;
  if project_org is null or project_org <> p_org_id then return jsonb_build_object('error','project_scope_mismatch'); end if;
  select id, project_id, integration_id, is_valid into credential_row
    from public.credentials where id = proposal_row.credential_id and project_id = proposal_row.project_id
      and integration_id = proposal_row.integration_id and is_valid = true;
  if credential_row.id is null then return jsonb_build_object('error','credential_scope_mismatch'); end if;
  update public.agent_action_proposals set execution_status='running', execution_attempted_at=now(),
    execution_started_by=p_executor_id, execution_result_code=null, execution_duration_ms=null,
    execution_finished_at=null, updated_at=now()
    where id=proposal_row.id;
  insert into public.agent_action_execution_events(proposal_id,org_id,event_type,actor_id,payload_sha256,result_code)
    values(proposal_row.id,p_org_id,'claimed',p_executor_id,proposal_row.payload_sha256,'EXECUTION_CLAIMED');
  return jsonb_build_object('id',proposal_row.id,'org_id',proposal_row.org_id,
    'project_id',proposal_row.project_id,'run_id',proposal_row.run_id,
    'integration_id',proposal_row.integration_id,'credential_id',proposal_row.credential_id,
    'operation',proposal_row.operation,'action_payload',proposal_row.action_payload,
    'payload_sha256',proposal_row.payload_sha256,'execution_status','running');
end; $$;

create or replace function public.finish_agent_action_proposal_execution(
  p_proposal_id uuid, p_org_id text, p_executor_id uuid, p_status text,
  p_result_code text, p_duration_ms integer
) returns jsonb language plpgsql security definer set search_path = public as $$
declare
  proposal_row public.agent_action_proposals%rowtype;
  ledger_event text;
  safe_code text;
  safe_duration integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_status is null or p_status not in ('succeeded','failed','unknown') then
    return jsonb_build_object('error','invalid_execution_status');
  end if;
  safe_code := left(coalesce(p_result_code,'EXECUTION_FAILED'),80);
  safe_duration := greatest(0,least(coalesce(p_duration_ms,0),2147483647));
  update public.agent_action_proposals set execution_status=p_status,
    execution_result_code=safe_code, execution_duration_ms=safe_duration,
    execution_finished_at=now(), updated_at=now()
    where id=p_proposal_id and org_id=p_org_id and execution_status='running'
      and execution_started_by=p_executor_id
    returning * into proposal_row;
  if proposal_row.id is null then return jsonb_build_object('error','execution_claim_not_owned'); end if;
  ledger_event := case p_status when 'succeeded' then 'succeeded' when 'failed' then 'failed' else 'unknown' end;
  insert into public.agent_action_execution_events(proposal_id,org_id,event_type,actor_id,payload_sha256,result_code,duration_ms)
    values(proposal_row.id,p_org_id,ledger_event,p_executor_id,proposal_row.payload_sha256,safe_code,safe_duration);
  return jsonb_build_object('id',proposal_row.id,'execution_status',proposal_row.execution_status,
    'execution_result_code',proposal_row.execution_result_code,'execution_finished_at',proposal_row.execution_finished_at);
end; $$;

-- Interrupted claims are marked unknown and get a ledger event atomically.
create or replace function public.reconcile_stale_agent_action_proposal_executions(p_org_id text)
returns integer language plpgsql security definer set search_path = public as $$
declare affected integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  with stale as (
    update public.agent_action_proposals set execution_status='unknown',
      execution_result_code='EXECUTION_INTERRUPTED_OUTCOME_UNKNOWN',
      execution_finished_at=now(), updated_at=now()
      where org_id=p_org_id and execution_status='running'
        and execution_attempted_at < now() - interval '2 minutes'
      returning id, org_id, execution_started_by, payload_sha256, execution_duration_ms
  ), logged as (
    insert into public.agent_action_execution_events(proposal_id,org_id,event_type,actor_id,payload_sha256,result_code,duration_ms)
      select id,org_id,'interrupted',execution_started_by,payload_sha256,
        'EXECUTION_INTERRUPTED_OUTCOME_UNKNOWN',execution_duration_ms from stale
      returning id
  ) select count(*) into affected from logged;
  return affected;
end; $$;

revoke all on function public.claim_agent_action_proposal_execution(uuid,text,uuid,text) from public, anon, authenticated;
grant execute on function public.claim_agent_action_proposal_execution(uuid,text,uuid,text) to service_role;
revoke all on function public.finish_agent_action_proposal_execution(uuid,text,uuid,text,text,integer) from public, anon, authenticated;
grant execute on function public.finish_agent_action_proposal_execution(uuid,text,uuid,text,text,integer) to service_role;
revoke all on function public.reconcile_stale_agent_action_proposal_executions(text) from public, anon, authenticated;
grant execute on function public.reconcile_stale_agent_action_proposal_executions(text) to service_role;

create or replace function public.prevent_agent_action_execution_event_mutation()
returns trigger language plpgsql set search_path = public as $$
begin
  raise exception 'agent action execution events are append-only';
end; $$;
create trigger agent_action_execution_events_append_only
  before update or delete on public.agent_action_execution_events
  for each row execute function public.prevent_agent_action_execution_event_mutation();
-- Row triggers do not fire for TRUNCATE. Protect that operation separately so
-- even privileged application roles cannot erase the ledger in one statement.
create trigger agent_action_execution_events_no_truncate
  before truncate on public.agent_action_execution_events
  for each statement execute function public.prevent_agent_action_execution_event_mutation();
revoke all on function public.prevent_agent_action_execution_event_mutation() from public, anon, authenticated;
