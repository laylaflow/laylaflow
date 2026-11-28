-- Execute an explicitly approved agent proposal at most once from the app.
-- There is deliberately no automatic retry: after a claim, a process crash or
-- network timeout can leave an ambiguous provider outcome, which must be
-- reconciled manually rather than risking duplicate external side effects.
alter table public.agent_action_proposals
  add column if not exists execution_status text not null default 'not_started'
    check (execution_status in ('not_started','running','succeeded','failed','unknown')),
  add column if not exists execution_attempted_at timestamptz,
  add column if not exists execution_finished_at timestamptz,
  add column if not exists execution_result_code text,
  add column if not exists execution_duration_ms integer,
  add column if not exists execution_started_by uuid;

create index if not exists idx_agent_action_proposals_execution
  on public.agent_action_proposals(org_id, execution_status, execution_attempted_at desc);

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
  -- The payload is returned only to the trusted service-role API after the
  -- atomic one-time claim. It is never included in list or decision responses.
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
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  if p_status is null or p_status not in ('succeeded','failed','unknown') then
    return jsonb_build_object('error','invalid_execution_status');
  end if;
  update public.agent_action_proposals set execution_status=p_status,
    execution_result_code=left(coalesce(p_result_code,'EXECUTION_FAILED'),80),
    execution_duration_ms=greatest(0,least(coalesce(p_duration_ms,0),2147483647)),
    execution_finished_at=now(), updated_at=now()
    where id=p_proposal_id and org_id=p_org_id and execution_status='running'
      and execution_started_by=p_executor_id
    returning * into proposal_row;
  if proposal_row.id is null then return jsonb_build_object('error','execution_claim_not_owned'); end if;
  return jsonb_build_object('id',proposal_row.id,'execution_status',proposal_row.execution_status,
    'execution_result_code',proposal_row.execution_result_code,'execution_finished_at',proposal_row.execution_finished_at);
end; $$;

revoke all on function public.claim_agent_action_proposal_execution(uuid,text,uuid,text) from public, anon, authenticated;
grant execute on function public.claim_agent_action_proposal_execution(uuid,text,uuid,text) to service_role;
revoke all on function public.finish_agent_action_proposal_execution(uuid,text,uuid,text,text,integer) from public, anon, authenticated;
grant execute on function public.finish_agent_action_proposal_execution(uuid,text,uuid,text,text,integer) to service_role;
comment on column public.agent_action_proposals.execution_status is 'One-time execution state. Running/unknown is never auto-retried because the provider outcome may be ambiguous.';

create or replace function public.reconcile_stale_agent_action_proposal_executions(p_org_id text)
returns integer language plpgsql security definer set search_path = public as $$
declare affected integer;
begin
  if coalesce(auth.role(), '') <> 'service_role' then raise exception 'service_role required'; end if;
  update public.agent_action_proposals set execution_status='unknown',
    execution_result_code='EXECUTION_INTERRUPTED_OUTCOME_UNKNOWN',
    execution_finished_at=now(), updated_at=now()
    where org_id=p_org_id and execution_status='running'
      and execution_attempted_at < now() - interval '2 minutes';
  get diagnostics affected = row_count;
  return affected;
end; $$;
revoke all on function public.reconcile_stale_agent_action_proposal_executions(text) from public, anon, authenticated;
grant execute on function public.reconcile_stale_agent_action_proposal_executions(text) to service_role;
