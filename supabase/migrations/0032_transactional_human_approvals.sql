-- Human approval lifecycle is transactional: a workflow cannot be left waiting
-- without both its approval record and waiting node checkpoint, and rejection
-- is terminal so downstream side effects cannot run.

create or replace function public.pause_execution_for_approval(
  p_execution_id text,
  p_node_execution_id text,
  p_node_id text,
  p_node_input jsonb,
  p_approval_id text,
  p_org_id text,
  p_requested_by uuid,
  p_message text,
  p_request_data jsonb,
  p_expires_at timestamptz,
  p_worker_id uuid
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  execution_row public.executions%rowtype;
  project_org_id text;
  approval_row public.human_approvals%rowtype;
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;

  select * into execution_row
  from public.executions
  where id = p_execution_id
  for update;

  if not found then return jsonb_build_object('error', 'execution_not_found'); end if;
  if execution_row.status <> 'running'
     or execution_row.current_node_id is distinct from p_node_id
     or (p_worker_id is not null and execution_row.worker_lease_id is distinct from p_worker_id) then
    return jsonb_build_object('error', 'execution_lease_lost');
  end if;

  select org_id into project_org_id from public.projects where id = execution_row.project_id;
  if project_org_id is null or project_org_id <> p_org_id then
    return jsonb_build_object('error', 'organization_scope_mismatch');
  end if;
  if p_expires_at <= now() then return jsonb_build_object('error', 'invalid_expiry'); end if;
  if pg_column_size(coalesce(p_request_data, '{}'::jsonb)) > 65536 then
    return jsonb_build_object('error', 'request_data_too_large');
  end if;

  insert into public.node_executions(
    id, execution_id, node_id, node_type, status, input, output,
    started_at, retry_count, max_retries, worker_lease_id
  ) values (
    p_node_execution_id, p_execution_id, p_node_id, 'human_approval', 'waiting',
    coalesce(p_node_input, '{}'::jsonb), '{}'::jsonb, now(), 0, 0, p_worker_id
  );

  insert into public.human_approvals(
    id, execution_id, node_id, org_id, status, requested_by,
    message, request_data, expires_at
  ) values (
    p_approval_id, p_execution_id, p_node_id, p_org_id, 'pending', p_requested_by,
    left(coalesce(p_message, 'Approval required'), 2000),
    coalesce(p_request_data, '{}'::jsonb), p_expires_at
  ) returning * into approval_row;

  update public.executions
  set status = 'waiting', resume_token = gen_random_uuid()::text,
      worker_lease_id = null, worker_heartbeat_at = null,
      updated_at = now()
  where id = p_execution_id;

  return jsonb_build_object('approval', to_jsonb(approval_row));
end;
$$;

create or replace function public.resolve_human_approval(
  p_approval_id text,
  p_org_id text,
  p_approver_id uuid,
  p_status text,
  p_response_data jsonb
)
returns jsonb
language plpgsql
security definer
set search_path = public
as $$
declare
  approval_row public.human_approvals%rowtype;
  execution_row public.executions%rowtype;
  node_row public.node_executions%rowtype;
  approval_output jsonb;
  next_context jsonb;
  project_org_id text;
  now_at timestamptz := now();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;
  if p_status is null or p_status not in ('approved', 'rejected') then
    return jsonb_build_object('error', 'invalid_status');
  end if;
  if pg_column_size(coalesce(p_response_data, '{}'::jsonb)) > 16384 then
    return jsonb_build_object('error', 'response_too_large');
  end if;

  select * into approval_row
  from public.human_approvals
  where id = p_approval_id and org_id = p_org_id
  for update;
  if not found then return jsonb_build_object('error', 'approval_not_found'); end if;
  if approval_row.status <> 'pending' then
    return jsonb_build_object('error', 'approval_not_pending', 'status', approval_row.status);
  end if;
  if approval_row.expires_at is not null and approval_row.expires_at <= now_at then
    update public.human_approvals
    set status = 'expired', resolved_at = now_at, updated_at = now_at
    where id = approval_row.id;
    update public.node_executions
    set status = 'error',
        error = jsonb_build_object('message', 'Human approval expired before a decision was recorded', 'code', 'APPROVAL_EXPIRED', 'retryable', false),
        finished_at = now_at
    where execution_id = approval_row.execution_id
      and node_id = approval_row.node_id and status = 'waiting';
    update public.executions
    set status = 'cancelled', resume_token = null,
        error = jsonb_build_object('message', 'Workflow stopped because its human approval expired', 'code', 'APPROVAL_EXPIRED', 'retryable', false),
        finished_at = now_at,
        duration_ms = greatest(0, (extract(epoch from (now_at - coalesce(started_at, now_at))) * 1000)::bigint),
        worker_lease_id = null, worker_heartbeat_at = null, updated_at = now_at
    where id = approval_row.execution_id and status = 'waiting'
      and current_node_id = approval_row.node_id;
    return jsonb_build_object('error', 'approval_expired');
  end if;

  select * into execution_row
  from public.executions
  where id = approval_row.execution_id
  for update;
  if not found or execution_row.status <> 'waiting'
     or execution_row.current_node_id is distinct from approval_row.node_id then
    return jsonb_build_object('error', 'execution_not_waiting');
  end if;

  select p.org_id into project_org_id
  from public.projects p
  where p.id = execution_row.project_id;
  if project_org_id is null or project_org_id <> p_org_id then
    return jsonb_build_object('error', 'organization_scope_mismatch');
  end if;

  select * into node_row
  from public.node_executions
  where execution_id = approval_row.execution_id
    and node_id = approval_row.node_id and status = 'waiting'
  order by created_at desc
  limit 1
  for update;
  if not found then return jsonb_build_object('error', 'approval_node_not_waiting'); end if;

  approval_output := jsonb_build_object(
    'status', p_status,
    'response', coalesce(p_response_data, '{}'::jsonb)
  );
  next_context := coalesce(execution_row.context, '{}'::jsonb)
    || jsonb_build_object(approval_row.node_id, approval_output)
    || approval_output;
  if pg_column_size(next_context) > 4194304 then
    return jsonb_build_object('error', 'execution_context_too_large');
  end if;

  update public.human_approvals
  set status = p_status, response_data = coalesce(p_response_data, '{}'::jsonb),
      approver_id = p_approver_id, resolved_at = now_at, updated_at = now_at
  where id = approval_row.id
  returning * into approval_row;

  update public.node_executions
  set status = 'success', output = approval_output, error = null,
      finished_at = now_at,
      duration_ms = greatest(0, (extract(epoch from (now_at - coalesce(node_row.started_at, now_at))) * 1000)::bigint)
  where id = node_row.id;

  if p_status = 'approved' then
    update public.executions
    set status = 'pending', context = next_context, resume_token = null,
        current_node_id = null, worker_lease_id = null, worker_heartbeat_at = null,
        error = null, finished_at = null, updated_at = now_at
    where id = execution_row.id;
  else
    update public.executions
    set status = 'cancelled', context = next_context, resume_token = null,
        current_node_id = approval_row.node_id, worker_lease_id = null, worker_heartbeat_at = null,
        error = jsonb_build_object(
          'message', 'Workflow stopped because the human approval was rejected',
          'code', 'APPROVAL_REJECTED', 'retryable', false
        ),
        finished_at = now_at,
        duration_ms = greatest(0, (extract(epoch from (now_at - coalesce(execution_row.started_at, now_at))) * 1000)::bigint),
        updated_at = now_at
    where id = execution_row.id;
  end if;

  return jsonb_build_object(
    'approval', to_jsonb(approval_row),
    'execution', jsonb_build_object('id', execution_row.id, 'workflow_id', execution_row.workflow_id,
      'project_id', execution_row.project_id, 'created_by', execution_row.created_by,
      'triggered_by', execution_row.triggered_by, 'trigger_data', execution_row.trigger_data),
    'should_resume', p_status = 'approved'
  );
end;
$$;

revoke all on function public.pause_execution_for_approval(text,text,text,jsonb,text,text,uuid,text,jsonb,timestamptz,uuid) from public, anon, authenticated;
grant execute on function public.pause_execution_for_approval(text,text,text,jsonb,text,text,uuid,text,jsonb,timestamptz,uuid) to service_role;
revoke all on function public.resolve_human_approval(text,text,uuid,text,jsonb) from public, anon, authenticated;
grant execute on function public.resolve_human_approval(text,text,uuid,text,jsonb) to service_role;

create index if not exists idx_approvals_pending_expiry
  on public.human_approvals(expires_at) where status = 'pending';

create or replace function public.expire_human_approvals(p_limit integer default 100)
returns integer
language plpgsql
security definer
set search_path = public
as $$
declare
  approval_row public.human_approvals%rowtype;
  affected integer := 0;
  now_at timestamptz := now();
begin
  if coalesce(auth.role(), '') <> 'service_role' then
    raise exception 'service_role required';
  end if;

  for approval_row in
    select * from public.human_approvals
    where status = 'pending' and expires_at is not null and expires_at <= now_at
    order by expires_at asc
    limit greatest(1, least(coalesce(p_limit, 100), 500))
    for update skip locked
  loop
    update public.human_approvals
    set status = 'expired', resolved_at = now_at, updated_at = now_at
    where id = approval_row.id and status = 'pending';

    update public.node_executions
    set status = 'error',
        error = jsonb_build_object('message', 'Human approval expired before a decision was recorded', 'code', 'APPROVAL_EXPIRED', 'retryable', false),
        finished_at = now_at
    where execution_id = approval_row.execution_id
      and node_id = approval_row.node_id and status = 'waiting';

    update public.executions
    set status = 'cancelled', resume_token = null,
        error = jsonb_build_object('message', 'Workflow stopped because its human approval expired', 'code', 'APPROVAL_EXPIRED', 'retryable', false),
        finished_at = now_at,
        duration_ms = greatest(0, (extract(epoch from (now_at - coalesce(started_at, now_at))) * 1000)::bigint),
        worker_lease_id = null, worker_heartbeat_at = null, updated_at = now_at
    where id = approval_row.execution_id and status = 'waiting'
      and current_node_id = approval_row.node_id;

    affected := affected + 1;
  end loop;

  return affected;
end;
$$;

revoke all on function public.expire_human_approvals(integer) from public, anon, authenticated;
grant execute on function public.expire_human_approvals(integer) to service_role;
